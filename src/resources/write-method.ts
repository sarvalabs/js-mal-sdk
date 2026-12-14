import { readOnlyClient } from "../errors.js";
import type { AuthorityRegistryClient, RegistryWrite, WriteOutcome } from "../network/clients.js";
import type { Account, Estimate, WriteOverrides, WriteResult } from "../types.js";

/** A registry write, with an `estimate` companion that takes the same arguments and sends nothing. */
export interface WriteMethod<I, R> {
    (input: I, overrides?: WriteOverrides): Promise<R>;
    estimate(input: I, overrides?: WriteOverrides): Promise<Estimate>;
}

/** What every write returns, before any id it created. */
export const toWriteResult = ({ hash, fuelUsed }: WriteOutcome): WriteResult => ({ hash, fuelUsed });

/**
 * Builds a write from `prepare`, which runs every local check and returns the
 * call to make, and `finish`, which shapes the result.
 */
export const writeMethod = <I, R>(
    registry: AuthorityRegistryClient,
    prepare: (input: I, sender: Account) => Promise<RegistryWrite>,
    finish: (written: WriteOutcome) => R,
): WriteMethod<I, R> => {
    const prepareCall = (input: I): Promise<RegistryWrite> => {
        if (!registry.account) throw readOnlyClient();
        return prepare(input, registry.account);
    };
    const method = async (input: I, overrides?: WriteOverrides): Promise<R> => {
        const call = await prepareCall(input);
        return finish(await registry.write(call, overrides));
    };
    method.estimate = async (input: I, overrides?: WriteOverrides): Promise<Estimate> =>
        registry.estimate(await prepareCall(input), overrides);
    return method;
};
