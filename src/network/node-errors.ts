// What a MOI node's answers mean, where the SDK has to read its messages:
// storage that isn't there, and the exception a logic raised in a receipt.

import { ManifestCoder } from "js-moi-sdk";
import { ErrorCode, MalError, messageOf, networkError } from "../errors.js";

/** The part of an interaction receipt that carries a logic's exception. */
export interface ReceiptOperations {
    readonly ix_operations?: readonly { readonly data?: unknown }[];
}

/** Storage that was never written: an unknown account, one that never used the logic, a key never set. */
const NOT_FOUND = /key not found|account not found|storage tree not found/i;

/** Whether a read failed only because there is nothing there: read it as empty. */
export const isNotFound = (error: unknown): boolean => NOT_FOUND.test(messageOf(error));

/** What `read` returns, or null when there is nothing there. Any other failure is a network error. */
export const readOrNull = async <T>(read: () => Promise<T>, details: Record<string, unknown>): Promise<T | null> => {
    try {
        return await read();
    } catch (error) {
        if (isNotFound(error)) return null;
        throw networkError(error, details);
    }
};

const OUT_OF_FUEL = /meter ?exhausted|effort exhausted|out of fuel/i;

/** The AuthorityRegistry's exception classes, by the code the SDK reports. */
const REGISTRY_EXCEPTIONS: Readonly<Record<string, ErrorCode>> = {
    InvalidShape: ErrorCode.INVALID_SHAPE,
    UnknownGrant: ErrorCode.UNKNOWN_GRANT,
    UnknownDelegation: ErrorCode.UNKNOWN_DELEGATION,
    NotAuthorizedToRevoke: ErrorCode.NOT_AUTHORIZED_TO_REVOKE,
    AlreadyRevoked: ErrorCode.ALREADY_REVOKED,
};

/** The exception a logic raised, by class name and message, or null when it raised none. */
export const exceptionIn = (receipt: ReceiptOperations): { name: string; message: string } | null => {
    const raw = receipt.ix_operations
        ?.map((op) => (op.data as { error?: string } | null | undefined)?.error)
        .find((error): error is string => !!error && error !== "0x");
    if (!raw) return null;
    const decoded = decodeException(raw);
    return { name: decoded?.class?.split(/[.:]+/).pop() ?? "", message: decoded?.error || raw };
};

const decodeException = (raw: string): ReturnType<typeof ManifestCoder.decodeException> => {
    try {
        return ManifestCoder.decodeException(raw);
    } catch {
        return null; // An undecodable exception is still a failure; it is reported raw.
    }
};

/** The logic's exception in a receipt as a MalError, or null when it raised none. */
export const receiptError = (receipt: ReceiptOperations, details: Record<string, unknown>): MalError | null => {
    const exception = exceptionIn(receipt);
    if (!exception) return null;
    const { name, message } = exception;
    if (OUT_OF_FUEL.test(`${name} ${message}`)) {
        return new MalError(ErrorCode.NETWORK_ERROR, `out of fuel: ${message}`, { ...details, outOfFuel: true });
    }
    const code = REGISTRY_EXCEPTIONS[name];
    return code ? new MalError(code, message, details) : networkError(new Error(message), details);
};
