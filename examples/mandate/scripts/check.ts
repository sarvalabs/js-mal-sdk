// Before you present: checks what the services need, in about 10 seconds, and says
// how to fix what isn't ready. It changes nothing (it doesn't fire any routine).
//
//   npm run check                  the services, MOI, and the public links
//   npm run check -- 0x<account>   also one person's agents, routines and permissions

import { config, readJson } from "../shared/config.js";
import { admin } from "../shared/http.js";
import { KMOI, accountExists, accountOf, balanceOf, provider, walletFrom, walletOf } from "../shared/chain.js";
import { routines } from "../shared/routines.js";

const user = process.argv[2]?.toLowerCase();
if (user && !/^0x[0-9a-f]{64}$/.test(user)) {
    console.error("Give a wallet account: npm run check -- 0x<64 hex characters>");
    process.exit(2);
}
let failed = 0;
let warned = 0;
const ok = (text: string) => console.log(`  \x1b[32m✔\x1b[0m ${text}`);
const bad = (text: string, fix: string) => {
    failed++;
    console.log(`  \x1b[31m✘\x1b[0m ${text}\n      → ${fix}`);
};
const warn = (text: string, fix: string) => {
    warned++;
    console.log(`  \x1b[33m!\x1b[0m ${text}\n      → ${fix}`);
};
const timed = async <T>(run: () => Promise<T>): Promise<[T, number]> => {
    const start = performance.now();
    const value = await run();
    return [value, Math.round(performance.now() - start)];
};
const section = (title: string) => console.log(`\n\x1b[1m${title}\x1b[0m`);
/** A MOI account, shortened: they start and end with zeros, so show the middle. */
const short = (account: string) => `0x…${account.slice(10, 18)}…${account.slice(-16, -8)}`;

section("Services on this machine");
const services = { "Mandate (web app)": config.local.web, "MOI Authority Layer": config.local.mal, Orchard: config.local.orchard, Tessera: config.local.tessera };
let servicesUp = true;
for (const [name, url] of Object.entries(services)) {
    const up = await fetch(`${url}/health`, { signal: AbortSignal.timeout(3000) }).then((r) => r.ok, () => false);
    if (up) ok(`${name} is running`);
    else {
        servicesUp = false;
        bad(`${name} isn't answering at ${url}`, "start the services: npm run dev");
    }
}

section("Orchard and Tessera: their APIs and admin sign-in");
for (const [name, base] of [["Orchard", `${config.local.orchard}/api/v1`], ["Tessera", `${config.local.tessera}/api/v1`]] as const) {
    if (!servicesUp) break;
    const spec = await fetch(`${base}/openapi.json`, { signal: AbortSignal.timeout(3000) }).then((r) => r.json() as Promise<{ openapi?: string; paths?: object }>, () => null);
    if (spec?.openapi) ok(`${name} serves its API (OpenAPI ${spec.openapi}, ${Object.keys(spec.paths ?? {}).length} routes): ${base.replace(/^http:\/\/127\.0\.0\.1/, "http://localhost")}/docs`);
    else bad(`${name}'s API doesn't answer at ${base}`, "restart the services: npm run dev");
    // The staff app signs in with a wallet: its admin routes answer 401 until then.
    const signedOut = await fetch(`${base}/admin/market`, { signal: AbortSignal.timeout(3000) }).then((r) => r.status, () => 0);
    if (signedOut === 401) ok(`${name}'s admin routes need a wallet sign-in`);
    else bad(`${name}'s admin routes answered ${signedOut || "nothing"} without a sign-in`, "restart the services: npm run dev");
}

section("MOI network");
try {
    const hostId = await accountOf(await walletOf("host"));
    const [, ms] = await timed(() => provider.getAccountMetaInfo(hostId));
    if (ms < 1500) ok(`MOI answers in ${ms} ms`);
    else warn(`MOI is slow today: ${ms} ms for one read`, "checks will take longer; try again in a few minutes");
    const kmoi = Number((await balanceOf(hostId)) / KMOI);
    if (kmoi >= 300) ok(`host account has ${kmoi} KMOI (it creates agents and pays users' fees)`);
    else if (kmoi >= 100) warn(`host account has only ${kmoi} KMOI`, `send it ~500 KMOI from MOI Wallet: ${hostId}`);
    else bad(`host account has only ${kmoi} KMOI: new agents and permissions may fail`, `send it ~500 KMOI from MOI Wallet: ${hostId}`);
    for (const [name, mnemonic] of [["Orchard", process.env.ORCHARD_MNEMONIC], ["Tessera", process.env.TESSERA_MNEMONIC]] as const) {
        if (!mnemonic) {
            bad(`${name} has no key`, "run npm run setup");
            continue;
        }
        const id = await accountOf(await walletFrom(mnemonic));
        if (await accountExists(id)) ok(`${name} has its own MOI account (${short(id)})`);
        else bad(`${name}'s account isn't on this MOI network`, "run npm run setup");
    }
} catch (error) {
    bad(`MOI can't be reached: ${(error as Error).message}`, "check the internet connection, or MOI_RPC_URL / MOI_NETWORK in .env");
}

if (servicesUp) {
    const all = await admin<{ id: string; owner: string; type: string }[]>(`${config.local.mal}/admin/agents`).catch(() => null);
    if (!all) bad("the MOI Authority Layer didn't answer an admin call", "check ADMIN_TOKEN in .env, then restart: npm run dev");
    else if (all.some((a) => a.type === "rogue")) ok("the rogue agent (for the stolen-permission test) exists");
    else bad("the rogue agent is missing", "run npm run setup");

    if (!user) {
        const linked = [...new Set(Object.values(readJson<Record<string, { account?: string }>>("connections.json", {})).map((c) => c.account).filter(Boolean))];
        section("Accounts");
        ok(`${linked.length} wallet account${linked.length === 1 ? "" : "s"} signed in through Claude`);
        if (linked.length) console.log(`      To check one: npm run check -- ${linked[0]}`);
    } else {
        section(`Account ${short(user)}`);
        try {
            if (!(await accountExists(user))) bad("this account isn't on this MOI network", "register it in MOI Wallet (devnet), then connect again in Claude");
            const state = await admin<{
                phone: { connected: boolean };
                agents: { id: string; name: string; type: string; retired: boolean; registry_id: string | null; progress?: { phase: string; bought: number; quantity: number } }[];
                permissions: { status: string; to: string[]; context?: string }[];
            }>(`${config.local.mal}/admin/state?user=${user}`);
            if (state.phone.connected) ok("a phone of this account is connected (it can sign)");
            else warn("no phone of this account is connected", 'in Claude, type "Connect my MOI wallet" and scan the QR with MOI Wallet');
            const active = state.agents.filter((a) => !a.retired);
            if (!active.length) warn("no agents yet", "in Claude, ask to create an agent: give it a name and choose interactive or non-interactive");
            for (const agent of active) {
                if (!agent.registry_id) warn(`${agent.name} isn't registered as yours in MOI's agent registry`, `in Claude: "Register ${agent.name} as my agent"`);
                if (agent.type !== "autonomous") {
                    ok(`${agent.name}: interactive`);
                    continue;
                }
                const phase = agent.progress?.phase ?? "no_goal";
                const progress = agent.progress?.quantity ? ` (${agent.progress.bought} of ${agent.progress.quantity} bought)` : "";
                if (routines.get(agent.id)) ok(`${agent.name}: non-interactive, routine connected, ${phase.replace(/_/g, " ")}${progress}`);
                else warn(`${agent.name}: non-interactive, but no Claude routine is connected`, `Mandate → Non-interactive agents → ${agent.name} → Connect routine`);
            }
            const live = state.permissions.filter((p) => p.status === "live");
            if (live.length) warn(`${live.length} permission${live.length > 1 ? "s are" : " is"} still live: ${live.map((p) => `${p.to.join(", ")} · ${p.context ?? ""}`).join("; ")}`, "for a fresh start, revoke them in Mandate or in Claude, or wait until they expire");
            else ok("no live permissions: a fresh start");
        } catch (error) {
            bad(`couldn't read this account: ${(error as Error).message}`, "check ADMIN_TOKEN in .env");
        }
    }
}

section("Public links (what Claude and browsers use)");
const init = { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "check", version: "1" } } };
const reach = async (name: string, url: string, mcp: { signIn?: boolean } | null) => {
    if (/localhost|127\.0\.0\.1/.test(url)) return warn(`${name} is local only (${url})`, "Claude can't reach localhost: set the *_PUBLIC_URL values in .env to your domain or ngrok");
    const [answer, ms] = await timed(() => fetch(url, {
        method: mcp ? "POST" : "GET",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "ngrok-skip-browser-warning": "1" },
        body: mcp ? JSON.stringify(init) : undefined,
        signal: AbortSignal.timeout(8000),
    }).then((r) => ({ status: r.status, challenge: r.headers.get("www-authenticate") }), () => ({ status: 0, challenge: null })));
    const reached = mcp?.signIn ? answer.status === 401 && Boolean(answer.challenge) : answer.status === 200;
    if (reached) ok(`${name} reachable from the internet (${ms} ms)`);
    else bad(`${name} not reachable (${answer.status || "no answer"}): ${url}`, "is ngrok (or your domain) up? If ngrok restarted, its address changed: update .env, restart, and update the connectors");
};
await reach("MOI Authority Layer connector (asks for sign-in)", `${config.public.mal()}/mcp`, { signIn: true });
await reach("Orchard connector", `${config.public.orchard()}/mcp`, {});
await reach("Tessera connector", `${config.public.tessera()}/mcp`, {});
await reach("Mandate (web app)", `${config.public.web()}/`, null);
await reach("Orchard Merchant Center", `${config.public.orchard()}/`, null);
await reach("Tessera Dashboard", `${config.public.tessera()}/`, null);
await reach("Orchard API", `${config.public.orchard()}/api/v1/openapi.json`, null);
await reach("Tessera API", `${config.public.tessera()}/api/v1/openapi.json`, null);

console.log(failed ? `\n\x1b[31m${failed} problem${failed > 1 ? "s" : ""} to fix.\x1b[0m` : warned ? `\n\x1b[33mReady, with ${warned} thing${warned > 1 ? "s" : ""} to look at.\x1b[0m` : "\n\x1b[32mReady.\x1b[0m");
process.exit(failed ? 1 : 0);
