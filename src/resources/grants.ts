import { didOf, parseId, toAgentId, toDid, toGrantId } from "../core/ids.js";
import { validateGrant } from "../core/validate.js";
import { ErrorCode, MalError } from "../errors.js";
import { LIMITS } from "../limits.js";
import type { AgentRegistryClient, AuthorityRegistryClient } from "../network/clients.js";
import type { Account, CreateGrantInput, DID, Grant, GrantId, Page, WriteResult } from "../types.js";
import { type ListOptions, listIssued } from "./paging.js";
import type { RecordStore } from "./record-store.js";
import { type WriteMethod, writeMethod } from "./write-method.js";

/** Grants: the root of authority. The grantor is always the signer. */
export class GrantsResource {
    /** Writes a grant. Fails with INVALID_SHAPE, AGENT_NOT_REGISTERED, AGENT_NOT_ACTIVE or INSUFFICIENT_FUNDS. */
    readonly create: WriteMethod<CreateGrantInput, WriteResult & { readonly grantId: GrantId }>;
    /**
     * Ends the grant and every delegation under it; final. Fails with
     * UNKNOWN_GRANT, NOT_AUTHORIZED_TO_REVOKE, ALREADY_REVOKED or GRANT_EXPIRED.
     */
    readonly revoke: WriteMethod<string, WriteResult>;

    constructor(
        private readonly registry: AuthorityRegistryClient,
        private readonly store: RecordStore,
        private readonly agents: AgentRegistryClient,
    ) {
        this.create = writeMethod(
            registry,
            (input) => this.#prepareCreate(input),
            ({ hash, fuelUsed, id }) => ({
                grantId: id as GrantId,
                hash,
                fuelUsed,
            }),
        );
        this.revoke = writeMethod(
            registry,
            (grantId, sender) => this.#prepareRevoke(toGrantId(grantId), sender),
            ({ hash, fuelUsed }) => ({
                hash,
                fuelUsed,
            }),
        );
    }

    /** The grant, or null when nothing is stored under the id. */
    get(grantId: string): Promise<Grant | null> {
        return this.store.grant(toGrantId(grantId));
    }

    /** The grants an account issued, oldest first. */
    list(account: string, options?: ListOptions & { readonly withRecords?: false }): Promise<Page<GrantId>>;
    list(account: string, options: ListOptions & { readonly withRecords: true }): Promise<Page<Grant>>;
    list(account: string, options: ListOptions = {}): Promise<Page<GrantId> | Page<Grant>> {
        return listIssued(this.registry, this.store, "grant", account, options, (id) => this.store.grant(id));
    }

    /** The account's active grants that expire before `before` (epoch seconds), soonest first. */
    async expiring(account: string, before: number): Promise<Grant[]> {
        const soon: Grant[] = [];
        for (let offset = 0; ; offset += LIMITS.maxPageSize) {
            const { items, total } = await this.list(account, { offset, limit: LIMITS.maxPageSize, withRecords: true });
            soon.push(...items.filter((grant) => grant.status === "active" && grant.expiresAt < before));
            if (offset + LIMITS.maxPageSize >= total) break;
        }
        return soon.sort((a, b) => a.expiresAt - b.expiresAt);
    }

    async #prepareCreate(input: CreateGrantInput) {
        validateGrant(input, this.registry.now());
        const grantees = input.grantees !== undefined ? input.grantees.map(toDid) : [await this.#agentDid(input.agentId)];
        return {
            endpoint: "CreateGrant" as const,
            body: {
                context: input.context,
                grantees,
                scope: input.scope,
                maxDelegationDepth: input.maxDelegationDepth,
                expiresAt: input.expiresAt,
            },
        };
    }

    /** An expired grant is already over: revoking it would only lock collateral, so it is refused here. */
    async #prepareRevoke(grantId: GrantId, sender: Account) {
        if (parseId(grantId).owner === sender) {
            const grant = await this.store.grant(grantId);
            if (grant && grant.revokedAt === null && grant.expiresAt <= this.registry.now()) {
                throw new MalError(ErrorCode.GRANT_EXPIRED, `${grantId} has expired`);
            }
        }
        return { endpoint: "RevokeGrant" as const, id: grantId };
    }

    /** The DID of an agent that may receive a grant now: registered and active. */
    async #agentDid(agentId: string): Promise<DID> {
        const agent = await this.agents.profile(toAgentId(agentId));
        if (!agent) throw new MalError(ErrorCode.AGENT_NOT_REGISTERED, `${agentId} is not registered`);
        if (agent.status !== "ACTIVE") throw new MalError(ErrorCode.AGENT_NOT_ACTIVE, `${agentId} is ${agent.status}`);
        return didOf(agent.wallet);
    }
}
