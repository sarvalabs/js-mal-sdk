import { type AbstractProvider, DEFAULT_FUEL_PRICE, type Signer } from "js-moi-sdk";
import { decide } from "./core/authorize.js";
import { didOf, toAgentId, toAuthorityId } from "./core/ids.js";
import { isVerdict, resolveAsWritten, resolveAuthority } from "./core/resolve.js";
import { ErrorCode, invalidArgument, nonNegativeInteger, readOnlyClient } from "./errors.js";
import type { AgentRegistryClient, AuthorityRegistryClient } from "./network/clients.js";
import { DEFAULT_AGENT_REGISTRY_LOGIC_ID, DEFAULT_AUTHORITY_REGISTRY_LOGIC_ID, DEFAULT_STORAGE_FUND } from "./network/defaults.js";
import { MoiAgentRegistry } from "./network/moi-agent-registry.js";
import { MoiAuthorityRegistry } from "./network/moi-authority-registry.js";
import { AgentsResource, type CardUploader } from "./resources/agents.js";
import { DelegationsResource } from "./resources/delegations.js";
import { EventsResource } from "./resources/events.js";
import { GrantsResource } from "./resources/grants.js";
import { RecordStore } from "./resources/record-store.js";
import type {
    Account,
    AgentId,
    AgentProfile,
    AuthorityId,
    AuthorizeOptions,
    AuthorizeRequest,
    AuthorizeResult,
    DID,
    ResolvedAuthority,
} from "./types.js";

export interface DeployOptions {
    /** Default js-moi-sdk's `DEFAULT_FUEL_PRICE`. */
    readonly fuelPrice?: number;
    /** KMOI in anu, sent to the new logic to back its own storage; it stays there. Default 25 KMOI. */
    readonly storageFund?: bigint;
}

export interface ConnectOptions {
    /** The AuthorityRegistry logic. Default: `MOI_AUTHORITY_REGISTRY_LOGIC_ID`, or devnet's. */
    readonly authorityRegistryLogicId?: string;
    /** The AgentRegistryLogic. Default: `MOI_AGENT_REGISTRY_LOGIC_ID`, or devnet's. */
    readonly agentRegistryLogicId?: string;
    /** Hosts the agent cards the SDK builds, for `agents.create` and `agents.update`. */
    readonly cardUploader?: CardUploader;
    /** Records that expire within this many seconds are treated as expired. Default 30. */
    readonly clockSkewSeconds?: number;
    /** Parallel reads for lists. Default 8. */
    readonly readConcurrency?: number;
    /** Fuel price for every write. Default js-moi-sdk's `DEFAULT_FUEL_PRICE`. */
    readonly fuelPrice?: number;
}

/** What a client runs on. `Mal.connect` builds one for a MOI network. */
export interface MalContext {
    readonly registry: AuthorityRegistryClient;
    readonly agents: AgentRegistryClient;
    readonly cardUploader?: CardUploader;
    readonly clockSkewSeconds?: number;
    readonly readConcurrency?: number;
}

const VERDICT_CACHE_LIMIT = 10_000;

const isSigner = (value: Signer | AbstractProvider): value is Signer =>
    typeof (value as Signer).getIdentifier === "function" && typeof (value as Signer).getProvider === "function";

/**
 * A client for the MOI Authority Layer.
 *
 * ```ts
 * const mal = await Mal.connect(wallet);          // reads and writes
 * const verifier = await Mal.connect(provider);   // reads only, no key
 * ```
 */
export class Mal {
    readonly grants: GrantsResource;
    readonly delegations: DelegationsResource;
    readonly agents: AgentsResource;
    readonly events: EventsResource;

    readonly #registry: AuthorityRegistryClient;
    readonly #agents: AgentRegistryClient;
    readonly #store: RecordStore;
    /** Whether a record was valid when written never changes. */
    readonly #authentic = new Map<AuthorityId, boolean>();

    /** Use `Mal.connect`. */
    constructor(context: MalContext) {
        this.#registry = context.registry;
        this.#agents = context.agents;
        this.#store = new RecordStore(
            context.registry,
            nonNegativeInteger(context.clockSkewSeconds ?? 30, "clockSkewSeconds"),
            Math.max(1, nonNegativeInteger(context.readConcurrency ?? 8, "readConcurrency")),
        );
        this.grants = new GrantsResource(this.#registry, this.#store, this.#agents);
        this.delegations = new DelegationsResource(this.#registry, this.#store);
        this.agents = new AgentsResource(this.#agents, this.grants, context.cardUploader);
        this.events = new EventsResource(this.#registry, (id) => this.isAuthentic(id));
    }

    /**
     * Opens the registry and the agent registry. Pass a js-moi-sdk provider
     * for a read-only client, or any js-moi-sdk `Signer` (connected to a
     * provider) to write as well.
     */
    static async connect(signerOrProvider: Signer | AbstractProvider, options: ConnectOptions = {}): Promise<Mal> {
        const signer = isSigner(signerOrProvider) ? signerOrProvider : null;
        let provider: AbstractProvider;
        try {
            provider = signer ? signer.getProvider() : (signerOrProvider as AbstractProvider);
        } catch {
            throw invalidArgument("connect the signer to a provider first");
        }
        const {
            authorityRegistryLogicId = DEFAULT_AUTHORITY_REGISTRY_LOGIC_ID,
            agentRegistryLogicId = DEFAULT_AGENT_REGISTRY_LOGIC_ID,
            fuelPrice = DEFAULT_FUEL_PRICE,
        } = options;
        const [registry, agents] = await Promise.all([
            MoiAuthorityRegistry.open(authorityRegistryLogicId, provider, signer, { fuelPrice }),
            MoiAgentRegistry.open(agentRegistryLogicId, provider, signer, { fuelPrice }),
        ]);
        const { cardUploader, clockSkewSeconds, readConcurrency } = options;
        return new Mal({ registry, agents, cardUploader, clockSkewSeconds, readConcurrency });
    }

    /** Deploys a new AuthorityRegistry v2, for tests and private networks. */
    static deploy(signer: Signer, options: DeployOptions = {}): Promise<{ readonly logicId: Account; readonly hash: string }> {
        return MoiAuthorityRegistry.deploy(signer, {
            fuelPrice: options.fuelPrice ?? DEFAULT_FUEL_PRICE,
            storageFund: options.storageFund ?? DEFAULT_STORAGE_FUND,
        });
    }

    /** The signer's DID. */
    did(): DID {
        if (!this.#registry.account) throw readOnlyClient();
        return didOf(this.#registry.account);
    }

    /**
     * Proves that a grant or delegation is usable now and returns what it
     * allows, walking every link up to the grant. Throws UNKNOWN_GRANT,
     * UNKNOWN_DELEGATION, GRANT_REVOKED, GRANT_EXPIRED, DELEGATION_REVOKED,
     * DELEGATION_EXPIRED or BROKEN_CHAIN.
     */
    resolve(ref: string): Promise<ResolvedAuthority> {
        return resolveAuthority(ref, this.#store.cutoff(), this.#store.source);
    }

    /**
     * Decides whether a caller may do something. `request.agentDid` must
     * already be proven by the service's transport, and `request.values` must
     * come from the operation itself. Each `ref` constraint needs a resolver in
     * `options.refs`. A refusal is a result; network errors, and a resolver
     * that throws, throw, and are never an allow.
     */
    async authorize(request: AuthorizeRequest, options: AuthorizeOptions = {}): Promise<AuthorizeResult> {
        let agentId: AgentId | undefined;
        try {
            agentId = request.agentId === undefined ? undefined : toAgentId(request.agentId);
        } catch {
            return { ok: false, code: ErrorCode.AGENT_NOT_REGISTERED, reason: `${request.agentId} is not an agent id` };
        }
        let authority: ResolvedAuthority;
        let agent: AgentProfile | null | undefined;
        try {
            [authority, agent] = await Promise.all([this.resolve(request.ref), agentId && this.#agents.profile(agentId)]);
        } catch (error) {
            if (isVerdict(error)) return { ok: false, code: error.code, reason: error.message };
            throw error;
        }
        return decide(request, authority, agent, options.requireAgent ?? true, options.refs);
    }

    /**
     * Whether a record was valid when it was written, whatever happened to it
     * since. For audit and history, never for access decisions.
     */
    async isAuthentic(id: string): Promise<boolean> {
        let ref: AuthorityId;
        try {
            ref = toAuthorityId(id);
        } catch {
            return false;
        }
        const known = this.#authentic.get(ref);
        if (known !== undefined) return known;
        let authentic: boolean;
        try {
            await resolveAsWritten(ref, this.#store.source);
            authentic = true;
        } catch (error) {
            if (!isVerdict(error)) throw error;
            // Ids are predictable, so a record may yet be written under an unknown one.
            if (error.code === ErrorCode.UNKNOWN_GRANT || error.code === ErrorCode.UNKNOWN_DELEGATION) return false;
            authentic = false;
        }
        if (this.#authentic.size >= VERDICT_CACHE_LIMIT) {
            const oldest = this.#authentic.keys().next();
            if (!oldest.done) this.#authentic.delete(oldest.value);
        }
        this.#authentic.set(ref, authentic);
        return authentic;
    }
}
