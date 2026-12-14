// Configuration from the environment (.env), and the demo's local data files.

import { createHmac } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const required = (name: string): string => {
    const value = process.env[name];
    if (!value) throw new Error(`${name} is not set; see .env.example`);
    return value;
};
const optional = (name: string, fallback: string) => process.env[name] || fallback;
const trimSlash = (url: string) => url.replace(/\/+$/, "");

const ports = {
    web: Number(optional("WEB_PORT", "8700")),
    mal: Number(optional("MAL_PORT", "8701")),
    orchard: Number(optional("ORCHARD_PORT", "8702")),
    tessera: Number(optional("TESSERA_PORT", "8703")),
};

const local = (port: number) => `http://127.0.0.1:${port}`;

// Every service loads this file. A failed promise nobody awaited (a dropped RPC, a relay
// hiccup) is logged, not fatal: one bad request mustn't take a service down mid-demo.
process.on("unhandledRejection", (error) => console.error("[unhandled]", error));

export const config = {
    network: optional("MOI_NETWORK", "devnet"),
    /** A node's JSON-RPC URL (a private devnet). Empty: the public network above. */
    rpcUrl: optional("MOI_RPC_URL", ""),
    /** WalletConnect chain id of the MOI network the phone wallet signs on. */
    chainId: optional("MOI_CHAIN_ID", "moi:14"),
    fuelPrice: 50,
    ports,
    /** Where each service listens on this machine. */
    local: { web: local(ports.web), mal: local(ports.mal), orchard: local(ports.orchard), tessera: local(ports.tessera) },
    /** Where Claude reaches each service (your domains, or ngrok). Falls back to localhost. */
    public: {
        web: () => trimSlash(optional("WEB_PUBLIC_URL", local(ports.web))),
        mal: () => trimSlash(optional("MAL_PUBLIC_URL", local(ports.mal))),
        orchard: () => trimSlash(optional("ORCHARD_PUBLIC_URL", local(ports.orchard))),
        tessera: () => trimSlash(optional("TESSERA_PUBLIC_URL", local(ports.tessera))),
    },
    secrets: {
        /** Path segment of one agent's MOI connector: its own, so one agent's URL opens no other agent's. */
        agent: (name: string) => createHmac("sha256", required("MOI_AGENT_SECRET")).update(`agent:${name.toLowerCase()}`).digest("hex").slice(0, 32),
        /** Between the services and the console. */
        admin: () => required("ADMIN_TOKEN"),
        keystore: () => required("KEYSTORE_PASSPHRASE"),
    },
    /** Pays for agent and company accounts. Fund it from your phone; `npm run setup` prints its address. */
    hostMnemonic: () => required("HOST_MNEMONIC"),
    walletConnectProjectId: () => required("WALLETCONNECT_PROJECT_ID"),
    /** The name of the agent that is Claude itself, in flow 1. */
    claudeAgent: "claude",
};

/** Where the services keep their state: DATA_DIR, else .data in the working directory. */
const DATA = process.env.DATA_DIR || join(process.cwd(), ".data");

export const readJson = <T>(file: string, fallback: T): T => {
    const path = join(DATA, file);
    return existsSync(path) ? (JSON.parse(readFileSync(path, "utf8")) as T) : fallback;
};

/** Writes a file whole or not at all: a crash mid-write never leaves half a file (agent keys, wallet sessions). */
export const writeAtomic = (path: string, text: string) => {
    const tmp = `${path}.${process.pid}.tmp`;
    writeFileSync(tmp, text);
    renameSync(tmp, path);
};

export const writeJson = (file: string, value: unknown) => {
    mkdirSync(DATA, { recursive: true });
    writeAtomic(join(DATA, file), JSON.stringify(value, null, 2));
};

export const dataPath = (file: string) => {
    mkdirSync(DATA, { recursive: true });
    return join(DATA, file);
};
