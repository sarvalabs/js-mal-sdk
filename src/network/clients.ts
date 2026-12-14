// The seam between the SDK and the network. The client and its resources speak
// only to these interfaces; `moi-*.ts` implement them on a MOI network, and the
// tests' test/helpers/memory-network.js in memory, with the same rules and errors.

import type { RecordKind } from "../core/ids.js";
import type { DelegationBody, GrantBody } from "../core/record-codec.js";
import type {
    Account,
    AgentId,
    AgentProfile,
    AgentStatus,
    AgentWriteOverrides,
    AuthorityId,
    DelegationId,
    Estimate,
    GrantId,
    Page,
    RecordedEvent,
    WriteOverrides,
} from "../types.js";

/** A call to one of the registry's write endpoints. */
export type RegistryWrite =
    | { readonly endpoint: "CreateGrant"; readonly body: Omit<GrantBody, "createdAt"> }
    | { readonly endpoint: "CreateDelegation"; readonly body: Omit<DelegationBody, "createdAt"> }
    | { readonly endpoint: "RevokeGrant"; readonly id: GrantId }
    | { readonly endpoint: "RevokeDelegation"; readonly id: DelegationId };

export interface WriteOutcome {
    readonly hash: string;
    readonly fuelUsed: number;
    /** The new record's id, for a create. */
    readonly id?: AuthorityId;
}

/** The AuthorityRegistry logic, as seen by one client. */
export interface AuthorityRegistryClient {
    /** The signing account, or null on a read-only client. */
    readonly account: Account | null;
    /** Current time, epoch seconds. */
    now(): number;

    grantBody(id: GrantId): Promise<GrantBody | null>;
    delegationBody(id: DelegationId): Promise<DelegationBody | null>;
    /** When the record was revoked, or null. Never cached: it is the one thing that changes. */
    revokedAt(id: AuthorityId): Promise<number | null>;
    /** How many records of `kind` the account has written. */
    count(kind: RecordKind, account: Account): Promise<number>;

    write(call: RegistryWrite, overrides?: WriteOverrides): Promise<WriteOutcome>;
    estimate(call: RegistryWrite, overrides?: WriteOverrides): Promise<Estimate>;

    /** The account's latest height, or null when it has never been on chain. */
    height(account: Account): Promise<number | null>;
    /** The registry events from the account's writes between two heights, inclusive, oldest first. */
    events(account: Account, fromHeight: number, toHeight: number): Promise<RecordedEvent[]>;
}

export interface AgentRegistration {
    readonly url: string;
    readonly cardUri: string;
    readonly wallet: Account;
}

/** The AgentRegistryLogic, as seen by one client. */
export interface AgentRegistryClient {
    /** The signing account, or null on a read-only client. */
    readonly account: Account | null;

    profile(id: AgentId): Promise<AgentProfile | null>;
    /** One owner's agents, or every agent when `owner` is null. */
    list(owner: Account | null, offset: number, limit: number): Promise<Page<AgentId>>;
    count(): Promise<number>;

    register(registration: AgentRegistration, overrides?: AgentWriteOverrides): Promise<AgentId>;
    updateCard(id: AgentId, url: string, cardUri: string, overrides?: AgentWriteOverrides): Promise<void>;
    updateWallet(id: AgentId, wallet: Account, overrides?: AgentWriteOverrides): Promise<void>;
    setStatus(id: AgentId, status: AgentStatus, overrides?: AgentWriteOverrides): Promise<void>;
    transfer(id: AgentId, newOwner: Account, overrides?: AgentWriteOverrides): Promise<void>;
}
