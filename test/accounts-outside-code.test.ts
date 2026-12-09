// @reqs REQ-D023
// REQ-U025 / REQ-D023: an account comes from the call or from the host's own accounts file; adding or removing one never needs a code change.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { hostAccountsPath, isNewAccount, loadAccounts, pickAccount, recordAccount, type Accounts } from "../src/core/accounts.js";
import type { AddressInfo } from "node:net";
import { buildApp, defaultSigninFn } from "../src/server/app.js";
import { run } from "../src/core/runner.js";
import type { BrowserSession } from "../src/browser/chrome.js";
import type { PlatformAdapter } from "../src/adapters/types.js";
import type { Platform, Registry } from "../src/core/types.js";

// Invented accounts only.
const SEED: Accounts = {
  version: 1, default: "first",
  accounts: [
    { id: "first", email: "first@example.test", platforms: ["claude", "grok"], signIn: { google: { vaultLabel: "Google Account (first@example.test)" } } },
    { id: "second", email: "second@example.test", platforms: ["claude"], master: "browser-master-second", signIn: { google: { vaultLabel: "Google Account (second@example.test)" } } },
  ],
};
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "cc-acc-"));
const write = (f: string, a: unknown) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(a, null, 2)); return f; };

describe("REQ-D023 where the accounts come from", () => {
  it("TC-D023-01 the host accounts file wins over the seed, and CC_ACCOUNTS_FILE names it", () => {
    const d = tmp();
    const seed = write(path.join(d, "seed.json"), SEED);
    const host = write(path.join(d, "host", "accounts.json"), { version: 1, accounts: [SEED.accounts[1]] });
    const a = loadAccounts(undefined, { hostFile: host, seedFile: seed });
    expect(a.accounts.map((x) => x.id)).toEqual(["second"]);
    expect(a.source).toBe(host);
    expect(hostAccountsPath({ CC_ACCOUNTS_FILE: host })).toBe(host);
    expect(hostAccountsPath({ CC_DATA_DIR: path.join(d, "data") })).toBe(path.join(d, "data", "accounts.json"));
  });
  it("TC-D023-02 with no host file the seed is read, and with neither the list is empty", () => {
    const d = tmp();
    const seed = write(path.join(d, "seed.json"), SEED);
    const a = loadAccounts(undefined, { hostFile: path.join(d, "none.json"), seedFile: seed });
    expect(a.accounts.map((x) => x.id)).toEqual(["first", "second"]);
    expect(a.source).toBe(seed);
    const none = loadAccounts(undefined, { hostFile: path.join(d, "none.json"), seedFile: path.join(d, "none-either.json") });
    expect(none.accounts).toEqual([]);
    expect(none.default).toBeUndefined();
    expect(() => pickAccount(none, "first", {}, "explicit")).toThrow(/unknown account "first"/);
  });
});

describe("REQ-D023 naming an account in the call", () => {
  it("TC-D023-03 a listed account is found by its email in any letter case", () => {
    const acc = pickAccount(SEED, "Second@Example.TEST", {}, "explicit");
    expect(acc.id).toBe("second");
    expect(isNewAccount(acc)).toBe(false);
  });
  it("TC-D023-04 an email no file lists gives a new account built from the call", () => {
    const acc = pickAccount(SEED, "Third23@Example.test", {}, "explicit");
    expect(acc).toMatchObject({ id: "third23", email: "third23@example.test", platforms: ["claude"], master: "browser-master-third23", signIn: { google: { vaultLabel: "Google Account (third23@example.test)" } } });
    expect(isNewAccount(acc)).toBe(true);
    expect(pickAccount(SEED, "third23@example.test", {}, "use", ["claude", "grok"]).platforms).toEqual(["claude", "grok"]);
  });
  it("TC-D023-05 an unlisted bare id, a bad part before the @ and an id listed with another email are refused", () => {
    expect(() => pickAccount(SEED, "third23", {}, "explicit")).toThrow(/unknown account "third23".*email address/);
    expect(() => pickAccount(SEED, "first.last@example.test", {}, "explicit")).toThrow(/part before the @/);
    expect(() => pickAccount(SEED, "second@elsewhere.test", {}, "explicit")).toThrow(/"second" is already listed with another email/);
    expect(() => pickAccount(SEED, "not-an-email@", {}, "explicit")).toThrow(/not an email address/);
  });
});

describe("REQ-D023 recording a new account on the host", () => {
  it("TC-D023-06 recording creates the host file from the seed, keeps every account and reads it back", () => {
    const d = tmp();
    const seed = write(path.join(d, "seed.json"), SEED);
    const host = path.join(d, "host", "accounts.json");
    const acc = pickAccount(SEED, "third23@example.test", {}, "explicit");
    expect(recordAccount(acc, host, seed)).toBe("written");
    const back = loadAccounts(undefined, { hostFile: host, seedFile: seed });
    expect(back.accounts.map((x) => x.id)).toEqual(["first", "second", "third23"]);
    expect(back.default).toBe("first");
    expect(JSON.stringify(JSON.parse(fs.readFileSync(host, "utf8")))).not.toMatch(/password|cookie/i);
    expect(fs.readdirSync(path.dirname(host))).toEqual(["accounts.json"]); // the temporary file is gone
    // later calls name it by its id alone, and it is no longer new
    const again = pickAccount(back, "third23", {}, "explicit");
    expect(again.email).toBe("third23@example.test");
    expect(isNewAccount(again)).toBe(false);
    // with no seed either, the host file starts with the new account only
    const lone = path.join(d, "lone", "accounts.json");
    expect(recordAccount(pickAccount(SEED, "fourth@example.test", {}, "explicit"), lone, path.join(d, "no-seed.json"))).toBe("written");
    expect(loadAccounts(lone).accounts.map((x) => x.id)).toEqual(["fourth"]);
  });
  it("TC-D023-07 recording an account already listed writes nothing, and one listed with another email is refused", () => {
    const d = tmp();
    const host = write(path.join(d, "accounts.json"), SEED);
    const before = fs.statSync(host).mtimeMs;
    expect(recordAccount({ ...SEED.accounts[1] }, host, path.join(d, "no-seed.json"))).toBe("already-listed");
    expect(fs.statSync(host).mtimeMs).toBe(before);
    expect(() => recordAccount({ ...SEED.accounts[1], email: "other@example.test" }, host, path.join(d, "no-seed.json"))).toThrow(/already listed with another email/);
    expect(loadAccounts(host).accounts).toHaveLength(2);
  });
});

/** One MCP call through the real front door, with stub run and sign-in functions that record what reached them. */
async function mcpCall(name: string, args: Record<string, unknown>) {
  const seen: { run?: unknown; signin?: unknown } = {};
  const TOKEN = "t".repeat(40);
  const app = buildApp({
    token: TOKEN, registryPath: "registry/connectors.json", allowedHosts: ["localhost", "127.0.0.1"],
    runFn: async (_reg, req) => { seen.run = req; return { ok: true, items: [{ connector: "*", platform: req.platforms[0], op: req.op, status: "dry-run", detail: "stub" }] }; },
    signinFn: async (account) => { seen.signin = account; return { status: "signed-in", account: String(account), confirmed: true }; },
  });
  const srv = app.listen(0, "127.0.0.1");
  await new Promise((r) => srv.once("listening", r));
  try {
    const r = await fetch(`http://127.0.0.1:${(srv.address() as AddressInfo).port}/mcp`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", "x-api-key": TOKEN }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) });
    const t = await r.text(); const m = /data: (.*)/.exec(t);
    return { body: JSON.parse(m ? m[1] : t), seen };
  } finally { srv.close(); }
}

describe("REQ-D023 the tools take an email", () => {
  it("TC-D023-08 cc_signin takes an email and records the new account only after a confirmed sign-in", async () => {
    const d = tmp();
    const seed = write(path.join(d, "seed.json"), SEED);
    const host = path.join(d, "host", "accounts.json");
    const signedIn: string[] = [];
    const deps = (confirmed: boolean) => ({
      hostFile: host, seedFile: seed, masterBase: path.join(d, "browser-master"),
      assert: async () => {},
      signIn: async (acc: { id: string; email?: string }, master: string) => { signedIn.push(`${acc.id} ${path.basename(master)}`); return { status: "signed-in" as const, email: acc.email, confirmed, steps: [] }; },
    });
    await expect(defaultSigninFn(undefined, "Third23@example.test", 0, deps(false))).rejects.toThrow(/did not confirm/);
    expect(fs.existsSync(host)).toBe(false); // nothing written for an unconfirmed sign-in
    const r = await defaultSigninFn(undefined, "Third23@example.test", 0, deps(true));
    expect(r).toMatchObject({ status: "signed-in", account: "third23", confirmed: true, recorded: host });
    expect(signedIn).toEqual(["third23 browser-master-third23", "third23 browser-master-third23"]);
    expect(loadAccounts(host).accounts.map((x) => x.id)).toContain("third23");
    // a listed account signs in as before and writes nothing new
    const r2 = await defaultSigninFn(undefined, "third23", 0, deps(true));
    expect(r2.recorded).toBeUndefined();
    await expect(defaultSigninFn(undefined, undefined, 0, deps(true))).rejects.toThrow(/no account was named/);
    // the MCP front door passes an email through to the sign-in
    const viaMcp = await mcpCall("cc_signin", { account: "Third23@example.test" });
    expect(viaMcp.body.result.isError).toBeFalsy();
    expect(viaMcp.seen.signin).toBe("Third23@example.test");
    const bad = await mcpCall("cc_signin", { account: "no spaces@example.test" });
    expect(JSON.stringify(bad.body)).toMatch(/isError|invalid|Invalid/);
    expect(bad.seen.signin).toBeUndefined();
  });
  it("TC-D023-09 cc_run uses a new account named by email on the platforms of the run", async () => {
    const reg: Registry = { version: 1, connectors: [{ id: "demo", name: "Demo", url: { type: "literal", value: "https://demo.example.test/mcp" }, auth: { mode: "none" }, platforms: ["claude", "chatgpt", "grok"] }] };
    const masters: Record<string, string | undefined> = {};
    const fake = { close: async () => {}, touched: new Set<string>() } as unknown as BrowserSession;
    const adapter = (p: Platform): PlatformAdapter => ({ platform: p, list: async () => ({ names: ["Demo"] }), add: async () => ({ status: "ok" }), remove: async () => ({ status: "ok" }), update: async () => ({ status: "ok" }), verify: async (ctx) => { await ctx.session(); return { status: "ok", detail: "seen" }; }, probe: async () => ({ status: "ok" }) });
    const res = await run(reg, { op: "verify", connectors: ["demo"], platforms: ["claude", "grok"], account: "Third23@example.test" }, {
      accounts: SEED,
      adapters: { claude: adapter("claude"), grok: adapter("grok") },
      sessionFactory: async (p, m) => { masters[p] = m; return fake; },
      readIdentity: async () => "third23@example.test",
    });
    expect(res.items.map((i) => [i.platform, i.status, i.account])).toEqual([["claude", "ok", "third23"], ["grok", "ok", "third23"]]);
    expect(masters).toEqual({ claude: "browser-master-third23", grok: "browser-master-third23" });
    const viaMcp = await mcpCall("cc_run", { op: "list", platforms: ["claude"], dry_run: true, account: "Third23@example.test" });
    expect(viaMcp.body.result.isError).toBeFalsy();
    expect(viaMcp.seen.run).toMatchObject({ op: "list", account: "Third23@example.test" });
  });
  it("TC-D023-10 src builds no account of its own and names none", () => {
    const d = tmp();
    // no file anywhere: no account at all, never a built-in one
    expect(loadAccounts(undefined, { hostFile: path.join(d, "a.json"), seedFile: path.join(d, "b.json") }).accounts).toEqual([]);
    const seeded = loadAccounts(undefined, { hostFile: path.join(d, "a.json") }); // the repository's seed
    const terms = seeded.accounts.flatMap((x) => [x.id, x.email, x.master, x.signIn?.google?.vaultLabel]).filter((t): t is string => !!t);
    const walk = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]);
    const hits = walk("src").flatMap((f) => { const t = fs.readFileSync(f, "utf8").toLowerCase(); return terms.filter((x) => t.includes(x.toLowerCase())).map((x) => `${f}: ${x}`); });
    expect(hits).toEqual([]);
  });
});
