// @reqs ACCT-001 ACCT-002 ACCT-C04 ACCT-C11 ACCT-C17
/**
 * Read-only check of the owner's account authorization registry (kept by Vault service): one vault item per service,
 * `account-authorization/<service>`, whose username is the account the owner typed on Vault service's own single-use
 * form, signed with Vault service's host key. This module never writes anything. It reads the items from bw serve
 * (the same local API as src/vaultClient.ts) and verifies each signature with the public key Vault service serves at
 * GET /account-authorization/public-key. An entry that is missing its signature, does not verify, or has a
 * second entry for the same service is "tampered", which every caller treats as a hard refusal.
 * ACCT-C17 (Vault service per-caller authorization): a calling account can have its own entry, `account-authorization/<service>#<caller>`,
 * signed with the caller (v3). A lookup for a caller takes that entry first (scope "caller"); with none, the
 * service-wide entry (scope "service"). A tampered caller entry is a refusal, never a fall-through.
 */
import { createPublicKey, verify as edVerify } from "node:crypto";

export const PREFIX = "account-authorization/";

/** ACCT-C17: which entry answered: the calling account's own, or the service-wide one. */
export type LookupScope = "caller" | "service";
export type Lookup = (
  | { status: "authorized"; service: string; account: string; /** ACCT-C11: how the owner said the account signs in (signed). */ signInMethod: string; credentialId?: string }
  /** ACCT-C11: an older entry signed without a sign-in method: refused for any sign-in or fill, never guessed. */
  | { status: "incomplete"; service: string; account: string; reason: string }
  | { status: "none"; service: string }
  | { status: "tampered"; service: string; reason: string }
  | { status: "unavailable"; service: string; reason: string }
) & { scope?: LookupScope; caller?: string };

export interface RegistryItem {
  id?: string;
  name: string;
  notes?: string | null;
  login?: { username?: string | null } | null;
}

export interface RegistrySource {
  listItems(): Promise<RegistryItem[]>;
  publicKeyPem(): Promise<string>;
}

const ISSUED_RE = /(?:^|\n)issued_at=(\S+)/;
const SIG_RE = /(?:^|\n)auth_sig=([A-Za-z0-9_-]+)/;
const SVC_RE = /(?:^|\n)service=(\S+)/;
const METHOD_RE = /(?:^|\n)sign_in_method=(\S+)/;
const CALLER_LINE_RE = /(?:^|\n)caller=(\S+)/;
const CALLER_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
/** ACCT-C17: the registry label of a service's entry, or of one caller's own entry for it. */
export const labelFor = (service: string, caller?: string) => PREFIX + service + (caller ? `#${caller}` : "");
export const normCaller = (c: string | null | undefined): string | undefined => {
  const v = String(c ?? "").trim().toLowerCase();
  return CALLER_RE.test(v) ? v : undefined;
};
/** ACCT-C11: the sign-in methods Vault service records (the same values the identity readers report). */
export const SIGN_IN_METHODS = ["email", "username", "google", "x", "apple", "github", "sso", "phone", "cursor", "android"] as const;

export const normService = (s: string) => String(s ?? "").trim().toLowerCase().replace(/^www\./, "");
export const normAccount = (a: string | null | undefined) => String(a ?? "").trim().toLowerCase();

// v2 signs the sign-in method too (Vault service's signed registry rule); v1 entries carry none; v3 (ACCT-C17) the caller.
const payload = (service: string, account: string, issuedAt: string, method?: string, caller?: string, credentialId?: string) =>
  Buffer.from(credentialId ? JSON.stringify(["account-authorization-v4",service,caller || "",account,method,issuedAt,credentialId]) : caller
    ? `account-authorization-v3|${service}|${caller}|${account}|${method}|${issuedAt}`
    : method ? `account-authorization-v2|${service}|${account}|${method}|${issuedAt}` : `account-authorization-v1|${service}|${account}|${issuedAt}`, "utf8");

/** Verifies one registry item for `service` (already normalized); ACCT-C17: `caller` is the caller its label names. */
export function verifyEntry(service: string, item: RegistryItem, publicKeyPem: string, caller?: string): Lookup {
  const notes = String(item.notes ?? "").replace(/\r\n/g, "\n");
  const issued = ISSUED_RE.exec(notes)?.[1];
  const sig = SIG_RE.exec(notes)?.[1];
  const svc = SVC_RE.exec(notes)?.[1];
  const method = METHOD_RE.exec(notes)?.[1];
  const signedCaller = CALLER_LINE_RE.exec(notes)?.[1];
  const credentialId = /(?:^|\n)credential_id=([^\s]+)/.exec(notes)?.[1];
  const account = normAccount(item.login?.username);
  if (!issued || !sig || svc !== service || !account) {
    return { status: "tampered", service, reason: "entry is missing its owner-form signature" };
  }
  if (signedCaller !== caller) return { status: "tampered", service, reason: "entry is for another caller than its label names" };
  if (caller && method === undefined) return { status: "tampered", service, reason: "a caller's entry must record its sign-in method" };
  if (method !== undefined && !(SIGN_IN_METHODS as readonly string[]).includes(method)) return { status: "tampered", service, reason: "entry names an unknown sign-in method" };
  let ok = false;
  try {
    ok = edVerify(null, payload(service, account, issued, method, caller, credentialId), createPublicKey(publicKeyPem), Buffer.from(sig, "base64url"));
  } catch {
    ok = false;
  }
  if (!ok) return { status: "tampered", service, reason: "signature does not match the entry" };
  if (!method) return { status: "incomplete", service, account, reason: "the entry records no sign-in method; the owner must enter it again" };
  return { status: "authorized", service, account, signInMethod: method, ...(credentialId ? {credentialId} : {}) };
}

/**
 * The owner-named account for a service, or none / tampered / unavailable. Never throws.
 * ACCT-C17: with `callerIn` (the calling account, src/callerIdentity.ts), that caller's own entry decides when it
 * exists (scope caller); with none, the service-wide entry (scope service). A caller id that is not well-formed
 * reads no caller entry.
 */
export async function lookupAccount(serviceIn: string, src: RegistrySource = defaultRegistrySource(), callerIn?: string): Promise<Lookup> {
  const service = normService(serviceIn);
  const caller = normCaller(callerIn);
  let all: RegistryItem[];
  try {
    all = await src.listItems();
  } catch (err) {
    return { status: "unavailable", service, reason: `vault not reachable: ${err instanceof Error ? err.message : String(err)}` };
  }
  const one = async (c?: string): Promise<Lookup> => {
    const items = all.filter((i) => String(i.name ?? "").trim().toLowerCase() === labelFor(service, c));
    if (items.length === 0) return { status: "none", service };
    if (items.length > 1) return { status: "tampered", service, reason: `${items.length} entries for one ${c ? "caller and " : ""}service` };
    let pem: string;
    try {
      pem = await src.publicKeyPem();
    } catch (err) {
      return { status: "unavailable", service, reason: `registry key not reachable: ${err instanceof Error ? err.message : String(err)}` };
    }
    const result = verifyEntry(service, items[0]!, pem, c);
    if (result.status === "authorized" && result.credentialId) {
      const linked = all.filter(i => i.id === result.credentialId && !i.name.toLowerCase().startsWith(PREFIX));
      if (linked.length !== 1 || normAccount(linked[0]?.login?.username) !== result.account) return {status:"tampered",service,reason:"linked credential missing or account differs"};
    }
    return result;
  };
  if (caller) {
    const own = await one(caller);
    if (own.status !== "none") return { ...own, scope: "caller", caller };
    const wide = await one();
    return wide.status === "none" ? { ...wide, caller } : { ...wide, scope: "service", caller };
  }
  return one();
}

export function defaultRegistrySource(): RegistrySource {
  const bw = process.env.BW_SERVE_URL || "http://127.0.0.1:8087";
  const vaultMcp = process.env.VAULT_MCP_URL || "http://127.0.0.1:3000";
  return {
    async listItems() {
      const res = await fetch(`${bw}/list/object/items`);
      const body = (await res.json().catch(() => null)) as { success?: boolean; data?: { data?: RegistryItem[] } } | null;
      if (!res.ok || body?.success === false) throw new Error(`bw serve returned HTTP ${res.status}`);
      return body?.data?.data ?? [];
    },
    async publicKeyPem() {
      const res = await fetch(`${vaultMcp}/account-authorization/public-key`);
      if (!res.ok) throw new Error(`Vault service returned HTTP ${res.status}`);
      return await res.text();
    },
  };
}
