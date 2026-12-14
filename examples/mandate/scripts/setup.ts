// One-time setup: secrets and keys in .env, then what's needed on MOI: an
// AuthorityRegistry (js-mal-sdk deploys it), Orchard's and Tessera's own
// accounts, and the service's rogue agent (the stolen-permission test). The
// agent registry is the network's own. Users create their own agents. Safe to
// run again; it only creates what's missing.

import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { Wallet } from "js-moi-sdk";

const ENV = ".env";
const env = existsSync(ENV) ? readFileSync(ENV, "utf8") : readFileSync(".env.example", "utf8");
const lines = env.split("\n");
const valueOf = (key: string) => lines.find((l) => l.startsWith(`${key}=`))?.slice(key.length + 1) ?? "";
/** Writes `key=value` to .env and this process. */
const save = (key: string, value: string) => {
    const i = lines.findIndex((l) => l.startsWith(`${key}=`));
    if (i >= 0) lines[i] = `${key}=${value}`;
    else lines.push(`${key}=${value}`);
    process.env[key] = value;
    writeFileSync(ENV, lines.join("\n"));
};
const fill = (key: string, make: () => string) => {
    if (!valueOf(key)) save(key, make());
};
const hex = (n: number) => () => randomBytes(n).toString("hex");
fill("HOST_MNEMONIC", () => Wallet.createRandomSync().mnemonic);
fill("MOI_AGENT_SECRET", hex(16));
fill("ADMIN_TOKEN", hex(24));
fill("KEYSTORE_PASSPHRASE", hex(24));
// Orchard and Tessera are separate participants, each with its own key.
fill("ORCHARD_MNEMONIC", () => Wallet.createRandomSync().mnemonic);
fill("TESSERA_MNEMONIC", () => Wallet.createRandomSync().mnemonic);
for (const line of lines) {
    const at = line.indexOf("=");
    if (at > 0 && !line.startsWith("#")) process.env[line.slice(0, at)] ||= line.slice(at + 1);
}

// Loaded after .env is complete: these read it.
const { KMOI, accountExists, accountOf, balanceOf, createAccount, provider, walletFrom, walletOf } = await import("../shared/chain.js");
const { config, readJson, writeJson } = await import("../shared/config.js");
const { AgentWallet } = await import("../mal/agents.js");
const { ErrorCode, Mal, isMalError } = await import("js-mal-sdk");
const { KMOI_ASSET_ID, MAS0AssetLogic } = await import("js-moi-sdk");

const host = await walletOf("host");
const hostId = await accountOf(host);
let balance = await balanceOf(hostId);

// On a private devnet a funded account (FUNDER_MNEMONIC) tops the host up.
const FLOAT = 5000n * KMOI;
if (balance < FLOAT / 2n && process.env.FUNDER_MNEMONIC) {
    const funder = await walletFrom(process.env.FUNDER_MNEMONIC, process.env.FUNDER_PATH || undefined);
    if (await accountExists(hostId)) {
        const response = await new MAS0AssetLogic(KMOI_ASSET_ID, funder).transfer(hostId, FLOAT - balance).send();
        await response.wait();
    } else {
        await createAccount(funder, hostId, host.getPublicKey(), FLOAT);
    }
    balance = await balanceOf(hostId);
    console.log(`host     funded by ${await accountOf(funder)}`);
}
console.log(`host     ${hostId}  ${Number(balance) / 1e9} KMOI`);
if (balance < 8n * KMOI) {
    console.log(`\nSend about 20 KMOI to the host account from MOI Wallet (devnet), then run npm run setup again:\n\n  ${hostId}\n`);
    process.exit(1);
}

// The AuthorityRegistry: one deploy per network, by the host. Mal.deploy publishes js-mal-sdk's own contract.
// An id that's missing on this network, or isn't a v2 registry (an older demo's), gets a new one.
const isRegistry = (id: string) => Mal.connect(provider, { authorityRegistryLogicId: id }).then(() => true, (error) => {
    if (isMalError(error, ErrorCode.INVALID_ARGUMENT)) return false;
    throw error;
});
const existing = process.env.MOI_AUTHORITY_REGISTRY_LOGIC_ID;
if (!existing || !(await accountExists(existing)) || !(await isRegistry(existing))) {
    const { logicId } = await Mal.deploy(host, { fuelPrice: config.fuelPrice });
    save("MOI_AUTHORITY_REGISTRY_LOGIC_ID", logicId);
    console.log(`registry ${logicId}  deployed`);
}
const registry = process.env.MOI_AUTHORITY_REGISTRY_LOGIC_ID!;

const merchants: Record<string, string> = {};
for (const who of ["orchard", "tessera"] as const) {
    const wallet = await walletFrom(process.env[who === "orchard" ? "ORCHARD_MNEMONIC" : "TESSERA_MNEMONIC"]!);
    const id = await accountOf(wallet);
    const hash = await createAccount(host, id, wallet.getPublicKey(), 2n * KMOI);
    console.log(`${who.padEnd(8)} ${id}  ${hash ? "created" : "exists"}`);
    merchants[who] = id;
}

// Users create their own agents (in chat, or the web app). Setup only makes the service's
// rogue agent, the attacker in the stolen-permission test.
const rogue = await new AgentWallet().rogue();
console.log(`rogue    ${rogue.did}`);

// A new registry starts a new history: earlier runs' records were in the old one.
const state = readJson<Record<string, unknown>>("state.json", {});
writeJson("state.json", { ...(state.registry === registry ? state : {}), registry, merchants });
console.log(`\nregistry ${registry}\nDone. Start everything with: npm run dev`);
