// @reqs REQ-G005
// The cc/req-gate verdict does not depend on how fast the W540 is (the real-poster tests of REQ-G004 judge what a slow
// poster really wrote), and a failed check always shows its reason (the failed test's own message reaches the log).
import { afterEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cleanupPosters, iso, judge, startPoster, until, WAIT_MS } from "./helpers/poster-real";

// Loaded at run time so that each test fails on its own while a module does not behave yet (spec-first, REQ-G005).
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const g: any = await import("../scripts/change-gate.mjs").catch(() => ({}));
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const p: any = await import("../scripts/status-poster.mjs").catch(() => ({}));

afterEach(async () => { await cleanupPosters(); });

type R = { status: number; stdout: string; stderr: string };
const ok = (stdout = ""): R => ({ status: 0, stdout, stderr: "" });
const REPO = "trentet/connector-connector-mcp";
const SHA = "e".repeat(40);

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

const failing = (names: { name: string; msg?: string[] }[]) => ({
  numTotalTests: names.length + 1,
  numPassedTests: 1,
  numFailedTests: names.length,
  testResults: [{
    name: "x.test.ts",
    status: "failed",
    assertionResults: [{ title: "fine", fullName: "suite fine", status: "passed" }, ...names.map((n) => ({ title: n.name, fullName: n.name, status: "failed", failureMessages: n.msg ?? [] }))],
  }],
});
const suite = (results: unknown) => g.suiteResult({ hidden: { status: 0, out: "" }, vitest: { status: 1, out: "" }, results });

describe("REQ-G005 the real-poster tests do not depend on the speed of the machine", () => {
  it("TC-G005-01 a real poster whose git checkout takes 9 s before its first call and then stays overdue is judged hung with phase gh api", async () => {
    const s = startPoster({ limitMs: 60_000, intervalS: 1, slowCheckoutMs: 9000 });
    expect(await until(() => s.hb()?.phase === "gh api", WAIT_MS), s.log()).toBe(true);
    const r = judge(s, iso(Date.parse(s.hb().beatAt) + 10 * 60_000));
    expect(r.status, r.stdout + r.stderr).toBe(3);
    expect(JSON.parse(r.stdout)).toMatchObject({ state: "hung", phase: "gh api" });
  }, 240_000);

  it("TC-G005-02 a real poster whose git checkout takes 9 s before its first call and then idles is judged healthy with phase idle", async () => {
    const s = startPoster({ limitMs: 12_000, intervalS: 600, slowCheckoutMs: 9000 });
    expect(await until(() => s.hb()?.phase === "idle", WAIT_MS), s.log()).toBe(true);
    const r = judge(s);
    expect(r.status, r.stdout + r.stderr).toBe(0);
    expect(JSON.parse(r.stdout)).toMatchObject({ state: "ok", phase: "idle" });
  }, 240_000);

  it("TC-G005-03 no wait in the real-poster tests is shorter than 120 s and none takes the verdict start time from after the poster was started", () => {
    for (const f of ["test/poster-hang.test.ts", "test/poster-load.test.ts", "test/helpers/poster-real.ts"]) {
      const text = readFileSync(f, "utf8");
      for (const m of text.matchAll(/until\([^\n]*,\s*([0-9_]+)\s*\)/g)) expect(Number(m[1].replace(/_/g, "")), `${f}: ${m[0]}`).toBeGreaterThanOrEqual(120_000);
      expect(text, f).not.toMatch(/Date\.now\(\)\s*-\s*5000/);
    }
    expect(readFileSync("test/helpers/poster-real.ts", "utf8")).toMatch(/WAIT_MS = 120_000/);
    expect(readFileSync("test/helpers/poster-real.ts", "utf8")).toMatch(/exit\(0\)/);
  });
});

describe("REQ-G005 a failed check shows its reason", () => {
  it("TC-G005-04 a failed test is reported with its name and the first line of its failure message, at most 300 characters, at most 5", () => {
    const one = suite(failing([{ name: "suite breaks", msg: ["AssertionError: expected 1 to be 3\n    at file.ts:1:1\n    at other.ts:2:2"] }]));
    expect(one.failures).toEqual([{ name: "suite breaks", message: "AssertionError: expected 1 to be 3" }]);
    expect(one.problems).toEqual(["1 test(s) failed: suite breaks"]);
    const long = suite(failing([{ name: "long", msg: ["E".repeat(500)] }]));
    expect(long.failures[0].message).toHaveLength(300);
    const many = suite(failing(Array.from({ length: 7 }, (_, i) => ({ name: `t${i}`, msg: [`boom ${i}`] }))));
    expect(many.failures.map((f: { name: string }) => f.name)).toEqual(["t0", "t1", "t2", "t3", "t4"]);
    expect(many.problems[0]).toMatch(/^7 test\(s\) failed: t0 \| t1/);
    expect(suite(failing([{ name: "none" }])).failures).toEqual([{ name: "none", message: "" }]);
  });

  it("TC-G005-05 a failed file without assertions reports its message, a passed suite reports no failures, and runCheck carries the failures in the report", () => {
    const fileFail = { numTotalTests: 1, numPassedTests: 1, numFailedTests: 0, testResults: [{ name: "x", status: "failed", message: "SyntaxError: bad\nmore", assertionResults: [{ title: "t", status: "passed" }] }] };
    expect(suite(fileFail).failures).toEqual([{ name: "x", message: "SyntaxError: bad" }]);
    const pass = { numTotalTests: 1, numPassedTests: 1, numFailedTests: 0, testResults: [{ name: "x", status: "passed", assertionResults: [{ title: "t", fullName: "suite t", status: "passed" }] }] };
    expect(g.suiteResult({ hidden: { status: 0, out: "" }, vitest: { status: 0, out: "" }, results: pass }).failures).toEqual([]);
    const repo = mkdtempSync(join(tmpdir(), "load-repo-"));
    const tmp = mkdtempSync(join(tmpdir(), "load-tmp-"));
    const exec = (cmd: string, args: string[], opts: { input?: string } = {}): R => {
      if (cmd === "git" && args[0] === "merge-base") return ok("a".repeat(40) + "\n");
      if (cmd === "git") return ok("");
      if (args.includes("pre-push")) return ok("req_gate pre-push: OK");
      if (args[0] === "-c") return ok(JSON.stringify({ requirements: [] }));
      if (args[0] === "scripts/check-hidden-launch.mjs") return ok("nothing refused");
      if (String(args[0]).endsWith("vitest.mjs")) {
        const out = args.find((a) => a.startsWith("--outputFile.json="))!.split("=")[1];
        const dir = args.find((a) => a.startsWith("--coverage.reportsDirectory="))!.split("=")[1];
        writeFileSync(out, JSON.stringify(failing([{ name: "suite breaks", msg: ["Error: nope\nat x"] }])));
        mkdirSync(dir, { recursive: true });
        writeFileSync(join(dir, "coverage-final.json"), "{}");
        return { status: 1, stdout: "", stderr: "" };
      }
      void opts;
      return ok();
    };
    const r = g.runCheck({ repo, base: "origin/main", head: "b".repeat(40), pinned: "/pinned", exec, tmp, py: "py" });
    expect(r.ok).toBe(false);
    expect(r.failures).toEqual([{ name: "suite breaks", message: "Error: nope" }]);
  });

  const cycleLog = (report: unknown) => {
    const lines: string[] = [];
    const calls: { path: string; body?: { description?: string } }[] = [];
    const api = (path: string, o: { method?: string; body?: { description?: string } } = {}) => {
      if (o.method === "POST") calls.push({ path, body: o.body });
      return path.startsWith(`repos/${REPO}/pulls?`) ? [{ number: 7, head: { sha: SHA, ref: "feat/x", repo: { full_name: REPO } } }] : path.includes("/statuses?") ? [] : {};
    };
    const exec = (): R => ok();
    const home = mkdtempSync(join(tmpdir(), "load-home-"));
    p.cycle({ api, exec, home, pinned: "/pinned", now: () => Date.parse("2026-12-04T20:00:00Z"), log: (l: string) => lines.push(l), check: () => report });
    return { line: lines[0], posted: calls[calls.length - 1].body!.description! };
  };

  it("TC-G005-06 the poster log holds a cut problem whole with the failures, keeps the 140-character description, and logs the same line as before when nothing was cut", () => {
    const name = "REQ-G004 simulated hangs are recovered TC-G004-16 a heartbeat left overdue by a real poster is judged hung by the real poster-health command line";
    const cut = cycleLog({ ok: false, problems: [`1 test(s) failed: ${name}`], failures: [{ name, message: "AssertionError: expected undefined to be 'gh api'" }] });
    expect(cut.posted.length).toBeLessThanOrEqual(140);
    expect(cut.line).toContain(`| all: 1 test(s) failed: ${name}`);
    expect(cut.line).toContain(`| failures: ${name}: AssertionError: expected undefined to be 'gh api'`);
    const short = cycleLog({ ok: false, problems: ["traceability: a"], failures: [] });
    expect(short.line).toBe(`PR #7 ${SHA.slice(0, 12)} failure: 1 problem(s): traceability: a`);
    const two = cycleLog({ ok: false, problems: ["traceability: a", "b"] });
    expect(two.line).toBe(`PR #7 ${SHA.slice(0, 12)} failure: 2 problem(s): traceability: a | all: traceability: a | b`);
  });
});

describe("REQ-G005 a real-poster test never fails in its cleanup", () => {
  it("TC-G005-07 cleanup ends the poster and the program it started, waits for them and removes the folder", async () => {
    const s = startPoster({ limitMs: 60_000, intervalS: 1 });
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const { hangPidFile, base } = s as any;
    expect(typeof hangPidFile).toBe("string");
    expect(await until(() => existsSync(hangPidFile), WAIT_MS), s.log()).toBe(true);
    const stuck = Number(readFileSync(hangPidFile, "utf8"));
    expect(alive(stuck)).toBe(true);
    await cleanupPosters();
    expect(alive(stuck)).toBe(false);
    expect(s.child.exitCode !== null || s.child.signalCode !== null).toBe(true);
    expect(existsSync(base)).toBe(false);
  }, 240_000);

  it("TC-G005-08 cleanup retries a locked folder and never throws when it stays locked", async () => {
    const s = startPoster({ limitMs: 60_000, intervalS: 600 });
    const tries: string[] = [];
    // Two refusals stand in for a locked folder; every try after them is a real removal. How many real tries pass before
    // Windows lets the folder go belongs to the machine, not to the cleanup, so the test checks the order and the end only,
    // at the cleanup's own pace (its 5 s budget, REQ-G005.AC3).
    await cleanupPosters({ rm: (...a: Parameters<typeof rmSync>) => { if (tries.length < 2) { tries.push("refused"); throw new Error("EPERM, Permission denied"); } tries.push("real"); return rmSync(...a); } });
    expect(tries.slice(0, 3)).toEqual(["refused", "refused", "real"]);
    expect(existsSync((s as unknown as { base: string }).base)).toBe(false);
    const t = startPoster({ limitMs: 60_000, intervalS: 600 });
    let n = 0;
    await expect(cleanupPosters({ rm: () => { n++; throw new Error("EPERM, Permission denied"); }, retryMs: 1 })).resolves.toBeUndefined();
    expect(n).toBeGreaterThan(1);
    rmSync((t as unknown as { base: string }).base, { recursive: true, force: true });
  }, 240_000);
});
