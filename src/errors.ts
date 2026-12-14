import { ErrorCode } from "./constants.js";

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

/** Wraps anything thrown by the network layer, keeping a `MalError` as it is. */
export const networkError = (cause: unknown, details: Record<string, unknown> = {}): MalError => {
    if (cause instanceof MalError) return cause;
    const message = cause instanceof Error ? cause.message : String(cause);
    const code = /insufficient (funds|balance)/i.test(message) ? ErrorCode.INSUFFICIENT_FUNDS : ErrorCode.NETWORK_ERROR;
    return new MalError(code, message || "network error", { ...details, cause });
};
