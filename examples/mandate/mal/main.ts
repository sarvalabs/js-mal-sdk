// The MOI Authority Layer: its MCP connector, the agent wallet, and its web app's sign-in.
//
//   POST /mcp                                         the connector everyone adds in Claude (OAuth sign-in): connect
//                                                     your wallet, create and use agents, give and revoke permissions,
//                                                     history. A chat acts as one of your interactive agents. A routine
//                                                     run acts as its non-interactive agent, with the run pass it was woken with.
//   POST /agents/<account>/<agent secret>/mcp         internal, for the local runner only (the gateway doesn't pass it):
//                                                     one non-interactive agent's tools, without OAuth.
//   /.well-known/*, /authorize, /token, /register     the connector's OAuth sign-in (mal/auth, from moi-mcp)
//   GET /cards/<agent account>                        an agent's card, which its entry in the agent registry points to
//   /admin/*                                          for the web app (ADMIN_TOKEN); ?user= is the wallet account
//
// The wallet account is the user. A Claude connection proves which account it is by
// having the phone sign a sign-in message, checked on MOI (accounts.ts). Writes are
// signed on the phone, through js-mal-sdk. The service creates each agent's account and
// holds its key; the user's phone registers the agent in the agent registry on MOI
// (mal.agents.create), which records the user as its owner. Agents' orders and payments are signed with the agents' own
// keys (agents.ts); a connection signs only as the one agent it is bound to. This
// server holds no key of the user's.

import QRCode from "qrcode";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import type { NextFunction, Request, Response } from "express";
import { buildAgentCard, didOf, validateGrant, type Grant, type Mal, type RecordedEvent } from "js-mal-sdk";
import { config, dataPath, readJson, writeJson } from "../shared/config.js";
import { KMOI_ASSET_ID, MAS0AssetLogic } from "js-moi-sdk";
import { KMOI, LOGIC, accountExists, balanceOf, malFor, short, walletOf } from "../shared/chain.js";
import { emit, type Tagged } from "../shared/events.js";
import { admin, createApp, listen, requireAdmin } from "../shared/http.js";
import { McpServer, guarded, mountMcp, reply } from "../shared/mcp.js";
import { CONTEXT, buildScope, limitsOf, type Limits } from "../shared/scope.js";
import { fromToken, newId, now, rupees, sign, signInMessage, toToken, userPaymentMessage, verifyMessage, type Order, type Payment, type PaymentRequest, type Quote, type Signed } from "../shared/signed.js";
import { AgentWallet, type Agent, type AgentType } from "./agents.js";
import { SELLERS, all as listings } from "../orchard/catalog.js";
import { checkApproval, peekApproval, withApproval, type Outcome } from "./approvals.js";
import { appOnlyTool, card, cardTool, registerCard } from "../shared/card.js";
import { Phone, PhoneSigner, type PhoneLike } from "../shared/phone.js";
import { EmulatedPhone, nextEmulatorMnemonic } from "../shared/phone-emulator.js";
import { WalletLogin } from "../shared/wallet-login.js";
import { routines } from "../shared/routines.js";
import { connections, workspaceAccounts } from "./accounts.js";
import { mountAuth } from "./auth/index.js";

const agents = new AgentWallet();
// Identity is the wallet now: agents of the old workspaces move to their accounts (once; a no-op after).
routines.rekey(agents.reown(workspaceAccounts()));
/** Pays the fees the service sponsors. It signs nothing else. */
const host = await walletOf("host");
/** Reads MOI for everyone: permissions, events, agents. Writes go through each person's own client, on their phone. */
const reader = await malFor();

/**
 * Each account's verified registry events, for history. A record lives in its issuer's account, so a person's
 * history is their own account's events: read once, then only the heights since. Callers at the same moment share a read.
 */
const ledgers = new Map<string, { next: number; events: RecordedEvent[] }>();
const ledgerReads = new Map<string, Promise<RecordedEvent[]>>();
const eventsOf = (account: string): Promise<RecordedEvent[]> => {
    let read = ledgerReads.get(account);
    if (!read) {
        read = (async () => {
            const ledger = ledgers.get(account) ?? { next: 0, events: [] };
            for await (const event of reader.events.list({ account, fromHeight: ledger.next, verified: true })) {
                ledger.events.push(event);
                ledger.next = event.height + 1;
            }
            ledgers.set(account, ledger);
            return ledger.events;
        })().finally(() => ledgerReads.delete(account));
        ledgerReads.set(account, read);
    }
    return read;
};

/**
 * One person, as this server sees them. A chat session is one Claude connection (its OAuth sign-in): its phone,
 * and the account the phone proved. An account session acts for an account directly (the web app, an agent's
 * link): it uses a connected phone of that account when a write needs a tap.
 */
class Session {
    #yours: { account: string; mal: Promise<Mal> } | undefined;
    /** The account a tool call last told Claude was connected; if none did, the wallet card tells Claude itself. */
    walletDelivered: string | undefined;
    /** The sign-in signature the phone is asked for once it connects. */
    proof: Promise<void> | undefined;
    proofError: string | undefined;

    constructor(readonly id: string, readonly phone: PhoneLike | undefined, readonly fixedAccount?: string) {}

    /** The account this session acts for: the one its phone proved, or the one it was opened for. */
    get account(): string | undefined {
        return this.fixedAccount ?? connections.get(this.id).account;
    }

    /** The account, or an error that tells Claude what to do. */
    get owner(): string {
        const account = this.account;
        if (!account) throw new Error("The user's wallet isn't connected in this chat yet: call connect_wallet first.");
        return account;
    }

    emit(event: Tagged) {
        emit({ ...event, user: this.account ?? `conn:${this.id}` });
    }

    /** This person's phone, as a signer: each write it sends waits for their tap. */
    signer() {
        const phone = this.phone;
        if (!phone?.connected() || !phone.account) throw new Error("the user's phone isn't connected: connect the wallet in this chat (connect_wallet), or sign in to Mandate again");
        if (phone.account !== this.owner) throw new Error("the connected phone holds a different account than this session");
        return new PhoneSigner(phone);
    }

    /** js-mal-sdk, signing as this person, on their phone: every write waits for their tap. */
    mal(): Promise<Mal> {
        const signer = this.signer();
        if (this.#yours?.account !== this.owner) this.#yours = { account: this.owner, mal: malFor(signer) };
        return this.#yours.mal;
    }

    /** One of this person's agents, by name. Never someone else's. */
    agent(name: string): Agent {
        const agent = agents.find(this.owner, name);
        if (!agent) throw new Error(`you have no agent called ${name}. Your agents: ${agents.list(this.owner).map((a) => a.name).join(", ") || "none yet"}`);
        return agent;
    }

    /** The interactive agent this person's chats act as: the one this connection chose, or their first. */
    chatAgent(): Agent {
        const slug = connections.get(this.id).chatAgent;
        const chosen = slug ? agents.find(this.owner, slug) : undefined;
        const agent = chosen && !chosen.retiredAt ? chosen : agents.list(this.owner).find((a) => a.type === "interactive" && !a.retiredAt);
        if (!agent) throw new Error("This chat has no agent yet. Ask the user what to name it and confirm it's interactive, then call create_agent. Never pick a name for them.");
        return agent;
    }

    /** The chat's agent, or nothing (for labels). */
    chatAgentOrNone(): Agent | undefined {
        try {
            return this.chatAgent();
        } catch {
            return undefined;
        }
    }

    /** Makes `agent` this connection's chat agent if it has none (or its old one is retired). */
    adopt(agent: Agent) {
        const slug = connections.get(this.id).chatAgent;
        const current = slug && this.account ? agents.find(this.account, slug) : undefined;
        if (!current || current.retiredAt) connections.set(this.id, { chatAgent: agent.slug });
    }
}

// --- sessions ---------------------------------------------------------------------

/** For automated tests only (scripts/e2e.ts): each new phone is an emulator with a test key. A demo always uses real phones. */
const phoneFor = (id: string, owner: () => string | undefined): PhoneLike => {
    const mnemonic = nextEmulatorMnemonic();
    return mnemonic ? new EmulatedPhone(mnemonic) : new Phone(id, { storage: `walletconnect-${id}.json`, prefix: id, owner });
};
const chats = new Map<string, Session>();
/** Sessions being made: requests that arrive together for a new connection share one session and one phone. */
const making = new Map<string, Promise<Session>>();
/** A Claude connection's session, by its sign-in (OAuth user id). */
const chatSession = (uid: string): Promise<Session> => {
    const session = chats.get(uid);
    if (session) return Promise.resolve(session);
    let pending = making.get(uid);
    if (!pending) {
        pending = (async () => {
            const id = `c-${uid.slice(0, 24)}`;
            let made: Session | undefined;
            const phone = phoneFor(id, () => made?.account);
            await phone.init();
            made = new Session(uid, phone);
            chats.set(uid, made);
            return made;
        })().finally(() => making.delete(uid));
        making.set(uid, pending);
    }
    return pending;
};
// Connections that proved an account reconnect their phones at start, from their saved WalletConnect sessions.
for (const uid of Object.keys(readJson<Record<string, unknown>>("connections.json", {}))) await chatSession(uid).catch(() => {});

/** Mandate's sign-in (the web app): the same proof, a phone of its own (it signs revokes made from the web app). */
const webLogin = new WalletLogin({ service: "MOI Authority", key: "web-login", url: config.public.web() });
await webLogin.init();

/** A session that acts for an account, with a connected phone of it when there is one (a chat's, or the web app's). */
const accountSession = (account: string) => {
    const a = account.toLowerCase();
    const phone = [...chats.values()].find((s) => s.account === a && s.phone?.connected() && s.phone.account === a)?.phone ?? webLogin.phoneFor(a);
    return new Session(`acct:${a}`, phone, a);
};
// The stolen-permission test's attacker exists from the start.
await agents.rogue().catch((error: Error) => console.error("[mal] couldn't make the rogue agent:", error.message));

// --- permissions ------------------------------------------------------------------

type Status = "live" | "revoked" | "expired";
const statusOf = (g: Grant): Status => (g.status === "active" ? "live" : g.status);

const grantCache = new Map<string, Grant>();
/** The most recent grants this person gave, newest first. */
const GRANTS_READ = 50;
/** How many grants each account had at the last read: the next read starts near the end in one call. */
const grantTotals = new Map<string, number>();
/** Reads that are under way, per account: callers at the same moment share one read of MOI. */
const grantReads = new Map<string, Promise<Grant[]>>();
const readGrants = async (account: string): Promise<Grant[]> => {
    // An account MOI doesn't know (not registered yet, or a reset devnet) has given none: the SDK reads it as empty.
    const list = (offset: number) => reader.grants.list(account, { offset, limit: GRANTS_READ });
    // From the last total, with room for 10 new ones; more than that (or fewer than before) reads the newest again.
    const known = grantTotals.get(account) ?? 0;
    const from = Math.max(0, known - (GRANTS_READ - 10));
    let page = await list(from);
    if (page.total > from + page.items.length || page.total < known) page = await list(Math.max(0, page.total - GRANTS_READ));
    grantTotals.set(account, page.total);
    const grants = await Promise.all(page.items.map(async (id) => {
        const cached = grantCache.get(id);
        if (cached && statusOf(cached) !== "live") return cached; // revoked and expired are final
        const grant = await reader.grants.get(id);
        if (grant) grantCache.set(id, grant);
        return grant;
    }));
    return grants.filter((g): g is Grant => Boolean(g)).reverse();
};
const grantsOf = async (s: Session, limit = 20): Promise<Grant[]> => {
    const account = s.account;
    if (!account) return [];
    let read = grantReads.get(account);
    if (!read) {
        read = readGrants(account).finally(() => grantReads.delete(account));
        grantReads.set(account, read);
    }
    return (await read).slice(0, limit);
};

const nameOf = (s: Session, did: string) => (s.account && did === didOf(s.account) ? "you" : agents.byDid(did)?.name ?? short(did));
const idOf = (did: string) => agents.byDid(did)?.id ?? did;

const describe = (s: Session, g: Grant) => {
    const limits = limitsOf(g.scope);
    return {
        permission_id: g.grantId,
        status: statusOf(g),
        to: g.grantees.map((did) => nameOf(s, did)),
        to_ids: g.grantees.map(idOf),
        context: labelOf(g),
        products: limits?.products,
        sellers: limits?.sellers,
        max_per_order: limits && rupees(limits.maxAmount),
        budget: limits?.maxTotal ? rupees(limits.maxTotal) : undefined,
        budget_amount: limits?.maxTotal,
        pay_to: limits?.payees,
        expires_at: new Date(g.expiresAt * 1000).toISOString(),
        seconds_left: Math.max(0, g.expiresAt - now()),
    };
};

/** A grant exactly as MOI holds it, for "view raw grant". */
const rawGrant = async (id: string) => {
    const grant = await reader.grants.get(id);
    if (!grant) throw new Error(`there is no permission ${id}`);
    return { grant: JSON.parse(JSON.stringify(grant, (_k, v) => (typeof v === "bigint" ? v.toString() : v))), tx: txOf[id] ?? {}, registry: LOGIC.authority() };
};

/** The newest grant held by `agent` from its owner: a live one if it has one. */
const permissionOf = async (s: Session, agent: Agent, preferred?: string): Promise<Grant | undefined> => {
    const held = (await grantsOf(s)).filter((g) => g.grantees.includes(agent.did));
    if (preferred) return held.find((g) => g.grantId === preferred) ?? (await reader.grants.get(preferred)) ?? undefined;
    return held.find((g) => statusOf(g) === "live") ?? held[0];
};

// --- the writes a person signs on their phone ---------------------------------------

/**
 * A person's writes cost fuel, and their balance must back all the storage their account holds on MOI: a write that
 * would hold more than the balance backs runs, and then the network discards it (STATE_REVERTED). Each permission
 * holds about 3 KMOI's worth for good, revoked or not. On devnet the service sponsors both, so their phone needs no
 * KMOI: before each write it tops their account up to what their records need, plus room (at least 200 KMOI), up to
 * a daily cap per account (SPONSOR_DAILY_KMOI, 400 by default). It never creates or funds an account that isn't on MOI.
 */
const SPONSOR_CAP = BigInt(Number(process.env.SPONSOR_DAILY_KMOI ?? 400)) * KMOI;
/** What one permission's storage needs backed, with a margin (measured on devnet: about 3 KMOI). */
const BACKING_PER_GRANT = 5n * KMOI;
const sponsored = readJson<Record<string, { day: string; amount: string }>>("sponsorship.json", {});
/** The permissions an account has written: they live in its own account, so MOI counts them in one read. */
const grantsWrittenBy = async (account: string) => (await reader.grants.list(account, { limit: 1 })).total;
const sponsorFuel = async (account: string) => {
    if (!(await accountExists(account))) {
        throw new Error(`your wallet's account ${short(account)} isn't registered on this MOI network (${config.rpcUrl || config.network}) yet. ` +
            "Register it in MOI Wallet, then connect again.");
    }
    // The records it holds, and the next one.
    const written = await grantsWrittenBy(account);
    const backing = BigInt(written + 1) * BACKING_PER_GRANT;
    const floor = backing + 100n * KMOI;
    const balance = await balanceOf(account);
    if (balance >= floor) return;
    const day = new Date().toISOString().slice(0, 10);
    const today = sponsored[account]?.day === day ? BigInt(sponsored[account].amount) : 0n;
    const top = floor + 100n * KMOI - balance;
    if (today + top > SPONSOR_CAP) {
        if (balance >= backing + 20n * KMOI) return; // enough for a few more writes; tomorrow's allowance tops it up
        throw new Error(`your account has used today's sponsored fees (${Number(SPONSOR_CAP / KMOI)} KMOI), and its ${written} permissions need about ${Number(backing / KMOI)} KMOI on MOI. ` +
            "Add KMOI to it in MOI Wallet, or try again tomorrow.");
    }
    const response = await new MAS0AssetLogic(KMOI_ASSET_ID, host).transfer(account, top).send();
    await response.wait();
    sponsored[account] = { day, amount: String(today + top) };
    writeJson("sponsorship.json", sponsored);
    console.log(`[mal] topped ${short(account)} up to ${Number((balance + top) / KMOI)} KMOI`);
};

/**
 * The user's own name for each permission ("iPhone 17 for me"). It's for their screens only, so it stays here; on
 * MOI the grant's context says what it's for (CONTEXT), which is what Orchard and Tessera check.
 */
const labels = (() => {
    const saved = readJson<Record<string, string>>("grant-labels.json", {});
    return {
        get: (grantId: string): string | undefined => saved[grantId],
        set(grantId: string, label: string) {
            saved[grantId] = label;
            writeJson("grant-labels.json", saved);
        },
    };
})();
const labelOf = (g: Grant) => labels.get(g.grantId) ?? "Shopping";

/** The MOI transaction behind each grant and revocation, for the cards' raw view. */
const txOf = readJson<Record<string, { created?: string; revoked?: string }>>("grant-tx.json", {});
const rememberTx = (grantId: string, change: { created?: string; revoked?: string }) => {
    txOf[grantId] = { ...txOf[grantId], ...change };
    writeJson("grant-tx.json", txOf);
};

/** What a permission says, for a card: before it's signed (from the input) or after (from MOI). */
const termsOf = (agent: Agent | undefined, limits: Limits | null | undefined, context: string, expiresAt: number) => ({
    agent: agent?.name,
    agent_type: agent?.type,
    agent_did: agent?.did,
    context,
    products: limits?.products,
    sellers: limits?.sellers,
    max_per_order: limits && rupees(limits.maxAmount),
    budget: limits?.maxTotal ? rupees(limits.maxTotal) : undefined,
    pay_to: limits?.payees,
    expires_at: new Date(expiresAt * 1000).toISOString(),
});

const createGrant = async (s: Session, agent: Agent, limits: Limits, minutes: number, context: string) => {
    if (agent.retiredAt) throw new Error(`${agent.name} is retired; it can't be given permissions`);
    const mal = await s.mal();
    await sponsorFuel(s.owner);
    // The service it's for (Orchard), and the user's own label for it, which only Mandate shows.
    const input = {
        context: CONTEXT,
        grantees: [agent.did],
        scope: buildScope(limits),
        maxDelegationDepth: 0,
        expiresAt: now() + Math.round(minutes * 60),
    };
    validateGrant(input, now()); // before the phone asks: a mistake is reported here, not after the tap
    const productName = (id: string) => listings().find((l) => l.product === id)?.name ?? id;
    const list = (items: string[]) => items.length > 1 ? `${items.slice(0, -1).join(", ")} or ${items.at(-1)}` : items[0];
    const summary = `${agent.name} may buy ${list(limits.products.map(productName))} from ${list(limits.sellers.map((x) => SELLERS[x] ?? x))}, up to ${rupees(limits.maxAmount)} per order${limits.maxTotal ? ` and ${rupees(limits.maxTotal)} in total` : ""}, for ${minutes} min`;
    const outcome = await withApproval(s.owner, `Give ${agent.name} a permission`, summary, async () => {
        const { grantId, hash } = await mal.grants.create(input);
        labels.set(grantId, context);
        rememberTx(grantId, { created: hash });
        s.emit({ type: "chain", name: "GrantCreated", id: grantId, hash, text: summary, agent: agent.id });
        s.emit({ type: "refresh" });
        return { permission_id: grantId, tx: hash, summary };
    });
    return { outcome, terms: { ...termsOf(agent, limits, context, input.expiresAt), minutes }, signing: { method: "mal.grants.create", input } };
};

/** Revokes this person's permissions: one approval; their phone asks once per permission. */
const revokeGrants = async (s: Session, grantIds: string[]) => {
    const grants = await Promise.all(grantIds.map(async (id) => {
        const grant = await reader.grants.get(id).catch(() => null);
        if (!grant) throw new Error(`there is no permission ${id}`);
        if (!s.account || grant.grantorDid !== didOf(s.account)) throw new Error(`${id} isn't one of your permissions`);
        return grant;
    }));
    const live = grants.filter((g) => statusOf(g) !== "revoked");
    const view = { permissions: grants.map((g) => describe(s, g)) };
    if (live.length === 0) return { outcome: { status: "approved", message: "Already revoked." } as Partial<Outcome>, ...view, signing: undefined };
    const mal = await s.mal();
    await sponsorFuel(s.owner);
    const who = [...new Set(live.flatMap((g) => g.grantees.map((did) => nameOf(s, did))))].join(", ");
    const what = live.length === 1 ? `${labelOf(live[0])}: stops at once, for every service` : `all ${live.length} of ${who}'s permissions: stop at once, for every service`;
    const outcome = await withApproval(s.owner, `Revoke ${who}'s permission${live.length > 1 ? "s" : ""}`, what, async () => {
        const revoked = [];
        for (const grant of live) {
            const { hash } = await mal.grants.revoke(grant.grantId);
            grantCache.delete(grant.grantId);
            rememberTx(grant.grantId, { revoked: hash });
            s.emit({ type: "chain", name: "GrantRevoked", id: grant.grantId, hash, text: `You revoked ${who}'s permission`, agent: idOf(grant.grantees[0]) });
            revoked.push({ permission_id: grant.grantId, tx: hash });
        }
        s.emit({ type: "refresh" });
        return { revoked };
    });
    return { outcome, ...view, signing: { method: "mal.grants.revoke", input: live.map((g) => g.grantId) } };
};

// --- the agent registry: who owns each agent, on MOI ---------------------------------

/**
 * Retires one of this person's agents: it signs nothing from now on. In one approval their phone revokes its live
 * permissions and, if it's registered as theirs, marks it deprecated in the agent registry (final there too).
 */
const retireAgent = async (s: Session, agent: Agent) => {
    const ids = await liveOf(s, agent);
    const listed = Boolean(agent.registryId);
    const done = agents.retire(agent.id);
    s.emit({ type: "refresh" });
    if (!ids.length && !listed) return { outcome: { status: "approved", message: `${agent.name} is retired. It had no live permission.` } as Partial<Outcome>, view: {} };
    const mal = await s.mal();
    await sponsorFuel(s.owner);
    const steps = [ids.length ? `revokes its ${ids.length === 1 ? "live permission" : `${ids.length} live permissions`}` : "", listed ? "marks it deprecated in the agent registry" : ""].filter(Boolean);
    const outcome = await withApproval(s.owner, `Retire ${agent.name}`, `${steps.join(" and ")}. Final.`, async () => {
        // Registered: one SDK call revokes its permissions, then marks it deprecated. Revocations go first, so a
        // failure part-way leaves it with less access, never more. Not registered: just the revocations.
        const ended = listed
            ? (await mal.agents.retire(agent.registryId!, { revokeGrants: ids })).revoked
            : await Promise.all(ids.map(async (id) => (await mal.grants.revoke(id), id)));
        const revoked = ended.map((id) => {
            grantCache.delete(id);
            s.emit({ type: "chain", name: "GrantRevoked", id, text: `You revoked ${agent.name}'s permission`, agent: agent.id });
            return { permission_id: id };
        });
        if (listed) s.emit({ type: "chain", name: "AgentRetired", text: `You retired ${agent.name}: deprecated in the agent registry`, agent: agent.id });
        s.emit({ type: "refresh" });
        return { retired: done.name, revoked, deprecated: listed ? agent.registryId : null };
    });
    const permissions = (await Promise.all(ids.map((id) => reader.grants.get(id)))).filter((g): g is Grant => Boolean(g)).map((g) => describe(s, g));
    const callsite = [ids.length ? "RevokeGrant" : "", listed ? "SetAgentStatus" : ""].filter(Boolean).join(", then ");
    return {
        outcome,
        view: {
            retiring: agent.name,
            permissions,
            phone: { callsite, logic: ids.length ? LOGIC.authority() : LOGIC.agents() ?? "", logic_name: ids.length ? "Authority registry" : "Agent registry" },
            signing: { method: listed ? "mal.agents.retire" : "mal.grants.revoke", input: { revoke: ids, ...(listed ? { agent_registry: { agent_id: agent.registryId, status: "DEPRECATED" } } : {}) } },
        },
    };
};

/** Where an agent's card is: the url and card_uri of its registry entry. */
const cardUrlOf = (agent: Agent) => `${config.public.mal()}/cards/${agent.account}`;

/**
 * Registers one of this person's agents in the agent registry on MOI. Their phone signs RegisterAgent, so the
 * registry records them as its owner (the sender), and the agent's account as the wallet it operates from.
 */
const registerAgent = async (s: Session, agent: Agent) => {
    if (agent.registryId) throw new Error(`${agent.name} is already registered as yours on MOI (${agent.registryId})`);
    if (agent.retiredAt) throw new Error(`${agent.name} is retired`);
    const mal = await s.mal();
    await sponsorFuel(s.owner);
    // This service hosts the card itself, so it passes cardUri: no upload.
    const input = { url: cardUrlOf(agent), cardUri: cardUrlOf(agent), wallet: agent.account };
    const outcome = await withApproval(s.owner, `Register ${agent.name} as your agent`, `the agent registry on MOI records you as the owner of ${short(agent.did)}`, async () => {
        const { agentId: registryId } = await mal.agents.create(input);
        const done = agents.setRegistry(agent.id, registryId);
        s.emit({ type: "chain", name: "AgentRegistered", text: `You registered ${agent.name} as your agent (${registryId})`, agent: agent.id });
        s.emit({ type: "refresh" });
        return {
            ...agentView(done),
            summary: `${agent.name} is registered on MOI as yours (${registryId})`,
            next: agent.type === "autonomous"
                ? "Tell the user it's registered as theirs on MOI, and that its setup steps are in Mandate, the web app (Non-interactive tab)."
                : "Tell the user it's registered as theirs on MOI. It has no permission yet: don't offer one unless they ask.",
        };
    });
    const view = { agent: { name: agent.name, type: agent.type, did: agent.did, account: agent.account, owner: s.owner }, signing: { method: "mal.agents.create", input: { url: input.url, card_uri: input.cardUri, wallet: input.wallet, owner: `${s.owner} (you: the sender)` } } };
    return { outcome, view };
};

/** Creates an agent: the service makes its key and its MOI account; then the user's phone registers it as theirs. */
const createAgent = async (s: Session, name: string, type: AgentType) => {
    s.signer(); // their phone registers it: refuse before making an account it can't register
    const agent = await agents.create(s.owner, name, type);
    if (type === "interactive") s.adopt(agent);
    s.emit({ type: "chain", name: "AgentCreated", text: `New ${type} agent ${agent.name}: ${short(agent.did)}`, agent: agent.id });
    s.emit({ type: "refresh" });
    return { agent, ...(await registerAgent(s, agent)) };
};

// --- permission drafts: the user edits a permission on its card before their phone signs it ---

interface Draft {
    id: string;
    user: string;
    agent: string;
    limits: Limits;
    minutes: number;
    context: string;
    createdAt: number;
    /** Once sent: the phone approval it started. */
    approval?: string;
}
const drafts = new Map<string, Draft>();
const DRAFT_TTL = 60 * 60_000;

/** The fields a permission card edits, as the user (or Claude) sets them. */
interface Terms {
    agent?: string;
    products?: string[];
    sellers?: string[];
    max_amount?: number;
    max_total?: number;
    minutes?: number;
    context?: string;
}

/**
 * Checks a permission before it ever reaches the phone. The same rules run on the
 * card (for the user) and here (the card is never trusted).
 */
const validateTerms = (s: Session, t: Required<Pick<Terms, "products" | "sellers" | "max_amount" | "minutes">> & Terms) => {
    const problems: Record<string, string> = {};
    const known = new Set(listings().map((l) => l.product));
    if (!t.products.length) problems.products = "pick at least one product";
    else if (t.products.some((p) => !known.has(p))) problems.products = `Orchard doesn't sell ${t.products.filter((p) => !known.has(p)).join(", ")}`;
    if (!t.sellers.length) problems.sellers = "pick at least one seller";
    else if (t.sellers.some((x) => !SELLERS[x])) problems.sellers = `Orchard has no seller ${t.sellers.filter((x) => !SELLERS[x]).join(", ")}`;
    if (!Number.isInteger(t.max_amount) || t.max_amount <= 0) problems.max_amount = "the most per order must be above zero";
    if (t.max_total !== undefined && (!Number.isInteger(t.max_total) || t.max_total <= 0)) problems.max_total = "the total budget must be above zero";
    else if (t.max_total !== undefined && t.max_total < t.max_amount) problems.max_total = `the total (${rupees(t.max_total)}) can't be less than one order (${rupees(t.max_amount)})`;
    if (!Number.isFinite(t.minutes) || t.minutes < 1 || t.minutes > 7 * 24 * 60) problems.minutes = "between 1 minute and 7 days";
    let agent: Agent | undefined;
    try {
        agent = t.agent ? s.agent(t.agent) : s.chatAgent();
        if (agent.retiredAt) problems.agent = `${agent.name} is retired`;
        if (agent.type === "rogue") problems.agent = "pick one of your agents";
    } catch (error) {
        problems.agent = (error as Error).message;
    }
    return { agent, problems };
};

/** What a permission card offers to pick from: the user's agents and Orchard's catalogue. */
const draftOptions = (s: Session) => ({
    agents: agents.list(s.owner).filter((a) => !a.retiredAt).map((a) => ({ name: a.name, type: a.type })),
    products: [...new Map(listings().map((l) => [l.product, { id: l.product, name: l.name }])).values()],
    sellers: Object.entries(SELLERS).map(([id, name]) => ({ id, name })),
});

const draftView = (s: Session, d: Draft) => {
    const agent = agents.byId(d.agent);
    return {
        draft_id: d.id,
        terms: { ...termsOf(agent, d.limits, d.context, now() + d.minutes * 60), minutes: d.minutes, max_amount: d.limits.maxAmount, max_total: d.limits.maxTotal },
        options: draftOptions(s),
    };
};

/** Sends a draft (as edited) to the phone: the same path whether the card or Claude sends it. */
const sendDraft = async (s: Session, id: string, edits: Terms = {}) => {
    const d = drafts.get(id);
    if (!d || d.user !== s.owner || Date.now() - d.createdAt > DRAFT_TTL) throw new Error("that permission draft has expired; ask for the permission again");
    if (d.approval) return { outcome: peekApproval(d.approval) as Outcome, terms: undefined, signing: undefined, draft: d };
    const current = agents.byId(d.agent);
    const t = {
        agent: edits.agent ?? current?.name,
        products: edits.products ?? d.limits.products,
        sellers: edits.sellers ?? d.limits.sellers,
        max_amount: edits.max_amount ?? d.limits.maxAmount,
        max_total: edits.max_total ?? d.limits.maxTotal,
        minutes: edits.minutes ?? d.minutes,
        context: edits.context ?? d.context,
    };
    const { agent, problems } = validateTerms(s, t);
    if (Object.keys(problems).length || !agent) throw Object.assign(new Error(Object.values(problems).join("; ")), { problems });
    const limits: Limits = { products: t.products, sellers: t.sellers, maxAmount: t.max_amount, maxTotal: t.max_total ?? t.max_amount, payees: ["orchard"] };
    Object.assign(d, { agent: agent.id, limits, minutes: t.minutes, context: t.context });
    const sent = await createGrant(s, agent, limits, t.minutes, t.context);
    if (sent.terms) d.approval = sent.outcome.approval_id;
    return { ...sent, draft: d };
};

/** Every live permission an agent holds from this person. */
const liveOf = async (s: Session, agent: Agent) => (await grantsOf(s, 50)).filter((g) => g.grantees.includes(agent.did) && statusOf(g) === "live").map((g) => g.grantId);

// --- the agent's side -----------------------------------------------------------------

/** Who signed, and a short form of the signature: a token is for services; this is for people. */
const signatureOf = (agent: Agent, signature: string) => ({
    signed_by: `${agent.name} (${agent.did})`,
    signature: `${signature.slice(0, 10)}…${signature.slice(-8)} (ECDSA secp256k1, with ${agent.name}'s own key)`,
});

/**
 * Signs an order with the agent's own key. The wallet signs any order its agent
 * asks for: it is the agent's key, not a gatekeeper. Whether the order may go
 * through is decided by Orchard and Tessera, each on its own, from MOI. An agent
 * with no live permission still signs (naming none), so the shop refuses it.
 */
const signOrder = async (s: Session, agent: Agent, quoteToken: string, permissionId?: string) => {
    const quote = fromToken<Quote>(quoteToken);
    const grant = await permissionOf(s, agent, permissionId);
    const live = grant && statusOf(grant) === "live" ? grant : undefined;
    const order: Order = { v: 1, ref: (permissionId ? grant?.grantId : live?.grantId) ?? "", agentDid: agent.did, agentRegistryId: agent.registryId, quote, nonce: newId("n"), issuedAt: now() };
    const signed = await sign(await agents.wallet(agent.id), "order", order);
    return {
        summary: order.ref
            ? `${agent.name} signed: ${quote.payload.quantity} × ${quote.payload.name}, ${rupees(quote.payload.amount)}, under ${order.ref}`
            : `${agent.name} signed: ${quote.payload.quantity} × ${quote.payload.name}, ${rupees(quote.payload.amount)}, with no permission`,
        signed: {
            what: "An order",
            item: `${quote.payload.quantity} × ${quote.payload.name}`,
            seller: SELLERS[quote.payload.seller] ?? quote.payload.seller,
            amount: rupees(quote.payload.amount),
            permission: order.ref || "none",
            ...signatureOf(agent, signed.signature),
        },
        next: "Send order_token to Orchard's place_order. Orchard decides.",
        order_token: toToken(signed),
    };
};

/**
 * Signs a merchant's payment request with the agent's own key: the agent authorises
 * exactly that amount, to that payee, for that order. Tessera checks it on MOI.
 */
const signPayment = async (agent: Agent, requestToken: string) => {
    const request = fromToken<PaymentRequest>(requestToken);
    const r = request.payload;
    if (r.agentDid !== agent.did) throw new Error(`this payment request is for another agent, not ${agent.name}`);
    const payment: Payment = { v: 1, request, agentDid: agent.did, agentRegistryId: agent.registryId, ref: r.ref, issuedAt: now() };
    const signed = await sign(await agents.wallet(agent.id), "payment", payment);
    const payee = r.payee.charAt(0).toUpperCase() + r.payee.slice(1);
    return {
        summary: `${agent.name} signed a payment of ${rupees(r.amount)} to ${payee} for ${r.item}`,
        signed: {
            what: "A payment",
            item: r.item,
            pay_to: payee,
            amount: rupees(r.amount),
            order: r.orderId,
            permission: r.ref,
            ...signatureOf(agent, signed.signature),
        },
        next: "Send payment_token to Orchard's confirm_payment. Only if the user asked to pay Tessera directly: Tessera's pay instead.",
        payment_token: toToken(signed),
    };
};

/**
 * The user pays a merchant's payment request themselves: their phone signs it, with their own key, so no agent's
 * permission is spent on authorising it. Only the person who gave the permission the order was placed under can.
 * Tessera checks that on its own, on MOI.
 */
const payDirectly = async (s: Session, requestToken: string) => {
    const owner = s.owner;
    if (!proven(s)) throw new Error("the user's phone isn't connected in this chat: call connect_wallet first");
    const request = fromToken<PaymentRequest>(requestToken);
    const r = request.payload;
    // Only an interactive agent works with the user, so only its orders can be paid by the user; a non-interactive agent always pays its own.
    if (agents.byDid(r.agentDid)?.type === "autonomous") throw new Error("this order is a non-interactive agent's: it always signs its own payment (sign_payment)");
    const grant = await reader.grants.get(r.ref).catch(() => null);
    if (!grant || grant.grantorDid !== didOf(owner)) throw new Error("only the person who gave the agent this order's permission can pay it themselves");
    if (r.expiresAt < now()) throw new Error("this payment request has expired: place the order again");
    const payee = r.payee.charAt(0).toUpperCase() + r.payee.slice(1);
    const agent = agents.byDid(r.agentDid);
    const payment: Payment = { v: 1, request, agentDid: r.agentDid, ref: r.ref, payerDid: didOf(owner), issuedAt: now() };
    const summary = `Pay ${rupees(r.amount)} to ${payee} for ${r.item}, yourself`;
    const outcome = await withApproval(owner, `Pay ${payee} yourself`, summary, async () => {
        const signed: Signed<Payment> = { payload: payment, signer: owner, signature: await s.phone!.signMessage(userPaymentMessage(payment)) };
        return {
            summary: `The user signed a payment of ${rupees(r.amount)} to ${payee} on their phone`,
            next: "Send payment_token to Tessera's pay (to pay Tessera directly), or to Orchard's confirm_payment.",
            payment_token: toToken(signed),
        };
    });
    return { outcome, payment: { item: r.item, amount: rupees(r.amount), pay_to: payee, order: r.orderId, agent: agent?.name ?? short(r.agentDid), permission: r.ref } };
};

/**
 * Run passes. The web app wakes a non-interactive agent's routine with a notice that carries a fresh pass; the routine
 * gives it to the tools on the shared connector, and they act as that agent for that run. A chat never gets one,
 * so a chat can't sign as a non-interactive agent. A pass names one agent, works only for its owner's connection,
 * and expires after 20 minutes.
 */
const RUN_PASS_MS = 20 * 60_000;
const PASSES = "run-passes.json";
const runPasses = {
    issue(agent: Agent) {
        const all = Object.fromEntries(Object.entries(readJson<Record<string, { agent: string; expiresAt: number }>>(PASSES, {})).filter(([, p]) => p.expiresAt > Date.now()));
        const pass = `rp_${randomBytes(16).toString("hex")}`;
        all[pass] = { agent: agent.id, expiresAt: Date.now() + RUN_PASS_MS };
        writeJson(PASSES, all);
        return { pass, expires_at: new Date(all[pass].expiresAt).toISOString() };
    },
    /** The non-interactive agent a pass opens for this account, or an error that says why not. */
    open(pass: string, owner: string): Agent {
        const found = readJson<Record<string, { agent: string; expiresAt: number }>>(PASSES, {})[pass.trim()];
        if (!found) throw new Error("that run pass isn't valid: only a run Mandate woke has one");
        if (found.expiresAt < Date.now()) throw new Error("that run pass has expired: this run is over; the next price signal starts a new one");
        const agent = agents.byId(found.agent);
        if (!agent || agent.owner !== owner) throw new Error("that run pass is for an agent of another account");
        if (agent.retiredAt) throw new Error(`${agent.name} is retired: it can't sign anything`);
        return agent;
    },
    agentOf: (pass: unknown) => (typeof pass === "string" ? readJson<Record<string, { agent: string }>>(PASSES, {})[pass.trim()]?.agent : undefined),
};
const RUN_PASS = z.string().optional().describe("Only in a routine run: the run pass from the notice that woke you. Without it, you act as the chat's interactive agent.");

const agentTools = (mcp: McpServer, s: Session, agent: (pass?: string) => Agent) => {
    mcp.registerTool("my_authority", {
        title: "My authority",
        description: "Who this agent is (name, did) and what it may do right now, from its permissions on MOI: products, sellers, the most per order, the budget, and how long is left. " +
            "For a non-interactive agent, also its goal from the user and its progress (phase done means the goal is met: buy nothing more).",
        inputSchema: { run_pass: RUN_PASS },
        annotations: { readOnlyHint: true },
    }, async ({ run_pass }) => guarded(async () => {
        const me = agent(run_pass);
        const held = (await grantsOf(s)).filter((g) => g.grantees.includes(me.did));
        const live = held.filter((g) => statusOf(g) === "live").length;
        const goal = me.type === "autonomous" ? { goal: me.goal ?? null, progress: await phaseOf(s, me) } : {};
        return reply({ agent: me.name, did: me.did, type: me.type, ...goal, permissions: held.map((g) => describe(s, g)), summary: live ? `${live} live permission(s)` : `${me.name} has no live permission` });
    }));

    mcp.registerTool("sign_order", {
        title: "Sign order",
        description: "Signs an order for an Orchard quote with this agent's own key, under its live permission (or none, if it has none). " +
            "Returns order_token for Orchard's place_order. This only signs: Orchard and Tessera check the permission on MOI and decide.",
        inputSchema: {
            quote_token: z.string().describe("From Orchard's get_quote, exactly as returned"),
            permission_id: z.string().optional().describe("Which permission to act under (grt_…); default: the agent's newest live one"),
            run_pass: RUN_PASS,
        },
    }, async ({ quote_token, permission_id, run_pass }) => guarded(async () => reply(await signOrder(s, agent(run_pass), quote_token, permission_id))));

    mcp.registerTool("sign_payment", {
        title: "Sign payment",
        description: "Signs a merchant's payment_request (from Orchard's place_order) with this agent's own key: it authorises exactly that amount, to that payee, for that order. " +
            "Returns payment_token for Orchard's confirm_payment (or, if the user asks to pay Tessera directly, Tessera's pay). This only signs: Tessera checks the permission on MOI and decides.",
        inputSchema: { payment_request: z.string().describe("From Orchard's place_order, exactly as returned"), run_pass: RUN_PASS },
    }, async ({ payment_request, run_pass }) => guarded(async () => reply(await signPayment(agent(run_pass), payment_request))));
};

// --- a person's phone, as their chat sees it -------------------------------------------

/** Whether this chat's phone has proved the account it holds (the sign-in signature). */
const proven = (s: Session) => Boolean(s.phone?.connected() && s.phone.account && s.account === s.phone.account);

/** Everything the wallet card shows. The pairing QR goes only to the card, never to the model. */
const walletView = async (s: Session, withQr: boolean) => {
    const phone = s.phone!;
    const connected = proven(s);
    return {
        connected,
        signing_in: phone.connected() && !connected && !s.proofError,
        account: connected ? phone.account : undefined,
        did: connected ? phone.did : undefined,
        delivered: connected && s.walletDelivered === phone.account,
        network: config.rpcUrl ? "MOI private devnet" : `MOI ${config.network}`,
        qr_svg: withQr && !phone.connected() && phone.pairingUri ? await QRCode.toString(phone.pairingUri, { type: "svg", margin: 0, errorCorrectionLevel: "M" }) : undefined,
    };
};

const connected = (s: Session) => ({
    status: "connected", summary: `Phone connected: ${short(s.phone!.did!)}`, account: s.phone!.account, did: s.phone!.did,
    account_short: short(s.phone!.account!), note: "When you mention the account, write account_short.",
});

/** The phone signs a sign-in message; the signature is checked against the account's key on MOI. Then the chat is that account. */
const prove = async (s: Session) => {
    const phone = s.phone!;
    const account = phone.account!;
    if (!(await accountExists(account))) throw new Error(`The wallet's account ${short(account)} isn't registered on MOI yet. Register it in MOI Wallet, then connect again.`);
    const message = signInMessage("the MOI Authority Layer", account, randomBytes(12).toString("hex"));
    const signature = await phone.signMessage(message);
    const ok = await verifyMessage(account, message, signature);
    if (ok === null) throw new Error("MOI couldn't be reached to check the sign-in. Try again in a moment.");
    if (!ok) throw new Error("The sign-in signature doesn't match the account's key on MOI.");
    connections.set(s.id, { account, linkedAt: new Date().toISOString() });
    s.emit({ type: "refresh" });
};

/** Waits for the scan, then the sign-in tap, for up to `ms` in all. Nothing is written on MOI to connect. */
const waitForWallet = async (s: Session, ms: number) => {
    const phone = s.phone!;
    const until = Date.now() + ms;
    while (!phone.connected() && Date.now() < until) await new Promise((r) => setTimeout(r, 750));
    if (!phone.connected()) {
        return { status: "waiting", summary: "Waiting for the QR scan", message: "Not scanned yet. Call wait_for_wallet again; don't ask the user to confirm." };
    }
    if (!proven(s)) {
        if (!s.proof || s.proofError) {
            s.proofError = undefined;
            s.proof = prove(s).catch((error: Error) => {
                const rejected = /reject|denied|declined|cancel/i.test(error.message) || (error as { code?: number }).code === 5000;
                s.proofError = rejected ? "The user declined the sign-in on their phone." : error.message;
            });
        }
        await Promise.race([s.proof, new Promise((r) => setTimeout(r, Math.max(1000, until - Date.now())))]);
        if (s.proofError) return { status: "failed", summary: "Sign-in failed", message: s.proofError };
        if (!proven(s)) return { status: "approve_on_phone", summary: "Phone connected; waiting for the sign-in tap", message: "Connected. The phone is asking the user to sign in (a signature, not a transaction). Call wait_for_wallet again." };
    }
    s.walletDelivered = phone.account;
    return connected(s);
};

/**
 * Ends this connection's WalletConnect session and unlinks its account: the chat is nobody until it connects again.
 * Nothing on MOI changes (agents, permissions and goals stay the account's), and the web app's own sign-in is untouched.
 */
const disconnectWallet = async (s: Session) => {
    const account = s.account;
    // Tell the account's screens before the link goes: after it, events from this session belong to no account.
    if (account) s.emit({ type: "refresh" });
    await s.phone?.disconnect();
    connections.set(s.id, { account: undefined, chatAgent: undefined, linkedAt: undefined });
    s.walletDelivered = undefined;
    s.proof = undefined;
    s.proofError = undefined;
    if (!account) return { status: "disconnected", summary: "No wallet was connected", message: "This chat had no wallet connected." };
    // Routine runs use this same connection: until it's linked again, their run passes are refused.
    const running = agents.list(account).filter((a) => a.type === "autonomous" && a.state === "running" && !a.retiredAt).map((a) => a.name);
    const routinesNote = running.length
        ? ` Tell the user: their non-interactive agent${running.length > 1 ? "s" : ""} ${running.join(", ")} can't run on this connection until they connect again; price signals will start ${running.length > 1 ? "their routines" : "its routine"}, and the run will be refused.`
        : "";
    return {
        status: "disconnected",
        summary: `Wallet disconnected: ${short(account)}`,
        routines_blocked: running,
        message: `This chat is no longer linked to the user's wallet. Their agents and permissions on MOI are unchanged. To use them again, call connect_wallet.${routinesNote}`,
    };
};

/**
 * How MOI Wallet shows each write: a logic call, by its routine and logic, with its arguments encoded. The card
 * names both, so the user can match what their phone shows to the decoded terms on the card.
 */
const onPhone = (action: "grant" | "revoke" | "agent" | "pay") => action === "pay" ? undefined : ({
    callsite: { grant: "CreateGrant", revoke: "RevokeGrant", agent: "RegisterAgent" }[action],
    logic: action === "agent" ? (LOGIC.agents() ?? "") : LOGIC.authority(),
    logic_name: action === "agent" ? "Agent registry" : "Authority registry",
});

/** The card for a write waiting on the phone: what is signed, and its state. */
const approvalCard = (action: "grant" | "revoke" | "agent" | "pay", outcome: Partial<Outcome> & { summary?: string }, view: Record<string, unknown>) =>
    card("approval", {
        ...outcome,
        message: outcome.status === "waiting"
            ? "Your phone is asking the user to approve this; the card shows what they're signing. Call check_approval with this approval_id now (it waits for the tap). Don't ask the user to tell you when they've tapped."
            : outcome.message,
    }, { action, phone: onPhone(action), ...view });

/** Units a non-interactive agent has bought (paid for) toward its current goal: Orchard's records. */
const progressOf = async (agent: Agent) => {
    if (!agent.goal) return { bought: 0, quantity: 0 };
    const rows = await admin<{ at: string; quantity?: number; payment?: { status: string } }[]>(`${config.local.orchard}/admin/orders?agent=${encodeURIComponent(agent.id)}`).catch(() => []);
    const bought = rows.filter((o) => o.payment?.status === "paid" && o.at >= agent.goal!.setAt).reduce((n, o) => n + (o.quantity ?? 1), 0);
    return { bought, quantity: agent.goal.quantity };
};

/** Where a non-interactive agent stands: its goal, its switch, its permission and its progress, in one word. */
type Phase = "no_goal" | "running" | "paused" | "waiting_for_permission" | "done" | "retired";
const phaseOf = async (s: Session, agent: Agent): Promise<{ phase: Phase; bought: number; quantity: number }> => {
    if (agent.retiredAt) return { phase: "retired", bought: 0, quantity: 0 };
    const { bought, quantity } = await progressOf(agent);
    if (!agent.goal) return { phase: "no_goal", bought, quantity };
    if (bought >= quantity) return { phase: "done", bought, quantity };
    if (agent.state === "paused") return { phase: "paused", bought, quantity };
    return { phase: (await liveOf(s, agent)).length ? "running" : "waiting_for_permission", bought, quantity };
};

/** An agent, as tools and the web app show it. Only a non-interactive agent has a link of its own, a goal and a phase. */
const agentView = (agent: Agent) => ({
    name: agent.name,
    id: agent.id,
    type: agent.type,
    did: agent.did,
    retired: Boolean(agent.retiredAt),
    created_at: agent.createdAt,
    // Its entry in the agent registry on MOI, whose owner is the user; null until they register it.
    registry_id: agent.registryId ?? null,
    ...(agent.type === "autonomous" ? { routine_connectors: connectorsOf(), goal: agent.goal ?? null, state: agent.state ?? null } : {}),
});
const agentViewFull = async (s: Session, agent: Agent) => ({ ...agentView(agent), ...(agent.type === "autonomous" ? { progress: await phaseOf(s, agent) } : {}) });

// --- the MCP servers ------------------------------------------------------------------

const userServer = (s: Session) => {
    const mcp = new McpServer({ name: "moi-authority-layer", version: "0.2.0" }, {
        instructions: "MOI Authority Layer: the user gives AI agents scoped, revocable permissions, signed on their phone. " +
            "Your tool results render as live cards in the chat: don't repeat what a card shows, and never paste tokens, ids or links unless asked. Keep replies to a line or two. " +
            "Phone steps never need the user to say 'done': after connect_wallet call wait_for_wallet, and after create_agent, register_agent, create_grant, revoke, retire_agent or pay_direct call check_approval, until it's finished. " +
            "The user creates their own agents: always ask them for the name and the type (interactive: works with them in chats like this one; non-interactive: runs on its own as a Claude routine, type 'autonomous') before create_agent. Never choose either for them. " +
            "In this chat you act as the user's current interactive agent (my_authority says which, with its did): to buy, get a quote from Orchard (pass buyer_did: the agent's did), " +
            "sign it with sign_order here, place it with Orchard; if Orchard accepts, sign its payment_request with sign_payment here and send it to Orchard's confirm_payment. " +
            "Only when the user says so: they pay it themselves (pay_direct here, approved on their phone), and either payment can go straight to Tessera's pay instead of Orchard. " +
            "Orchard, and Tessera (Orchard's payment gateway), decide from the permission on MOI. When they refuse, " +
            "tell the user plainly that the agent doesn't have the authority for it, and the reason, then stop: don't offer to create or widen a permission unless the user asks. " +
            "Never retry a refused order in a different way to get around a limit.",
    });
    registerCard(mcp);

    cardTool(mcp, "connect_wallet", {
        title: "Connect phone wallet",
        description: "Connects the user's MOI Wallet (on their phone) over WalletConnect. Shows a card in the chat with a QR code to scan; " +
            "the key never leaves the phone. Right after this returns, call wait_for_wallet (don't wait for the user to reply). " +
            "Set show_link only if the user says they can't see the QR code: it returns the pairing link to paste into MOI Wallet.",
        inputSchema: { show_link: z.boolean().optional() },
    }, async ({ show_link }) => guarded(async () => {
        const phone = s.phone!;
        if (proven(s)) {
            s.walletDelivered = phone.account;
            return card("wallet", connected(s), await walletView(s, false));
        }
        if (!phone.connected()) {
            s.walletDelivered = undefined;
            const uri = await phone.pair();
            if (show_link) return reply({ status: "pairing", link: uri, message: "Give the user this link to paste into MOI Wallet's WalletConnect screen, then call wait_for_wallet." });
        }
        return card("wallet", {
            status: phone.connected() ? "approve_on_phone" : "scan",
            summary: "Showing the QR code",
            message: "The card shows a QR code. Tell the user in one line to scan it with MOI Wallet, then call wait_for_wallet right away.",
        }, await walletView(s, false));
    }));

    mcp.registerTool("wait_for_wallet", {
        title: "Wait for the phone",
        description: "Waits (up to about 50 seconds) for the user to scan the QR code and approve on their phone, including the one-time " +
            "registration on MOI. Returns status connected when done. If it returns waiting or approve_on_phone, call it again (up to 5 times) without asking the user.",
        inputSchema: {},
        annotations: { readOnlyHint: true },
    }, async () => guarded(async () => reply(await waitForWallet(s, 50_000))));

    mcp.registerTool("disconnect_wallet", {
        title: "Disconnect phone wallet",
        description: "Only when the user asks: ends the WalletConnect session with their phone and unlinks this Claude connection from their wallet account. " +
            "Nothing on MOI changes: their agents and permissions stay, and live permissions keep working until revoked. It also stops their non-interactive agents' routine runs " +
            "on this connection until they connect again. To connect again (the same wallet or another), call connect_wallet.",
        inputSchema: {},
        annotations: { destructiveHint: false, idempotentHint: true },
    }, async () => guarded(async () => reply(await disconnectWallet(s))));

    cardTool(mcp, "create_agent", {
        title: "Create agent",
        description: "Registers a new AI agent for the user, with its own MOI identity (did:moi) and its own key in the agent wallet. " +
            "Before calling, ask the user for both: the agent's name (their choice) and its type. interactive = it works with the user in chats like this one, " +
            "and becomes this chat's agent if it's the first. autonomous = non-interactive: it runs on its own as a Claude routine; its routine uses the same three connectors as this chat, and Mandate (the web app) walks the user through connecting it. " +
            "Never choose the name or the type for the user. The service creates its account; then the user's phone registers it as theirs in the agent registry on MOI: " +
            "a card shows while the phone asks; call check_approval with the approval_id. A new agent can do nothing until the user gives it a permission.",
        inputSchema: {
            name: z.string().min(2).max(32).describe("The name the user chose, as they wrote it"),
            type: z.enum(["interactive", "autonomous"]).describe("The type the user chose"),
        },
    }, async ({ name, type }) => guarded(async () => {
        const { agent, outcome, view } = await createAgent(s, name, type as AgentType);
        const chat = type === "interactive" && s.chatAgentOrNone()?.id === agent.id;
        return approvalCard("agent", {
            ...outcome,
            summary: `${agent.name} (${type}) is ${short(agent.did)}${chat ? "; this chat now acts as it" : ""}. The phone is asking to register it as the user's`,
        }, view);
    }));

    cardTool(mcp, "register_agent", {
        title: "Register an agent as yours",
        description: "Registers one of the user's agents in the agent registry on MOI, with the user as its owner: their phone signs it. " +
            "create_agent already does this; use it for an agent that isn't registered yet (list_agents: registry_id null), only when the user asks. " +
            "Shows a card while the phone asks; then call check_approval with the approval_id.",
        inputSchema: { name: z.string().describe("The agent's name") },
    }, async ({ name }) => guarded(async () => {
        const { outcome, view } = await registerAgent(s, s.agent(name));
        return approvalCard("agent", outcome, view);
    }));

    mcp.registerTool("list_agents", {
        title: "List agents",
        description: "The user's agents: name, type, MOI identity, whether retired, and which one this chat acts as.",
        inputSchema: {},
        annotations: { readOnlyHint: true },
    }, async () => guarded(async () => {
        const current = s.chatAgentOrNone()?.id;
        return reply({ chat_agent: current ? agents.byId(current)?.name : null, agents: await Promise.all(agents.list(s.owner).map(async (a) => ({ ...(await agentViewFull(s, a)), this_chat: a.id === current }))) });
    }));

    mcp.registerTool("use_agent", {
        title: "Use agent",
        description: "Switches which of the user's interactive agents this chat acts as. Only when the user asks to.",
        inputSchema: { name: z.string() },
    }, async ({ name }) => guarded(async () => {
        const agent = s.agent(name);
        if (agent.type !== "interactive") throw new Error(`${agent.name} is ${agent.type}: a chat can only act as an interactive agent`);
        if (agent.retiredAt) throw new Error(`${agent.name} is retired`);
        connections.set(s.id, { chatAgent: agent.slug });
        s.emit({ type: "refresh" });
        return reply({ summary: `This chat now acts as ${agent.name}`, agent: agentView(agent) });
    }));

    cardTool(mcp, "retire_agent", {
        title: "Retire agent",
        description: "Retires one of the user's agents for good: it signs nothing from now on; in one phone approval its live permissions are revoked and, if registered, it's marked deprecated in the agent registry on MOI. " +
            "Its history stays. Only when the user asks. If the result has an approval_id, call check_approval with it.",
        inputSchema: { name: z.string() },
    }, async ({ name }) => guarded(async () => {
        const { outcome, view } = await retireAgent(s, s.agent(name));
        if (outcome.status === "approved" && !outcome.approval_id) return reply({ status: "approved", summary: outcome.message });
        return approvalCard("revoke", outcome, view);
    }));

    mcp.registerTool("start_agent", {
        title: "Start a non-interactive agent",
        description: "Gives one of the user's non-interactive agents its goal, in the user's words, and starts it: from then on, each price signal from Orchard starts its routine, " +
            "until it has bought quantity units or the user pauses it. Without a live permission it still runs, and Orchard refuses it. Ask the user what the agent should do and how many units before calling. " +
            "Only price signals for the goal's product start it. " +
            "If the result says waiting_for_permission, tell the user it needs a permission to buy anything, and draft one with create_grant (agent: its name) only when they ask. Calling it again replaces the goal.",
        inputSchema: {
            name: z.string().describe("The non-interactive agent's name"),
            goal: z.string().min(3).max(300).describe("What it should do, in the user's words, e.g. 'Buy AirPods Pro 3 from Orchard Official when the price drops'"),
            product: z.string().describe("The Orchard product id the goal is about, e.g. airpods-pro-3 (Orchard's search_products lists them)"),
            quantity: z.number().int().min(1).max(100).describe("How many units to buy in all"),
        },
    }, async ({ name, goal, product, quantity }) => guarded(async () => {
        const known = [...new Set(listings().map((l) => l.product))];
        if (!known.includes(product)) throw new Error(`Orchard has no product ${product}. Its products: ${known.join(", ")}`);
        const agent = agents.start(s.agent(name).id, { text: goal, product, quantity });
        s.emit({ type: "refresh" });
        const view = await agentViewFull(s, agent);
        return reply({ ...view, summary: view.progress?.phase === "waiting_for_permission" ? `${agent.name} has its goal and runs on each price signal, but it has no permission: Orchard will refuse it until you give it one` : `${agent.name} is running: ${goal}` });
    }));

    mcp.registerTool("stop_agent", {
        title: "Pause a non-interactive agent",
        description: "Pauses one of the user's non-interactive agents: price signals no longer start its routine. Its goal and permission stay; resume_agent carries on. Only when the user asks.",
        inputSchema: { name: z.string() },
    }, async ({ name }) => guarded(async () => {
        const agent = agents.setState(s.agent(name).id, "paused");
        s.emit({ type: "refresh" });
        return reply({ ...(await agentViewFull(s, agent)), summary: `${agent.name} is paused` });
    }));

    mcp.registerTool("resume_agent", {
        title: "Resume a non-interactive agent",
        description: "Resumes a paused non-interactive agent, with the goal it had.",
        inputSchema: { name: z.string() },
    }, async ({ name }) => guarded(async () => {
        const agent = agents.setState(s.agent(name).id, "running");
        s.emit({ type: "refresh" });
        return reply({ ...(await agentViewFull(s, agent)), summary: `${agent.name} is running again` });
    }));

    cardTool(mcp, "create_grant", {
        title: "Propose a permission",
        description: "Proposes a permission for one of the user's agents to buy at Orchard and pay with Tessera: which products, which sellers, the most per order, the most in total, for how long. " +
            "Only when the user asks for a permission. Nothing is signed yet: a card shows every field, and the user can change any of them there and press Send to my phone. " +
            "If they tell you a change instead, call create_grant again with the new values. If they say to send it as it is, call send_grant with the draft_id. " +
            "agent defaults to this chat's agent. max_total is the budget for all orders together; if the user gives none, it's one order's worth (max_amount). " +
            "Use Orchard's product and seller ids (search_products lists them).",
        inputSchema: {
            agent: z.string().optional().describe("The agent's name; default: this chat's agent"),
            products: z.array(z.string()).min(1).describe("Product ids from Orchard's search_products"),
            sellers: z.array(z.string()).min(1).describe("Seller ids from Orchard's search_products"),
            max_amount: z.number().int().positive().describe("The most one order may cost, in rupees"),
            max_total: z.number().int().positive().optional().describe("The most all orders together may cost, in rupees (a budget)"),
            minutes: z.number().min(1).max(7 * 24 * 60).describe("How long the permission lasts, 1 minute to 7 days"),
            context: z.string().max(120).optional().describe("A short label, e.g. 'iPhone 17 for me'"),
        },
    }, async (t) => guarded(async () => {
        const { agent, problems } = validateTerms(s, t);
        if (Object.keys(problems).length || !agent) throw new Error(Object.values(problems).join("; "));
        const d: Draft = {
            id: newId("draft"), user: s.owner, agent: agent.id, minutes: t.minutes, createdAt: Date.now(),
            limits: { products: t.products, sellers: t.sellers, maxAmount: t.max_amount, maxTotal: t.max_total ?? t.max_amount, payees: ["orchard"] },
            context: t.context ?? `${agent.name}: ${t.products.join(", ")}`,
        };
        drafts.set(d.id, d);
        return card("grant_draft", {
            status: "draft",
            draft_id: d.id,
            summary: `Permission for ${agent.name}, ready to review`,
            message: "The card shows the permission. Tell the user in one line to check it and press Send to my phone (they can change any field first), then stop and wait for them. " +
                "When they say they've sent it, call check_approval with the approval_id they give. If they ask for a change in words, call create_grant again with the new values; if they say send it as it is, call send_grant.",
        }, draftView(s, d));
    }));

    cardTool(mcp, "send_grant", {
        title: "Send a permission to the phone",
        description: "Sends a proposed permission (draft_id from create_grant) to the user's phone to approve, exactly as it stands. Only when the user says to send it. " +
            "Shows a card while the phone asks; then call check_approval with the approval_id.",
        inputSchema: { draft_id: z.string() },
    }, async ({ draft_id }) => guarded(async () => {
        const { outcome, terms, signing } = await sendDraft(s, draft_id);
        return approvalCard("grant", outcome, terms ? { terms, signing } : {});
    }));

    // The card's own Send button: the edited fields, validated again here.
    appOnlyTool(mcp, "ui_send_grant", {
        title: "Send the edited permission",
        description: "The permission card's Send to my phone button.",
        inputSchema: {
            draft_id: z.string(),
            agent: z.string().optional(),
            products: z.array(z.string()).optional(),
            sellers: z.array(z.string()).optional(),
            max_amount: z.number().optional(),
            max_total: z.number().optional(),
            minutes: z.number().optional(),
            context: z.string().max(120).optional(),
        },
    }, async ({ draft_id, ...edits }) => {
        try {
            const { outcome, terms, signing } = await sendDraft(s, draft_id, edits);
            return { content: [{ type: "text", text: "ok" }], structuredContent: { outcome, action: "grant", terms, signing } };
        } catch (error) {
            return { content: [{ type: "text", text: (error as Error).message }], structuredContent: { error: (error as Error).message, problems: (error as { problems?: unknown }).problems ?? null } };
        }
    });

    cardTool(mcp, "pay_direct", {
        title: "Pay directly",
        description: "Only when the user says they want to pay themselves: their phone (MOI Wallet) signs the merchant's payment_request (from Orchard's place_order) " +
            "with their own key, instead of the agent's sign_payment. Shows a card while the phone asks; call check_approval with the approval_id. Once approved, " +
            "its result has payment_token: send it to Tessera's pay (or Orchard's confirm_payment). Only the person who gave the agent the order's permission can.",
        inputSchema: { payment_request: z.string().describe("From Orchard's place_order, exactly as returned") },
    }, async ({ payment_request }) => guarded(async () => {
        const { outcome, payment } = await payDirectly(s, payment_request);
        return approvalCard("pay", outcome, { payment });
    }));

    mcp.registerTool("check_approval", {
        title: "Check approval",
        description: "Waits (up to about 50 seconds) for the user to approve or reject a request on their phone. If it's still waiting, call it again (up to 5 times) without asking the user.",
        inputSchema: { approval_id: z.string() },
        annotations: { readOnlyHint: true },
    }, async ({ approval_id }) => guarded(async () => reply(await checkApproval(approval_id))));

    cardTool(mcp, "revoke", {
        title: "Revoke a permission",
        description: "Revokes permissions: every service refuses them from the next request on. Final. Give a permission_id, or an agent to revoke " +
            "every live permission it holds. Shows a card while the user approves on their phone; then call check_approval with the approval_id.",
        inputSchema: { permission_id: z.string().optional(), agent: z.string().optional() },
    }, async ({ permission_id, agent }) => guarded(async () => {
        let ids: string[];
        if (permission_id) ids = [permission_id];
        else {
            if (!agent) throw new Error("give a permission_id or an agent");
            const holder = s.agent(agent);
            ids = await liveOf(s, holder);
            if (ids.length === 0) return reply({ status: "approved", message: `${holder.name} has no live permission.` });
        }
        const { outcome, permissions, signing } = await revokeGrants(s, ids);
        return approvalCard("revoke", outcome, { permissions, signing });
    }));

    cardTool(mcp, "my_permissions", {
        title: "My permissions",
        description: "Every permission the user has given, newest first, with its live status on MOI. Shows them as a card.",
        inputSchema: {},
        annotations: { readOnlyHint: true },
    }, async () => guarded(async () => {
        const grants = (await grantsOf(s)).map((g) => describe(s, g));
        return card("permissions", { summary: `${grants.filter((g) => g.status === "live").length} live of ${grants.length}`, permissions: grants });
    }));

    mcp.registerTool("history", {
        title: "History",
        description: "What happened: permissions given and revoked on MOI (verified records only, with block heights), every order Orchard " +
            "accepted or refused, and every payment Tessera made or refused, for the user's agents.",
        inputSchema: {},
        annotations: { readOnlyHint: true },
    }, async () => guarded(async () => reply(await history(s))));

    // --- for the cards only (visibility: app) ---
    appOnlyTool(mcp, "ui_status", {
        title: "Card status",
        description: "Live state for a chat card: the phone, one approval, and some permissions.",
        inputSchema: { wallet: z.boolean().optional(), approval_id: z.string().optional(), permission_ids: z.array(z.string()).max(20).optional() },
        annotations: { readOnlyHint: true },
    }, async ({ wallet, approval_id, permission_ids }) => guarded(async () => {
        const permissions = permission_ids?.length
            ? (await Promise.all(permission_ids.map((id: string) => (grantCache.get(id) && statusOf(grantCache.get(id)!) !== "live" ? grantCache.get(id) : reader.grants.get(id).catch(() => null)))))
                .filter((g): g is Grant => Boolean(g)).map((g) => (grantCache.set(g.grantId, g), describe(s, g)))
            : undefined;
        return { content: [{ type: "text", text: "ok" }], structuredContent: {
            wallet: wallet ? await walletView(s, true) : undefined,
            approval: approval_id ? peekApproval(approval_id) ?? null : undefined,
            permissions,
        } };
    }));

    appOnlyTool(mcp, "ui_grant", {
        title: "Raw grant",
        description: "A permission exactly as MOI holds it.",
        inputSchema: { permission_id: z.string() },
        annotations: { readOnlyHint: true },
    }, async ({ permission_id }) => guarded(async () => ({ content: [{ type: "text", text: "ok" }], structuredContent: await rawGrant(permission_id) })));

    agentTools(mcp, s, (pass) => (pass ? runPasses.open(pass, s.owner) : s.chatAgent()));
    mcp.registerTool("report_run", {
        title: "Report run",
        description: "Only in a routine run: ends the run with a short report of what the non-interactive agent did and why, shown to the user. Needs the run pass.",
        inputSchema: { report: z.string().max(1500), outcome: z.enum(["bought", "refused", "nothing_to_do", "error"]), run_pass: z.string().describe("The run pass from the notice that woke you") },
    }, async ({ report, outcome, run_pass }) => guarded(async () => {
        const me = runPasses.open(run_pass, s.owner);
        s.emit({ type: "run", agent: me.id, agentName: me.name, state: "report", via: "routine", text: `${outcome}: ${report}` });
        return reply({ summary: "reported" });
    }));
    return mcp;
};

/** The local runner's link to one non-interactive agent (internal: the gateway doesn't pass it). */
const agentServer = (req: Request) => {
    const agent = () => {
        const found = agents.byAccount(String(req.params.account));
        if (!found) throw new Error("there is no such agent");
        return found;
    };
    const me = agent();
    const mcp = new McpServer({ name: `moi-authority-layer-agent`, version: "0.2.0" });
    const owner = accountSession(me.owner);
    agentTools(mcp, owner, agent);
    mcp.registerTool("report_run", {
        title: "Report run",
        description: "Ends a run: a short report of what this agent did and why, shown to the user.",
        inputSchema: { report: z.string().max(1500), outcome: z.enum(["bought", "refused", "nothing_to_do", "error"]) },
    }, async ({ report, outcome }) => guarded(async () => {
        owner.emit({ type: "run", agent: me.id, agentName: me.name, state: "report", via: req.get("x-runner") === "local" ? "local" : "routine", text: `${outcome}: ${report}` });
        return reply({ summary: "reported" });
    }));
    return mcp;
};

/** The connectors a routine uses: the same three everyone adds. The run pass in each notice says which agent it is. */
const connectorsOf = () => ({
    mal: `${config.public.mal()}/mcp`,
    orchard: `${config.public.orchard()}/mcp`,
    tessera: `${config.public.tessera()}/mcp`,
});

const history = async (s: Session) => {
    const onMoi: Record<string, unknown>[] = [];
    // Everything this account wrote to the registry, verified: what it gave, and what it revoked.
    for (const event of await eventsOf(s.owner)) {
        if (!("grantId" in event)) continue;
        const label = event.name === "GrantCreated" ? labels.get(event.grantId) : undefined;
        onMoi.push({ event: event.name, permission_id: event.grantId, height: event.height, tx: event.ixHash, ...(label ? { context: label } : {}) });
    }
    const ids = new Set(agents.list(s.owner).map((a) => a.id));
    const theirs = (rows: { agentId?: string }[] | null) => rows?.filter((r) => r.agentId && ids.has(r.agentId)) ?? null;
    const [orchard, tessera] = await Promise.all([
        admin<{ agentId?: string }[]>(`${config.local.orchard}/admin/orders`).then(theirs, () => null),
        admin<{ agentId?: string }[]>(`${config.local.tessera}/admin/ledger`).then(theirs, () => null),
    ]);
    const summary = `${onMoi.length} records on MOI`;
    return { summary, on_moi: onMoi, orchard, tessera };
};

// --- HTTP --------------------------------------------------------------------------

const app = createApp();
const notFound = (res: Response) => void res.status(404).json({ jsonrpc: "2.0", error: { code: -32001, message: "not found" }, id: null });
const chatAgentId = (s: Session) => s.chatAgentOrNone()?.id;

// The connector's sign-in (OAuth 2.1, as claude.ai's custom connectors expect). One URL for everyone: the token
// says which connection is calling; the connection's phone says which wallet account it is.
const auth = mountAuth(app, { publicUrl: config.public.mal(), dataDir: dataPath("") });
app.use("/mcp", async (req: Request, res: Response, next: NextFunction) => {
    const who = auth.authenticate(req);
    if (!who) return void res.status(401).set("WWW-Authenticate", auth.challengeHeader()).json({ jsonrpc: "2.0", error: { code: -32001, message: "sign in required" }, id: null });
    res.locals.session = await chatSession(who.userId);
    next();
});
const sessionIn = (res: Response) => res.locals.session as Session;
mountMcp(app, "/mcp", (_req, res) => userServer(sessionIn(res!)), {
    server: "mal",
    caller: (req, res) => runPasses.agentOf(req.body?.params?.arguments?.run_pass) ?? chatAgentId(sessionIn(res!)),
    user: (_req, res) => sessionIn(res!).account,
});

// The local runner's link to one non-interactive agent (internal): only its own secret opens it, and only while it's non-interactive and not retired.
app.use("/agents/:account/:secret/mcp", (req: Request, res: Response, next: NextFunction) => {
    const agent = agents.byAccount(String(req.params.account));
    return agent && agent.type === "autonomous" && !agent.retiredAt && String(req.params.secret) === config.secrets.agent(agent.account) ? next() : notFound(res);
});
mountMcp(app, "/agents/:account/:secret/mcp", agentServer, {
    server: "mal",
    caller: (req) => agents.byAccount(String(req.params.account))?.id,
    user: (req) => agents.byAccount(String(req.params.account))?.owner,
});

/** The account an admin call is about: ?user= or { user }, a wallet account. */
const adminSession = (req: Request) => {
    const account = String(req.query.user ?? req.body?.user ?? "").toLowerCase();
    if (!/^0x[0-9a-f]{64}$/.test(account)) throw Object.assign(new Error("which account? (user)"), { status: 400 });
    return accountSession(account);
};

// The web app's sign-in: the browser shows the QR (or taps a remembered wallet); the web app sets the cookie.
app.post("/admin/login/start", requireAdmin, async (req, res) => {
    try {
        res.json(await webLogin.start(typeof req.body?.remember === "string" ? req.body.remember : undefined));
    } catch (error) {
        res.status(400).json({ error: (error as Error).message });
    }
});
app.get("/admin/login/status", requireAdmin, (req, res) => res.json(webLogin.status(String(req.query.login ?? ""))));


app.get("/admin/state", requireAdmin, async (req, res) => {
    const s = adminSession(req);
    const account = s.account;
    res.json({
        user: { id: s.owner },
        chat_agent: null,
        phone: { connected: Boolean(s.phone?.connected()), account, did: account && didOf(account) },
        agents: await Promise.all(agents.list(s.owner).map((a) => agentViewFull(s, a))),
        permissions: (await grantsOf(s).catch(() => [])).map((g) => describe(s, g)),
    });
});
app.get("/admin/grant/:id", requireAdmin, async (req, res) => {
    try {
        res.json(await rawGrant(String(req.params.id)));
    } catch (error) {
        res.status(404).json({ error: (error as Error).message });
    }
});
/** A run pass for one non-interactive agent: the web app puts it in the notice that wakes the agent's routine. */
app.post("/admin/run-pass", requireAdmin, (req, res) => {
    const agent = agents.byId(String(req.body?.agent ?? ""));
    if (!agent || agent.type !== "autonomous" || agent.retiredAt) return void res.status(404).json({ error: "no such non-interactive agent" });
    res.json(runPasses.issue(agent));
});
/** An agent's card: what its entry in the agent registry points to. Public: a registry entry is public too. */
app.get("/cards/:account", (req, res) => {
    const agent = agents.byAccount(String(req.params.account));
    if (!agent || agent.type === "rogue") return void res.status(404).json({ error: "no such agent" });
    res.json(buildAgentCard({ protocol: "mcp", protocolVersion: "2025-06-18" }, {
        name: agent.name,
        description: agent.type === "autonomous" ? "A non-interactive shopping agent: it runs on its own as a Claude routine, within the permissions its owner signs on MOI." : "An interactive shopping agent: it works with its owner in Claude, within the permissions they sign on MOI.",
        version: "1.0.0",
        url: cardUrlOf(agent),
        preferredTransport: "JSONRPC",
        skills: [{ id: "shop", name: "Shop at Orchard", description: "Gets quotes, signs orders and pays through Tessera, within its MOI permission.", tags: ["shopping", "payments"] }],
    }));
});
/** Every agent, for Orchard and Tessera to name a signer and place it with its owner. */
app.get("/admin/agents", requireAdmin, (_req, res) => res.json(agents.all().map(({ id, name, did, owner, type }) => ({ id, name, did, owner, type }))));
app.post("/admin/emulator", requireAdmin, (req, res) => {
    if (!process.env.PHONE_EMULATOR_MNEMONICS && !process.env.PHONE_EMULATOR_MNEMONIC) return res.status(404).json({ error: "no phone emulator" });
    EmulatedPhone.rejectNext = Number(req.body?.rejectNext ?? 0);
    res.json({ rejectNext: EmulatedPhone.rejectNext });
});
app.post("/admin/revoke", requireAdmin, async (req, res) => res.json((await revokeGrants(adminSession(req), [String(req.body.permission_id)])).outcome));
/** Creates an agent from the web app: a name and a type, as in chat. */
app.post("/admin/agents", requireAdmin, async (req, res) => {
    try {
        const s = adminSession(req);
        const type = String(req.body.type);
        if (type !== "interactive" && type !== "autonomous") throw new Error("type is interactive or autonomous");
        // The phone asks to register it; this waits for the tap (its request lasts 5 minutes).
        const { agent, outcome } = await createAgent(s, String(req.body.name ?? ""), type);
        const done = outcome.status === "waiting" ? await checkApproval(outcome.approval_id, 5 * 60_000) : outcome;
        res.json({ ...agentView(agents.byId(agent.id) ?? agent), registration: done.status, registration_error: done.status === "approved" ? null : done.message });
    } catch (error) {
        res.status(400).json({ error: (error as Error).message });
    }
});

/**
 * Which non-interactive agents a price signal starts. One market for everyone: agents of every account whose goal is the
 * product that moved (no product: a signal about the whole market, like a new listing, which concerns them all).
 */
app.get("/admin/wakeable", requireAdmin, async (req, res) => {
    const product = typeof req.query.product === "string" && req.query.product ? req.query.product : undefined;
    const concerned = agents.all().filter((a) => a.type === "autonomous" && !a.retiredAt && a.goal && (!product || !a.goal.product || a.goal.product === product));
    // A goal set before goals named their product can't be matched: say so, rather than start it on every signal.
    const unnamed = product ? concerned.filter((a) => !a.goal!.product) : [];
    const phases = await Promise.all(concerned.filter((a) => !unnamed.includes(a)).map(async (a) => ({ id: a.id, ...(await phaseOf(accountSession(a.owner), a)) })));
    // A running agent with its goal unmet is started even without a live permission: it tries, and Orchard and
    // Tessera refuse it, in its log. Only a paused agent, or one whose goal is met, sits a signal out.
    const wakes = (phase: Phase) => phase === "running" || phase === "waiting_for_permission";
    res.json({
        wake: phases.filter((p) => wakes(p.phase)).map((p) => p.id),
        skipped: [...phases.filter((p) => !wakes(p.phase)), ...unnamed.filter((a) => a.state === "running").map((a) => ({ id: a.id, phase: "no_product" }))],
    });
});
/** Pause or resume a non-interactive agent from the web app. */
app.post("/admin/agents/state", requireAdmin, async (req, res) => {
    try {
        const s = adminSession(req);
        const agent = agents.byId(String(req.body.agent));
        if (!agent || agent.owner !== s.owner) throw new Error("pick one of your agents");
        agents.setState(agent.id, req.body.state === "paused" ? "paused" : "running");
        s.emit({ type: "refresh" });
        res.json(await agentViewFull(s, agents.byId(agent.id)!));
    } catch (error) {
        res.status(400).json({ error: (error as Error).message });
    }
});

/** The stolen-permission test: the service's rogue agent signs an order with one of this person's agents' permission ids. */
app.post("/admin/attack", requireAdmin, async (req, res) => {
    const s = adminSession(req);
    let victim: Agent;
    try {
        victim = agents.byId(String(req.body.victim)) ?? s.agent(String(req.body.victim ?? ""));
        if (victim.owner !== s.owner) throw new Error("not yours");
    } catch {
        return void res.status(400).json({ error: "pick one of your agents to test" });
    }
    const grant = await permissionOf(s, victim);
    if (!grant || statusOf(grant) !== "live") return void res.status(400).json({ error: `${victim.name} has no live permission to steal yet` });
    const rogue = await agents.rogue();
    const quote = fromToken<Quote>(String(req.body.quote_token));
    const order: Order = { v: 1, ref: grant.grantId, agentDid: rogue.did, quote, nonce: newId("n"), issuedAt: now() };
    res.json({ order_token: toToken(await sign(await agents.wallet(rogue.id), "order", order)), stolen: grant.grantId, victim: victim.id });
});

/** The over-the-limit test: what one of this person's agents' live permission allows, so the rogue agent can ask for more. */
app.post("/admin/overspend", requireAdmin, async (req, res) => {
    const s = adminSession(req);
    let victim: Agent;
    try {
        victim = agents.byId(String(req.body.victim)) ?? s.agent(String(req.body.victim ?? ""));
        if (victim.owner !== s.owner || victim.type === "rogue") throw new Error("not yours");
    } catch {
        return void res.status(400).json({ error: "pick one of your agents to test" });
    }
    const grant = await permissionOf(s, victim);
    if (!grant || statusOf(grant) !== "live") return void res.status(400).json({ error: `${victim.name} has no live permission to steal yet` });
    const limits = limitsOf(grant.scope);
    if (!limits?.maxAmount) return void res.status(400).json({ error: `${victim.name}'s permission has no amount limit to go over` });
    res.json({ products: limits.products, sellers: limits.sellers, max_amount: limits.maxAmount });
});

// Errors from admin calls (a missing or wrong ?user=) answer as JSON.
app.use((error: Error & { status?: number }, _req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) return next(error);
    res.status(error.status ?? 500).json({ error: error.message });
});

listen(app, config.ports.mal, "MOI Authority Layer", [
    `connector: ${config.public.mal()}/mcp  (the same for everyone; Claude signs in)`,
    `routines:  the same connector, with the run pass each wake-up carries`,
]);
