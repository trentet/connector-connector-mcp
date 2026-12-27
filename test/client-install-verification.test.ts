// @reqs REQ-D038
import { afterEach, describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const contract = JSON.parse(readFileSync("helm-install.json", "utf8"));
const script = readFileSync("scripts/install-tasks.ps1", "utf8");
const load = async () => await import(/* @vite-ignore */ pathToFileURL(resolve("scripts/verify-client.mjs")).href);

describe("REQ-D038 client install is valid and verifies its local listener", () => {
  it("TC-D038-01 PowerShell parses every install script and the task loop follows the role", () => {
    const files = readdirSync("scripts").filter((f) => f.endsWith(".ps1"));
    expect(files).toContain("install-tasks.ps1");
    const shell = process.platform === "win32" ? "powershell.exe" : "pwsh";
    const parser = '$bad = 0; Get-ChildItem -Path (Join-Path (Get-Location) "scripts") -Filter *.ps1 | ForEach-Object { $t = $null; $e = $null; [void][System.Management.Automation.Language.Parser]::ParseFile($_.FullName, [ref]$t, [ref]$e); foreach ($x in $e) { $bad++; Write-Output ($_.Name + ":" + $x.Extent.StartLineNumber + ": " + $x.Message) } }; exit $bad';
    const r = spawnSync(shell, ["-NoProfile", "-NonInteractive", "-Command", parser], { encoding: "utf8", windowsHide: true, timeout: 60000 });
    if ((r.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT" && process.platform !== "win32") {
      // Portable fallback where PowerShell is absent: the task script's braces must balance.
      let depth = 0;
      for (const ch of script.replace(/<#[\s\S]*?#>/g, "").replace(/"[^"\r\n]*"/g, '""').replace(/'[^'\r\n]*'/g, "''")) {
        if (ch === "{") depth++;
        if (ch === "}") depth--;
        expect(depth).toBeGreaterThanOrEqual(0);
      }
      expect(depth).toBe(0);
    } else {
      expect(r.error).toBeUndefined();
      expect({ status: r.status, output: r.stdout + r.stderr }).toEqual({ status: 0, output: "" });
    }
    const body = script.slice(script.indexOf("$kinds = "));
    expect(body).toMatch(/foreach \(\$kind in \$kinds\) \{\s*\$script = Join-Path \$deploy/);
    expect(body.match(/foreach \(\$kind in /g)).toHaveLength(1);
    expect(script).not.toMatch(/^\s*return\b/m);
  }, 90000);

  it("TC-D038-02 the client contract verifies the local listener of the installed environment", () => {
    expect(contract.roles.client.verify).toEqual(["node", "scripts/verify-client.mjs", "{env}"]);
    expect(contract.roles.client.serves).toBe(false);
  });

  const servers: Server[] = [];
  afterEach(async () => {
    while (servers.length) {
      const s = servers.pop()!;
      s.closeAllConnections();
      await new Promise<void>((done) => s.close(() => done()));
    }
  });

  it("TC-D038-03 verification accepts only the healthy local service and fails otherwise", async () => {
    const v = await load();
    const calls: string[] = [];
    const ok = () => new Response(JSON.stringify({ status: "ok", service: "connector-connector-mcp" }), { status: 200 });
    const sleep = async () => {};
    await expect(v.verifyClient("production", { fetch: async (u: string) => { calls.push(u); return ok(); }, sleep })).resolves.toBeUndefined();
    await expect(v.verifyClient("test", { fetch: async (u: string) => { calls.push(u); return ok(); }, sleep })).resolves.toBeUndefined();
    expect(calls).toEqual(["http://127.0.0.1:8810/health", "http://127.0.0.1:8811/health"]);

    let n = 0;
    await expect(v.verifyClient("production", { attempts: 3, sleep, fetch: async () => { if (++n < 3) throw new Error("ECONNREFUSED"); return ok(); } })).resolves.toBeUndefined();
    expect(n).toBe(3);

    for (const response of [
      () => new Response("no", { status: 503 }),
      () => new Response(JSON.stringify({ status: "ok", service: "another-service" }), { status: 200 }),
      () => new Response(JSON.stringify({ status: "starting", service: "connector-connector-mcp" }), { status: 200 }),
      () => new Response("null", { status: 200 }),
      () => new Response("not json", { status: 200 }),
    ]) {
      await expect(v.verifyClient("production", { attempts: 2, sleep, fetch: async () => response() })).rejects.toThrow(/did not become healthy/);
    }
    await expect(v.verifyClient("production", { attempts: 1, sleep, fetch: async () => { throw "offline"; } })).rejects.toThrow(/offline/);
    await expect(v.verifyClient("other", { fetch: async () => ok(), sleep })).rejects.toThrow(/Usage/);
    await expect(v.verifyClient("__proto__", { fetch: async () => ok(), sleep })).rejects.toThrow(/Usage/);

    const bad = spawnSync(process.execPath, ["scripts/verify-client.mjs", "invalid"], { encoding: "utf8", windowsHide: true });
    expect(bad.status).toBe(1);
    expect(bad.stderr).toMatch(/Usage/);

    // Default fetch and timer against a real loopback server.
    const s = createServer((_req, res) => { res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ status: "ok", service: "connector-connector-mcp" })); });
    servers.push(s);
    await new Promise<void>((done) => s.listen(0, "127.0.0.1", () => done()));
    const port = (s.address() as { port: number }).port;
    let first = true;
    await expect(v.verifyClient("production", {
      attempts: 2, delayMs: 1,
      fetch: async () => { if (first) { first = false; throw new Error("starting"); } return fetch("http://127.0.0.1:" + port + "/health"); },
    })).resolves.toBeUndefined();
  }, 30000);
});

describe("REQ-D038 client verification command", () => {
  it("TC-D038-03 the command reports success for a healthy local service and failure otherwise", async () => {
    const { vi } = await import("vitest");
    const v = await load();
    const logs: string[] = [];
    const errors: string[] = [];
    const log = vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => { logs.push(a.join(" ")); });
    const error = vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => { errors.push(a.join(" ")); });
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async () => new Response(JSON.stringify({ status: "ok", service: "connector-connector-mcp" }), { status: 200 }));
    try {
      expect(await v.main(["node", "scripts/verify-client.mjs", "production"])).toBe(0);
      expect(await v.main(["node", "scripts/verify-client.mjs", "invalid"])).toBe(1);
      expect(logs).toContain("connector-connector-mcp client is healthy on 127.0.0.1:8810");
      expect(errors.join("\n")).toMatch(/Usage/);
    } finally {
      log.mockRestore();
      error.mockRestore();
      fetchMock.mockRestore();
    }
  });
});
