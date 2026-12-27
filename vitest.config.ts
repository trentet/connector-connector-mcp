import os from "node:os";
import path from "node:path";
import { defineConfig } from "vitest/config";

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

// EXT-06: diagnostic probes import dist/. Build before the test runner resolves their modules,
// including in the fresh checkout used by the pull request gate.
const repoRoot = path.dirname(fileURLToPath(import.meta.url));
const built = spawnSync(process.execPath, [path.join(repoRoot, "node_modules", "typescript", "bin", "tsc"), "-p", path.join(repoRoot, "tsconfig.json")], { cwd: repoRoot, encoding: "utf8", windowsHide: true, timeout: 120_000 });
if (built.status !== 0) throw new Error("tests could not build the current source: " + (built.error?.message ?? "") + (built.stdout ?? "") + (built.stderr ?? ""));

// ACCT-C11: the default account-registry source reads bw serve / vault-mcp; tests must never read the live vault.
export default defineConfig({
  plugins: [{
    // EXT-04: Vite does not recognize a shebang followed by CRLF, as in a Windows checkout.
    // Replace only the leading marker for the test runner; file offsets and the scripts on disk stay unchanged.
    name: "helm-test-shebang",
    enforce: "pre",
    transform(code: string, id: string) {
      if (code.startsWith("#!") && !id.replace(/\\/g, "/").includes("/node_modules/")) {
        return { code: "//" + code.slice(2), map: null };
      }
      return null;
    },
  }],
  test: {
    // CC_DATA_DIR: run locks and run logs of tests stay out of the host's real cc data dir (REQ-D008).
    env: { BW_SERVE_URL: "http://127.0.0.1:9", VAULT_MCP_URL: "http://127.0.0.1:9", CC_DATA_DIR: path.join(os.tmpdir(), "cc-vitest-data") },
  },
});
