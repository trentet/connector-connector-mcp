// @reqs REQ-D033
/**
 * REQ-D033 (owner's ASK-3 answer, 2026-12-16 04:50:28 UTC: build the hub route): a client install (HELM_ROLE=client,
 * REQ-D027) has no bw serve of its own. It reads the vault entries it is allowed through the hub's POST /host/items
 * (vault-mcp ACCT-V14), signing each request with this host's own Ed25519 key (HELM_HOST_KEY_FILE, a file the host
 * kit keeps on this host, not a secret Connector Connector holds or generates). The hub sends only the labels its
 * registry lists for HELM_HOST_LABEL. A client never writes the vault: every write is refused here, before any call.
 * Nothing in this module logs or returns a value to a tool result.
 */
import { createPrivateKey, randomBytes, sign } from "node:crypto";
import fs from "node:fs";

/** One entry as the hub returns it (vault-mcp readItemForHost). */
export interface HostItem {
  label: string;
  username: string | null;
  password: string | null;
  totp: string | null;
  uris: string[];
  sign_in_method: string | null;
  notes: string | null;
}

export const isClient = (env: NodeJS.ProcessEnv = process.env) => String(env.HELM_ROLE ?? "").trim().toLowerCase() === "client";

export class ClientWriteError extends Error {
  constructor(what: string) {
    super(`a client install does not write the vault (${what}); the hub keeps it`);
    this.name = "ClientWriteError";
  }
}

export interface HostVaultConfig { url: string; host: string; keyFile: string }

/** The client's settings, or a plain error naming the one that is missing. */
export function hostVaultConfig(env: NodeJS.ProcessEnv = process.env): HostVaultConfig {
  const url = String(env.VAULT_MCP_URL ?? "").trim().replace(/\/+$/, "");
  const host = String(env.HELM_HOST_LABEL ?? "").trim().toLowerCase();
  const keyFile = String(env.HELM_HOST_KEY_FILE ?? "").trim();
  if (!/^https:\/\//.test(url) && !/^http:\/\/127\.0\.0\.1(:\d+)?$/.test(url)) throw new Error("VAULT_MCP_URL must be the hub's https address");
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/.test(host)) throw new Error("HELM_HOST_LABEL must name this host as the hub's registry does");
  if (!keyFile) throw new Error("HELM_HOST_KEY_FILE must name this host's key file");
  return { url, host, keyFile };
}

/** The exact body bytes and their signature, as the hub checks them. */
export function signedRequest(cfg: Pick<HostVaultConfig, "host">, keyPem: string, labels?: string[], now = new Date()): { body: string; sig: string } {
  const body = JSON.stringify({ host: cfg.host, ts: now.toISOString(), nonce: randomBytes(24).toString("base64url"), ...(labels ? { labels } : {}) });
  const key = createPrivateKey(keyPem);
  if (key.asymmetricKeyType !== "ed25519") throw new Error("this host's key is not an Ed25519 key");
  return { body, sig: sign(null, Buffer.from(body, "utf8"), key).toString("base64url") };
}

type Fetch = typeof fetch;

/** Every entry this host may read (labels omitted), or just the named ones. A label the hub has no entry for is left out. */
export async function readHostItems(labels?: string[], env: NodeJS.ProcessEnv = process.env, doFetch: Fetch = fetch): Promise<HostItem[]> {
  const cfg = hostVaultConfig(env);
  const keyPem = fs.readFileSync(cfg.keyFile, "utf8");
  const { body, sig } = signedRequest(cfg, keyPem, labels);
  const res = await doFetch(`${cfg.url}/host/items`, { method: "POST", headers: { "Content-Type": "application/json", "X-Helm-Host-Sig": sig }, body });
  const data = (await res.json().catch(() => null)) as { items?: HostItem[]; error?: string; message?: string } | null;
  if (!res.ok) throw new Error(`the hub's vault answered HTTP ${res.status}${data?.error ? ` (${data.error})` : ""}`);
  return Array.isArray(data?.items) ? data!.items : [];
}

/** One entry by its exact label; refused when the hub returns more than one. */
export async function readHostItem(label: string, env: NodeJS.ProcessEnv = process.env, doFetch: Fetch = fetch): Promise<HostItem | undefined> {
  let items: HostItem[];
  try {
    items = await readHostItems([label], env, doFetch);
  } catch (e) {
    // A label outside this host's list is "not here" to the caller, the same as a label the vault has no entry for.
    if (e instanceof Error && /\(not_allowed\)/.test(e.message)) return undefined;
    throw e;
  }
  const same = items.filter((i) => i.label === label);
  if (same.length > 1) throw new Error(`vault label "${label}" is ambiguous (${same.length} entries)`);
  return same[0];
}
