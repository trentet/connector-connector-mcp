// poster-health.mjs (REQ-G004): the heartbeat of the cc/req-gate status poster and the verdict its watchdog takes from it.
//   node scripts/poster-health.mjs --home <state folder> --pid <poster pid> --started <poster start time, ISO> [--grace <seconds>] [--now <ISO>]
// The poster writes heartbeat.json in its home folder before every call and every idle wait, naming the time by which it will
// have written the next one (mustBeatBy). A poster that is idle, or busy inside a call within its limit, is therefore told
// apart from one that is stuck. Prints one JSON line; exit code 0 healthy, 3 hung, 2 usage.
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const HEARTBEAT_FILE = "heartbeat.json";
/** How long past mustBeatBy the watchdog waits before it calls the poster hung. */
export const WATCH_GRACE_MS = 30_000;
/** How long a new poster may take to write its first heartbeat. */
export const STARTUP_GRACE_MS = 120_000;
/** A heartbeat written by this process cannot start before the process did (clock rounding aside). */
const SKEW_MS = 2000;

/**
 * How long a refused rename of the heartbeat is tried again (REQ-G007.AC1). Windows refuses a rename over a file that another
 * process has open at that moment (a reader, an antivirus scan) with EPERM, EBUSY or EACCES; such a hold lasts milliseconds.
 * 2 s keeps a retried beat far inside the watchdog's 30 s grace (WATCH_GRACE_MS). A hold can outlast 2 s on a machine under
 * heavy load (the W540 lost 1 of 200 beats that way on 5 Dec 2026), so a beat still refused then is kept and tried again in
 * the background every 10 ms until it lands or a newer beat replaces it.
 */
export const HEARTBEAT_RETRY_MS = 2000;
const SHARING_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** The beat kept after its retry window, per heartbeat file: the handle of its next try (REQ-G007.AC1). */
const kept = new Map();
const background = (f, ms) => { const t = setTimeout(f, ms); t.unref?.(); return t; };

/**
 * Writes the heartbeat atomically: a temporary file in the same folder, then a rename over the old one. A rename refused
 * because another process holds the file is tried again every 10 ms for up to retryMs; a beat still refused then is kept
 * and tried again every 10 ms in the background (later) until it lands, and a newer beat replaces the one kept (cancel).
 * Any other error is thrown and the temporary file removed (REQ-G007.AC1).
 */
export function writeHeartbeat(home, heartbeat, { fs = { writeFileSync, renameSync, rmSync }, retryMs = HEARTBEAT_RETRY_MS, now = Date.now, later = background, cancel = clearTimeout } = {}) {
  mkdirSync(home, { recursive: true });
  const file = join(home, HEARTBEAT_FILE);
  const tmp = `${file}.${process.pid}.tmp`;
  if (kept.has(file)) {
    cancel(kept.get(file));
    kept.delete(file);
  }
  const end = now() + retryMs;
  try {
    fs.writeFileSync(tmp, JSON.stringify(heartbeat));
    for (;;) {
      try {
        fs.renameSync(tmp, file);
        return;
      } catch (e) {
        if (!SHARING_CODES.has(e && e.code) || cannotBeReplaced(fs, file)) throw e;
        if (now() > end) {
          keepTrying(file, tmp, fs, later);
          return;
        }
        pause(10);
      }
    }
  } catch (e) {
    fs.rmSync(tmp, { force: true });
    throw e;
  }
}

/**
 * A folder or a read-only file at heartbeat.json can never be replaced. Windows refuses that rename with the same code as a
 * rename over a file another process holds, so what sits at the path tells the two apart (REQ-G007.AC1).
 */
function cannotBeReplaced(fs, file) {
  try {
    const s = (fs.statSync ?? statSync)(file);
    return s.isDirectory() || (s.mode & 0o200) === 0;
  } catch {
    return false;
  }
}

/** Tries the kept beat again every 10 ms until it lands; one refused for another reason is dropped (the next beat writes anew). */
function keepTrying(file, tmp, fs, later) {
  const attempt = () => {
    try {
      fs.renameSync(tmp, file);
      kept.delete(file);
    } catch (e) {
      if (SHARING_CODES.has(e && e.code) && !cannotBeReplaced(fs, file)) {
        kept.set(file, later(attempt, 10));
        return;
      }
      kept.delete(file);
      fs.rmSync(tmp, { force: true });
    }
  };
  kept.set(file, later(attempt, 10));
}

/** The heartbeat on disk, or null when there is none or it cannot be read. */
export function readHeartbeat(home) {
  try {
    const hb = JSON.parse(readFileSync(join(home, HEARTBEAT_FILE), "utf8"));
    return hb && typeof hb === "object" ? hb : null;
  } catch {
    return null;
  }
}

/** beat(phase, dueInMs): records that the poster is at `phase` and will beat again within dueInMs. Never throws. */
export function makeBeat({ home, pid, startedAt, now = () => new Date(), stats = { cycles: 0, lastCycleAt: null }, onError = () => {} }) {
  return (phase, dueInMs) => {
    const t = now().getTime();
    try {
      writeHeartbeat(home, { pid, startedAt, beatAt: new Date(t).toISOString(), phase, mustBeatBy: new Date(t + dueInMs).toISOString(), cycles: stats.cycles, lastCycleAt: stats.lastCycleAt });
    } catch (e) {
      onError(e);
    }
  };
}

/**
 * The watchdog's verdict on one poster (REQ-G004.AC4). `startedAt` is the process's own start time; `now` is epoch ms.
 * -> { state: "ok" | "hung", reason, phase, overdueS }
 */
export function verdict({ heartbeat, pid, startedAt, now = Date.now(), graceMs = WATCH_GRACE_MS, startupMs = STARTUP_GRACE_MS }) {
  const started = Date.parse(startedAt);
  const due = heartbeat ? Date.parse(heartbeat.mustBeatBy) : NaN;
  const mine = heartbeat && heartbeat.pid === pid && Number.isFinite(due) && Date.parse(heartbeat.startedAt) >= started - SKEW_MS;
  if (!mine) {
    const age = now - started;
    return age > startupMs
      ? { state: "hung", reason: `no heartbeat from pid ${pid} ${Math.round(age / 1000)} s after it started`, phase: null, overdueS: Math.round((age - startupMs) / 1000) }
      : { state: "ok", reason: `starting: no heartbeat from pid ${pid} yet`, phase: null, overdueS: 0 };
  }
  const overdue = now - due;
  const overdueS = Math.max(0, Math.round(overdue / 1000));
  return overdue > graceMs
    ? { state: "hung", reason: `heartbeat overdue by ${overdueS} s (phase ${heartbeat.phase}, due ${heartbeat.mustBeatBy})`, phase: heartbeat.phase, overdueS }
    : { state: "ok", reason: "heartbeat current", phase: heartbeat.phase, overdueS };
}

export function main(argv, { log = console.log, clock = () => Date.now() } = {}) {
  const opt = (k) => { const i = argv.indexOf(k); return i >= 0 ? argv[i + 1] : undefined; };
  const home = opt("--home");
  const pid = Number(opt("--pid"));
  const startedAt = opt("--started");
  const at = opt("--now");
  const grace = opt("--grace");
  const now = at ? Date.parse(at) : clock();
  if (!home || !Number.isInteger(pid) || pid <= 0 || !Number.isFinite(Date.parse(startedAt)) || !Number.isFinite(now) || (grace !== undefined && !(Number(grace) >= 0))) {
    log("usage: node scripts/poster-health.mjs --home <state folder> --pid <poster pid> --started <ISO start time> [--grace <seconds>] [--now <ISO>]");
    return 2;
  }
  const v = verdict({ heartbeat: readHeartbeat(home), pid, startedAt, now, ...(grace !== undefined ? { graceMs: Number(grace) * 1000 } : {}) });
  log(JSON.stringify({ ...v, pid }));
  return v.state === "ok" ? 0 : 3;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exit(main(process.argv.slice(2)));
}
