// The agent wallet: each agent's own key, encrypted at rest in .data/agent-keys.json
// (scrypt + AES-256-GCM; a KMS in production). An agent's key never reaches
// Claude or a routine: they call sign_order, and the wallet signs.
//
// An agent is a MOI account like any other, so its DID did:moi:<account> exists
// as soon as the account does, and anyone can check its signatures on MOI.
//
// Users create their own agents, with a name of their choosing and a type:
// interactive (works with them in a chat) or non-interactive (runs on its own as a
// Claude routine). Names are unique within one owner; an agent's id is
// "<owner>/<slug>". The rogue agent is the service's own test identity, owned
// by no user, used only by the stolen-permission test.

import { createCipheriv, createDecipheriv, randomBytes, scryptSync } from "node:crypto";
import { Wallet } from "js-moi-sdk";
import { didOf, type DID } from "js-mal-sdk";
import { config, readJson, writeJson } from "../shared/config.js";
import { KMOI, accountOf, createAccount, walletFrom, walletOf } from "../shared/chain.js";

export type AgentType = "interactive" | "autonomous" | "rogue";

export interface Agent {
    /** "<owner>/<slug>": unique across the service. */
    id: string;
    /** The name the user chose, as they wrote it: "Atlas", "Sentinel (deals)". */
    name: string;
    /** The name in ids and links: lowercase letters, digits and dashes. */
    slug: string;
    type: AgentType;
    account: string;
    did: DID;
    createdAt: string;
    /** The account the agent works for. */
    owner: string;
    /** Its id in the agent registry on MOI ("agent_183"), whose owner is the account that registered it there. */
    registryId?: string;
    /** Set when the user retires it: it signs nothing after. */
    retiredAt?: string;
    /** A non-interactive agent's task, set by the user in words: what to buy and how many units. Its permission is the limit. */
    goal?: Goal;
    /** A non-interactive agent's switch: running agents get price signals; paused ones don't. */
    state?: "running" | "paused";
}

export interface Goal {
    text: string;
    /** The Orchard product it's about: only price signals for it start the agent. Goals set before products were named have none. */
    product?: string;
    /** Units to buy in all; done when this many are paid for. */
    quantity: number;
    setAt: string;
}

interface Stored extends Agent {
    mnemonic: string;
}

interface Sealed {
    v: 1;
    salt: string;
    iv: string;
    tag: string;
    data: string;
}

const FILE = "agent-keys.json";
const FUND = 1n * KMOI;
/** The owner of the service's own test identity. */
export const SYSTEM = "_system";
const keyFor = (salt: Buffer) => scryptSync(config.secrets.keystore(), salt, 32);

export const slugOf = (name: string) => name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
const NAME = /^[A-Za-z][A-Za-z0-9 ()'._-]{1,31}$/;

const open = (): Record<string, Stored> => {
    const sealed = readJson<Sealed | null>(FILE, null);
    if (!sealed) return {};
    const decipher = createDecipheriv("aes-256-gcm", keyFor(Buffer.from(sealed.salt, "hex")), Buffer.from(sealed.iv, "hex"));
    decipher.setAuthTag(Buffer.from(sealed.tag, "hex"));
    return migrate(JSON.parse(Buffer.concat([decipher.update(Buffer.from(sealed.data, "hex")), decipher.final()]).toString("utf8")));
};

/** Agents stored before names and types: keyed by name, "claude" / "scout" / "intruder" by role. */
const migrate = (stored: Record<string, Stored & { label?: string }>): Record<string, Stored> => {
    const out: Record<string, Stored> = {};
    for (const agent of Object.values(stored)) {
        if (agent.id && agent.type) {
            out[agent.id] = agent;
            continue;
        }
        const owner = agent.owner ?? "you";
        const bare = owner !== "you" && agent.name.endsWith(`-${owner}`) ? agent.name.slice(0, -owner.length - 1) : agent.name;
        const rogue = bare.startsWith("intruder");
        const type: AgentType = rogue ? "rogue" : bare.startsWith("scout") ? "autonomous" : "interactive";
        const name = rogue ? "Rogue agent" : bare.charAt(0).toUpperCase() + bare.slice(1);
        const home = rogue ? SYSTEM : owner;
        const slug = rogue ? (owner === "you" ? "rogue" : `rogue-${owner}`) : slugOf(name);
        const { label: _label, ...rest } = agent;
        out[`${home}/${slug}`] = { ...rest, id: `${home}/${slug}`, name, slug, type, owner: home };
    }
    return out;
};

const seal = (agents: Record<string, Stored>) => {
    const salt = randomBytes(16), iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", keyFor(salt), iv);
    const data = Buffer.concat([cipher.update(JSON.stringify(agents), "utf8"), cipher.final()]);
    writeJson(FILE, { v: 1, salt: salt.toString("hex"), iv: iv.toString("hex"), tag: cipher.getAuthTag().toString("hex"), data: data.toString("hex") } satisfies Sealed);
};

const publicOf = ({ mnemonic: _, ...agent }: Stored): Agent => agent;

export class AgentWallet {
    readonly #agents = open();
    readonly #wallets = new Map<string, Wallet>();

    constructor() {
        seal(this.#agents); // stores the migrated shape
    }

    /** One owner's agents (retired ones too, flagged), oldest first. */
    list(owner: string): Agent[] {
        return Object.values(this.#agents).filter((a) => a.owner === owner).map(publicOf);
    }

    /** Every agent, for the services that map a signer's DID to a name. */
    all(): Agent[] {
        return Object.values(this.#agents).map(publicOf);
    }

    /** An owner's agent by name or slug, case-insensitive. */
    find(owner: string, name: string): Agent | undefined {
        const slug = slugOf(name);
        const agent = this.#agents[`${owner}/${slug}`] ?? Object.values(this.#agents).find((a) => a.owner === owner && a.name.toLowerCase() === name.trim().toLowerCase());
        return agent && publicOf(agent);
    }

    byId(id: string): Agent | undefined {
        const agent = this.#agents[id];
        return agent && publicOf(agent);
    }

    byDid(did: string): Agent | undefined {
        const agent = Object.values(this.#agents).find((a) => a.did === did.toLowerCase());
        return agent && publicOf(agent);
    }

    byAccount(account: string): Agent | undefined {
        const agent = Object.values(this.#agents).find((a) => a.account === account.toLowerCase());
        return agent && publicOf(agent);
    }

    /** The agent's own wallet, to sign. A retired agent signs nothing. */
    async wallet(id: string): Promise<Wallet> {
        const agent = this.#agents[id];
        if (!agent) throw new Error(`there is no agent ${id}`);
        if (agent.retiredAt) throw new Error(`${agent.name} is retired: it can't sign anything`);
        let wallet = this.#wallets.get(id);
        if (!wallet) this.#wallets.set(id, (wallet = await walletFrom(agent.mnemonic)));
        return wallet;
    }

    /** Makes a key and a MOI account for a new agent, paid by the host account. */
    async create(owner: string, name: string, type: AgentType): Promise<Agent> {
        const clean = name.trim();
        if (!NAME.test(clean)) throw new Error("an agent's name is 2–32 characters: letters, digits, spaces, dashes, dots or brackets, starting with a letter");
        const slug = slugOf(clean);
        const id = `${owner}/${slug}`;
        if (this.#agents[id]) throw new Error(`you already have an agent called ${this.#agents[id].name}; pick another name`);
        const wallet = Wallet.createRandomSync();
        const account = await accountOf(wallet);
        await createAccount(await walletOf("host"), account, wallet.getPublicKey(), FUND);
        const stored: Stored = { id, name: clean, slug, type, account, did: didOf(account), mnemonic: wallet.mnemonic, createdAt: new Date().toISOString(), owner };
        this.#agents[id] = stored;
        seal(this.#agents);
        return publicOf(stored);
    }

    /** The service's own rogue agent, made once. */
    async rogue(): Promise<Agent> {
        return this.byId(`${SYSTEM}/rogue`) ?? this.create(SYSTEM, "Rogue", "rogue");
    }

    /** Sets a non-interactive agent's goal, and starts it. */
    start(id: string, goal: Omit<Goal, "setAt">) {
        const agent = this.#mutable(id);
        if (agent.type !== "autonomous") throw new Error(`${agent.name} is ${agent.type}: only a non-interactive agent runs on its own`);
        agent.goal = { ...goal, setAt: new Date().toISOString() };
        agent.state = "running";
        seal(this.#agents);
        return publicOf(agent);
    }

    /** Pauses or resumes a non-interactive agent. Its goal and permission stay. */
    setState(id: string, state: "running" | "paused") {
        const agent = this.#mutable(id);
        if (agent.type !== "autonomous") throw new Error(`${agent.name} is ${agent.type}: only a non-interactive agent can be paused`);
        if (state === "running" && !agent.goal) throw new Error(`${agent.name} has no goal yet: start it with a goal first`);
        agent.state = state;
        seal(this.#agents);
        return publicOf(agent);
    }

    #mutable(id: string) {
        const agent = this.#agents[id];
        if (!agent) throw new Error(`there is no agent ${id}`);
        if (agent.retiredAt) throw new Error(`${agent.name} is retired`);
        return agent;
    }

    /**
     * Moves agents from old owners (workspace ids) to their wallet accounts: identity is the wallet now.
     * Returns the old id → new id of each agent moved, for the records keyed by agent id.
     */
    reown(owners: Record<string, string>): Record<string, string> {
        const moved: Record<string, string> = {};
        for (const agent of Object.values(this.#agents)) {
            const account = owners[agent.owner];
            if (!account || agent.owner === account) continue;
            const id = `${account}/${agent.slug}`;
            if (this.#agents[id]) continue; // a name the account already uses: leave the old one where it is
            delete this.#agents[agent.id];
            moved[agent.id] = id;
            agent.id = id;
            agent.owner = account;
            this.#agents[id] = agent;
        }
        if (Object.keys(moved).length) seal(this.#agents);
        return moved;
    }

    /** Records the agent's id in the agent registry, once its owner registered it there. */
    setRegistry(id: string, registryId: string) {
        const agent = this.#mutable(id);
        agent.registryId = registryId;
        seal(this.#agents);
        return publicOf(agent);
    }

    retire(id: string) {
        const agent = this.#agents[id];
        if (!agent) throw new Error(`there is no agent ${id}`);
        agent.retiredAt ??= new Date().toISOString();
        this.#wallets.delete(id);
        seal(this.#agents);
        return publicOf(agent);
    }
}
