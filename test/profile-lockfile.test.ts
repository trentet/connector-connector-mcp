// @reqs REQ-D032
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { chromium } from "patchright";
import { describe, expect, it } from "vitest";
import { launchChrome, shutdownChrome } from "../src/browser/chrome.js";
import { cloneProfile, profileInUse, windowsLockfileHeld } from "../src/browser/profile.js";

/** CC_TEST_CHROME, else patchright's own Chromium when it is installed, so the change gate runs this case on its host. */
const CHROME = process.env.CC_TEST_CHROME ?? [chromium.executablePath()].find((p) => fs.existsSync(p));
const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));

describe("REQ-D032 a master that a running Chrome has open is refused every time", () => {
  it.skipIf(process.platform !== "win32" || !CHROME)("TC-D032-01 a running Chrome's lockfile reads as held, and the clone is refused before any file is copied", async () => {
    const master = tmp("cc-d032-");
    process.env.CC_CHROME_PATH = CHROME;
    process.env.CC_CHROME_EXTRA_ARGS = "--headless=new --no-sandbox --disable-gpu";
    process.env.CC_CLONE_BUSY_WAIT_MS = "0"; // no retry on a busy cookie file: only the lockfile check may refuse
    const l = await launchChrome(master, 9700);
    try {
      for (let i = 0; i < 10; i++) expect(profileInUse(master)).toBe(true);
      const dest = tmp("cc-d032-dest-");
      await expect(cloneProfile(master, dest)).rejects.toThrow(/its lockfile is held/);
      expect(fs.readdirSync(dest)).toEqual([]);
    } finally {
      await shutdownChrome(undefined, l.child, l.exited);
      for (const k of ["CC_CHROME_PATH", "CC_CHROME_EXTRA_ARGS", "CC_CLONE_BUSY_WAIT_MS"]) delete process.env[k];
    }
  }, 60000);

  it("TC-D032-02 a lockfile that no process holds (left by a crash) and a missing lockfile read as free", () => {
    const dir = tmp("cc-d032-stale-");
    const f = path.join(dir, "lockfile");
    expect(windowsLockfileHeld(f)).toBe(false);
    fs.writeFileSync(f, "");
    expect(windowsLockfileHeld(f)).toBe(false);
  });
});
