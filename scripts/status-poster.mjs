// status-poster.mjs (REQ-G003): the self-hosted service that posts the cc/req-gate commit status on pull request heads.
//   node scripts/status-poster.mjs --home <state folder> [--once] [--interval <seconds>]
// Every interval: refresh this copy of main (the pinned gate), list every open pull request, whatever its base, and for each head:
//   same-repository head without a final cc/req-gate status -> pending, run change-gate.mjs on a worktree, success/failure;
//   fork head (or head repository gone) -> failure "not run" once; its code is never fetched or run (REQ-G003.AC6).
// It runs on whichever host trentet/helm-fleet-deployments inventory/components.json names for cc-req-gate-poster.
// GitHub is reached through gh (logged in on that host); the token never leaves gh. One log line per check (AC9).
// REQ-G004: every call it starts has a hard time limit, and it writes a heartbeat (heartbeat.json) before every call and every
// idle wait, which its watchdog (scripts/run-req-gate-poster.ps1, scripts/poster-health.mjs) uses to restart a hung poster.
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CONTEXT, sh, statusFromReport } from "./change-gate.mjs";
import { makeBeat } from "./poster-health.mjs";

export const REPO = "trentet/connector-connector-mcp";
export const STALE_MS = 30 * 60 * 1000;
export const FORK_DESCRIPTION = "not run: fork pull requests never run on the self-hosted gate; push the branch to trentet/connector-connector-mcp";
const HERE = dirname(fileURLToPath(import.meta.url));

/** The hard limit of each kind of call the poster starts, in ms (REQ-G004.AC1). */
export const LIMITS_MS = { api: 60_000, gitLocal: 120_000, gitFetch: 300_000, gitClone: 600_000, npmCi: 900_000, npmInstall: 300_000, gate: 45 * 60_000, other: 300_000 };
/** A beat before a call says the next beat is due after the call's limit plus this; an idle wait adds IDLE_GRACE_MS to the interval. */
export const BEAT_GRACE_MS = 60_000;
export const IDLE_GRACE_MS = 120_000;

/** The limit of one call; CC_POSTER_LIMIT_MS (a positive number of ms) replaces every limit, for tests and trials. */
export function limitFor(cmd, args = [], env = process.env) {
  const forced = Number(env.CC_POSTER_LIMIT_MS);
  if (Number.isFinite(forced) && forced > 0) return forced;
  const first = String(args[0] ?? "");
  if (cmd === "gh") return LIMITS_MS.api;
  if (cmd === "git") return first === "clone" ? LIMITS_MS.gitClone : first === "fetch" ? LIMITS_MS.gitFetch : LIMITS_MS.gitLocal;
  if (cmd === "node" && first.endsWith("change-gate.mjs")) return LIMITS_MS.gate;
  if (cmd === "node" && args[1] === "ci") return LIMITS_MS.npmCi;
  if (cmd === "node" && args[1] === "install") return LIMITS_MS.npmInstall;
  return LIMITS_MS.other;
}

const secs = (ms) => `${+(ms / 1000).toFixed(1)} s`;
const scrub = (t) => String(t).replace(/gh[pousr]_\w+|github_pat_\w+/g, "[redacted]");

/** The gh program: "gh", or the JSON list in CC_POSTER_GH (a program and its leading arguments; tests and trials only). */
function ghCommand(env) {
  try {
    const a = env.CC_POSTER_GH ? JSON.parse(env.CC_POSTER_GH) : null;
    if (Array.isArray(a) && a.length > 0 && a.every((x) => typeof x === "string")) return a;
  } catch { /* a malformed value means plain gh */ }
  return ["gh"];
}

/** The GitHub API through gh, without a window (E13), with a hard limit (REQ-G004.AC1); a call that passes it is killed and throws "timed out after N s". */
export function ghApi(path, { method = "GET", body = null } = {}, run = execFileSync, env = process.env) {
  const [bin, ...lead] = ghCommand(env);
  const limit = limitFor("gh", ["api"], env);
  const args = [...lead, "api", "-X", method, path, ...(body ? ["--input", "-"] : [])];
  let out;
  try {
    out = run(bin, args, { encoding: "utf8", input: body ? JSON.stringify(body) : undefined, stdio: ["pipe", "pipe", "pipe"], windowsHide: true, timeout: limit, killSignal: "SIGKILL" });
  } catch (e) {
    if (e && e.code === "ETIMEDOUT") throw new Error(`gh api ${method} ${path} timed out after ${secs(limit)}`);
    const last = String((e && e.stderr) || (e && e.message) || e).split(/\r?\n/).map((l) => l.trim()).filter(Boolean).pop() || "no output";
    throw new Error(scrub(`gh api ${method} ${path} failed: ${last}`));
  }
  return out.trim() ? JSON.parse(out) : {};
}

const phaseOf = (cmd, args) => (cmd === "node" ? `node ${basename(String(args[0] ?? ""))}` : `${cmd} ${args[0] ?? ""}`).trim();

/**
 * exec with a hard limit on every call (REQ-G004.AC1): the limit is passed as opts.timeout (sh() kills the call with SIGKILL when it
 * passes), git never waits for a credential prompt, and beat(phase, dueInMs) runs before the call.
 */
export function bounded(exec, beat, env = process.env) {
  return (cmd, args, opts = {}) => {
    const timeout = opts.timeout ?? limitFor(cmd, args, env);
    beat(phaseOf(cmd, args), timeout + BEAT_GRACE_MS);
    const o = { ...opts, timeout };
    if (cmd === "git") o.env = { ...(opts.env || process.env), GIT_TERMINAL_PROMPT: "0" };
    return exec(cmd, args, o);
  };
}

/** "same" when the head is a branch of this repository, else "fork" (also when the head repository is gone). */
export function classify(pr, repo = REPO) {
  return pr && pr.head && pr.head.repo && pr.head.repo.full_name === repo ? "same" : "fork";
}

/** What to do with each open pull request (REQ-G003.AC6, AC8). statusesOf(sha) lists the head's statuses, newest first. */
export function plan(prs, statusesOf, now = Date.now(), repo = REPO) {
  const out = [];
  for (const pr of prs) {
    const sha = pr.head.sha;
    const st = (statusesOf(sha) || []).find((s) => s.context === CONTEXT) || null;
    const kind = classify(pr, repo);
    if (kind === "fork") {
      out.push({ pr: pr.number, sha, action: st ? "skip" : "fork" });
      continue;
    }
    if (!st) out.push({ pr: pr.number, sha, action: "check" });
    else if (st.state === "pending" && now - Date.parse(st.updated_at || st.created_at) > STALE_MS) out.push({ pr: pr.number, sha, action: "check" });
    else out.push({ pr: pr.number, sha, action: "skip" });
  }
  return out;
}

/** Checks one same-repository head on a worktree (REQ-G003.AC7). Returns the change-gate report; never throws. */
export function checkCommit({ pr, home, pinned, exec = sh, npmCli = join(dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js"), repo = REPO, beat = () => {} }) {
  const work = join(home, "work");
  const sha = pr.head.sha;
  const wt = join(home, "wt", sha.slice(0, 12));
  const out = join(home, "wt", `${sha.slice(0, 12)}.json`);
  const fail = (step, r) => ({ ok: false, head: sha, problems: [`setup: ${step} failed (exit ${r.status}): ${String(r.stderr || r.stdout).trim().split(/\r?\n/).pop() || ""}`.slice(0, 300)] });
  const git = (...a) => exec("git", a, { cwd: work });
  try {
    if (!existsSync(join(work, ".git"))) {
      mkdirSync(home, { recursive: true });
      const c = exec("git", ["clone", "--quiet", "-c", "core.autocrlf=false", `https://github.com/${repo}.git`, work], { cwd: home });
      if (c.status !== 0) return fail("clone", c);
    }
    // The committed bytes are checked as they are: no CRLF conversion (check:hidden-launch pins its own hash).
    git("config", "core.autocrlf", "false");
    // Only this repository's own branches are fetched: never refs/pull/*, so a fork's code never reaches the gate host.
    const f = git("fetch", "--quiet", "origin", "+refs/heads/main:refs/remotes/origin/main", `+refs/heads/${pr.head.ref}:refs/remotes/origin/${pr.head.ref}`);
    if (f.status !== 0) return fail("fetch", f);
    const has = git("cat-file", "-e", `${sha}^{commit}`);
    if (has.status !== 0) return { ok: false, head: sha, problems: [`setup: head ${sha.slice(0, 12)} is not on branch ${pr.head.ref} any more`] };
    rmSync(wt, { recursive: true, force: true });
    git("worktree", "prune");
    const w = git("worktree", "add", "--detach", "--force", wt, sha);
    if (w.status !== 0) return fail("worktree", w);
    const ci = exec("node", [npmCli, "ci", "--no-audit", "--no-fund"], { cwd: wt });
    if (ci.status !== 0) return fail("npm ci", ci);
    const vfile = join(wt, "node_modules", "vitest", "package.json");
    const ver = existsSync(vfile) ? JSON.parse(readFileSync(vfile, "utf8")).version : null;
    if (!ver) return { ok: false, head: sha, problems: ["setup: vitest is not installed by the head's package-lock.json"] };
    const cov = exec("node", [npmCli, "install", "--no-save", "--no-audit", "--no-fund", `@vitest/coverage-v8@${ver}`], { cwd: wt });
    if (cov.status !== 0) return fail("coverage tool install", cov);
    const r = exec("node", [join(pinned, "scripts", "change-gate.mjs"), "--repo", wt, "--base", "origin/main", "--head", sha, "--out", out, "--pinned", pinned], { cwd: wt });
    if (!existsSync(out)) return fail("change-gate", r);
    return JSON.parse(readFileSync(out, "utf8"));
  } finally {
    git("worktree", "remove", "--force", wt);
    beat("remove worktree", LIMITS_MS.other + BEAT_GRACE_MS);
    rmSync(wt, { recursive: true, force: true });
    rmSync(out, { force: true });
  }
}

/** One poll: refresh the pinned copy, then check or mark every open pull request head. Returns what it did. */
export function cycle({ env = process.env, api = (p, o) => ghApi(p, o, execFileSync, env), exec = sh, home, pinned = resolve(HERE, ".."), now = Date.now, log = () => {}, check = checkCommit, repo = REPO, beat = () => {} }) {
  const run = bounded(exec, beat, env);
  const gh = (path, o) => { beat("gh api", limitFor("gh", ["api"], env) + BEAT_GRACE_MS); return api(path, o); };
  run("git", ["fetch", "--quiet", "origin", "main"], { cwd: pinned });
  run("git", ["checkout", "--quiet", "--detach", "origin/main"], { cwd: pinned });
  const prs = gh(`repos/${repo}/pulls?state=open&per_page=100`);
  const steps = plan(prs, (sha) => gh(`repos/${repo}/commits/${sha}/statuses?per_page=100`), now(), repo);
  const done = [];
  for (const s of steps) {
    const pr = prs.find((p) => p.number === s.pr);
    if (s.action === "skip") continue;
    if (s.action === "fork") {
      gh(`repos/${repo}/statuses/${s.sha}`, { method: "POST", body: { state: "failure", context: CONTEXT, description: FORK_DESCRIPTION.slice(0, 140) } });
      log(`PR #${s.pr} ${s.sha.slice(0, 12)} fork: failure, not run`);
      done.push({ ...s, state: "failure" });
      continue;
    }
    gh(`repos/${repo}/statuses/${s.sha}`, { method: "POST", body: { state: "pending", context: CONTEXT, description: "checking on the gate host: req_gate, full test suite, changed-line coverage" } });
    const report = check({ pr, home, pinned, exec: run, repo, beat });
    const status = statusFromReport(report);
    gh(`repos/${repo}/statuses/${s.sha}`, { method: "POST", body: status });
    // The 140 characters of the status description can cut the reason: the log keeps every problem whole, and the failed tests' own messages (REQ-G005.AC2).
    const probs = report.problems || [];
    const cut = probs.length === 1 && `1 problem(s): ${probs[0]}`.length > 140;
    const why = (report.failures || []).map((f) => `${f.name}: ${f.message}`).join("; ");
    log(scrub(`PR #${s.pr} ${s.sha.slice(0, 12)} ${status.state}: ${status.description}${probs.length > 1 || cut ? ` | all: ${probs.join(" | ")}` : ""}${status.state === "failure" && why ? ` | failures: ${why}` : ""}`));
    done.push({ ...s, state: status.state, description: status.description });
  }
  return done;
}

export function writeState(home, state) {
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, "state.json"), JSON.stringify(state, null, 2));
}

export function logTo(home) {
  const dir = join(home, "logs");
  mkdirSync(dir, { recursive: true });
  return (line) => appendFileSync(join(dir, "poster.log"), `${new Date().toISOString()} ${line}\n`);
}

/** The service: state file, then cycles forever (or once). sleep is injected for tests. A heartbeat is written before every call and every idle wait (REQ-G004.AC3). */
export async function main(argv, { cycleFn = cycle, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), pid = process.pid, now = () => new Date(), env = process.env } = {}) {
  const opt = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
  const home = opt("--home");
  if (!home) { console.error("usage: node scripts/status-poster.mjs --home <state folder> [--once] [--interval <seconds>] [--pinned <folder>]"); return 2; }
  const interval = Number(opt("--interval") || 60) * 1000;
  const pinned = opt("--pinned");
  const log = logTo(home);
  const startedAt = now().toISOString();
  writeState(home, { pid, startedAt, context: CONTEXT, repo: REPO });
  log(`poster started pid ${pid}`);
  const stats = { cycles: 0, lastCycleAt: null };
  let warned = false;
  const beat = makeBeat({ home, pid, startedAt, now, stats, onError: (e) => { if (!warned) { warned = true; log(`heartbeat not written: ${scrub(String(e && e.message ? e.message : e).split(/\r?\n/)[0].slice(0, 200))}`); } } });
  beat("start", interval + IDLE_GRACE_MS);
  for (;;) {
    try {
      cycleFn({ home, log, beat, env, ...(pinned ? { pinned: resolve(pinned) } : {}) });
    } catch (e) {
      log(`cycle error: ${scrub(String(e && e.message ? e.message : e).split(/\r?\n/)[0].slice(0, 300))}`);
    }
    stats.cycles++;
    stats.lastCycleAt = now().toISOString();
    if (argv.includes("--once")) return 0;
    beat("idle", interval + IDLE_GRACE_MS);
    await sleep(interval);
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).then((c) => process.exit(c));
}
