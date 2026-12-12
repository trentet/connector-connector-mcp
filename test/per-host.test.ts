// @reqs REQ-D024
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loadRegistry, loadRegistryPatterns, validateRegistry } from "../src/core/registry.js";
import { expandPerHost, forgetHost, hostsPath, instanceOf, loadHosts, perHostProblems, recordHost } from "../src/core/perHost.js";
import type { ConnectorDef, Registry } from "../src/core/types.js";

// REQ-D024 (from REQ-U026): a connector with one copy on each host it is installed on. Everything here runs on temporary files;
// nothing opens a browser, a network connection, the vault or a real host.

const REG = path.resolve("registry", "connectors.json");
let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "cc-perhost-")); });
afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });
const hostsFile = (hosts: Record<string, string[]>): string => { const f = path.join(dir, "hosts.json"); fs.writeFileSync(f, JSON.stringify({ version: 1, hosts })); return f; };

const pattern = (over: Partial<ConnectorDef> = {}): ConnectorDef => ({
  id: "x-per-host", name: "X (pattern)", perHost: { id: "x-{label}", name: "X {label}" },
  url: { type: "template", template: "https://x-{label}.example.test/mcp?s={{s}}", variables: { s: { type: "vault", label: "x/{label}/production/S" } } },
  auth: { mode: "header", headerName: "x-api-key", headerValue: { type: "vault", label: "x/{label}/production/T" } },
  platforms: ["claude"], ...over,
} as ConnectorDef);
const reg = (...cs: ConnectorDef[]): Registry => ({ version: 1, connectors: cs });

describe("REQ-D024 per-host connectors", () => {
  it("TC-D024-01 a pattern is never a connector: with no hosts file it gives no connector at all", () => {
    const r = loadRegistry(REG, path.join(dir, "missing.json"));
    expect(r.connectors.some((c) => c.perHost)).toBe(false);
    expect(r.connectors.some((c) => c.id === "helm-shell-per-host" || c.id === "helm-shell-per-host-test")).toBe(false);
    expect(loadHosts(path.join(dir, "missing.json")).hosts).toEqual({});
  });

  it("TC-D024-02 each listed host gives one connector with the label in its id, name, address and every secret reference", () => {
    const r = loadRegistry(REG, hostsFile({ "helm-shell-per-host": ["host-a", "host-b"], "helm-shell-per-host-test": ["host-a"] }));
    const a = r.connectors.find((c) => c.id === "helm-shell-host-a")!;
    expect(a).toBeTruthy();
    expect(r.connectors.find((c) => c.id === "helm-shell-host-b")).toBeTruthy();
    expect(a.perHostOf).toBe("helm-shell-per-host");
    expect(a.host).toBe("host-a");
    expect(a.name).toBe("HELM Shell host-a");
    expect(a.perHost).toBeUndefined();
    const text = JSON.stringify(a);
    expect(text).not.toContain("{label}");
    expect(text).toContain("https://shell-host-a.trentt.me/mcp");
    expect(text).toContain("helm-terminal-mcp/host-a/production/SHELL_MCP_SHELL_SECRET");
    expect(text).toContain("helm-terminal-mcp/host-a/production/SHELL_MCP_BEARER_TOKEN");
    expect(text).not.toContain("host-b");
    const t = r.connectors.find((c) => c.id === "helm-shell-host-a-test")!;
    expect(t.tier).toBe("test");
    expect(JSON.stringify(t)).toContain("https://shell-host-a-test.trentt.me/mcp");
    expect(JSON.stringify(t)).toContain("helm-terminal-mcp/host-a/test/");
    // the existing single HELM Shell entry is left as it was
    expect(r.connectors.find((c) => c.id === "helm-shell")?.perHostOf).toBeUndefined();
  });

  it("TC-D024-03 a pattern whose address or any secret reference lacks {label} is refused, naming each", () => {
    const shared = pattern({ auth: { mode: "header", headerName: "x-api-key", headerValue: { type: "vault", label: "x/production/T" } } });
    expect(perHostProblems(shared, "p").join("\n")).toMatch(/secret reference "x\/production\/T" must hold "\{label\}"/);
    const fixedHost = pattern({ url: { type: "template", template: "https://x.example.test/mcp?s={{s}}", variables: { s: { type: "vault", label: "x/{label}/S" } } } });
    expect(perHostProblems(fixedHost, "p").join("\n")).toMatch(/address's host must hold "\{label\}"/);
    const queryOnly = pattern({ url: { type: "literal", value: "https://x.example.test/mcp?h={label}" } });
    expect(perHostProblems(queryOnly, "p").join("\n")).toMatch(/address's host must hold/);
    expect(validateRegistry(reg(shared)).errors.length).toBeGreaterThan(0);
    expect(perHostProblems(pattern(), "p")).toEqual([]);
  });

  it("TC-D024-04 a malformed pattern is refused: id without exactly one {label}, name without it, googleOAuth, byAccount, own id with {label}, unknown fields", () => {
    expect(perHostProblems(pattern({ perHost: { id: "x", name: "X {label}" } }), "p").join("\n")).toMatch(/perHost.id/);
    expect(perHostProblems(pattern({ perHost: { id: "x-{label}-{label}", name: "X {label}" } }), "p").join("\n")).toMatch(/perHost.id/);
    expect(perHostProblems(pattern({ perHost: { id: "x-{label}", name: "X" } }), "p").join("\n")).toMatch(/perHost.name/);
    expect(perHostProblems(pattern({ byAccount: {} }), "p").join("\n")).toMatch(/byAccount/);
    expect(perHostProblems(pattern({ googleOAuth: {} as never }), "p").join("\n")).toMatch(/googleOAuth/);
    expect(perHostProblems(pattern({ id: "x-{label}" }), "p").join("\n")).toMatch(/own id/);
    expect(perHostProblems(pattern({ perHost: { id: "x-{label}", name: "X {label}", extra: 1 } as never }), "p").join("\n")).toMatch(/unknown field/);
    expect(validateRegistry(reg({ ...pattern(), id: "y", perHost: undefined, perHostOf: "x", host: "h" } as ConnectorDef)).errors.join("\n")).toMatch(/never written in the registry/);
  });

  it("TC-D024-05 a host listed for an id that is not a pattern, a bad label, or an id clash is refused and nothing is guessed", () => {
    const plain = { ...pattern(), id: "x-a", perHost: undefined } as ConnectorDef;
    expect(() => expandPerHost(reg(pattern()), { version: 1, hosts: { "not-there": ["a"] } })).toThrow(/not a perHost pattern/);
    expect(() => expandPerHost(reg(pattern(), plain), { version: 1, hosts: { "x-per-host": ["a"] } })).toThrow(/already taken/);
    expect(() => instanceOf(pattern(), "Host_A")).toThrow(/not a host label/);
    expect(() => loadHosts(hostsFile({ "x-per-host": ["Bad Label"] }))).toThrow(/not a host label/);
    expect(() => loadHosts(hostsFile({ "x-per-host": ["a", "a"] }))).toThrow(/listed twice/);
  });

  it("TC-D024-06 record writes the host once and reads it back; recording it again writes nothing; forget removes it", () => {
    const f = path.join(dir, "sub", "hosts.json");
    const r = loadRegistryPatterns(REG);
    expect(recordHost(r, "helm-shell-per-host", "host-a", f)).toBe("written");
    expect(recordHost(r, "helm-shell-per-host", "host-a", f)).toBe("already-listed");
    expect(recordHost(r, "helm-shell-per-host-test", "host-a", f)).toBe("written");
    expect(loadHosts(f).hosts).toEqual({ "helm-shell-per-host": ["host-a"], "helm-shell-per-host-test": ["host-a"] });
    expect(forgetHost("helm-shell-per-host", "host-a", f)).toBe("written");
    expect(forgetHost("helm-shell-per-host", "host-a", f)).toBe("not-listed");
    expect(loadHosts(f).hosts).toEqual({ "helm-shell-per-host-test": ["host-a"] });
    expect(fs.readdirSync(path.dirname(f)).filter((x) => x.endsWith(".tmp"))).toEqual([]);
  });

  it("TC-D024-07 record refuses an id that is not a pattern, a bad label and an id clash, and writes nothing", () => {
    const f = path.join(dir, "hosts.json");
    const r = loadRegistryPatterns(REG);
    expect(() => recordHost(r, "helm-shell", "host-a", f)).toThrow(/not a perHost pattern/);
    expect(() => recordHost(r, "helm-shell-per-host", "Host A", f)).toThrow(/not a host label/);
    const clash = reg(pattern(), { ...pattern(), id: "x-a", perHost: undefined } as ConnectorDef);
    expect(() => recordHost(clash, "x-per-host", "a", f)).toThrow(/already taken/);
    expect(fs.existsSync(f)).toBe(false);
  });

  it("TC-D024-08 the hosts file is the host's own: CC_HOSTS_FILE, else hosts.json in cc's data folder", () => {
    expect(hostsPath({ CC_HOSTS_FILE: "/x/h.json" } as NodeJS.ProcessEnv)).toBe("/x/h.json");
    expect(hostsPath({ CC_DATA_DIR: "/d" } as NodeJS.ProcessEnv)).toBe(path.join("/d", "hosts.json"));
  });

  it("TC-D024-09 src/ names no host and no per-host connector", () => {
    const files = execFileSync("git", ["ls-files", "src"], { encoding: "utf8" }).split("\n").filter(Boolean);
    const bad = files.filter((f) => /helm-shell|shell-\{label\}|knottyai|w540/i.test(fs.readFileSync(f, "utf8")));
    expect(bad).toEqual([]);
  });

  it("TC-D024-10 cc hosts lists each pattern with its hosts, and record/forget work from the command line", async () => {
    const { main } = await import("../src/cli.js");
    const f = path.join(dir, "hosts.json");
    const old = process.env.CC_HOSTS_FILE;
    process.env.CC_HOSTS_FILE = f;
    const lines: string[] = [];
    const log = console.log;
    console.log = (...a: unknown[]) => { lines.push(a.join(" ")); };
    const cc = async (...a: string[]) => { lines.length = 0; const code = await main(a); return { code, out: lines.join("\n") }; };
    try {
      let r = await cc("hosts", "record", "helm-shell-per-host", "host-a");
      expect(r.code).toBe(0);
      expect(r.out).toMatch(/helm-shell-per-host host-a: written/);
      r = await cc("hosts");
      expect(r.out).toMatch(/helm-shell-per-host\s+host-a=helm-shell-host-a/);
      r = await cc("hosts", "forget", "helm-shell-per-host", "host-a");
      expect(r.out).toMatch(/written/);
      r = await cc("hosts");
      expect(r.out).toMatch(/helm-shell-per-host\s+\(no host has a copy\)/);
    } finally {
      console.log = log;
      if (old === undefined) delete process.env.CC_HOSTS_FILE; else process.env.CC_HOSTS_FILE = old;
    }
  });
});
