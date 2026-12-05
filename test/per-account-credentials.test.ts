// @reqs ACCT-C16
// ACCT-C16 (owner, 2026-11-29): each Claude account registers a connector with its own credential, so the connector's
// server can tell which account is calling. The override is chosen by the run's account (ACCT-001) and nothing else.
import { describe, expect, it } from "vitest";
import { Redactor } from "../src/core/redact.js";
import { loadRegistry, validateRegistry } from "../src/core/registry.js";
import { resolveConnector } from "../src/core/runner.js";
import type { ResolveDeps } from "../src/core/secrets.js";
import type { ConnectorDef } from "../src/core/types.js";

const deps: ResolveDeps = {
  env: {},
  readFile: (p) => (p === "/s/c.env" ? "SHARED=shared-token-value-0000\nTOK_A=account-a-token-value-1111\nTOK_B=account-b-token-value-2222\n" : undefined),
  vault: async () => undefined,
};
const env = (key: string) => ({ type: "envFile" as const, paths: ["/s/c.env"], key });
const def: ConnectorDef = {
  id: "sample-mcp",
  name: "Sample",
  url: { type: "literal", value: "https://sample.example.test/mcp" },
  urlByPlatform: { chatgpt: { type: "template", template: "https://sample.example.test/mcp?token={{t}}", variables: { t: env("SHARED") } } },
  auth: { mode: "header", headerName: "x-api-key", headerValue: env("SHARED") },
  byAccount: {
    "acct-a": { headerValue: env("TOK_A") },
    "acct-b": { headerValue: env("TOK_B"), url: { type: "literal", value: "https://b.example.test/mcp" } },
  },
  platforms: ["claude", "chatgpt"],
};

describe("ACCT-C16 per-account connector credentials", () => {
  it("each account gets its own header value; an account with no override, or no account, gets the connector's own", async () => {
    const r = new Redactor();
    expect((await resolveConnector(def, "claude", r, deps, "acct-a")).headerValue).toBe("account-a-token-value-1111");
    expect((await resolveConnector(def, "claude", r, deps, "acct-b")).headerValue).toBe("account-b-token-value-2222");
    expect((await resolveConnector(def, "claude", r, deps, "acct-c")).headerValue).toBe("shared-token-value-0000");
    expect((await resolveConnector(def, "claude", r, deps)).headerValue).toBe("shared-token-value-0000");
  });
  it("a field the override does not give falls back field by field; an override URL wins over the connector's", async () => {
    const r = new Redactor();
    expect((await resolveConnector(def, "claude", r, deps, "acct-a")).url).toBe("https://sample.example.test/mcp");
    expect((await resolveConnector(def, "chatgpt", r, deps, "acct-a")).url).toBe("https://sample.example.test/mcp?token=shared-token-value-0000");
    expect((await resolveConnector(def, "claude", r, deps, "acct-b")).url).toBe("https://b.example.test/mcp");
  });
  it("resolved override secrets are redacted like any other", async () => {
    const r = new Redactor();
    const rc = await resolveConnector(def, "claude", r, deps, "acct-a");
    r.add(rc.headerValue);
    expect(r.redact(`key ${rc.headerValue}`)).not.toContain("account-a-token-value-1111");
  });
  it("the registry refuses a bad account id, an unknown field or platform, a non-source, and a header value without header auth", () => {
    const bad = (byAccount: unknown, auth: ConnectorDef["auth"] = def.auth) =>
      validateRegistry({ version: 1, connectors: [{ ...def, auth, byAccount }] }).errors.join("\n");
    expect(bad({ "Acct A": {} })).toMatch(/account id/);
    expect(bad({ a: { token: "x" } })).toMatch(/unknown field/);
    expect(bad({ a: { urlByPlatform: { nowhere: env("X") } } })).toMatch(/unknown platform/);
    expect(bad({ a: { headerValue: "plain-secret" } })).not.toBe("");
    expect(bad({ a: { headerValue: env("X") } }, { mode: "none" })).toMatch(/only for header auth/);
    expect(bad({ a: { headerValue: env("X") } })).toBe("");
  });
  it("the shipped registry gives every listed account its own Patchright caller token, by reference only", () => {
    const reg = loadRegistry("registry/connectors.json");
    const c = reg.connectors.find((x) => x.id === "patchright-mcp")!;
    expect(Object.keys(c.byAccount ?? {}).sort()).toEqual(["trenterrolthomas", "trentfromrid", "ulostthegamers"]);
    for (const [id, o] of Object.entries(c.byAccount!)) expect(o.headerValue).toMatchObject({ type: "envFile", key: `PATCHRIGHT_MCP_CALLER_TOKEN_${id.toUpperCase()}` });
  });
});
