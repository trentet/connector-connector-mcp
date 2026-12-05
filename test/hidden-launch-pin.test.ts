// @reqs REQ-G006
// The pinned hidden-launch check (scripts/check-hidden-launch.mjs, helm-host-kit E13) is the current release and never
// passes a start it did not check (helm-host-kit SI-32: v0.2.1 exited 0 having checked nothing when started through a link).
import { describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const FILE = resolve("scripts/check-hidden-launch.mjs");
const URL_ = pathToFileURL(FILE).href;

type Load = { mod: Record<string, unknown>; code: number | string | undefined; out: string; err: string };

// Loads the module afresh as if node had been started with argv[1] and the given arguments, capturing what it writes.
async function loadAs(argv1: string | undefined, rest: string[] = []): Promise<Load> {
  const argv = process.argv;
  const code = process.exitCode;
  const ow = process.stdout.write.bind(process.stdout);
  const ew = process.stderr.write.bind(process.stderr);
  const out: string[] = [];
  const err: string[] = [];
  process.argv = argv1 === undefined ? [argv[0]] : [argv[0], argv1, ...rest];
  process.exitCode = undefined;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (process.stdout as any).write = (s: unknown) => { out.push(String(s)); return true; };
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (process.stderr as any).write = (s: unknown) => { err.push(String(s)); return true; };
  try {
    vi.resetModules();
    const mod = (await import("../scripts/check-hidden-launch.mjs")) as Record<string, unknown>;
    return { mod, code: process.exitCode, out: out.join(""), err: err.join("") };
  } finally {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (process.stdout as any).write = ow;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (process.stderr as any).write = ew;
    process.argv = argv;
    process.exitCode = code;
  }
}

describe("REQ-G006 the pinned hidden-launch check is current and never passes a start it did not check", () => {
  it("TC-G006-01 the copy matches the recorded sha256, the record names v0.2.6 and both files are kept at LF", () => {
    const have = createHash("sha256").update(readFileSync(FILE)).digest("hex");
    const record = readFileSync(resolve("scripts/check-hidden-launch.sha256"), "utf8");
    expect(record.match(/^[0-9a-f]{64}/)?.[0]).toBe(have);
    expect(record).toContain("helm-host-kit v0.2.6 tools/check-hidden-launch.mjs");
    expect(readFileSync(FILE, "utf8")).not.toContain("\r");
    const attrs = readFileSync(resolve(".gitattributes"), "utf8");
    expect(attrs).toMatch(/^scripts\/check-hidden-launch\.mjs text eol=lf$/m);
    expect(attrs).toMatch(/^scripts\/check-hidden-launch\.sha256 text eol=lf$/m);
  });

  it("TC-G006-02 started by its own path the copy checks an empty folder, writes nothing refused and exits 0", async () => {
    const empty = mkdtempSync(join(tmpdir(), "cc-hidden-launch-"));
    const r = await loadAs(realpathSync(FILE), [empty]);
    expect(r.out).toContain("check-hidden-launch: nothing refused");
    expect(r.err).toBe("");
    expect(r.code).toBe(0);
  });

  it("TC-G006-03 a start through a link, or in another letter case on Windows, is judged a start of this file", async () => {
    const { mod } = await loadAs(undefined);
    const startDecision = mod.startDecision as (u: string, a?: string, o?: object) => string;
    const P = (...s: string[]) => join(resolve("/"), ...s);
    const linked = P("opt", "kit", "current", "check-hidden-launch.mjs");
    const target = P("opt", "kit", "v0.2.6", "check-hidden-launch.mjs");
    const real = (p: string) => (p === linked ? target : p);
    expect(startDecision(pathToFileURL(target).href, linked, { real, platform: "linux" })).toBe("run");
    const same = (p: string) => p;
    expect(startDecision(pathToFileURL(FILE).href, FILE.toUpperCase(), { real: same, platform: "win32" })).toBe("run");
  });

  it("TC-G006-04 started as a check-hidden-launch.mjs it cannot match the copy checks nothing and exits 2", async () => {
    const elsewhere = join(tmpdir(), "no-such-folder-cc", "check-hidden-launch.mjs");
    const r = await loadAs(elsewhere, ["."]);
    expect(r.code).toBe(2);
    expect(r.err).toContain("nothing was checked");
    expect(r.out).toBe("");
  });

  it("TC-G006-05 imported by another program, or with no started path, the copy runs nothing", async () => {
    const other = await loadAs(join(tmpdir(), "some-other-program.mjs"), ["."]);
    expect(other.code).toBeUndefined();
    expect(other.out + other.err).toBe("");
    const none = await loadAs(undefined);
    expect(none.code).toBeUndefined();
    expect(none.out + none.err).toBe("");
    expect(typeof other.mod.startDecision).toBe("function");
  });
});