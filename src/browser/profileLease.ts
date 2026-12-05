/**
 * REQ-D022 (from REQ-U024): cc takes a master profile from the host's resource manager before it copies or changes it.
 *
 * Scheduled jobs on a host take a browser profile through the resource manager as the resource
 * `browser-profile:<profile folder>` (helm-resource-broker spec RM-04), so two jobs never use one profile at once. cc's
 * own runs (its server, a cc command typed on the host) copied a master and wrote rotated cookies back with no lease, so
 * they could use a profile a job held (RM-04.8). Now every master lock (clone, write-back, seed, sign-in) first takes that
 * resource, unless the run cc is part of already holds it (`rm-run` names its lease in HRB_LEASE_ID and that lease's
 * resources in HRB_LEASE_RESOURCES, RM-02.13); asking again would leave cc waiting behind its own lease.
 *
 * On only when HELM_BROKER_URL and HELM_BROKER_KEY are both set. When the resource manager cannot be used (no answer,
 * key refused, an error), the work goes ahead behind cc's own master lock and says so: connectors keep "fail open for
 * clients" (broker spec section 3, principle 4, and its recorded conflict) until the operator says otherwise. A denial,
 * or a wait past CC_PROFILE_LEASE_WAIT_MS (default 10 min), stops the work with an error. Nothing here logs the key.
 */
import { randomUUID } from "node:crypto";
import path from "node:path";

export const PROFILE_LEASE_JOB = "cc master profile";
export const PROFILE_LEASE_POLL_MS = 2_000;
export const PROFILE_LEASE_HEARTBEAT_MS = 30_000;
export const PROFILE_LEASE_REQUEST_MS = 3_000;
export const DEFAULT_PROFILE_LEASE_WAIT_MS = 600_000;

/** The resource name jobs use for a profile folder: `browser-profile:<folder name>`. */
export function profileResource(master: string): string {
  return `browser-profile:${path.basename(path.resolve(master))}`;
}

/** What the run cc is part of already holds: "held" (its lease names this resource), "other" (it does not), or "unknown" (a lease that does not say its resources). */
export function ownRunHolds(name: string, e: NodeJS.ProcessEnv = process.env): "held" | "other" | "unknown" | "none" {
  const id = (e.HRB_LEASE_ID ?? "").trim();
  if (!id) return "none";
  const raw = e.HRB_LEASE_RESOURCES;
  if (raw === undefined || raw.trim() === "") return "unknown";
  try {
    const list = JSON.parse(raw) as unknown;
    if (!Array.isArray(list) || !list.every((x) => typeof x === "string")) return "unknown";
    return (list as string[]).includes(name) ? "held" : "other";
  } catch { return "unknown"; }
}

export interface ProfileLease {
  /** False when no lease was taken (off, held by the own run, or the resource manager could not be used). */
  readonly brokered: boolean;
  readonly id?: string;
  /** Give the lease back. Never throws; safe to call twice. */
  release(): Promise<void>;
}

export interface ProfileLeaseOptions {
  env?: NodeJS.ProcessEnv;
  fetch?: typeof fetch;
  log?: (m: string) => void;
  waitMs?: number;
  pollMs?: number;
  heartbeatMs?: number;
}

const NONE: ProfileLease = { brokered: false, release: async () => {} };
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const defaultLog = (m: string) => console.error(`[cc] ${m}`);
const WAITING = new Set(["queued", "needs_decision", "awaiting_operator_permission"]);

interface View { lease_id?: unknown; state?: unknown; reason?: unknown }
type Answer = { status: number; view?: View } | { error: string };

function netReason(e: unknown): string {
  const cause = (e as { cause?: { code?: unknown } })?.cause;
  if (cause && typeof cause.code === "string" && /^[A-Z_]+$/.test(cause.code)) return cause.code;
  const code = (e as { code?: unknown })?.code;
  return typeof code === "string" && /^[A-Z_]+$/.test(code) ? code : "network error";
}

async function call(f: typeof fetch, url: string, key: string, method: string, p: string, body?: unknown): Promise<Answer> {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), PROFILE_LEASE_REQUEST_MS);
  try {
    const headers: Record<string, string> = { "x-api-key": key };
    if (body !== undefined) headers["content-type"] = "application/json";
    const r = await f(`${url}${p}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: ac.signal });
    let view: View | undefined;
    try { const j = (await r.json()) as unknown; if (j && typeof j === "object" && !Array.isArray(j)) view = j as View; } catch { /* no body */ }
    return { status: r.status, view };
  } catch (e) {
    return { error: ac.signal.aborted ? `no answer within ${PROFILE_LEASE_REQUEST_MS / 1000} s` : netReason(e) };
  } finally { clearTimeout(t); }
}

function unusable(a: Answer): string | undefined {
  if ("error" in a) return a.error;
  if (a.status === 401 || a.status === 403) return `key refused, HTTP ${a.status}`;
  if (a.status < 200 || a.status > 299) return `HTTP ${a.status}`;
  if (!a.view || typeof a.view.state !== "string") return "unreadable answer";
  return undefined;
}

/** For a heartbeat or a release only the status matters. */
function failed(a: Answer): string | undefined {
  if ("error" in a) return a.error;
  if (a.status === 404) return undefined;
  return a.status < 200 || a.status > 299 ? `HTTP ${a.status}` : undefined;
}

const reasonOf = (v: View | undefined) => (typeof v?.reason === "string" && v.reason.trim() ? v.reason.trim().slice(0, 300) : "no reason given");

/** Take `browser-profile:<master folder>` from the host's resource manager (REQ-D022). */
export async function takeProfileLease(master: string, o: ProfileLeaseOptions = {}): Promise<ProfileLease> {
  const env = o.env ?? process.env;
  const url = (env.HELM_BROKER_URL ?? "").trim().replace(/\/+$/, ""), key = (env.HELM_BROKER_KEY ?? "").trim();
  if (!url || !key) return NONE;
  const log = o.log ?? defaultLog;
  const name = profileResource(master);
  const own = ownRunHolds(name, env);
  if (own === "held") return NONE;
  if (own === "unknown") { log(`profile lease: ${name} not asked for: this run's lease does not say which resources it holds (HRB_LEASE_RESOURCES)`); return NONE; }
  const f = o.fetch ?? globalThis.fetch;
  const unbrokered = (why: string) => { log(`profile lease: ${name} unbrokered (${why}); cc's own master lock still applies`); return NONE; };

  const first = await call(f, url, key, "POST", "/v1/leases", { job: PROFILE_LEASE_JOB, class: "normal", resources: [name], pid: process.pid, request_key: randomUUID() });
  const bad = unusable(first);
  if (bad) return unbrokered(bad);
  let v = (first as { view: View }).view;
  if (typeof v.lease_id !== "string" || !v.lease_id) return unbrokered("unreadable answer");
  const id = v.lease_id;
  const leasePath = `/v1/leases/${encodeURIComponent(id)}`;
  const giveBack = async () => {
    const why = failed(await call(f, url, key, "DELETE", leasePath));
    if (why) log(`profile lease: release of ${name} failed (${why})`);
  };

  const waitMs = o.waitMs ?? (Number(env.CC_PROFILE_LEASE_WAIT_MS) || DEFAULT_PROFILE_LEASE_WAIT_MS);
  const deadline = Date.now() + waitMs;
  let said = false;
  for (;;) {
    const state = v.state as string;
    if (state === "granted") break;
    if (state === "denied") throw new Error(`profile lease: the host's resource manager denied ${name} (${reasonOf(v)})`);
    if (!WAITING.has(state)) return unbrokered(`lease ${state} while waiting`);
    if (!said) { said = true; log(`profile lease: ${name} is held by another job; waiting for the host's resource manager`); }
    await sleep(o.pollMs ?? PROFILE_LEASE_POLL_MS);
    if (Date.now() >= deadline) {
      await giveBack();
      throw new Error(`profile lease: ${name} still held by another job after ${Math.round(waitMs / 1000)} s; the request was given up. Retry later, or raise CC_PROFILE_LEASE_WAIT_MS.`);
    }
    const a = await call(f, url, key, "GET", leasePath);
    if ("status" in a && a.status === 404) return unbrokered("lease gone while waiting, HTTP 404");
    const why = unusable(a);
    if (why) return unbrokered(why);
    v = (a as { view: View }).view;
  }

  let released = false, beating = false;
  const timer = setInterval(() => {
    if (beating || released) return;
    beating = true;
    void call(f, url, key, "POST", `${leasePath}/heartbeat`, {}).then((a) => {
      if (released) return;
      if ("status" in a && a.status === 404) { clearInterval(timer); log(`profile lease: heartbeat found the lease on ${name} gone (HTTP 404)`); return; }
      const why = failed(a);
      if (why) log(`profile lease: heartbeat for ${name} failed (${why})`);
    }).finally(() => { beating = false; });
  }, o.heartbeatMs ?? PROFILE_LEASE_HEARTBEAT_MS);
  (timer as { unref?: () => void }).unref?.();

  return {
    id, brokered: true,
    async release() {
      if (released) return;
      released = true;
      clearInterval(timer);
      try { await giveBack(); } catch (e) { log(`profile lease: release of ${name} failed (${netReason(e)})`); }
    },
  };
}
