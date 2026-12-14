// The AuthorityRegistry on a MOI network.
//
// Reads go straight to the issuer's storage with the provider, so they need no
// sender, no key and no fuel. Writes go through the signer as interactions.

import {
    LogicDriver, LogicFactory, ManifestCoder, RoutineOption, bytesToHex, hexToBytes, topicHash, type AbstractProvider, type Signer,
} from "js-moi-sdk";
import { ErrorCode } from "../constants.js";
import { MalError, invalidArgument, networkError } from "../errors.js";
import { accountOf, didOf, parseId, toAccount, type RecordKind } from "../core/ids.js";
import {
    decodeDelegationBody, decodeGrantBody, encodeDelegationBody, encodeGrantBody, toWireScope, wireParentId,
    type DelegationBody, type GrantBody,
} from "../core/records.js";
import { createdBytes, revokedBytes } from "../core/storage.js";
import { REGISTRY_MANIFEST } from "../manifest.js";
import type {
    Account, AuthorityId, DelegationId, Estimate, GrantId, RecordedEvent, RegistryEvent, WriteOverrides,
} from "../types.js";
import type { RegistryBackend, RegistryWrite, Written } from "./backend.js";
import { isAbsent } from "./node.js";
import { Writer, receiptError, type RoutineCall } from "./writer.js";

type Manifest = { elements: { kind: string; data: { name?: string; mode?: string; fields?: unknown } }[] };

/** The node limits a log query to this many heights. */
const LOG_WINDOW = 10;
const EVENT_NAMES = ["GrantCreated", "GrantRevoked", "DelegationCreated", "DelegationRevoked"] as const;
const EVENT_BY_TOPIC = new Map<string, (typeof EVENT_NAMES)[number]>(EVENT_NAMES.map((name) => [topicHash(name), name]));

/** What reads depend on: the actor state, the stored classes and the events. */
const layoutOf = (manifest: Manifest): string =>
    JSON.stringify(manifest.elements
        .filter((element) => (element.kind === "state" && element.data.mode === "actor") || element.kind === "class" || element.kind === "event")
        .map((element) => [element.kind, element.data.name ?? element.data.mode, element.data.fields]));

/** A log as the node returns it: `id` is the account it was emitted to, `logic_id` the logic that emitted it. */
interface EmittedLog {
    readonly id?: string;
    readonly logic_id?: string;
    readonly topics: string[];
    readonly data: string;
    readonly ts_hash: string;
    readonly participants?: readonly { readonly id?: string; readonly height?: string | number }[];
}

/** The interactions an account sent in one tesseract, with whether each succeeded. */
type Sent = readonly { readonly hash: string; readonly ok: boolean }[];

/** An account as the contract emits it, raw bytes, in hex. */
const toHex = (value: unknown): string => (value instanceof Uint8Array ? bytesToHex(value) : String(value));

const toBytes = (value: unknown): Uint8Array => {
    if (value instanceof Uint8Array) return value;
    if (typeof value === "string") return hexToBytes(value);
    throw new MalError(ErrorCode.BROKEN_CHAIN, "stored record is not bytes");
};

const toCount = (value: unknown): number => {
    const count = Number(value ?? 0);
    if (!Number.isSafeInteger(count) || count < 0) throw new MalError(ErrorCode.NETWORK_ERROR, `unexpected stored count ${String(value)}`);
    return count;
};

export interface MoiRegistryOptions {
    readonly fuelPrice: number;
}

export class MoiRegistry implements RegistryBackend {
    readonly account: Account | null;
    readonly #provider: AbstractProvider;
    readonly #reader: LogicDriver;
    readonly #driver: LogicDriver | null;
    readonly #writer: Writer | null;
    readonly #coder: ManifestCoder;
    #pricePerByte: bigint | undefined;

    private constructor(
        readonly logicId: Account,
        manifest: Manifest,
        provider: AbstractProvider,
        signer: Signer | null,
        account: Account | null,
        options: MoiRegistryOptions,
    ) {
        this.account = account;
        this.#provider = provider;
        // A driver built on a bare provider reads storage without a signer.
        this.#reader = new LogicDriver(logicId, manifest as never, provider as never);
        this.#driver = signer ? new LogicDriver(logicId, manifest as never, signer) : null;
        this.#writer = account ? new Writer(account, logicId, options.fuelPrice) : null;
        this.#coder = new ManifestCoder(manifest as never);
    }

    /** Opens the registry at `logicId`, refusing a logic whose storage layout isn't this SDK's. */
    static async open(
        logicId: string, provider: AbstractProvider, signer: Signer | null, options: MoiRegistryOptions,
    ): Promise<MoiRegistry> {
        const id = toAccount(logicId);
        let manifest: Manifest;
        let account: Account | null = null;
        try {
            manifest = (await provider.getLogicManifest(id, "JSON")) as unknown as Manifest;
            if (signer) account = toAccount((await signer.getIdentifier()).toHex());
        } catch (error) {
            throw networkError(error, { logicId: id, stage: "connect" });
        }
        if (layoutOf(manifest) !== layoutOf(REGISTRY_MANIFEST as Manifest)) {
            throw invalidArgument(`${id} is not an AuthorityRegistry v2 logic`);
        }
        return new MoiRegistry(id, manifest, provider, signer, account, options);
    }

    /**
     * Deploys a new registry. It keeps no logic state, so it needs no deploy
     * endpoint. A new logic backs its own storage from `storageFund`, sent in
     * the same interaction; too little and the network reverts it, silently.
     */
    static async deploy(signer: Signer, options: { readonly fuelPrice: number; readonly storageFund: bigint }): Promise<{ logicId: Account; hash: string }> {
        try {
            const response = await new LogicFactory(REGISTRY_MANIFEST as never, signer)
                .deploy(undefined, new RoutineOption({ storageFund: options.storageFund }))
                .send({ fuel_price: options.fuelPrice, fuel_limit: 5_000_000 });
            const receipt = await response.wait();
            const failure = receiptError(receipt, { hash: response.hash, operation: "deploy" });
            if (failure) throw failure;
            const { logic_id } = (await response.result()) as { logic_id?: string };
            if (Number(receipt.status) !== 0 || !logic_id) {
                const fund = `${Number(options.storageFund) / 1e9} KMOI`;
                throw new MalError(ErrorCode.STATE_REVERTED, `the deploy reverted: the storage fund (${fund}) is likely too small`, { hash: response.hash });
            }
            return { logicId: toAccount(logic_id), hash: response.hash };
        } catch (error) {
            throw networkError(error, { stage: "deploy" });
        }
    }

    now(): number {
        return Math.floor(Date.now() / 1000);
    }

    // --- Reads ---------------------------------------------------------------------

    /** A value in `account`'s registry storage, or null when it isn't stored. */
    async #stored(account: Account, path: (b: any) => unknown): Promise<unknown> {
        try {
            return await this.#reader.actorState!.get(account, path as never);
        } catch (error) {
            if (isAbsent(error)) return null;
            throw networkError(error, { account, stage: "read" });
        }
    }

    async grantBody(id: GrantId): Promise<GrantBody | null> {
        const stored = await this.#stored(parseId(id).owner, (b) => b.entity("grants").property(id));
        return stored === null ? null : decodeGrantBody(toBytes(stored));
    }

    async delegationBody(id: DelegationId): Promise<DelegationBody | null> {
        const stored = await this.#stored(parseId(id).owner, (b) => b.entity("delegations").property(id));
        return stored === null ? null : decodeDelegationBody(toBytes(stored));
    }

    async revokedAt(id: AuthorityId): Promise<number | null> {
        const { kind, owner } = parseId(id);
        const at = toCount(await this.#stored(owner, (b) => b.entity(`${kind}_revoked_at`).property(id)));
        return at > 0 ? at : null;
    }

    async count(kind: RecordKind, account: Account): Promise<number> {
        return toCount(await this.#stored(account, (b) => b.entity(`${kind}_count`)));
    }

    // --- Writes --------------------------------------------------------------------

    #routine(call: RegistryWrite): RoutineCall {
        if (!this.#driver) throw new MalError(ErrorCode.READ_ONLY_CLIENT, "this client has no signer");
        const routines = this.#driver.routines as Record<string, (...args: unknown[]) => RoutineCall>;
        switch (call.endpoint) {
            case "CreateGrant": {
                const { body } = call;
                return routines.CreateGrant!(body.context, body.grantees.map(accountOf), toWireScope(body.scope), body.maxDelegationDepth, body.expiresAt);
            }
            case "CreateDelegation": {
                const { body } = call;
                return routines.CreateDelegation!(
                    body.grantId, wireParentId(body), body.depth, accountOf(body.delegateeDid), toWireScope(body.scope), body.canDelegate, body.expiresAt,
                );
            }
            case "RevokeGrant":
                return routines.RevokeGrant!(call.id);
            case "RevokeDelegation":
                return routines.RevokeDelegation!(call.id);
        }
    }

    async write(call: RegistryWrite, overrides?: WriteOverrides): Promise<Written> {
        const routine = this.#routine(call);
        const { hash, fuelUsed, output } = await this.#writer!.send(routine, call.endpoint, overrides);
        const id = (output.grant_id ?? output.delegation_id) as AuthorityId | undefined;
        return id ? { hash, fuelUsed, id } : { hash, fuelUsed };
    }

    async estimate(call: RegistryWrite, overrides: WriteOverrides = {}): Promise<Estimate> {
        const routine = this.#routine(call);
        const fuel = overrides.fuelLimit ?? (await this.#writer!.simulate(routine, call.endpoint));
        if (fuel === null) throw new MalError(ErrorCode.NETWORK_ERROR, `${call.endpoint} needs more fuel than a simulation allows; set fuelLimit`);
        return { fuel, collateral: BigInt(await this.#bytesAdded(call)) * (await this.#price()) };
    }

    async #bytesAdded(call: RegistryWrite): Promise<number> {
        const now = this.now();
        switch (call.endpoint) {
            case "CreateGrant":
                return createdBytes(encodeGrantBody({ ...call.body, createdAt: now }), (await this.count("grant", this.account!)) === 0);
            case "CreateDelegation":
                return createdBytes(encodeDelegationBody({ ...call.body, createdAt: now }), (await this.count("delegation", this.account!)) === 0);
            default:
                return revokedBytes(now);
        }
    }

    async #price(): Promise<bigint> {
        if (this.#pricePerByte === undefined) {
            try {
                const pricing = (await this.#provider.getStoragePricing()) as unknown as { storage_price_per_byte: string | number };
                this.#pricePerByte = BigInt(pricing.storage_price_per_byte);
            } catch (error) {
                throw networkError(error, { stage: "storage pricing" });
            }
        }
        return this.#pricePerByte;
    }

    // --- Events --------------------------------------------------------------------

    async height(account: Account): Promise<number | null> {
        try {
            return Number((await this.#provider.getAccountMetaInfo(account)).height);
        } catch (error) {
            if (isAbsent(error)) return null;
            throw networkError(error, { account, stage: "height" });
        }
    }

    async events(account: Account, fromHeight: number, toHeight: number): Promise<RecordedEvent[]> {
        const events: RecordedEvent[] = [];
        const sentIn = new Map<string, Promise<Sent>>();
        for (let start = fromHeight; start <= toHeight; start += LOG_WINDOW) {
            const end = Math.min(start + LOG_WINDOW - 1, toHeight);
            let logs: EmittedLog[];
            try {
                logs = await this.#provider.getLogs({ id: account, height: [start, end], topics: [] }) as unknown as EmittedLog[];
            } catch (error) {
                throw networkError(error, { account, stage: "events", fromHeight: start, toHeight: end });
            }
            for (const log of logs) {
                // The node returns every log of an interaction the account took part in, such as one
                // it paid fees for. Keep only those this registry emitted to the account itself.
                if (log.logic_id?.toLowerCase() !== this.logicId || log.id?.toLowerCase() !== account) continue;
                const event = this.#decode(log, account);
                if (!event) continue;
                if (!sentIn.has(log.ts_hash)) sentIn.set(log.ts_hash, this.#sent(log.ts_hash, account));
                const ixHash = await this.#committed(event, await sentIn.get(log.ts_hash)!);
                if (ixHash === null) continue;
                const own = log.participants?.find((p) => p.id?.toLowerCase() === account);
                events.push({ ...event, account, height: Number(own?.height ?? start), ixHash });
            }
        }
        return events;
    }

    /** The interactions `account` sent in a tesseract. Registry writes are always sent by the account they emit to. */
    async #sent(tesseractHash: string, account: Account): Promise<Sent> {
        try {
            const tesseract = await this.#provider.getTesseract(true, false, { tesseract_hash: tesseractHash });
            const ixns = ((tesseract as unknown as { ixns?: { hash: string; sender?: { id?: string } }[] }).ixns ?? [])
                .filter((ix) => ix.sender?.id?.toLowerCase() === account);
            return await Promise.all(ixns.map(async (ix) => ({
                hash: ix.hash,
                ok: Number((await this.#provider.getInteractionReceipt(ix.hash)).status) === 0,
            })));
        } catch (error) {
            throw networkError(error, { account, stage: "events", tesseractHash });
        }
    }

    /**
     * The interaction that recorded an event, or null when it reverted. The node also returns logs
     * of reverted interactions, and a log doesn't name its interaction, only its tesseract. When the
     * account's interactions there disagree, the registry's state decides.
     */
    async #committed(event: RegistryEvent, sent: Sent): Promise<string | null> {
        const succeeded = sent.filter((ix) => ix.ok);
        if (succeeded.length === 0) return null;
        if (succeeded.length < sent.length && !(await this.#holds(event))) return null;
        return succeeded[0]!.hash;
    }

    /** Whether the registry's state shows what an event says. */
    async #holds(event: RegistryEvent): Promise<boolean> {
        switch (event.name) {
            case "GrantCreated":
                return (await this.grantBody(event.grantId)) !== null;
            case "DelegationCreated":
                return (await this.delegationBody(event.delegationId)) !== null;
            case "GrantRevoked":
                return (await this.revokedAt(event.grantId)) !== null;
            case "DelegationRevoked":
                return (await this.revokedAt(event.delegationId)) !== null;
        }
    }

    /** An event as the SDK reports it. The registry emits each to its issuer's account, which names the issuer. */
    #decode(log: { topics: string[]; data: string }, issuer: Account): RegistryEvent | null {
        const name = EVENT_BY_TOPIC.get(log.topics?.[0] ?? "");
        if (!name) return null;
        const raw = this.#coder.decodeEventOutput(name, log.data) as Record<string, string | Uint8Array>;
        switch (name) {
            case "GrantCreated":
                return { name, grantId: raw.grant_id as GrantId, grantorDid: didOf(issuer), context: raw.context as string };
            case "GrantRevoked":
                return { name, grantId: raw.grant_id as GrantId };
            case "DelegationCreated":
                return {
                    name, delegationId: raw.delegation_id as DelegationId, grantId: raw.grant_id as GrantId,
                    delegatorDid: didOf(issuer), delegateeDid: didOf(toHex(raw.delegatee)),
                };
            case "DelegationRevoked":
                return { name, delegationId: raw.delegation_id as DelegationId };
        }
    }
}
