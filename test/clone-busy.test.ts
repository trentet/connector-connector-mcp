// @reqs REQ-D028
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cloneProfile } from "../src/browser/profile.js";

// REQ-D028: a clone that meets a busy master file (Windows EBUSY) retries, and refuses a master still busy as in use.
const tmp = (p: string) => fs.mkdtempSync(path.join(os.tmpdir(), p));
function master(): string {
  const m = tmp("cc-busy-master-");
  fs.mkdirSync(path.join(m, "Default", "Network"), { recursive: true });
  fs.writeFileSync(path.join(m, "Default", "Network", "Cookies"), "cookies");
  fs.writeFileSync(path.join(m, "Local State"), "{}");
  return m;
}
const busy = () => Object.assign(new Error("EBUSY: resource busy or locked, copyfile"), { code: "EBUSY" });

afterEach(() => { vi.restoreAllMocks(); delete process.env.CC_CLONE_BUSY_WAIT_MS; delete process.env.HELM_BROKER_URL; delete process.env.HELM_BROKER_KEY; });

describe("REQ-D028 a busy master file on Windows", () => {
  it("TC-D028-01 a file busy for a moment (a Chrome that just exited) is retried and the clone completes", async () => {
    const m = master(), dest = tmp("cc-busy-dest-");
    const real = fs.cpSync.bind(fs);
    let fails = 2;
    vi.spyOn(fs, "cpSync").mockImplementation(((a: string, b: string, o?: fs.CopySyncOptions) => { if (fails > 0) { fails--; throw busy(); } return real(a, b, o); }) as typeof fs.cpSync);
    process.env.CC_CLONE_BUSY_WAIT_MS = "5000";
    await cloneProfile(m, dest);
    expect(fs.readFileSync(path.join(dest, "Default", "Network", "Cookies"), "utf8")).toBe("cookies");
    expect(fs.existsSync(path.join(dest, "Local State"))).toBe(true);
  });

  it("TC-D028-02 a file still busy after the wait is a master in use, refused with the COLD master error", async () => {
    const m = master(), dest = tmp("cc-busy-dest-");
    vi.spyOn(fs, "cpSync").mockImplementation((() => { throw busy(); }) as typeof fs.cpSync);
    process.env.CC_CLONE_BUSY_WAIT_MS = "600";
    await expect(cloneProfile(m, dest)).rejects.toThrow(/in use by a running Chrome \(EBUSY copying its files\).*COLD master/);
    expect(fs.existsSync(path.join(m, "cc-master.lock"))).toBe(false); // the master lock is given back
  });

  it("TC-D028-03 any other copy error is not retried and comes through as it was", async () => {
    const m = master(), dest = tmp("cc-busy-dest-");
    let calls = 0;
    vi.spyOn(fs, "cpSync").mockImplementation((() => { calls++; throw Object.assign(new Error("ENOSPC: no space left"), { code: "ENOSPC" }); }) as typeof fs.cpSync);
    await expect(cloneProfile(m, dest)).rejects.toThrow(/ENOSPC/);
    expect(calls).toBe(1);
  });
});
