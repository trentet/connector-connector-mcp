// Read-only: prints the SHAPE of claude.ai's session record for one session id (key paths and types; values only for
// status, bucket, state, time, title and kind keys, cut to 80 characters). GET under /v1/code/ only. For cc sessions (#125).
// Usage (from the deploy folder): node tools/probe/claude-session-shape-probe.mjs <account id> <session id>
import { loadAccounts, pickAccount, accountMaster } from "../../dist/core/accounts.js";
import { openSession, masterDir } from "../../dist/browser/chrome.js";
const [acctId, sid] = process.argv.slice(2);
if (!acctId || !/^(?:cse|session)_[0-9A-Za-z]{10,}$/.test(sid ?? "")) { console.error("usage: <account id> <session id>"); process.exit(2); }
const acc = pickAccount(loadAccounts(), acctId, process.env, "explicit");
const s = await openSession({ master: accountMaster(acc, masterDir()) });
s.touched?.add("claude");
const SHOW = /status|bucket|state|_at$|title|kind|origin|type|active|category|detail|needs/i;
const walk = (v, p, out, depth = 0) => {
  if (depth > 5) return;
  if (Array.isArray(v)) { out.push(`${p} array(${v.length})`); if (v.length) walk(v[0], `${p}[0]`, out, depth + 1); return; }
  if (v && typeof v === "object") { for (const [k, x] of Object.entries(v)) walk(x, p ? `${p}.${k}` : k, out, depth + 1); return; }
  const last = p.split(".").pop();
  out.push(`${p} ${typeof v}${typeof v === "string" && SHOW.test(last) ? " = " + JSON.stringify(v.slice(0, 80)) : typeof v !== "string" && SHOW.test(last) ? " = " + JSON.stringify(v) : ""}`);
};
try {
  let headers = null;
  s.page.on("request", (r) => { try { const u = new URL(r.url()); if (u.hostname === "claude.ai" && u.pathname.startsWith("/v1/code/") && r.method() === "GET" && !headers) headers = r.headers(); } catch {} });
  await s.page.goto("https://claude.ai/code", { waitUntil: "domcontentloaded", timeout: 60000 });
  for (let i = 0; i < 40 && !headers; i++) await new Promise((r) => setTimeout(r, 500));
  const H = {}; for (const [k, v] of Object.entries(headers ?? {})) if (/^(anthropic-|x-)/i.test(k) && !/cookie|authorization|token|key/i.test(k)) H[k] = v;
  console.log("headers kept: " + Object.keys(H).join(", "));
  const id = sid.replace(/^cse_/, "session_");
  for (const url of [`https://claude.ai/v1/code/sessions/${id}`, "https://claude.ai/v1/code/sessions?limit=1"]) {
    const r = await s.page.evaluate(async ([u, h]) => { const x = await fetch(u, { method: "GET", headers: h, credentials: "include" }); return { status: x.status, text: await x.text() }; }, [url, H]);
    console.log(`== GET ${new URL(url).pathname} -> ${r.status}`);
    let j; try { j = JSON.parse(r.text); } catch { console.log("not JSON"); continue; }
    const out = []; walk(j, "", out); for (const l of out.slice(0, 120)) console.log(l);
  }
} finally { await s.close().catch(() => {}); }
