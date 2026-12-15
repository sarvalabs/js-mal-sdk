// Tessera Dashboard, Tessera's staff app: every payment AI agents made through
// Tessera, the permissions they paid under (as MOI holds them now), and each charge
// with Tessera's checks. It uses only Tessera's API (/api/v1). Everything
// shown is escaped: payloads come from agents and merchants.

const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const rupees = (n) => `₹${Number(n ?? 0).toLocaleString("en-IN")}`;
const time = (at) => new Date(at).toLocaleString([], { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const API = "/api/v1";
/** A MOI account, short: accounts start and end with zeros, so show the middle. */
const short = (a) => (a && a.length > 40 ? `0x…${a.slice(10, 18)}…${a.slice(-16, -8)}` : a ?? "");
/** Tessera's mark, for the sign-in screen. */
const MARK = `<svg viewBox="0 0 32 32"><rect width="32" height="32" rx="16" fill="#3a26d6"/><rect x="8" y="8" width="7" height="7" rx="2" fill="#38e2ee"/><rect x="17" y="8" width="7" height="7" rx="2" fill="#fff"/><rect x="8" y="17" width="7" height="7" rx="2" fill="#fff"/><rect x="17" y="17" width="7" height="7" rx="2" fill="#fff" opacity=".55"/></svg>`;
/** The signed-in staff member: a menu with Sign out. */
const showAccount = (account) => AdminLogin.account($("#account"), { account, base: `${API}/auth` });
/** A merchant's display name, from its id ("orchard"). */
const merchantName = (id) => (id ? id.charAt(0).toUpperCase() + id.slice(1) : "");
const api = (path) => fetch(`${API}${path}`).then(async (r) => {
  const json = await r.json().catch(() => ({}));
  if (r.status === 401) { document.documentElement.dataset.auth = "out"; signIn(); throw Object.assign(new Error("sign in"), { signin: true }); }
  if (!r.ok) throw new Error(json.error ?? `HTTP ${r.status}`);
  return json;
});

const view = { page: location.pathname === "/payments" ? "payments" : "overview", overview: null, payments: [], seg: "all", fresh: new Set(), unseen: 0 };

/** Why Tessera declined, in a few words. */
const shortWhy = (p) => {
  if (p.code === "OUT_OF_SCOPE") return /budget/i.test(p.reason) ? "Over budget" : /payee|allowed payments/i.test(p.reason) ? "Payee not permitted" : "Over payment limit";
  return { GRANT_REVOKED: "Permission revoked", GRANT_EXPIRED: "Permission expired", NOT_THE_HOLDER: "Not the permission holder", REPLAY: "Duplicate payment", UNKNOWN_MERCHANT: "Unknown merchant", BAD_SIGNATURE: "Invalid signature", WRONG_SIGNER: "Signer mismatch", REQUEST_EXPIRED: "Request expired", MOI_UNREACHABLE: "MOI unavailable", NO_PERMISSION: "No permission", AGENT_NOT_ACTIVE: "Agent not active" }[p.code] ?? "Declined";
};

// ── Overview: permission cards, petals, spending ──
const cardHtml = (p) => {
  const pct = p.budget ? Math.min(100, (100 * p.spent) / p.budget) : 0;
  const left = Math.max(0, Math.round((new Date(p.expires_at) - Date.now()) / 60000));
  return `<div class="pcard st-${esc(p.status)}">
    ${p.status !== "live" ? `<span class="stamp">${esc(p.status.toUpperCase())}</span>` : ""}
    <div class="pc-top"><span>Spent</span><span>${p.status === "live" ? `${left} min left` : esc(p.status === "revoked" ? "Revoked" : "Expired")}</span></div>
    <div class="pc-amt">${rupees(p.spent)} <small>of ${rupees(p.budget)}</small></div>
    <div class="pc-bar"><i style="width:${pct}%"></i></div>
    <div class="pc-foot"><div><span>Agent</span><b>${esc(p.agent ?? "Agent")}</b></div><div style="text-align:right"><span>Per payment</span><b>up to ${rupees(p.per_order)}</b></div></div>
  </div>`;
};

const chartSvg = (series) => {
  if (!series.length) return `<svg viewBox="0 0 600 170"><line class="empty-line" x1="0" y1="140" x2="600" y2="140"/><text x="300" y="100" text-anchor="middle" fill="#77748a" font-size="14">No payments yet</text></svg>`;
  let sum = 0;
  const pts = [{ x: 0, y: 0 }, ...series.map((p, i) => ({ x: i + 1, y: (sum += p.amount) }))];
  const maxY = Math.max(...pts.map((p) => p.y)) || 1, maxX = pts.length - 1 || 1;
  const xy = pts.map((p) => [20 + (p.x / maxX) * 560, 150 - (p.y / maxY) * 120]);
  const d = xy.map(([x, y], i) => (i === 0 ? `M${x},${y}` : `C${(xy[i - 1][0] + x) / 2},${xy[i - 1][1]} ${(xy[i - 1][0] + x) / 2},${y} ${x},${y}`)).join(" ");
  const [lx, ly] = xy.at(-1);
  const tag = rupees(sum);
  const tw = tag.length * 8 + 16;
  return `<svg viewBox="0 0 600 170"><defs><linearGradient id="cg" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#3a26d6" stop-opacity=".22"/><stop offset="1" stop-color="#3a26d6" stop-opacity="0"/></linearGradient></defs>
    <path class="ar" d="${d} L${lx},160 L20,160 Z"/><path class="ln" d="${d}"/>
    <circle cx="${lx}" cy="${ly}" r="6" fill="#3a26d6" stroke="#fff" stroke-width="3"/>
    <rect class="tagbox" x="${Math.min(lx - tw / 2, 600 - tw)}" y="${Math.max(2, ly - 38)}" width="${tw}" height="24" rx="8"/><text class="tagtext" x="${Math.min(lx, 600 - tw / 2)}" y="${Math.max(2, ly - 38) + 16}" text-anchor="middle">${tag}</text></svg>`;
};

const renderOverview = () => {
  const o = view.overview;
  const s = o.stats;
  const cards = o.permissions.slice(0, 3).reverse();
  $("#page").innerHTML = `
    <section class="hero">
      <div>
        <h1><u>Agent payments</u>,<br>verified twice.</h1>
        <p>Merchants send the exact payment the agent signed. Tessera verifies that signature and the agent's permission on MOI, independently, before any money moves.</p>
        <div class="hero-cta"><a class="btn" href="/payments" data-nav="payments">View payments</a><span class="btn ghost">${s.payments} paid · ${s.refused} declined</span></div>
      </div>
      <div class="cards">${cards.length ? `<div class="stack">${cards.map(cardHtml).join("")}</div>` : `<div class="cards-empty">The permissions agents pay under appear here after their first payment.</div>`}</div>
    </section>
    <section class="band">
      <div class="band-in">
        <div class="petals">
          <div class="petal"><b>${rupees(s.paid)}</b><span>Collected</span></div>
          <div class="petal"><b>${s.payments}</b><span>Payments</span></div>
          <div class="petal"><b>${s.refused}</b><span>Declined</span></div>
          <div class="petal"><b>${rupees(s.saved)}</b><span>Declined value</span></div>
        </div>
        <div>
          <h2><u>Volume</u> across all agents</h2>
          <div class="chart"><div class="chart-head"><b>${rupees(s.paid)}</b><span>${s.agents} agent${s.agents === 1 ? "" : "s"} · ${s.customers} customer${s.customers === 1 ? "" : "s"}</span></div>${chartSvg(o.series)}</div>
        </div>
      </div>
    </section>`;
  linkNav();
};

// ── Payments ──
const SEGS = [["all", "All"], ["paid", "Paid"], ["refused", "Declined"]];
const payHtml = (p) => `<div class="pay ${view.fresh.has(p.chargeId) ? "fresh" : ""}" data-id="${esc(p.chargeId)}">
  <div class="p-ic ${p.paid ? "" : "bad"}">${esc((p.agent?.[0] ?? "?").toUpperCase())}</div>
  <div class="p-t"><b>${esc(p.item)}</b><span>${esc(merchantName(p.merchant))} · ${time(p.at)}</span></div>
  <div class="p-who" title="${esc(p.user ?? "")}">${esc(p.agent)}${p.user ? ` · on behalf of ${esc(short(p.user))}` : ""}</div>
  <div class="p-amt ${p.paid ? "" : "bad"}">${rupees(p.amount)}</div>
  <span class="chip ${p.paid ? "ok" : "bad"}">${p.paid ? "Paid" : esc(shortWhy(p))}</span></div>`;
const renderPayments = () => {
  const shown = view.payments.filter((p) => view.seg === "all" || (view.seg === "paid" ? p.paid : !p.paid));
  $("#page").innerHTML = `<section class="wrap">
    <div class="wrap-head"><div><h2>Payments</h2><p>Every payment merchants submitted, with the MOI verification Tessera ran on each.</p></div>
      <div class="seg">${SEGS.map(([id, label]) => `<button data-seg="${id}" class="${view.seg === id ? "on" : ""}">${label}</button>`).join("")}</div></div>
    <div class="list">${shown.length ? shown.map(payHtml).join("") : `<div class="empty">${view.seg === "all" ? "No payments yet. They appear here in real time." : "Nothing here yet."}</div>`}</div></section>`;
  $("#page").querySelectorAll("[data-seg]").forEach((b) => b.addEventListener("click", () => { view.seg = b.dataset.seg; renderPayments(); }));
  $("#page").querySelectorAll(".pay").forEach((r) => r.addEventListener("click", () => openPayment(r.dataset.id)));
  view.fresh.clear();
};

const json = (value) => esc(JSON.stringify(value, null, 2)).replace(/(&quot;[^&]*?&quot;)(\s*:)?|\b(-?\d+(?:\.\d+)?)\b/g, (m, str, colon, num) => str ? (colon ? `<span class="jk">${str}</span>${colon}` : `<span class="js">${str}</span>`) : `<span class="jn">${num}</span>`);
const openPayment = (id) => {
  const p = view.payments.find((x) => x.chargeId === id);
  if (!p) return;
  const checks = (p.steps ?? []).map((s) => `<li class="${s.ok ? "pass" : "fail"}"><i>${s.ok ? "✓" : "✕"}</i>${esc(s.label)}${s.ms !== undefined ? `<em>${s.ms} ms</em>` : ""}</li>`).join("");
  $("#panel-k").textContent = `Payment · ${time(p.at)}`;
  $("#panel-title").textContent = `${rupees(p.amount)} to ${merchantName(p.merchant)}`;
  $("#panel-body").innerHTML = `
    <div class="verdict ${p.paid ? "ok" : "bad"}"><div class="vi">${p.paid ? "✓" : "✕"}</div><div><b>${p.paid ? "Paid" : esc(shortWhy(p))}</b><span>${esc(p.reason ?? p.item)}</span></div></div>
    <div class="sec"><div class="sec-k">Details</div><dl class="kv"><dt>Item</dt><dd>${esc(p.item)}</dd><dt>Agent</dt><dd>${esc(p.agent)}</dd>${p.user ? `<dt>On behalf of</dt><dd>${esc(p.user)}</dd>` : ""}<dt>Merchant</dt><dd>${esc(merchantName(p.merchant))}</dd><dt>Permission</dt><dd>${esc(p.permission)}</dd>${p.receiptId ? `<dt>Receipt</dt><dd>${esc(p.receiptId)}</dd>` : ""}${p.payerDid ? `<dt>Payer</dt><dd>${esc(p.payerDid)}</dd>` : ""}</dl></div>
    ${checks ? `<div class="sec"><div class="sec-k">Verification</div><ul class="checks">${checks}</ul></div>` : ""}
    <div class="sec"><div class="sec-k">Charge received from ${esc(merchantName(p.merchant))} <button class="copy" id="copy">Copy</button></div><pre class="code">${json(p.request)}</pre></div>`;
  $("#copy").addEventListener("click", (ev) => navigator.clipboard?.writeText(JSON.stringify(p.request, null, 2)).then(() => (ev.target.textContent = "Copied"), () => {}));
  $("#panel").classList.add("open");
  $("#panel").setAttribute("aria-hidden", "false");
  $("#scrim").hidden = false;
};
const closePanel = () => { $("#panel").classList.remove("open"); $("#panel").setAttribute("aria-hidden", "true"); $("#scrim").hidden = true; };
$("#panel-close").addEventListener("click", closePanel);
$("#scrim").addEventListener("click", closePanel);
document.addEventListener("keydown", (ev) => { if (ev.key === "Escape") closePanel(); });

// ── Pages and live updates ──
const render = () => {
  document.querySelectorAll(".links a").forEach((a) => a.classList.toggle("on", a.dataset.page === view.page));
  if (!view.overview) return;
  if (view.page === "payments") { view.unseen = 0; renderPayments(); } else renderOverview();
  $("#count").textContent = view.unseen ? String(view.unseen) : "";
};
const linkNav = () => document.querySelectorAll("[data-nav], .links a").forEach((a) => {
  if (a.dataset.bound) return;
  a.dataset.bound = "1";
  a.addEventListener("click", (ev) => {
    ev.preventDefault();
    view.page = a.dataset.nav ?? a.dataset.page;
    history.pushState({}, "", view.page === "payments" ? "/payments" : "/");
    render();
  });
});
window.addEventListener("popstate", () => { view.page = location.pathname === "/payments" ? "payments" : "overview"; render(); });

const load = async () => {
  [view.overview, view.payments] = await Promise.all([api("/admin/overview"), api("/admin/payments")]);
  render();
};
const connect = () => {
  const source = new EventSource(`${API}/admin/events`);
  source.onopen = () => { $("#live").classList.remove("off"); $("#live").title = "Receiving updates in real time"; };
  source.onmessage = async (m) => {
    const event = JSON.parse(m.data);
    if (event.type !== "payment") return;
    view.fresh.add(event.payment.chargeId);
    if (view.page !== "payments") view.unseen++;
    await load();
  };
  source.onerror = () => {
    $("#live").classList.add("off");
    $("#live").title = "Reconnecting…";
    source.close();
    // A closed stream can mean the session ended: then the sign-in shows, and it stops retrying.
    api("/auth/me").then(() => setTimeout(connect, 2000), (error) => { if (!error.signin) setTimeout(connect, 5000); });
  };
};

const signIn = () => AdminLogin.show({ base: `${API}/auth`, brand: "Tessera", product: "Dashboard", mark: MARK });
(async () => {
  linkNav();
  if (document.documentElement.dataset.auth === "out") return signIn();
  try {
    showAccount((await api("/auth/me")).account);
    await load();
  } catch (error) {
    if (!error.signin) $("#page").innerHTML = `<div class="empty">${esc(error.message)}</div>`;
  }
  if (view.overview) connect();
})();
