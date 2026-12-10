// @reqs REQ-D024
import type { Transport } from "./transport.js";

/**
 * REQ-D024: ask Google itself whether a connector's sign-in still works, so a dead sign-in is reported however recent its renewal
 * record looks. One refresh-token request to Google's token endpoint, with the client id and secret of credentials.json and the
 * refresh token of token.json, read over the connector's own transport. Nothing Google returns is kept, written or returned: only
 * the kind of answer leaves this function, never a token, secret, client id or Google's error text.
 */
export type GoogleAnswer = "accepted" | "refused" | "not-reached" | "no-token";

export const PROBE_ENDPOINT = "https://oauth2.googleapis.com/token";
export const PROBE_TIMEOUT_MS = 30_000;

export async function probeGoogle(t: Transport, dir: string, fetchFn: typeof fetch = fetch): Promise<GoogleAnswer> {
  let clientId: string | undefined, clientSecret: string | undefined, refreshToken: string | undefined;
  try {
    const c = JSON.parse((await t.readFile(t.join(dir, "credentials.json"))) ?? "null") as { installed?: { client_id?: unknown; client_secret?: unknown } } | null;
    const k = JSON.parse((await t.readFile(t.join(dir, "token.json"))) ?? "null") as { refresh_token?: unknown } | null;
    if (typeof c?.installed?.client_id === "string") clientId = c.installed.client_id;
    if (typeof c?.installed?.client_secret === "string") clientSecret = c.installed.client_secret;
    if (typeof k?.refresh_token === "string") refreshToken = k.refresh_token;
  } catch { /* unreadable: no-token below */ }
  if (!clientId || !clientSecret || !refreshToken) return "no-token";
  let r: Response;
  try {
    r = await fetchFn(PROBE_ENDPOINT, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "refresh_token", client_id: clientId, client_secret: clientSecret, refresh_token: refreshToken }).toString(),
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
    });
  } catch { return "not-reached"; }
  const body = (await r.json().catch(() => ({}))) as { access_token?: unknown; error?: unknown };
  if (r.ok) return typeof body.access_token === "string" && body.access_token ? "accepted" : "not-reached";
  if (r.status >= 500) return "not-reached";
  return typeof body.error === "string" || (r.status >= 400 && r.status < 500) ? "refused" : "not-reached";
}
