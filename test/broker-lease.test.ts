// @reqs REQ-D021
// REQ-D021 (from REQ-U023): cc takes the host resource broker's browser lease before every Chrome start
// (browser-lease-design-2026-12-01.md, contract B1 to B9). The client is driven with an injected fetch and fake timers;
// the wiring through acquireLane and openSession runs against an in-process HTTP fake broker.
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  HEARTBEAT_MS, LEASE_JOB, LEASE_RAM_MB, POLL_MS, REQUEST_TIMEOUT_MS,
  announceLeaseMode, heldLeaseCount, installShutdownRelease, leaseSettings, releaseAllBrowserLeases, resetLeaseAnnouncement, takeBrowserLease,
} from "../src/browser/brokerLease.js";
import { acquireLane } from "../src/browser/lanes.js";
import { openSession } from "../src/browser/chrome.js";

const URL_ = "http://127.0.0.1:8795";
const KEY = "k3y-SECRET-0123456789abcdef-never-logged";
const ON = { HELM_BROKER_URL: URL_, HELM_BROKER_KEY: KEY } as NodeJS.ProcessEnv;

interface Call { method: string; path: string; key?: string; body?: unknown }
type Answer = { status: number; body?: unknown } | "refused" | "silent";

/** A fake broker as an injected fetch: `answer` decides each call's answer; every call is recorded. */
function fakeFetch(answer: (c: Call, n: number) => Answer) {
  const calls: Call[] = [];
  const fetch = (async (input: string | URL, init: RequestInit = {}) => {
    const u = new URL(String(input));
    const headers = (init.headers ?? {}) as Record<string, string>;
    const c: Call = { method: init.method ?? "GET", path: u.pathname, key: headers["x-api-key"], body: init.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(c);
    const a = answer(c, calls.length);
    if (a === "refused") throw Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error(`connect ECONNREFUSED 127.0.0.1:8795 ${KEY}`), { code: "ECONNREFUSED" }) });
    if (a === "silent") return new Promise<Response>((_, rej) => init.signal?.addEventListener("abort", () => rej(new DOMException("This operation was aborted", "AbortError"))));
    return new Response(a.body === undefined ? "" : JSON.stringify(a.body), { status: a.status, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  return { fetch, calls };
}
const view = (state: string, extra: Record<string, unknown> = {}) => ({ status: 200, body: { lease_id: "L1", state, client: "cc", job: LEASE_JOB, class: "normal", needs: { vram_mb: 0, ram_mb: LEASE_RAM_MB }, ...extra } });
const logs: string[] = [];
const log = (m: string) => { logs.push(m); };
const noop = () => {};

beforeEach(() => { logs.length = 0; resetLeaseAnnouncement(); });
afterEach(async () => { vi.useRealTimers(); vi.restoreAllMocks(); await releaseAllBrowserLeases(); });

describe("REQ-D021 broker lease client (B1-B9)", () => {
  it("TC-D021-01 settings unset: no broker call, the lease is off and said once", async () => {
    const f = fakeFetch(() => view("granted"));
    for (const env of [{}, { HELM_BROKER_URL: "", HELM_BROKER_KEY: "" }] as NodeJS.ProcessEnv[]) {
      expect(leaseSettings(env).on).toBe(false);
      const lease = await takeBrowserLease({ env, deps: { fetch: f.fetch, log, installShutdown: noop } });
      expect(lease.brokered).toBe(false);
      await lease.release();
    }
    expect(f.calls).toEqual([]);
    announceLeaseMode(log, {});
    announceLeaseMode(log, {});
    expect(logs).toEqual(["browser lease: off"]);
    // Half the settings is off too, and the line names what is missing (never the key itself).
    resetLeaseAnnouncement(); logs.length = 0;
    announceLeaseMode(log, { HELM_BROKER_KEY: KEY });
    expect(logs).toEqual(["browser lease: off (HELM_BROKER_URL is not set)"]);
    resetLeaseAnnouncement(); logs.length = 0;
    announceLeaseMode(log, { HELM_BROKER_URL: "http://user:pw@127.0.0.1:8795/x?y=1" });
    expect(logs).toEqual(["browser lease: off (HELM_BROKER_KEY is not set)"]);
    resetLeaseAnnouncement(); logs.length = 0;
    announceLeaseMode(log, { HELM_BROKER_URL: "http://user:pw@127.0.0.1:8795/x?y=1", HELM_BROKER_KEY: KEY });
    expect(logs).toEqual(["browser lease: on (broker http://127.0.0.1:8795)"]);
  });

  it("TC-D021-03 granted: one POST with the key header and the browser body", async () => {
    vi.useFakeTimers();
    const f = fakeFetch(() => view("granted"));
    const lease = await takeBrowserLease({ env: ON, deps: { fetch: f.fetch, log, installShutdown: noop } });
    expect(lease.brokered).toBe(true);
    expect(lease.id).toBe("L1");
    expect(f.calls).toEqual([{ method: "POST", path: "/v1/leases", key: KEY, body: { job: "cc browser session", class: "normal", needs: { vram_mb: 0, ram_mb: 1536 } } }]);
    expect(LEASE_RAM_MB).toBe(1536);
    await lease.release();
    expect(f.calls.at(-1)).toMatchObject({ method: "DELETE", path: "/v1/leases/L1", key: KEY });
  });

  it("TC-D021-04 queued, then needs_decision, then granted: polls and never answers a decision", async () => {
    vi.useFakeTimers();
    const f = fakeFetch((c, n) => c.method === "POST" && c.path === "/v1/leases" ? view("queued", { queue_position: 2 }) : n < 4 ? view("queued", { queue_position: 1 }) : n < 6 ? view("needs_decision", { decision: { id: "D1" }, message: "Forge is running. Answer with one of: stop_now; wait." }) : view("granted"));
    const p = takeBrowserLease({ env: ON, deps: { fetch: f.fetch, log, installShutdown: noop } });
    let done = false; void p.then(() => { done = true; });
    await vi.advanceTimersByTimeAsync(POLL_MS * 3);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(POLL_MS * 3);
    const lease = await p;
    expect(lease.brokered).toBe(true);
    const gets = f.calls.filter((c) => c.method === "GET");
    expect(gets.length).toBe(5);
    expect(gets.every((c) => c.path === "/v1/leases/L1" && c.key === KEY)).toBe(true);
    expect(f.calls.some((c) => c.path.startsWith("/v1/decisions"))).toBe(false);
    expect(logs.some((l) => l.includes("browser lease: queued"))).toBe(true);
    await lease.release();
  });

  it("TC-D021-05 denied fails the open with the broker's reason, at once or while waiting", async () => {
    vi.useFakeTimers();
    const now = fakeFetch(() => ({ status: 200, body: { lease_id: "L1", state: "denied", reason: "needs more than this host has" } }));
    await expect(takeBrowserLease({ env: ON, deps: { fetch: now.fetch, log, installShutdown: noop } })).rejects.toThrow("browser lease: the host's resource broker denied this browser (needs more than this host has)");
    const later = fakeFetch((c) => c.method === "POST" ? view("queued") : view("denied", { reason: "operator said no" }));
    const p = takeBrowserLease({ env: ON, deps: { fetch: later.fetch, log, installShutdown: noop } });
    const caught = p.catch((e: Error) => e);
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect(String(await caught)).toContain("denied this browser (operator said no)");
    expect(heldLeaseCount()).toBe(0);
  });

  it("TC-D021-06 a wait past the limit deletes the lease and fails", async () => {
    vi.useFakeTimers();
    const f = fakeFetch((c) => c.method === "DELETE" ? view("cancelled") : view("queued", { queue_position: 1 }));
    const p = takeBrowserLease({ env: ON, waitMs: 60_000, deps: { fetch: f.fetch, log, installShutdown: noop } });
    const caught = p.catch((e: Error) => e);
    await vi.advanceTimersByTimeAsync(65_000);
    expect(String(await caught)).toContain("browser lease: still queued at the host's resource broker after 60 s");
    expect(f.calls.at(-1)).toMatchObject({ method: "DELETE", path: "/v1/leases/L1" });
    // CC_LEASE_WAIT_MS sets the default limit.
    const g = fakeFetch((c) => c.method === "DELETE" ? view("cancelled") : view("queued"));
    const q = takeBrowserLease({ env: { ...ON, CC_LEASE_WAIT_MS: "10000" }, deps: { fetch: g.fetch, log, installShutdown: noop } }).catch((e: Error) => e);
    await vi.advanceTimersByTimeAsync(15_000);
    expect(String(await q)).toContain("after 10 s");
  });

  it("TC-D021-07 refused, silent, 5xx, 401 and 403 brokers fall back to cc's own gate and log unbrokered", async () => {
    vi.useFakeTimers();
    const cases: [Answer, string][] = [
      ["refused", "browser lease: unbrokered (ECONNREFUSED)"],
      ["silent", `browser lease: unbrokered (no answer within ${REQUEST_TIMEOUT_MS / 1000} s)`],
      [{ status: 503, body: { error: "down" } }, "browser lease: unbrokered (HTTP 503)"],
      [{ status: 401, body: { error: "unknown key" } }, "browser lease: unbrokered (key refused, HTTP 401)"],
      [{ status: 403, body: { error: "client cc may ask for at most class pleasure" } }, "browser lease: unbrokered (key refused, HTTP 403)"],
    ];
    for (const [a, line] of cases) {
      logs.length = 0;
      const f = fakeFetch(() => a);
      const p = takeBrowserLease({ env: ON, deps: { fetch: f.fetch, log, installShutdown: noop } });
      await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS + 100);
      const lease = await p;
      expect(lease.brokered).toBe(false);
      expect(logs).toEqual([line]);
      await lease.release();
      expect(f.calls.length).toBe(1); // nothing more is asked of a broker that is down, and nothing is released
    }
    // A broker that goes away while the lease is queued ends the wait unbrokered too.
    logs.length = 0;
    const mid = fakeFetch((c) => c.method === "POST" ? view("queued") : "refused");
    const p = takeBrowserLease({ env: ON, deps: { fetch: mid.fetch, log, installShutdown: noop } });
    await vi.advanceTimersByTimeAsync(POLL_MS);
    expect((await p).brokered).toBe(false);
    expect(logs.at(-1)).toBe("browser lease: unbrokered (ECONNREFUSED)");
  });

  it("TC-D021-08 heartbeat every 30 s on a fake clock, none after release", async () => {
    vi.useFakeTimers();
    const f = fakeFetch(() => view("granted"));
    const lease = await takeBrowserLease({ env: ON, deps: { fetch: f.fetch, log, installShutdown: noop } });
    const beats = () => f.calls.filter((c) => c.method === "POST" && c.path === "/v1/leases/L1/heartbeat");
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS - 1);
    expect(beats().length).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(beats().length).toBe(1);
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS * 2);
    expect(beats().length).toBe(3);
    expect(beats().every((c) => c.key === KEY)).toBe(true);
    await lease.release();
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS * 3);
    expect(beats().length).toBe(3);
    // A heartbeat that cannot reach the broker is logged and the heartbeat keeps going.
    logs.length = 0;
    const flaky = fakeFetch((c, n) => c.path.endsWith("/heartbeat") && n === 2 ? { status: 502 } : view("granted"));
    const l2 = await takeBrowserLease({ env: ON, deps: { fetch: flaky.fetch, log, installShutdown: noop } });
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS * 2);
    expect(logs).toEqual(["browser lease: heartbeat failed (HTTP 502)"]);
    expect(flaky.calls.filter((c) => c.path.endsWith("/heartbeat")).length).toBe(2);
    await l2.release();
  });

  it("TC-D021-09 lane release deletes the lease, and a failed release is logged not thrown", async () => {
    vi.useFakeTimers();
    const f = fakeFetch(() => view("granted"));
    const lease = await takeBrowserLease({ env: ON, deps: { fetch: f.fetch, log, installShutdown: noop } });
    expect(heldLeaseCount()).toBe(1);
    await lease.release();
    await lease.release(); // idempotent
    expect(f.calls.filter((c) => c.method === "DELETE").length).toBe(1);
    expect(heldLeaseCount()).toBe(0);
    const bad = fakeFetch((c) => c.method === "DELETE" ? "refused" : view("granted"));
    const l2 = await takeBrowserLease({ env: ON, deps: { fetch: bad.fetch, log, installShutdown: noop } });
    await expect(l2.release()).resolves.toBeUndefined();
    expect(logs).toEqual(["browser lease: release failed (ECONNREFUSED)"]);
  });

  it("TC-D021-11 shutdown releases every held lease, then exits", async () => {
    const f = fakeFetch((c) => c.method === "POST" ? { status: 200, body: { lease_id: `L${f.calls.length}`, state: "granted" } } : view("released"));
    const a = await takeBrowserLease({ env: ON, deps: { fetch: f.fetch, log, installShutdown: noop } });
    const b = await takeBrowserLease({ env: ON, deps: { fetch: f.fetch, log, installShutdown: noop } });
    expect(heldLeaseCount()).toBe(2);
    const handlers = new Map<string, () => void>();
    const target = { once: (sig: string, fn: () => void) => { handlers.set(sig, fn); return target; } };
    const exits: number[] = [];
    let exited!: () => void;
    const gone = new Promise<void>((r) => { exited = r; });
    installShutdownRelease(target as unknown as NodeJS.Process, (code) => { exits.push(code); exited(); });
    installShutdownRelease(target as unknown as NodeJS.Process, () => { throw new Error("installed twice"); });
    expect([...handlers.keys()].sort()).toEqual(["SIGINT", "SIGTERM"]);
    handlers.get("SIGTERM")!();
    await gone;
    expect(exits).toEqual([143]);
    expect(f.calls.filter((c) => c.method === "DELETE").map((c) => c.path).sort()).toEqual([`/v1/leases/${a.id}`, `/v1/leases/${b.id}`].sort());
    expect(heldLeaseCount()).toBe(0);
  });

  it("TC-D021-12 a heartbeat answered 404 is logged once and nothing is stopped", async () => {
    vi.useFakeTimers();
    const f = fakeFetch((c) => c.path.endsWith("/heartbeat") ? { status: 404, body: { error: "no such lease" } } : view("granted"));
    const lease = await takeBrowserLease({ env: ON, deps: { fetch: f.fetch, log, installShutdown: noop } });
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS * 4);
    expect(logs).toEqual(["browser lease: heartbeat found the lease gone (HTTP 404); the browser keeps running"]);
    expect(f.calls.filter((c) => c.path.endsWith("/heartbeat")).length).toBe(1); // the heartbeat stops; the browser is untouched
    expect(f.calls.some((c) => c.method === "DELETE")).toBe(false);
    await expect(lease.release()).resolves.toBeUndefined();
  });

  it("TC-D021-13 the key and the request body appear in no log line or error", async () => {
    vi.useFakeTimers();
    const seen: string[] = [];
    const errSpy = vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => { seen.push(a.map(String).join(" ")); });
    const logSpy = vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => { seen.push(a.map(String).join(" ")); });
    const scenarios: ((c: Call, n: number) => Answer)[] = [
      () => "refused",
      () => ({ status: 401, body: { error: "unknown key" } }),
      () => ({ status: 500 }),
      () => ({ status: 200, body: "not json at all" }),
      (c) => c.method === "POST" && c.path === "/v1/leases" ? view("granted") : c.method === "DELETE" ? "refused" : { status: 404 },
      () => view("denied", { reason: "no" }),
    ];
    for (const s of scenarios) {
      const f = fakeFetch(s);
      // The default log (console.error) is used here on purpose: what reaches the real output is what is checked.
      const p = takeBrowserLease({ env: ON, deps: { fetch: f.fetch, installShutdown: noop } }).then(async (l) => { await vi.advanceTimersByTimeAsync(HEARTBEAT_MS * 2); await l.release(); }, (e: Error) => { seen.push(e.message, String(e.stack)); });
      await vi.advanceTimersByTimeAsync(REQUEST_TIMEOUT_MS + 100);
      await p;
    }
    announceLeaseMode(undefined, ON);
    expect(errSpy).toHaveBeenCalled();
    expect(seen.length).toBeGreaterThan(5);
    for (const line of seen) {
      expect(line).not.toContain(KEY);
      expect(line).not.toContain("ram_mb");
      expect(line).not.toContain(LEASE_JOB);
    }
    logSpy.mockRestore(); errSpy.mockRestore();
  });
});

/** An in-process HTTP fake broker that records every call. */
async function httpBroker(answer: (c: Call) => { status: number; body: unknown }, onPost?: () => void) {
  const calls: Call[] = [];
  const server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", (d) => { raw += d; });
    req.on("end", () => {
      const c: Call = { method: req.method ?? "", path: req.url ?? "", key: req.headers["x-api-key"] as string | undefined, body: raw ? JSON.parse(raw) : undefined };
      calls.push(c);
      if (c.method === "POST" && c.path === "/v1/leases") onPost?.();
      const a = answer(c);
      res.writeHead(a.status, { "content-type": "application/json" });
      res.end(JSON.stringify(a.body));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { calls, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => new Promise<void>((r) => server.close(() => r())) };
}

describe("REQ-D021 wiring: acquireLane and openSession", () => {
  const envKeys = ["HELM_BROKER_URL", "HELM_BROKER_KEY", "CC_LANES_DIR", "CC_LANE_PORT_BASE", "CC_MAX_CONCURRENCY", "CC_ADMIT", "CC_CHROME_PATH", "CC_BROWSER_MASTER", "CC_CACHE_DIR", "CC_CHROME_DESKTOP", "CC_CHROME_EXTRA_ARGS"];
  const saved: Record<string, string | undefined> = {};
  const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));
  let lanes = "";
  beforeEach(() => {
    for (const k of envKeys) saved[k] = process.env[k];
    lanes = tmp("cc-lease-lanes-");
    Object.assign(process.env, { CC_LANES_DIR: lanes, CC_LANE_PORT_BASE: String(9700 + Math.floor(Math.random() * 200)), CC_MAX_CONCURRENCY: "2", CC_ADMIT: "off" });
    delete process.env.CC_CHROME_DESKTOP;
  });
  const signalListeners = { SIGINT: [] as NodeJS.SignalsListener[], SIGTERM: [] as NodeJS.SignalsListener[] };
  beforeEach(() => { for (const sig of ["SIGINT", "SIGTERM"] as const) signalListeners[sig] = process.listeners(sig); });
  afterEach(() => {
    for (const k of envKeys) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
    // A granted lease installs cc's shutdown release on this test process; take it off again.
    for (const sig of ["SIGINT", "SIGTERM"] as const) for (const l of process.listeners(sig)) if (!signalListeners[sig].includes(l)) process.off(sig, l);
  });

  it("TC-D021-02 settings unset: acquireLane gives a lane and calls no broker", async () => {
    process.env.HELM_BROKER_URL = ""; process.env.HELM_BROKER_KEY = "";
    const spy = vi.spyOn(globalThis, "fetch");
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const lane = await acquireLane({ waitMs: 2000 });
    expect(lane.port).toBeGreaterThan(0);
    lane.release();
    expect(spy.mock.calls.filter((c) => String(c[0]).includes("/v1/leases"))).toEqual([]);
    expect(err.mock.calls.map((c) => c.join(" ")).filter((l) => l.includes("browser lease:"))).toEqual(["[cc] browser lease: off"]);
  });

  it("TC-D021-14 through acquireLane against an HTTP fake broker: lease before admission, deleted on release", async () => {
    const admittedAtPost: (boolean | undefined)[] = [];
    const b = await httpBroker((c) => ({ status: 200, body: { lease_id: "H1", state: c.method === "DELETE" ? "released" : "granted" } }), () => {
      for (const f of fs.readdirSync(lanes).filter((x) => /^slot-\d+\.lock$/.test(x))) admittedAtPost.push((JSON.parse(fs.readFileSync(path.join(lanes, f), "utf8")) as { admitted?: boolean }).admitted);
    });
    try {
      Object.assign(process.env, { HELM_BROKER_URL: b.url, HELM_BROKER_KEY: KEY });
      vi.spyOn(console, "error").mockImplementation(() => {});
      const lane = await acquireLane({ waitMs: 2000 });
      expect(admittedAtPost).toEqual([false]); // asked while the lane was still waiting at cc's own gate
      const lock = JSON.parse(fs.readFileSync(path.join(lanes, `slot-${lane.index}.lock`), "utf8")) as { admitted?: boolean };
      expect(lock.admitted).toBe(true);
      expect(b.calls[0]).toEqual({ method: "POST", path: "/v1/leases", key: KEY, body: { job: "cc browser session", class: "normal", needs: { vram_mb: 0, ram_mb: 1536 } } });
      lane.release();
      for (let i = 0; i < 40 && !b.calls.some((c) => c.method === "DELETE"); i++) await new Promise((r) => setTimeout(r, 50));
      expect(b.calls.at(-1)).toMatchObject({ method: "DELETE", path: "/v1/leases/H1", key: KEY });
      // denied: the open fails with the broker's reason and the lane slot is freed.
      const d = await httpBroker(() => ({ status: 200, body: { lease_id: "H2", state: "denied", reason: "browsers are paused" } }));
      try {
        process.env.HELM_BROKER_URL = d.url;
        await expect(acquireLane({ waitMs: 2000 })).rejects.toThrow("denied this browser (browsers are paused)");
        expect(fs.readdirSync(lanes).filter((x) => /^slot-\d+\.lock$/.test(x))).toEqual([]);
      } finally { await d.close(); }
    } finally { await b.close(); }
  });

  it("TC-D021-10 a failed browser launch deletes the lease", async () => {
    const b = await httpBroker((c) => ({ status: 200, body: { lease_id: "H3", state: c.method === "DELETE" ? "released" : "granted" } }));
    try {
      const master = tmp("cc-lease-master-");
      // Node is not Chrome: started with Chrome's flags it exits at once, so the launch fails the same way a broken Chrome does.
      Object.assign(process.env, { HELM_BROKER_URL: b.url, HELM_BROKER_KEY: KEY, CC_BROWSER_MASTER: master, CC_CACHE_DIR: tmp("cc-lease-cache-"), CC_CHROME_PATH: process.execPath, CC_CHROME_EXTRA_ARGS: "" });
      vi.spyOn(console, "error").mockImplementation(() => {});
      await expect(openSession({ master, artifactsDir: tmp("cc-lease-art-") })).rejects.toThrow(/Chrome exited immediately/);
      for (let i = 0; i < 40 && !b.calls.some((c) => c.method === "DELETE"); i++) await new Promise((r) => setTimeout(r, 50));
      expect(b.calls.map((c) => `${c.method} ${c.path}`)).toEqual(["POST /v1/leases", "DELETE /v1/leases/H3"]);
      expect(fs.readdirSync(lanes).filter((x) => /^slot-\d+\.lock$/.test(x))).toEqual([]);
    } finally { await b.close(); }
  }, 30000);
});
