// REQ-G007.AC1: a heartbeat write survives a process that reads heartbeat.json at the same moment.
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import * as realFs from "node:fs";
import * as h from "../scripts/poster-health.mjs";

const dirs: string[] = [];
const home = () => { const d = mkdtempSync(join(tmpdir(), "hb-retry-")); dirs.push(d); return d; };
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const refused = (code: string) => Object.assign(new Error(`${code}: operation not permitted, rename`), { code });

describe("REQ-G007 a heartbeat survives a reader", () => {
  it("TC-G007-01 a rename refused with EPERM, EBUSY or EACCES while another process holds the file is tried again and the beat lands", () => {
    for (const code of ["EPERM", "EBUSY", "EACCES"]) {
      const hm = home();
      let tries = 0;
      const fs = { writeFileSync: (p: string, d: string) => realFs.writeFileSync(p, d), renameSync: (a: string, b: string) => { if (++tries < 4) throw refused(code); realFs.renameSync(a, b); }, rmSync: (p: string, o: object) => realFs.rmSync(p, o) };
      h.writeHeartbeat(hm, { pid: 9, phase: "idle" }, { fs });
      expect(tries, code).toBe(4);
      expect(JSON.parse(readFileSync(join(hm, h.HEARTBEAT_FILE), "utf8")), code).toMatchObject({ pid: 9, phase: "idle" });
      expect(readdirSync(hm), code).toEqual([h.HEARTBEAT_FILE]);
    }
  });

  it("TC-G007-02 a rename refused for a reason other than another process holding the file, a folder or a read-only file at heartbeat.json included, is thrown at once and leaves no temporary file", () => {
    const hm = home();
    let tries = 0;
    const other = { writeFileSync: realFs.writeFileSync, renameSync: () => { tries++; throw refused("ENOENT"); }, rmSync: realFs.rmSync };
    expect(() => h.writeHeartbeat(hm, { pid: 1 }, { fs: other })).toThrow(/ENOENT/);
    expect(tries).toBe(1);
    expect(readdirSync(hm)).toEqual([]);
    // Windows refuses a rename over a folder or a read-only file with the same code as over a file another process holds.
    const later = () => { throw new Error("a beat that can never land is not kept"); };
    for (const target of [{ isDirectory: () => true, mode: 0o40777 }, { isDirectory: () => false, mode: 0o100444 }]) {
      tries = 0;
      const stuck = { writeFileSync: realFs.writeFileSync, renameSync: () => { tries++; throw refused("EPERM"); }, rmSync: realFs.rmSync, statSync: () => target };
      expect(() => h.writeHeartbeat(hm, { pid: 1 }, { fs: stuck, later })).toThrow(/EPERM/);
      expect(tries).toBe(1);
      expect(readdirSync(hm)).toEqual([]);
    }
    const folder = home();
    realFs.mkdirSync(join(folder, h.HEARTBEAT_FILE));
    expect(() => h.writeHeartbeat(folder, { pid: 1 }, { later })).toThrow();
    expect(readdirSync(folder)).toEqual([h.HEARTBEAT_FILE]);
  });

  it("TC-G007-03 no real heartbeat is thrown away and the last one lands while another process reads heartbeat.json without pause", async () => {
    const hm = home();
    h.writeHeartbeat(hm, { pid: 0, phase: "start" });
    const file = join(hm, h.HEARTBEAT_FILE);
    const ready = join(hm, "reader.ready");
    const reader = spawn(process.execPath, ["-e", "const fs=require('fs');const f=process.argv[1];fs.writeFileSync(process.argv[2],'1');for(;;){try{fs.readFileSync(f)}catch{}}", file, ready], { stdio: "ignore", windowsHide: true });
    try {
      while (!existsSync(ready) && reader.exitCode === null) await new Promise((r) => setTimeout(r, 20));
      const lost: string[] = [];
      for (let i = 1; i <= 200; i++) {
        try { h.writeHeartbeat(hm, { pid: 0, phase: "idle", n: i }); } catch (e) { lost.push(String((e as NodeJS.ErrnoException).code)); }
      }
      expect(lost, `${lost.length} of 200 heartbeats lost`).toEqual([]);
      // The last beat lands while the reader still runs: a beat kept after its 2 s is tried again until it does.
      const last = () => { try { return JSON.parse(readFileSync(file, "utf8")).n; } catch { return null; } };
      const until = Date.now() + 60_000;
      while (last() !== 200 && Date.now() < until && reader.exitCode === null) await new Promise((r) => setTimeout(r, 10));
      expect(reader.exitCode).toBeNull();
      expect(last()).toBe(200);
    } finally {
      reader.kill("SIGKILL");
      await new Promise((r) => (reader.exitCode !== null || reader.signalCode !== null ? r(null) : reader.once("exit", r)));
    }
  }, 180_000);

  it("TC-G007-07 a beat still refused when the 2 s end is kept and tried again every 10 ms until it lands, a newer beat replaces it, and one refused for another reason is dropped", () => {
    const hm = home();
    const file = join(hm, h.HEARTBEAT_FILE);
    let t = 0;
    let tries = 0;
    let mode = "EPERM";
    const fs = { writeFileSync: realFs.writeFileSync, renameSync: (a: string, b: string) => { tries++; t += 500; if (mode !== "ok") throw refused(mode); realFs.renameSync(a, b); }, rmSync: realFs.rmSync };
    const queue: { id: number; f: () => void; ms: number }[] = [];
    const cancelled: number[] = [];
    let ids = 0;
    const later = (f: () => void, ms: number) => { const id = ++ids; queue.push({ id, f, ms }); return id; };
    const cancel = (id: number) => { cancelled.push(id); const i = queue.findIndex((q) => q.id === id); if (i >= 0) queue.splice(i, 1); };
    const opts = { fs, now: () => t, later, cancel };
    expect(() => h.writeHeartbeat(hm, { n: 1 }, opts)).not.toThrow();
    expect(tries).toBe(h.HEARTBEAT_RETRY_MS / 500 + 1);
    expect(queue.map((q) => q.ms)).toEqual([10]);
    expect(existsSync(file)).toBe(false);
    queue.shift()!.f();
    expect(queue.map((q) => q.ms)).toEqual([10]);
    const kept = queue[0].id;
    h.writeHeartbeat(hm, { n: 2 }, opts);
    expect(cancelled).toEqual([kept]);
    expect(queue).toHaveLength(1);
    mode = "ok";
    queue.shift()!.f();
    expect(queue).toEqual([]);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ n: 2 });
    expect(readdirSync(hm)).toEqual([h.HEARTBEAT_FILE]);
    mode = "EPERM";
    h.writeHeartbeat(hm, { n: 3 }, opts);
    expect(queue).toHaveLength(1);
    mode = "ENOENT";
    queue.shift()!.f();
    expect(queue).toEqual([]);
    expect(readdirSync(hm)).toEqual([h.HEARTBEAT_FILE]);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({ n: 2 });
  });
});
