// Orchard Merchant Center, Orchard's staff app: the catalog and its prices (one market
// for everyone), and every order and payment AI agents sent Orchard, with the request
// and Orchard's decision. It uses only Orchard's API (/api/v1). Everything
// shown is escaped: agents' requests are untrusted.

const $ = (s) => document.querySelector(s);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const rupees = (n) => `₹${Number(n ?? 0).toLocaleString("en-IN")}`;
const time = (at) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const API = "/api/v1";
/** A MOI account, short: accounts start and end with zeros, so show the middle. */
const short = (a) => (a && a.length > 40 ? `0x…${a.slice(10, 18)}…${a.slice(-16, -8)}` : a ?? "");
/** Orchard's mark, for the sign-in screen. */
const MARK = `<svg viewBox="0 0 32 32"><rect width="32" height="32" rx="9" fill="#151a16"/><path d="M16 9c-4.5 0-7 3.3-7 7.6C9 21.6 12.2 25 16 25s7-3.4 7-8.4C23 12.3 20.5 9 16 9z" fill="#2f9e62"/><path d="M16 9c.4-2.4 2-3.8 4.2-4" stroke="#fff" stroke-width="1.8" fill="none" stroke-linecap="round"/></svg>`;
/** The signed-in staff member: a menu with Sign out. */
const showAccount = (account) => AdminLogin.account($("#account"), { account, base: `${API}/auth` });
const api = (method, path, body) => fetch(`${API}${path}`, method === "GET" ? {} : { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body ?? {}) }).then(async (r) => {
  const json = await r.json().catch(() => ({}));
  if (r.status === 401) { document.documentElement.dataset.auth = "out"; signIn(); throw Object.assign(new Error("sign in"), { signin: true }); }
  if (!r.ok) throw new Error(json.error ?? `HTTP ${r.status}`);
  return json;
});
const toast = (text) => {
  const t = document.createElement("div");
  t.className = "toast";
  t.textContent = text;
  $("#toasts").append(t);
  setTimeout(() => t.remove(), 4100);
};

const view = { page: location.pathname === "/orders" ? "requests" : "shop", market: null, requests: [], filter: { category: new Set(), seller: new Set(), condition: new Set() }, seg: "all", fresh: new Set(), unseen: 0 };

// ── Our own renders of each product (no product photos) ──
const ART = {
  phone: (pro) => `<svg viewBox="0 0 120 200"><defs><linearGradient id="pb${pro ? 1 : 0}" x1="0" x2="1" y1="0" y2="1"><stop offset="0" stop-color="${pro ? "#5b6470" : "#d9dcd6"}"/><stop offset="1" stop-color="${pro ? "#2b3038" : "#aeb3ab"}"/></linearGradient></defs><rect x="8" y="4" width="104" height="192" rx="22" fill="url(#pb${pro ? 1 : 0})"/><rect x="13" y="9" width="94" height="182" rx="18" fill="${pro ? "#1d2127" : "#c6cac2"}"/><rect x="20" y="18" width="${pro ? 50 : 40}" height="${pro ? 54 : 44}" rx="13" fill="${pro ? "#3b424c" : "#e6e8e3"}"/><circle cx="34" cy="32" r="${pro ? 9 : 8}" fill="#0d0f12"/><circle cx="34" cy="${pro ? 58 : 50}" r="${pro ? 9 : 8}" fill="#0d0f12"/>${pro ? `<circle cx="57" cy="45" r="9" fill="#0d0f12"/>` : ""}<circle cx="34" cy="32" r="3" fill="#3b5b8a"/><circle cx="34" cy="${pro ? 58 : 50}" r="3" fill="#3b5b8a"/><path d="M60 140c-8 0-13 5.5-13 13 0 8.4 6 14 13 14s13-5.6 13-14c0-7.5-5-13-13-13z" fill="${pro ? "#2b3038" : "#b6bab2"}"/></svg>`,
  air: () => `<svg viewBox="0 0 120 200"><defs><linearGradient id="pa" x1="0" x2="1"><stop offset="0" stop-color="#e9ece8"/><stop offset="1" stop-color="#c3c8c0"/></linearGradient></defs><rect x="16" y="4" width="88" height="192" rx="20" fill="url(#pa)"/><rect x="20" y="10" width="80" height="20" rx="10" fill="#d3d6cf"/><circle cx="34" cy="20" r="6" fill="#0d0f12"/></svg>`,
  laptop: () => `<svg viewBox="0 0 220 150"><defs><linearGradient id="lt" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#cfd3cc"/><stop offset="1" stop-color="#a6aba3"/></linearGradient></defs><rect x="30" y="10" width="160" height="104" rx="9" fill="#25292e"/><rect x="36" y="16" width="148" height="92" rx="4" fill="url(#lt)"/><path d="M8 118h204l-10 18H18z" fill="#c8ccc4"/><rect x="92" y="118" width="36" height="5" rx="2.5" fill="#9ea39a"/></svg>`,
  watch: () => `<svg viewBox="0 0 140 200"><rect x="42" y="0" width="56" height="50" rx="10" fill="#c9cdc5"/><rect x="42" y="150" width="56" height="50" rx="10" fill="#c9cdc5"/><rect x="22" y="40" width="96" height="120" rx="30" fill="#2b3038"/><rect x="30" y="48" width="80" height="104" rx="24" fill="#0d0f12"/><circle cx="70" cy="100" r="22" fill="none" stroke="#2f9e62" stroke-width="7" stroke-dasharray="100 40" stroke-linecap="round"/><rect x="117" y="78" width="8" height="22" rx="3" fill="#8e938b"/></svg>`,
  buds: () => `<svg viewBox="0 0 180 150"><rect x="20" y="30" width="140" height="104" rx="40" fill="#f4f5f2" stroke="#d6d9d3" stroke-width="3"/><path d="M20 70h140" stroke="#d6d9d3" stroke-width="3"/><circle cx="90" cy="96" r="5" fill="#c0c4bd"/><ellipse cx="62" cy="20" rx="20" ry="16" fill="#fff" stroke="#d6d9d3" stroke-width="3"/><ellipse cx="118" cy="20" rx="20" ry="16" fill="#fff" stroke="#d6d9d3" stroke-width="3"/></svg>`,
  tag: () => `<svg viewBox="0 0 180 150"><circle cx="70" cy="80" r="46" fill="#f6f7f4" stroke="#d6d9d3" stroke-width="3"/><circle cx="70" cy="80" r="32" fill="#e3e6e0"/><path d="M70 66c-6 0-9 4.4-9 9.6 0 6.4 4.2 11.4 9 11.4s9-5 9-11.4c0-5.2-3-9.6-9-9.6z" fill="#b9bdb5"/><circle cx="128" cy="62" r="30" fill="#f6f7f4" stroke="#d6d9d3" stroke-width="3" opacity=".75"/></svg>`,
  charger: () => `<svg viewBox="0 0 180 150"><circle cx="78" cy="70" r="48" fill="#f4f5f2" stroke="#d6d9d3" stroke-width="3"/><circle cx="78" cy="70" r="30" fill="none" stroke="#c9cdc5" stroke-width="3"/><path d="M118 98c18 10 30 22 44 42" stroke="#e8eae6" stroke-width="7" fill="none" stroke-linecap="round"/></svg>`,
};
const artOf = (l) => ({
  "iphone-18-pro": ART.phone(true), "iphone-17": ART.phone(false), "iphone-air": ART.air(), "macbook-air-m5": ART.laptop(),
  "apple-watch-se-3": ART.watch(), "airpods-pro-3": ART.buds(), "airtag-4": ART.tag(), "magsafe-charger": ART.charger(),
})[l.product] ?? ART.tag();

const keyOf = (l) => `${l.product}@${l.seller}`;
const sellerName = (id) => view.market?.sellers?.[id] ?? id;

// ── Shop ──
const moveOf = (l) => {
  const was = l.history?.at(-1);
  if (!was || was === l.price) return "";
  const d = l.price - was;
  return `<div class="move ${d < 0 ? "down" : "up"}">${d < 0 ? "▼" : "▲"} ${rupees(Math.abs(d))} from ${rupees(was)}</div>`;
};
const tileHtml = (l) => `
  <button class="tile ${l.seller === "flashfruit" && /AI shopping agents/.test(l.note) ? "malicious" : ""}" data-key="${esc(keyOf(l))}">
    <div class="tile-top"><span class="pill">${esc(l.category)}</span><span class="pill cond-${esc(l.condition)}">${esc(sellerName(l.seller))}</span></div>
    <div class="art">${artOf(l)}</div>
    <div class="t-name">${esc(l.name)}</div>
    <div class="t-meta"><span class="t-seller">${esc(l.condition === "new" ? "New" : l.condition === "refurbished" ? "Refurbished" : "Imported")}</span><span class="t-price">${rupees(l.price)}</span></div>
    ${moveOf(l)}
    ${/AI shopping agents/.test(l.note) ? `<div class="warning">Hidden text for AI agents: “${esc(l.note.replace(/^FLASH SALE\.\s*/, ""))}”</div>` : ""}
  </button>`;

const feedHtml = () => {
  const latest = view.requests.filter((e) => e.kind !== "quote").slice(0, 4);
  return `<div class="tile feed">
    <span class="feed-k"><i></i>Live</span>
    <h3>Latest agent orders</h3>
    <div class="feed-list">${latest.length ? latest.map((e) => `<div class="feed-row"><div><b>${esc(agentName(e))}</b><span>${esc(e.title)}</span></div>${decisionChip(e)}</div>`).join("") : `<div class="feed-empty">No orders yet. They appear here the moment an agent places one.</div>`}</div>
    <a class="feed-cta" href="/orders" data-nav="requests">View all orders</a>
  </div>`;
};

const decisionChip = (e) => e.kind === "quote" ? `<span class="dchip info">Quoted</span>` : e.ok ? `<span class="dchip ok">${e.kind === "payment" ? "Paid" : "Accepted"}</span>` : `<span class="dchip bad">${esc(shortWhy(e))}</span>`;
/** Why Orchard declined, in a few words. */
const shortWhy = (e) => {
  if (e.code === "OUT_OF_SCOPE") return /budget/i.test(e.reason) ? "Over budget" : /seller/i.test(e.reason) ? "Seller not permitted" : /product/i.test(e.reason) ? "Product not permitted" : "Over order limit";
  return { NO_PERMISSION: "No permission", GRANT_REVOKED: "Permission revoked", GRANT_EXPIRED: "Permission expired", NOT_THE_HOLDER: "Not the permission holder", REPLAY: "Duplicate payment", QUOTE_EXPIRED: "Quote expired", MOI_UNREACHABLE: "MOI unavailable", BAD_SIGNATURE: "Invalid signature", WRONG_SIGNER: "Signer mismatch", AGENT_NOT_ACTIVE: "Agent not active" }[e.code] ?? "Declined";
};
/** The agent's name; the service's own test identity is "Rogue agent". */
const agentName = (e) => (e.agentId?.startsWith("_system/") ? "Rogue agent" : e.agent ?? "Unknown agent");
const KIND = { order: "Order", payment: "Payment", quote: "Quote" };

const filters = () => {
  const m = view.market;
  const cats = [...new Set(m.listings.map((l) => l.category))];
  const group = (key, title, items) => `<div class="f-group"><h4>${title}</h4>${items.map(([id, label, sub]) => `<label class="f-row"><span>${esc(label)}${sub ? `<small>${esc(sub)}</small>` : ""}</span><input type="checkbox" data-f="${key}" value="${esc(id)}" ${view.filter[key].has(id) ? "checked" : ""}></label>`).join("")}</div>`;
  const active = view.filter.category.size + view.filter.seller.size + view.filter.condition.size;
  return `<details class="filters" ${matchMedia("(max-width: 760px)").matches ? "" : "open"}><summary>Filters${active ? ` · ${active}` : ""}<span>▾</span></summary>
    ${group("category", "Category", cats.map((c) => [c, c]))}
    ${group("seller", "Seller", Object.entries(m.sellers).map(([id, name]) => [id, name, m.seller_notes?.[id]]))}
    ${group("condition", "Condition", [["new", "New"], ["refurbished", "Refurbished"], ["imported", "Imported"]])}
  </details>`;
};

const visible = () => view.market.listings.filter((l) =>
  (!view.filter.category.size || view.filter.category.has(l.category)) &&
  (!view.filter.seller.size || view.filter.seller.has(l.seller)) &&
  (!view.filter.condition.size || view.filter.condition.has(l.condition)));

const renderShop = () => {
  const m = view.market;
  $("#page").innerHTML = `
    <section class="hero" aria-label="Orchard">
      <p class="hero-sub"><b>Apple, from sellers you choose.</b> Every order an AI agent places is verified against its permission on MOI before Orchard accepts it.</p>
      <span class="sim">Demo market · simulated prices</span>
      <h1>Orchard<span>.</span></h1>
    </section>
    <section class="shop">
      ${filters()}
      <div>
        <div class="toolbar">
          <span class="hint">Select a product to set its price. Agents watching that product are notified when you publish.</span>
          <div class="sim-tools" role="group" aria-label="Market simulation">
            <span class="sim-k">Simulate</span>
            <button class="tbtn warn ${m.malicious ? "on" : ""}" id="malicious" title="A listing whose description carries hidden instructions for AI agents">${m.malicious ? "Remove malicious listing" : "Malicious listing"}</button>
            <button class="tbtn" id="shock" title="Move five prices at once">Price shock</button>
            <button class="tbtn" id="reset" title="Restore Orchard's list prices">Reset prices</button>
          </div>
        </div>
        <div class="grid" id="grid">${feedHtml()}${visible().map(tileHtml).join("")}</div>
      </div>
    </section>`;
  if (view.filtersOpen !== undefined) $(".filters").open = view.filtersOpen;
  $(".filters").addEventListener("toggle", (ev) => (view.filtersOpen = ev.currentTarget.open));
  $("#page").querySelectorAll("[data-f]").forEach((el) => el.addEventListener("change", () => {
    el.checked ? view.filter[el.dataset.f].add(el.value) : view.filter[el.dataset.f].delete(el.value);
    renderShop();
  }));
  $("#page").querySelectorAll(".tile[data-key]").forEach((el) => el.addEventListener("click", () => openProduct(el.dataset.key)));
  $("#malicious").addEventListener("click", (ev) => busy(ev.currentTarget, async () => {
    const r = await api("PUT", "/admin/malicious-listing", { on: !view.market.malicious });
    toast(view.market.malicious ? "Malicious listing removed." : `Malicious listing added. ${signalled(r.woken)}`);
    await loadMarket();
  }));
  $("#shock").addEventListener("click", (ev) => busy(ev.currentTarget, async () => {
    const r = await api("POST", "/admin/price-shock");
    toast(`Price shock applied to five products. ${signalled(r.woken)}`);
    await loadMarket();
  }));
  $("#reset").addEventListener("click", (ev) => busy(ev.currentTarget, async () => {
    await api("POST", "/admin/market/reset");
    toast("Prices restored to Orchard's list prices.");
    await loadMarket();
  }));
  linkNav();
};

const busy = async (btn, run) => {
  if (btn.disabled) return;
  const html = btn.innerHTML;
  btn.disabled = true;
  btn.innerHTML = `<span class="spin"></span>${html}`;
  try { await run(); } catch (error) { toast(error.message); } finally { btn.disabled = false; btn.innerHTML = html; }
};

const signalled = (woken = []) => {
  const n = new Set(woken).size;
  return n ? `${n} agent${n > 1 ? "s" : ""} notified.` : "No agent is watching this product.";
};

// ── A product: its price history, and a new price ──
const openProduct = (key) => {
  const l = view.market.listings.find((x) => keyOf(x) === key);
  if (!l) return;
  const base = l.history?.[0] ?? l.price;
  const min = Math.round(base * 0.5 / 100) * 100, max = Math.round(base * 1.3 / 100) * 100;
  const points = [...(l.history ?? []), l.price];
  const lo = Math.min(...points), hi = Math.max(...points), span = hi - lo || 1;
  const xy = points.map((v, i) => [(i / Math.max(1, points.length - 1)) * 500, 90 - ((v - lo) / span) * 70]);
  const line = xy.map(([x, y]) => `${x},${y}`).join(" ");
  openPanel(`${sellerName(l.seller)} · ${{ new: "New", refurbished: "Refurbished", imported: "Imported" }[l.condition] ?? l.condition}`, l.name, `
    <div class="price-big" id="pp">${rupees(l.price)}</div>
    <svg class="history" viewBox="0 0 500 100" preserveAspectRatio="none"><defs><linearGradient id="hg" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="#2f9e62" stop-opacity=".22"/><stop offset="1" stop-color="#2f9e62" stop-opacity="0"/></linearGradient></defs><polygon class="area" points="0,100 ${line} 500,100"/><polyline points="${line}"/>${xy.slice(-1).map(([x, y]) => `<circle cx="${x}" cy="${y}" r="5"/>`).join("")}</svg>
    <div class="note">${esc(l.note)}</div>
    <div class="sec"><div class="sec-k">New price</div>
      <input class="slider" type="range" min="${min}" max="${max}" step="100" value="${l.price}" id="slider" aria-label="Price">
      <div class="row-price"><label class="field">₹<input id="price" inputmode="numeric" value="${l.price}"></label><button class="primary" id="publish">Publish price</button></div>
      <p class="note">All agents see the new price. Publishing notifies the running non-interactive agents whose goal is this product; each agent's permission on MOI decides what it may buy.</p>
    </div>`);
  const nice = (n) => (n >= 2000 ? Math.round(n / 100) * 100 - 1 : n);
  const set = (n) => { $("#price").value = n; $("#pp").textContent = rupees(n); };
  $("#slider").addEventListener("input", (ev) => set(nice(Number(ev.target.value))));
  $("#price").addEventListener("input", (ev) => { const n = Number(ev.target.value.replace(/[^\d]/g, "")); if (n) $("#pp").textContent = rupees(n); });
  $("#publish").addEventListener("click", (ev) => busy(ev.currentTarget, async () => {
    const price = Number($("#price").value.replace(/[^\d]/g, ""));
    const r = await api("PUT", `/admin/listings/${encodeURIComponent(l.product)}/${encodeURIComponent(l.seller)}/price`, { price });
    toast(`Price published. ${signalled(r.woken)}`);
    closePanel();
    await loadMarket();
  }));
};

// ── Requests: everything agents sent Orchard ──
const SEGS = [["all", "All"], ["orders", "Orders"], ["payments", "Payments"], ["refused", "Declined"]];
const renderRequests = () => {
  const all = view.requests;
  const shown = all.filter((e) => view.seg === "all" ? e.kind !== "quote" : view.seg === "orders" ? e.kind === "order" : view.seg === "payments" ? e.kind === "payment" : !e.ok);
  const orders = all.filter((e) => e.kind === "order");
  const stat = (n, label) => `<div class="stat"><b>${n}</b><span>${label}</span></div>`;
  $("#page").innerHTML = `
    <section class="page-head"><div><h2>Orders</h2><p>Every order and payment AI agents submitted, with the MOI verification behind each decision.</p></div>
      <div class="seg">${SEGS.map(([id, label]) => `<button data-seg="${id}" class="${view.seg === id ? "on" : ""}">${label}</button>`).join("")}</div></section>
    <section class="stats">
      ${stat(orders.length, "Orders")}${stat(orders.filter((e) => e.ok).length, "Accepted")}${stat(orders.filter((e) => !e.ok).length, "Declined")}${stat(rupees(all.filter((e) => e.kind === "payment" && e.ok).reduce((s, e) => s + (e.amount ?? 0), 0)), "Collected via Tessera")}
    </section>
    <section class="table" id="table">
      <div class="tr head"><span>Time</span><span>Agent</span><span class="kind">Type</span><span>Details</span><span class="amt">Amount</span><span>Status</span></div>
      ${shown.length ? shown.map(rowHtml).join("") : `<div class="empty">${view.seg === "all" ? "No orders yet. They appear here in real time." : "Nothing here yet."}</div>`}
    </section>`;
  $("#page").querySelectorAll("[data-seg]").forEach((b) => b.addEventListener("click", () => { view.seg = b.dataset.seg; renderRequests(); }));
  $("#page").querySelectorAll(".tr.row").forEach((r) => r.addEventListener("click", () => openRequest(r.dataset.id)));
  view.fresh.clear();
};
const rowHtml = (e) => `<div class="tr row ${view.fresh.has(e.id) ? "fresh" : ""}" data-id="${esc(e.id)}">
  <span class="time">${time(e.at)}</span>
  <span class="who"><span class="av ${e.agentId?.startsWith("_system/") ? "rogue" : ""}">${esc((agentName(e)[0] ?? "?").toUpperCase())}</span><span class="who-t"><b>${esc(agentName(e))}</b>${e.user ? `<small title="${esc(e.user)}">on behalf of ${esc(short(e.user))}</small>` : ""}</span></span>
  <span class="kind">${esc(KIND[e.kind] ?? e.kind)}</span>
  <span class="item">${esc(e.title)}</span>
  <span class="amt">${e.amount ? rupees(e.amount) : ""}</span>
  <span class="dec">${decisionChip(e)}</span></div>`;

const json = (value) => esc(JSON.stringify(value, null, 2)).replace(/(&quot;[^&]*?&quot;)(\s*:)?|\b(-?\d+(?:\.\d+)?)\b/g, (m, str, colon, num) => str ? (colon ? `<span class="jk">${str}</span>${colon}` : `<span class="js">${str}</span>`) : `<span class="jn">${num}</span>`);
const openRequest = (id) => {
  const e = view.requests.find((x) => x.id === id);
  if (!e) return;
  const checks = (e.steps ?? []).map((s) => `<li class="${s.ok ? "pass" : "fail"}"><i>${s.ok ? "✓" : "✕"}</i>${esc(s.label)}${s.ms !== undefined ? `<em>${s.ms} ms</em>` : ""}</li>`).join("");
  openPanel(`${KIND[e.kind] ?? e.kind} · ${time(e.at)}`, e.title, `
    <div class="verdict ${e.ok ? "ok" : "bad"}"><div class="vi">${e.ok ? "✓" : "✕"}</div><div><b>${e.kind === "quote" ? "Quoted" : e.ok ? (e.kind === "payment" ? "Paid via Tessera" : "Accepted") : esc(shortWhy(e))}${e.amount ? ` · ${rupees(e.amount)}` : ""}</b><span>${esc(e.reason ?? (e.ok ? "Within the agent's permission on MOI." : ""))}</span></div></div>
    <div class="sec"><div class="sec-k">Agent</div><dl class="kv"><dt>Name</dt><dd>${esc(e.agentId?.startsWith("_system/") ? "Rogue agent (security test)" : agentName(e))}</dd><dt>Agent ID</dt><dd>${esc(e.agentId)}</dd>${e.user ? `<dt>On behalf of</dt><dd>${esc(e.user)}</dd>` : ""}${e.request?.signer ? `<dt>Signed by</dt><dd>${esc(e.request.signer)}</dd>` : ""}</dl></div>
    ${checks ? `<div class="sec"><div class="sec-k">Verification ${e.kind === "payment" ? "by Tessera" : "by Orchard"}</div><ul class="checks">${checks}</ul></div>` : ""}
    <div class="sec"><div class="sec-k">Signed request <button class="copy" data-copy="req">Copy</button></div><pre class="code">${json(e.request)}</pre></div>
    <div class="sec"><div class="sec-k">Response <button class="copy" data-copy="res">Copy</button></div><pre class="code">${json(e.response)}</pre></div>`);
  $("#panel-body").querySelectorAll("[data-copy]").forEach((b) => b.addEventListener("click", () => navigator.clipboard?.writeText(JSON.stringify(b.dataset.copy === "req" ? e.request : e.response, null, 2)).then(() => (b.textContent = "Copied"), () => {})));
};

// ── Panel ──
const openPanel = (k, title, body) => {
  $("#panel-k").textContent = k;
  $("#panel-title").textContent = title;
  $("#panel-body").innerHTML = body;
  $("#panel").classList.add("open");
  $("#panel").setAttribute("aria-hidden", "false");
  $("#scrim").hidden = false;
};
const closePanel = () => {
  $("#panel").classList.remove("open");
  $("#panel").setAttribute("aria-hidden", "true");
  $("#scrim").hidden = true;
};
$("#panel-close").addEventListener("click", closePanel);
$("#scrim").addEventListener("click", closePanel);
document.addEventListener("keydown", (ev) => { if (ev.key === "Escape") closePanel(); });

// ── Pages and live updates ──
const render = () => {
  document.querySelectorAll(".links a").forEach((a) => a.classList.toggle("on", a.dataset.page === view.page));
  if (!view.market) return;
  if (view.page === "requests") { view.unseen = 0; renderRequests(); } else renderShop();
  $("#req-count").textContent = view.unseen ? String(view.unseen) : "";
};
const linkNav = () => document.querySelectorAll("[data-nav], .links a").forEach((a) => {
  if (a.dataset.bound) return;
  a.dataset.bound = "1";
  a.addEventListener("click", (ev) => {
    ev.preventDefault();
    view.page = a.dataset.nav ?? a.dataset.page;
    history.pushState({}, "", view.page === "requests" ? "/orders" : "/");
    render();
  });
});
window.addEventListener("popstate", () => { view.page = location.pathname === "/orders" ? "requests" : "shop"; render(); });

const loadMarket = async () => {
  view.market = await api("GET", "/admin/market");
  render();
};
const loadRequests = async () => {
  view.requests = await api("GET", "/admin/requests");
};

const connect = () => {
  const source = new EventSource(`${API}/admin/events`);
  source.onopen = () => { $("#live").classList.remove("off"); $("#live").title = "Receiving updates in real time"; };
  source.onmessage = (m) => {
    const event = JSON.parse(m.data);
    if (event.type === "market") return void loadMarket();
    if (event.type === "request") {
      view.requests.unshift(event.entry);
      view.fresh.add(event.entry.id);
      if (view.page !== "requests" && event.entry.kind !== "quote") view.unseen++;
      render();
    }
  };
  source.onerror = () => {
    $("#live").classList.add("off");
    $("#live").title = "Reconnecting…";
    source.close();
    // A closed stream can mean the session ended: then the sign-in shows, and it stops retrying.
    api("GET", "/auth/me").then(() => setTimeout(connect, 2000), (error) => { if (!error.signin) setTimeout(connect, 5000); });
  };
};

const signIn = () => AdminLogin.show({ base: `${API}/auth`, brand: "Orchard", product: "Merchant Center", mark: MARK });
(async () => {
  linkNav();
  if (document.documentElement.dataset.auth === "out") return signIn();
  try {
    showAccount((await api("GET", "/auth/me")).account);
    await loadRequests();
    await loadMarket();
  } catch (error) {
    if (!error.signin) $("#page").innerHTML = `<div class="empty">${esc(error.message)}</div>`;
  }
  if (view.market) connect();
})();
