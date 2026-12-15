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

/** Every failure the SDK reports: bad input, a refused check, the registry, or the network. */
export class MalError extends Error {
    override readonly name = "MalError";

    constructor(
        readonly code: ErrorCode,
        message: string = code,
        /** Context, such as `path` for a malformed field or `hash` for a sent interaction. */
        readonly details: Readonly<Record<string, unknown>> = {},
    ) {
        super(message);
    }
}

/** Whether `error` is a `MalError`, optionally with the given code. */
export const isMalError = (error: unknown, code?: ErrorCode): error is MalError =>
    error instanceof MalError && (code === undefined || error.code === code);

export const fail = (code: ErrorCode, message?: string, details?: Record<string, unknown>): never => {
    throw new MalError(code, message, details);
};

export const invalidShape = (path: string, problem: string): MalError =>
    new MalError(ErrorCode.INVALID_SHAPE, `${path} ${problem}`, { path });

export const invalidArgument = (message: string): MalError => new MalError(ErrorCode.INVALID_ARGUMENT, message);

/** `value`, refused unless it is a non-negative safe integer. */
export const nonNegativeInteger = (value: number, name: string): number => {
    if (!Number.isSafeInteger(value) || value < 0) throw invalidArgument(`${name} must be a non-negative integer`);
    return value;
};

export const readOnlyClient = (): MalError =>
    new MalError(ErrorCode.READ_ONLY_CLIENT, "this client has no signer; connect with a Signer to write");

/** The message of anything thrown. */
export const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** Wraps anything thrown by the network layer, keeping a `MalError` as it is. */
export const networkError = (cause: unknown, details: Record<string, unknown> = {}): MalError => {
    if (cause instanceof MalError) return cause;
    const message = messageOf(cause);
    const code = /insufficient (funds|balance)/i.test(message) ? ErrorCode.INSUFFICIENT_FUNDS : ErrorCode.NETWORK_ERROR;
    return new MalError(code, message || "network error", { ...details, cause });
};
