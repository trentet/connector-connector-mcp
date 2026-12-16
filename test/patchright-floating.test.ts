// @reqs REQ-D031
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * patchright-core 1.63.0 called `this._networkManager.setRequestInterception(true);` in its page constructor without awaiting or
 * catching it. When Chrome closed before the call finished, it rejected with "Protocol error (Network.setCacheDisabled):
 * Internal server error, session closed." and nothing handled it (seen 16 Dec 2026 on KNOTTYAI-PC in the full run of f60f616).
 * A line that makes that call as a bare statement, not awaited, returned or caught, is a floating call.
 */
export function floatingInterceptionCalls(text: string): string[] {
  return text.split("\n").map((l) => l.trim())
    .filter((l) => /^this\._networkManager\??\.setRequestInterception\(true\);$/.test(l));
}

describe("REQ-D031 closing a run's Chrome leaves no unhandled rejection from the browser library", () => {
  it("TC-D031-01 the installed patchright-core makes no unawaited interception call when it attaches a page", () => {
    const req = createRequire(import.meta.url);
    const pkg = req.resolve("patchright-core/package.json");
    const version = JSON.parse(fs.readFileSync(pkg, "utf8")).version as string;
    const bundle = fs.readFileSync(path.join(path.dirname(pkg), "lib", "coreBundle.js"), "utf8");
    expect(bundle.length, `patchright-core ${version}: lib/coreBundle.js not found or empty`).toBeGreaterThan(0);
    expect(floatingInterceptionCalls(bundle), `patchright-core ${version}`).toEqual([]);
  });

  it("TC-D031-02 the check catches the patchright-core 1.63.0 line", () => {
    const text = [
      "        this._networkManager = new CRNetworkManager(this._page, null);",
      "        this.updateOffline();",
      "        this._networkManager.setRequestInterception(true);",
      "        await this._networkManager.setRequestInterception(this._page.needsRequestInterception());",
    ].join("\n");
    expect(floatingInterceptionCalls(text)).toEqual(["this._networkManager.setRequestInterception(true);"]);
  });
});
