// Your phone. Every write you make (grant, revoke, registering an agent) is
// signed by the MOI Wallet on your phone over WalletConnect; this server never
// holds your key. `PhoneSigner` is a js-moi-sdk Signer whose signInteraction()
// asks the wallet to sign and waits for your tap; js-moi-sdk then broadcasts
// the signed bytes itself. So js-mal-sdk works with it unchanged:
// `Mal.connect(new PhoneSigner(phone))`.
//
// Sign here, broadcast from here: MOI Wallet's `moi.sendInteractions` (sign
// and broadcast in the wallet) fails inside the wallet's own database, while
// `moi.signInteraction` works (the same path moi-mcp ships).

import { existsSync, readFileSync } from "node:fs";
import { SignClient } from "@walletconnect/sign-client";
import { Identifier, Signer, type InteractionRequest } from "js-moi-sdk";
import { didOf } from "js-mal-sdk";
import { config, dataPath, writeAtomic } from "./config.js";
import { provider } from "./chain.js";
import { emit } from "./events.js";

type Client = Awaited<ReturnType<typeof SignClient.init>>;

/** WalletConnect's state in one JSON file, so a restart keeps the phone connected. (Its Node storage keeps it in memory.) */
class FileStorage {
    #file: string;
    #data: Record<string, unknown>;
    constructor(name: string) {
        this.#file = dataPath(name);
        this.#data = existsSync(this.#file) ? JSON.parse(readFileSync(this.#file, "utf8")) : {};
    }
    #save() {
        writeAtomic(this.#file, JSON.stringify(this.#data));
    }
    async getKeys() {
        return Object.keys(this.#data);
    }
    async getEntries<T = unknown>() {
        return Object.entries(this.#data) as [string, T][];
    }
    async getItem<T = unknown>(key: string) {
        return this.#data[key] as T | undefined;
    }
    async setItem<T = unknown>(key: string, value: T) {
        this.#data[key] = value;
        this.#save();
    }
    async removeItem(key: string) {
        delete this.#data[key];
        this.#save();
    }
}

/** How long one phone request waits for a tap (WalletConnect's minimum expiry is 5 minutes). */
const REQUEST_EXPIRY = 300;

/** What a service needs from a person's phone: the real one (below) or, for automated tests only, phone-emulator.ts. */
export interface PhoneLike {
    readonly account: string | undefined;
    readonly did: string | undefined;
    readonly pairingUri: string | undefined;
    connected(): boolean;
    init(): Promise<void>;
    pair(): Promise<string>;
    disconnect(): Promise<void>;
    signInteraction(ixObject: unknown): Promise<{ ix_args: string; signatures: string }>;
    /** Has the wallet sign a plain message (moi.sign): proof that the person holds the account. */
    signMessage(message: string): Promise<string>;
}

export interface PhoneOptions {
    /** The file its WalletConnect state is kept in, under .data/. */
    storage: string;
    /** WalletConnect keeps one core per prefix for the whole process: each phone needs its own. */
    prefix?: string;
    /** How the app names itself on the phone. */
    app?: { name: string; description: string; url: string };
    /** Whose screen its connection events go to (the account, once known); none: no events. */
    owner?: () => string | undefined;
}

/** One person's phone, over its own WalletConnect client and session file, so phones never mix. */
export class Phone implements PhoneLike {
    constructor(readonly id: string, readonly options: PhoneOptions) {}
    #client: Client | undefined;
    #topic: string | undefined;
    #account: string | undefined;
    #pairing: { uri: string; started: number } | undefined;

    get account() {
        return this.#account;
    }

    get did() {
        return this.#account ? didOf(this.#account) : undefined;
    }

    get pairingUri() {
        return this.#pairing?.uri;
    }

    connected(): boolean {
        return Boolean(this.#client && this.#topic && this.#client.session.getAll().some((s) => s.topic === this.#topic));
    }

    async init() {
        this.#client = await SignClient.init({
            projectId: config.walletConnectProjectId(),
            metadata: {
                ...(this.options.app ?? { name: "MOI Authority Layer", description: "Give AI agents scoped, revocable permissions, signed on your phone", url: config.public.web() }),
                icons: ["https://moi.technology/favicon.ico"],
            },
            storage: new FileStorage(this.options.storage),
            customStoragePrefix: this.options.prefix,
        } as Parameters<typeof SignClient.init>[0]);
        this.#client.on("session_delete", () => this.#forget());
        this.#client.on("session_expire", () => this.#forget());
        this.#restore();
    }

    /** Starts pairing: returns a WalletConnect URI for the QR code. Resolves `connected` when the wallet approves. */
    async pair(): Promise<string> {
        const client = this.#need();
        if (this.#pairing && Date.now() - this.#pairing.started < 4 * 60_000) return this.#pairing.uri;
        // optionalNamespaces: WalletConnect moves requiredNamespaces there anyway.
        const { uri, approval } = await client.connect({
            optionalNamespaces: {
                moi: { methods: ["moi.signInteraction", "moi.sendInteractions", "moi.sign"], chains: [config.chainId], events: ["accountsChanged", "chainChanged"] },
            },
        });
        if (!uri) throw new Error("WalletConnect returned no pairing URI");
        this.#pairing = { uri, started: Date.now() };
        this.#tell({ type: "wallet", state: "pairing", uri });
        approval().then(
            (session) => {
                this.#pairing = undefined;
                this.#use(session);
            },
            (error) => {
                this.#pairing = undefined;
                console.error("[phone] pairing failed:", (error as Error).message);
            },
        );
        return uri;
    }

    async disconnect() {
        if (this.#client && this.#topic) {
            await this.#client.disconnect({ topic: this.#topic, reason: { code: 6000, message: "disconnected" } }).catch(() => {});
        }
        this.#forget();
    }

    /** Has the wallet sign `ixObject`. Resolves with the signed request after your tap; rejects if you reject it. */
    async signInteraction(ixObject: unknown): Promise<{ ix_args: string; signatures: string }> {
        const client = this.#need();
        if (!this.connected()) throw new Error("your phone isn't connected; call connect_wallet first");
        const signed = await client.request<{ ix_args?: string; signatures?: string }>({
            topic: this.#topic!,
            chainId: config.chainId,
            request: { method: "moi.signInteraction", params: [toWire(ixObject)] },
            expiry: REQUEST_EXPIRY,
        });
        if (typeof signed?.ix_args !== "string" || typeof signed?.signatures !== "string") {
            throw new Error(`MOI Wallet returned an unexpected payload: ${JSON.stringify(signed)?.slice(0, 160)}`);
        }
        return { ix_args: signed.ix_args, signatures: signed.signatures };
    }

    /** Has the wallet sign `message` (moi.sign). Resolves with the signature after your tap; rejects if you reject it. */
    async signMessage(message: string): Promise<string> {
        const client = this.#need();
        if (!this.connected()) throw new Error("your phone isn't connected");
        const signed = await client.request<string | { signature?: string }>({
            topic: this.#topic!,
            chainId: config.chainId,
            request: { method: "moi.sign", params: [this.#account, message] },
            expiry: REQUEST_EXPIRY,
        });
        const signature = typeof signed === "string" ? signed : signed?.signature;
        if (typeof signature !== "string" || !signature) throw new Error(`MOI Wallet returned an unexpected signature: ${JSON.stringify(signed)?.slice(0, 160)}`);
        return signature;
    }

    /** A connection event, to its owner's screens. */
    #tell(event: { type: "wallet"; state: "pairing" | "connected" | "disconnected"; uri?: string; account?: string; did?: string } | { type: "refresh" }) {
        const owner = this.options.owner;
        if (!owner) return;
        emit({ ...event, user: owner() ?? `conn:${this.id}` } as never);
    }

    #need(): Client {
        if (!this.#client) throw new Error("WalletConnect isn't ready yet");
        return this.#client;
    }

    #restore() {
        const sessions = this.#client!.session.getAll();
        const latest = sessions[sessions.length - 1];
        if (latest) this.#use(latest);
    }

    #use(session: { topic: string; namespaces: Record<string, { accounts: string[] }> }) {
        const accounts = Object.values(session.namespaces).flatMap((ns) => ns.accounts ?? []);
        const raw = accounts.find((a) => a.startsWith("moi:")) ?? accounts[0];
        const account = raw?.split(":").pop()?.toLowerCase();
        if (!account) return;
        this.#topic = session.topic;
        this.#account = account.startsWith("0x") ? account : `0x${account}`;
        console.log(`[phone] ${this.id} connected: ${this.#account}`);
        this.#keepAlive();
        this.#tell({ type: "wallet", state: "connected", account: this.#account, did: this.did });
        this.#tell({ type: "refresh" });
    }

    /**
     * WalletConnect sessions end 7 days after they start. Extending it now and then keeps a
     * phone connected before a demo days later; it needs nothing from you.
     */
    #keepAlive() {
        clearInterval(this.#extender);
        const extend = () => {
            if (this.#client && this.#topic) void this.#client.extend({ topic: this.#topic }).catch(() => {});
        };
        extend();
        this.#extender = setInterval(extend, 12 * 3600_000);
        this.#extender.unref?.();
    }
    #extender?: ReturnType<typeof setInterval>;

    #forget() {
        clearInterval(this.#extender);
        this.#topic = undefined;
        this.#account = undefined;
        this.#tell({ type: "wallet", state: "disconnected" });
    }
}

/**
 * A Signer for your account that never signs locally: js-moi-sdk prepares each
 * interaction (sender, sequence, fuel), the wallet on your phone signs it, and
 * js-moi-sdk broadcasts it. Reads and simulations go to the network as usual.
 */
export class PhoneSigner extends Signer {
    constructor(readonly phone: PhoneLike) {
        super(provider as never);
    }

    connect(): void {}

    isInitialized(): boolean {
        return Boolean(this.phone.account);
    }

    async getIdentifier(): Promise<Identifier> {
        if (!this.phone.account) throw new Error("your phone isn't connected; call connect_wallet first");
        return new Identifier(this.phone.account as `0x${string}`);
    }

    async getKeyId(): Promise<number> {
        return 0;
    }

    async sign(): Promise<string> {
        throw new Error("your key is on your phone; it signs interactions only");
    }

    /** Your tap on the phone. js-moi-sdk's sendInteraction() prepares the interaction before and broadcasts it after. */
    override async signInteraction(ixObject: Parameters<Signer["signInteraction"]>[0]): Promise<InteractionRequest> {
        return this.phone.signInteraction(ixObject);
    }
}

/** An interaction as JSON: bigints become numbers where they fit, decimal strings where they don't. */
export const toWire = (ix: unknown): unknown =>
    JSON.parse(JSON.stringify(ix, (_key, value: unknown) =>
        typeof value === "bigint" ? (value <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(value) : value.toString()) : value));
