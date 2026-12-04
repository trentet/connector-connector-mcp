// Starts a real cc/req-gate poster process (scripts/status-poster.mjs) over a local origin with a gh that never answers,
// and runs the real poster-health command line on what it wrote. Shared by test/poster-hang.test.ts (REQ-G004) and
// test/poster-load.test.ts (REQ-G005).
import { spawn, spawnSync } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export const ROOT = resolve(".");
export const iso = (ms: number) => new Date(ms).toISOString();
/** How long a real-poster test waits for the poster to reach a phase. */
export const WAIT_MS = 120_000;

const scratch: string[] = [];
const kids: ChildProcess[] = [];

/** Ends every poster started here and removes its folders. Call it from afterEach. */
export function cleanupPosters() {
  for (const k of kids.splice(0)) { try { k.kill("SIGKILL"); } catch { /* already gone */ } }
  for (const d of scratch.splice(0)) rmSync(d, { recursive: true, force: true });
}

/** A real poster process (scripts/status-poster.mjs) over a local origin, with a gh that never answers.
 *  slowCheckoutMs: how long the pinned copy's git checkout takes before the poster's first call (a machine busy with other work). */
export function startPoster(o: { limitMs: number; intervalS: number; slowCheckoutMs?: number }) {
  const git = (cwd: string, ...a: string[]) => spawnSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a], { cwd, encoding: "utf8" });
  const base = mkdtempSync(join(tmpdir(), "poster-real-"));
  scratch.push(base);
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
  if (o.slowCheckoutMs) {
    const hook = join(pinned, ".git", "hooks", "post-checkout");
    writeFileSync(hook, `#!/bin/sh\nexec "${process.execPath.replace(/\\/g, "/")}" -e "setTimeout(()=>{},${o.slowCheckoutMs})"\n`);
    chmodSync(hook, 0o755);
  }
  const hang = join(base, "hang.mjs");
  // Outlives every wait of the tests; ends with its poster, so that no stuck program is left behind when a test kills the poster.
  writeFileSync(hang, "setInterval(() => { try { process.kill(process.ppid, 0); } catch { process.exit(0); } }, 500);\nsetTimeout(() => process.exit(0), 600000);\n");
  const spawnedAt = Date.now();
  const child = spawn(process.execPath, [join(ROOT, "scripts", "status-poster.mjs"), "--home", poster, "--pinned", pinned, "--interval", String(o.intervalS)], {
    env: { ...process.env, CC_POSTER_GH: JSON.stringify([process.execPath, hang]), CC_POSTER_LIMIT_MS: String(o.limitMs) },
    stdio: "ignore",
    windowsHide: true,
  });
  kids.push(child);
  const hb = () => { try { return JSON.parse(readFileSync(join(poster, "heartbeat.json"), "utf8")); } catch { return null; } };
  const log = () => { try { return readFileSync(join(poster, "logs", "poster.log"), "utf8"); } catch { return ""; } };
  return { child, poster, hb, log, spawnedAt };
}

export async function until(f: () => boolean, ms: number) {
  const end = Date.now() + ms;
  while (!f() && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
  return f();
}

/** The start time a test gives the verdict command for a poster it started: taken just before the process was started, never from after the poster reached a phase. */
export const startedFor = (s: { spawnedAt: number }) => iso(s.spawnedAt - 1000);

/** The real poster-health command line on the poster's own folder; `now` (ISO) makes a heartbeat as old as wanted. */
export function judge(s: ReturnType<typeof startPoster>, now?: string) {
  return spawnSync(process.execPath, [join(ROOT, "scripts", "poster-health.mjs"), "--home", s.poster, "--pid", String(s.child.pid), "--started", startedFor(s), ...(now ? ["--now", now] : [])], { encoding: "utf8" });
}
