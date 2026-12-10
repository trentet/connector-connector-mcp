// @reqs REQ-D025
import fs from "node:fs";
import path from "node:path";
import { PROBE_ENDPOINT, PROBE_TIMEOUT_MS } from "./googleProbe.js";
import type { Alert } from "./signinHealth.js";

/**
 * REQ-D025: email a raised sign-in alert through the Gmail API, with a mail sign-in of its own (a secretsDir holding
 * credentials.json and a token.json with the gmail.send scope), named in a config file {to, secretsDir}. The mail sign-in
 * must not be any connector's own, so the email does not die with the sign-in it reports. Returns the one line to print:
 * "alert email sent", "ALERT email not sent (<fixed reason>)", or "" when no alert is raised. Never returns or prints a
 * token, secret, client id, the recipient address or anything Google answered.
 */
export const GMAIL_SEND = "https://gmail.googleapis.com/gmail/v1/users/me/messages/send";

export interface AlertMailOptions {
  configPath?: string;
  /** Every connector's googleOAuth.secretsDir from the registry (as written, %VAR% expanded by this function). */
  connectorDirs: string[];
  host: string;
  readFile?: (p: string) => string | undefined;
  fetchFn?: typeof fetch;
}

const notSent = (why: string) => `ALERT email not sent (${why})`;
const expand = (p: string) => p.replace(/%([^%]+)%/g, (m, v: string) => process.env[v] ?? m);
const norm = (p: string) => path.posix.normalize(expand(p).replace(/\\/g, "/")).replace(/\/+$/, "").toLowerCase();
const readOr = (p: string): string | undefined => { try { return fs.readFileSync(p, "utf8"); } catch { return undefined; } };

export function buildAlertMessage(a: Alert, to: string, host: string): string {
  const n = a.file.connectors.length;
  const subject = n > 0 ? `Google sign-in alert: ${n} sign-in${n === 1 ? " needs" : "s need"} attention` : "Google sign-in alert: the renewal run failed";
  const body = [
    `Machine: ${host}`,
    `Raised at: ${a.file.raisedAt}`,
    "",
    ...a.lines.filter((l) => l.startsWith("ALERT")),
    "",
    "Sent by cc reauth --status (connector-connector-mcp).",
  ].join("\r\n");
  return [`To: ${to}`, `Subject: ${subject}`, "MIME-Version: 1.0", "Content-Type: text/plain; charset=utf-8", "", body].join("\r\n");
}

export async function sendAlertMail(a: Alert, o: AlertMailOptions): Promise<string> {
  if (!a.raised) return "";
  if (!o.configPath) return notSent("no alert-mail config");
  const read = o.readFile ?? readOr;
  let to: string, secretsDir: string;
  try {
    const c = JSON.parse(read(o.configPath) ?? "null") as { to?: unknown; secretsDir?: unknown } | null;
    if (typeof c?.to !== "string" || !c.to.includes("@") || typeof c.secretsDir !== "string" || !c.secretsDir) return notSent("alert-mail config unreadable");
    to = c.to; secretsDir = c.secretsDir;
  } catch { return notSent("alert-mail config unreadable"); }
  if (o.connectorDirs.some((d) => norm(d) === norm(secretsDir))) return notSent("the mail sign-in is a connector's own sign-in");

  const dir = expand(secretsDir);
  let clientId: string | undefined, clientSecret: string | undefined, refreshToken: string | undefined;
  try {
    const c = JSON.parse(read(path.join(dir, "credentials.json")) ?? "null") as { installed?: { client_id?: unknown; client_secret?: unknown } } | null;
    const k = JSON.parse(read(path.join(dir, "token.json")) ?? "null") as { refresh_token?: unknown } | null;
    if (typeof c?.installed?.client_id === "string") clientId = c.installed.client_id;
    if (typeof c?.installed?.client_secret === "string") clientSecret = c.installed.client_secret;
    if (typeof k?.refresh_token === "string") refreshToken = k.refresh_token;
  } catch { /* missing below */ }
  if (!clientId || !clientSecret || !refreshToken) return notSent("mail sign-in missing");

  const f = o.fetchFn ?? fetch;
  let access: string;
  try {
    const r = await f(PROBE_ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken }).toString(),
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    const b = (await r.json().catch(() => ({}))) as { access_token?: unknown };
    if (r.status >= 500) return notSent("Google not reached");
    if (!r.ok || typeof b.access_token !== "string" || !b.access_token) return notSent("mail sign-in refused");
    access = b.access_token;
  } catch { return notSent("Google not reached"); }

  try {
    const raw = Buffer.from(buildAlertMessage(a, to, o.host), "utf8").toString("base64url");
    const r = await f(GMAIL_SEND, {
      method: "POST",
      headers: { authorization: `Bearer ${access}`, "content-type": "application/json" },
      body: JSON.stringify({ raw }),
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
    await r.arrayBuffer().catch(() => undefined);
    if (r.status >= 500) return notSent("Google not reached");
    return r.ok ? "alert email sent" : notSent("send not accepted");
  } catch { return notSent("Google not reached"); }
}
