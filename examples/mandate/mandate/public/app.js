// The console. Renders what the services report over /events, and the state
// from /api/state (your phone, agents, permissions, market). Everything shown
// is escaped: agents' reports and tool results are untrusted text.

const $ = (sel) => document.querySelector(sel);
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const rupees = (n) => `₹${Number(n ?? 0).toLocaleString("en-IN")}`;
const short = (id) => {
  const padded = /^(0x|did:moi:)0{8}([0-9a-f]{48})0{8}$/i.exec(id ?? "");
  if (padded) return `${padded[1]}${padded[2].slice(0, 8)}…${padded[2].slice(-6)}`;
  return id && id.length > 22 ? `${id.slice(0, 10)}…${id.slice(-6)}` : id ?? "";
};
const time = (at) => new Date(at ?? Date.now()).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
const post = (url, body = {}) => fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }).then((r) => r.json());
const cap = (s) => (s ? s[0].toUpperCase() + s.slice(1) : "");
/** The viewer's agents (from /api/state), by id ("<owner>/<slug>"). The rogue agent belongs to the service. */
const agents = () => view.state?.agents ?? [];
const agentById = (id) => agents().find((a) => a.id === id);
const isRogue = (id) => typeof id === "string" && id.startsWith("_system/");
const typeOf = (id) => (isRogue(id) ? "rogue" : agentById(id)?.type ?? "interactive");
const agentLabel = (id, fallback) => (id === "you" ? "You" : isRogue(id) ? "Rogue agent" : agentById(id)?.name ?? fallback ?? cap(String(id ?? "?").split("/").pop()));
const avatar = (id, cls = "", fallback) => `<span class="av ${cls} ${esc(typeOf(id))}">${esc((agentLabel(id, fallback)[0] ?? "?").toUpperCase())}</span>`;
/** This tab's agents: interactive or non-interactive, retired ones last. */
const FLOW_TYPE = { 1: "interactive", 2: "autonomous" };
/** What each type is called on screen. */
const TYPE_NAME = { interactive: "interactive", autonomous: "non-interactive" };
const flowAgents = () => agents().filter((a) => a.type === FLOW_TYPE[view.flow]).sort((a, b) => Number(a.retired) - Number(b.retired));
/** The agent this tab is showing: the one picked, else the chat's agent, else the first. */
const current = () => {
  const list = flowAgents();
  return list.find((a) => a.id === view.selected[view.flow]) ?? list.find((a) => a.id === view.state?.chat_agent) ?? list.find((a) => !a.retired) ?? list[0];
};
const PRODUCT = { "iphone-18-pro": "iPhone 18 Pro", "iphone-17": "iPhone 17", "iphone-air": "iPhone Air", "macbook-air-m5": "MacBook Air 13\" (M5)", "airpods-pro-3": "AirPods Pro 3", "apple-watch-se-3": "Apple Watch SE 3", "airtag-4": "AirTag 4-pack", "magsafe-charger": "MagSafe Charger" };
const SELLER = { "orchard-official": "Orchard Official", "second-bloom": "Second Bloom", "grey-harbour": "Grey Harbour", flashfruit: "FlashFruit" };
const svg = (d, w = 2) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const ICON = {
  check: svg(`<path d="M5 12.5l4.5 4.5L19 7.5"/>`, 2.8),
  cross: svg(`<path d="M6 6l12 12M18 6L6 18"/>`, 2.8),
  shield: svg(`<path d="M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6z"/><path d="M8.5 12l2.5 2.5 4.5-5"/>`),
  stop: svg(`<circle cx="12" cy="12" r="9"/><path d="M5.6 5.6l12.8 12.8"/>`),
  key: svg(`<circle cx="8" cy="15" r="4"/><path d="M10.8 12.2L20 3M16 7l3 3"/>`),
  bot: svg(`<rect x="4" y="8" width="16" height="12" rx="3"/><path d="M12 4v4M9 14h.01M15 14h.01"/>`),
  user: svg(`<circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/>`),
  bolt: svg(`<path d="M13 2L4 14h7l-1 8 9-12h-7z"/>`),
  warn: svg(`<path d="M12 3l9.5 17h-19z"/><path d="M12 10v4M12 17.5h.01"/>`),
  reset: svg(`<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/>`),
  phone: svg(`<rect x="6.5" y="2.5" width="11" height="19" rx="2.5"/><path d="M11 18h2"/>`),
  store: svg(`<path d="M4 9l1.5-5h13L20 9"/><path d="M4 9v11h16V9"/><path d="M9 20v-6h6v6"/>`),
  clock: svg(`<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>`),
  code: svg(`<path d="M8 8l-4 4 4 4M16 8l4 4-4 4"/>`),
  inbox: svg(`<path d="M3 13h5l1.5 3h5L16 13h5"/><path d="M5 5h14l2 8v6H3v-6z"/>`),
  tag: svg(`<path d="M3 12V4a1 1 0 0 1 1-1h8l9 9-9 9z"/><circle cx="7.5" cy="7.5" r="1.2"/>`),
};

const view = {
  flow: "1",
  state: null,
  stats: { ok: 0, bad: 0, saved: 0, legacy: 0, allowed: 0 },
  seen: new Set(),
  lastSeq: 0,
  deals: [],
  log: { chain: [], calls: [] },
  unread: 0,
  logTab: "chain",
  /** Prices dragged on the market but not yet published. */
  drafts: {},
  /** Permissions seen live on this page: once one ends it stays on the card, stamped, until the feed is reset. */
  liveHere: new Set(),
  /** The agent picked in each tab. */
  selected: {},
};
try { view.selected = JSON.parse(localStorage.getItem("selected") ?? "{}"); } catch {}
try { view.flow = location.pathname === "/flow-2" ? "2" : location.pathname === "/flow-1" ? "1" : localStorage.getItem("flow") ?? "1"; } catch {}

// Animations on the map run one after another, so two decisions never tangle.
let queue = Promise.resolve();
const animate = (fn) => (queue = queue.then(fn).catch(() => {}));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const bump = (el) => {
  el.classList.remove("bump");
  void el.offsetWidth;
  el.classList.add("bump");
};

// ── Flow switch ───────────────────────────────────────────────────────
const moveThumb = () => {
  const active = document.querySelector(".seg button.active");
  if (!active) return;
  // offsetLeft is from the switch's own edge, padding included: the thumb sits exactly under the button.
  $(".seg-thumb").style.width = `${active.offsetWidth}px`;
  $(".seg-thumb").style.transform = `translateX(${active.offsetLeft}px)`;
};
// On a phone the buttons share the width: the thumb follows when it changes (rotation, a resized window).
new ResizeObserver(() => moveThumb()).observe($(".seg"));
const setFlow = (flow) => {
  view.flow = flow;
  try { localStorage.setItem("flow", flow); } catch {}
  document.querySelectorAll(".seg button").forEach((t) => t.classList.toggle("active", t.dataset.flow === flow));
  moveThumb();
  document.body.classList.toggle("flow-2", flow === "2");
  $("#feed-title").textContent = "Agent activity";
  $("#intro-sub").textContent = flow === "2"
    ? "Your non-interactive agents shop on their own when prices change, within the permissions you approve."
    : "Your interactive agents shop with you in Claude or ChatGPT, within the permissions you approve on your phone.";
  requestAnimationFrame(() => Hero.redraw());
  renderAgents();
  if (view.state) { renderPermissions(); renderMarket(); }
  if (!view.deals.length && $(".feed-empty")) renderFeedEmpty();
};
document.querySelectorAll(".seg button").forEach((t) => t.addEventListener("click", () => setFlow(t.dataset.flow)));
document.fonts?.ready.then(moveThumb);

// ── State: phone, permissions, market ─────────────────────────────────
// Only the newest answer is drawn, so a slow, older one never overwrites a newer one.
let stateAsked = 0, stateShown = 0, stateFailing = false;
const loadState = async () => {
  if (signedOut()) return;
  const ask = ++stateAsked;
  let next;
  try {
    const r = await fetch("/api/state", { cache: "no-store" });
    if (r.status === 401) return sessionEnded();
    next = await r.json();
  } catch {
    next = { error: "unreachable" };
  }
  if (ask < stateShown) return;
  // A hiccup keeps what's on screen; the first load still shows the page, and says so.
  if (next.error) {
    if (!stateFailing) toast(view.state ? "Lost touch with the server. Retrying…" : "Couldn't load your agents. Retrying…", "bad");
    stateFailing = true;
    liveInd(false, "Reconnecting");
    if (view.state) return;
    next = { agents: [], permissions: [] };
  } else if (stateFailing) {
    stateFailing = false;
    if (source?.readyState === EventSource.OPEN) liveInd(true, "Live");
  }
  stateShown = ask;
  const first = !view.state;
  view.state = next;
  if (first) ready();
  renderPhone();
  renderAgents();
  renderPermissions();
  renderMarket();
};

// ── Agents: this tab's, in one switcher that holds any number; new ones are made in Claude or here ──
const liveFor = (a) => (view.state?.permissions ?? []).some((p) => p.status === "live" && p.to_ids?.includes(a.id));
/** An agent's state in a few words, and its colour. */
const agentState = (a) => a.retired ? ["Retired", "off"] : !a.registry_id ? ["Not registered as yours", "warn"] : liveFor(a) ? ["Live permission", "ok"] : ["No live permission", ""];
const selectAgent = (id) => {
  view.selected[view.flow] = id;
  try { localStorage.setItem("selected", JSON.stringify(view.selected)); } catch {}
  closeAgents();
  renderAgents();
  renderPermissions();
  renderMarket();
  resetThink();
};
const closeAgents = () => {
  const sw = $(".ag-switch");
  if (!sw?.classList.contains("open")) return;
  sw.classList.remove("open");
  $("#ag-btn").setAttribute("aria-expanded", "false");
};
const renderAgents = () => {
  if (!view.state) {
    Hero.agent("Your agent", view.flow === "2" ? "Runs on its own" : "Acts for you");
    $("#agents-bar").dataset.key = "";
    $("#agents-bar").innerHTML = `<div class="skel skel-switch" aria-hidden="true"></div>`;
    return;
  }
  const list = flowAgents();
  const now = current();
  const type = TYPE_NAME[FLOW_TYPE[view.flow]];
  Hero.agent(now?.name ?? (view.flow === "2" ? "Non-interactive agent" : "Interactive agent"), view.flow === "2" ? "Your agent · runs on its own" : "Your agent");
  const key = JSON.stringify([view.flow, list.map((a) => [a.id, a.retired, a.registry_id, liveFor(a)]), now?.id]);
  const bar = $("#agents-bar");
  if (bar.dataset.key === key) return;
  bar.dataset.key = key;
  const [nowText, nowCls] = now ? agentState(now) : ["", ""];
  const item = (a) => {
    const [text, cls] = agentState(a);
    return `<button class="ag-item ${a.id === now?.id ? "on" : ""} ${a.retired ? "retired" : ""}" data-agent="${esc(a.id)}" role="option" aria-selected="${a.id === now?.id}" data-name="${esc(a.name.toLowerCase())}">
      ${avatar(a.id, "sm")}<span class="ag-t"><b>${esc(a.name)}</b><small><i class="ag-dot ${cls}"></i>${esc(text)}</small></span>${a.id === now?.id ? `<span class="ag-check">${ICON.check}</span>` : ""}</button>`;
  };
  bar.innerHTML = `<div class="ag-switch">
    <button class="ag-btn" id="ag-btn" aria-haspopup="listbox" aria-expanded="false" title="${now ? esc(`${now.name} · ${nowText}`) : "Choose an agent"}">
      ${now ? avatar(now.id, "sm") : `<span class="av sm empty">+</span>`}
      <span class="ag-btn-t"><b>${esc(now?.name ?? `No ${type} agent yet`)}</b>${now ? `<small><i class="ag-dot ${nowCls}"></i>${esc(nowText)}</small>` : ""}</span>
      <span class="ag-count" title="${list.length} ${type} agent${list.length === 1 ? "" : "s"}">${list.length}</span>
      ${svg(`<path d="M6 9l6 6 6-6"/>`)}
    </button>
    <div class="ag-menu" role="listbox" aria-label="Your ${type} agents">
      ${list.length > 5 ? `<input class="ag-search" id="ag-search" type="search" placeholder="Find an agent" autocomplete="off" aria-label="Find an agent">` : ""}
      <div class="ag-list" id="ag-list">${list.length ? list.map(item).join("") : `<div class="ag-empty">No ${type} agents yet.</div>`}</div>
      <button class="ag-new" id="new-agent">${svg(`<path d="M12 5v14M5 12h14"/>`)}New ${type} agent</button>
    </div>
  </div>`;
  $("#ag-btn").addEventListener("click", (ev) => {
    ev.stopPropagation();
    const sw = $(".ag-switch");
    const open = !sw.classList.contains("open");
    sw.classList.toggle("open", open);
    $("#ag-btn").setAttribute("aria-expanded", String(open));
    if (open) $("#ag-search")?.focus();
  });
  bar.querySelectorAll("[data-agent]").forEach((b) => b.addEventListener("click", () => selectAgent(b.dataset.agent)));
  $("#ag-search")?.addEventListener("input", (ev) => {
    const q = ev.target.value.trim().toLowerCase();
    bar.querySelectorAll(".ag-item").forEach((el) => (el.hidden = Boolean(q) && !el.dataset.name.includes(q)));
  });
  $("#new-agent").addEventListener("click", () => { closeAgents(); openNewAgent(); });
};
document.addEventListener("click", (ev) => { if (!ev.target.closest?.(".ag-btn, .ag-menu")) closeAgents(); });
document.addEventListener("keydown", (ev) => { if (ev.key === "Escape") closeAgents(); });

const openNewAgent = () => {
  const type = FLOW_TYPE[view.flow];
  openDrawer("New agent", type === "autonomous" ? "Create a non-interactive agent" : "Create an interactive agent", `
    <p class="rt-note">${type === "autonomous" ? "A non-interactive agent runs on its own as a Claude routine. You'll connect its routine next." : "An interactive agent works with you in a Claude or ChatGPT chat."} You can also just ask Claude: <b>"Create an agent"</b>.</p>
    <form id="agent-form" class="rt-form">
      <label>Name<input name="name" placeholder="${type === "autonomous" ? "e.g. Sentinel" : "e.g. Atlas"}" maxlength="32" autocomplete="off" required></label>
      <button class="cr-btn dark" type="submit">Create agent</button><span class="rt-err" id="agent-err"></span>
    </form>
    <p class="rt-note">It gets its own identity and key on MOI. Then your phone registers it as yours in MOI's agent registry. It can do nothing until you give it a permission.</p>`);
  $("#agent-form").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const btn = ev.currentTarget.querySelector("button");
    if (!view.state?.phone?.connected) return void ($("#agent-err").textContent = 'Your phone registers it as yours: connect it first. In Claude or ChatGPT, type "Connect my MOI wallet".');
    await busy(btn, "Approve on your phone", async () => {
      const result = await post("/api/agents", { name: new FormData(ev.currentTarget).get("name"), type }).catch(() => ({ error: "couldn't reach the server" }));
      if (result.error) return void ($("#agent-err").textContent = result.error);
      view.selected[view.flow] = result.id;
      await loadState();
      closeDrawer();
      toast(result.registry_id ? `${result.name} is registered as yours on MOI` : `${result.name} was created, but not registered as yours: ${result.registration_error ?? "you declined"}`, result.registry_id ? "ok" : "bad");
      if (type === "autonomous") openRoutine();
    });
  });
};

const renderPhone = () => {
  const phone = view.state?.phone ?? {};
  $("#phone-pill").className = `soft-btn phone-pill ${phone.connected ? "on" : "off"}`;
  $(".pp-t").textContent = phone.connected ? short(view.state?.user?.id ?? "") : "Phone not connected";
  $("#phone-pill").title = phone.connected ? `Signed in as ${view.state?.user?.id} · your phone is connected` : "Signed in; connect your phone in Claude or ChatGPT to sign permissions";
  if (!$("#map [data-node='you']").classList.contains("waiting")) Hero.status("you", phone.connected ? "Connected" : "Phone", phone.connected ? "ok" : "");
};
$("#phone-pill").addEventListener("click", () => {
  if (!view.state?.phone?.connected) toast('To sign permissions here, your phone must be connected: in Claude or ChatGPT, type "Connect my MOI wallet"', "moi");
});

// ── Sign in with your wallet ──
const remembered = () => { try { return localStorage.getItem("account") ?? undefined; } catch { return undefined; } };
const signedOut = () => document.documentElement.dataset.auth === "out";
/** The session ended while the page was open: stop the live parts, and show the sign-in. */
const sessionEnded = () => {
  if (signedOut()) return;
  document.documentElement.dataset.auth = "out";
  clearInterval(stateTimer);
  source?.close();
  closeDrawer();
  signIn();
};
let signInRun = 0;
const signIn = async (fresh = false) => {
  $("#signin").hidden = false;
  const body = $("#si-body");
  const start = async (remember) => {
    const run = ++signInRun;
    body.innerHTML = `<div class="si-wait"><span class="spin"></span>Starting…</div>`;
    const r = await fetch("/auth/start", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ remember }) }).then((x) => x.json()).catch(() => ({ error: "Couldn't reach the server." }));
    if (run !== signInRun) return;
    if (r.error) return failed(r.error);
    if (r.mode === "tap") {
      body.innerHTML = `<div class="si-wait"><span class="spin"></span>Check your phone: approve the sign-in in MOI Wallet.</div>
        <div class="si-actions"><button class="soft-btn" id="si-other">Use another wallet</button></div>`;
      $("#si-other").addEventListener("click", () => start());
    } else {
      body.innerHTML = `<div class="si-qr"><img alt="QR code to scan with MOI Wallet" src="/auth/qr.svg?uri=${encodeURIComponent(r.uri)}"></div>
        <ol class="si-steps"><li><b>1</b>Open MOI Wallet and scan this code.</li><li><b>2</b>Approve the connection, then the sign-in. It's a signature, not a transaction.</li></ol>
        <div class="si-actions"><a class="dark-btn si-mobile" href="${esc(r.uri)}">Open in MOI Wallet</a></div>
        <p class="si-note">Your account must be registered on MOI (devnet). Your key never leaves your phone.</p>`;
    }
    poll(r.login, run);
  };
  const failed = (error) => {
    body.innerHTML = `<div class="si-err">${esc(error)}</div><div class="si-actions"><button class="dark-btn" id="si-retry">Try again</button></div>`;
    $("#si-retry").addEventListener("click", () => start());
  };
  const poll = async (login, run) => {
    for (;;) {
      await sleep(1500);
      if (run !== signInRun) return; // a newer sign-in took over
      const st = await fetch(`/auth/status?login=${encodeURIComponent(login)}`, { cache: "no-store" }).then((x) => x.json()).catch(() => null);
      if (run !== signInRun) return;
      if (!st) continue;
      if (st.state === "sign") {
        const wait = body.querySelector(".si-wait") ?? body.insertAdjacentElement("afterbegin", Object.assign(document.createElement("div"), { className: "si-wait" }));
        wait.innerHTML = `<span class="spin"></span>Connected. Approve the sign-in on your phone.`;
        body.querySelector(".si-qr")?.remove();
      }
      if (st.state === "failed") return failed(st.error ?? "The sign-in didn't go through.");
      if (st.state === "done") {
        try { localStorage.setItem("account", st.account); } catch {}
        body.innerHTML = `<div class="si-wait si-done">${ICON.check}Signed in. Opening your agents…</div>`;
        location.reload();
        return;
      }
    }
  };
  const known = fresh ? undefined : remembered();
  if (known) {
    body.innerHTML = `<div class="si-actions"><button class="dark-btn" id="si-again">Sign in as ${esc(short(known))}</button><button class="soft-btn" id="si-new">Use another wallet</button></div>`;
    $("#si-again").addEventListener("click", () => start(known));
    $("#si-new").addEventListener("click", () => start());
  } else start();
};
$("#signout").addEventListener("click", async () => {
  $("#signout").disabled = true;
  await fetch("/auth/logout", { method: "POST" }).catch(() => {});
  location.reload();
});

// The newest live permission (or else the newest one) fills the warm card.
const row = (label, value, cls = "", attrs = "") => `<div class="row-bar ${cls}" ${attrs}><span>${label}</span><b ${cls.split(" ").includes("time") ? "data-left" : ""}>${value}</b></div>`;
const credHtml = (p) => {
  const who = p.to_ids?.[0] ?? p.to?.[0] ?? "?";
  const live = p.status === "live";
  return `
  <div class="cred ${esc(p.status)}" data-id="${esc(p.permission_id)}" data-expires="${esc(p.expires_at)}" data-total="${esc(p.seconds_left)}">
    ${live ? "" : `<div class="seal ${esc(p.status)}">${esc(p.status.toUpperCase())}</div>`}
    <div class="cr-who">${avatar(who, "xl", p.to?.[0])}
      <div class="w"><div class="cr-name">${esc(agentLabel(who, p.to?.[0]))} is allowed to buy</div><div class="cr-ctx">${esc(p.context ?? "")}</div></div>
      <span class="state-pill ${esc(p.status)}">${live ? "Live" : esc(cap(p.status))}</span>
    </div>
    ${row("Buys", `${esc((p.products ?? []).map((x) => PRODUCT[x] ?? x).join(", "))}<i class="rb-at"> · ${esc((p.sellers ?? []).map((x) => SELLER[x] ?? x).join(", "))}</i>`)}
    ${row("Per order", `up to ${esc(p.max_per_order ?? "")}`, "half")}
    ${p.budget_amount ? row("Spent", `${esc(rupees(p.spent))} of ${esc(p.budget)}`, `spent${p.spent >= p.budget_amount ? " full" : ""}`, `style="--w:${Math.min(100, (100 * (p.spent ?? 0)) / p.budget_amount)}%"`) : ""}
    ${row(live ? "Time left" : p.status === "revoked" ? "Revoked" : "Expired", live ? "" : "0:00", "time half", `style="--w:${live ? 100 : 0}%"`)}
    <div class="cr-actions">
      <button class="cr-btn light" data-raw="${esc(p.permission_id)}">${ICON.code}See the record on MOI</button>
      ${live ? `<button class="cr-btn dark" data-revoke="${esc(p.permission_id)}">${ICON.stop}Revoke</button>` : ""}
    </div>
  </div>`;
};

/** The current agent's permissions. */
const flowPermissions = () => {
  const agent = current();
  return agent ? (view.state?.permissions ?? []).filter((p) => p.to_ids?.includes(agent.id)) : [];
};

const renderPermissions = () => {
  const list = flowPermissions();
  const live = list.filter((p) => p.status === "live");
  live.forEach((p) => view.liveHere.add(p.permission_id));
  Hero.status("moi", live.length ? `${live.length} active rule${live.length > 1 ? "s" : ""}` : "Holds your rules", live.length ? "live" : "");
  const key = JSON.stringify([view.flow, view.liveHere.size, list.map((p) => [p.permission_id, p.status, p.spent])]);
  if ($("#cred").dataset.key === key) return tickTimers();
  $("#cred").dataset.key = key;
  // A live permission, or one that ended while this page watched (stamped REVOKED or EXPIRED). Older ones sit behind "N earlier".
  const main = live[0] ?? list.find((p) => view.liveHere.has(p.permission_id));
  const earlier = list.filter((p) => p !== main);
  $("#ended-btn").hidden = !earlier.length;
  $("#ended-btn").textContent = `${earlier.length} earlier`;
  if (!main) {
    const agent = current();
    $("#cred").innerHTML = agent
      ? `<div class="cred-empty"><div class="ei">${ICON.key}</div><b>No permission yet</b>Ask Claude or ChatGPT to give ${esc(agent.name)} one. You approve it on your phone.</div>`
      : `<div class="cred-empty"><div class="ei">${ICON.bot}</div><b>No ${TYPE_NAME[FLOW_TYPE[view.flow]]} agent yet</b>Ask Claude or ChatGPT to create one, or use New agent above.</div>`;
    return;
  }
  $("#cred").innerHTML = credHtml(main);
  $("#cred").querySelectorAll("[data-revoke]").forEach((b) => b.addEventListener("click", () => {
    b.disabled = true;
    b.lastChild.textContent = "Approve on phone…";
    post("/api/revoke", { permission_id: b.dataset.revoke })
      .then((r) => { if (r.error) toast(`Not revoked: ${r.error}`, "bad"); }, () => toast("Not revoked: couldn't reach the server", "bad"))
      .finally(() => { $("#cred").dataset.key = ""; setTimeout(loadState, 500); });
  }));
  $("#cred").querySelectorAll("[data-raw]").forEach((b) => b.addEventListener("click", () => openGrant(b.dataset.raw)));
  tickTimers();
};
$("#ended-btn").addEventListener("click", () => {
  const list = flowPermissions().filter((p) => !$(`#cred [data-id="${CSS.escape(p.permission_id)}"]`));
  openDrawer("Permissions", "Earlier permissions", list.map((p) => `
    <div class="log-row click" data-grant="${esc(p.permission_id)}">${avatar(p.to_ids?.[0] ?? "?", "", p.to?.[0])}
      <div><div class="l-t">${esc(p.context || agentLabel(p.to_ids?.[0], p.to?.[0]))}</div><div class="l-s">${esc(agentLabel(p.to_ids?.[0], p.to?.[0]))} · up to ${esc(p.max_per_order ?? "")}</div></div>
      <span class="state-pill ${esc(p.status)}">${esc(cap(p.status))}</span></div>`).join(""));
  $("#drawer-body").querySelectorAll("[data-grant]").forEach((r) => r.addEventListener("click", () => openGrant(r.dataset.grant)));
});

const tickTimers = () => {
  const card = $(".cred.live");
  if (!card) return;
  const left = Math.max(0, Math.floor((new Date(card.dataset.expires) - Date.now()) / 1000));
  const total = Math.max(left, Number(card.dataset.total) || 900);
  const bar = card.querySelector(".row-bar.time");
  bar.querySelector("[data-left]").textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}`;
  bar.style.setProperty("--w", `${(100 * left) / total}%`);
  bar.classList.toggle("low", left < 60);
  if (left > 0) card.dataset.ticking = "1";
  if (left === 0 && card.dataset.ticking && !card.dataset.ended) {
    card.dataset.ended = "1";
    toast(`Time's up: ${current()?.name ?? "the agent"} can't buy anymore`);
    setTimeout(loadState, 1200);
  }
};
setInterval(tickTimers, 1000);

// ── Non-interactive agents: the agent, its goal and its routine. Prices are set in Orchard's own app. ──
const PHASE = {
  running: ["Running", "live"], paused: ["Paused", "expired"], waiting_for_permission: ["Running · no permission", "expired"],
  done: ["Goal met", "live"], no_goal: ["No goal yet", "expired"], retired: ["Retired", "revoked"],
};

/** The live permission of this flow's agent, as limits. */
const agentLimits = () => {
  const p = flowPermissions().find((x) => x.status === "live");
  if (!p) return null;
  return { products: p.products ?? [], sellers: p.sellers ?? [], max: Number(String(p.max_per_order ?? "").replace(/[^\d]/g, "")) || 0 };
};

const step = (done, title, how) => `<li class="${done ? "done" : ""}"><i>${done ? ICON.check : ""}</i><div><b>${title}</b>${done ? "" : `<span>${how}</span>`}</div></li>`;

const renderMarket = () => {
  if (view.flow !== "2") return;
  const agent = current();
  const runsHere = view.state?.local === "only";
  const routine = agent?.routine;
  $("#routine-btn").hidden = !agent;
  $("#routine-btn").classList.toggle("on", Boolean(routine?.connected) && !runsHere);
  $("#routine-btn span").textContent = runsHere ? "Runs on this machine" : routine?.connected ? "Claude routine" : "Connect routine";
  $("#ac-title").textContent = agent?.name ?? "Non-interactive agents";
  $("#ac-sub").textContent = agent ? "Runs on its own as your Claude routine" : "Agents that shop on their own when prices change";
  if (!agent) {
    $("#agent-body").innerHTML = `<ol class="setup">
      ${step(false, "Create a non-interactive agent", `In Claude: <q>Create an agent</q>, or <a href="#" data-new>New agent</a> above.`)}
      ${step(false, "Connect its Claude routine", "Its link, a routine with the prompt, and the trigger.")}
      ${step(false, "Give it a goal and a permission", "In Claude: <q>Start my agent</q>.")}
      ${step(false, "Move a price in Orchard", "Each price you publish sends it a price signal.")}</ol>`;
    $("#agent-body").querySelector("[data-new]")?.addEventListener("click", (ev) => { ev.preventDefault(); openNewAgent(); });
    return;
  }
  const pr = agent.progress ?? { phase: "no_goal", bought: 0, quantity: 0 };
  const live = flowPermissions().some((p) => p.status === "live");
  const [label, cls] = PHASE[pr.phase] ?? [pr.phase, "expired"];
  const pct = pr.quantity ? Math.min(100, (100 * pr.bought) / pr.quantity) : 0;
  const ready = routine?.connected && agent.goal && live;
  const key = JSON.stringify([agent.id, pr, routine?.connected, agent.goal, live, agent.state]);
  if ($("#agent-body").dataset.key === key) return;
  $("#agent-body").dataset.key = key;
  $("#agent-body").innerHTML = `
    <div class="goal">
      <div class="goal-head"><span class="state-pill ${cls}">${esc(label)}</span>
        ${agent.goal && !agent.retired && pr.phase !== "done" ? `<button class="mini" id="ac-toggle">${agent.state === "paused" ? "Resume" : "Pause"}</button>` : ""}</div>
      <div class="goal-text">${agent.goal ? esc(agent.goal.text) : `No goal yet. In Claude, say <b>"Start ${esc(agent.name)}"</b> and tell it what to buy.`}</div>
      ${agent.goal ? `<div class="row-bar spent ${pr.bought >= pr.quantity ? "full" : ""}" style="--w:${pct}%"><span>Bought</span><b>${pr.bought} of ${pr.quantity}</b></div>` : ""}
    </div>
    ${ready ? "" : `<ol class="setup">
      ${step(Boolean(agent.registry_id), "Register it as yours on MOI", agent.registry_id ? `In the agent registry: ${esc(agent.registry_id)}.` : `In Claude: <q>Register ${esc(agent.name)} as my agent</q>.`)}
      ${step(Boolean(routine?.connected) || runsHere, "Connect its Claude routine", `<a href="#" data-routine>Connect routine</a>: the prompt, your three connectors, the trigger.`)}
      ${step(Boolean(agent.goal), "Give it a goal", `In Claude: <q>Start ${esc(agent.name)}</q>.`)}
      ${step(live, "Give it a permission", "Claude proposes one; you approve it on your phone.")}</ol>`}
`;
  $("#agent-body").querySelector("[data-routine]")?.addEventListener("click", (ev) => { ev.preventDefault(); openRoutine(); });
  $("#ac-toggle")?.addEventListener("click", (ev) => busy(ev.currentTarget, agent.state === "paused" ? "Resuming" : "Pausing", async () => {
    const r = await post("/api/agents/state", { agent: agent.id, state: agent.state === "paused" ? "running" : "paused" }).catch(() => ({ error: "couldn't reach the server" }));
    if (r.error) toast(r.error, "bad");
    await loadState();
  }));
};

const busy = async (btn, text, run) => {
  if (btn.classList.contains("busy")) return;
  const html = btn.innerHTML;
  btn.classList.add("busy");
  btn.disabled = true;
  btn.innerHTML = `<span class="spin"></span>${text}`;
  try {
    return await run();
  } finally {
    btn.classList.remove("busy");
    btn.disabled = false;
    btn.innerHTML = html;
  }
};

// ── A non-interactive agent's Claude routine: where it runs, and how to connect it ──
const copyRow = (label, value) => `<div class="cp-row"><span>${esc(label)}</span><code>${esc(value)}</code><button class="copy-btn" data-copy="${esc(value)}">Copy</button></div>`;
const openRoutine = async () => {
  const agent = current();
  if (!agent) return;
  const routine = agent.routine ?? {};
  const urls = agent.routine_connectors ?? {};
  const name = agent.name;
  const prompt = await fetch("/api/routine/prompt").then((r) => r.text()).catch(() => "");
  const connectedBody = `
    <div class="rt-ok">${ICON.check}<div><b>${esc(name)} runs as your Claude routine</b><span>Each price you publish sends it a price signal and starts a run${routine.savedAt ? ` · connected ${esc(time(routine.savedAt))}` : ""}.</span></div></div>
    <div class="rt-actions"><button class="cr-btn dark" id="rt-test">${ICON.bolt}Send a test run</button><button class="cr-btn light" id="rt-forget">Disconnect</button></div>
    <p class="rt-note">A test run checks ${esc(name)}'s permissions and reports back, without buying anything. Routines allow 30 runs an hour.</p>`;
  const setupBody = `
    ${section("1 · Your three connectors", `<p class="rt-note">The routine uses the connectors you already added in Claude: nothing new to add. Each run gets a run pass from this app, so it acts as ${esc(name)} and only as ${esc(name)}.</p>
      ${copyRow("MOI Authority Layer", urls.mal ?? "")}${copyRow("Orchard", urls.orchard ?? "")}${copyRow("Tessera", urls.tessera ?? "")}`)}
    ${section("2 · Create the routine", `<p class="rt-note">claude.ai/code/routines → <b>New routine</b>. Name it ${esc(name)}, paste the prompt, attach <b>only</b> MOI Authority Layer, Orchard and Tessera, no repository. Under triggers choose <b>API</b> and click <b>Generate token</b>.</p>
      <div class="cp-prompt"><pre>${esc(prompt)}</pre><button class="copy-btn" data-copy="${esc(prompt)}">Copy prompt</button></div>`)}
    ${section("3 · Paste the trigger", `<form id="rt-form" class="rt-form">
      <label>Fire URL<input name="url" placeholder="https://api.anthropic.com/v1/claude_code/routines/trig_…/fire" autocomplete="off" required></label>
      <label>Token<input name="token" type="password" placeholder="sk-ant-oat01-…" autocomplete="off" required></label>
      <button class="cr-btn dark" type="submit">Connect</button><span class="rt-err" id="rt-err"></span></form>
      <p class="rt-note">The token can only start this one routine; it can't read anything. It's kept on the server that runs this app.</p>`)}`;
  openDrawer(`Where ${name} runs`, routine.connected ? "Claude routine · connected" : `Connect ${name}'s Claude routine`, routine.connected ? connectedBody : setupBody);
  const body = $("#drawer-body");
  body.querySelectorAll("[data-copy]").forEach((b) => b.addEventListener("click", () => navigator.clipboard?.writeText(b.dataset.copy).then(() => (b.textContent = "Copied"), () => {})));
  $("#rt-form")?.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const form = new FormData(ev.currentTarget);
    const result = await post("/api/routine", { agent: agent.id, url: form.get("url"), token: form.get("token") }).catch(() => ({ error: "couldn't reach the server" }));
    if (result.error) return void ($("#rt-err").textContent = result.error);
    toast(`${name}'s routine is connected`, "ok");
    await loadState();
    openRoutine();
  });
  $("#rt-test")?.addEventListener("click", (ev) => busy(ev.currentTarget, "Starting", async () => {
    const result = await post("/api/routine/test", { agent: agent.id }).catch(() => ({ error: "couldn't reach the server" }));
    if (result.error) return toast(result.error, "bad");
    toast("Test run started in the cloud: watch the strip under the map", "ok");
    closeDrawer();
  }));
  $("#rt-forget")?.addEventListener("click", (ev) => busy(ev.currentTarget, "Disconnecting", async () => {
    const r = await post("/api/routine/forget", { agent: agent.id }).catch(() => ({ error: "couldn't reach the server" }));
    if (r.error) return toast(r.error, "bad");
    await loadState();
    openRoutine();
  }));
};
$("#routine-btn").addEventListener("click", openRoutine);

// The agent's run, live: each step lights up as it calls Orchard, MOI and Tessera.
const STEPS = [
  ["my_authority", "Its rules"], ["search_products", "Finds it"], ["get_quote", "Quote"],
  ["sign_order", "Signs"], ["place_order", "Orders"], ["pay", "Pays"], ["report_run", "Reports"],
];
const think = { runs: 0, steps: STEPS.map(() => ""), state: "idle" };
const renderThink = () => {
  $("#th-steps").innerHTML = STEPS.map(([, label], i) => `<span class="th-step ${think.steps[i]}"><i>${think.steps[i] === "ok" ? ICON.check : think.steps[i] === "bad" ? ICON.cross : i + 1}</i>${label}</span>`).join("");
  $("#think").dataset.state = think.state;
  $("#th-runs").textContent = think.runs > 1 ? `${think.runs} runs at once` : "";
};
const setThink = (state, text, notice) => {
  think.state = state;
  $("#th-state").textContent = text;
  if (notice !== undefined) $("#th-notice").textContent = notice;
  renderThink();
};
/** Marks a step done, fills in any it skipped past (agents call some tools in parallel), and lights the next. */
const stepDone = (i, state) => {
  think.steps = think.steps.map((s, j) => (j === i ? (s === "bad" ? s : state) : s === "active" ? "" : j < i && !s ? "ok" : s));
  const last = think.steps.reduce((m, s, j) => (s && s !== "skip" ? j : m), -1);
  if (think.state !== "done" && last + 1 < STEPS.length - 1 && !think.steps[last + 1]) think.steps[last + 1] = "active";
};
const resetThink = () => {
  think.runs = 0;
  think.steps = STEPS.map(() => "");
  think.verdict = null;
  setThink("idle", "Waiting for a price signal", "");
  $("#th-link").hidden = true;
};
const thinkTool = (e) => {
  if (view.flow !== "2" || e.caller !== current()?.id) return;
  const i = STEPS.findIndex(([tool]) => tool === e.tool);
  if (i < 0) return;
  if (think.state === "woke" || think.state === "idle") setThink("running", `${current()?.name ?? "The agent"} is working on its own`);
  stepDone(i, e.ok ? "ok" : "bad");
  renderThink();
};
const thinkDecision = (e) => {
  if (view.flow !== "2" || e.agent !== current()?.id) return;
  const who = current().name;
  const i = e.service === "orchard" ? 4 : 5;
  stepDone(i, e.ok ? "ok" : "bad");
  if (!e.ok) think.steps = think.steps.map((s, j) => (j > i && j < 6 ? "skip" : s));
  think.verdict = e.ok ? null : `${who} was blocked: ${shortWhy(e).toLowerCase()}`;
  setThink("running", e.ok ? (i === 4 ? `Orchard accepted ${who}'s order` : `${who} paid. No one approved anything`) : think.verdict);
};
const thinkRun = (e) => {
  if (e.agent !== current()?.id) return;
  const who = current().name;
  if (e.state === "woke") {
    think.runs = think.state === "running" || think.state === "woke" ? think.runs + 1 : 1;
    think.steps = STEPS.map((_, j) => (j === 0 ? "active" : ""));
    think.verdict = null;
    setThink("woke", e.via === "routine" ? "Price signal sent: the agent's routine started" : "Price signal sent: the agent started on this machine", e.text ?? "");
    $("#th-link").hidden = !e.session;
    if (e.session) $("#th-link").href = e.session;
  } else if (e.state === "report") {
    think.runs = Math.max(0, think.runs - 1);
    think.steps = think.steps.map((s, j) => (j === 6 ? "ok" : s === "active" ? "" : s));
    const bought = /^bought/i.test(e.text ?? "");
    if (!think.runs) {
      setThink(think.verdict && !bought ? "blocked" : "done", bought ? `${who} bought it on its own` : think.verdict ?? `${who} finished on its own`, undefined);
      Hero.status("agent", bought ? "Bought it" : think.verdict ? "Blocked" : "Done", bought ? "ok" : think.verdict ? "bad" : "");
    }
    else renderThink();
  } else if (e.state === "skipped") {
    setThink("idle", `${who} didn't start`, e.text ?? "");
  } else if (e.state === "failed") {
    setThink("blocked", `${who} didn't wake`, e.text ?? "");
    $("#th-link").hidden = true;
  }
};
renderThink();

// ── Attacks: another agent tries a copied permission, and Orchard refuses it ──
const testSwitch = $("#test-switch");
const closeTests = () => {
  testSwitch.classList.remove("open");
  $("#attack").setAttribute("aria-expanded", "false");
};
$("#attack").addEventListener("click", () => {
  if ($("#attack").classList.contains("busy")) return;
  const open = !testSwitch.classList.contains("open");
  closeAgents();
  closeTests();
  if (!open) return;
  const who = current()?.name;
  testSwitch.querySelector('[data-for="stolen"]').textContent = `Another agent tries to buy with ${who ? `${who}'s` : "your agent's"} permission.`;
  testSwitch.querySelector('[data-for="overspend"]').textContent = `Another agent tries to spend more than ${who ? `${who}'s` : "your agent's"} permission allows.`;
  testSwitch.classList.add("open");
  $("#attack").setAttribute("aria-expanded", "true");
  testSwitch.querySelector(".test-item").focus({ preventScroll: true });
});
testSwitch.querySelectorAll(".test-item").forEach((item) => item.addEventListener("click", () => {
  closeTests();
  runTest(item.dataset.test);
}));
document.addEventListener("click", (ev) => { if (!ev.target.closest?.("#attack, .test-menu")) closeTests(); });
document.addEventListener("keydown", (ev) => {
  if (ev.key !== "Escape" || !testSwitch.classList.contains("open")) return;
  closeTests();
  $("#attack").focus();
});

const runTest = async (kind) => {
  const btn = $("#attack");
  if (btn.classList.contains("busy")) return;
  const victim = current();
  if (!victim) return toast(`Create a ${TYPE_NAME[FLOW_TYPE[view.flow]]} agent first`, "bad");
  if (!flowPermissions().some((p) => p.status === "live")) return toast(`Give ${victim.name} a permission first: there's nothing to steal yet`, "bad");
  const label = btn.querySelector(".dark-t");
  const text = label.textContent;
  btn.classList.add("busy");
  btn.disabled = true;
  label.textContent = "Testing…";
  try {
    const result = kind === "overspend"
      ? await post("/api/overspend", { victim: victim.id }).catch(() => null)
      : await post("/api/attack", { victim: victim.id }).catch(() => null);
    if (!result || result.error) return toast(result?.error ?? "Couldn't reach Orchard", "bad");
    const who = victim.name;
    if (kind === "stolen" && result.code === "NOT_THE_HOLDER") banner("bad", ICON.shield, "Another agent used a copied permission", `It tried to buy with it. Blocked: the permission only works for ${who}.`);
    else if (kind === "overspend" && result.code === "NOT_THE_HOLDER") banner("bad", ICON.shield, "Another agent tried to spend over the limit", `It asked for ${rupees(result.amount)} on ${who}'s permission (limit ${rupees(result.limit)}). Blocked: the permission only works for ${who}.`);
    else if (result.accepted) toast(`Orchard accepted it: ${result.summary ?? "the order went through"}`, "bad");
    else toast(result.reason ?? "Orchard refused it", "bad");
  } finally {
    btn.classList.remove("busy");
    btn.disabled = false;
    label.textContent = text;
  }
};

$("#clear").addEventListener("click", () => post("/api/clear"));

// ── Events ────────────────────────────────────────────────────────────
const handle = (e) => {
  if (e.type === "cleared") return clearFeed();
  if (e.seq) {
    if (view.seen.has(e.seq)) return;
    view.seen.add(e.seq);
    view.lastSeq = Math.max(view.lastSeq, e.seq);
  }
  const replay = e.at && Date.now() - new Date(e.at).getTime() > 15_000; // old events: draw, don't animate
  switch (e.type) {
    case "decision": if (!replay && e.service !== "legacy") thinkDecision(e); return e.service === "legacy" ? addLegacy(replay) : addDecision(e, replay);
    case "approval": return replay ? null : showApproval(e);
    case "wallet": return onWallet(e, replay);
    case "chain": return addChain(e, replay);
    case "tool": if (!replay) thinkTool(e); return addLog("calls", { kind: "call", e });
    case "run": if (!replay) thinkRun(e); return addRun(e, replay);
    case "market": if (!replay) loadState(); return addLog("calls", { kind: "market", e });
    case "refresh": return loadState();
  }
};

const clearFeed = () => {
  view.liveHere = new Set();
  view.deals = [];
  view.stats = { ok: 0, bad: 0, saved: 0, legacy: 0, allowed: 0 };
  view.log = { chain: [], calls: [] };
  view.unread = 0;
  $("#activity-n").textContent = "";
  renderFeedEmpty();
  renderStats();
  syncReplay();
  if (view.state) renderPermissions();
};

// ── Decisions: one tile per purchase ──
const renderFeedEmpty = () => {
  if (!view.state) return void ($("#feed").innerHTML = `<div class="skel skel-row"></div><div class="skel skel-row"></div><div class="skel skel-row"></div>`);
  $("#feed").innerHTML = `<div class="feed-empty">${ICON.inbox}${view.flow === "2" ? "No orders yet. Your non-interactive agents act when a price they watch changes at Orchard." : "No orders yet. Ask Claude or ChatGPT to buy something."}</div>`;
};

/** How long MOI took to answer whether the permission is live: the SDK's resolveAuthority. */
const moiMs = (e) => {
  const step = e.steps?.find((s) => /live on MOI/.test(s.label));
  return step?.ms === undefined ? "" : step.ms < 1000 ? `${step.ms} ms` : `${(step.ms / 1000).toFixed(1)} s`;
};

/** A refusal in two or three words. */
const shortWhy = (e) => {
  if (e.code === "OUT_OF_SCOPE") return /budget/i.test(e.reason) ? "Over your budget" : /seller/i.test(e.reason) ? "Seller not allowed" : /product/i.test(e.reason) ? "Product not allowed" : /payee|pay/i.test(e.reason) ? "Payee not allowed" : "Over your limit";
  return { GRANT_REVOKED: "You revoked it", GRANT_EXPIRED: "Time ran out", MOI_UNREACHABLE: "MOI unreachable", NOT_THE_HOLDER: "Stolen permission", AGENT_NOT_REGISTERED: "Not registered", AGENT_NOT_ACTIVE: "Agent paused", REPLAY: "Paid twice", QUOTE_EXPIRED: "Quote expired", UNKNOWN_GRANT: "No permission", BAD_SIGNATURE: "Bad signature", WRONG_SIGNER: "Bad signature" }[e.code] ?? cap((e.code ?? "refused").toLowerCase().replaceAll("_", " "));
};

const strip = (leg, n, cls) => `<span class="strip ${cls}">${leg
  ? leg.steps.map((s) => `<i class="${s.ok ? "pass" : "fail"}" title="${esc(s.label)}"></i>`).join("")
  : Array.from({ length: n }, () => "<i></i>").join("")}</span>`;

const renderDeal = (deal, animateIn) => {
  const failed = [deal.shop, deal.pay].find((x) => x && !x.ok);
  const lead = deal.shop ?? deal.pay;
  const [item, seller] = deal.title.split(" · ");
  let el = deal.el;
  if (!el) {
    el = document.createElement("article");
    deal.el = el;
    el.addEventListener("click", () => openDecision(deal));
    $("#feed").querySelector(".feed-empty")?.remove();
    $("#feed").prepend(el);
  }
  el.className = `drow ${failed ? "bad" : "ok"} ${animateIn ? "fresh" : ""}`;
  el.innerHTML = `
    ${avatar(lead.agent, "", lead.agentName)}
    <div class="d-title">${esc(item)}${seller ? ` <span>· ${esc(seller)}</span>` : ""}</div>
    <span class="chip ${failed ? "bad" : "ok"}">${failed ? esc(shortWhy(failed)) : deal.pay?.ok ? "Paid" : "Ordered"}</span>
    <div class="strips">${strip(deal.shop, 5, "shop")}${strip(deal.pay, 6, "pay")}</div>
    <div class="d-amt">${rupees(lead.amount)}</div>`;
  if (animateIn) {
    const fresh = [...el.querySelectorAll(`.strip.${animateIn === "orchard" ? "shop" : "pay"} i`)];
    fresh.forEach((d) => { d.dataset.c = d.className; d.className = ""; });
    fresh.forEach((d, i) => setTimeout(() => (d.className = d.dataset.c), 120 * (i + 1)));
    setTimeout(() => el.classList.remove("fresh"), 2500);
  }
  [...$("#feed").children].slice(40).forEach((c) => c.remove());
};

const addDecision = (e, replay) => {
  if (e.service === "orchard") {
    const deal = { title: e.title.replace(/^1 × /, ""), shop: e };
    view.deals.unshift(deal);
    renderDeal(deal, replay ? null : "orchard");
    if (e.ok) view.stats.allowed++;
  } else {
    // A payment completes the newest accepted order with the same agent and amount; otherwise it stands alone.
    let deal = view.deals.find((d) => d.shop?.ok && !d.pay && d.shop.agent === e.agent && d.shop.amount === e.amount);
    if (!deal) {
      deal = { title: `Payment · ${e.title}`, pay: e };
      view.deals.unshift(deal);
    } else deal.pay = e;
    renderDeal(deal, replay ? null : "tessera");
    if (e.ok && !replay) loadState(); // the permission's Spent bar
  }
  if (e.ok) view.stats.ok++;
  else {
    view.stats.bad++;
    view.stats.saved += e.amount ?? 0;
  }
  renderStats(!replay);
  syncReplay();
  if (!replay) animate(() => playDecision(e));
};

// ── A purchase on the map: the real checks Orchard and Tessera report, played slowly ──
const PACE = 950; // ms for each hop on the map
const stepOf = (e, re) => (e?.steps ?? []).find((s) => re.test(s.label));
const failedAt = (step) => (step?.ok === false ? "bad" : "ok");
/** The order's hops, from Orchard's own report. */
const orderSteps = (e) => {
  const quote = stepOf(e, /^Quote/), signed = stepOf(e, /^Signed by the agent/);
  const failed = (e.steps ?? []).some((s) => s !== quote && s !== signed && !s.ok);
  return [["quote", failedAt(quote)], ["order", failedAt(signed)], ["shopcheck", failed || !e.ok ? "bad" : "ok"], ["request", "ok"]];
};
/** The payment's hops, from Tessera's own report. */
const paySteps = (e) => {
  const merchant = stepOf(e, /^Request from the merchant/), once = stepOf(e, /^Not paid before/), signed = stepOf(e, /^Signed by the (agent|user)/);
  const failed = (e.steps ?? []).some((s) => ![merchant, once, signed].includes(s) && !s.ok);
  return [["pay", failedAt(signed)], ["charge", merchant?.ok === false || once?.ok === false ? "bad" : "ok"], ["paycheck", failed || !e.ok ? "bad" : "ok"], ["paid", "ok"]];
};
/** One step on the map: the packet travels the wire that step uses. */
const travel = async (id, state, e) => {
  const bad = state === "bad";
  if (id === "quote" || id === "request") return Hero.send("agent-shop", "shop", PACE, true);
  // Paid by you: your phone signs it, not the agent.
  if (id === "pay" && e.payer === "user") { Hero.flash("you", "moi", PACE); return sleep(PACE); }
  if (id === "order" || id === "pay") return Hero.send("agent-shop", isRogue(e.agent) ? "bad" : "agent", PACE);
  // Paid at Tessera directly, the payment never passes Orchard: there's no packet on Orchard's wire.
  if (id === "charge") return e.via === "agent" ? sleep(PACE / 2) : Hero.send("shop-pay", "shop", PACE);
  if (id === "shopcheck" || id === "paycheck") {
    const wire = id === "shopcheck" ? "shop-moi" : "pay-moi";
    await Hero.send(wire, "moi", PACE);
    Hero.flash("moi", bad ? "bad" : "moi", 800);
    return Hero.send(wire, bad ? "bad" : "ok", PACE, true);
  }
  if (id === "paid") { Hero.flash("pay", "ok"); return sleep(PACE / 2); }
};
const playDecision = async (e) => {
  const shop = e.service === "orchard";
  const who = agentLabel(e.agent, e.agentName);
  Hero.agent(who, isRogue(e.agent) ? "Copied permission" : undefined, isRogue(e.agent));
  for (const [id, state] of shop ? orderSteps(e) : paySteps(e)) {
    await travel(id, state, e);
    await sleep(state === "bad" ? 500 : 380);
    if (state === "bad") break;
  }
  const at = shop ? "shop" : "pay";
  Hero.chip(at, e.ok ? (shop ? "ORDERED" : "PAID") : "BLOCKED", e.ok ? "ok" : "bad");
  Hero.status(at, e.ok ? (shop ? "Order accepted" : "Paid") : shortWhy(e), e.ok ? "ok" : "bad");
  moment(e);
  await sleep(e.ok && shop ? 400 : 1200);
  if (isRogue(e.agent)) setTimeout(() => setFlow(view.flow), 2600);
};
// Replay: the newest purchase in the feed, on the map. The feed is the same in both tabs, so the button is too.
let replaying = false;
const syncReplay = () => {
  const btn = $("#replay");
  btn.disabled = replaying || !view.deals.length;
  btn.title = view.deals.length ? `Replay on the map: ${view.deals[0].title}` : "Nothing to replay yet: the newest purchase plays here";
  $("#replay-t").textContent = replaying ? "Playing…" : "Replay";
};
$("#replay").addEventListener("click", () => {
  const { shop, pay } = view.deals[0] ?? {};
  if (!shop && !pay) return;
  replaying = true;
  syncReplay();
  animate(async () => {
    try {
      if (shop) await playDecision(shop);
      if (pay) await playDecision(pay);
    } finally {
      replaying = false;
      syncReplay();
      renderAgents(); // the map shows this tab's agent again
    }
  });
});

let momentTimer;
const moment = (e) => {
  const box = $("#moment");
  const shop = e.service === "orchard";
  clearTimeout(momentTimer);
  box.hidden = true;
  void box.offsetWidth;
  box.className = `moment ${e.ok ? "ok" : "bad"}`;
  box.innerHTML = `
    <div class="m-ic">${e.ok ? ICON.check : ICON.cross}</div>
    <div>
      <div class="m-k">${e.ok ? (shop ? "The shop accepted" : "Payment went through") : shop ? "The shop blocked it" : "The payment was blocked"}</div>
      <div class="m-t">${e.ok ? rupees(e.amount) : esc(shortWhy(e))}</div>
      <div class="m-s">${esc(e.title.replace(/^1 × /, ""))}${moiMs(e) ? ` · MOI answered in ${moiMs(e)}` : ""}</div>
    </div>`;
  box.hidden = false;
  momentTimer = setTimeout(() => {
    box.classList.add("out");
    momentTimer = setTimeout(() => (box.hidden = true), 350);
  }, 1900);
};

const addLegacy = (replay) => {
  view.stats.legacy++;
  renderStats(!replay);
};

const renderStats = (animated) => {
  const s = view.stats;
  const set = (id, value) => {
    const el = $(id);
    if (el.textContent === String(value)) return;
    el.textContent = value;
    if (animated) bump(el.parentElement.classList.contains("kpi-big") ? el.parentElement : el);
  };
  set("#stat-bad", s.bad);
  set("#stat-total", s.ok + s.bad);
  set("#stat-saved", rupees(s.saved));
  set("#legacy-num", s.legacy);
  set("#sc-bad", s.bad);
  set("#sc-saved", rupees(s.saved));
  $("#legacy-plus").hidden = !s.legacy;
  const pct = (n, of) => `${of ? Math.max(6, (100 * n) / of) : 0}%`;
  const decided = Math.max(s.ok, s.bad, 1);
  $("#bar-ok").style.width = s.ok ? pct(s.ok, decided) : "0";
  $("#bar-bad").style.width = s.bad ? pct(s.bad, decided) : "0";
  const through = Math.max(s.allowed, s.legacy, 1);
  $("#bar-moi").style.width = s.allowed ? pct(s.allowed, through) : "0";
  $("#bar-key").style.width = s.legacy ? pct(s.legacy, through) : "0";
  set("#v-ok", s.ok);
  set("#v-bad", s.bad);
  set("#v-moi", s.allowed);
  set("#v-key", s.legacy);
};

// ── Your phone: the request it shows, and what you did ──
let phoneTimer;
const showApproval = (e) => {
  const phone = $("#phone");
  clearTimeout(phoneTimer);
  if (e.state === "waiting") {
    phone.hidden = false;
    phone.className = "phone";
    $("#phone-title").textContent = e.title;
    $("#phone-detail").textContent = e.detail ?? "";
    Hero.waiting("you", true);
    Hero.status("you", "Approve…", "");
    return;
  }
  Hero.waiting("you", false);
  phone.className = `phone ${e.state}`;
  $("#phone-result").innerHTML = e.state === "approved"
    ? `<div class="big-ic">${ICON.check}</div><div>Signed</div>`
    : `<div class="big-ic">${ICON.cross}</div><div>${e.state === "rejected" ? "Rejected" : "Failed"}</div>`;
  if (e.state === "rejected") toast("You said no on your phone", "bad");
  phoneTimer = setTimeout(() => {
    phone.classList.add("out");
    setTimeout(() => (phone.hidden = true), 450);
  }, 2000);
  renderPhone();
};

const onWallet = (e, replay) => {
  if (e.state === "connected") {
    if (!replay) {
      toast("Phone connected", "ok");
      Hero.flash("you", "ok");
    }
  }
  loadState();
};

// ── On MOI, and the big moments ──
const addChain = (e, replay) => {
  addLog("chain", { kind: "chain", e });
  if (replay) return;
  if (e.name === "GrantRevoked") {
    animate(async () => {
      await Hero.send("you-moi", "bad", 700);
      Hero.flash("moi", "bad", 1800);
      Hero.chip("moi", "REVOKED", "bad", 3200);
    });
    const holder = (view.state?.permissions ?? []).find((p) => p.permission_id === e.id)?.to?.[0];
    banner("bad", ICON.stop, `You switched ${holder ?? "the agent"} off`, "Orchard and Tessera will refuse its next order");
    const card = document.querySelector(`.cred[data-id="${CSS.escape(e.id ?? "")}"]`);
    if (card && !card.querySelector(".seal")) {
      card.classList.remove("live");
      card.classList.add("revoked", "shatter");
      card.insertAdjacentHTML("afterbegin", `<div class="seal">REVOKED</div>`);
      card.querySelector(".state-pill").className = "state-pill revoked";
      card.querySelector(".state-pill").textContent = "Revoked";
      card.querySelector("[data-revoke]")?.remove();
    }
    setTimeout(loadState, 600);
  }
  if (e.name === "GrantCreated") {
    animate(async () => {
      await Hero.send("you-moi", "moi", 700);
      Hero.flash("moi", "moi", 1500);
      Hero.chip("moi", "GRANTED", "ok", 2600);
    });
    banner("ok", ICON.shield, "Rules saved on MOI", "You approved them on your phone");
    setTimeout(loadState, 400);
  }
  if (e.name === "AgentRegistered") {
    animate(async () => {
      await Hero.send("you-agent", "moi", 700);
      Hero.flash("agent", "moi", 1500);
      Hero.chip("agent", "YOURS", "ok", 2600);
    });
    toast(e.text ?? "Registered as yours on MOI", "ok");
    setTimeout(loadState, 400);
  }
};

const addRun = (e, replay) => {
  addLog("calls", { kind: "run", e });
  if (e.state === "woke" && !replay) {
    toast(`Price signal: ${agentLabel(e.agent, e.agentName)}'s ${e.via === "routine" ? "routine started" : "run started"}`, "moi");
    if (e.agent === current()?.id) Hero.agent(agentLabel(e.agent, e.agentName), "Running…");
    Hero.flash("agent", "moi");
  }
};

// ── Activity log (in the drawer) ──
const addLog = (tab, item) => {
  view.log[tab].unshift(item);
  view.log[tab].length = Math.min(view.log[tab].length, 120);
  if ($("#drawer").dataset.kind === "log" && $("#drawer").classList.contains("open")) return renderLog();
  view.unread++;
  $("#activity-n").textContent = String(view.unread);
};
const CHAIN = {
  GrantCreated: ["Permission granted", ICON.shield, "grant"],
  GrantRevoked: ["Permission revoked", ICON.stop, "revoke"],
  AgentCreated: ["New agent", ICON.bot, ""],
  AgentRegistered: ["Registered as yours", ICON.bot, "ok"],
};
const SERVER = { moi: "MOI", orchard: "Orchard", tessera: "Tessera" };
const logRow = ({ kind, e }) => {
  if (kind === "chain") {
    const [label, icon, cls] = CHAIN[e.name] ?? [e.name, ICON.shield, ""];
    return `<div class="log-row ${e.id ? "click" : ""}" ${e.id ? `data-grant="${esc(e.id)}"` : ""}><div class="l-ic ${cls}">${icon}</div>
      <div><div class="l-t">${esc(label)}</div><div class="l-s">${esc(e.text ?? "")}</div><div class="l-s mono">${e.hash ? `tx ${esc(short(e.hash))}` : ""}</div></div><div class="l-time">${time(e.at)}</div></div>`;
  }
  if (kind === "call") return `<div class="log-row"><div class="l-ic ${e.ok ? "" : "revoke"}">${avatar(e.caller, "sm")}</div>
    <div><div class="l-t mono">${esc(SERVER[e.server] ?? e.server)}.${esc(e.tool)}</div><div class="l-s">${esc(e.summary)}</div></div><div class="l-time">${Math.round(e.ms ?? 0)}ms</div></div>`;
  if (kind === "run") return `<div class="log-row"><div class="l-ic warn">${ICON.bolt}</div>
    <div><div class="l-t">${esc(agentLabel(e.agent, e.agentName))} ${esc({ woke: "woke up", report: "reports", failed: "didn't wake", skipped: "wasn't started" }[e.state] ?? e.state)} · ${e.via === "local" ? "local runner" : "Claude routine"}</div><div class="l-s">${esc(e.text)}</div></div><div class="l-time">${time(e.at)}</div></div>`;
  return `<div class="log-row"><div class="l-ic warn">${ICON.tag}</div><div><div class="l-t">Market</div><div class="l-s">${esc(e.text)}</div></div><div class="l-time">${time(e.at)}</div></div>`;
};
const renderLog = () => {
  const items = view.log[view.logTab];
  $("#drawer-body").innerHTML = `
    <div class="tabs"><button data-t="chain" class="${view.logTab === "chain" ? "active" : ""}">On MOI · ${view.log.chain.length}</button><button data-t="calls" class="${view.logTab === "calls" ? "active" : ""}">Agent calls · ${view.log.calls.length}</button></div>
    ${items.length ? items.map(logRow).join("") : `<div class="log-empty">Nothing yet</div>`}`;
  $("#drawer-body").querySelectorAll("[data-t]").forEach((b) => b.addEventListener("click", () => { view.logTab = b.dataset.t; renderLog(); }));
  $("#drawer-body").querySelectorAll("[data-grant]").forEach((r) => r.addEventListener("click", () => openGrant(r.dataset.grant)));
};
$("#open-activity").addEventListener("click", () => {
  view.unread = 0;
  $("#activity-n").textContent = "";
  openDrawer("Ledger", "Every verified record", "", "log");
  renderLog();
});

// ── Drawer: a decision, a grant exactly as MOI holds it, or the log ──
const openDrawer = (kicker, title, body, kind = "detail") => {
  $("#drawer").dataset.kind = kind;
  $("#drawer-k").textContent = kicker;
  $("#drawer-title").textContent = title;
  $("#drawer-body").innerHTML = body;
  $("#drawer").classList.add("open");
  $("#drawer").setAttribute("aria-hidden", "false");
  $("#drawer-scrim").hidden = false;
};
const closeDrawer = () => {
  $("#drawer").classList.remove("open");
  $("#drawer").setAttribute("aria-hidden", "true");
  $("#drawer-scrim").hidden = true;
};
$("#drawer-close").addEventListener("click", closeDrawer);
$("#drawer-scrim").addEventListener("click", closeDrawer);
document.addEventListener("keydown", (ev) => { if (ev.key === "Escape") closeDrawer(); });

// A small tokenizer, so digits inside strings stay string-coloured.
const json = (value) => JSON.stringify(value, null, 2).replace(/("(?:\\u[a-fA-F0-9]{4}|\\[^u]|[^\\"])*")(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|[^"\d\-tfn]+|./g, (m, str, colon, lit) => {
  if (str) return colon ? `<span class="jk">${esc(str)}</span>${colon}` : `<span class="js">${esc(str)}</span>`;
  if (lit || /^-?\d/.test(m)) return `<span class="jn">${esc(m)}</span>`;
  return esc(m);
});
const when = (s) => (s ? new Date(Number(s) * 1000).toLocaleString([], { dateStyle: "medium", timeStyle: "medium" }) : "—");
const section = (title, body, extra = "") => `<div class="sec"><div class="sec-k"><span class="eyebrow">${title}</span>${extra}</div>${body}</div>`;

const openGrant = async (id) => {
  openDrawer("Permission on MOI", short(id), `<div class="log-empty">Reading MOI…</div>`);
  const r = await fetch(`/api/grant/${encodeURIComponent(id)}`).then((x) => x.json()).catch(() => ({ error: "unreachable" }));
  if (r.error) return void ($("#drawer-body").innerHTML = `<div class="log-empty">${esc(r.error)}</div>`);
  const g = r.grant;
  const expired = g.status === "active" && Number(g.expiresAt) * 1000 < Date.now();
  const state = g.status === "revoked" ? "revoked" : expired ? "expired" : "live";
  const scope = (g.scope ?? []).map((s) => `<div><span class="tag">${esc(s.resource)} · ${esc((s.actions ?? []).join(", "))}</span>${Object.entries(s.constraints ?? {}).map(([k, c]) => {
    const v = c && typeof c === "object" && "value" in c ? c.value : c;
    const text = k === "max_amount" || k === "max_total" ? rupees(v) : Array.isArray(v) ? v.map((x) => PRODUCT[x] ?? SELLER[x] ?? x).join(", ") : String(v);
    return `<span class="tag">${esc(k.replace(/_/g, " "))}: ${esc(text)}</span>`;
  }).join("")}</div>`).join("");
  $("#drawer-title").textContent = g.context || short(id);
  $("#drawer-body").innerHTML =
    `<span class="state-pill ${state}">${state.toUpperCase()}</span>`
    + section("Record", `<dl class="kv">
      <dt>Id</dt><dd class="mono">${esc(g.grantId)}</dd>
      <dt>From</dt><dd class="mono">${esc(g.grantorDid)}</dd>
      <dt>To</dt><dd class="mono">${(g.grantees ?? []).map(esc).join("<br>")}</dd>
      <dt>Scope</dt><dd>${scope}</dd>
      <dt>Created</dt><dd>${when(g.createdAt)}</dd>
      <dt>Expires</dt><dd>${when(g.expiresAt)}</dd>
      ${g.revokedAt ? `<dt>Revoked</dt><dd>${when(g.revokedAt)}</dd>` : ""}
      ${r.tx?.created ? `<dt>Grant tx</dt><dd class="mono">${esc(r.tx.created)}</dd>` : ""}
      ${r.tx?.revoked ? `<dt>Revoke tx</dt><dd class="mono">${esc(r.tx.revoked)}</dd>` : ""}
    </dl>`)
    + section("Raw grant", `<pre class="json">${json(g)}</pre>`, `<button class="copy-btn" id="copy-grant">Copy</button>`);
  const b = $("#copy-grant");
  b.onclick = () => navigator.clipboard?.writeText(JSON.stringify(g, null, 2)).then(() => (b.textContent = "Copied"), () => {});
};

const CODE = [
  `<span class="k">const</span> authority = <span class="k">await</span> registry.resolveAuthority(ref, { requireActive: <span class="k">true</span> });`,
  `<span class="k">if</span> (!authority.actorBinding.includes(agentDid)) refuse(<span class="s">"NOT_THE_HOLDER"</span>);`,
  `<span class="k">if</span> (agentRegistry.status(agent) !== <span class="s">"ACTIVE"</span>) refuse(<span class="s">"AGENT_NOT_ACTIVE"</span>);`,
  `<span class="k">if</span> (outsideScope(authority.scope, order)) refuse(<span class="s">"OUT_OF_SCOPE"</span>);`,
];
const deciding = (e) => (e.ok ? null : e.code === "NOT_THE_HOLDER" ? 1 : /^AGENT_NOT_/.test(e.code ?? "") ? 2 : e.code === "OUT_OF_SCOPE" ? 3 : e.sdk ? 0 : -1);
const legBox = (e, name) => `<div class="leg-d"><h4>${name}<span class="chip ${e ? (e.ok ? "ok" : "bad") : ""}">${e ? (e.ok ? (name === "Tessera" ? "Paid" : "Accepted") : "Blocked") : "—"}</span></h4>
  ${e ? `<ul class="checks">${e.steps.map((s) => `<li class="${s.ok ? "pass" : "fail"}" title="${esc(s.detail ?? "")}"><i>${s.ok ? "✓" : "✕"}</i>${esc(s.label)}${s.ms !== undefined ? `<em class="ms">${s.ms < 1000 ? `${s.ms} ms` : `${(s.ms / 1000).toFixed(1)} s`}</em>` : ""}</li>`).join("")}</ul>` : `<div class="l-s">Never reached</div>`}</div>`;
const openDecision = (deal) => {
  const lead = deal.shop ?? deal.pay;
  const failed = [deal.shop, deal.pay].find((x) => x && !x.ok);
  const hit = failed ? deciding(failed) : null;
  openDrawer(agentLabel(lead.agent, lead.agentName), deal.title, `
    <div class="hero-verdict ${failed ? "bad" : "ok"}"><div class="m-ic">${failed ? ICON.cross : ICON.check}</div>
      <div><b>${failed ? esc(shortWhy(failed)) : deal.pay?.ok ? "Paid" : "Accepted"} · ${rupees(lead.amount)}</b><span>${failed ? esc(cap(failed.reason)) : "Within the rules you approved"}</span></div></div>
    ${section("The shop and the payment company each checked MOI", `<div class="legs-d">${legBox(deal.shop, "Orchard")}${legBox(deal.pay, "Tessera")}</div>`)}
    ${section("js-mal-sdk", `<pre class="code">${CODE.map((line, i) => `<span class="ln ${failed ? (hit === i ? "hit-bad" : "") : "hit-ok"}">${line}</span>`).join("")}</pre>`)}
    ${section("Permission", `<dl class="kv"><dt>Id</dt><dd class="mono"><a href="#" id="see-grant">${esc(lead.ref)}</a></dd></dl>`)}`);
  $("#see-grant")?.addEventListener("click", (ev) => { ev.preventDefault(); openGrant(lead.ref); });
};

// ── Banner and toasts ──
let bannerTimer;
const banner = (kind, icon, title, sub) => {
  const b = $("#banner");
  clearTimeout(bannerTimer);
  b.hidden = true;
  void b.offsetWidth;
  b.className = `banner ${kind}`;
  b.innerHTML = `<span class="b-ic">${icon}</span><div>${esc(title)}<small>${esc(sub)}</small></div>`;
  b.hidden = false;
  bannerTimer = setTimeout(() => (b.hidden = true), 3800);
};
const toast = (text, kind = "") => {
  const t = document.createElement("div");
  t.className = `toast ${kind}`;
  t.innerHTML = `<i></i>${esc(text)}`;
  $("#toasts").prepend(t);
  setTimeout(() => t.remove(), 4100);
};

// ── Live connection ──
let source = null, retry = 0;
const liveInd = (on, text) => {
  $(".live-ind").classList.toggle("off", !on);
  $(".live-ind").title = text;
  $(".live-t").textContent = on ? "Live" : text;
};
const connect = () => {
  if (signedOut()) return;
  source = new EventSource(`/events?after=${view.lastSeq}`);
  source.onopen = () => { retry = 0; liveInd(!stateFailing, stateFailing ? "Reconnecting" : "Live"); };
  source.onmessage = (m) => {
    try { handle(JSON.parse(m.data)); } catch (error) { console.error("[mandate] event", error); }
  };
  source.onerror = async () => {
    source.close();
    source = null;
    liveInd(false, "Reconnecting");
    // A closed stream can mean the session ended: then sign in again, don't retry forever.
    const r = await fetch("/api/me", { cache: "no-store" }).catch(() => null);
    if (r?.status === 401) return sessionEnded();
    setTimeout(connect, Math.min(15_000, 1000 * 2 ** retry++));
  };
};

/** The first state is in: the placeholders give way to the real thing. */
const ready = () => {
  document.documentElement.classList.remove("loading");
  for (const el of ["#agents-bar", "#cred", "#feed", "#agent-body"]) {
    $(el).classList.add("fade-in");
    setTimeout(() => $(el).classList.remove("fade-in"), 500);
  }
  if (!view.deals.length) renderFeedEmpty();
  else $("#feed").querySelectorAll(".skel").forEach((el) => el.remove()); // orders can arrive before the first state
};
// The page is shown once its fonts are in (or after a moment), so nothing jumps as it appears.
Promise.race([document.fonts?.ready ?? Promise.resolve(), sleep(450)]).then(() => {
  document.documentElement.classList.remove("boot");
  moveThumb();
  Hero.redraw();
});

let stateTimer;
renderStats();
syncReplay();
setFlow(view.flow);
renderFeedEmpty();
// The server says whether this page is signed in: the dashboard and its live feed, or the sign-in screen.
if (signedOut()) signIn();
else {
  $("#cred").innerHTML = `<div class="skel skel-card"></div>`;
  $("#agent-body").innerHTML = `<div class="skel skel-card"></div>`;
  loadState();
  stateTimer = setInterval(loadState, 8000);
  connect();
}
