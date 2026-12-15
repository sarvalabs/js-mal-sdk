// Sending one logic call as an interaction: simulate, size the fuel, sign
// (with a fee payer when asked), submit, and check the receipt.

import { type InteractionObject, LockType, type Signature, type Wallet } from "js-moi-sdk";
import { toAccount } from "../core/ids.js";
import { ErrorCode, MalError, messageOf, networkError } from "../errors.js";
import type { Account, FeePayer, WriteOverrides } from "../types.js";
import { accountOfSigner } from "./logic.js";
import { type ReceiptOperations, receiptError } from "./node-errors.js";

/** The parts of an interaction receipt the SDK reads. */
interface Receipt extends ReceiptOperations {
    readonly status: number;
    readonly fuel_used: string | number;
}

interface SubmittedInteraction {
    readonly hash: string;
    wait(timeoutSeconds?: number): Promise<Receipt>;
    result(timeoutSeconds?: number): Promise<{ output?: unknown }>;
}

/** A routine call, as js-moi-sdk's LogicDriver builds it. */
export interface RoutineCall {
    call(option?: object): Promise<{ receipt: Receipt }>;
    send(option?: object): Promise<SubmittedInteraction>;
    ixData(option?: object): Promise<InteractionObject>;
}

interface InteractionResult {
    readonly hash: string;
    readonly fuelUsed: number;
    /** What the routine returned. */
    readonly output: Record<string, unknown>;
}

/** The node runs read calls, and so simulations, under this much fuel at most. */
const SIMULATION_FUEL = 100_000;
/** Sent when a simulation runs out of fuel; the unused part is refunded. */
const FALLBACK_FUEL = 2_000_000;
const FUEL_MARGIN = 1.2;
const DEFAULT_TIMEOUT_MS = 120_000;
const SUBMIT_RETRIES = 2;
const RETRY_DELAY_MS = 500;

/** Rejections that happen before execution, which are safe to send again. */
const RETRYABLE_SUBMIT = /nonce|sequence|replacement/i;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// js-moi-sdk numbers an interaction from the sender's pending count, so two
// submissions from one account at the same moment would take the same number.
// Each account submits one at a time, across every client in the process;
// waiting for receipts still overlaps.
const queues = new Map<Account, Promise<unknown>>();

const oneAtATime = <T>(account: Account, task: () => Promise<T>): Promise<T> => {
    const next = (queues.get(account) ?? Promise.resolve()).catch(() => {}).then(task);
    const settled = next.catch(() => {});
    queues.set(account, settled);
    void settled.then(() => {
        if (queues.get(account) === settled) queues.delete(account);
    });
    return next;
};

/** A fee payer that is a wallet, rather than a remote signer. */
const isWallet = (payer: FeePayer): payer is Wallet => "signRawInteractionObject" in payer;

const payerAccount = async (payer: FeePayer): Promise<Account> => (isWallet(payer) ? accountOfSigner(payer) : toAccount(payer.account));

const payerSignatures = (payer: FeePayer, interaction: InteractionObject): Promise<Signature[]> =>
    isWallet(payer) ? payer.signRawInteractionObject(interaction, payer.signingAlgorithms.ecdsa_secp256k1) : payer.sign(interaction);

export class InteractionSender {
    /**
     * The registry logic is declared NoLock: it keeps no logic state, so
     * writes from different accounts never queue on it.
     */
    readonly #participants: readonly object[];

    constructor(
        readonly account: Account,
        logicId: Account,
        private readonly fuelPrice: number,
    ) {
        this.#participants = [{ id: logicId, lock_type: LockType.NO_LOCK }];
    }

    /** Fuel the call uses, from a simulation, or null when it needs more than a simulation allows. Throws the logic's error, which costs nothing. */
    async simulate(routine: RoutineCall, operation: string): Promise<number | null> {
        const details = { operation, stage: "simulate" };
        let receipt: Receipt;
        try {
            ({ receipt } = await routine.call({
                fuel_price: this.fuelPrice,
                fuel_limit: SIMULATION_FUEL,
                participants: this.#participants,
            }));
        } catch (error) {
            throw networkError(error, details);
        }
        const failure = receiptError(receipt, details);
        if (failure?.details.outOfFuel) return null;
        if (failure) throw failure;
        return Number(receipt.fuel_used);
    }

    async send(routine: RoutineCall, operation: string, overrides: WriteOverrides = {}): Promise<InteractionResult> {
        const option = {
            fuel_price: overrides.fuelPrice ?? this.fuelPrice,
            fuel_limit: overrides.fuelLimit ?? (await this.#fuelLimit(routine, operation)),
            participants: this.#participants,
        };
        const submitted = await oneAtATime(this.account, () => this.#submit(routine, operation, option, overrides.feePayer));
        const details = { operation, hash: submitted.hash };
        const timeoutSeconds = Math.ceil((overrides.timeoutMs ?? DEFAULT_TIMEOUT_MS) / 1000);

        let receipt: Receipt;
        let output: unknown;
        try {
            receipt = await submitted.wait(timeoutSeconds);
            if (Number(receipt.status) === 0) ({ output } = await submitted.result(timeoutSeconds));
        } catch (error) {
            throw new MalError(
                ErrorCode.RECEIPT_TIMEOUT,
                `no receipt for ${submitted.hash} yet; it may still commit, so check before sending again`,
                { ...details, cause: error },
            );
        }

        const fuelUsed = Number(receipt.fuel_used);
        const failure = receiptError(receipt, { ...details, fuelUsed });
        if (failure) throw failure;
        if (Number(receipt.status) !== 0) {
            throw new MalError(
                ErrorCode.STATE_REVERTED,
                `${operation} ran, but the network discarded its writes (status ${receipt.status}); the sender may lack KMOI for the storage`,
                { ...details, fuelUsed },
            );
        }
        return { hash: submitted.hash, fuelUsed, output: (output ?? {}) as Record<string, unknown> };
    }

    /** A fuel limit from a simulation, with a margin. */
    async #fuelLimit(routine: RoutineCall, operation: string): Promise<number> {
        const used = await this.simulate(routine, operation);
        return used === null ? FALLBACK_FUEL : Math.ceil(used * FUEL_MARGIN);
    }

    /** Signs and submits. Only a rejection before execution is retried, so a write is never duplicated. */
    async #submit(routine: RoutineCall, operation: string, option: object, payer: FeePayer | undefined): Promise<SubmittedInteraction> {
        for (let attempt = 0; ; attempt++) {
            try {
                if (!payer) return await routine.send(option);
                const fee_payer = await payerAccount(payer);
                const interaction = await routine.ixData({ ...option, fee_payer });
                const participantSignatures = await payerSignatures(payer, interaction);
                return await routine.send({ ...option, fee_payer, sequence: interaction.sender.sequence, participantSignatures });
            } catch (error) {
                if (attempt >= SUBMIT_RETRIES || !RETRYABLE_SUBMIT.test(messageOf(error))) {
                    throw networkError(error, { operation, stage: "submit" });
                }
                await sleep(RETRY_DELAY_MS * (attempt + 1));
            }
        }
    }
}
