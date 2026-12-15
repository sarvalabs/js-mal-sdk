/** Minimal, dependency-free HTML for the two auth-server pages a browser sees. */

function esc(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const STYLE =
  "margin:0;min-height:100vh;display:grid;place-items:center;padding:24px;background:#faf6f1;" +
  "font-family:Outfit,ui-sans-serif,system-ui,-apple-system,sans-serif;color:#2a241e;line-height:1.5";
const CARD = "width:min(460px,100%);padding:32px;border-radius:26px;background:#fffdfa;box-shadow:0 30px 60px -30px rgba(80,50,20,.35);border:1px solid #f0e7dd";
const LOGO = `<div style="width:44px;height:44px;border-radius:13px;display:grid;place-items:center;background:linear-gradient(160deg,#f68d45,#d9601a);margin-bottom:18px"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6z"/><path d="M8.5 12l2.5 2.5 4.5-5"/></svg></div>`;

export function renderErrorPage(title: string, detail: string): string {
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title></head>
<body style="${STYLE}"><main style="${CARD}">${LOGO}
<h1 style="font-size:22px;font-weight:600;margin:0 0 8px;color:#1c1712">${esc(title)}</h1>
<p style="margin:0;color:#8c8278">${esc(detail)}</p>
</main></body></html>`;
}

/** What each scope lets the app do, in the user's terms. */
const SCOPE_MEANING: Record<string, string> = {
  mal: "Create and use your AI agents, propose permissions for you to approve on your phone, and show your history.",
};

export function renderConsentPage(opts: {
  clientName: string;
  scopes: string[];
  /** Origin the browser is sent back to on approval; the one thing a phishing clone cannot fake. */
  redirectOrigin: string;
  formAction: string;
  hidden: Record<string, string>;
}): string {
  const hiddenInputs = Object.entries(opts.hidden)
    .map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`)
    .join("\n");
  const scopeList = opts.scopes
    .map((s) => `<li style="margin:6px 0">${esc(SCOPE_MEANING[s] ?? s)}</li>`)
    .join("");

  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Connect ${esc(opts.clientName)} to the MOI Authority Layer</title></head>
<body style="${STYLE}"><main style="${CARD}">${LOGO}
<div style="font-size:13px;color:#8c8278">MOI Authority Layer</div>
<h1 style="font-size:24px;font-weight:600;margin:2px 0 12px;color:#1c1712;letter-spacing:-.01em">${esc(opts.clientName)} wants to connect</h1>
<p style="margin:0 0 10px">It will be able to:</p>
<ul style="margin:0 0 14px;padding-left:20px">${scopeList}</ul>
<p style="margin:0 0 10px;color:#8c8278;font-size:14px">There's no account or password. Your wallet is your identity: you connect it in the chat next, and your phone signs every permission and every revoke. Nothing here gives anyone your key.</p>
<p style="margin:0;color:#8c8278;font-size:14px">After you approve, you go back to <strong style="color:#1c1712">${esc(opts.redirectOrigin)}</strong>. If that isn't the app you're using, deny.</p>
<form method="post" action="${esc(opts.formAction)}" style="display:flex;gap:10px;margin-top:22px">
${hiddenInputs}
<button type="submit" name="decision" value="approve" style="flex:1;height:46px;border:0;border-radius:14px;background:#1c1712;color:#fff;font:inherit;font-weight:500;cursor:pointer">Approve</button>
<button type="submit" name="decision" value="deny" style="flex:1;height:46px;border:0;border-radius:14px;background:#ece4db;color:#1c1712;font:inherit;cursor:pointer">Deny</button>
</form>
</main></body></html>`;
}
