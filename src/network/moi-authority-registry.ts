// The AuthorityRegistry on a MOI network.
//
// Reads go straight to the issuer's storage with the provider, so they need no
// sender, no key and no fuel. Writes go through the signer as interactions.

import {
    type AbstractProvider,
    hexToBytes,
    LogicDriver,
    LogicFactory,
    ManifestCoder,
    RoutineOption,
    type Signer,
    topicHash,
} from "js-moi-sdk";
import { accountOf, didOf, parseId, type RecordKind, toAccount } from "../core/ids.js";
import {
    type DelegationBody,
    decodeDelegationBody,
    decodeGrantBody,
    encodeDelegationBody,
    encodeGrantBody,
    type GrantBody,
    toWireScope,
    type WireScopeEntry,
    wireParentId,
} from "../core/record-codec.js";
import { createdBytes, revokedBytes } from "../core/storage-cost.js";
import { ErrorCode, invalidArgument, MalError, networkError, readOnlyClient } from "../errors.js";
import { REGISTRY_MANIFEST } from "../manifest.js";
import type { Account, AuthorityId, DelegationId, Estimate, GrantId, RecordedEvent, RegistryEvent, WriteOverrides } from "../types.js";
import type { AuthorityRegistryClient, RegistryWrite, WriteOutcome } from "./clients.js";
import { InteractionSender, type RoutineCall } from "./interaction.js";
import {
    accountFromStored,
    accountIdOf,
    accountOfSigner,
    asManifest,
    fetchManifest,
    type Manifest,
    readOnlyDriver,
    type StoragePath,
} from "./logic.js";
import { readOrNull, receiptError } from "./node-errors.js";

/** The registry's write routines, with the arguments its manifest declares. */
type RegistryRoutines = {
    CreateGrant(context: string, grantees: Account[], scope: WireScopeEntry[], maxDelegationDepth: number, expiresAt: number): unknown;
    CreateDelegation(
        grantId: GrantId,
        parentId: string,
        depth: number,
        delegatee: Account,
        scope: WireScopeEntry[],
        canDelegate: boolean,
        expiresAt: number,
    ): unknown;
    RevokeGrant(grantId: GrantId): unknown;
    RevokeDelegation(delegationId: DelegationId): unknown;
};

/** What a signing client writes with. */
interface Signing {
    readonly driver: LogicDriver<RegistryRoutines>;
    readonly sender: InteractionSender;
}

type ActorStorage = NonNullable<LogicDriver["actorState"]>;

/** A log as the node returns it: `id` is the account it was emitted to, `logic_id` the logic that emitted it. */
type EmittedLog = Awaited<ReturnType<AbstractProvider["getLogs"]>>[number] & { readonly logic_id?: string };

/** The node limits a log query to this many heights. */
const LOG_WINDOW = 10;
const EVENT_NAMES = ["GrantCreated", "GrantRevoked", "DelegationCreated", "DelegationRevoked"] as const;
const EVENT_BY_TOPIC = new Map<string, (typeof EVENT_NAMES)[number]>(EVENT_NAMES.map((name) => [topicHash(name), name]));

/** What reads depend on: the actor state, the stored classes and the events. */
const layoutOf = (manifest: Manifest): string =>
    JSON.stringify(
        manifest.elements.flatMap(({ kind, data }) => {
            const element = data as { name?: string; mode?: string; fields?: unknown };
            if (kind === "state" && element.mode === "actor") return [[kind, element.mode, element.fields]];
            return kind === "class" || kind === "event" ? [[kind, element.name, element.fields]] : [];
        }),
    );

/** The layout of the registry this SDK was built for. */
const REGISTRY_LAYOUT = layoutOf(asManifest(REGISTRY_MANIFEST));

/** The interactions an account sent in one tesseract, with whether each succeeded. */
type SentInteractions = readonly { readonly hash: string; readonly ok: boolean }[];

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

export class MoiAuthorityRegistry implements AuthorityRegistryClient {
    readonly #provider: AbstractProvider;
    readonly #storage: ActorStorage;
    readonly #signing: Signing | null;
    readonly #coder: ManifestCoder;
    #pricePerByte: bigint | undefined;

    private constructor(
        readonly logicId: Account,
        manifest: Manifest,
        provider: AbstractProvider,
        storage: ActorStorage,
        signing: Signing | null,
    ) {
        this.#provider = provider;
        this.#storage = storage;
        this.#signing = signing;
        this.#coder = new ManifestCoder(manifest);
    }

    get account(): Account | null {
        return this.#signing?.sender.account ?? null;
    }

    /** Opens the registry at `logicId`, refusing a logic whose storage layout isn't this SDK's. */
    static async open(
        logicId: string,
        provider: AbstractProvider,
        signer: Signer | null,
        options: { readonly fuelPrice: number },
    ): Promise<MoiAuthorityRegistry> {
        const id = toAccount(logicId);
        let manifest: Manifest;
        let account: Account | null;
        try {
            [manifest, account] = await Promise.all([fetchManifest(provider, id), signer && accountOfSigner(signer)]);
        } catch (error) {
            throw networkError(error, { logicId: id, stage: "connect" });
        }
        if (layoutOf(manifest) !== REGISTRY_LAYOUT) throw invalidArgument(`${id} is not an AuthorityRegistry v2 logic`);
        // A signing client reads through its own driver; a read-only one needs a driver without a signer.
        const driver = signer ? new LogicDriver<RegistryRoutines>(id, manifest, signer) : readOnlyDriver(id, manifest, provider);
        if (!driver.actorState) throw invalidArgument(`${id} is not an AuthorityRegistry v2 logic`);
        const signing = signer && account ? { driver, sender: new InteractionSender(account, id, options.fuelPrice) } : null;
        return new MoiAuthorityRegistry(id, manifest, provider, driver.actorState, signing);
    }

    /**
     * Deploys a new registry. It keeps no logic state, so it needs no deploy
     * endpoint. A new logic backs its own storage from `storageFund`, sent in
     * the same interaction; too little and the network reverts it, silently.
     */
    static async deploy(
        signer: Signer,
        options: { readonly fuelPrice: number; readonly storageFund: bigint },
    ): Promise<{ logicId: Account; hash: string }> {
        try {
            const response = await new LogicFactory(asManifest(REGISTRY_MANIFEST), signer)
                .deploy(undefined, new RoutineOption({ storageFund: options.storageFund }))
                .send({ fuel_price: options.fuelPrice, fuel_limit: 5_000_000 });
            const receipt = await response.wait();
            const failure = receiptError(receipt, { hash: response.hash, operation: "deploy" });
            if (failure) throw failure;
            const { logic_id } = (await response.result()) as { logic_id?: string };
            if (Number(receipt.status) !== 0 || !logic_id) {
                const fund = `${Number(options.storageFund) / 1e9} KMOI`;
                throw new MalError(ErrorCode.STATE_REVERTED, `the deploy reverted: the storage fund (${fund}) is likely too small`, {
                    hash: response.hash,
                });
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
    #stored(account: Account, path: StoragePath): Promise<unknown> {
        return readOrNull(() => this.#storage.get(account, path), { account, stage: "read" });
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

    #signingOrThrow(): Signing {
        if (!this.#signing) throw readOnlyClient();
        return this.#signing;
    }

    #routine({ driver: { routines } }: Signing, call: RegistryWrite): RoutineCall {
        switch (call.endpoint) {
            case "CreateGrant": {
                const { body } = call;
                return routines.CreateGrant(
                    body.context,
                    body.grantees.map(accountOf),
                    toWireScope(body.scope),
                    body.maxDelegationDepth,
                    body.expiresAt,
                );
            }
            case "CreateDelegation": {
                const { body } = call;
                return routines.CreateDelegation(
                    body.grantId,
                    wireParentId(body),
                    body.depth,
                    accountOf(body.delegateeDid),
                    toWireScope(body.scope),
                    body.canDelegate,
                    body.expiresAt,
                );
            }
            case "RevokeGrant":
                return routines.RevokeGrant(call.id);
            case "RevokeDelegation":
                return routines.RevokeDelegation(call.id);
        }
    }

    async write(call: RegistryWrite, overrides?: WriteOverrides): Promise<WriteOutcome> {
        const signing = this.#signingOrThrow();
        const { hash, fuelUsed, output } = await signing.sender.send(this.#routine(signing, call), call.endpoint, overrides);
        const id = (output.grant_id ?? output.delegation_id) as AuthorityId | undefined;
        return id ? { hash, fuelUsed, id } : { hash, fuelUsed };
    }

    async estimate(call: RegistryWrite, overrides: WriteOverrides = {}): Promise<Estimate> {
        const signing = this.#signingOrThrow();
        const [fuel, bytes, price] = await Promise.all([
            overrides.fuelLimit ?? signing.sender.simulate(this.#routine(signing, call), call.endpoint),
            this.#bytesAdded(call, signing.sender.account),
            this.#price(),
        ]);
        if (fuel === null)
            throw new MalError(ErrorCode.NETWORK_ERROR, `${call.endpoint} needs more fuel than a simulation allows; set fuelLimit`);
        return { fuel, collateral: BigInt(bytes) * price };
    }

    async #bytesAdded(call: RegistryWrite, sender: Account): Promise<number> {
        const now = this.now();
        switch (call.endpoint) {
            case "CreateGrant":
                return createdBytes(encodeGrantBody({ ...call.body, createdAt: now }), (await this.count("grant", sender)) === 0);
            case "CreateDelegation":
                return createdBytes(encodeDelegationBody({ ...call.body, createdAt: now }), (await this.count("delegation", sender)) === 0);
            default:
                return revokedBytes(now);
        }
    }

    async #price(): Promise<bigint> {
        if (this.#pricePerByte === undefined) {
            try {
                this.#pricePerByte = BigInt((await this.#provider.getStoragePricing()).storage_price_per_byte);
            } catch (error) {
                throw networkError(error, { stage: "storage pricing" });
            }
        }
        return this.#pricePerByte;
    }

    // --- Events --------------------------------------------------------------------

    async height(account: Account): Promise<number | null> {
        const meta = await readOrNull(() => this.#provider.getAccountMetaInfo(account), { account, stage: "height" });
        return meta && Number(meta.height);
    }

    async events(account: Account, fromHeight: number, toHeight: number): Promise<RecordedEvent[]> {
        const events: RecordedEvent[] = [];
        const sentIn = new Map<string, Promise<SentInteractions>>();
        const sentFor = (tesseractHash: string): Promise<SentInteractions> => {
            let sent = sentIn.get(tesseractHash);
            if (!sent) {
                sent = this.#sent(tesseractHash, account);
                sent.catch(() => {}); // Rejections surface where they are awaited.
                sentIn.set(tesseractHash, sent);
            }
            return sent;
        };
        for (let start = fromHeight; start <= toHeight; start += LOG_WINDOW) {
            const end = Math.min(start + LOG_WINDOW - 1, toHeight);
            let logs: EmittedLog[];
            try {
                logs = await this.#provider.getLogs({ id: account, height: [start, end], topics: [] });
            } catch (error) {
                throw networkError(error, { account, stage: "events", fromHeight: start, toHeight: end });
            }
            // The node returns every log of an interaction the account took part in, such as one
            // it paid fees for. Keep only those this registry emitted to the account itself.
            const emitted = logs.flatMap((log) => {
                if (accountIdOf(log.logic_id) !== this.logicId || accountIdOf(log.id) !== account) return [];
                const event = this.#decode(log, account);
                return event ? [{ log, event }] : [];
            });
            // Look up every tesseract in the window at once, then take them in order.
            for (const { log } of emitted) sentFor(log.ts_hash);
            for (const { log, event } of emitted) {
                const ixHash = await this.#committed(event, await sentFor(log.ts_hash));
                if (ixHash === null) continue;
                const own = log.participants?.find((participant) => accountIdOf(participant) === account);
                events.push({ ...event, account, height: Number(own?.height ?? start), ixHash });
            }
        }
        return events;
    }

    /** The interactions `account` sent in a tesseract. Registry writes are always sent by the account they emit to. */
    async #sent(tesseractHash: string, account: Account): Promise<SentInteractions> {
        try {
            const { ixns } = await this.#provider.getTesseract(true, false, { tesseract_hash: tesseractHash });
            const sent = (ixns ?? []).filter((ix) => accountIdOf(ix.sender) === account);
            return await Promise.all(
                sent.map(async (ix) => ({
                    hash: ix.hash,
                    ok: Number((await this.#provider.getInteractionReceipt(ix.hash)).status) === 0,
                })),
            );
        } catch (error) {
            throw networkError(error, { account, stage: "events", tesseractHash });
        }
    }

    /**
     * The interaction that recorded an event, or null when it reverted. The node also returns logs
     * of reverted interactions, and a log doesn't name its interaction, only its tesseract. When the
     * account's interactions there disagree, the registry's state decides.
     */
    async #committed(event: RegistryEvent, sent: SentInteractions): Promise<string | null> {
        const succeeded = sent.filter((ix) => ix.ok);
        const [first] = succeeded;
        if (!first) return null;
        if (succeeded.length < sent.length && !(await this.#holds(event))) return null;
        return first.hash;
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
        const raw = this.#coder.decodeEventOutput<Record<string, string | Uint8Array>>(name, log.data);
        if (!raw) return null;
        switch (name) {
            case "GrantCreated":
                return { name, grantId: raw.grant_id as GrantId, grantorDid: didOf(issuer), context: raw.context as string };
            case "GrantRevoked":
                return { name, grantId: raw.grant_id as GrantId };
            case "DelegationCreated":
                return {
                    name,
                    delegationId: raw.delegation_id as DelegationId,
                    grantId: raw.grant_id as GrantId,
                    delegatorDid: didOf(issuer),
                    delegateeDid: didOf(accountFromStored(raw.delegatee)),
                };
            case "DelegationRevoked":
                return { name, delegationId: raw.delegation_id as DelegationId };
        }
    }
}
