// Sending one logic call as an interaction: simulate, size the fuel, sign
// (with a fee payer when asked), submit, and check the receipt.

import { LockType, ManifestCoder, type InteractionObject, type Signature } from "js-moi-sdk";
import { ErrorCode } from "../constants.js";
import { MalError, networkError } from "../errors.js";
import { toAccount } from "../core/ids.js";
import type { Account, FeePayer, WriteOverrides } from "../types.js";

/** The parts of an interaction receipt the SDK reads. */
interface Receipt {
    status: number;
    fuel_used: string | number;
    ix_operations?: readonly { data?: unknown }[];
}

/** A routine call, as js-moi-sdk's LogicDriver builds it. */
export interface RoutineCall {
    call(option?: object): Promise<{ receipt: Receipt }>;
    send(option?: object): Promise<{ hash: string; wait(timeoutSeconds?: number): Promise<Receipt>; result(timeoutSeconds?: number): Promise<{ output?: unknown }> }>;
    ixData(option?: object): Promise<InteractionObject>;
}

export interface Sent {
    readonly hash: string;
    readonly fuelUsed: number;
    readonly output: Record<string, unknown>;
}

/** The node runs read calls, and so simulations, under this much fuel at most. */
const SIMULATION_FUEL = 100_000;
/** Sent when a simulation runs out of fuel; the unused part is refunded. */
const FALLBACK_FUEL = 2_000_000;
const FUEL_MARGIN = 1.2;
const DEFAULT_TIMEOUT_MS = 120_000;
const SUBMIT_RETRIES = 2;

const METER_EXHAUSTED = /meter ?exhausted|effort exhausted|out of fuel/i;
/** Rejections that happen before execution, which are safe to send again. */
const RETRYABLE_SUBMIT = /nonce|sequence|replacement/i;

/** The registry's error classes, by the code the SDK reports. */
const CONTRACT_ERRORS: Readonly<Record<string, ErrorCode>> = {
    InvalidShape: ErrorCode.INVALID_SHAPE,
    UnknownGrant: ErrorCode.UNKNOWN_GRANT,
    UnknownDelegation: ErrorCode.UNKNOWN_DELEGATION,
    NotAuthorizedToRevoke: ErrorCode.NOT_AUTHORIZED_TO_REVOKE,
    AlreadyRevoked: ErrorCode.ALREADY_REVOKED,
};

/** The logic's exception in a receipt, as a MalError, or null when there is none. */
const decodeException = (raw: string): { class?: string; error?: string } | null => {
    try {
        return ManifestCoder.decodeException(raw) as { class?: string; error?: string } | null;
    } catch {
        return null; // An undecodable exception is still a failure; it is reported raw.
    }
};

export const receiptError = (receipt: Receipt, details: Record<string, unknown>): MalError | null => {
    const raw = receipt.ix_operations
        ?.map((op) => (op.data as { error?: string } | null | undefined)?.error)
        .find((error): error is string => !!error && error !== "0x");
    if (!raw) return null;
    const exception = decodeException(raw);
    const name = (exception?.class ?? "").split(/[.:]+/).pop() ?? "";
    const message = exception?.error || raw;
    if (METER_EXHAUSTED.test(`${name} ${message}`)) return new MalError(ErrorCode.NETWORK_ERROR, `out of fuel: ${message}`, { ...details, outOfFuel: true });
    return CONTRACT_ERRORS[name] ? new MalError(CONTRACT_ERRORS[name], message, details) : networkError(new Error(message), details);
};

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// js-moi-sdk numbers an interaction from the sender's pending count, so two
// submissions from one account at the same moment would take the same number.
// Each account submits one at a time, across every client in the process;
// waiting for receipts still overlaps.
const queues = new Map<string, Promise<unknown>>();
const oneAtATime = <T>(account: string, task: () => Promise<T>): Promise<T> => {
    const next = (queues.get(account) ?? Promise.resolve()).catch(() => {}).then(task);
    const settled = next.catch(() => {});
    queues.set(account, settled);
    void settled.then(() => {
        if (queues.get(account) === settled) queues.delete(account);
    });
    return next;
};

const payerAccount = async (payer: FeePayer): Promise<Account> =>
    "signRawInteractionObject" in payer ? toAccount((await payer.getIdentifier()).toHex()) : toAccount(payer.account);

const payerSignatures = (payer: FeePayer, interaction: InteractionObject): Promise<Signature[]> =>
    "signRawInteractionObject" in payer
        ? payer.signRawInteractionObject(interaction, payer.signingAlgorithms.ecdsa_secp256k1)
        : payer.sign(interaction);

export class Writer {
    constructor(
        readonly sender: Account,
        private readonly logicId: Account,
        private readonly fuelPrice: number,
    ) {}

    /**
     * The registry logic is declared NoLock: it keeps no logic state, so
     * writes from different accounts never queue on it.
     */
    private get participants() {
        return [{ id: this.logicId, lock_type: LockType.NO_LOCK }];
    }

    /** Fuel the call uses, from a simulation. Throws the logic's error, which costs nothing. */
    async simulate(routine: RoutineCall, label: string): Promise<number | null> {
        let receipt: Receipt;
        try {
            ({ receipt } = await routine.call({ fuel_price: this.fuelPrice, fuel_limit: SIMULATION_FUEL, participants: this.participants }));
        } catch (error) {
            throw networkError(error, { operation: label, stage: "simulate" });
        }
        const error = receiptError(receipt, { operation: label, stage: "simulate" });
        if (error?.details.outOfFuel) return null;
        if (error) throw error;
        return Number(receipt.fuel_used);
    }

    async send(routine: RoutineCall, label: string, overrides: WriteOverrides = {}): Promise<Sent> {
        const fuelPrice = overrides.fuelPrice ?? this.fuelPrice;
        let fuelLimit = overrides.fuelLimit;
        if (fuelLimit === undefined) {
            const used = await this.simulate(routine, label);
            fuelLimit = used === null ? FALLBACK_FUEL : Math.ceil(used * FUEL_MARGIN);
        }
        const option = { fuel_price: fuelPrice, fuel_limit: fuelLimit, participants: this.participants };
        const response = await oneAtATime(this.sender, () => this.submit(routine, label, option, overrides.feePayer));

        const timeoutMs = overrides.timeoutMs ?? DEFAULT_TIMEOUT_MS;
        const details = { operation: label, hash: response.hash };
        let receipt: Receipt;
        let output: unknown;
        try {
            receipt = await response.wait(Math.ceil(timeoutMs / 1000));
            ({ output } = receipt.status === 0 ? await response.result(Math.ceil(timeoutMs / 1000)) : { output: undefined });
        } catch (error) {
            throw new MalError(
                ErrorCode.RECEIPT_TIMEOUT,
                `no receipt for ${response.hash} yet; it may still commit, so check before sending again`,
                { ...details, cause: error },
            );
        }
        const fuelUsed = Number(receipt.fuel_used);
        const failure = receiptError(receipt, { ...details, fuelUsed });
        if (failure) throw failure;
        if (Number(receipt.status) !== 0) {
            throw new MalError(
                ErrorCode.STATE_REVERTED,
                `${label} ran, but the network discarded its writes (status ${receipt.status}); the sender may lack KMOI for the storage`,
                { ...details, fuelUsed },
            );
        }
        return { hash: response.hash, fuelUsed, output: (output ?? {}) as Record<string, unknown> };
    }

    /** Signs and submits. Only a rejection before execution is retried, so a write is never duplicated. */
    private async submit(routine: RoutineCall, label: string, option: object, payer: FeePayer | undefined) {
        for (let attempt = 0; ; attempt++) {
            try {
                if (!payer) return await routine.send(option);
                const fee_payer = await payerAccount(payer);
                const interaction = await routine.ixData({ ...option, fee_payer });
                const participantSignatures = await payerSignatures(payer, interaction);
                return await routine.send({ ...option, fee_payer, sequence: interaction.sender.sequence, participantSignatures });
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                if (attempt >= SUBMIT_RETRIES || !RETRYABLE_SUBMIT.test(message)) {
                    throw networkError(error, { operation: label, stage: "submit" });
                }
                await sleep(500 * (attempt + 1));
            }
        }
    }
}
