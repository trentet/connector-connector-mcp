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

  it("TC-G007-02 a rename still refused when the retry window ends, or refused for another reason, is thrown at once and leaves no temporary file", () => {
    const hm = home();
    let t = 0;
    let tries = 0;
    const real = realFs;
    const always = { writeFileSync: real.writeFileSync, renameSync: () => { tries++; t += 500; throw refused("EPERM"); }, rmSync: real.rmSync };
    expect(() => h.writeHeartbeat(hm, { pid: 1 }, { fs: always, now: () => t })).toThrow(/EPERM/);
    expect(tries).toBe(h.HEARTBEAT_RETRY_MS / 500 + 1);
    expect(readdirSync(hm)).toEqual([]);
    tries = 0;
    const other = { ...always, renameSync: () => { tries++; throw refused("ENOENT"); } };
    expect(() => h.writeHeartbeat(hm, { pid: 1 }, { fs: other })).toThrow(/ENOENT/);
    expect(tries).toBe(1);
    expect(readdirSync(hm)).toEqual([]);
  });

  it("TC-G007-03 every real heartbeat lands while another process reads heartbeat.json without pause", async () => {
    const hm = home();
    h.writeHeartbeat(hm, { pid: 0, phase: "start" });
    const file = join(hm, h.HEARTBEAT_FILE);
    const ready = join(hm, "reader.ready");
    const reader = spawn(process.execPath, ["-e", "const fs=require('fs');const f=process.argv[1];fs.writeFileSync(process.argv[2],'1');const end=Date.now()+120000;while(Date.now()<end){try{fs.readFileSync(f)}catch{}}", file, ready], { stdio: "ignore", windowsHide: true });
    try {
      while (!existsSync(ready) && reader.exitCode === null) await new Promise((r) => setTimeout(r, 20));
      const lost: string[] = [];
      for (let i = 1; i <= 200; i++) {
        try { h.writeHeartbeat(hm, { pid: 0, phase: "idle", n: i }); } catch (e) { lost.push(String((e as NodeJS.ErrnoException).code)); }
      }
      expect(lost, `${lost.length} of 200 heartbeats lost`).toEqual([]);
      expect(JSON.parse(readFileSync(file, "utf8")).n).toBe(200);
    } finally {
      reader.kill("SIGKILL");
      await new Promise((r) => (reader.exitCode !== null || reader.signalCode !== null ? r(null) : reader.once("exit", r)));
    }
  }, 120_000);
});
