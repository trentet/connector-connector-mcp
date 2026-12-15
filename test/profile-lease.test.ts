import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cloneProfile, withMasterLock } from "../src/browser/profile.js";

// REQ-D022: a master profile is taken from the host's resource manager (resource browser-profile:<folder>) before cc copies or changes it.
type Req = { method: string; url: string; key: string | undefined; body: Record<string, unknown> | undefined };
type Broker = { url: string; reqs: Req[]; state: { value: string; reason?: string }; close: () => Promise<void> };

async function fakeBroker(initial: string): Promise<Broker> {
  const reqs: Req[] = [];
  const state = { value: initial } as { value: string; reason?: string };
  const srv = http.createServer((q, s) => {
    let raw = "";
    q.on("data", (c) => { raw += c; });
    q.on("end", () => {
      const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : undefined;
      reqs.push({ method: q.method!, url: q.url!, key: q.headers["x-api-key"] as string | undefined, body });
      s.setHeader("content-type", "application/json");
      if (q.method === "DELETE") { state.value = "released"; s.end(JSON.stringify({ lease_id: "L1", state: "released" })); return; }
      if (q.url!.endsWith("/heartbeat")) { s.end("{}"); return; }
      s.end(JSON.stringify({ lease_id: "L1", state: state.value, reason: state.reason }));
    });
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", () => r()));
  const port = (srv.address() as AddressInfo).port;
  return { url: `http://127.0.0.1:${port}`, reqs, state, close: () => new Promise<void>((r) => { srv.closeAllConnections(); srv.close(() => r()); }) };
}

const KEYS = ["HELM_BROKER_URL", "HELM_BROKER_KEY", "HRB_LEASE_ID", "HRB_LEASE_RESOURCES", "CC_PROFILE_LEASE_WAIT_MS"] as const;
const saved: Record<string, string | undefined> = {};
for (const k of KEYS) saved[k] = process.env[k];
const dirs: string[] = [];
const brokers: Broker[] = [];
afterEach(async () => {
  for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  while (brokers.length) await brokers.pop()!.close();
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
  vi.restoreAllMocks();
});

function setup(): { master: string; dest: string; name: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "cc-plt-")); dirs.push(root);
  const master = path.join(root, "browser-master-test");
  fs.mkdirSync(master, { recursive: true });
  fs.writeFileSync(path.join(master, "Local State"), "{}");
  return { master, dest: path.join(root, "run"), name: "browser-profile:browser-master-test" };
}
async function on(initial: string): Promise<Broker> {
  const b = await fakeBroker(initial); brokers.push(b);
  for (const k of KEYS) delete process.env[k];
  process.env.HELM_BROKER_URL = b.url; process.env.HELM_BROKER_KEY = "test-key";
  return b;
}
const posts = (b: Broker) => b.reqs.filter((r) => r.method === "POST" && r.url === "/v1/leases");
const deletes = (b: Broker) => b.reqs.filter((r) => r.method === "DELETE");
const copied = (dest: string) => fs.existsSync(path.join(dest, "Local State"));

describe("REQ-D022 master profile through the host's resource manager", () => {
  it("TC-D022-01 a clone takes browser-profile:<master folder> before it copies and gives it back after", async () => {
    const b = await on("granted");
    const { master, dest, name } = setup();
    await cloneProfile(master, dest);
    expect(copied(dest)).toBe(true);
    expect(posts(b)).toHaveLength(1);
    const p = posts(b)[0]!;
    expect(p.key).toBe("test-key");
    expect(p.body).toMatchObject({ job: "cc master profile", resources: [name], pid: process.pid });
    expect(deletes(b).map((r) => r.url)).toEqual(["/v1/leases/L1"]);
    expect(fs.existsSync(path.join(master, "cc-master.lock"))).toBe(false);
  });

  it("TC-D022-02 while another job holds the profile the clone copies nothing, and copies once the lease is granted", async () => {
    const b = await on("queued");
    const { master, dest } = setup();
    const run = cloneProfile(master, dest);
    await new Promise((r) => setTimeout(r, 1500));
    expect(copied(dest)).toBe(false);
    b.state.value = "granted";
    await run;
    expect(copied(dest)).toBe(true);
    expect(b.reqs.some((r) => r.method === "GET" && r.url === "/v1/leases/L1")).toBe(true);
  }, 20000);

  it("TC-D022-03 inside a job whose own lease holds the profile, cc does not ask again", async () => {
    const b = await on("granted");
    const { master, dest, name } = setup();
    process.env.HRB_LEASE_ID = "parent-lease";
    process.env.HRB_LEASE_RESOURCES = JSON.stringify(["browser-profile:other", name]);
    await cloneProfile(master, dest);
    expect(copied(dest)).toBe(true);
    expect(b.reqs).toHaveLength(0);
  });

  it("TC-D022-04 inside a job whose lease holds other resources only, cc asks for the profile", async () => {
    const b = await on("granted");
    const { master, dest, name } = setup();
    process.env.HRB_LEASE_ID = "parent-lease";
    process.env.HRB_LEASE_RESOURCES = JSON.stringify(["browser-profile:other"]);
    await cloneProfile(master, dest);
    expect(posts(b).map((r) => r.body?.resources)).toEqual([[name]]);
  });

  it("TC-D022-05 a denial stops the clone with the resource manager's reason and copies nothing", async () => {
    const b = await on("denied");
    b.state.reason = "held for the operator";
    const { master, dest } = setup();
    await expect(cloneProfile(master, dest)).rejects.toThrow(/denied browser-profile:browser-master-test \(held for the operator\)/);
    expect(copied(dest)).toBe(false);
    expect(fs.existsSync(path.join(master, "cc-master.lock"))).toBe(false);
  });

  it("TC-D022-06 still held past CC_PROFILE_LEASE_WAIT_MS: the clone fails, copies nothing and gives its request up", async () => {
    const b = await on("queued");
    process.env.CC_PROFILE_LEASE_WAIT_MS = "500";
    const { master, dest } = setup();
    await expect(cloneProfile(master, dest)).rejects.toThrow(/still held by another job after 1 s/);
    expect(copied(dest)).toBe(false);
    expect(deletes(b)).toHaveLength(1);
  }, 20000);

  it("TC-D022-07 a resource manager that cannot be reached does not stop the clone, and cc says so", async () => {
    for (const k of KEYS) delete process.env[k];
    process.env.HELM_BROKER_URL = "http://127.0.0.1:9"; process.env.HELM_BROKER_KEY = "test-key";
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const { master, dest } = setup();
    await cloneProfile(master, dest);
    expect(copied(dest)).toBe(true);
    const lines = err.mock.calls.map((c) => String(c[0]));
    expect(lines.some((l) => /profile lease: browser-profile:browser-master-test unbrokered/.test(l))).toBe(true);
    expect(lines.join("\n")).not.toContain("test-key");
  });

  it("TC-D022-08 with HELM_BROKER_URL or HELM_BROKER_KEY unset nothing is asked and the clone works as before", async () => {
    const b = await on("granted");
    delete process.env.HELM_BROKER_KEY;
    const { master, dest } = setup();
    await cloneProfile(master, dest);
    expect(copied(dest)).toBe(true);
    expect(b.reqs).toHaveLength(0);
  });

  it("TC-D022-09 a job lease that does not say its resources: cc does not ask (it could wait on its own lease) and says so", async () => {
    const b = await on("granted");
    process.env.HRB_LEASE_ID = "parent-lease";
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const { master, dest } = setup();
    await cloneProfile(master, dest);
    expect(copied(dest)).toBe(true);
    expect(b.reqs).toHaveLength(0);
    expect(err.mock.calls.map((c) => String(c[0])).some((l) => /does not say which resources it holds/.test(l))).toBe(true);
  });

  it("TC-D022-10 every master lock holder (write-back, seed, sign-in) holds the lease for as long as it works, kept alive by heartbeats", async () => {
    const b = await on("granted");
    const { master } = setup();
    let during = -1;
    await withMasterLock(master, async () => { during = deletes(b).length; });
    expect(posts(b)).toHaveLength(1);
    expect(during).toBe(0);
    expect(deletes(b)).toHaveLength(1);
    b.state.value = "granted"; // a new request after the release above is granted again
    const { takeProfileLease } = await import("../src/browser/profileLease.js");
    const lease = await takeProfileLease(master, { heartbeatMs: 50 });
    await new Promise((r) => setTimeout(r, 300));
    await lease.release();
    expect(b.reqs.filter((r) => r.url === "/v1/leases/L1/heartbeat").length).toBeGreaterThan(0);
  });
});

describe("REQ-D022.AC8 cold master copy refusal", () => {
  it("TC-D022-11 busy copy fails closed with cold master diagnostic and releases lease", async () => {
    const b = await on("granted");
    const { master, dest } = setup();
    const busy = Object.assign(new Error("busy copy"), { code: "EBUSY" });
    vi.spyOn(fs, "cpSync").mockImplementationOnce(() => { throw busy; });
    await expect(cloneProfile(master, dest)).rejects.toMatchObject({message: expect.stringContaining("COLD master"), cause: busy});
    expect(copied(dest)).toBe(false);
    expect(deletes(b)).toHaveLength(1);
    expect(fs.existsSync(path.join(master, "cc-master.lock"))).toBe(false);
  });
  it("TC-D022-12 unrelated copy error preserves original cause and releases lease", async () => {
    const b = await on("granted");
    const { master, dest } = setup();
    const error = Object.assign(new Error("disk full"), {code: "ENOSPC"});
    vi.spyOn(fs, "cpSync").mockImplementationOnce(() => { throw error; });
    await expect(cloneProfile(master, dest)).rejects.toBe(error);
    expect(copied(dest)).toBe(false);
    expect(deletes(b)).toHaveLength(1);
    expect(fs.existsSync(path.join(master, "cc-master.lock"))).toBe(false);
  });
});
