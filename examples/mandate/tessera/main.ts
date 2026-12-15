// Tessera: Orchard's payment gateway. A separate participant: its own MOI
// account and key, its own ledger, its own app. Orchard sends it each payment the
// agent signed; Tessera checks, on its own, that the merchant asked for it, that
// the agent signed exactly that payment, and that the agent's permission on MOI
// allows it, now. Orchard having accepted the order proves nothing to Tessera.
//
//   /                            Dashboard, Tessera's staff app (/, /payments): uses only the API
//   /api/v1/*                    Tessera's API (OpenAPI: /api/v1/openapi.json, docs at /api/v1/docs):
//                                merchants' charges (signed as the merchant), receipts; the staff's payments (wallet sign-in)
//   POST /mcp                    the connector: merchants' charges, payments made directly (by the agent, or by the
//                                person who gave its permission), payment status, spending and receipts
//   /admin/*                     internal, for the other services on this machine (ADMIN_TOKEN)

import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Request, Response } from "express";
import { z } from "zod";
import { ErrorCode, accountOf, isDid, isMalError } from "js-mal-sdk";
import { config, readJson, writeJson } from "../shared/config.js";
import { malFor, retry, short, walletFrom, walletOf } from "../shared/chain.js";
import { emit } from "../shared/events.js";
import { AdminAuth } from "../shared/admin-auth.js";
import { admin, createApp, docsPage, express, handle, listen, requireAdmin, text } from "../shared/http.js";
import { McpServer, guarded, mountMcp, reply } from "../shared/mcp.js";
import { registerCard } from "../shared/card.js";
import { limitsOf, payRequest } from "../shared/scope.js";
import { fromToken, newId, now, rupees, sign, toToken, userPaymentMessage, verifyMessage, verifySigned, type Charge, type Payment as AgentPayment, type Receipt, type Signed } from "../shared/signed.js";
import { Checks, checkAuthority, plain, type Decision } from "../shared/verify.js";
import { openapi } from "./openapi.js";

// Tessera's own key. TESSERA_MNEMONIC is made by `npm run setup`; older setups derive it from the host's (one machine only).
const wallet = process.env.TESSERA_MNEMONIC ? await walletFrom(process.env.TESSERA_MNEMONIC) : await walletOf("tessera");
const account = (await wallet.getIdentifier()).toHex().toLowerCase();
/** Tessera checks permissions on MOI with a read-only client: verifying needs no key. */
const mal = await malFor();
/** The merchants Tessera serves, by name and MOI account: TESSERA_MERCHANTS (name=account,…) or, on one machine, from setup. */
const merchants: Record<string, string> = process.env.TESSERA_MERCHANTS
    ? Object.fromEntries(process.env.TESSERA_MERCHANTS.split(",").map((m) => m.trim().split("=") as [string, string]).filter(([n, a]) => n && a))
    : readJson<{ merchants?: Record<string, string> }>("state.json", {}).merchants ?? {};

interface Payment {
    receiptId?: string;
    requestId: string;
    chargeId: string;
    at: string;
    merchant: string;
    agent: string;
    agentId?: string;
    user?: string;
    item: string;
    amount: number;
    paid: boolean;
    code?: string;
    reason?: string;
    payerDid?: string;
    permission?: string;
    steps?: Decision["steps"];
    sdk?: string;
    /** The paying agent's did:moi. */
    agentDid?: string;
    /** Who brought the payment: the merchant (a charge), or the payer itself (through Tessera's connector). */
    via?: "merchant" | "agent";
    /** Who authorised it: the agent under its permission, or the person who gave the permission, themselves. */
    payer?: "agent" | "user";
    /** The charge exactly as the merchant sent it, or the payment exactly as the agent sent it. */
    request: unknown;
}
const ledger = readJson<Payment[]>("tessera-ledger.json", []);
/** Tessera's admin app, open in browsers: each gets every payment, live. */
const watchers = new Set<Response>();
const save = () => {
    writeJson("tessera-ledger.json", ledger.slice(-2000));
    const last = ledger.at(-1);
    if (last) for (const res of watchers) res.write(`data: ${JSON.stringify({ type: "payment", payment: last })}\n\n`);
};

/** Who an agent is: its id, name and owner, from the MOI Authority Layer's agent directory (cached). */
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

/**
 * The whole decision on one payment. This is Tessera's integration of js-mal-sdk.
 * A payment reaches Tessera two ways: the merchant sends it as a charge it signed, or the agent sends it itself.
 * Either way the merchant's word is its signature: on the charge, or (sent by the agent) on its own payment request.
 */
const decide = async (payment: Signed<AgentPayment>, charge?: Signed<Charge>): Promise<{ decision: Decision; merchant?: string }> => {
    const checks = new Checks();
    const request = payment.payload.request;
    // 1. A merchant Tessera serves stands behind it, signed with the merchant's key on MOI.
    const by = charge ?? request;
    const merchant = Object.entries(merchants).find(([, acct]) => acct === by?.signer)?.[0];
    const merchantOk = merchant ? await verifySigned(charge ? "charge" : "paymentRequest", by) : false;
    if (merchantOk === null) return { decision: checks.refuse("Request from the merchant", "MOI_UNREACHABLE", plain("MOI_UNREACHABLE")) };
    if (!merchantOk) return { decision: checks.refuse("Request from the merchant", "UNKNOWN_MERCHANT", charge ? "the charge isn't signed by a merchant Tessera serves" : "the payment request isn't signed by a merchant Tessera serves") };
    // 2. The payment request inside is that merchant's own, for that merchant, still valid.
    const requestOk = !charge ? true : request.signer === charge.signer ? await verifySigned("paymentRequest", request) : false;
    if (!requestOk || request.payload.payee !== merchant) return { decision: checks.refuse("Request from the merchant", "BAD_REQUEST", `the payment request isn't ${merchant}'s own`) };
    if (request.payload.expiresAt < now()) return { decision: checks.refuse("Request from the merchant", "REQUEST_EXPIRED", "the payment request has expired; place the order again") };
    checks.pass("Request from the merchant", `${merchant} · ${rupees(request.payload.amount)}${charge ? "" : " · sent by the agent"}`);
    // 3. Not paid before.
    if (ledger.some((p) => p.paid && p.requestId === request.payload.requestId)) return { decision: checks.refuse("Not paid before", "REPLAY", "this payment was already made"), merchant };
    checks.pass("Not paid before");
    // 4. It pays exactly this request: the order the merchant named, under its permission.
    if (payment.payload.agentDid !== request.payload.agentDid || payment.payload.ref !== request.payload.ref) {
        return { decision: checks.refuse(payment.payload.payerDid ? "Signed by the user" : "Signed by the agent", "WRONG_SIGNER", "the payment isn't for the order the merchant named"), merchant };
    }
    // The person who gave the permission pays it themselves: their signature is all it needs.
    if (payment.payload.payerDid) return { decision: await checkUser(checks, payment), merchant };
    // 5. The permission is live on MOI, the agent holds it, and it allows this payee and amount.
    const spent = ledger.filter((p) => p.paid && p.permission === payment.payload.ref).reduce((sum, p) => sum + p.amount, 0);
    const decision = await checkAuthority(checks, mal, payment, "payment", payRequest({ payee: merchant!, amount: request.payload.amount }, spent));
    return { decision, merchant };
};

/**
 * A payment the person signed on their own phone. They pay with their own authority, so no permission is needed:
 * Tessera checks it's their signature, and that they are the person who gave the permission the order was placed under.
 */
const checkUser = async (checks: Checks, payment: Signed<AgentPayment>) => {
    const { payerDid, ref } = payment.payload;
    if (!payerDid || !isDid(payerDid) || payment.signer !== accountOf(payerDid)) return checks.refuse("Signed by the user", "WRONG_SIGNER", "the payment isn't signed by the account it names");
    const signedOk = await verifyMessage(payment.signer, userPaymentMessage(payment.payload), payment.signature);
    if (signedOk === null) return checks.refuse("Signed by the user", "MOI_UNREACHABLE", plain("MOI_UNREACHABLE"));
    if (!signedOk) return checks.refuse("Signed by the user", "BAD_SIGNATURE", "the signature doesn't match the account's keys on MOI");
    checks.pass("Signed by the user", `key of ${short(payerDid)} on MOI, on their phone`);
    // A malformed id is MOI's answer too: no such permission.
    const grant = await retry(() => mal.grants.get(ref), (e) => isMalError(e, ErrorCode.INVALID_ARGUMENT))
        .catch((error) => (isMalError(error, ErrorCode.INVALID_ARGUMENT) ? null : undefined));
    if (grant === undefined) return checks.refuse("Gave the permission", "MOI_UNREACHABLE", plain("MOI_UNREACHABLE"));
    checks.sdk = `grants.get(${short(ref)}) → granted by ${grant ? short(grant.grantorDid) : "nobody"}`;
    if (!grant) return checks.refuse("Gave the permission", "UNKNOWN_GRANT", plain("UNKNOWN_GRANT"));
    if (accountOf(grant.grantorDid) !== payment.signer) return checks.refuse("Gave the permission", "NOT_THE_GRANTOR", "only the person who gave the agent this permission can pay for its orders");
    checks.pass("Gave the permission", `${short(ref)}, the order's permission`);
    return checks.accept();
};

// Payments made at the payer's own hand are told to the merchant, which confirms them with Tessera before it marks
// the order paid. A merchant that misses the notice still finds out: it asks Tessera before it charges.
const MERCHANT_URLS: Record<string, () => string> = { orchard: () => process.env.ORCHARD_URL || config.local.orchard };
const tellMerchant = (merchant: string, receiptId: string) => {
    const url = MERCHANT_URLS[merchant]?.();
    if (!url) return;
    fetch(`${url}/api/v1/payments/notify`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ receipt_id: receiptId }) })
        .catch((error: Error) => console.error(`[tessera] couldn't tell ${merchant} about ${receiptId}: ${error.message}`));
};

const settle = async (payment: Signed<AgentPayment>, charge?: Signed<Charge>) => {
    const request = payment.payload.request.payload;
    const signer = await agentOf(payment.payload.agentDid);
    const { decision, merchant } = await decide(payment, charge);
    const via = charge ? "merchant" : "agent";
    const payer = payment.payload.payerDid ? "user" : "agent";
    const title = `${rupees(request.amount)} to ${merchant ?? "an unknown merchant"} · ${request.item}`;
    emit({
        type: "decision", service: "tessera", agent: signer.id, agentName: signer.name, title, amount: request.amount, ok: decision.ok, code: decision.code,
        reason: decision.reason, steps: decision.steps, ref: payment.payload.ref, sdk: decision.sdk, user: signer.owner, via, payer,
    });
    const entry: Payment = {
        requestId: request.requestId, chargeId: charge?.payload.chargeId ?? newId("direct"), at: new Date().toISOString(), merchant: merchant ?? (charge ?? payment.payload.request).signer,
        agent: signer.name, agentId: signer.id, user: signer.owner, item: request.item, amount: request.amount, paid: decision.ok,
        code: decision.code, reason: decision.reason, permission: payment.payload.ref, steps: decision.steps, sdk: decision.sdk,
        agentDid: payment.payload.agentDid, via, payer, request: charge ?? payment,
    };
    if (!decision.ok) {
        ledger.push(entry);
        save();
        return { paid: false, code: decision.code, reason: decision.reason, steps: decision.steps, sdk: decision.sdk };
    }
    const receipt: Receipt = {
        v: 1, receiptId: newId("rcpt"), requestId: request.requestId, amount: request.amount, payee: merchant!,
        agentDid: payment.payload.agentDid, payerDid: payment.payload.payerDid ?? decision.authority!.grantorDid, paidAt: now(),
    };
    ledger.push({ ...entry, receiptId: receipt.receiptId, payerDid: receipt.payerDid });
    save();
    if (!charge) tellMerchant(merchant!, receipt.receiptId);
    return { paid: true, steps: decision.steps, sdk: decision.sdk, receipt_id: receipt.receiptId, receipt_token: toToken(await sign(wallet, "receipt", receipt)), payer: receipt.payerDid, paid_by: payer };
};
/** The merchant brings the agent's payment, as a charge it signed. */
const charge = (chargeToken: string) => {
    const signed = fromToken<Charge>(chargeToken);
    return settle(signed.payload.payment, signed);
};
/** The payer brings its own signed payment: the agent's, or the person's who gave the permission. */
const payDirect = (paymentToken: string) => settle(fromToken<AgentPayment>(paymentToken));
/** One payment request's state at Tessera: paid (with its receipt) or not. */
const statusOf = (requestId: string) => {
    const paid = ledger.find((p) => p.paid && p.requestId === requestId);
    const last = [...ledger].reverse().find((p) => p.requestId === requestId);
    return paid
        ? { request_id: requestId, paid: true, receipt_id: paid.receiptId, amount: paid.amount, merchant: paid.merchant, paid_at: paid.at, via: paid.via ?? "merchant", paid_by: paid.payer ?? "agent" }
        : { request_id: requestId, paid: false, ...(last ? { last_refusal: { code: last.code, reason: last.reason, at: last.at } } : {}) };
};
const agentDidOf = (p: Payment) => p.agentDid ?? (p.request as Signed<Charge> | undefined)?.payload?.payment?.payload?.agentDid;

// --- the agents' connector -------------------------------------------------------------

const server = () => {
    const mcp = new McpServer({ name: "tessera", version: "0.2.0" }, {
        instructions: "Tessera is Orchard's payment gateway. A signed payment reaches Tessera one of two ways: the agent gives it to Orchard's confirm_payment " +
            "and Orchard charges it here with charge (the usual way), or, when the user asks to pay Tessera directly, it is paid here with pay. " +
            "The payment is signed by the agent (sign_payment, MOI Authority Layer) or, when the user pays it themselves, on the user's phone (pay_direct, MOI Authority Layer). " +
            "Tessera checks it on MOI every time, and tells Orchard when it was paid here. Also: a payment request's state, an agent's spending, receipts.",
    });
    registerCard(mcp);

    mcp.registerTool("spend_summary", {
        title: "Spend summary",
        description: "What Tessera has paid and refused for an agent (pass its did:moi).",
        inputSchema: { agent_did: z.string().describe("The agent's did:moi") },
        annotations: { readOnlyHint: true },
    }, async ({ agent_did }) => guarded(async () => {
        const did = agent_did.toLowerCase();
        const rows = ledger.filter((p) => agentDidOf(p) === did);
        const paid = rows.filter((p) => p.paid);
        return reply({
            summary: `${paid.length} paid (${rupees(paid.reduce((s, p) => s + p.amount, 0))}), ${rows.length - paid.length} refused`,
            payments: rows.slice(-20).map(({ at, merchant, item, amount, paid, reason, receiptId }) => ({ at, merchant, item, amount: rupees(amount), paid, reason, receipt_id: receiptId })),
        });
    }));

    mcp.registerTool("charge", {
        title: "Charge a payment (merchants)",
        description: "For merchants (Orchard), not agents: charges a payment an agent or user signed, sent as a charge the merchant signed with its key on MOI. " +
            "Tessera checks the merchant, the payment and the permission on MOI. A refusal answers paid false, with a code and a reason.",
        inputSchema: { charge_token: z.string().describe("The merchant's signed charge") },
    }, async ({ charge_token }) => guarded(async () => {
        let result;
        try {
            result = await charge(charge_token);
        } catch {
            result = { paid: false, code: "BAD_CHARGE", reason: "that isn't a charge signed by a merchant" };
        }
        // The merchant shows the checks to its own staff, so it gets them all.
        return { ...reply(result), structuredContent: result as Record<string, unknown> };
    }));

    mcp.registerTool("pay", {
        title: "Pay Tessera directly",
        description: "Pays a signed payment straight to Tessera, instead of through Orchard's confirm_payment: payment_token from sign_payment (the agent pays), " +
            "or from pay_direct after the user approves on their phone (the user pays). Only when the user asks to pay directly. Tessera checks the merchant's request, " +
            "the signature and, for the agent, its permission on MOI; then it pays the merchant and tells it. A refusal answers paid false, with a code and a reason.",
        inputSchema: { payment_token: z.string().describe("payment_token from sign_payment or pay_direct") },
    }, async ({ payment_token }) => guarded(async () => {
        let result;
        try {
            result = await payDirect(payment_token);
        } catch {
            result = { paid: false, code: "BAD_PAYMENT", reason: "that isn't a signed payment from sign_payment" };
        }
        const { steps: _steps, sdk: _sdk, ...answer } = result as Record<string, unknown>;
        return reply({ ...answer, summary: result.paid ? `Tessera paid it${(result as { paid_by?: string }).paid_by === "user" ? " from the user's own account" : ""} and told the merchant. Receipt ${(result as { receipt_id: string }).receipt_id}.` : `Tessera refused the payment: ${(result as { reason: string }).reason}` });
    }));

    mcp.registerTool("payment_status", {
        title: "Payment status",
        description: "Whether a payment request (request_id from Orchard's payment_request) is paid at Tessera, with its receipt, or why it was last refused.",
        inputSchema: { request_id: z.string() },
        annotations: { readOnlyHint: true },
    }, async ({ request_id }) => guarded(async () => {
        const status = statusOf(request_id);
        return { ...reply(status), structuredContent: status as Record<string, unknown> };
    }));

    mcp.registerTool("get_receipt", {
        title: "Get receipt",
        description: "One payment's receipt, by receipt_id.",
        inputSchema: { receipt_id: z.string() },
        annotations: { readOnlyHint: true },
    }, async ({ receipt_id }) => guarded(async () => {
        const p = ledger.find((x) => x.receiptId === receipt_id);
        if (!p) throw new Error(`there is no receipt ${receipt_id}`);
        return reply({ receipt_id, request_id: p.requestId, merchant: p.merchant, item: p.item, amount: rupees(p.amount), paid_at: p.at, payer: p.payerDid, paid_by: p.payer ?? "agent", agent: p.agent });
    }));

    return mcp;
};

// --- HTTP --------------------------------------------------------------------------

const app = createApp();
mountMcp(app, "/mcp", server, { server: "tessera" });

// Tessera's API. Merchants need no account or key here: a charge is signed with the merchant's key, checked on MOI.
// The admin routes need the admin's session (sign in with a wallet: /auth/start).
const API = "/api/v1";
const auth = new AdminAuth({ service: "Tessera", prefix: "TESSERA", cookie: "tessera_admin", url: config.public.tessera() });
const api = express.Router();
auth.mount(app, `${API}/auth`);
api.get("/openapi.json", (_req, res) => void res.json(openapi(`${config.public.tessera()}${API}`)));
api.get("/docs", (_req, res) => void res.type("html").send(docsPage("Tessera API", `${API}/openapi.json`)));
/** Merchants send payments here. A malformed charge is refused like any other: paid false, with a code. */
api.post("/charges", async (req, res) => {
    try {
        res.json(await charge(text(req.body?.charge_token, "charge_token")));
    } catch (error) {
        res.status(400).json({ paid: false, code: "BAD_CHARGE", reason: (error as Error).message });
    }
});
/** An agent pays its own signed payment here (the same as the connector's pay). */
api.post("/payments", async (req, res) => {
    try {
        res.json(await payDirect(text(req.body?.payment_token, "payment_token")));
    } catch (error) {
        res.status(400).json({ paid: false, code: "BAD_PAYMENT", reason: (error as Error).message });
    }
});
api.get("/payment-requests/:id", (req, res) => void res.json(statusOf(req.params.id)));
api.get("/receipts/:id", (req, res) => {
    const p = ledger.find((x) => x.receiptId === req.params.id);
    if (!p) return void res.status(404).json({ error: `there is no receipt ${req.params.id}` });
    res.json({ receipt_id: p.receiptId, request_id: p.requestId, merchant: p.merchant, item: p.item, amount: p.amount, paid_at: p.at, payer: p.payerDid, paid_by: p.payer ?? "agent", agent: p.agent, via: p.via ?? "merchant" });
});

/** The permissions these payments were made under, as MOI holds them now. */
const permissionsOf = async (rows: Payment[]) => {
    const refs = [...new Set(rows.map((p) => p.permission).filter((r): r is string => Boolean(r)))].slice(-12);
    const out = await Promise.all(refs.map(async (ref) => {
        const grant = await mal.grants.get(ref).catch(() => null);
        if (!grant) return null;
        const limits = limitsOf(grant.scope);
        const under = rows.filter((p) => p.permission === ref);
        const status = grant.status === "active" ? "live" : grant.status;
        return {
            id: ref, status, agent: under.at(-1)?.agent, agentId: under.at(-1)?.agentId, user: under.at(-1)?.user, context: grant.context,
            per_order: limits?.maxAmount, budget: limits?.maxTotal ?? limits?.maxAmount, spent: under.filter((p) => p.paid).reduce((s, p) => s + p.amount, 0),
            payees: limits?.payees ?? [], expires_at: new Date(grant.expiresAt * 1000).toISOString(),
        };
    }));
    return out.filter(Boolean).reverse();
};
const limitOf = (v: unknown) => Math.min(500, Math.max(1, Number(v) || 200));

const adminApi = express.Router();
adminApi.use(auth.require);
adminApi.get("/overview", handle(async () => {
    const paid = ledger.filter((p) => p.paid);
    return {
        stats: {
            paid: paid.reduce((s, p) => s + p.amount, 0), payments: paid.length, refused: ledger.length - paid.length,
            saved: ledger.filter((p) => !p.paid).reduce((s, p) => s + p.amount, 0),
            agents: new Set(ledger.map((p) => p.agentId)).size, customers: new Set(ledger.map((p) => p.user).filter(Boolean)).size,
        },
        series: paid.map((p) => ({ at: p.at, amount: p.amount })),
        permissions: await permissionsOf(ledger),
    };
}));
adminApi.get("/payments", (req, res) => {
    const status = req.query.status;
    res.json(ledger.filter((p) => status === "paid" ? p.paid : status === "refused" ? !p.paid : true).slice(-limitOf(req.query.limit)).reverse());
});
adminApi.get("/merchants", (_req, res) => void res.json(Object.entries(merchants).map(([name, acct]) => ({ name, account: acct }))));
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
app.get("/admin/ledger", requireAdmin, (req, res) => res.json(ledger.filter((p) => !req.query.user || p.user === req.query.user).slice(-200)));
/** What Tessera has paid under each permission, for the budget bar. */
app.get("/admin/spent", requireAdmin, (_req, res) => {
    const spent: Record<string, number> = {};
    for (const p of ledger) if (p.paid && p.permission) spent[p.permission] = (spent[p.permission] ?? 0) + p.amount;
    res.json(spent);
});

// --- Tessera's admin app: every payment, and the permissions they were checked against ---

const APP = join(import.meta.dirname, "app");
const file = (name: string, type: string) => (_req: Request, res: Response) => res.type(type).send(readFileSync(join(APP, name), "utf8"));
// The page comes signed in or not, so the first paint is the right screen: the app, or the sign-in.
app.get(["/", "/payments"], (req: Request, res: Response) => res.type("html").set("cache-control", "no-store")
    .send(readFileSync(join(APP, "index.html"), "utf8").replace("<html lang=\"en\">", `<html lang="en" data-auth="${auth.sessionOf(req) ? "in" : "out"}">`)));
app.get("/assets/app.js", file("app.js", "js"));
app.get("/assets/style.css", file("style.css", "css"));
app.get("/assets/login.js", (_req: Request, res: Response) => res.type("js").send(readFileSync(join(import.meta.dirname, "../shared/admin-login.js"), "utf8")));

listen(app, config.ports.tessera, "Tessera", [`connector: ${config.public.tessera()}/mcp`, `api:       ${config.public.tessera()}${API}/docs`, `app:       ${config.public.tessera()}/`, `account:   ${account}`, `merchant:  ${Object.keys(merchants).join(", ") || "none: run npm run setup"}`]);
