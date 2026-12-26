import os from "node:os";
import path from "node:path";
import { defineConfig } from "vitest/config";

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
