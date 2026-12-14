import type { RegistryBackend, RegistryWrite, Written } from "../backend/backend.js";
import { ErrorCode } from "../constants.js";
import { MalError } from "../errors.js";
import type { Account, Estimate, WriteOverrides } from "../types.js";

/** A registry write, with an `estimate` companion that takes the same arguments and sends nothing. */
export interface WriteMethod<I, R> {
    (input: I, overrides?: WriteOverrides): Promise<R>;
    estimate(input: I, overrides?: WriteOverrides): Promise<Estimate>;
}

/**
 * Builds a write from `prepare`, which runs every local check and returns the
 * call to make, and `finish`, which shapes the result.
 */
export const writeMethod = <I, R>(
    registry: RegistryBackend,
    prepare: (input: I, sender: Account) => Promise<RegistryWrite>,
    finish: (written: Written) => R,
): WriteMethod<I, R> => {
    const sender = (): Account => registry.account ?? (() => {
        throw new MalError(ErrorCode.READ_ONLY_CLIENT, "this client has no signer; connect with a Signer to write");
    })();
    const method = async (input: I, overrides?: WriteOverrides) => finish(await registry.write(await prepare(input, sender()), overrides));
    method.estimate = async (input: I, overrides?: WriteOverrides) => registry.estimate(await prepare(input, sender()), overrides);
    return method;
};
