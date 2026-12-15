// The data model. Records are plain readonly data; the client and its resources hold the connection.

import type { InteractionObject, Signature, Wallet } from "js-moi-sdk";
import type { ErrorCode } from "./errors.js";

/** A MOI account: `0x` and 64 lowercase hex digits. */
export type Account = `0x${string}`;
/** An account as a DID: `did:moi:` and the account's 64 hex digits. */
export type DID = `did:moi:${string}`;
/** `grt_<issuer hex>_<n>`: the issuer's n-th grant. */
export type GrantId = `grt_${string}_${number}`;
/** `del_<issuer hex>_<n>`: the issuer's n-th delegation. */
export type DelegationId = `del_${string}_${number}`;
/** A grant or a delegation: what an agent presents as its authority. */
export type AuthorityId = GrantId | DelegationId;
/** `agent_<n>`, assigned by the agent registry. */
export type AgentId = `agent_${number}`;

// --- Scope -----------------------------------------------------------------------

export type ConstraintValue =
    | { readonly kind: "string"; readonly value: string } // must match exactly
    | { readonly kind: "number"; readonly value: number } // a ceiling per request
    | { readonly kind: "boolean"; readonly value: boolean } // must match exactly
    | { readonly kind: "strings"; readonly value: readonly string[] } // allow-list
    | { readonly kind: "numbers"; readonly value: readonly number[] } // allow-list
    | { readonly kind: "ref"; readonly value: string }; // opaque: the service's resolver decides

export type ConstraintKind = ConstraintValue["kind"];

/** What may be done with one resource. */
export interface ScopeEntry {
    readonly resource: string;
    readonly actions: readonly string[];
    readonly constraints: Readonly<Record<string, ConstraintValue>>;
}

// --- Records -----------------------------------------------------------------------

/** Worked out on read: `revoked` wins over `expired`. */
export type RecordStatus = "active" | "revoked" | "expired";

export interface Grant {
    readonly grantId: GrantId;
    /** The purpose, from the service's manifest; matched exactly. */
    readonly context: string;
    /** Who gave it: the account that wrote it. */
    readonly grantorDid: DID;
    /** Who received it; each holds the full scope. */
    readonly grantees: readonly DID[];
    readonly scope: readonly ScopeEntry[];
    /** 0 means it cannot be passed on. */
    readonly maxDelegationDepth: number;
    /** Epoch seconds, as are all times. */
    readonly createdAt: number;
    readonly expiresAt: number;
    readonly revokedAt: number | null;
    readonly status: RecordStatus;
}

export interface Delegation {
    readonly delegationId: DelegationId;
    /** The grant at the top, which supplies the context. */
    readonly grantId: GrantId;
    readonly parentId: AuthorityId;
    /** 1 for a direct child of the grant. */
    readonly depth: number;
    /** Who passed it on: the account that wrote it. */
    readonly delegatorDid: DID;
    readonly delegateeDid: DID;
    /** Never wider than the parent's. */
    readonly scope: readonly ScopeEntry[];
    readonly canDelegate: boolean;
    readonly createdAt: number;
    /** Never later than the parent's. */
    readonly expiresAt: number;
    readonly revokedAt: number | null;
    readonly status: RecordStatus;
}

/** What a grant or delegation allows right now, proven link by link. */
export interface ResolvedAuthority {
    readonly grantId: GrantId;
    /** The grant's. */
    readonly context: string;
    /** The grant's: who is accountable. */
    readonly grantorDid: DID;
    /** Who may act: the grantees, or the leaf delegation's delegatee. */
    readonly actorBinding: readonly DID[];
    /** The leaf's, which is the narrowest. */
    readonly scope: readonly ScopeEntry[];
    readonly maxDelegationDepth: number;
    /** The leaf's. */
    readonly expiresAt: number;
    /** Leaf first, the grant last. */
    readonly chain: readonly AuthorityId[];
}

/** What a service accepts, published by convention at `https://<domain>/.well-known/mal.json`. */
export interface AuthorityManifest {
    readonly context: string;
    readonly resources: Readonly<
        Record<
            string,
            {
                readonly actions: readonly string[];
                readonly constraints: Readonly<Record<string, ConstraintKind>>;
            }
        >
    >;
}

// --- Inputs ------------------------------------------------------------------------

/** Who receives a grant: DIDs, or a registered agent. Exactly one. */
export type GrantRecipient =
    | {
          /** Who receives it, 1 to 32 DIDs. */
          readonly grantees: readonly string[];
          readonly agentId?: never;
      }
    | {
          /** A registered, active agent to receive it. */
          readonly agentId: string;
          readonly grantees?: never;
      };

export type CreateGrantInput = GrantRecipient & {
    /** The service's context, from its manifest. */
    readonly context: string;
    readonly scope: readonly ScopeEntry[];
    /** 0 to 16; 0 means it cannot be passed on. */
    readonly maxDelegationDepth: number;
    /** In the future. A grant can't be renewed; issue a new one before it runs out. */
    readonly expiresAt: number;
    /** When given, the scope must use only what the service accepts. */
    readonly manifest?: AuthorityManifest;
};

export interface CreateDelegationInput {
    /** The grant or delegation this one narrows. */
    readonly parentId: string;
    readonly delegateeDid: string;
    /** Each entry must sit inside one parent entry and keep all of its constraint keys. */
    readonly scope: readonly ScopeEntry[];
    /** Default `false`. */
    readonly canDelegate?: boolean;
    /** No later than the parent's. */
    readonly expiresAt: number;
}

// --- Agents ------------------------------------------------------------------------

export type AgentStatus = "ACTIVE" | "PAUSED" | "DEPRECATED";

export interface AgentProfile {
    readonly agentId: AgentId;
    readonly owner: Account;
    /** The account the agent signs with; its DID is `didOf(wallet)`. */
    readonly wallet: Account;
    /** `DEPRECATED` is final. */
    readonly status: AgentStatus;
    readonly url: string;
    readonly cardUri: string;
    readonly score: bigint;
    readonly createdAt: number;
    readonly updatedAt: number;
}

// --- Verifying ---------------------------------------------------------------------

export interface AuthorizeRequest {
    /** The grant or delegation the agent presents. */
    readonly ref: string;
    /** The caller, as proven by the service's own transport. */
    readonly agentDid: string;
    /** The service's own context. */
    readonly context: string;
    readonly resource: string;
    readonly action: string;
    /** Constraint inputs, taken from the operation itself, never from the agent's claims. */
    readonly values?: Readonly<Record<string, unknown>>;
    /** The caller's agent, when it is registered. */
    readonly agentId?: string;
}

/** What a `ref` resolver decides on. */
export interface RefCheck {
    /** The constraint's key. */
    readonly constraint: string;
    /** The reference, exactly as the authority holds it. */
    readonly value: string;
    readonly request: AuthorizeRequest;
    readonly authority: ResolvedAuthority;
}

/**
 * Resolves what a `ref` constraint points to and decides whether the request
 * satisfies it. Only `true` allows; a throw makes `authorize` throw.
 */
export type RefResolver = (check: RefCheck) => boolean | Promise<boolean>;

export interface AuthorizeOptions {
    /** Require a registered, active agent. Default `true`; set `false` to accept plain DIDs. */
    readonly requireAgent?: boolean;
    /** A resolver for each `ref` constraint key. A `ref` with no resolver refuses the request. */
    readonly refs?: Readonly<Record<string, RefResolver>>;
}

/** A constraint a request breaks, and how. */
export interface Breach {
    readonly constraint: string;
    readonly reason: string;
}

export type AuthorizeResult =
    | { readonly ok: true; readonly authority: ResolvedAuthority; readonly agent: AgentProfile | null }
    | {
          readonly ok: false;
          readonly code: ErrorCode;
          readonly reason: string;
          /** For OUT_OF_SCOPE: every constraint the request breaks, in key order. Empty when the action isn't granted. */
          readonly breaches?: readonly Breach[];
      };

// --- Events ------------------------------------------------------------------------

export type RegistryEvent =
    | { readonly name: "GrantCreated"; readonly grantId: GrantId; readonly grantorDid: DID; readonly context: string }
    | { readonly name: "GrantRevoked"; readonly grantId: GrantId }
    | {
          readonly name: "DelegationCreated";
          readonly delegationId: DelegationId;
          readonly grantId: GrantId;
          readonly delegatorDid: DID;
          readonly delegateeDid: DID;
      }
    | { readonly name: "DelegationRevoked"; readonly delegationId: DelegationId };

/** An event, with where it was recorded. */
export type RecordedEvent = RegistryEvent & {
    /** The account whose write emitted it. */
    readonly account: Account;
    /** That account's height. */
    readonly height: number;
    readonly ixHash: string;
};

// --- Writes and pages --------------------------------------------------------------

/**
 * Pays the fuel for someone else's write. Storage collateral still comes from
 * the sender. Use the object form for a remote sponsor that signs the exact
 * interaction it is shown.
 */
export type FeePayer = Wallet | { readonly account: string; sign(interaction: InteractionObject): Promise<Signature[]> };

export interface WriteOverrides {
    /** Default: the client's `fuelPrice`. */
    readonly fuelPrice?: number;
    /** Default: simulated, plus a margin. */
    readonly fuelLimit?: number;
    readonly feePayer?: FeePayer;
    /** How long to wait for the receipt. Default 120,000. */
    readonly timeoutMs?: number;
}

/** Agent registry writes go through js-moi-agent-registry, which takes fuel settings only. */
export type AgentWriteOverrides = Pick<WriteOverrides, "fuelPrice" | "fuelLimit">;

export interface WriteResult {
    readonly hash: string;
    readonly fuelUsed: number;
}

export interface Estimate {
    readonly fuel: number;
    /** KMOI locked for the storage the write adds, in anu. */
    readonly collateral: bigint;
}

export interface Page<T> {
    readonly items: readonly T[];
    readonly total: number;
}

export interface PageOptions {
    /** Default 0. */
    readonly offset?: number;
    /** Default 50, or the list's maximum when lower. */
    readonly limit?: number;
}
