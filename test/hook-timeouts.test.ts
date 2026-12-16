// @reqs REQ-D030
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * vitest gives a hook 10 s unless the hook names its own limit. Closing real Chromium in an afterAll can take longer while the
 * full suite loads the host (seen 16 Dec 2026 on KNOTTYAI-PC: all 8 tests of test/signin.test.ts passed, then the file failed
 * with "Hook timed out in 10000ms." in the run of 879b7d5). Every afterAll that closes a browser names a limit of 30 s or more.
 */
const MIN_MS = 30_000;

export function shortBrowserHooks(files: { file: string; text: string }[]): string[] {
  const bad: string[] = [];
  for (const { file, text } of files) {
    for (const line of text.split("\n")) {
      if (!/\bafterAll\(/.test(line) || !/\bbrowser\??\.close\(\)/.test(line)) continue;
      const m = line.match(/\}\s*,\s*([\d_]+)\s*\)\s*;/);
      const ms = m ? Number(m[1].replace(/_/g, "")) : 0;
      if (ms < MIN_MS) bad.push(`${file}: afterAll closes a browser with ${m ? `${ms} ms` : "no limit (vitest's 10000 ms)"}`);
    }
  }
  return bad;
}

describe("REQ-D030 a hook that closes real Chromium has room to finish under load", () => {
  it("TC-D030-01 every afterAll that closes a browser names a limit of 30 s or more", () => {
    const dir = path.resolve("test");
    const files = fs.readdirSync(dir).filter((f) => f.endsWith(".ts") && f !== "hook-timeouts.test.ts")
      .map((f) => ({ file: f, text: fs.readFileSync(path.join(dir, f), "utf8") }));
    expect(files.some((f) => f.file === "signin.test.ts")).toBe(true);
    expect(shortBrowserHooks(files)).toEqual([]);
  });

  it("TC-D030-02 the check catches the hook that failed on 16 Dec 2026", () => {
    const text = "afterAll(async () => { claude?.close(); google?.close(); await browser?.close(); });";
    expect(shortBrowserHooks([{ file: "a.test.ts", text }])).toEqual([
      "a.test.ts: afterAll closes a browser with no limit (vitest's 10000 ms)",
    ]);
  });
});
