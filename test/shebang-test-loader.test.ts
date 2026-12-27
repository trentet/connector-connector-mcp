// @reqs REQ-D035
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import config from "../vitest.config.js";

describe("EXT-04 and EXT-05 Windows test compatibility", () => {
  async function transform(code: string, id: string) {
    const plugins = ((config as any).plugins ?? []) as any[];
    let current = code;
    for (const p of plugins) {
      if (p && typeof p.transform === "function") {
        const out = await p.transform.call({}, current, id);
        if (typeof out === "string") current = out;
        else if (out && typeof out.code === "string") current = out.code;
      }
    }
    return current;
  }

  it("makes LF and CRLF shebangs harmless to the test runner without changing other lines", async () => {
    for (const eol of ["\n", "\r\n"]) {
      const rest = ["export const value = 1;", ""].join(eol);
      const out = await transform("#!/usr/bin/env node" + eol + rest, "C:/repo/scripts/start.mjs");
      expect(out).toBe("///usr/bin/env node" + eol + rest);
    }
  });

  it("leaves scripts without a shebang and dependencies unchanged", async () => {
    const code = "const value = '#!';\n#!/not-a-shebang\n";
    expect(await transform(code, "/repo/scripts/env.mjs")).toBe(code);
    const dep = "#!/usr/bin/env node\r\n";
    expect(await transform(dep, "C:/repo/node_modules/pkg/index.js")).toBe(dep);
  });

  it("retries cleanup of every temporary folder in the external environment tests", () => {
    const files = [
      "accounts-validation-errors", "cli-commands", "entry-scripts", "external-env-contract",
      "grok-adapter-actions", "hidden-launch-rules", "probe-tools", "profile-lease-errors",
      "registry-validation-errors", "settings-isolated", "vault-client-branches",
    ];
    let count = 0;
    for (const name of files) {
      const text = fs.readFileSync(new URL("./" + name + ".test.ts", import.meta.url), "utf8");
      for (const line of text.split(/\r?\n/)) {
        if (/rmSync\(/.test(line) && /recursive\s*:\s*true/.test(line)) {
          count++;
          expect(line, name).toMatch(/maxRetries\s*:\s*[1-9]/);
        }
      }
    }
    expect(count).toBeGreaterThan(0);
  });
});
