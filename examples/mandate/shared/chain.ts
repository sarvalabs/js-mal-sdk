// MOI access: the provider, wallets, accounts, and SDK connections.

import { JsonRpcProvider, KMOI_ASSET_ID, ParticipantCreate, VoyageProvider, Wallet, type Hex, type Signer } from "js-moi-sdk";
import { Mal, didOf } from "js-mal-sdk";
import { config } from "./config.js";

export const provider = config.rpcUrl ? new JsonRpcProvider(config.rpcUrl) : new VoyageProvider(config.network as "devnet");

// The public devnet limits how fast anyone can ask. A request it turns away ("Too many requests") never ran,
// so it is sent again a moment later, up to three times, instead of failing the user's step.
const RATE_LIMITED = /too many requests|request rate is too high|\b429\b/i;
const rpc = provider as unknown as { send: (method: string, params: unknown[]) => Promise<unknown> };
const sendOnce = rpc.send.bind(provider);
rpc.send = async (method, params) => {
    for (let attempt = 0; ; attempt++) {
        try {
            return await sendOnce(method, params);
        } catch (error) {
            if (attempt >= 3 || !RATE_LIMITED.test(String((error as Error)?.message ?? error))) throw error;
            await new Promise((r) => setTimeout(r, [400, 1000, 2000][attempt] + Math.random() * 250));
        }
    }
};

/** 1 KMOI in its smallest unit. */
export const KMOI = 1_000_000_000n;

export const walletFrom = async (mnemonic: string, path?: string): Promise<Wallet> => {
    const wallet = padKey(await Wallet.fromMnemonic(mnemonic, path));
    wallet.connect(provider);
    return wallet;
};

/**
 * js-moi-sdk writes a derived private key as hex without its leading zeros, so about one key in 128 comes out short
 * and can't sign ("Expected 32 bytes of private key"). The same key, padded to 32 bytes, signs as it should.
 */
export const padKey = (wallet: Wallet): Wallet => {
    const key = wallet.privateKey;
    if (key.length < 64) wallet.addKey(0, wallet.publicKey, key.padStart(64, "0"));
    return wallet;
};

/** The host account and the two companies' accounts, from HOST_MNEMONIC. */
export const PATHS = { host: "m/44'/6174'/0'/0/0", orchard: "m/44'/6174'/0'/0/1", tessera: "m/44'/6174'/0'/0/2" } as const;
export const walletOf = (who: keyof typeof PATHS) => walletFrom(config.hostMnemonic(), PATHS[who]);

export const accountOf = async (signer: Signer): Promise<string> => (await signer.getIdentifier()).toHex().toLowerCase();
export const didOfSigner = async (signer: Signer): Promise<string> => didOf(await accountOf(signer));

/**
 * Reads from MOI again when the network failed (not when MOI gave an answer):
 * three tries, 0.3 s and 0.8 s apart. A devnet hiccup on stage stays invisible.
 */
export const retry = async <T>(read: () => Promise<T>, isAnswer: (error: unknown) => boolean = () => false): Promise<T> => {
    for (let attempt = 0; ; attempt++) {
        try {
            return await read();
        } catch (error) {
            if (isAnswer(error) || attempt >= 2) throw error;
            await new Promise((r) => setTimeout(r, [300, 800][attempt]));
        }
    }
};

export const accountExists = async (id: string): Promise<boolean> =>
    provider.getAccountMetaInfo(id).then(() => true, () => false);

export const balanceOf = async (id: string): Promise<bigint> =>
    BigInt(await provider.getBalance(id, KMOI_ASSET_ID).catch(() => 0n));

/** Creates account `id` with one full-weight key, funded by `payer`. Null when it already exists. */
export const createAccount = async (payer: Wallet, id: string, publicKey: string, fund: bigint): Promise<string | null> => {
    if (await accountExists(id)) return null;
    const response = await new ParticipantCreate(payer)
        .id(id as Hex)
        .addKey(publicKey as Hex, 1000)
        .value(KMOI_ASSET_ID as Hex, id as Hex, fund)
        .build()
        .send({ fuel_price: config.fuelPrice, fuel_limit: 1_000_000 });
    await response.wait();
    // An underfunded creation finalizes without an error but creates nothing.
    if (!(await accountExists(id))) throw new Error(`account ${id} was not created`);
    return response.hash;
};

/** The two registries on MOI: AuthorityRegistry (setup deploys it on a private devnet) and the agent registry. */
export const LOGIC = {
    authority: () => {
        const id = process.env.MOI_AUTHORITY_REGISTRY_LOGIC_ID;
        if (!id) throw new Error("MOI_AUTHORITY_REGISTRY_LOGIC_ID isn't set: run npm run setup, or set it in .env");
        return id;
    },
    /** Unset means js-mal-sdk's default, the network's agent registry. */
    agents: () => process.env.MOI_AGENT_REGISTRY_LOGIC_ID || undefined,
};

/**
 * A js-mal-sdk client for the AuthorityRegistry that setup deployed (MOI_AUTHORITY_REGISTRY_LOGIC_ID): signing as
 * `signer`, or read-only. Verifying needs no key, so Orchard and Tessera check permissions with a read-only one.
 */
export const malFor = (signer?: Signer) => Mal.connect(signer ?? provider, {
    authorityRegistryLogicId: LOGIC.authority(),
    agentRegistryLogicId: LOGIC.agents(),
    fuelPrice: config.fuelPrice,
});

/** A readable id: MOI pads ids with eight zeros at each end, so those are skipped (0x0b9afa21…ac9876). */
export const short = (id: string) => {
    const padded = /^(0x|did:moi:)0{8}([0-9a-f]{48})0{8}$/i.exec(id);
    if (padded) return `${padded[1]}${padded[2].slice(0, 8)}…${padded[2].slice(-6)}`;
    return id.length > 22 ? `${id.slice(0, 12)}…${id.slice(-6)}` : id;
};
