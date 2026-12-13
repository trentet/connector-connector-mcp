/**
 * REQ-D021: the host resource broker's browser lease (docs/SPEC.md section 13; contract B1 to B9 of
 * browser-lease-design-2026-12-01.md). Before cc starts a Chrome it asks the broker on its host for a lease, so one
 * host-wide queue orders every browser start on the host, cc's and other connectors' alike. The broker must never become a single point of
 * failure: when it cannot be reached or refuses the key, the open goes ahead on cc's own admission gate and says so.
 * Nothing here logs the key or a request body (B9).
 */

export const LEASE_JOB = "cc browser session";
/** cc has no measured per-session memory figure; this is the 1.5 GB its own admission gate already requires free (SPEC s9). */
export const LEASE_RAM_MB = 1536;
export const HEARTBEAT_MS = 30_000;
export const POLL_MS = 5_000;
export const REQUEST_TIMEOUT_MS = 3_000;
export const DEFAULT_LEASE_WAIT_MS = 600_000;

export type LeaseSettings = { on: true; url: string; key: string } | { on: false; missing?: "HELM_BROKER_URL" | "HELM_BROKER_KEY" };

/** B1: on only when both HELM_BROKER_URL and HELM_BROKER_KEY are set (an empty value counts as unset). */
export function leaseSettings(e: NodeJS.ProcessEnv = process.env): LeaseSettings {
  const url = (e.HELM_BROKER_URL ?? "").trim(), key = (e.HELM_BROKER_KEY ?? "").trim();
  if (url && key) return { on: true, url: url.replace(/\/+$/, ""), key };
  if (!url && !key) return { on: false };
  return { on: false, missing: url ? "HELM_BROKER_KEY" : "HELM_BROKER_URL" };
}

const defaultLog = (m: string) => console.error(`[cc] ${m}`);

/** Only the broker's origin is ever printed: never a path, query or user info. */
function brokerOrigin(url: string): string {
  try { return new URL(url).origin; } catch { return "(unparsable HELM_BROKER_URL)"; }
}

let announced = false;
/** B1: one line per process saying whether browser starts are brokered. */
export function announceLeaseMode(log: (m: string) => void = defaultLog, e: NodeJS.ProcessEnv = process.env): void {
  if (announced) return;
  announced = true;
  const s = leaseSettings(e);
  log(s.on ? `browser lease: on (broker ${brokerOrigin(s.url)})` : s.missing ? `browser lease: off (${s.missing} is not set)` : "browser lease: off");
}
/** Tests only: forget that the line was written. */
export function resetLeaseAnnouncement(): void { announced = false; }

export interface LeaseDeps {
  fetch: typeof fetch;
  log: (m: string) => void;
  /** Called on the first grant; default: release every held lease at SIGINT/SIGTERM (B6). */
  installShutdown: () => void;
}

export interface BrowserLease {
  readonly id?: string;
  /** False when the lease is off or the broker could not be used: the open rests on cc's own gate alone. */
  readonly brokered: boolean;
  /** B6: delete the lease. Never throws; a failure is logged. Safe to call twice. */
  release(): Promise<void>;
}

interface LeaseView { lease_id?: unknown; state?: unknown; reason?: unknown; queue_position?: unknown }
type Answer = { status: number; view?: LeaseView } | { error: string };

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Why a fetch failed, as a code only (a network error's message can carry the address and more). */
function netReason(e: unknown): string {
  const cause = (e as { cause?: { code?: unknown } })?.cause;
  if (cause && typeof cause.code === "string" && /^[A-Z_]+$/.test(cause.code)) return cause.code;
  const code = (e as { code?: unknown })?.code;
  if (typeof code === "string" && /^[A-Z_]+$/.test(code)) return code;
  return "network error";
}

async function call(d: LeaseDeps, s: { url: string; key: string }, method: string, pathName: string, body?: unknown): Promise<Answer> {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), REQUEST_TIMEOUT_MS);
  try {
    const headers: Record<string, string> = { "x-api-key": s.key };
    if (body !== undefined) headers["content-type"] = "application/json";
    const r = await d.fetch(`${s.url}${pathName}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal: ac.signal });
    let view: LeaseView | undefined;
    try { const j = (await r.json()) as unknown; if (j && typeof j === "object" && !Array.isArray(j)) view = j as LeaseView; } catch { /* no or unreadable body */ }
    return { status: r.status, view };
  } catch (e) {
    return { error: ac.signal.aborted ? `no answer within ${REQUEST_TIMEOUT_MS / 1000} s` : netReason(e) };
  } finally { clearTimeout(t); }
}

/** B7: why an answer means the broker cannot be used, or undefined when it is a usable 2xx lease view. */
function unusable(a: Answer): string | undefined {
  if ("error" in a) return a.error;
  if (a.status === 401 || a.status === 403) return `key refused, HTTP ${a.status}`;
  if (a.status < 200 || a.status > 299) return `HTTP ${a.status}`;
  if (!a.view || typeof a.view.state !== "string") return "unreadable answer";
  return undefined;
}

const reasonOf = (v: LeaseView | undefined) => (typeof v?.reason === "string" && v.reason.trim() ? v.reason.trim().slice(0, 300) : "no reason given");

const held = new Set<BrowserLease>();
/** Leases this process holds right now (granted and not yet released). */
export const heldLeaseCount = () => held.size;

/** B6 at shutdown: release every held lease (each call bounded to REQUEST_TIMEOUT_MS). Never throws. */
export async function releaseAllBrowserLeases(): Promise<void> {
  await Promise.all([...held].map((l) => l.release()));
}

const installedOn = new WeakSet<object>();
/** Release every held lease on SIGINT/SIGTERM, then exit 130/143. Installed once per target, and only once a lease is held. */
export function installShutdownRelease(target: Pick<NodeJS.Process, "once"> = process, exit: (code: number) => void = (c) => process.exit(c)): void {
  if (installedOn.has(target)) return;
  installedOn.add(target);
  for (const [sig, code] of [["SIGINT", 130], ["SIGTERM", 143]] as const) target.once(sig, () => { void releaseAllBrowserLeases().finally(() => exit(code)); });
}

const NOT_BROKERED: BrowserLease = { brokered: false, release: async () => {} };

/**
 * B2-B8: ask the broker for this browser's lease. Resolves with a brokered lease when granted, with an unbrokered one when
 * the lease is off or the broker cannot be used (B7, logged), and rejects when the broker denies it or keeps it queued past
 * the wait limit (CC_LEASE_WAIT_MS, default 10 min). A granted lease is kept alive every 30 s until released.
 */
export async function takeBrowserLease(opts: { env?: NodeJS.ProcessEnv; deps?: Partial<LeaseDeps>; waitMs?: number } = {}): Promise<BrowserLease> {
  const env = opts.env ?? process.env;
  const s = leaseSettings(env);
  if (!s.on) return NOT_BROKERED;
  const d: LeaseDeps = { fetch: globalThis.fetch, log: defaultLog, installShutdown: () => installShutdownRelease(), ...opts.deps };
  const unbrokered = (why: string) => { d.log(`browser lease: unbrokered (${why})`); return NOT_BROKERED; };

  const first = await call(d, s, "POST", "/v1/leases", { job: LEASE_JOB, class: "normal", needs: { vram_mb: 0, ram_mb: LEASE_RAM_MB } });
  const bad = unusable(first);
  if (bad) return unbrokered(bad);
  let v = (first as { view: LeaseView }).view;
  if (typeof v.lease_id !== "string" || !v.lease_id) return unbrokered("unreadable answer");
  const id = v.lease_id;
  const path = `/v1/leases/${encodeURIComponent(id)}`;

  const waitMs = opts.waitMs ?? (Number(env.CC_LEASE_WAIT_MS) || DEFAULT_LEASE_WAIT_MS);
  const deadline = Date.now() + waitMs;
  let said = "";
  for (;;) {
    const state = v.state as string;
    if (state === "granted") break;
    if (state === "denied") throw new Error(`browser lease: the host's resource broker denied this browser (${reasonOf(v)})`);
    if (state !== "queued" && state !== "needs_decision") return unbrokered(`lease ${state} while waiting`);
    // B3: a pending decision is the operator's to answer; cc only waits.
    const say = state === "queued"
      ? `browser lease: queued at the host's resource broker${typeof v.queue_position === "number" ? ` (position ${v.queue_position})` : ""}; waiting`
      : "browser lease: the host's resource broker is asking the operator a question; waiting (cc does not answer it)";
    if (say !== said) { said = say; d.log(say); }
    await sleep(POLL_MS);
    if (Date.now() >= deadline) {
      const del = await call(d, s, "DELETE", path);
      const why = unusable(del);
      if (why && !("status" in del && del.status === 404)) d.log(`browser lease: release failed (${why})`);
      throw new Error(`browser lease: still queued at the host's resource broker after ${Math.round(waitMs / 1000)} s; the lease was given up. Retry later, or raise CC_LEASE_WAIT_MS.`);
    }
    const a = await call(d, s, "GET", path);
    if ("status" in a && a.status === 404) return unbrokered("lease gone while waiting, HTTP 404");
    const why = unusable(a);
    if (why) return unbrokered(why);
    v = (a as { view: LeaseView }).view;
  }

  // Granted: heartbeat every 30 s (B5) until released (B6); a 404 is logged once and stops the heartbeat only (B8).
  let released = false, beating = false;
  const timer = setInterval(() => {
    if (beating || released) return;
    beating = true;
    void call(d, s, "POST", `${path}/heartbeat`).then((a) => {
      if (released) return;
      if ("status" in a && a.status === 404) { clearInterval(timer); d.log("browser lease: heartbeat found the lease gone (HTTP 404); the browser keeps running"); return; }
      const why = unusable(a);
      if (why) d.log(`browser lease: heartbeat failed (${why})`);
    }).finally(() => { beating = false; });
  }, HEARTBEAT_MS);
  (timer as { unref?: () => void }).unref?.();

  const lease: BrowserLease = {
    id, brokered: true,
    async release() {
      if (released) return;
      released = true;
      clearInterval(timer);
      held.delete(lease);
      try {
        const a = await call(d, s, "DELETE", path);
        const why = unusable(a);
        if (why && !("status" in a && a.status === 404)) d.log(`browser lease: release failed (${why})`);
      } catch (e) { d.log(`browser lease: release failed (${netReason(e)})`); }
    },
  };
  held.add(lease);
  d.installShutdown();
  return lease;
}
