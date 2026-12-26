// @reqs REQ-D022
import { afterEach, describe, expect, it, vi } from "vitest";
import { ownRunHolds, takeProfileLease } from "../src/browser/profileLease.js";

const env = { HELM_BROKER_URL: "http://broker.invalid/", HELM_BROKER_KEY: "test-key" };
type Step = { status?: number; body?: unknown; raw?: string; error?: unknown };

function broker(steps: Step[]) {
  const calls: string[] = [];
  const f = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push((init?.method ?? "GET") + " " + String(url));
    const s = steps.shift();
    if (!s) throw new Error("unexpected request");
    if ("error" in s) throw s.error;
    return new Response(s.raw ?? JSON.stringify(s.body ?? null), { status: s.status ?? 200 });
  }) as typeof fetch;
  return { f, calls, steps };
}
const granted = { body: { lease_id: "l1", state: "granted" } };
const queued = { body: { lease_id: "l1", state: "queued" } };
const tick = () => new Promise((r) => setTimeout(r, 30));

afterEach(() => { vi.restoreAllMocks(); });

describe("REQ-D022 profile lease failure and waiting paths", () => {
  it("recognizes unreadable inherited lease resources", () => {
    expect(ownRunHolds("x", { HRB_LEASE_ID: "a", HRB_LEASE_RESOURCES: "{" })).toBe("unknown");
    expect(ownRunHolds("x", { HRB_LEASE_ID: "a", HRB_LEASE_RESOURCES: "[1]" })).toBe("unknown");
    expect(ownRunHolds("x", { HRB_LEASE_ID: "a", HRB_LEASE_RESOURCES: "{}" })).toBe("unknown");
  });

  it.each([
    [{ error: { cause: { code: "ECONNREFUSED" } } }, "ECONNREFUSED"],
    [{ error: { code: "ETIMEDOUT" } }, "ETIMEDOUT"],
    [{ error: null }, "network error"],
    [{ status: 401 }, "key refused, HTTP 401"],
    [{ status: 403 }, "key refused, HTTP 403"],
    [{ status: 500 }, "HTTP 500"],
    [{ raw: "not json" }, "unreadable answer"],
    [{ body: [] }, "unreadable answer"],
    [{ body: { state: "granted" } }, "unreadable answer"],
    [{ body: { lease_id: "l1", state: "strange" } }, "lease strange while waiting"],
  ] as [Step, string][])("falls back to the local lock for %j", async (step, reason) => {
    const b = broker([step]);
    const logs: string[] = [];
    const lease = await takeProfileLease("/tmp/master", { env, fetch: b.f, log: (m) => logs.push(m) });
    expect(lease.brokered).toBe(false);
    expect(logs.join("\n")).toContain(reason);
    await lease.release();
  });

  it("stops when the broker denies the lease", async () => {
    for (const [reason, expected] of [[" busy ", "busy"], ["", "no reason given"]] as const) {
      const b = broker([{ body: { lease_id: "l1", state: "denied", reason } }]);
      await expect(takeProfileLease("/tmp/master", { env, fetch: b.f, log: () => {} })).rejects.toThrow(expected);
    }
  });

  it("handles queued leases that disappear, fail, or time out", async () => {
    for (const [poll, expected] of [
      [{ status: 404 }, "lease gone while waiting"],
      [{ status: 503 }, "HTTP 503"],
    ] as [Step, string][]) {
      const b = broker([queued, poll]);
      const logs: string[] = [];
      const l = await takeProfileLease("/tmp/master", { env, fetch: b.f, pollMs: 1, log: (m) => logs.push(m) });
      expect(l.brokered).toBe(false);
      expect(logs.join("\n")).toContain(expected);
    }
    const b = broker([queued, { status: 500 }]);
    const logs: string[] = [];
    await expect(takeProfileLease("/tmp/master", { env, fetch: b.f, pollMs: 1, waitMs: 0, log: (m) => logs.push(m) })).rejects.toThrow("still held by another job");
    expect(logs.join("\n")).toContain("release of browser-profile:master failed (HTTP 500)");
  });

  it("reports heartbeat failures and stops after the lease disappears", async () => {
    const b = broker([granted, { status: 500 }, { status: 404 }, { status: 404 }]);
    const logs: string[] = [];
    const l = await takeProfileLease("/tmp/master", { env, fetch: b.f, heartbeatMs: 5, log: (m) => logs.push(m) });
    expect(l.brokered).toBe(true);
    await vi.waitFor(() => expect(logs.join("\n")).toContain("heartbeat found the lease"));
    expect(logs.join("\n")).toContain("heartbeat for browser-profile:master failed (HTTP 500)");
    await l.release();
    await l.release();
    expect(b.calls.filter((c) => c.startsWith("DELETE"))).toHaveLength(1);
  });

  it("ignores a heartbeat answer that arrives after release", async () => {
    let finish: ((r: Response) => void) | undefined;
    const logs: string[] = [];
    let n = 0;
    const f = (async (_url: unknown, init?: RequestInit) => {
      n++;
      if (n === 1) return new Response(JSON.stringify(granted.body));
      if (init?.method === "DELETE") return new Response("{}", { status: 500 });
      return await new Promise<Response>((r) => { finish = r; });
    }) as typeof fetch;
    const l = await takeProfileLease("/tmp/master", { env, fetch: f, heartbeatMs: 5, log: (m) => logs.push(m) });
    await vi.waitFor(() => expect(finish).toBeDefined());
    await tick();
    await l.release();
    finish!(new Response("{}", { status: 500 }));
    await tick();
    expect(logs).toEqual(["profile lease: release of browser-profile:master failed (HTTP 500)"]);
  });

  it("uses default logging and reports a request timeout", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const f = (async (_url: unknown, init?: RequestInit) => await new Promise<Response>((_r, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
    })) as typeof fetch;
    const l = await takeProfileLease("/tmp/master", { env, fetch: f });
    expect(l.brokered).toBe(false);
    expect(spy.mock.calls.flat().join(" ")).toContain("no answer within 3 s");
  }, 10000);
});
