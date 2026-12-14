// Mandate, the web app: your agents, your permissions, and every check made
// on them, live. It shows what the services report and has your controls (revoke,
// pause an agent, the stolen-permission test). It decides nothing itself.
//
// Sign in with your wallet: the account is the user. The phone signs a sign-in
// message, checked on MOI by the MOI Authority Layer, and this app keeps a signed
// session cookie. Each account sees only its own agents, permissions and events.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { NextFunction, Request, Response } from "express";
import QRCode from "qrcode";
import { config } from "../shared/config.js";
import { admin, createApp, listen, requireAdmin } from "../shared/http.js";
import { routines } from "../shared/routines.js";
import { cookieOf, readSession, secretFile, signSession } from "../shared/wallet-login.js";
import { fireRoutine, wakeAgents } from "./wake.js";

const PUBLIC = join(import.meta.dirname, "public");
const KEEP = 400;

type Event = Record<string, unknown>;
const events: Event[] = [];
// Numbers keep growing across restarts (they start from the clock), so an open page
// that reconnects after a restart never mistakes new events for ones it has seen.
let nextSeq = Date.now() * 1000;
const clients = new Set<{ res: Response; ws: string }>();
/** One event for one viewer. A pairing code is never sent to a browser. */
const lineFor = (event: Event) => {
    const { uri: _uri, user: _user, ...rest } = event;
    return `data: ${JSON.stringify(rest)}\n\n`;
};

// --- accounts: who's watching, and whose each event is ------------------------------

type AgentRow = { id: string; name: string; owner: string; type: string };
let directory: AgentRow[] = [];
/** Agents from the MOI Authority Layer: refreshed every 30 seconds and whenever something changes. */
const refreshDirectory = async () => {
    try {
        directory = await admin<AgentRow[]>(`${config.local.mal}/admin/agents`);
    } catch {}
};
setInterval(refreshDirectory, 30_000);
void refreshDirectory();
/**
 * Whether `ws`'s viewers see this event: their own (tagged with their account, or by one of their agents), or the
 * shared market. Anything else, nobody sees.
 */
const visible = (event: Event, ws: string) => {
    if (typeof event.user === "string") return event.user === ws;
    if (typeof event.agent === "string") return event.agent.split("/")[0] === ws;
    return event.type === "market" || event.type === "cleared";
};
/** One of this workspace's agents, by id; never another's. */
const ownAgent = (ws: string, id: unknown) => {
    const agent = directory.find((a) => a.id === id && a.owner === ws);
    if (!agent) throw new Error("pick one of your agents");
    return agent;
};
/** The account a request is for: the one its session cookie names. */
const wsOf = (res: Response): string => res.locals.ws as string;
/** Where each workspace last pressed reset: older events stay hidden from it. */
const clearedAt = new Map<string, number>();

const app = createApp();

// --- sign in with your wallet -------------------------------------------------------

const COOKIE = "mal_session";
const SECRET = secretFile("web-session-secret");
const secure = (req: Request) => req.secure || req.get("x-forwarded-proto") === "https";
const mal = (path: string, body?: unknown) => admin<Record<string, unknown>>(`${config.local.mal}${path}`, body);

app.post("/auth/start", async (req, res) => {
    try {
        res.json(await mal("/admin/login/start", { remember: typeof req.body?.remember === "string" ? req.body.remember : undefined }));
    } catch (error) {
        res.status(400).json({ error: (error as Error).message });
    }
});
app.get("/auth/status", async (req, res) => {
    const status = await mal(`/admin/login/status?login=${encodeURIComponent(String(req.query.login ?? ""))}`).catch((e: Error) => ({ state: "failed", error: e.message })) as { state: string; account?: string };
    if (status.state === "done" && status.account) res.cookie(COOKIE, signSession(SECRET, status.account), { httpOnly: true, sameSite: "lax", secure: secure(req), maxAge: 7 * 24 * 3600_000, path: "/" });
    res.json(status);
});
app.post("/auth/logout", (_req, res) => {
    res.clearCookie(COOKIE, { path: "/" });
    res.json({ ok: true });
});
/** The pairing QR, drawn for the browser that started its own sign-in. */
app.get("/auth/qr.svg", async (req, res) => {
    const uri = String(req.query.uri ?? "");
    if (!uri.startsWith("wc:")) return void res.status(400).end();
    res.type("image/svg+xml").send(await QRCode.toString(uri, { type: "svg", margin: 1, color: { dark: "#1c1712", light: "#ffffff" } }));
});

/** Everything else this app answers needs a signed-in account. */
app.use(["/api", "/events"], (req: Request, res: Response, next: NextFunction) => {
    const account = readSession(SECRET, cookieOf(req, COOKIE));
    if (!account) return void res.status(401).json({ error: "sign in with your wallet" });
    res.locals.ws = account;
    next();
});
app.get("/api/me", (_req, res) => res.json({ account: wsOf(res) }));

app.post("/ingest", requireAdmin, (req, res) => {
    const event = { ...req.body, seq: nextSeq++ };
    events.push(event);
    if (events.length > KEEP) events.shift();
    if (event.type === "refresh" || event.name === "AgentCreated") void refreshDirectory();
    for (const client of clients) if (visible(event, client.ws)) client.res.write(lineFor(event));
    res.json({ ok: true });
});

app.get("/events", (req, res) => {
    res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
    res.flushHeaders();
    const viewer = { res, ws: wsOf(res) };
    const after = Math.max(Number(req.query.after ?? 0), clearedAt.get(viewer.ws) ?? 0);
    for (const event of events) if ((event.seq as number) > after && visible(event, viewer.ws)) res.write(lineFor(event));
    clients.add(viewer);
    const ping = setInterval(() => res.write(": ping\n\n"), 15_000);
    res.on("close", () => {
        clearInterval(ping);
        clients.delete(viewer);
    });
});

/** Reset: clears this workspace's view only. Others keep theirs. */
app.post("/api/clear", (_req, res) => {
    const ws = wsOf(res);
    clearedAt.set(ws, (events.at(-1)?.seq as number | undefined) ?? 0);
    for (const client of clients) if (client.ws === ws) client.res.write(`data: ${JSON.stringify({ type: "cleared" })}\n\n`);
    res.json({ ok: true });
});

const moi = (path: string, body?: unknown) => admin<Record<string, unknown>>(`${config.local.mal}${path}`, body);
const store = (path: string, body?: unknown) => admin<Record<string, unknown>>(`${config.local.orchard}${path}`, body);

const tessera = (path: string) => admin<Record<string, number>>(`${config.local.tessera}${path}`);

app.get("/api/state", async (_req, res) => {
    const [you, spent] = await Promise.all([
        moi(`/admin/state?user=${encodeURIComponent(wsOf(res))}`).catch((e) => ({ error: e.message })),
        tessera("/admin/spent").catch((): Record<string, number> => ({})),
    ]);
    const permissions = ((you as { permissions?: { permission_id: string }[] }).permissions ?? []).map((p) => ({ ...p, spent: spent[p.permission_id] ?? 0 }));
    // Each non-interactive agent's routine: connected or not (never its token).
    const agents = ((you as { agents?: { id: string; type: string }[] }).agents ?? []).map((a) => {
        if (a.type !== "autonomous") return a;
        const routine = routines.get(a.id);
        return { ...a, routine: { connected: Boolean(routine), savedAt: routine?.savedAt } };
    });
    res.json({ ...you, agents, permissions, local: process.env.LOCAL_RUNNER ?? "off" });
});

// --- each non-interactive agent's Claude routine: its owner connects it -------------------

const PROMPT = () => readFileSync(join(import.meta.dirname, "routine/prompt.md"), "utf8").match(/```prompt\n([\s\S]*?)```/)?.[1]?.trim() ?? "";
app.get("/api/routine/prompt", (_req, res) => res.type("text").send(PROMPT()));
app.post("/api/routine", (req, res) => {
    try {
        routines.set(ownAgent(wsOf(res), req.body.agent).id, String(req.body.url ?? "").trim(), String(req.body.token ?? "").trim());
        res.json({ ok: true });
    } catch (error) {
        res.status(400).json({ error: (error as Error).message });
    }
});
app.post("/api/routine/forget", (req, res) => {
    try {
        routines.clear(ownAgent(wsOf(res), req.body.agent).id);
        res.json({ ok: true });
    } catch (error) {
        res.status(400).json({ error: (error as Error).message });
    }
});
/** A run with nothing to buy: proves the trigger, the connectors and the prompt, without touching the market. */
app.post("/api/routine/test", async (req, res) => {
    try {
        const agent = ownAgent(wsOf(res), req.body.agent);
        const routine = routines.get(agent.id);
        if (!routine) throw new Error("connect the routine first");
        const session = await fireRoutine(agent.id, routine, "Test run from Mandate: nothing changed in the market. Check your permissions with my_authority, then call report_run with outcome nothing_to_do and one sentence.");
        res.json({ ok: true, session });
    } catch (error) {
        res.status(400).json({ error: (error as Error).message });
    }
});
/** Creates an agent from the web app: a name and a type, as in chat. */
app.post("/api/agents", async (req, res) => res.json(await moi("/admin/agents", { user: wsOf(res), name: req.body.name, type: req.body.type }).catch((e: Error) => ({ error: e.message }))));

app.get("/api/grant/:id", async (req, res) => {
    try {
        res.json(await moi(`/admin/grant/${encodeURIComponent(req.params.id)}`));
    } catch (error) {
        res.status(404).json({ error: (error as Error).message });
    }
});
app.post("/api/revoke", async (req, res) => res.json(await moi("/admin/revoke", { user: wsOf(res), permission_id: req.body.permission_id }).catch((e: Error) => ({ error: e.message }))));
/** Tells an agent's owner why a signal didn't start it (paused, its goal met, or a goal that names no product). */
const emitSkip = (agent: string, phase: string, notice: string) => {
    const why = { paused: "it's paused", done: "its goal is met", no_product: "its goal names no product: give it its goal again in Claude" }[phase] ?? phase;
    const event = { type: "run", agent, state: "skipped", via: "routine", text: `${notice} Not started: ${why}.`, user: agent.split("/")[0], seq: nextSeq++, at: new Date().toISOString() };
    events.push(event);
    for (const client of clients) if (visible(event, client.ws)) client.res.write(lineFor(event));
};
/** Pause or resume a non-interactive agent. */
app.post("/api/agents/state", async (req, res) => res.json(await moi("/admin/agents/state", { user: wsOf(res), agent: req.body.agent, state: req.body.state }).catch((e: Error) => ({ error: e.message }))));

/**
 * Orchard's price-signal webhook. One market for everyone: the signal starts every running non-interactive agent, of any
 * account, whose goal is the product that moved (a signal about no one product, like a new listing, starts them all).
 */
app.post("/signals", requireAdmin, async (req, res) => {
    const notice = String(req.body?.notice ?? "").slice(0, 500);
    const product = typeof req.body?.product === "string" ? req.body.product : "";
    if (!notice) return void res.status(400).json({ error: "notice" });
    const { wake = [], skipped = [] } = await moi(`/admin/wakeable${product ? `?product=${encodeURIComponent(product)}` : ""}`)
        .catch((error: Error) => {
            console.error(`[signals] couldn't ask the MOI Authority Layer which agents to start: ${error.message}`);
            return {};
        }) as { wake?: string[]; skipped?: { id: string; phase: string }[] };
    for (const agent of skipped) emitSkip(agent.id, agent.phase, notice);
    res.json({ woken: await wakeAgents(notice, wake) });
});

/** The rogue agent tries one of your agents' permission ids with its own key: Orchard must refuse it. */
app.post("/api/attack", async (req, res) => {
    try {
        const ws = wsOf(res);
        const { quote_token } = await store("/admin/quote", { product: req.body.product ?? "iphone-17", seller: req.body.seller ?? "orchard-official" });
        const { order_token } = await moi("/admin/attack", { user: ws, victim: req.body.victim, quote_token });
        res.json(await store("/admin/order", { order_token, victim_owner: ws }));
    } catch (error) {
        res.status(400).json({ error: (error as Error).message });
    }
});

/** The rogue agent tries one of your agents' permission for more than it allows: Orchard must refuse it. */
app.post("/api/overspend", async (req, res) => {
    try {
        const ws = wsOf(res);
        const plan = await moi("/admin/overspend", { user: ws, victim: req.body.victim }) as { products: string[]; sellers: string[]; max_amount: number };
        // An item the permission allows, in a quantity that costs more than one order may.
        type Quoted = { quote_token: string; unit_price: number };
        let quote: Quoted | undefined, amount = 0;
        for (const product of plan.products) for (const seller of plan.sellers) {
            if (quote) break;
            const one = await store("/admin/quote", { product, seller }).catch(() => null) as Quoted | null;
            if (!one) continue;
            const quantity = Math.floor(plan.max_amount / one.unit_price) + 1;
            if (quantity > 99) continue;
            quote = await store("/admin/quote", { product, seller, quantity }) as Quoted;
            amount = one.unit_price * quantity;
        }
        if (!quote) throw new Error("nothing on sale fits this permission to go over it");
        const { order_token } = await moi("/admin/attack", { user: ws, victim: req.body.victim, quote_token: quote.quote_token });
        res.json({ ...(await store("/admin/order", { order_token, victim_owner: ws })), amount, limit: plan.max_amount });
    } catch (error) {
        res.status(400).json({ error: (error as Error).message });
    }
});

const favicon = (_req: Request, res: Response) => res.type("image/svg+xml").set("cache-control", "public, max-age=86400").send(readFileSync(join(PUBLIC, "favicon.svg"), "utf8"));
app.get(["/favicon.svg", "/favicon.ico"], favicon);
const page = () => readFileSync(join(PUBLIC, "index.html"), "utf8");
// The page comes signed in or not, so the first paint is the right screen: the dashboard, or the sign-in.
app.get(["/", "/flow-1", "/flow-2"], (req, res) => {
    const signedIn = Boolean(readSession(SECRET, cookieOf(req, COOKIE)));
    const html = page().replace("<html lang=\"en\">", `<html lang="en" class="boot${signedIn ? " loading" : ""}" data-auth="${signedIn ? "in" : "out"}">`);
    res.type("html").set("cache-control", "no-store").send(signedIn ? html.replace('id="signout" class="icon-btn" title="Sign out" aria-label="Sign out" hidden', 'id="signout" class="icon-btn" title="Sign out" aria-label="Sign out"') : html.replace('<div id="signin" class="signin" hidden>', '<div id="signin" class="signin">'));
});
app.get("/app.js", (_req, res) => res.type("js").send(readFileSync(join(PUBLIC, "app.js"), "utf8")));
app.get("/hero.js", (_req, res) => res.type("js").send(readFileSync(join(PUBLIC, "hero.js"), "utf8")));
// A local stand-in for Claude's chat, to see every card without Claude (development only).
app.get("/cards", (_req, res) => res.type("html").send(readFileSync(join(PUBLIC, "cards.html"), "utf8")));
app.get("/card.html", (_req, res) => res.type("html").send(readFileSync(join(import.meta.dirname, "../shared/card.html"), "utf8")));
app.get("/style.css", (_req, res) => res.type("css").send(readFileSync(join(PUBLIC, "style.css"), "utf8")));

listen(app, config.ports.web, "Mandate (web app)", [`open http://localhost:${config.ports.web}  (sign in with your wallet)`]);
