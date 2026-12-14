// A MOI network in memory, for the SDK's own tests. The registry and the agent
// registry apply the contracts' rules with their own messages, and records are
// stored encoded exactly as the registry stores them, so every read goes through
// the real decoder.

import { buildId, didOf, isDelegationId, isGrantId, parseId } from "../../dist/core/ids.js";
import { decodeDelegationBody, decodeGrantBody, encodeDelegationBody, encodeGrantBody } from "../../dist/core/record-codec.js";
import { byteLength } from "../../dist/core/scope.js";
import { createdBytes, revokedBytes } from "../../dist/core/storage-cost.js";
import { ErrorCode, MalError } from "../../dist/errors.js";
import { Mal } from "../../dist/index.js";
import { LIMITS } from "../../dist/limits.js";

/** go-moi's storage price: 1,000,000 anu per byte. */
const ANU_PER_BYTE = 1_000_000n;
const AGENTS_PER_OWNER = 500;

const issued = () => ({ records: new Map(), revokedAt: new Map(), count: 0 });

/** One simulated network, shared by every client made from it. */
export class MemoryChain {
    now;
    #stores = new Map();
    #heights = new Map();
    #events = [];
    profiles = new Map();
    agentIds = [];
    #interactions = 0;

    constructor(now) {
        this.now = now;
    }

    store(account) {
        let store = this.#stores.get(account);
        if (!store) {
            store = { grant: issued(), delegation: issued() };
            this.#stores.set(account, store);
        }
        return store;
    }

    peek(account) {
        return this.#stores.get(account);
    }

    /** Records one interaction by `account`, with the events it emitted. */
    commit(account, events = []) {
        const height = (this.#heights.get(account) ?? -1) + 1;
        this.#heights.set(account, height);
        const ixHash = `0x${(++this.#interactions).toString(16).padStart(64, "0")}`;
        for (const event of events) this.#events.push({ ...event, account, height, ixHash });
        return ixHash;
    }

    height(account) {
        return this.#heights.get(account) ?? null;
    }

    events(account, fromHeight, toHeight) {
        return this.#events.filter((e) => e.account === account && e.height >= fromHeight && e.height <= toHeight);
    }
}
// --- AuthorityRegistry -------------------------------------------------------------
const contractError = (code, message) => {
    throw new MalError(code, message);
};

const invalidShape = (reason) => contractError(ErrorCode.INVALID_SHAPE, reason);

const checkScope = (scope) => {
    if (scope.length === 0 || scope.length > LIMITS.maxScopeEntries) invalidShape(`scope must hold 1 to ${LIMITS.maxScopeEntries} entries`);
    scope.forEach((entry, i) => {
        if (entry.actions.length === 0 || entry.actions.length > LIMITS.maxActionsPerEntry) {
            invalidShape(`scope[${i}].actions must hold 1 to ${LIMITS.maxActionsPerEntry} actions`);
        }
        if (Object.keys(entry.constraints).length > LIMITS.maxConstraintsPerEntry) {
            invalidShape(`scope[${i}].constraints must hold at most ${LIMITS.maxConstraintsPerEntry}`);
        }
    });
};

/** A delegation's place in its chain: directly under the grant at depth 1, under a delegation below that. */
const checkLinks = ({ grantId, parentId, depth }) => {
    if (depth === 0 || depth > LIMITS.maxDelegationDepth) invalidShape(`depth must be 1 to ${LIMITS.maxDelegationDepth}`);
    if (!isGrantId(grantId)) invalidShape("grant_id is not a grant id");
    if (depth > 1 && !isDelegationId(parentId)) invalidShape("parent_id must be a delegation id below depth 1");
};

/** The AuthorityRegistry contract, as one account sees it. */
export class MemoryAuthorityRegistry {
    chain;
    account;

    constructor(chain, account) {
        this.chain = chain;
        this.account = account;
    }

    now() {
        return this.chain.now;
    }

    async grantBody(id) {
        const stored = this.chain.peek(parseId(id).owner)?.grant.records.get(id);
        return stored ? decodeGrantBody(stored) : null;
    }

    async delegationBody(id) {
        const stored = this.chain.peek(parseId(id).owner)?.delegation.records.get(id);
        return stored ? decodeDelegationBody(stored) : null;
    }

    async revokedAt(id) {
        const { kind, owner } = parseId(id);
        return this.chain.peek(owner)?.[kind].revokedAt.get(id) ?? null;
    }

    async count(kind, account) {
        return this.chain.peek(account)?.[kind].count ?? 0;
    }

    async write(call) {
        const sender = this.#sender();
        const { events, id } = this.#run(call, sender, true);
        const hash = this.chain.commit(sender, events);
        return id ? { hash, fuelUsed: 0, id } : { hash, fuelUsed: 0 };
    }

    async estimate(call) {
        const sender = this.#sender();
        const { bytes } = this.#run(call, sender, false);
        return { fuel: 0, collateral: BigInt(bytes) * ANU_PER_BYTE };
    }

    async height(account) {
        return this.chain.height(account);
    }

    async events(account, fromHeight, toHeight) {
        return this.chain.events(account, fromHeight, toHeight);
    }

    #sender() {
        return this.account ?? contractError(ErrorCode.READ_ONLY_CLIENT, "this client has no signer");
    }

    /** Runs a write endpoint's checks, and applies it when `apply` is set. */
    #run(call, sender, apply) {
        const now = this.chain.now;
        switch (call.endpoint) {
            case "CreateGrant": {
                const { body } = call;
                if (body.context.length === 0 || byteLength(body.context) > LIMITS.maxStringBytes) {
                    invalidShape(`context must be 1 to ${LIMITS.maxStringBytes} bytes`);
                }
                if (body.grantees.length === 0 || body.grantees.length > LIMITS.maxGrantees) {
                    invalidShape(`grantees must hold 1 to ${LIMITS.maxGrantees} accounts`);
                }
                checkScope(body.scope);
                if (body.maxDelegationDepth > LIMITS.maxDelegationDepth) {
                    invalidShape(`max_delegation_depth must be at most ${LIMITS.maxDelegationDepth}`);
                }
                return this.#create("grant", sender, encodeGrantBody({ ...body, createdAt: now }), body.expiresAt, apply, (id) => ({
                    name: "GrantCreated",
                    grantId: id,
                    grantorDid: didOf(sender),
                    context: body.context,
                }));
            }
            case "CreateDelegation": {
                const { body } = call;
                checkLinks(body);
                checkScope(body.scope);
                return this.#create(
                    "delegation",
                    sender,
                    encodeDelegationBody({ ...body, createdAt: now }),
                    body.expiresAt,
                    apply,
                    (id) => ({
                        name: "DelegationCreated",
                        delegationId: id,
                        grantId: body.grantId,
                        delegatorDid: didOf(sender),
                        delegateeDid: body.delegateeDid,
                    }),
                );
            }
            case "RevokeGrant":
                return this.#revoke("grant", call.id, sender, apply, { name: "GrantRevoked", grantId: call.id });
            case "RevokeDelegation":
                return this.#revoke("delegation", call.id, sender, apply, { name: "DelegationRevoked", delegationId: call.id });
        }
    }

    #create(kind, sender, record, expiresAt, apply, event) {
        if (expiresAt <= this.chain.now) invalidShape("expires_at must be in the future");
        const store = this.chain.store(sender)[kind];
        const bytes = createdBytes(record, store.count === 0);
        if (!apply) return { events: [], bytes };
        const id = buildId(kind, sender, ++store.count);
        store.records.set(id, record);
        return { events: [event(id)], id, bytes };
    }

    #revoke(kind, id, sender, apply, event) {
        const unknown = kind === "grant" ? ErrorCode.UNKNOWN_GRANT : ErrorCode.UNKNOWN_DELEGATION;
        let owner;
        try {
            owner = parseId(id).owner;
        } catch {
            return contractError(unknown, `no ${kind} ${id}`);
        }
        if (owner !== sender) contractError(ErrorCode.NOT_AUTHORIZED_TO_REVOKE, `${id} belongs to another account`);
        const store = this.chain.store(sender)[kind];
        if (!store.records.has(id)) contractError(unknown, `no ${kind} ${id}`);
        if (store.revokedAt.has(id)) contractError(ErrorCode.ALREADY_REVOKED, `${id} is already revoked`);
        if (apply) store.revokedAt.set(id, this.chain.now);
        return { events: apply ? [event] : [], bytes: revokedBytes(this.chain.now) };
    }
}
// --- AgentRegistryLogic --------------------------------------------------------------
/** The agent registry contract, as one account sees it. */
export class MemoryAgentRegistry {
    chain;
    account;

    constructor(chain, account) {
        this.chain = chain;
        this.account = account;
    }

    async profile(id) {
        return this.chain.profiles.get(id) ?? null;
    }

    async list(owner, offset, limit) {
        const ids = owner ? this.chain.agentIds.filter((id) => this.chain.profiles.get(id).owner === owner) : this.chain.agentIds;
        return { items: ids.slice(offset, offset + limit), total: ids.length };
    }

    async count() {
        return this.chain.agentIds.length;
    }

    async register({ url, cardUri, wallet }) {
        const owner = this.#sender();
        if ((await this.list(owner, 0, Infinity)).total >= AGENTS_PER_OWNER) {
            contractError(ErrorCode.AGENT_LIMIT, "You have reached the maximum number of agents you can own");
        }
        const agentId = `agent_${this.chain.agentIds.length + 1}`;
        const now = this.chain.now;
        this.chain.profiles.set(agentId, {
            agentId,
            owner,
            wallet,
            status: "ACTIVE",
            url,
            cardUri,
            score: 0n,
            createdAt: now,
            updatedAt: now,
        });
        this.chain.agentIds.push(agentId);
        this.chain.commit(owner);
        return agentId;
    }

    async updateCard(id, url, cardUri) {
        this.#change(id, true, { url, cardUri });
    }

    async updateWallet(id, wallet) {
        this.#change(id, true, { wallet });
    }

    async setStatus(id, status) {
        this.#change(id, true, { status });
    }

    async transfer(id, newOwner) {
        if (newOwner === this.#sender()) contractError(ErrorCode.INVALID_ARGUMENT, "Cannot transfer to self");
        if ((await this.list(newOwner, 0, Infinity)).total >= AGENTS_PER_OWNER) {
            contractError(ErrorCode.AGENT_LIMIT, "Recipient has reached the maximum number of agents");
        }
        this.#change(id, false, { owner: newOwner });
    }

    #sender() {
        return this.account ?? contractError(ErrorCode.READ_ONLY_CLIENT, "this client has no signer");
    }

    #change(id, refuseRetired, changes) {
        const sender = this.#sender();
        const agent = this.chain.profiles.get(id) ?? contractError(ErrorCode.AGENT_NOT_REGISTERED, "Agent not found");
        if (agent.owner !== sender) contractError(ErrorCode.NOT_OWNER, "Not authorized");
        if (refuseRetired && agent.status === "DEPRECATED") contractError(ErrorCode.AGENT_DEPRECATED, "Cannot update a deprecated agent");
        this.chain.profiles.set(id, { ...agent, ...changes, updatedAt: this.chain.now });
        this.chain.commit(sender);
    }
}
//# sourceMappingURL=memory.js.map
/** A test network: every client made from it shares its accounts, records and clock. */
export const testNetwork = ({ now = Math.floor(Date.now() / 1000), clockSkewSeconds = 0 } = {}) => {
    const chain = new MemoryChain(now);
    const cards = new Map();
    const cardUploader = async (json) => {
        const uri = `memory://cards/${cards.size + 1}`;
        cards.set(uri, json);
        return uri;
    };
    const client = (account) =>
        new Mal({
            registry: new MemoryAuthorityRegistry(chain, account),
            agents: new MemoryAgentRegistry(chain, account),
            cardUploader,
            clockSkewSeconds,
        });
    let accounts = 0;
    return {
        newAccount: () => `0x${(++accounts).toString(16).padStart(8, "0").repeat(8)}`,
        as: (account) => client(account.toLowerCase()),
        reader: () => client(null),
        advance: (seconds) => {
            chain.now += seconds;
        },
        now: () => chain.now,
        cards,
    };
};
