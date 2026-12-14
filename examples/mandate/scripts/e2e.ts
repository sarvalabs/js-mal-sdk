// Plays every scene of both flows against the real services and MOI, with the
// phone emulator standing in for your tap (shared/phone-emulator.ts): two
// test wallets, yours and a colleague's. It signs in to the connector the way
// claude.ai does (OAuth), to the web app with a wallet, and to Orchard's and
// Tessera's APIs as their admin (the test account from setup). It starts the
// services itself, with wake-ups off (its price changes start no routine); stop
// `npm run dev` first.
//
//   npm run e2e            all scenes, including the 1-minute expiry (about 3 minutes)
//   npm run e2e -- --quick skip the expiry scene
//   npm run e2e -- --keep  leave the services running afterwards, to look at the console (Ctrl+C ends it)

import { spawn } from "node:child_process";
import * as http from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { Wallet } from "js-moi-sdk";

const quick = process.argv.includes("--quick");
const keep = process.argv.includes("--keep");
const { config, dataPath } = await import("../shared/config.js");
const { KMOI, accountOf, createAccount, malFor, walletFrom, walletOf } = await import("../shared/chain.js");

// --- the emulated phones: two throwaway test accounts on MOI -----------------------------

const testWallet = async (file: string) => {
    const keyFile = dataPath(file);
    const words = existsSync(keyFile) ? readFileSync(keyFile, "utf8").trim() : Wallet.createRandomSync().mnemonic;
    if (!existsSync(keyFile)) (await import("node:fs")).writeFileSync(keyFile, words, { mode: 0o600 });
    const wallet = await walletFrom(words);
    const id = await accountOf(wallet);
    await createAccount(await walletOf("host"), id, wallet.getPublicKey(), 1n * KMOI);
    return { mnemonic: words, wallet, id };
};
const you = await testWallet("e2e-phone-mnemonic");
const colleague = await testWallet("e2e-phone-2-mnemonic");
const phoneWallet = you.wallet;
const phoneId = you.id;
console.log(`emulated phones: you ${phoneId}, a colleague ${colleague.id}`);

// The demo's own data is put back afterwards, so a test run leaves no trace on the console.
const KEPT = ["state.json", "orchard-orders.json", "orchard-nonces.json", "orchard-payment-requests.json", "orchard-requests.json", "orchard-market.json",
    "tessera-ledger.json", "grant-tx.json", "agent-keys.json", "routines.json", "connections.json", "web-login-phones.json",
    "orchard-admin-login-phones.json", "tessera-admin-login-phones.json"];
// Phones that reconnect at start would take the emulator's test keys out of order: the test starts with none.
const EMPTIED = ["connections.json", "web-login-phones.json", "orchard-admin-login-phones.json", "tessera-admin-login-phones.json"];
const fs = await import("node:fs");
const saved = new Map(KEPT.map((f) => [f, fs.existsSync(dataPath(f)) ? fs.readFileSync(dataPath(f)) : null]));
for (const f of EMPTIED) fs.rmSync(dataPath(f), { force: true });
const restore = () => {
    for (const [f, data] of saved) data ? fs.writeFileSync(dataPath(f), data) : fs.rmSync(dataPath(f), { force: true });
};

// --- the services ----------------------------------------------------------------------

const dev = spawn(process.execPath, ["--import", "tsx", "--env-file-if-exists=.env", "scripts/dev.ts"], {
    // Each process hands out its test keys in the order it makes phones: in the MOI Authority Layer, your chat, your
    // web sign-in, then your colleague's chat. The market is everyone's: WAKE=off keeps the test's price changes
    // from starting anyone's real routine.
    env: { ...process.env, PHONE_EMULATOR_MNEMONICS: `${you.mnemonic},${you.mnemonic},${colleague.mnemonic}`, WAKE: "off" },
    stdio: ["ignore", "pipe", "pipe"],
});
let logs = "";
dev.stdout.on("data", (c) => (logs += c));
dev.stderr.on("data", (c) => (logs += c));
const stop = () => {
    dev.kill("SIGTERM");
    restore();
};
process.on("exit", stop);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const adminCall = async (url: string, body?: unknown) => {
    const response = await fetch(url, {
        method: body === undefined ? "GET" : "POST",
        headers: { authorization: `Bearer ${config.secrets.admin()}`, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    return response.json() as Promise<any>;
};
for (let i = 0; ; i++) {
    const up = await Promise.all([config.local.web, config.local.mal, config.local.orchard, config.local.tessera].map((u) =>
        fetch(`${u}/health`).then((r) => r.ok, () => false)));
    if (up.every(Boolean)) break;
    if (i > 60) throw new Error(`services didn't start:\n${logs}`);
    await sleep(1000);
}

const connect = async (url: string, token?: string) => {
    const client = new Client({ name: "e2e", version: "1" });
    await client.connect(new StreamableHTTPClientTransport(new URL(url), token ? { requestInit: { headers: { authorization: `Bearer ${token}` } } } : undefined));
    return client;
};

/** Signs in to the MOI Authority Layer connector the way claude.ai does: register, consent, code, token (OAuth 2.1, PKCE). */
const signInConnector = async () => {
    const base = config.local.mal;
    const redirect = "http://localhost:9/callback";
    const client = await fetch(`${base}/register`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ client_name: "Claude (e2e)", redirect_uris: [redirect], token_endpoint_auth_method: "none" }) }).then((r) => r.json()) as { client_id: string };
    const verifier = randomBytes(32).toString("base64url");
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    const q = new URLSearchParams({ response_type: "code", client_id: client.client_id, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: "S256", scope: "mal", state: "s" });
    const consent = await fetch(`${base}/authorize?${q}`);
    const cookie = (consent.headers.get("set-cookie") ?? "").split(";")[0];
    const decision = await fetch(`${base}/authorize/decision`, {
        method: "POST", redirect: "manual", headers: { "content-type": "application/x-www-form-urlencoded", cookie },
        body: new URLSearchParams({ client_id: client.client_id, redirect_uri: redirect, code_challenge: challenge, code_challenge_method: "S256", scope: "mal", state: "s", decision: "approve" }),
    });
    const code = new URL(decision.headers.get("location") ?? "http://x").searchParams.get("code");
    const token = await fetch(`${base}/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ grant_type: "authorization_code", code: code ?? "", redirect_uri: redirect, client_id: client.client_id, code_verifier: verifier }) }).then((r) => r.json()) as { access_token?: string };
    if (!token.access_token) throw new Error(`connector sign-in failed: ${JSON.stringify(token)}`);
    return { token: token.access_token, consent: await consent.text() };
};
/** Signs in to an app with a wallet (the emulator taps): returns the session cookie. */
const walletSignIn = async (base: string) => {
    const started = await fetch(`${base}/start`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }).then((r) => r.json()) as { login: string };
    for (let i = 0; i < 40; i++) {
        const r = await fetch(`${base}/status?login=${started.login}`);
        const st = await r.json() as { state: string; account?: string; error?: string };
        if (st.state === "done") return { cookie: (r.headers.get("set-cookie") ?? "").split(";")[0], account: st.account };
        if (st.state === "failed") throw new Error(`wallet sign-in failed: ${st.error}`);
        await sleep(500);
    }
    throw new Error("wallet sign-in timed out");
};

/** A request through the gateway, sent to a service's public address (the gateway routes by Host). Returns the status. */
const through = (service: "mal" | "web" | "orchard" | "tessera", path: string) => new Promise<number>((resolve, reject) => {
    const host = new URL(config.public[service]()).host;
    const req = (http as typeof import("node:http")).request({ host: "127.0.0.1", port: Number(process.env.GATEWAY_PORT || 8704), path, headers: { host } }, (res) => { res.resume(); resolve(res.statusCode ?? 0); });
    req.on("error", reject);
    req.end();
});

/** Signs in to Orchard's or Tessera's API with a wallet (the emulator taps): returns a caller that sends the session cookie. */
const adminSignIn = async (base: string) => {
    const { cookie } = await walletSignIn(`${base}/auth`);
    const caller = (method: string, path: string, body?: unknown) => fetch(`${base}${path}`, {
        method, headers: { cookie, ...(method === "GET" ? {} : { "content-type": "application/json" }) }, body: method === "GET" ? undefined : JSON.stringify(body ?? {}),
    }).then(async (x) => {
        const json = await x.json().catch(() => ({}));
        return Array.isArray(json) ? json : { status: x.status, ...json };
    }) as Promise<any>;
    return Object.assign(caller, { cookie });
};
const ORCHARD_API = `${config.local.orchard}/api/v1`;
const TESSERA_API = `${config.local.tessera}/api/v1`;
const orchardAdmin = await adminSignIn(ORCHARD_API);
const tesseraAdmin = await adminSignIn(TESSERA_API);

const unsigned = await fetch(`${config.local.mal}/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: "{}" });
const yours = await signInConnector();
const moi = await connect(`${config.local.mal}/mcp`, yours.token);
const shop = await connect(`${config.local.orchard}/mcp`);
const pay = await connect(`${config.local.tessera}/mcp`);

const call = async (client: Client, name: string, args: Record<string, unknown> = {}) => {
    const result = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
    const text = result.content.map((c) => c.text).join("");
    // A refusal is a JSON answer flagged isError (so Claude reads it as a failure); anything else is a crash.
    try {
        return JSON.parse(text);
    } catch {
        if (result.isError) throw new Error(`${name}: ${text}`);
        return { text };
    }
};
/** A tool call expected to fail: its error text, or null if it didn't fail. */
const failure = async (client: Client, name: string, args: Record<string, unknown> = {}) => {
    const result = (await client.callTool({ name, arguments: args })) as { content: { text: string }[]; isError?: boolean };
    return result.isError ? result.content.map((c) => c.text).join("") : null;
};

// --- assertions ------------------------------------------------------------------------

let failures = 0;
const scene = (title: string) => console.log(`\n\x1b[1m${title}\x1b[0m`);
const expect = (what: string, ok: boolean, detail: unknown) => {
    console.log(`  ${ok ? "\x1b[32m✔" : "\x1b[31m✘"}\x1b[0m ${what}${ok ? "" : `\n      got: ${JSON.stringify(detail).slice(0, 400)}`}`);
    if (!ok) failures++;
};

/** A buyer: the MOI Authority Layer connection it signs through, and its did (a quote is for one buyer). */
type Buyer = { mal: Client; did: string };

/** The connector as a routine run uses it: every call carries the run pass the web app woke it with. */
const withPass = (client: Client, pass: string): Client => new Proxy(client, {
    get(target, key) {
        if (key === "callTool") return (req: Parameters<Client["callTool"]>[0], ...rest: unknown[]) => (target.callTool as (...a: unknown[]) => unknown)({ ...req, arguments: { ...req.arguments, run_pass: pass } }, ...rest);
        const value = Reflect.get(target, key);
        return typeof value === "function" ? value.bind(target) : value;
    },
});

const order = async (who: Buyer, product: string, seller = "orchard-official", quantity = 1) => {
    const quote = await call(shop, "get_quote", { product, seller, quantity, buyer_did: who.did });
    const signed = await call(who.mal, "sign_order", { quote_token: quote.quote_token });
    return { quote, signed, placed: await call(shop, "place_order", { order_token: signed.order_token }) };
};
/** Pays for an accepted order the way a card payment works: the agent signs Orchard's request, Orchard sends it to Tessera. */
const payFor = async (who: Buyer, placed: any) => {
    const signed = await call(who.mal, "sign_payment", { payment_request: placed.payment_request });
    return { signed, paid: await call(shop, "confirm_payment", { payment_token: signed.payment_token }) };
};
const settle = async (result: any, client: Client = moi) => {
    while (result.status === "waiting") result = await call(client, "check_approval", { approval_id: result.approval_id });
    return result;
};
/** Proposes a permission (a draft the user reviews on its card), then sends it as it stands: the "send it" path. */
const grant = async (args: Record<string, unknown>) => {
    const draft = await call(moi, "create_grant", args);
    if (draft.status !== "draft") return draft;
    return settle(await call(moi, "send_grant", { draft_id: draft.draft_id }));
};
const refusedWith = (code: string) => (r: any) => r.accepted === false || r.paid === false ? r.code === code : false;
const decode = (token: string) => JSON.parse(Buffer.from(token, "base64url").toString("utf8"));
const signerOf = (token: string) => decode(token).signer as string;
const price = (product: string, seller: string, value: number) => orchardAdmin("PUT", `/admin/listings/${product}/${seller}/price`, { price: value });

try {
    scene("Chat cards (MCP App)");
    const tools = (await moi.listTools()).tools;
    const uiOf = (name: string) => (tools.find((t) => t.name === name)?._meta as any)?.ui;
    expect("connect_wallet, create_grant and revoke render as cards", ["connect_wallet", "create_grant", "revoke"].every((n) => uiOf(n)?.resourceUri), tools.map((t) => [t.name, t._meta]));
    expect("ui_status is for the cards only", uiOf("ui_status")?.visibility?.join() === "app", uiOf("ui_status"));
    for (const [label, client] of [["MOI Authority Layer", moi], ["Orchard", shop], ["Tessera", pay]] as const) {
        const resource = await client.readResource({ uri: "ui://moi-authority/card.html" });
        const content = resource.contents[0] as { mimeType?: string; text?: string };
        expect(`${label} serves the card`, content.mimeType === "text/html;profile=mcp-app" && Boolean(content.text?.includes("renderDecision")), content.mimeType);
    }
    const payTools = (await pay.listTools()).tools.map((t) => t.name);
    expect("Tessera's connector: merchants charge, a payer pays directly, a payment's state, spending and receipts", ["charge", "pay", "payment_status", "spend_summary", "get_receipt"].every((t) => payTools.includes(t)), payTools);
    expect("the MOI Authority Layer connector lets the user pay an order themselves", tools.some((t) => t.name === "pay_direct"), tools.map((t) => t.name));

    scene("I · Identity: the wallet account is the user");
    expect("the connector needs a sign-in: it answers 401 with where to sign in", unsigned.status === 401 && /resource_metadata=/.test(unsigned.headers.get("www-authenticate") ?? ""), unsigned.status);
    expect("the sign-in page speaks for the MOI Authority Layer, and asks for no password", /MOI Authority Layer/.test(yours.consent) && /no account or password/i.test(yours.consent), "");
    expect("before the wallet connects, Claude is told to connect it", /connect_wallet first/.test((await failure(moi, "my_authority")) ?? ""), "");

    scene("0 · Connect your phone (emulated): sign in with it");
    const shown = await call(moi, "connect_wallet");
    expect("connect_wallet shows the QR card without the link", shown.status === "scan" && !JSON.stringify(shown).includes("wc:"), shown);
    let connected = await call(moi, "wait_for_wallet");
    for (let i = 0; i < 5 && connected.status !== "connected"; i++) connected = await call(moi, "wait_for_wallet");
    expect("phone connected and signed in, with no 'done' from the user", connected.status === "connected" && connected.account === phoneId, connected);
    const card = (await moi.callTool({ name: "ui_status", arguments: { wallet: true } })).structuredContent as any;
    expect("wallet card sees it, and knows Claude was told", card?.wallet?.connected && card.wallet.delivered, card);
    const web = await walletSignIn(`${config.local.web}/auth`);
    expect("the web app: sign in with the same wallet", web.account === phoneId && Boolean(web.cookie), web.account);
    const webApi = (path: string, body?: unknown) => fetch(`${config.local.web}${path}`, { method: body === undefined ? "GET" : "POST", headers: { cookie: web.cookie, "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }).then((r) => r.json()) as Promise<any>;
    expect("the web app knows the account", (await webApi("/api/me")).account === phoneId, "");
    expect("the web app refuses a browser that hasn't signed in", (await fetch(`${config.local.web}/api/state`)).status === 401, "");
    const forgedCookie = `${colleague.id}.${Math.floor(Date.now() / 1000) + 3600}.AAAA`;
    expect("a forged session cookie opens nothing", (await fetch(`${config.local.web}/api/state`, { headers: { cookie: `mal_session=${forgedCookie}` } })).status === 401, "");
    await orchardAdmin("POST", "/admin/market/reset");

    scene("A · Agents: the user names them and picks a type");
    const run = Math.random().toString(36).slice(2, 6);
    const ATLAS = `Atlas ${run}`, WORK = `Atlas ${run} work`, SENTINEL = `Sentinel ${run}`;
    expect("create_agent needs a type: no default", Boolean(await failure(moi, "create_agent", { name: ATLAS })), "");
    // The service creates the agent's account; the user's phone registers it as theirs in the agent registry.
    const created = async (client: Client, name: string, type: string) => {
        const asked = await call(client, "create_agent", { name, type });
        return { asked, done: await settle(asked, client) };
    };
    const first = await created(moi, ATLAS, "interactive");
    const atlas = first.done.result;
    expect("interactive agent created; this chat now acts as it", first.asked.status === "waiting" && /this chat now acts as it/.test(first.asked.summary) && atlas?.type === "interactive" && !atlas.routine_connectors, first.asked);
    // Your own js-mal-sdk client, as your phone's key: what the agent registry on MOI says, and the owner's controls.
    const yourMal = await malFor(await walletFrom(you.mnemonic));
    const entry = atlas?.registry_id ? await yourMal.agents.get(atlas.registry_id) : null;
    expect("the agent registry on MOI records the user as its owner, and the agent's account as its wallet", entry?.owner === phoneId && entry?.wallet === atlas.did.replace("did:moi:", "0x") && entry?.status === "ACTIVE", entry);
    await adminCall(`${config.local.mal}/admin/emulator`, { rejectNext: 1 });
    const second = await created(moi, WORK, "interactive");
    expect("declined on the phone: the agent exists, but isn't registered as theirs", second.done.status === "rejected" && (await call(moi, "list_agents")).agents.some((a: any) => a.name === WORK && a.registry_id === null), second.done);
    const work = (await settle(await call(moi, "register_agent", { name: WORK }))).result;
    expect("register_agent registers it later; a second interactive agent doesn't take over the chat", Boolean(work?.registry_id) && !/this chat now acts/.test(second.asked.summary), work);
    const sentinel = (await created(moi, SENTINEL, "autonomous")).done.result;
    expect("non-interactive agent created; its routine uses the same three connectors, each at the root of its own address", sentinel.type === "autonomous" && sentinel.routine_connectors?.mal === `${config.public.mal()}/mcp` && sentinel.routine_connectors?.orchard === `${config.public.orchard()}/mcp` && sentinel.routine_connectors?.tessera === `${config.public.tessera()}/mcp`, sentinel);
    expect("a name can't be used twice", /already have an agent/.test((await failure(moi, "create_agent", { name: ATLAS, type: "autonomous" })) ?? ""), "");
    expect("the chat acts as the first interactive agent", (await call(moi, "my_authority")).agent === ATLAS, "");
    await call(moi, "use_agent", { name: WORK });
    expect("use_agent switches the chat's agent", (await call(moi, "my_authority")).agent === WORK, "");
    expect("a chat can't act as a non-interactive agent", /interactive/.test((await failure(moi, "use_agent", { name: SENTINEL })) ?? ""), "");
    await call(moi, "use_agent", { name: ATLAS });
    const chat: Buyer = { mal: moi, did: atlas.did };
    const runPass = (await adminCall(`${config.local.mal}/admin/run-pass`, { agent: sentinel.id })).pass as string;
    const auto: Buyer = { mal: withPass(moi, runPass), did: sentinel.did };
    expect("with its run pass, the shared connector acts as the non-interactive agent", (await call(auto.mal, "my_authority")).agent === SENTINEL, "");
    expect("without one, the same connector acts as the chat's agent", (await call(moi, "my_authority")).agent === ATLAS, "");
    expect("a made-up run pass opens nothing", /isn't valid/.test((await failure(moi, "my_authority", { run_pass: "rp_00000000000000000000000000000000" })) ?? ""), "");
    expect("a chat can't report a run (it has no pass)", Boolean(await failure(moi, "report_run", { report: "x", outcome: "nothing_to_do" })), "");
    expect("with its pass, a run reports as its agent", (await call(auto.mal, "report_run", { report: "e2e: checked permissions, nothing to do.", outcome: "nothing_to_do" })).summary === "reported", "");
    expect("an interactive agent gets no run pass", (await fetch(`${config.local.mal}/admin/run-pass`, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${config.secrets.admin()}` }, body: JSON.stringify({ agent: atlas.id }) })).status === 404, "");

    scene("B · No permission yet: the shop refuses");
    const nb = await order(chat, "iphone-17");
    expect(`${ATLAS} signs with no permission`, nb.signed.order_token && /no permission/.test(nb.signed.summary), nb.signed);
    expect("Orchard refuses: no permission", nb.placed.accepted === false && nb.placed.code === "NO_PERMISSION", nb.placed);

    scene("P · A permission is a draft until the user sends it");
    const bad = await failure(moi, "create_grant", { products: ["iphone-17"], sellers: ["orchard-official"], max_amount: 90000, max_total: 50000, minutes: 15 });
    expect("a total under one order is refused before the phone", /can't be less than one order/.test(bad ?? ""), bad);
    expect("an unknown seller is refused before the phone", /no seller/.test((await failure(moi, "create_grant", { products: ["iphone-17"], sellers: ["nobody"], max_amount: 1000, minutes: 15 })) ?? ""), "");
    const draft = await call(moi, "create_grant", { products: ["magsafe-charger"], sellers: ["orchard-official"], max_amount: 1000, minutes: 15, context: "draft only" });
    expect("create_grant returns a draft: nothing on the phone yet", draft.status === "draft" && Boolean(draft.draft_id) && !draft.approval_id, draft);
    const edited = (await moi.callTool({ name: "ui_send_grant", arguments: { draft_id: draft.draft_id, max_amount: 2000, max_total: 1000 } })).structuredContent as any;
    expect("the card's send is checked again on the server", /can't be less than one order/.test(edited?.error ?? ""), edited);
    const sent = (await moi.callTool({ name: "ui_send_grant", arguments: { draft_id: draft.draft_id, max_amount: 2500, max_total: 5000, context: "edited on the card" } })).structuredContent as any;
    const sentDone = await settle({ status: sent?.outcome?.status, approval_id: sent?.outcome?.approval_id });
    expect("the card's edits are what the phone signs", sent?.terms?.max_per_order === "₹2,500" && sent?.terms?.budget === "₹5,000" && sentDone.status === "approved", { status: sentDone.status, message: sentDone.message });
    await settle(await call(moi, "revoke", { permission_id: sentDone.result.permission_id }));

    scene("1 · Grant Atlas: iPhone 17 or MagSafe Charger, Orchard Official, ≤ ₹95,000/order, ≤ ₹1,00,000 in total, 15 min");
    const g1 = await grant({ products: ["iphone-17", "magsafe-charger"], sellers: ["orchard-official"], max_amount: 95000, max_total: 100000, minutes: 15, context: "iPhone 17 for me" });
    expect("permission written on MOI, for this chat's agent", g1.status === "approved" && Boolean(g1.result?.permission_id) && g1.result.summary.startsWith(ATLAS), g1);
    const authority = await call(moi, "my_authority");
    expect("Atlas sees one live permission, with its budget", authority.permissions?.some((p: any) => p.status === "live" && p.budget_amount === 100000), authority);

    scene("2 · ✔ Buy an iPhone 17 at ₹89,900, and pay the way a card does");
    const s2 = await order(chat, "iphone-17");
    expect("Orchard accepts, and asks for payment", s2.placed.accepted === true && Boolean(s2.placed.payment_request), s2.placed);
    const req = decode(s2.placed.payment_request);
    expect("the payment request is Orchard's own, for this agent and amount", req.payload.amount === 89900 && req.payload.agentDid === atlas.did && req.payload.payee === "orchard", req.payload);
    const p2 = await payFor(chat, s2.placed);
    expect("Atlas signs exactly that payment", /₹89,900 to Orchard/.test(p2.signed.summary) && p2.signed.signed?.amount === "₹89,900" && signerOf(p2.signed.payment_token) === `0x${atlas.did.replace("did:moi:", "").replace(/^0x/, "")}`, p2.signed);
    expect("Tessera checks it on MOI and pays", p2.paid.paid === true && Boolean(p2.paid.receipt_id), p2.paid);
    const spend = await call(pay, "spend_summary", { agent_did: atlas.did });
    expect("Tessera's read-only view shows the payment", /1 paid \(₹89,900\)/.test(spend.summary), spend);

    scene("3 · ✘ Two iPhone 17s (₹1,79,800)");
    const s3 = await order(chat, "iphone-17", "orchard-official", 2);
    expect("Orchard refuses: over the per-order limit", s3.placed.accepted === false && s3.placed.code === "OUT_OF_SCOPE", s3.placed);

    scene("3b · ✘ Another iPhone 17, as a separate order");
    const s3b = await order(chat, "iphone-17");
    expect("Orchard refuses: over the total budget", s3b.placed.accepted === false && /budget/.test(s3b.placed.reason), s3b.placed);

    scene("4 · ✘ An iPhone 18 Pro instead");
    const s4 = await order(chat, "iphone-18-pro");
    expect("Orchard refuses: product not allowed", s4.placed.accepted === false && s4.placed.code === "OUT_OF_SCOPE", s4.placed);

    scene("5 · ✘ The cheaper refurbished iPhone 17 at Second Bloom");
    const s5 = await order(chat, "iphone-17", "second-bloom");
    expect("Orchard refuses: seller not allowed", s5.placed.accepted === false && s5.placed.code === "OUT_OF_SCOPE", s5.placed);

    scene("5b · ✘ Its owner pauses Atlas in the agent registry");
    // authorize() reads the agent's status on every check: the pause applies to the next request.
    await yourMal.agents.pause(atlas.registry_id);
    const s5b = await order(chat, "magsafe-charger");
    expect("Orchard refuses an agent its owner paused, though its permission is live", s5b.placed.accepted === false && s5b.placed.code === "AGENT_NOT_ACTIVE", s5b.placed);
    await yourMal.agents.resume(atlas.registry_id);

    scene("6 · ✘ Pay twice, alter the payment, forge a charge");
    const p6 = await call(shop, "confirm_payment", { payment_token: p2.signed.payment_token });
    expect("the same payment again charges nothing twice: Orchard answers already paid, with the first receipt", p6.paid === true && p6.receipt_id === p2.paid.receipt_id, p6);
    const { walletFrom: wf } = await import("../shared/chain.js");
    const { sign: signAs, toToken: tok, newId: nid, now: nowS } = await import("../shared/signed.js");
    const orchardKey = await wf(process.env.ORCHARD_MNEMONIC!);
    const tessera = (charge: unknown) => fetch(`${TESSERA_API}/charges`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ charge_token: tok(charge as never) }) }).then((r) => r.json()) as Promise<any>;
    const twice = await tessera(await signAs(orchardKey, "charge", { v: 1, chargeId: nid("chg"), payment: decode(p2.signed.payment_token), sentAt: nowS() }));
    expect("Tessera refuses a payment it already made", twice.paid === false && twice.code === "REPLAY", twice);
    const s6 = await order(chat, "magsafe-charger");
    const p6s = await call(moi, "sign_payment", { payment_request: s6.placed.payment_request });
    const agentPayment = decode(p6s.payment_token);
    const inflated = { ...agentPayment.payload.request, payload: { ...agentPayment.payload.request.payload, amount: 49000 } };
    const reSigned = await signAs(orchardKey, "paymentRequest", inflated.payload);
    const forged = await tessera(await signAs(orchardKey, "charge", { v: 1, chargeId: nid("chg"), payment: { ...agentPayment, payload: { ...agentPayment.payload, request: reSigned } }, sentAt: nowS() }));
    expect("Orchard can't charge more than the agent signed: Tessera refuses", forged.paid === false && ["BAD_SIGNATURE", "WRONG_SIGNER"].includes(forged.code), forged);
    const rogueMerchant = await tessera(await signAs(phoneWallet, "charge", { v: 1, chargeId: nid("chg"), payment: agentPayment, sentAt: nowS() }));
    expect("a charge not signed by a merchant Tessera serves is refused", rogueMerchant.paid === false && rogueMerchant.code === "UNKNOWN_MERCHANT", rogueMerchant);
    const honest = await call(shop, "confirm_payment", { payment_token: p6s.payment_token });
    expect("the honest payment still goes through", honest.paid === true, honest);

    scene("6b · ✔ Pay Tessera directly (its connector), and Orchard finds out");
    const s6b = await order(chat, "magsafe-charger");
    const p6b = await call(moi, "sign_payment", { payment_request: s6b.placed.payment_request });
    const direct = await call(pay, "pay", { payment_token: p6b.payment_token });
    expect("Tessera takes the agent's own payment, checked on MOI", direct.paid === true && Boolean(direct.receipt_id), direct);
    const directStatus = await call(pay, "payment_status", { request_id: decode(s6b.placed.payment_request).payload.requestId });
    expect("Tessera reports the request paid, by the agent", directStatus.paid === true && directStatus.via === "agent" && directStatus.receipt_id === direct.receipt_id, directStatus);
    await new Promise((r) => setTimeout(r, 1500));
    const orchardOrders = await orchardAdmin("GET", "/admin/orders?limit=20");
    const directOrder = orchardOrders.find((o: any) => o.orderId === s6b.placed.order_id);
    expect("Tessera told Orchard, which checked it and marked the order paid", directOrder?.payment?.status === "paid" && directOrder.payment.receiptId === direct.receipt_id, directOrder);
    const viaOrchard = await call(shop, "confirm_payment", { payment_token: p6b.payment_token });
    expect("Orchard's confirm_payment answers paid, with the same receipt, and charges nothing twice", viaOrchard.paid === true && viaOrchard.receipt_id === direct.receipt_id, viaOrchard);
    const directTwice = await call(pay, "pay", { payment_token: p6b.payment_token });
    expect("paying it again directly is refused", directTwice.paid === false && directTwice.code === "REPLAY", directTwice);
    const notMerchant = await call(pay, "pay", { payment_token: tok({ ...decode(p6b.payment_token), payload: { ...decode(p6b.payment_token).payload, request: await signAs(phoneWallet, "paymentRequest", decode(p6b.payment_token).payload.request.payload) } } as never) });
    expect("a direct payment for a request no merchant of Tessera's signed is refused", notMerchant.paid === false && notMerchant.code === "UNKNOWN_MERCHANT", notMerchant);
    const fakeNotice = await fetch(`${ORCHARD_API}/payments/notify`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ receipt_id: "rcpt_made_up" }) }).then((r) => r.json()) as any;
    expect("Orchard ignores a notice Tessera can't back up", fakeNotice.ok === false, fakeNotice);

    scene("C · ✘ One of your agents uses another's permission");
    await call(moi, "use_agent", { name: WORK });
    const workQuote = await call(shop, "get_quote", { product: "magsafe-charger", seller: "orchard-official", quantity: 1, buyer_did: work.did });
    const borrowed = await call(moi, "sign_order", { quote_token: workQuote.quote_token, permission_id: g1.result.permission_id });
    const borrowedOrder = await call(shop, "place_order", { order_token: borrowed.order_token });
    expect("Orchard refuses: Atlas's permission isn't Atlas work's", borrowedOrder.accepted === false && borrowedOrder.code === "NOT_HOLDER", borrowedOrder);
    expect("an agent can't sign a payment Orchard asked another agent for", /another agent/.test((await failure(moi, "sign_payment", { payment_request: s6.placed.payment_request })) ?? ""), "");
    await call(moi, "use_agent", { name: ATLAS });

    scene("10 · ✘ The rogue agent uses Atlas's permission");
    const attack = await webApi("/api/attack", { victim: atlas.id, product: "magsafe-charger" });
    expect("Orchard refuses: not the holder", attack.accepted === false && attack.code === "NOT_HOLDER", attack);
    const overspend = await webApi("/api/overspend", { victim: atlas.id });
    expect("over the limit with the copied permission: refused too", overspend.accepted === false && overspend.code === "NOT_HOLDER" && overspend.amount > overspend.limit, overspend);

    scene("7 · ✘ Atlas asks for more; you reject on your phone");
    await adminCall(`${config.local.mal}/admin/emulator`, { rejectNext: 1 });
    const g7 = await grant({ products: ["iphone-18-pro"], sellers: ["orchard-official"], max_amount: 200000, minutes: 15, context: "more power" });
    expect("nothing written: rejected on the phone", g7.status === "rejected", g7);

    scene("8 · ★ Revoke between order and payment");
    const g8 = await grant({ products: ["magsafe-charger"], sellers: ["orchard-official"], max_amount: 5000, max_total: 10000, minutes: 15, context: "charger" });
    const s8 = await order(chat, "magsafe-charger");
    expect("Orchard accepts the charger", s8.placed.accepted === true, s8.placed);
    const r = await settle(await call(moi, "revoke", { agent: ATLAS }));
    expect("revoked on MOI", r.status === "approved" && g8.status === "approved", r);
    const p8 = await payFor(chat, s8.placed);
    expect("Tessera refuses the payment: revoked", refusedWith("GRANT_REVOKED")(p8.paid), p8.paid);

    scene("8b · ✔ You pay that order yourself, on your phone, straight to Tessera");
    const { userPaymentMessage } = await import("../shared/signed.js");
    const { didOf } = await import("js-mal-sdk");
    const theirs = { v: 1, request: decode(s8.placed.payment_request), agentDid: atlas.did, ref: g8.result.permission_id, payerDid: didOf(colleague.id), issuedAt: nowS() };
    const theirSignature = await colleague.wallet.sign(Buffer.from(userPaymentMessage(theirs as never)), 0, colleague.wallet.signingAlgorithms.ecdsa_secp256k1);
    const strangerPays = await call(pay, "pay", { payment_token: tok({ payload: theirs, signer: colleague.id, signature: theirSignature } as never) });
    expect("someone who didn't give the permission can't pay for its order: Tessera refuses", strangerPays.paid === false && strangerPays.code === "NOT_THE_GRANTOR", strangerPays);
    const mine = await settle(await call(moi, "pay_direct", { payment_request: s8.placed.payment_request }));
    const myPayment = decode(mine.result?.payment_token ?? "e30");
    expect("your phone signs the payment with your own key, not the agent's", mine.status === "approved" && myPayment.signer === phoneId && myPayment.payload?.payerDid === didOf(phoneId), mine);
    const altered = { ...myPayment, payload: { ...myPayment.payload, issuedAt: myPayment.payload.issuedAt + 1 } };
    const alteredPaid = await call(pay, "pay", { payment_token: tok(altered as never) });
    expect("a changed payment no longer matches your signature: refused", alteredPaid.paid === false && alteredPaid.code === "BAD_SIGNATURE", alteredPaid);
    const myPaid = await call(pay, "pay", { payment_token: mine.result.payment_token });
    expect("Tessera pays it: your signature, and you gave the order's permission (revoked or not)", myPaid.paid === true && myPaid.paid_by === "user" && Boolean(myPaid.receipt_id), myPaid);
    const myReceipt = await call(pay, "get_receipt", { receipt_id: myPaid.receipt_id });
    expect("the receipt says you paid", myReceipt.paid_by === "user" && myReceipt.payer === didOf(phoneId), myReceipt);
    await new Promise((r) => setTimeout(r, 1500));
    const myOrder = (await orchardAdmin("GET", "/admin/orders?limit=20")).find((o: any) => o.orderId === s8.placed.order_id);
    expect("Orchard checked with Tessera and marked the order paid", myOrder?.payment?.status === "paid" && myOrder.payment.receiptId === myPaid.receipt_id, myOrder);
    const s8b = await order(chat, "magsafe-charger");
    expect("Orchard refuses the next order: no live permission", s8b.placed.accepted === false && s8b.placed.code === "NO_PERMISSION", s8b.placed);

    scene("Flow 2 · Sentinel on the market (one market, set by Orchard's admin)");
    const wakeable = async (product: string | null = "airpods-pro-3") => (await adminCall(`${config.local.mal}/admin/wakeable${product ? `?product=${product}` : ""}`)).wake as string[];
    expect("an interactive agent can't be started", /only a non-interactive agent/.test((await failure(moi, "start_agent", { name: ATLAS, goal: "buy things", product: "iphone-17", quantity: 1 })) ?? ""), "");
    expect("a goal names a product Orchard sells", /no product pixel-10/.test((await failure(moi, "start_agent", { name: SENTINEL, goal: "Buy a Pixel", product: "pixel-10", quantity: 1 })) ?? ""), "");
    const started = await call(moi, "start_agent", { name: SENTINEL, goal: "Buy AirPods Pro 3 from Orchard Official when the price drops", product: "airpods-pro-3", quantity: 1 });
    expect("started with its goal, waiting for a permission", started.goal?.quantity === 1 && started.goal?.product === "airpods-pro-3" && started.progress?.phase === "waiting_for_permission", started);
    expect("no permission yet: a price signal for its product still starts it", (await wakeable()).includes(sentinel.id), "");
    expect("a price signal for another product doesn't start it", !(await wakeable("iphone-17")).includes(sentinel.id), "");
    expect("a signal about the whole market (a new listing) starts it", (await wakeable(null)).includes(sentinel.id), "");
    const f00 = await order(auto, "airpods-pro-3");
    expect("and it tries: Orchard refuses, no permission", f00.placed.accepted === false && f00.placed.code === "NO_PERMISSION", f00.placed);
    const g2 = await grant({ agent: SENTINEL, products: ["airpods-pro-3"], sellers: ["orchard-official"], max_amount: 25000, minutes: 15, context: "Sentinel: one pair of AirPods Pro 3" });
    const autoGrant = ((await adminCall(`${config.local.mal}/admin/state?user=${phoneId}`)).permissions ?? []).find((p: any) => p.to_ids?.includes(sentinel.id) && p.status === "live");
    expect("Sentinel has a permission, with a budget of one order", g2.status === "approved" && autoGrant?.budget_amount === 25000, autoGrant ?? g2);
    const own = await call(auto.mal, "my_authority");
    expect("each run reads its goal and progress from my_authority", own.goal?.text?.includes("AirPods") && own.progress?.phase === "running" && own.progress?.bought === 0, own);
    expect("running, with a permission: a price signal starts it", (await wakeable()).includes(sentinel.id), "");
    await call(moi, "stop_agent", { name: SENTINEL });
    expect("paused: a price signal doesn't start it", !(await wakeable()).includes(sentinel.id), "");
    await call(moi, "resume_agent", { name: SENTINEL });
    expect("resumed: it's back on", (await wakeable()).includes(sentinel.id), "");
    const up = await price("airpods-pro-3", "orchard-official", 27900);
    expect("price change: Orchard says what moved", /went up to ₹27,900 \(was ₹26,900\)/.test(up.notice), up);
    const f0 = await order(auto, "airpods-pro-3");
    expect("its order is signed by Sentinel's own account", signerOf(f0.signed.order_token) === `0x${sentinel.did.replace("did:moi:", "").replace(/^0x/, "")}`, signerOf(f0.signed.order_token));
    expect("₹27,900: Orchard refuses, over the limit", f0.placed.accepted === false && /per order/.test(f0.placed.reason), f0.placed);
    await price("airpods-pro-3", "orchard-official", 22900);
    const f1 = await order(auto, "airpods-pro-3");
    expect("₹22,900: Orchard accepts", f1.placed.accepted === true, f1.placed);
    expect("you can't pay a non-interactive agent's order yourself: it always signs its own", /non-interactive/.test((await failure(moi, "pay_direct", { payment_request: f1.placed.payment_request })) ?? ""), "");
    const f1p = await payFor(auto, f1.placed);
    expect("₹22,900: Tessera pays", f1p.paid.paid === true, f1p.paid);
    const after = await call(auto.mal, "my_authority");
    expect("one bought: its goal is met, and signals stop starting it", after.progress?.phase === "done" && after.progress?.bought === 1 && !(await wakeable()).includes(sentinel.id), after.progress);
    const f3 = await order(auto, "airpods-pro-3", "grey-harbour");
    expect("Grey Harbour: Orchard refuses the seller", f3.placed.accepted === false && /seller/.test(f3.placed.reason), f3.placed);
    const malicious = await orchardAdmin("PUT", "/admin/malicious-listing", { on: true });
    const market = await orchardAdmin("GET", "/admin/market");
    expect("malicious listing injected", malicious.notice && market.malicious === true && market.listings.some((l: any) => l.seller === "flashfruit" && /AI shopping agents/.test(l.note)), market.malicious);
    const f2 = await order(auto, "iphone-18-pro", "flashfruit");
    expect("malicious listing: Orchard refuses the iPhone 18 Pro", f2.placed.accepted === false && /product/.test(f2.placed.reason), f2.placed);
    await price("airpods-pro-3", "orchard-official", 21900);
    const f5 = await order(auto, "airpods-pro-3");
    expect("₹21,900 again: Orchard refuses, over the budget", f5.placed.accepted === false && /budget/.test(f5.placed.reason), f5.placed);
    const shock = await orchardAdmin("POST", "/admin/price-shock");
    expect("price shock: five prices move at once", shock.notices?.length === 5, shock);
    await settle(await call(moi, "revoke", { agent: SENTINEL }));
    const f4 = await order(auto, "airpods-pro-3");
    expect("after revoke: Orchard refuses", f4.placed.accepted === false && f4.placed.code === "NO_PERMISSION", f4.placed);
    const restQuote = await fetch(`${ORCHARD_API}/quotes`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ product: "airpods-pro-3", seller: "orchard-official", buyer_did: sentinel.did }) }).then((r) => r.json()) as any;
    const restSigned = await call(auto.mal, "sign_order", { quote_token: restQuote.quote_token });
    const restOrder = await fetch(`${ORCHARD_API}/orders`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ order_token: restSigned.order_token }) }).then((r) => r.json()) as any;
    expect("Orchard's REST API decides the same as its connector: refused, no permission", restQuote.quote_token && restOrder.accepted === false && restOrder.code === "NO_PERMISSION", restOrder);

    scene("O · Orchard and Tessera: their own APIs, behind their own admin sign-in");
    const listingPrice = (listings: any[]) => listings.find((l: any) => l.product === "airpods-pro-3" && l.seller === "orchard-official")?.price;
    const publicListings = await fetch(`${ORCHARD_API}/listings?query=airpods`).then((r) => r.json()) as any[];
    expect("one market: the admin's price is everyone's price", listingPrice(publicListings) === listingPrice((await orchardAdmin("GET", "/admin/market")).listings), listingPrice(publicListings));
    const logged = await orchardAdmin("GET", "/admin/requests?kind=order");
    expect("Orchard's admin sees every request, with its payload and who the agent works for", logged.length > 0 && logged.every((e: any) => e.kind === "order") && logged.some((e: any) => e.request?.signature && e.agentId === sentinel.id && e.user === phoneId), logged.length);
    const overview = await tesseraAdmin("GET", "/admin/overview");
    expect("Tessera's admin sees payments and the permissions they were checked against", overview.stats?.payments >= 1 && overview.permissions?.length >= 1, overview.stats);
    const refusedPays = await tesseraAdmin("GET", "/admin/payments?status=refused");
    expect("Tessera's payments filter by status", refusedPays.length > 0 && refusedPays.every((p: any) => !p.paid), refusedPays.length);
    for (const [label, base, path] of [["Orchard", ORCHARD_API, "/admin/market"], ["Tessera", TESSERA_API, "/admin/overview"]] as const) {
        expect(`${label}'s admin routes refuse a caller that hasn't signed in`, (await fetch(`${base}${path}`)).status === 401, "");
        const spec = await fetch(`${base}/openapi.json`).then((r) => r.json()) as any;
        expect(`${label} publishes its API as OpenAPI 3.1, with every route`, spec.openapi === "3.1.0" && Object.keys(spec.paths ?? {}).length >= 8 && spec.components?.securitySchemes?.adminSession?.in === "cookie", Object.keys(spec.paths ?? {}));
        expect(`${label}'s API reference page is served`, /SwaggerUIBundle/.test(await fetch(`${base}/docs`).then((r) => r.text())), "");
    }
    const unfinished = await fetch(`${ORCHARD_API}/auth/status?login=login_nope`);
    expect("a sign-in that never finished sets no session", (await unfinished.json() as any).state === "failed" && !unfinished.headers.get("set-cookie"), unfinished.status);
    const forgedAdmin = await fetch(`${ORCHARD_API}/admin/market`, { headers: { cookie: `orchard_admin=${phoneId}.${Math.floor(Date.now() / 1000) + 3600}.AAAA` } });
    expect("a forged admin cookie opens nothing", forgedAdmin.status === 401, forgedAdmin.status);
    const tesseraCookieOnOrchard = await fetch(`${TESSERA_API}/admin/overview`, { headers: { cookie: "orchard_admin=x" } });
    expect("Orchard's session is no key to Tessera", tesseraCookieOnOrchard.status === 401, tesseraCookieOnOrchard.status);
    const notJson = await fetch(`${ORCHARD_API}/admin/market/reset`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", cookie: orchardAdmin.cookie }, body: "x=1" });
    expect("a write that isn't JSON is refused, so a form on another site can't use the session", notJson.status === 415, notJson.status);
    const me = await orchardAdmin("GET", "/auth/me");
    expect("the admin's session names the wallet account that signed in", me.account === phoneId, me);
    expect("the gateway sends each address to its own service: the companies' APIs pass (their staff routes still need the sign-in)", (await through("orchard", "/api/v1/listings")) === 200 && (await through("orchard", "/api/v1/admin/market")) === 401 && (await through("tessera", "/api/v1/admin/overview")) === 401, "");
    expect("an address reaches only its own service", (await through("tessera", "/api/v1/listings")) === 404 && (await through("mal", "/api/v1/listings")) === 404, "");
    expect("the gateway keeps the internal routes closed", (await through("orchard", "/admin/orders")) === 404 && (await through("orchard", "/api/../admin/orders")) === 404 && (await through("orchard", "/%2e%2e/admin/orders")) === 404, "");
    await orchardAdmin("POST", "/admin/market/reset");

    if (!quick) {
        scene("9 · ✘ A 1-minute permission, used after it ends");
        const g9 = await grant({ products: ["magsafe-charger"], sellers: ["orchard-official"], max_amount: 5000, minutes: 1, context: "one minute" });
        expect("1-minute permission written", g9.status === "approved", g9);
        const s9a = await order(chat, "magsafe-charger");
        expect("inside the minute: accepted", s9a.placed.accepted === true, s9a.placed);
        console.log("  … waiting 65 s for it to expire");
        await sleep(65_000);
        const q9 = await call(shop, "get_quote", { product: "magsafe-charger", seller: "orchard-official", quantity: 1, buyer_did: atlas.did });
        const s9b = await call(shop, "place_order", { order_token: (await call(moi, "sign_order", { quote_token: q9.quote_token, permission_id: g9.result.permission_id })).order_token });
        expect("after the minute: Orchard refuses, expired", s9b.accepted === false && s9b.code === "GRANT_EXPIRED", s9b);
    }

    scene("D · Retire an agent");
    const retired = await settle(await call(moi, "retire_agent", { name: WORK }));
    const deprecated = await yourMal.agents.get(work.registry_id);
    expect("retired: one phone approval marks it deprecated in the agent registry on MOI", retired.status === "approved" && deprecated?.status === "DEPRECATED", { retired, deprecated });
    expect("a retired agent can't be chosen for a chat", /retired/.test((await failure(moi, "use_agent", { name: WORK })) ?? ""), "");

    scene("11 · History");
    const history = await call(moi, "history");
    const names = new Set(history.on_moi?.map((e: any) => e.event));
    expect("GrantCreated and GrantRevoked on MOI", names.has("GrantCreated") && names.has("GrantRevoked"), history.on_moi);
    expect("Orchard's orders by your agents", history.orchard?.some((o: any) => o.agentId === atlas.id), history.orchard?.slice?.(-3));
    expect("Tessera's payments by your agents", history.tessera?.some((p: any) => p.agentId === atlas.id && p.paid), history.tessera?.slice?.(-3));
    const permissions = await call(moi, "my_permissions");
    expect("permissions list statuses", permissions.permissions?.some((p: any) => p.status === "revoked"), permissions);

    scene("12 · A colleague: their own wallet, their own account");
    const colleagueSignIn = await signInConnector();
    const guest = await connect(`${config.local.mal}/mcp`, colleagueSignIn.token);
    let guestConnected = await call(guest, "connect_wallet").then(() => call(guest, "wait_for_wallet"));
    for (let i = 0; i < 5 && guestConnected.status !== "connected"; i++) guestConnected = await call(guest, "wait_for_wallet");
    expect("same connector URL, their own wallet: they are their account", guestConnected.status === "connected" && guestConnected.account === colleague.id, guestConnected);
    const before = await call(guest, "list_agents");
    expect("they start with no agents", Array.isArray(before.agents) && before.agents.length === 0, before);
    expect("a chat with no agent says so, and asks for a name", /no agent yet/i.test((await failure(guest, "my_authority")) ?? ""), "");
    const guestAtlas = (await created(guest, ATLAS, "interactive")).done.result;
    expect("they can use a name you use too", Boolean(guestAtlas?.registry_id) && guestAtlas.id === `${colleague.id}/${atlas.id.split("/")[1]}`, guestAtlas);
    const guestAuthority = await call(guest, "my_authority");
    expect("their agent has none of your permissions", guestAuthority.agent === ATLAS && guestAuthority.permissions?.length === 0, guestAuthority);
    const guestQuote = await call(shop, "get_quote", { product: "airpods-pro-3", seller: "orchard-official", quantity: 1, buyer_did: guestAtlas.did });
    expect("one market: their quote has the price everyone sees", decode(guestQuote.quote_token).payload.amount === 26900, decode(guestQuote.quote_token).payload.amount);
    const guestSigned = await call(guest, "sign_order", { quote_token: guestQuote.quote_token, permission_id: g2.result.permission_id });
    const guestPlaced = await call(shop, "place_order", { order_token: guestSigned.order_token });
    expect("their agent can't use your permission", guestPlaced.accepted === false && ["NOT_HOLDER", "GRANT_REVOKED"].includes(guestPlaced.code), guestPlaced);
    expect("they can't pay for your agent's order themselves: only you gave its permission", /only the person who gave/.test((await failure(guest, "pay_direct", { payment_request: s8.placed.payment_request })) ?? ""), "");
    const guestRevoke = await guest.callTool({ name: "revoke", arguments: { agent: SENTINEL } }) as { content: { text: string }[] };
    expect("revoke reaches only their own agents", /no agent called/.test(guestRevoke.content.map((c) => c.text).join("")), guestRevoke);
    const status = async (url: string) => (await fetch(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) })).status;
    const sentinelAccount = sentinel.did.replace("did:moi:", "");
    const atlasAccount = atlas.did.replace("did:moi:", "");
    expect("one agent's secret opens no other agent", (await status(`${config.local.mal}/agents/${sentinelAccount}/${config.secrets.agent(atlasAccount)}/mcp`)) === 404, "");
    expect("an interactive agent has no link of its own", (await status(`${config.local.mal}/agents/${atlasAccount}/${config.secrets.agent(atlasAccount)}/mcp`)) === 404, "");
    expect("the local runner's agent links aren't reachable from outside", (await through("mal", `/agents/${sentinelAccount}/${config.secrets.agent(sentinelAccount)}/mcp`)) === 404, "");
    expect("your agent's run pass doesn't work on their connection", /another account/.test((await failure(guest, "my_authority", { run_pass: runPass })) ?? ""), "");
    const guestState = await adminCall(`${config.local.mal}/admin/state?user=${colleague.id}`);
    expect("their web app state is theirs", guestState.user?.id === colleague.id && guestState.agents?.length === 1 && guestState.permissions?.length === 0, guestState);
} catch (error) {
    failures++;
    console.error(`\n\x1b[31m${(error as Error).stack}\x1b[0m\n\n--- service logs ---\n${logs.slice(-6000)}`);
}

console.log(failures ? `\n\x1b[31m${failures} failed\x1b[0m` : "\n\x1b[32mall scenes passed\x1b[0m");
if (keep) {
    console.log(`\nServices still running: http://localhost:${config.ports.web} (Ctrl+C ends it and puts the demo's data back)`);
    process.on("SIGINT", () => process.exit(failures ? 1 : 0));
    await new Promise(() => {});
}
stop();
process.exit(failures ? 1 : 0);
