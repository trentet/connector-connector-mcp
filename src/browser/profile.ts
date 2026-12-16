import fs from "node:fs";
import path from "node:path";
import { takeProfileLease } from "./profileLease.js";

/**
 * The cold master profile and per-run clones of it.
 *
 * Every cc run gets its OWN Chrome process on its OWN copy of the master's sign-in state, so concurrent runs cannot touch
 * each other's tabs or contexts. The master is never opened by a browser while runs clone from it (a Chrome running on it
 * holds locks that make a copy unreliable). Sign-in cookies a run rotated are merged back cookie by cookie (chrome.ts) by a
 * short-lived Chrome that holds the master lock, so a clone never sees a half-written master.
 */

/** Sign-in state copied into every run's profile (paths relative to the user-data-dir). Caches, extensions and history stay behind. */
const CLONE_ENTRIES = [
  "Local State",
  "First Run",
  "Default/Preferences",
  "Default/Secure Preferences",
  "Default/Network/Cookies", // Chrome on Windows/macOS
  "Default/Network/Cookies-journal",
  "Default/Cookies", // some Chromium builds (e.g. Linux) keep the cookie DB here
  "Default/Cookies-journal",
  "Default/Network/Network Persistent State",
  "Default/Local Storage",
  "Default/Session Storage",
  "Default/IndexedDB",
  "Default/Web Data",
];
const LOCK_FILE = "cc-master.lock";
const LOCK_STALE_MS = 5 * 60_000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pidAlive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === "EPERM"; } };
/**
 * REQ-D032: Chrome holds <dir>\lockfile for as long as it runs, opened for writing with read sharing only (and deleted when it
 * closes). A read-only open therefore succeeds even while Chrome runs; only an open for writing is refused (EBUSY), so the check
 * opens it for writing. A lockfile left behind by a crash is held by no one and opens: that master is cold.
 */
export function windowsLockfileHeld(f: string): boolean {
  if (!fs.existsSync(f)) return false;
  try { fs.closeSync(fs.openSync(f, "r+")); return false; } catch (e) { return (e as NodeJS.ErrnoException).code !== "ENOENT"; }
}
/** True when a Chrome is running on this user-data-dir (so it is not a cold master). */
export function profileInUse(dir: string): boolean {
  try {
    if (process.platform === "win32") {
      return windowsLockfileHeld(path.join(dir, "lockfile"));
    }
    const link = path.join(dir, "SingletonLock"); // symlink "<host>-<pid>"
    const target = fs.readlinkSync(link);
    const pid = Number(target.split("-").pop());
    return Number.isFinite(pid) && pidAlive(pid);
  } catch { return false; }
}

/**
 * Serialize master reads/writes: first with the host's jobs through the resource manager (REQ-D022: a job may hold this
 * profile), then across cc processes with cc-master.lock (clones and write-backs are short).
 */
export async function withMasterLock<T>(master: string, fn: () => T | Promise<T>, waitMs = 60_000): Promise<T> {
  fs.mkdirSync(master, { recursive: true });
  const lease = await takeProfileLease(master);
  try { return await withFileLock(master, fn, waitMs); } finally { await lease.release(); }
}

async function withFileLock<T>(master: string, fn: () => T | Promise<T>, waitMs: number): Promise<T> {
  const lock = path.join(master, LOCK_FILE);
  const deadline = Date.now() + waitMs;
  for (;;) {
    try { fs.writeFileSync(lock, JSON.stringify({ pid: process.pid, at: Date.now() }), { flag: "wx" }); break; } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
      try {
        const cur = JSON.parse(fs.readFileSync(lock, "utf8")) as { pid?: number; at?: number };
        if (typeof cur.pid !== "number" || !pidAlive(cur.pid) || Date.now() - (cur.at ?? 0) > LOCK_STALE_MS) { fs.rmSync(lock, { force: true }); continue; }
      } catch { try { if (Date.now() - fs.statSync(lock).mtimeMs > 5000) fs.rmSync(lock, { force: true }); } catch { /* raced */ } }
      if (Date.now() > deadline) throw new Error(`timed out waiting for the master profile lock (${lock})`);
      await sleep(200);
    }
  }
  try { return await fn(); } finally { try { fs.rmSync(lock, { force: true }); } catch { /* best effort */ } }
}

function copyEntry(from: string, to: string): boolean {
  if (!fs.existsSync(from)) return false;
  fs.mkdirSync(path.dirname(to), { recursive: true });
  fs.cpSync(from, to, { recursive: true, force: true });
  return true;
}

/** Error codes Windows gives for a file another process holds open without sharing (a running Chrome's cookie database). */
const BUSY_CODES = new Set(["EBUSY", "EPERM", "EACCES"]);
/** How long a clone keeps retrying a busy master file (REQ-D028): Windows releases a Chrome's files a moment after it exits. */
export function cloneBusyWaitMs(): number {
  const n = Number(process.env.CC_CLONE_BUSY_WAIT_MS);
  return Number.isFinite(n) && n >= 0 ? n : 5000;
}
const inUse = (master: string, why: string) => new Error(`master profile ${master} is in use by a running Chrome (${why}). cc needs a COLD master (nothing running on it); use cc's own master profile (CC_BROWSER_MASTER, default <helm base>/browser-master); see README "Full walkthrough, step 1 to done"`);

/**
 * Copy the master's sign-in state into a fresh user-data-dir (under the master lock, so no merge is mid-write).
 * REQ-D028: on Windows a running Chrome may hold the cookie database while its lockfile check reads free, and a Chrome that
 * has just exited releases its files a moment later. A copy that meets a busy file is retried, whole, for up to
 * cloneBusyWaitMs(); a file still busy after that is a master in use, refused with the COLD master error.
 */
export async function cloneProfile(master: string, dest: string): Promise<void> {
  if (!fs.existsSync(master)) throw new Error(`master profile ${master} does not exist; run "cc browser seed" first (README "Full walkthrough, step 1 to done")`);
  await withMasterLock(master, async () => {
    if (profileInUse(master)) throw inUse(master, "its lockfile is held");
    const deadline = Date.now() + cloneBusyWaitMs();
    for (;;) {
      try {
        for (const e of CLONE_ENTRIES) copyEntry(path.join(master, e), path.join(dest, e));
        return;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code ?? "";
        if (!BUSY_CODES.has(code)) throw err;
        if (Date.now() >= deadline) throw inUse(master, `${code} copying its files`);
        await new Promise((r) => setTimeout(r, 250));
      }
    }
  });
}

/** Remove a run's temp profile (files are released a moment after Chrome exits on Windows, so retry). */
export function removeProfile(dir: string): void {
  try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 300 }); } catch { /* leftovers are in the OS temp dir */ }
}
