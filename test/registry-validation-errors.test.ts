import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { loadRegistry, validateRegistry } from "../src/core/registry.js";

const base = () => ({
  id: "demo", name: "Demo", platforms: ["claude"],
  url: { type: "literal", value: "https://example.test" },
  auth: { mode: "none" },
});
const errors = (c: unknown) => validateRegistry({ version: 1, connectors: [c] }).errors.join("\n");
const google = () => ({
  secretsDir: "/srv/demo",
  scopes: ["https://www.googleapis.com/auth/drive"],
  account: { vaultLabel: "demo" },
});

describe("registry validation errors", () => {
  it("refuses a missing registry document", () => {
    expect(validateRegistry(null).errors).toEqual(["registry must be {version:1, connectors:[]}"]);
  });

  it("names every invalid connector field", () => {
    const e = errors({
      id: "demo", tier: "other", platforms: ["claude"], auth: { mode: "header" },
      url: { type: "template", variables: { bad: null } },
      urlByPlatform: { unknown: { type: "literal" } },
      byAccount: { a: null, b: { url: {} } },
      repo: "invalid",
    });
    for (const expected of [
      "name required", "tier must be", "header auth needs headerName", "header auth needs headerValue",
      "url.variables.bad: invalid source type", "urlByPlatform has unknown platform unknown",
      "byAccount.a: must be an object", "byAccount.b.url: invalid source type", "repo: must look like owner/name",
    ]) expect(e).toContain(expected);
    expect(errors({ ...base(), auth: undefined })).toContain("auth.mode invalid");
    expect(errors({ ...base(), url: { type: "template" } })).toBe("");
    expect(errors({ ...base(), url: {} })).toContain("invalid source type");
  });

  it("validates Google OAuth settings", () => {
    const g = (googleOAuth: unknown) => errors({ ...base(), repo: "owner/demo", googleOAuth });
    expect(g(null)).toContain("googleOAuth: must be an object");
    const e = g({
      ...google(),
      account: { vaultLabel: "demo", totp: "yes" },
      host: { ssh: "u@h", keyFile: "k", port: 0, os: "other" },
      restart: { command: " " },
      health: { url: "https://example.test", waitSeconds: 601 },
    });
    for (const expected of ["account.totp", "host.port: invalid", "host.os", "restart.command", "health.waitSeconds"]) expect(e).toContain(expected);
    expect(g({
      ...google(),
      account: { vaultLabel: "demo", totp: true },
      host: { ssh: "u@h", keyFile: "k", port: 22, os: "windows" },
      restart: { command: "restart" },
      health: { url: "https://example.test", waitSeconds: 10 },
    })).toBe("");
    expect(g({ ...google(), host: { ssh: "u@h", keyFile: "k", port: 65536, os: "posix" }, health: { url: "https://example.test", waitSeconds: 0 } }))
      .toContain("host.port: invalid");
  });

  it("loads a valid registry file and refuses an invalid one", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cc-registry-"));
    try {
      const file = path.join(dir, "registry.json");
      fs.writeFileSync(file, JSON.stringify({ version: 1, connectors: [base()] }));
      expect(loadRegistry(file).connectors[0].id).toBe("demo");
      fs.writeFileSync(file, JSON.stringify({ version: 2, connectors: [] }));
      expect(() => loadRegistry(file)).toThrow("invalid registry");
    } finally {
      fs.rmSync(dir, { recursive: true, maxRetries: 5, retryDelay: 100, force: true });
    }
  });
});
