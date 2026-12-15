// Orchard: a shop that sells Apple products, from four sellers. A separate
// participant: its own MOI account and key, its own data, its own app. Before it
// accepts an agent's order it checks, on its own, that the order is backed by a
// live permission on MOI and fits it. Payment works as with a card today: Orchard
// asks the agent to sign the exact payment, then charges it through the connector
// of Tessera, its payment gateway, which checks it on MOI again, on its own.
//
//   /                            Merchant Center, Orchard's staff app (/, /orders): uses only the API
//   /api/v1/*                    Orchard's API (OpenAPI: /api/v1/openapi.json, docs at /api/v1/docs):
//                                agents' quotes, orders and payments; the staff's market and logs (wallet sign-in)
//   POST /mcp                    the connector agents in Claude use: the same quotes, orders and payments
//   /admin/*                     internal, for the other services on this machine (ADMIN_TOKEN)

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Request, Response } from "express";
import { z } from "zod";
import { config, readJson, writeJson } from "../shared/config.js";
import { malFor, short, walletFrom, walletOf } from "../shared/chain.js";
import { emit } from "../shared/events.js";
import { AdminAuth } from "../shared/admin-auth.js";
import { admin, createApp, docsPage, express, handle, listen, requireAdmin, text } from "../shared/http.js";
import { McpServer, connector, guarded, mountMcp, reply } from "../shared/mcp.js";
import { card, cardTool, registerCard } from "../shared/card.js";
import { shopRequest } from "../shared/scope.js";
import { fromToken, newId, now, rupees, sign, toToken, verifySigned, type Charge, type Order, type Payment, type PaymentRequest, type Quote, type Signed } from "../shared/signed.js";
import { Checks, checkAuthority, plain, type Decision } from "../shared/verify.js";
import { SELLERS, SELLER_NOTES, SHOCK, all, find, injectMalicious, maliciousOn, products, resetMarket, setPrice, type Signal } from "./catalog.js";
import { openapi } from "./openapi.js";

const STORE = "orchard";
// Orchard's own key. ORCHARD_MNEMONIC is made by `npm run setup`; older setups derive it from the host's (one machine only).
const wallet = process.env.ORCHARD_MNEMONIC ? await walletFrom(process.env.ORCHARD_MNEMONIC) : await walletOf("orchard");
const account = (await wallet.getIdentifier()).toHex().toLowerCase();
/** Orchard checks permissions on MOI with a read-only client: verifying needs no key. */
const mal = await malFor();
const TESSERA = () => process.env.TESSERA_URL || config.local.tessera;
/** Tessera's connector: Orchard charges payments, and checks them, through it, as an MCP client. */
const tessera = connector(() => `${TESSERA()}/mcp`, "orchard");

// --- Orchard's own records -------------------------------------------------------------

interface OrderRecord {
    orderId: string;
    at: string;
    agent: string;
    agentId?: string;
    user?: string;
    item: string;
    quantity?: number;
    amount: number;
    accepted: boolean;
    code?: string;
    reason?: string;
    permission?: string;
    /** Once accepted: the payment Orchard asked for, and whether Tessera took it. */
    payment?: { requestId: string; status: "requested" | "paid" | "refused"; receiptId?: string; code?: string; reason?: string };
}
const orders = readJson<OrderRecord[]>("orchard-orders.json", []);
const usedNonces = new Set(readJson<string[]>("orchard-nonces.json", []));
const requests = new Map(readJson<[string, Signed<PaymentRequest>][]>("orchard-payment-requests.json", []));
const saveOrders = () => writeJson("orchard-orders.json", orders.slice(-2000));

/** Every request Orchard received, with its payload and what Orchard decided: Orchard's own log, for its app. */
export interface LogEntry {
    id: string;
    at: string;
    kind: "quote" | "order" | "payment";
    user?: string;
    agent: string;
    agentId: string;
    title: string;
    amount?: number;
    ok: boolean;
    code?: string;
    reason?: string;
    steps?: Decision["steps"];
    sdk?: string;
    request: unknown;
    response: unknown;
}
const log = readJson<LogEntry[]>("orchard-requests.json", []);
/** Orchard's admin app, open in browsers: each gets every request and market change, live. */
const watchers = new Set<Response>();
const push = (event: Record<string, unknown>) => {
    for (const res of watchers) res.write(`data: ${JSON.stringify(event)}\n\n`);
};
const record = (entry: Omit<LogEntry, "id" | "at">) => {
    const full = { id: newId("req"), at: new Date().toISOString(), ...entry };
    log.push(full);
    if (log.length > 1000) log.splice(0, log.length - 1000);
    writeJson("orchard-requests.json", log);
    push({ type: "request", entry: full });
};

/** Who an agent is: its id, name and owner, from the MOI Authority Layer's agent directory (cached; it changes only when an agent is created). */
let agentList: { at: number; agents: { id: string; name: string; did: string; owner: string }[] } | undefined;
const agentOf = async (did: string): Promise<{ id: string; name: string; owner?: string }> => {
    try {
        if (!agentList || Date.now() - agentList.at > 300_000 || !agentList.agents.some((a) => a.did === did)) {
            agentList = { at: Date.now(), agents: await admin<{ id: string; name: string; did: string; owner: string }[]>(`${config.local.mal}/admin/agents`) };
        }
        const agent = agentList.agents.find((a) => a.did === did);
        return agent ? { id: agent.id, name: agent.name, owner: agent.owner } : { id: did, name: short(did) };
    } catch {
        return { id: did, name: short(did) };
    }
};

// --- quotes and orders -------------------------------------------------------------

const quoteFor = async (product: string, seller: string, quantity: number, buyerDid?: string) => {
    const listing = find(product, seller);
    if (!listing) throw new Error(`${SELLERS[seller] ?? seller} doesn't sell ${product}; search_products lists what's on sale`);
    const quote: Quote = {
        v: 1, quoteId: newId("q"), store: STORE, seller, product, name: listing.name,
        unitPrice: listing.price, quantity, amount: listing.price * quantity, buyerDid, issuedAt: now(), expiresAt: now() + 300,
    };
    return sign(wallet, "quote", quote);
};

/** The whole decision on one order. This is Orchard's integration of js-mal-sdk. */
const decide = async (signed: Signed<Order>): Promise<Decision> => {
    const checks = new Checks();
    const quote = signed.payload.quote;
    const quoteOk = quote.signer === account ? await verifySigned("quote", quote) : false;
    if (quoteOk === null) return checks.refuse("Quote from Orchard", "MOI_UNREACHABLE", plain("MOI_UNREACHABLE"));
    if (!quoteOk) return checks.refuse("Quote from Orchard", "BAD_QUOTE", "the quote isn't signed by Orchard");
    if (quote.payload.expiresAt < now()) return checks.refuse("Quote from Orchard", "QUOTE_EXPIRED", "the quote has expired; get a new one");
    if (quote.payload.buyerDid && quote.payload.buyerDid !== signed.payload.agentDid) return checks.refuse("Quote from Orchard", "WRONG_BUYER", "this quote was made for another agent");
    if (usedNonces.has(signed.payload.nonce)) return checks.refuse("Quote from Orchard", "REPLAY", "this exact order was already placed");
    checks.pass("Quote from Orchard", `${quote.payload.quantity} × ${quote.payload.name}, ${rupees(quote.payload.amount)}`);
    // What Orchard has already accepted under this permission counts toward its total budget.
    const spent = orders.filter((o) => o.accepted && o.permission === signed.payload.ref).reduce((sum, o) => sum + o.amount, 0);
    return checkAuthority(checks, mal, signed, "order", shopRequest(quote.payload, spent));
};

/** Places an order. `victimOwner` is set by the stolen-permission test: whose screen the attempt shows on. */
const placeOrder = async (orderToken: string, victimOwner?: string) => {
    const signed = fromToken<Order>(orderToken);
    const q = signed.payload.quote.payload;
    const signer = await agentOf(signed.payload.agentDid);
    const item = `${q.quantity} × ${q.name} · ${SELLERS[q.seller] ?? q.seller}`;
    const decision = await decide(signed);
    const user = victimOwner ?? signer.owner;
    console.log(`[order] ${decision.ok ? "accepted" : decision.code}: ${decision.steps.map((s) => `${s.label} ${s.ms}ms`).join(" · ")}`);

    emit({
        type: "decision", service: "orchard", agent: signer.id, agentName: signer.name, title: item, amount: q.amount, ok: decision.ok, code: decision.code,
        reason: decision.reason, steps: decision.steps, ref: signed.payload.ref, sdk: decision.sdk, user,
    });
    // The same order, the way agents connect today: an API key. It has no limits and no off switch.
    emit({
        type: "decision", service: "legacy", agent: signer.id, agentName: signer.name, title: item, amount: q.amount, ok: true, user,
        steps: [{ label: "API key valid", ok: true, detail: "sk_live_4f9a…e21c" }, { label: "Limits", ok: true, detail: "none: the key can buy anything, any time" }],
    });

    const order: OrderRecord = { orderId: newId("ord"), at: new Date().toISOString(), agent: signer.name, agentId: signer.id, user, item, quantity: q.quantity, amount: q.amount, accepted: decision.ok, code: decision.code, reason: decision.reason, permission: signed.payload.ref };
    orders.push(order);
    const view = { item, amount: q.amount, amount_text: rupees(q.amount), product: q.product, seller: SELLERS[q.seller] ?? q.seller, quantity: q.quantity, agent: signer.name, steps: decision.steps, sdk: decision.sdk, permission_id: signed.payload.ref };
    if (!decision.ok) {
        saveOrders();
        const result = { accepted: false, code: decision.code, reason: decision.reason, summary: `Orchard refused: ${decision.reason}` };
        record({ kind: "order", user, agent: signer.name, agentId: signer.id, title: item, amount: q.amount, ok: false, code: decision.code, reason: decision.reason, steps: decision.steps, sdk: decision.sdk, request: signed, response: result });
        return { result, view };
    }

    usedNonces.add(signed.payload.nonce);
    writeJson("orchard-nonces.json", [...usedNonces]);
    // Accepted: Orchard asks the agent to pay exactly this, for this order.
    const request: PaymentRequest = {
        v: 1, requestId: newId("payreq"), payee: STORE, amount: q.amount, orderId: order.orderId, item: `${q.quantity} × ${q.name}`,
        ref: signed.payload.ref, agentDid: signed.payload.agentDid, issuedAt: now(), expiresAt: now() + 600,
    };
    const signedRequest = await sign(wallet, "paymentRequest", request);
    requests.set(request.requestId, signedRequest);
    writeJson("orchard-payment-requests.json", [...requests].slice(-2000));
    order.payment = { requestId: request.requestId, status: "requested" };
    saveOrders();
    const result = {
        accepted: true,
        order_id: order.orderId,
        summary: `Orchard accepted: ${item}, ${rupees(q.amount)}. Orchard asks for payment.`,
        payment_request: toToken(signedRequest),
        next: "Sign payment_request with sign_payment (MOI Authority Layer), then send the payment_token to Orchard's confirm_payment.",
    };
    record({ kind: "order", user, agent: signer.name, agentId: signer.id, title: item, amount: q.amount, ok: true, steps: decision.steps, sdk: decision.sdk, request: signed, response: { ...result, payment_request: signedRequest } });
    return { result, view };
};

/** The agent's signed payment: Orchard checks it's for its own request, then has Tessera charge it. */
const confirmPayment = async (paymentToken: string) => {
    const payment = fromToken<Payment>(paymentToken);
    const p = payment.payload;
    const reqId = p.request?.payload?.requestId;
    const mine = reqId ? requests.get(reqId) : undefined;
    const order = orders.find((o) => o.payment?.requestId === reqId);
    const signer = await agentOf(p.agentDid);
    const title = mine ? `${mine.payload.item} · ${rupees(mine.payload.amount)}` : "Unknown payment";
    const fail = (code: string, reason: string) => {
        const result = { paid: false, code, reason, summary: `Orchard couldn't take this payment: ${reason}` };
        record({ kind: "payment", user: signer.owner, agent: signer.name, agentId: signer.id, title, amount: mine?.payload.amount, ok: false, code, reason, request: payment, response: result });
        return { result, view: { item: title, agent: signer.name, steps: [] } };
    };
    if (!mine || !order) return fail("UNKNOWN_REQUEST", "this isn't a payment Orchard asked for");
    // The agent must have signed Orchard's request exactly as Orchard issued it.
    if (JSON.stringify(mine) !== JSON.stringify(p.request)) return fail("ALTERED_REQUEST", "the payment doesn't match what Orchard asked for");
    // The agent may have paid Tessera directly: then this order is already paid, and that's the answer.
    if (order.payment?.status !== "paid") await syncFromTessera(reqId!);
    if (order.payment?.status === "paid") {
        const result = { paid: true, summary: `Already paid: ${mine.payload.item}, ${rupees(mine.payload.amount)}. Nothing was charged again.`, receipt_id: order.payment.receiptId };
        return { result, view: { amount: mine.payload.amount, amount_text: rupees(mine.payload.amount), payee: "orchard", item: mine.payload.item, agent: signer.name, steps: [], permission_id: p.ref, receipt_id: order.payment.receiptId } };
    }

    const charge: Charge = { v: 1, chargeId: newId("chg"), payment, sentAt: now() };
    type Answer = { paid: boolean; code?: string; reason?: string; steps?: Decision["steps"]; sdk?: string; receipt_id?: string; receipt_token?: string; payer?: string; paid_by?: string };
    const answer = await tessera<Answer>("charge", { charge_token: toToken(await sign(wallet, "charge", charge)) }).catch((error: Error) => {
        console.error(`[orchard] Tessera's charge failed: ${error.message}`);
        return null;
    });
    if (!answer) return fail("GATEWAY_UNREACHABLE", "Tessera couldn't be reached; try again in a moment");

    order.payment = answer.paid ? { requestId: reqId!, status: "paid", receiptId: answer.receipt_id } : { requestId: reqId!, status: "refused", code: answer.code, reason: answer.reason };
    saveOrders();
    const result = answer.paid
        ? { paid: true, summary: `Tessera paid ${rupees(mine.payload.amount)} to Orchard for ${mine.payload.item}${answer.paid_by === "user" ? ", from the user's own account" : ""}.`, receipt_id: answer.receipt_id, receipt_token: answer.receipt_token, paid_by: answer.paid_by }
        : { paid: false, code: answer.code, reason: answer.reason, summary: `Tessera refused the payment: ${answer.reason}` };
    record({ kind: "payment", user: order.user, agent: signer.name, agentId: signer.id, title, amount: mine.payload.amount, ok: answer.paid, code: answer.code, reason: answer.reason, steps: answer.steps, sdk: answer.sdk, request: payment, response: { ...answer, receipt_token: undefined } });
    return {
        result,
        view: { amount: mine.payload.amount, amount_text: rupees(mine.payload.amount), payee: "orchard", item: mine.payload.item, agent: signer.name, steps: answer.steps ?? [], sdk: answer.sdk, permission_id: p.ref, receipt_id: answer.receipt_id, payer: answer.payer, paid_by: answer.paid_by },
    };
};

/**
 * A payment the agent made at Tessera itself. Orchard takes nobody's word for it: it asks Tessera (its own gateway)
 * whether this request is paid, and to whom, before it marks the order paid.
 */
const syncFromTessera = async (requestId: string) => {
    const order = orders.find((o) => o.payment?.requestId === requestId);
    const mine = requests.get(requestId);
    if (!order || !mine || order.payment?.status === "paid") return order;
    const status = await tessera<{ paid?: boolean; receipt_id?: string; amount?: number; merchant?: string; via?: string; paid_by?: string }>("payment_status", { request_id: requestId }).catch(() => null);
    if (!status?.paid || status.merchant !== STORE || status.amount !== mine.payload.amount) return order;
    order.payment = { requestId, status: "paid", receiptId: status.receipt_id };
    saveOrders();
    record({ kind: "payment", user: order.user, agent: order.agent, agentId: order.agentId ?? "", title: `${mine.payload.item} · ${rupees(mine.payload.amount)}`, amount: mine.payload.amount, ok: true, request: { request_id: requestId, via: status.via, paid_by: status.paid_by }, response: status });
    return order;
};

/** What's on sale, with seller names and notes: for agents, through the API or the connector. */
const listingsFor = (query?: string) => {
    const q = query?.toLowerCase();
    return all()
        .filter((l) => !q || `${l.name} ${l.product} ${l.seller} ${l.category} ${SELLERS[l.seller]}`.toLowerCase().includes(q))
        .map((l) => ({ ...l, seller_name: SELLERS[l.seller], seller_note: SELLER_NOTES[l.seller], price_text: rupees(l.price) }));
};

/** A quote for one buyer, logged. */
const quote = async (product: string, seller: string, quantity: number, buyerDid: string) => {
    const signed = await quoteFor(product, seller, quantity, buyerDid);
    const buyer = await agentOf(buyerDid);
    record({ kind: "quote", user: buyer.owner, agent: buyer.name, agentId: buyer.id, title: `${quantity} × ${signed.payload.name} · ${SELLERS[seller] ?? seller}`, amount: signed.payload.amount, ok: true, request: { product, seller, quantity, buyer_did: buyerDid }, response: signed });
    return { summary: `${quantity} × ${signed.payload.name} from ${SELLERS[seller] ?? seller}: ${rupees(signed.payload.amount)}`, quote_token: toToken(signed), quote: signed, expires_in_seconds: 300 };
};

// --- the connector ------------------------------------------------------------------

const server = () => {
    const mcp = new McpServer({ name: "orchard", version: "0.3.0" }, {
        instructions: "Orchard sells Apple products. One market: every agent gets the same prices. " +
            "To buy: get_quote (with buyer_did, your agent's did:moi from my_authority), sign it with the MOI Authority Layer's sign_order, place_order; if accepted, sign the payment_request with sign_payment, then confirm_payment. " +
            "Orchard checks the agent's permission on MOI; Tessera checks the payment on its own.",
    });
    registerCard(mcp);

    cardTool(mcp, "search_products", {
        title: "Search products",
        description: "What's on sale at Orchard: each listing's product id, seller id, price in rupees, condition and the seller's note. Shows them as a card.",
        inputSchema: { query: z.string().optional() },
        annotations: { readOnlyHint: true },
    }, async ({ query }) => guarded(async () => {
        const hits = listingsFor(query);
        return card("products", { summary: `${hits.length} listing(s)`, listings: hits });
    }));

    mcp.registerTool("get_quote", {
        title: "Get quote",
        description: "A price Orchard commits to for 5 minutes, for one buyer, as quote_token. To buy: sign it with the MOI Authority Layer connector's sign_order, then place_order.",
        inputSchema: {
            product: z.string().describe("Product id, e.g. iphone-17"),
            seller: z.string().describe("Seller id, e.g. orchard-official"),
            quantity: z.number().int().positive().max(10).default(1),
            buyer_did: z.string().describe("Your agent's did:moi (my_authority shows it): the quote is for this buyer only"),
        },
    }, async ({ product, seller, quantity, buyer_did }) => guarded(async () => {
        const { quote: _signed, ...result } = await quote(product, seller, quantity, buyer_did);
        return reply(result);
    }));

    cardTool(mcp, "place_order", {
        title: "Place order",
        description: "Places an order signed by an agent (order_token from sign_order). Orchard checks the agent's permission on MOI first and " +
            "refuses anything outside it; a card shows each check. If accepted, returns payment_request: sign it with sign_payment, then confirm_payment.",
        inputSchema: { order_token: z.string() },
    }, async ({ order_token }) => guarded(async () => {
        const { result, view } = await placeOrder(order_token);
        return card("order", result, view);
    }));

    cardTool(mcp, "confirm_payment", {
        title: "Confirm payment",
        description: "Pays for an accepted order: payment_token is Orchard's payment_request signed by the agent (sign_payment). Orchard sends it to Tessera, " +
            "its payment gateway, which checks the agent's permission on MOI on its own; a card shows each check (paid: false means refused, with the reason).",
        inputSchema: { payment_token: z.string() },
    }, async ({ payment_token }) => guarded(async () => {
        const { result, view } = await confirmPayment(payment_token);
        return card("payment", result, view);
    }));

    return mcp;
};

// --- price signals -----------------------------------------------------------------

/** Tells the web app the market moved: it starts the running non-interactive agents whose goal is that product. */
const signal = async (signals: Signal[]) => {
    const woken: string[] = [];
    push({ type: "market" });
    for (const { notice, product } of signals) {
        emit({ type: "market", text: notice });
        const answer = await admin<{ woken?: string[] }>(`${config.local.web}/signals`, { notice, product }).catch(() => ({ woken: [] as string[] }));
        woken.push(...(answer.woken ?? []));
    }
    return woken;
};

// --- HTTP --------------------------------------------------------------------------

const app = createApp();
// One connector for everyone: Orchard learns who's buying from the agent's signature.
mountMcp(app, "/mcp", server, { server: "orchard" });

// Orchard's API. Agents need no account: an order or payment carries the agent's signature, and Orchard checks
// its permission on MOI. The admin routes need the admin's session (sign in with a wallet: /auth/start).
const API = "/api/v1";
const auth = new AdminAuth({ service: "Orchard", prefix: "ORCHARD", cookie: "orchard_admin", url: config.public.orchard() });
const api = express.Router();
auth.mount(app, `${API}/auth`);
api.get("/openapi.json", (_req, res) => void res.json(openapi(`${config.public.orchard()}${API}`)));
api.get("/docs", (_req, res) => void res.type("html").send(docsPage("Orchard API", `${API}/openapi.json`)));

api.get("/products", (_req, res) => void res.json(products()));
api.get("/listings", (req, res) => void res.json(listingsFor(typeof req.query.query === "string" ? req.query.query : undefined)));
api.post("/quotes", handle(async (req) => {
    const quantity = req.body?.quantity === undefined ? 1 : Number(req.body.quantity);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 10) throw new Error("quantity is a whole number from 1 to 10");
    return quote(text(req.body?.product, "product"), text(req.body?.seller, "seller"), quantity, text(req.body?.buyer_did, "buyer_did"));
}));
api.post("/orders", handle(async (req) => (await placeOrder(text(req.body?.order_token, "order_token"))).result));
api.post("/payments", handle(async (req) => (await confirmPayment(text(req.body?.payment_token, "payment_token"))).result));
/** Tessera says an agent paid it directly. Orchard checks that with Tessera before it marks the order paid. */
api.post("/payments/notify", handle(async (req) => {
    const receiptId = text(req.body?.receipt_id, "receipt_id");
    const receipt = await tessera<{ request_id?: string }>("get_receipt", { receipt_id: receiptId }).catch(() => null);
    if (!receipt?.request_id) return { ok: false, reason: "Tessera doesn't know that receipt" };
    const order = await syncFromTessera(receipt.request_id);
    return { ok: order?.payment?.status === "paid", order_id: order?.orderId };
}));

const adminApi = express.Router();
adminApi.use(auth.require);
adminApi.get("/market", (_req, res) => void res.json({ listings: all(), malicious: maliciousOn(), sellers: SELLERS, seller_notes: SELLER_NOTES, products: products() }));
adminApi.put("/listings/:product/:seller/price", handle(async (req) => {
    const change = setPrice(String(req.params.product), String(req.params.seller), Number(req.body?.price));
    return { notice: change.notice, woken: await signal([change]) };
}));
adminApi.put("/malicious-listing", handle(async (req) => {
    if (typeof req.body?.on !== "boolean") throw new Error("on is true or false");
    const change = injectMalicious(req.body.on);
    if (!change) {
        push({ type: "market" });
        emit({ type: "market", text: "The malicious listing was taken down" });
    }
    return { on: req.body.on, notice: change?.notice ?? null, woken: change ? await signal([change]) : [] };
}));
adminApi.post("/price-shock", handle(async () => {
    const changes = SHOCK.map(({ product, seller, price }) => setPrice(product, seller, price));
    return { notices: changes.map((c) => c.notice), woken: await signal(changes) };
}));
adminApi.post("/market/reset", handle(() => {
    resetMarket();
    push({ type: "market" });
    emit({ type: "market", text: "Prices reset to Orchard's market" });
    return { ok: true };
}));
const limitOf = (v: unknown) => Math.min(500, Math.max(1, Number(v) || 200));
adminApi.get("/requests", (req, res) => {
    const kind = typeof req.query.kind === "string" ? req.query.kind : undefined;
    res.json(log.filter((e) => !kind || e.kind === kind).slice(-limitOf(req.query.limit)).reverse());
});
adminApi.get("/orders", (req, res) => void res.json(orders.slice(-limitOf(req.query.limit)).reverse()));
adminApi.get("/events", (req, res) => {
    res.set({ "Content-Type": "text/event-stream", "Cache-Control": "no-cache", Connection: "keep-alive" });
    res.flushHeaders();
    watchers.add(res);
    const ping = setInterval(() => res.write(": ping\n\n"), 15_000);
    req.on("close", () => {
        clearInterval(ping);
        watchers.delete(res);
    });
});
api.use("/admin", adminApi);
app.use(API, api);

// Internal routes, for the other services on this machine (the gateway doesn't pass /admin).
app.get("/admin/orders", requireAdmin, (req, res) => res.json((req.query.agent ? orders.filter((o) => o.agentId === req.query.agent) : orders).slice(-200)));
app.get("/admin/requests", requireAdmin, (req, res) => res.json(log.filter((e) => !req.query.user || e.user === req.query.user).slice(-200)));
/** The stolen-permission test: a fresh quote for the rogue agent, and the order it signs with a stolen permission id. */
app.post("/admin/quote", requireAdmin, async (req, res) => {
    const quantity = Math.min(99, Math.max(1, Math.floor(Number(req.body.quantity) || 1)));
    const quote = await quoteFor(String(req.body.product ?? "iphone-17"), String(req.body.seller ?? "orchard-official"), quantity);
    res.json({ quote_token: toToken(quote), unit_price: quote.payload.unitPrice });
});
app.post("/admin/order", requireAdmin, async (req, res) => res.json((await placeOrder(String(req.body.order_token), req.body.victim_owner ? String(req.body.victim_owner) : undefined)).result));

// --- Orchard's admin app: the market, and every request agents sent ---------------------

const APP = join(import.meta.dirname, "app");
const file = (name: string, type: string) => (_req: Request, res: Response) => res.type(type).send(readFileSync(join(APP, name), "utf8"));
// The page comes signed in or not, so the first paint is the right screen: the app, or the sign-in.
app.get(["/", "/orders"], (req: Request, res: Response) => res.type("html").set("cache-control", "no-store")
    .send(readFileSync(join(APP, "index.html"), "utf8").replace("<html lang=\"en\">", `<html lang="en" data-auth="${auth.sessionOf(req) ? "in" : "out"}">`)));
app.get("/assets/app.js", file("app.js", "js"));
app.get("/assets/style.css", file("style.css", "css"));
app.get("/assets/login.js", (_req: Request, res: Response) => res.type("js").send(readFileSync(join(import.meta.dirname, "../shared/admin-login.js"), "utf8")));

listen(app, config.ports.orchard, "Orchard", [`connector: ${config.public.orchard()}/mcp`, `api:       ${config.public.orchard()}${API}/docs`, `app:       ${config.public.orchard()}/`, `account:   ${account}`]);
