// Staff sign-in and the account menu, for Orchard's and Tessera's own apps. Styled
// by the host app's variables. Sign-in is with MOI Wallet: scan the QR, approve the
// sign-in on the phone. On success the page reloads with its session.
//
//   AdminLogin.show({ base: "/api/v1/auth", brand: "Orchard", product: "Merchant Center", mark: "<svg…>" })
//   AdminLogin.account(el, { account, base })

window.AdminLogin = (() => {
  const short = (a) => (a && a.length > 20 ? `${a.slice(0, 8)}…${a.slice(-6)}` : a ?? "");
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  const css = `
    .al { position: fixed; inset: 0; z-index: 60; display: grid; place-items: center; padding: 24px 16px; background: var(--page, #f4f4f2); overflow-y: auto; }
    .al-card { width: min(400px, 100%); padding: 36px 32px 28px; border-radius: 24px; background: var(--surface, #fff); box-shadow: 0 1px 2px rgba(0,0,0,.04), 0 30px 70px -30px rgba(0,0,0,.28); color: var(--text, #222); }
    .al-brand { display: flex; align-items: center; justify-content: center; gap: 10px; margin-bottom: 26px; }
    .al-brand .al-mark { display: inline-grid; place-items: center; width: 36px; height: 36px; }
    .al-brand .al-mark svg { width: 36px; height: 36px; display: block; }
    .al-brand b { font-size: 20px; letter-spacing: -.02em; color: var(--ink, #111); }
    .al-brand .al-product { font-size: 14px; color: var(--muted, #777); padding-left: 10px; border-left: 1px solid var(--line, #e2e2dc); }
    .al-card h2 { margin: 0 0 6px; font-size: 24px; letter-spacing: -.02em; color: var(--ink, #111); text-align: center; }
    .al-card > p { margin: 0 0 24px; color: var(--muted, #777); font-size: 14.5px; text-align: center; }
    .al-qr { width: 220px; margin: 0 auto 18px; padding: 12px; border-radius: 18px; background: #fff; border: 1px solid var(--line, #e2e2dc); }
    .al-qr img { display: block; width: 100%; height: auto; }
    .al-steps { display: grid; gap: 8px; margin: 0 0 6px; padding: 0; list-style: none; font-size: 14px; color: var(--text, #222); }
    .al-steps li { display: flex; gap: 10px; align-items: flex-start; }
    .al-steps b { flex: none; width: 22px; height: 22px; border-radius: 50%; display: grid; place-items: center; background: rgba(0,0,0,.06); color: var(--ink, #111); font-size: 12px; }
    .al-wait { display: flex; align-items: center; justify-content: center; gap: 10px; color: var(--muted, #777); font-size: 14px; margin: 8px 0 14px; text-align: center; }
    .al-wait .al-spin { border-color: rgba(0,0,0,.15); border-top-color: var(--ink, #111); flex: none; }
    .al-btn.al-soft { background: none; color: var(--ink, #111); border: 1px solid var(--line, #e2e2dc); }
    .al-btn.al-mobile { display: none; text-decoration: none; }
    @media (pointer: coarse) { .al-btn.al-mobile { display: inline-flex; } }
    .al-btn { width: 100%; height: 46px; border: 0; border-radius: 12px; background: var(--ink, #111); color: #fff; font: inherit; font-weight: 600; cursor: pointer; display: inline-flex; gap: 10px; align-items: center; justify-content: center; margin-top: 8px; transition: opacity .15s; }
    .al-btn:hover { opacity: .92; }
    .al-btn:disabled { opacity: .7; cursor: default; }
    .al-spin { width: 16px; height: 16px; border-radius: 50%; border: 2px solid rgba(255,255,255,.35); border-top-color: #fff; animation: alr .7s linear infinite; }
    @keyframes alr { to { transform: rotate(360deg); } }
    .al-err { padding: 11px 14px; border-radius: 12px; background: #fdecea; color: #b42318; font-size: 14px; margin-bottom: 14px; }
    .al-note { margin-top: 18px; font-size: 12.5px; color: var(--muted, #777); text-align: center; }
    .acct { position: relative; }
    .acct-btn { width: 40px; height: 40px; padding: 0; border-radius: 50%; border: 1px solid var(--line, #e2e2dc); background: var(--surface, #fff); color: var(--ink, #111); display: grid; place-items: center; cursor: pointer; transition: box-shadow .15s, border-color .15s; }
    .acct-btn svg { width: 20px; height: 20px; }
    .acct:hover .acct-btn, .acct.open .acct-btn, .acct-btn:focus-visible { border-color: var(--ink, #111); box-shadow: 0 0 0 3px rgba(0,0,0,.06); outline: none; }
    /* The menu sits flush under the icon (its top padding bridges the gap), so moving onto it keeps it open. */
    .acct-menu { position: absolute; right: 0; top: 100%; z-index: 40; padding-top: 8px; display: none; }
    .acct:hover .acct-menu, .acct.open .acct-menu { display: block; }
    .acct-panel { min-width: 240px; padding: 6px; border-radius: 14px; background: var(--surface, #fff); border: 1px solid var(--line, #e2e2dc); box-shadow: 0 18px 40px -18px rgba(0,0,0,.3); }
    .acct-menu .acct-who { padding: 10px 12px 12px; border-bottom: 1px solid var(--line, #e2e2dc); margin-bottom: 6px; }
    .acct-menu .acct-who span { display: block; font-size: 12px; color: var(--muted, #777); }
    .acct-menu .acct-who b { display: block; font-size: 14px; color: var(--ink, #111); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .acct-menu button { width: 100%; text-align: left; padding: 10px 12px; border: 0; border-radius: 10px; background: none; color: var(--ink, #111); font: inherit; font-size: 14px; cursor: pointer; }
    .acct-menu button:hover { background: rgba(0,0,0,.05); }`;
  const style = () => {
    if (!document.getElementById("al-style")) document.head.insertAdjacentHTML("beforeend", `<style id="al-style">${css}</style>`);
  };

  /** The staff sign-in screen. `mark` is the company's logo, as trusted inline SVG from its own app. */
  const show = ({ base, brand, product, mark = "" }) => {
    style();
    if (document.querySelector(".al")) return;
    const root = document.createElement("div");
    root.className = "al";
    root.innerHTML = `<div class="al-card">
      <div class="al-brand"><span class="al-mark" aria-hidden="true">${mark}</span><b>${esc(brand)}</b>${product ? `<span class="al-product">${esc(product)}</span>` : ""}</div>
      <h2>Sign in</h2><p>Use your ${esc(brand)} work account.</p>
      <div class="al-err" hidden role="alert"></div>
      <div class="al-body"></div>
      <div class="al-note">Access is limited to authorized ${esc(brand)} staff.</div>
    </div>`;
    document.body.append(root);
    const err = root.querySelector(".al-err");
    const body = root.querySelector(".al-body");
    const key = `${brand.toLowerCase()}-admin-account`;
    const remembered = () => { try { return localStorage.getItem(key) ?? undefined; } catch { return undefined; } };
    let run = 0;

    const failed = (why) => {
      err.textContent = why.charAt(0).toUpperCase() + why.slice(1).replace(/([^.])$/, "$1.");
      err.hidden = false;
      body.innerHTML = `<button class="al-btn" type="button">Try again</button>`;
      body.querySelector("button").addEventListener("click", () => start());
    };
    const waiting = (text) => {
      body.innerHTML = `<div class="al-wait"><span class="al-spin"></span>${esc(text)}</div>`;
    };

    const start = async (remember) => {
      const mine = ++run;
      err.hidden = true;
      waiting("Starting…");
      const r = await fetch(`${base}/start`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ remember }) })
        .then((x) => x.json(), () => ({ error: "Couldn't reach the server. Check your connection and try again." }));
      if (mine !== run) return;
      if (r.error || !r.login) return failed(r.error ?? "The sign-in didn't start.");
      if (r.mode === "tap") {
        waiting("Check your phone: approve the sign-in in MOI Wallet.");
        body.insertAdjacentHTML("beforeend", `<button class="al-btn al-soft" type="button">Use another wallet</button>`);
        body.querySelector("button").addEventListener("click", () => start());
      } else {
        body.innerHTML = `<div class="al-qr"><img alt="QR code to scan with MOI Wallet" src="${base}/qr.svg?uri=${encodeURIComponent(r.uri)}"></div>
          <ol class="al-steps"><li><b>1</b>Open MOI Wallet and scan this code.</li><li><b>2</b>Approve the connection, then the sign-in. It's a signature, not a transaction.</li></ol>
          <a class="al-btn al-mobile" href="${esc(r.uri)}">Open in MOI Wallet</a>`;
      }
      for (;;) {
        await sleep(1500);
        if (mine !== run) return; // a newer sign-in took over
        const st = await fetch(`${base}/status?login=${encodeURIComponent(r.login)}`, { cache: "no-store" }).then((x) => x.json(), () => null);
        if (mine !== run) return;
        if (!st) continue;
        if (st.state === "sign" && !body.querySelector(".al-wait")) waiting("Connected. Approve the sign-in on your phone.");
        if (st.state === "failed") return failed(st.error ?? "The sign-in didn't go through.");
        if (st.state === "done") {
          try { localStorage.setItem(key, st.account); } catch {}
          waiting("Signing in");
          return location.reload();
        }
      }
    };

    const known = remembered();
    if (known) {
      body.innerHTML = `<button class="al-btn" type="button" id="al-again">Sign in as ${esc(short(known))}</button><button class="al-btn al-soft" type="button" id="al-new">Use another wallet</button>`;
      body.querySelector("#al-again").addEventListener("click", () => start(known));
      body.querySelector("#al-new").addEventListener("click", () => start());
    } else start();
  };

  const signOut = async (base) => { await fetch(`${base}/logout`, { method: "POST" }).catch(() => {}); location.reload(); };

  /** The signed-in account in the header: a profile icon; hover (or tap) shows the wallet account and Sign out. */
  const account = (el, { account, base }) => {
    style();
    const wrap = document.createElement("span");
    wrap.className = "acct";
    wrap.innerHTML = `<button type="button" class="acct-btn" aria-haspopup="menu" aria-expanded="false" aria-label="Account: ${esc(account)}">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 3.6-7 8-7s8 3 8 7"/></svg></button>
      <div class="acct-menu" role="menu"><div class="acct-panel"><div class="acct-who"><span>Signed in as</span><b title="${esc(account)}">${esc(short(account))}</b></div><button type="button" role="menuitem" class="acct-out">Sign out</button></div></div>`;
    el.replaceWith(wrap);
    wrap.id = "account";
    const btn = wrap.querySelector(".acct-btn");
    const toggle = (open = !wrap.classList.contains("open")) => { wrap.classList.toggle("open", open); btn.setAttribute("aria-expanded", String(open)); };
    btn.addEventListener("click", (ev) => { ev.stopPropagation(); toggle(); });
    wrap.querySelector(".acct-out").addEventListener("click", () => signOut(base));
    document.addEventListener("click", (ev) => { if (!wrap.contains(ev.target)) toggle(false); });
    document.addEventListener("keydown", (ev) => { if (ev.key === "Escape") toggle(false); });
  };

  return { show, signOut, account };
})();
