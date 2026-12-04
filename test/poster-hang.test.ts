// @reqs REQ-G004
// The cc/req-gate poster never hangs (REQ-G004): a hard time limit on every call it makes, a heartbeat it writes before
// every call and every idle wait, the verdict poster-health.mjs gives from that heartbeat, and the watchdog that kills
// and restarts a poster judged hung. Real processes are used wherever a hang is simulated: nothing is faked about a
// call that never answers.
import { afterEach, describe, expect, it } from "vitest";
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// Loaded at run time so that each test fails on its own while a module does not exist yet (spec-first, REQ-G004).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const p: any = await import("../scripts/status-poster.mjs").catch(() => ({}));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const h: any = await import("../scripts/poster-health.mjs").catch(() => ({}));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const g: any = await import("../scripts/change-gate.mjs").catch(() => ({}));

const ROOT = resolve(".");
const REPO = "trentet/connector-connector-mcp";
const SHA = "d".repeat(40);
const NOW = Date.parse("2026-12-04T20:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();
type R = { status: number; stdout: string; stderr: string };
const ok = (stdout = ""): R => ({ status: 0, stdout, stderr: "" });
const pr = (n: number, ref = "feat/x") => ({ number: n, head: { sha: SHA, ref, repo: { full_name: REPO } } });
const scratch: string[] = [];
const kids: ChildProcess[] = [];
const tmp = (prefix: string) => { const d = mkdtempSync(join(tmpdir(), prefix)); scratch.push(d); return d; };
const home = () => { const d = tmp("poster-hang-"); mkdirSync(join(d, "work", ".git"), { recursive: true }); return d; };
/** A program that ignores SIGTERM and gives up on its own after a while, so a missing limit shows as a failed assertion and not as a stuck test run. */
const STUCK = ["-e", "process.on('SIGTERM',()=>{});setTimeout(()=>process.exit(0),3500)"];

afterEach(() => {
  for (const k of kids.splice(0)) { try { k.kill("SIGKILL"); } catch { /* already gone */ } }
  for (const d of scratch.splice(0)) rmSync(d, { recursive: true, force: true });
});

function fakeApi(prs: unknown[]) {
  const calls: string[] = [];
  const api = (path: string, o: { method?: string } = {}) => {
    calls.push(`${o.method ?? "GET"} ${path}`);
    return path.startsWith(`repos/${REPO}/pulls?`) ? prs : path.includes("/statuses?") ? [] : {};
  };
  return { api, calls };
}

/** A real poster process (scripts/status-poster.mjs) over a local origin, with a gh that never answers. */
function startPoster(o: { limitMs: number; intervalS: number }) {
  const git = (cwd: string, ...a: string[]) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a], { cwd, encoding: "utf8" });
  const base = tmp("poster-real-");
  const origin = join(base, "origin.git");
  const seed = join(base, "seed");
  const pinned = join(base, "pinned");
  const poster = join(base, "home");
  mkdirSync(seed);
  git(base, "init", "--bare", "-b", "main", origin);
  git(seed, "init", "-b", "main");
  writeFileSync(join(seed, "a.txt"), "x");
  git(seed, "add", "-A");
  git(seed, "commit", "-m", "seed");
  git(seed, "push", origin, "main");
  git(base, "clone", "--quiet", origin, pinned);
  const hang = join(base, "hang.mjs");
  writeFileSync(hang, "setTimeout(() => process.exit(0), 25000);\n");
  const child = spawn(process.execPath, [join(ROOT, "scripts", "status-poster.mjs"), "--home", poster, "--pinned", pinned, "--interval", String(o.intervalS)], {
    env: { ...process.env, CC_POSTER_GH: JSON.stringify([process.execPath, hang]), CC_POSTER_LIMIT_MS: String(o.limitMs) },
    stdio: "ignore",
    windowsHide: true,
  });
  kids.push(child);
  const hb = () => { try { return JSON.parse(readFileSync(join(poster, "heartbeat.json"), "utf8")); } catch { return null; } };
  const log = () => { try { return readFileSync(join(poster, "logs", "poster.log"), "utf8"); } catch { return ""; } };
  return { child, poster, hb, log };
}
async function until(f: () => boolean, ms: number) {
  const end = Date.now() + ms;
  while (!f() && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
  return f();
}

describe("REQ-G004 the poster has a hard limit on every call", () => {
  it("TC-G004-01 each call kind gets its own hard limit and CC_POSTER_LIMIT_MS replaces them all", () => {
    expect(typeof p.limitFor).toBe("function");
    const f = (cmd: string, args: string[], env: Record<string, string> = {}) => p.limitFor(cmd, args, env);
    expect(f("gh", ["api", "x"])).toBe(60_000);
    expect(f("git", ["fetch", "--quiet"])).toBe(300_000);
    expect(f("git", ["clone", "--quiet"])).toBe(600_000);
    expect(f("git", ["worktree", "add"])).toBe(120_000);
    expect(f("git", ["checkout"])).toBe(120_000);
    expect(f("node", ["/n/npm-cli.js", "ci"])).toBe(900_000);
    expect(f("node", ["/n/npm-cli.js", "install"])).toBe(300_000);
    expect(f("node", ["/pinned/scripts/change-gate.mjs", "--repo", "x"])).toBe(2_700_000);
    expect(f("python", ["x"])).toBe(300_000);
    expect(f("git", [])).toBe(120_000);
    for (const [c, a] of [["gh", ["api"]], ["git", ["fetch"]], ["node", ["/n/npm-cli.js", "ci"]], ["python", []]] as [string, string[]][]) expect(f(c, a, { CC_POSTER_LIMIT_MS: "250" })).toBe(250);
    expect(f("gh", ["api"], { CC_POSTER_LIMIT_MS: "0" })).toBe(60_000);
    expect(f("gh", ["api"], { CC_POSTER_LIMIT_MS: "soon" })).toBe(60_000);
  });

  it("TC-G004-02 no call a cycle makes is started without a limit, and git never waits for a credential prompt", () => {
    const events: { t: string; due?: number; what?: string }[] = [];
    const seen: { cmd: string; timeout?: number; prompt?: string }[] = [];
    const exec = (cmd: string, args: string[], opts: { timeout?: number; env?: Record<string, string> } = {}): R => {
      events.push({ t: "exec", what: `${cmd} ${args[0]}` });
      seen.push({ cmd, timeout: opts.timeout, prompt: opts.env?.GIT_TERMINAL_PROMPT });
      return ok();
    };
    const f = fakeApi([pr(3)]);
    const api = (path: string, o?: { method?: string }) => { events.push({ t: "api", what: path }); return f.api(path, o); };
    const check = ({ exec: run }: { exec: typeof exec }) => { run("git", ["fetch", "--quiet", "origin"], { }); run("node", ["/n/npm-cli.js", "ci"], {}); run("node", ["/pinned/scripts/change-gate.mjs"], {}); return { ok: true, verdict: "fine", problems: [] }; };
    p.cycle({ api, exec, home: home(), pinned: "/pinned", now: () => NOW, check, env: {}, beat: (phase: string, due: number) => events.push({ t: "beat", due, what: phase }) });
    expect(seen.length).toBe(5);
    expect(seen.every((s) => typeof s.timeout === "number" && s.timeout > 0)).toBe(true);
    expect(seen.filter((s) => s.cmd === "git").every((s) => s.prompt === "0")).toBe(true);
    expect(seen.map((s) => s.timeout)).toEqual([300_000, 120_000, 300_000, 900_000, 2_700_000]);
    // Before each call there is a beat naming how long that call may take, plus the 60 s grace.
    events.forEach((e, i) => { if (e.t !== "beat") expect(events[i - 1]?.t, `${e.what} has a beat before it`).toBe("beat"); });
    const due = events.filter((e) => e.t === "beat").map((e) => e.due);
    expect(due.slice(0, 2)).toEqual([360_000, 180_000]);
    expect(due.every((d) => typeof d === "number" && d >= 120_000)).toBe(true);
  });
});

describe("REQ-G004 a call that passes its limit is a failed step", () => {
  it("TC-G004-03 a real call that passes its limit is killed with SIGKILL and reported as timed out after N s", () => {
    expect(typeof g.sh).toBe("function");
    const t0 = Date.now();
    const r = g.sh(process.execPath, STUCK, { timeout: 300 });
    expect(Date.now() - t0).toBeLessThan(3000);
    expect(r.status).toBe(-1);
    expect(r.stderr).toMatch(/timed out after 0\.3 s/);
    const fast = g.sh(process.execPath, ["-e", "console.log('hi')"], { timeout: 30_000 });
    expect(fast).toEqual({ status: 0, stdout: "hi\n", stderr: "" });
  });

  it("TC-G004-04 a gh call that never answers makes ghApi throw timed out after N s instead of blocking", () => {
    const hang = join(tmp("gh-hang-"), "hang.mjs");
    writeFileSync(hang, "process.on('SIGTERM',()=>{});setTimeout(()=>process.exit(0),3500);\n");
    const env = { CC_POSTER_GH: JSON.stringify([process.execPath, hang]), CC_POSTER_LIMIT_MS: "400" };
    const t0 = Date.now();
    expect(() => p.ghApi(`repos/${REPO}/pulls?state=open`, {}, undefined, env)).toThrow(/timed out after 0\.4 s/);
    expect(Date.now() - t0).toBeLessThan(3000);
    const seen: { cmd: string; args: string[]; timeout?: number }[] = [];
    const run = (cmd: string, args: string[], o: { timeout?: number }) => { seen.push({ cmd, args, timeout: o.timeout }); return "{}"; };
    expect(p.ghApi("repos/x", {}, run, {})).toEqual({});
    expect(seen[0]).toMatchObject({ cmd: "gh", args: ["api", "-X", "GET", "repos/x"], timeout: 60_000 });
    const boom = () => { const e = new Error("Command failed: gh api\nHTTP 502 Bad Gateway") as Error & { stderr?: string }; e.stderr = "gh: HTTP 502\nBad Gateway\n"; throw e; };
    expect(() => p.ghApi("repos/x", {}, boom, {})).toThrow(/gh api GET repos\/x failed: Bad Gateway/);
  });

  it("TC-G004-05 a head whose fetch times out gets the failure status naming the step and the timeout, never a pending status left behind", () => {
    const f = fakeApi([pr(8)]);
    const exec = (cmd: string, args: string[], opts: { cwd?: string; timeout?: number } = {}): R => {
      if (opts.cwd === "/pinned") return ok();
      if (cmd === "git" && args[0] === "fetch") return g.sh(process.execPath, STUCK, { timeout: opts.timeout });
      return ok();
    };
    const lines: string[] = [];
    const done = p.cycle({ api: f.api, exec, home: home(), pinned: "/pinned", now: () => NOW, env: { CC_POSTER_LIMIT_MS: "300" }, beat: () => {}, log: (l: string) => lines.push(l) });
    const posts = f.calls.filter((c) => c.startsWith("POST "));
    expect(posts.length).toBe(2);
    expect(done[0]).toMatchObject({ pr: 8, state: "failure" });
    expect(done[0].description).toMatch(/setup: fetch failed \(exit -1\).*timed out after 0\.3 s/);
    expect(lines[0]).toMatch(/PR #8 d{12} failure: 1 problem\(s\): setup: fetch failed/);
  });
});

describe("REQ-G004 the heartbeat", () => {
  it("TC-G004-06 the heartbeat is written atomically before every call with pid, phase, mustBeatBy and the cycle counters", () => {
    expect(typeof h.makeBeat).toBe("function");
    const hm = home();
    const stats = { cycles: 4, lastCycleAt: "2026-12-04T19:59:00.000Z" };
    const beat = h.makeBeat({ home: hm, pid: 77, startedAt: "2026-12-04T10:00:00.000Z", now: () => new Date(NOW), stats });
    const atCall: unknown[] = [];
    const exec = (cmd: string, args: string[]): R => { if (cmd === "git" && args[0] === "fetch") atCall.push(h.readHeartbeat(hm)); return ok(); };
    p.cycle({ api: fakeApi([]).api, exec, home: hm, pinned: "/pinned", now: () => NOW, env: {}, beat });
    expect(atCall[0]).toEqual({ pid: 77, startedAt: "2026-12-04T10:00:00.000Z", beatAt: iso(NOW), phase: "git fetch", mustBeatBy: iso(NOW + 300_000 + 60_000), cycles: 4, lastCycleAt: "2026-12-04T19:59:00.000Z" });
    expect(readdirSync(hm).filter((n) => n.includes("heartbeat"))).toEqual(["heartbeat.json"]);
    h.writeHeartbeat(hm, { pid: 1, phase: "x" });
    expect(h.readHeartbeat(hm)).toEqual({ pid: 1, phase: "x" });
    expect(readdirSync(hm).filter((n) => n.includes("heartbeat"))).toEqual(["heartbeat.json"]);
  });

  it("TC-G004-07 an idle wait beats with the interval plus 120 s and an unwritable heartbeat is logged once and never stops the poster", async () => {
    const hm = tmp("poster-idle-");
    const beats: { phase: string; mustBeatBy: string; cycles: number; lastCycleAt: string | null }[] = [];
    const sleep = async () => { beats.push(h.readHeartbeat(hm)); if (beats.length >= 2) throw new Error("stop"); };
    await expect(p.main(["--home", hm, "--interval", "5"], { pid: 9, now: () => new Date(NOW), cycleFn: () => {}, sleep })).rejects.toThrow("stop");
    expect(beats[0]).toMatchObject({ phase: "idle", mustBeatBy: iso(NOW + 5000 + 120_000), cycles: 1, lastCycleAt: iso(NOW) });
    expect(beats[1].cycles).toBe(2);
    // The heartbeat file cannot be replaced (a folder sits there): the poster logs it once and keeps cycling.
    const bad = tmp("poster-badbeat-");
    mkdirSync(join(bad, "heartbeat.json"));
    let n = 0;
    await expect(p.main(["--home", bad, "--interval", "5"], { pid: 9, now: () => new Date(NOW), cycleFn: () => { n++; }, sleep: async () => { if (n >= 3) throw new Error("stop"); } })).rejects.toThrow("stop");
    expect(n).toBe(3);
    const log = readFileSync(join(bad, "logs", "poster.log"), "utf8");
    expect(log.match(/heartbeat not written/g)?.length).toBe(1);
  });
});

describe("REQ-G004 the verdict", () => {
  const START = "2026-12-04T10:00:00.000Z";
  const hb = (over: Record<string, unknown> = {}) => ({ pid: 5, startedAt: "2026-12-04T10:00:01.000Z", beatAt: "2026-12-04T10:05:00.000Z", phase: "git fetch", mustBeatBy: "2026-12-04T10:10:00.000Z", cycles: 3, lastCycleAt: null, ...over });
  const at = (s: string) => Date.parse(s);

  it("TC-G004-08 a heartbeat not past mustBeatBy plus the grace is healthy, the boundary included", () => {
    expect(typeof h.verdict).toBe("function");
    const v = (now: string) => h.verdict({ heartbeat: hb(), pid: 5, startedAt: START, now: at(now), graceMs: 30_000 });
    expect(v("2026-12-04T10:05:00.000Z")).toMatchObject({ state: "ok", phase: "git fetch" });
    expect(v("2026-12-04T10:10:00.000Z").state).toBe("ok");
    expect(v("2026-12-04T10:10:30.000Z").state).toBe("ok");
    expect(h.verdict({ heartbeat: hb(), pid: 5, startedAt: START, now: at("2026-12-04T10:10:30.000Z") }).state).toBe("ok");
  });

  it("TC-G004-09 an overdue heartbeat, and no heartbeat after the startup grace, are hung and say why", () => {
    const over = h.verdict({ heartbeat: hb(), pid: 5, startedAt: START, now: at("2026-12-04T10:11:01.000Z"), graceMs: 30_000 });
    expect(over.state).toBe("hung");
    expect(over.reason).toMatch(/overdue by 61 s/);
    expect(over.reason).toMatch(/git fetch/);
    expect(over.overdueS).toBe(61);
    const none = h.verdict({ heartbeat: null, pid: 5, startedAt: START, now: at("2026-12-04T10:02:01.000Z") });
    expect(none.state).toBe("hung");
    expect(none.reason).toMatch(/no heartbeat from pid 5/);
    expect(h.verdict({ heartbeat: null, pid: 5, startedAt: START, now: at("2026-12-04T10:02:00.000Z") }).state).toBe("ok");
  });

  it("TC-G004-10 a heartbeat of another PID, from before the process started or unreadable is not this poster's, and a young process is given its startup grace", () => {
    const young = at("2026-12-04T10:01:00.000Z");
    const old = at("2026-12-04T10:30:00.000Z");
    expect(h.verdict({ heartbeat: hb({ pid: 6 }), pid: 5, startedAt: START, now: young })).toMatchObject({ state: "ok", reason: expect.stringMatching(/starting/) });
    expect(h.verdict({ heartbeat: hb({ pid: 6 }), pid: 5, startedAt: START, now: old }).state).toBe("hung");
    expect(h.verdict({ heartbeat: hb({ startedAt: "2026-12-04T09:50:00.000Z" }), pid: 5, startedAt: START, now: old }).state).toBe("hung");
    expect(h.verdict({ heartbeat: hb({ mustBeatBy: "not a time" }), pid: 5, startedAt: START, now: old }).state).toBe("hung");
    const hm = tmp("poster-corrupt-");
    writeFileSync(join(hm, "heartbeat.json"), "{ not json");
    expect(h.readHeartbeat(hm)).toBeNull();
    expect(h.readHeartbeat(join(hm, "missing"))).toBeNull();
  });

  it("TC-G004-11 the poster-health command line prints one JSON line and exits 0 healthy, 3 hung, 2 usage", () => {
    const hm = tmp("poster-cli-");
    h.writeHeartbeat(hm, { pid: 5, startedAt: "2026-12-04T10:00:01.000Z", beatAt: "2026-12-04T10:05:00.000Z", phase: "idle", mustBeatBy: "2026-12-04T10:10:00.000Z" });
    const run = (...a: string[]) => spawnSync(process.execPath, [join(ROOT, "scripts", "poster-health.mjs"), ...a], { encoding: "utf8" });
    const okR = run("--home", hm, "--pid", "5", "--started", "2026-12-04T10:00:00.000Z", "--now", "2026-12-04T10:06:00.000Z");
    expect(okR.status).toBe(0);
    expect(okR.stdout.trim().split("\n").length).toBe(1);
    expect(JSON.parse(okR.stdout)).toMatchObject({ state: "ok", phase: "idle" });
    const hung = run("--home", hm, "--pid", "5", "--started", "2026-12-04T10:00:00.000Z", "--now", "2026-12-04T11:00:00.000Z", "--grace", "30");
    expect(hung.status).toBe(3);
    expect(JSON.parse(hung.stdout)).toMatchObject({ state: "hung", overdueS: 3000 });
    expect(run().status).toBe(2);
    expect(run("--home", hm, "--pid", "x", "--started", "now").status).toBe(2);
    // The same command in this process, so that its lines are measured: output, exit code and every refusal.
    const out: string[] = [];
    const inProc = (...a: string[]) => h.main(a, { log: (l: string) => out.push(l), clock: () => Date.parse("2026-12-04T10:06:00.000Z") });
    expect(inProc("--home", hm, "--pid", "5", "--started", "2026-12-04T10:00:00.000Z")).toBe(0);
    expect(JSON.parse(out.pop()!)).toMatchObject({ state: "ok", pid: 5 });
    expect(inProc("--home", hm, "--pid", "5", "--started", "2026-12-04T10:00:00.000Z", "--grace", "0", "--now", "2026-12-04T10:10:01.000Z")).toBe(3);
    expect(JSON.parse(out.pop()!)).toMatchObject({ state: "hung", overdueS: 1 });
    for (const bad of [[], ["--home", hm, "--pid", "0", "--started", "2026-12-04T10:00:00.000Z"], ["--home", hm, "--pid", "5", "--started", "2026-12-04T10:00:00.000Z", "--grace", "-1"], ["--home", hm, "--pid", "5", "--started", "2026-12-04T10:00:00.000Z", "--now", "soon"]]) {
      expect(inProc(...bad)).toBe(2);
      expect(out.pop()).toMatch(/^usage: node scripts\/poster-health\.mjs/);
    }
  });
});

describe("REQ-G004 the watchdog", () => {
  const dog = () => readFileSync("scripts/run-req-gate-poster.ps1", "utf8");

  it("TC-G004-12 the watchdog waits in 30 s slices, asks poster-health.mjs for the verdict and on hung kills the poster's tree with taskkill /T /F after checking its start time", () => {
    const t = dog();
    expect(t).toMatch(/\$sliceSec = 30/);
    expect(t).toMatch(/\$proc\.WaitForExit\(\$sliceSec \* 1000\)/);
    expect(t).toMatch(/poster-health\.mjs/);
    expect(t).toMatch(/--pid \$\(\$proc\.Id\) --started \$startedIso/);
    expect(t).toMatch(/\$LASTEXITCODE -eq 3/);
    expect(t).toMatch(/Get-Process -Id \$proc\.Id/);
    expect(t).toMatch(/\.StartTime -eq \$started/);
    expect(t).toMatch(/taskkill\.exe \/PID \$\(\$proc\.Id\) \/T \/F/);
    expect(t).toMatch(/poster hung \(pid \$\(\$proc\.Id\) started /);
  });

  it("TC-G004-13 the watchdog never stops a process by name, port or window and only touches the PID it started", () => {
    const t = dog();
    expect(t).not.toMatch(/Stop-Process/i);
    expect(t).not.toMatch(/taskkill[^\n]*\/IM/i);
    expect(t).not.toMatch(/Get-Process\s+-Name|Get-Process\s+node|Get-NetTCPConnection|MainWindow|Get-CimInstance|Get-WmiObject|Where-Object/i);
    const kills = t.split("\n").filter((l) => /taskkill/i.test(l));
    expect(kills.length).toBe(1);
    expect(kills[0]).toMatch(/\/PID \$\(\$proc\.Id\)/);
  });

  it("TC-G004-14 the watchdog still logs each start with PID and start time, restarts 10 s after any exit and skips the check when poster-health.mjs is missing", () => {
    const t = dog();
    expect(t).toMatch(/poster started pid \$\(\$proc\.Id\) at \$\(\$proc\.StartTime/);
    expect(t).toMatch(/poster exited \(pid \$\(\$proc\.Id\)\) - restarting in 10s/);
    expect(t).toMatch(/Start-Sleep -Seconds 10/);
    expect(t).toMatch(/Test-Path \$health/);
    expect(t).toMatch(/while \(\$true\)/);
    expect(t).toMatch(/-WindowStyle Hidden/);
  });
});

describe("REQ-G004 simulated hangs are recovered", () => {
  it("TC-G004-15 a real poster process whose gh never answers ends the call at the limit, logs the timeout and keeps cycling with its heartbeat advancing", async () => {
    expect(typeof p.limitFor).toBe("function");
    const s = startPoster({ limitMs: 1500, intervalS: 1 });
    expect(await until(() => (s.log().match(/cycle error: .*timed out after 1\.5 s/g) ?? []).length >= 2, 40_000), s.log()).toBe(true);
    const first = s.hb();
    expect(first).toMatchObject({ pid: s.child.pid });
    expect(await until(() => s.hb()?.cycles > first.cycles, 20_000)).toBe(true);
    expect(Date.parse(s.hb().beatAt)).toBeGreaterThan(Date.parse(first.beatAt));
    expect(s.log()).not.toMatch(/gh[pousr]_|github_pat_/);
  }, 90_000);

  it("TC-G004-16 a heartbeat left overdue by a real poster is judged hung by the real poster-health command line", async () => {
    expect(typeof h.verdict).toBe("function");
    const s = startPoster({ limitMs: 60_000, intervalS: 1 });
    expect(await until(() => s.hb()?.phase === "gh api", 30_000)).toBe(true);
    const started = iso(Date.now() - 5000);
    const later = iso(Date.parse(s.hb().beatAt) + 10 * 60_000);
    const r = spawnSync(process.execPath, [join(ROOT, "scripts", "poster-health.mjs"), "--home", s.poster, "--pid", String(s.child.pid), "--started", started, "--now", later], { encoding: "utf8" });
    expect(r.status, r.stdout + r.stderr).toBe(3);
    expect(JSON.parse(r.stdout)).toMatchObject({ state: "hung", phase: "gh api" });
  }, 90_000);

  it("TC-G004-17 an idle poster and a poster inside a long call within its limit are judged healthy by the real command line", async () => {
    expect(typeof h.verdict).toBe("function");
    const verdict = (s: ReturnType<typeof startPoster>) => spawnSync(process.execPath, [join(ROOT, "scripts", "poster-health.mjs"), "--home", s.poster, "--pid", String(s.child.pid), "--started", iso(Date.now() - 5000)], { encoding: "utf8" });
    const longCall = startPoster({ limitMs: 60_000, intervalS: 1 });
    expect(await until(() => longCall.hb()?.phase === "gh api", 30_000)).toBe(true);
    const a = verdict(longCall);
    expect(a.status, a.stdout).toBe(0);
    expect(JSON.parse(a.stdout)).toMatchObject({ state: "ok", phase: "gh api" });
    const idle = startPoster({ limitMs: 800, intervalS: 600 });
    expect(await until(() => idle.hb()?.phase === "idle", 40_000), idle.log()).toBe(true);
    const b = verdict(idle);
    expect(b.status, b.stdout).toBe(0);
    expect(JSON.parse(b.stdout)).toMatchObject({ state: "ok", phase: "idle" });
    expect(existsSync(join(idle.poster, "state.json"))).toBe(true);
  }, 90_000);
});
