/** Bounds on records and requests. The registry enforces the counts; the SDK and the resolver enforce the rest. */
export const LIMITS = {
    maxScopeEntries: 64,
    maxActionsPerEntry: 64,
    maxConstraintsPerEntry: 32,
    maxGrantees: 32,
    maxDelegationDepth: 16,
    /** UTF-8 bytes in any string a record stores. */
    maxStringBytes: 256,
    /** Values in a `strings` or `numbers` constraint. */
    maxListValues: 64,
    /** UTF-8 bytes of every string in a scope, plus 8 per number. */
    maxScopeBytes: 16_384,
    /** Ids per `grants.list` or `delegations.list` page. */
    maxPageSize: 500,
    /** Ids per `agents.list` page, the agent registry's own cap. */
    maxAgentPageSize: 25,
} as const;

/** Every code a `MalError` can carry. */
export const ErrorCode = {
    // Input
    INVALID_SHAPE: "INVALID_SHAPE",
    INVALID_ARGUMENT: "INVALID_ARGUMENT",
    READ_ONLY_CLIENT: "READ_ONLY_CLIENT",

    // Delegating
    UNKNOWN_PARENT: "UNKNOWN_PARENT",
    PARENT_REVOKED: "PARENT_REVOKED",
    PARENT_EXPIRED: "PARENT_EXPIRED",
    NOT_HOLDER: "NOT_HOLDER",
    DEPTH_VIOLATION: "DEPTH_VIOLATION",
    DELEGATION_NOT_PERMITTED: "DELEGATION_NOT_PERMITTED",
    SCOPE_ESCALATION: "SCOPE_ESCALATION",

    // Revoking
    NOT_AUTHORIZED_TO_REVOKE: "NOT_AUTHORIZED_TO_REVOKE",
    ALREADY_REVOKED: "ALREADY_REVOKED",

    // Resolving
    UNKNOWN_GRANT: "UNKNOWN_GRANT",
    UNKNOWN_DELEGATION: "UNKNOWN_DELEGATION",
    GRANT_REVOKED: "GRANT_REVOKED",
    GRANT_EXPIRED: "GRANT_EXPIRED",
    DELEGATION_REVOKED: "DELEGATION_REVOKED",
    DELEGATION_EXPIRED: "DELEGATION_EXPIRED",
    BROKEN_CHAIN: "BROKEN_CHAIN",

    // Authorizing
    CONTEXT_MISMATCH: "CONTEXT_MISMATCH",
    OUT_OF_SCOPE: "OUT_OF_SCOPE",
    AGENT_NOT_REGISTERED: "AGENT_NOT_REGISTERED",
    AGENT_NOT_ACTIVE: "AGENT_NOT_ACTIVE",

    // Agent registry
    NOT_OWNER: "NOT_OWNER",
    AGENT_DEPRECATED: "AGENT_DEPRECATED",
    AGENT_LIMIT: "AGENT_LIMIT",
    UPLOADER_REQUIRED: "UPLOADER_REQUIRED",
    UPLOAD_FAILED: "UPLOAD_FAILED",

    // Network
    INSUFFICIENT_FUNDS: "INSUFFICIENT_FUNDS",
    RECEIPT_TIMEOUT: "RECEIPT_TIMEOUT",
    STATE_REVERTED: "STATE_REVERTED",
    NETWORK_ERROR: "NETWORK_ERROR",
} as const;

export type ErrorCode = (typeof ErrorCode)[keyof typeof ErrorCode];
