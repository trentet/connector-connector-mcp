// @reqs REQ-D019
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { resolve } from "../src/core/secrets.js";
import { Redactor } from "../src/core/redact.js";

// helm-host-kit SPEC-standard-install SI-02: a connector's hub can run on any host it is installed on, so cc must
// find a hub's connector.env under that host's own %LOCALAPPDATA%, never under one user's folder on one machine.

describe("envFile references are host-portable", () => {
  it("expands %VAR% in an envFile path against this machine's environment", async () => {
    const seen: string[] = [];
    const deps = {
      env: { LOCALAPPDATA: "C:/Users/KnottyAI/AppData/Local" },
      readFile: (p: string) => { seen.push(p); return p === "C:/Users/KnottyAI/AppData/Local/HELM/roku-mcp/production/secrets/connector.env" ? "ROKU_MCP_BEARER_TOKEN=invented-value\n" : undefined; },
      vault: async () => undefined,
    };
    const v = await resolve({ type: "envFile", paths: ["%LOCALAPPDATA%/HELM/roku-mcp/production/secrets/connector.env"], key: "ROKU_MCP_BEARER_TOKEN" }, new Redactor(), deps as never);
    expect(v).toBe("invented-value");
    expect(seen).toEqual(["C:/Users/KnottyAI/AppData/Local/HELM/roku-mcp/production/secrets/connector.env"]);
  });

  it("refuses a path whose %VAR% is not set, naming the variable and never reading a literal %VAR% path", async () => {
    const seen: string[] = [];
    const deps = { env: {}, readFile: (p: string) => { seen.push(p); return undefined; }, vault: async () => undefined };
    await expect(resolve({ type: "envFile", paths: ["%LOCALAPPDATA%/HELM/x/production/secrets/connector.env"], key: "K" }, new Redactor(), deps as never)).rejects.toThrow(/LOCALAPPDATA/);
    expect(seen).toEqual([]);
  });

  it("no token reference in the registry names one user's folder (a googleOAuth block with its own host is a remote path, not this)", () => {
    const reg = JSON.parse(fs.readFileSync(new URL("../registry/connectors.json", import.meta.url), "utf8"));
    const bad: string[] = [];
    const walk = (v: unknown, at: string): void => {
      if (Array.isArray(v)) { v.forEach((x, i) => walk(x, `${at}[${i}]`)); return; }
      if (!v || typeof v !== "object") return;
      const o = v as Record<string, unknown>;
      if (o.type === "envFile") for (const p of o.paths as string[]) if (/^[A-Za-z]:[\\/]+Users[\\/]/i.test(p)) bad.push(`${at}: ${p}`);
      if (o.type === "fileRegex" && /^[A-Za-z]:[\\/]+Users[\\/]/i.test(String(o.path))) bad.push(`${at}: ${o.path}`);
      for (const [k, x] of Object.entries(o)) walk(x, `${at}.${k}`);
    };
    walk(reg, "registry");
    expect(bad).toEqual([]);
  });
});
