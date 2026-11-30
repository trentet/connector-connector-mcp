import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { accountMaster, helmAccountsPath, loadAccounts, loadHandles, pickAccount, validateAccounts, type Accounts } from "../src/core/accounts.js";
import { accountCredential } from "../src/browser/signin.js";
import { parseFlags } from "../src/cli.js";
import { run } from "../src/core/runner.js";
import { PLATFORMS, type Platform, type Registry } from "../src/core/types.js";
import type { BrowserSession } from "../src/browser/chrome.js";
import type { PlatformAdapter } from "../src/adapters/types.js";

// Invented accounts only.
const ACC: Accounts = {
  version: 1,
  accounts: [
    { id: "first", email: "first@example.test", platforms: [...PLATFORMS], master: "browser-master-first", signIn: { google: { vaultLabel: "Google (first)" } } },
    { id: "second", email: "second@example.test", platforms: ["claude"], master: "browser-master-second", signIn: { google: { vaultLabel: "Google (second)" } } },
  ],
};

describe("accounts file", () => {
  it("the checked-in registry/accounts.json is valid, has no default and gives every account its own master", () => {
    const a = loadAccounts();
    expect(validateAccounts(a)).toEqual([]);
    expect("default" in a).toBe(false);
    expect(a.accounts.every((x) => typeof x.master === "string" && x.master !== "browser-master")).toBe(true);
  });
  it("rejects duplicates, paths as master folders, a missing master and a default field", () => {
    expect(validateAccounts({ ...ACC, default: "first" }).join()).toMatch(/there is no default account/);
    expect(validateAccounts({ ...ACC, accounts: [ACC.accounts[0], { ...ACC.accounts[1], master: "../elsewhere" }] }).join()).toMatch(/plain folder name/);
    expect(validateAccounts({ ...ACC, accounts: [ACC.accounts[0], { ...ACC.accounts[1], master: undefined as unknown as string }] }).join()).toMatch(/master: required/);
    expect(validateAccounts({ ...ACC, accounts: [ACC.accounts[0], { ...ACC.accounts[1], master: "browser-master" }] }).join()).toMatch(/master: required/);
    expect(validateAccounts({ ...ACC, accounts: [ACC.accounts[0], { ...ACC.accounts[0] }] }).join()).toMatch(/duplicate/);
    expect(validateAccounts({ ...ACC, accounts: [{ ...ACC.accounts[0], platforms: ["myspace" as Platform] }] }).join()).toMatch(/platforms/);
  });
  it("picks only the named account; no name, CC_ACCOUNT or an unknown id never chooses one", () => {
    expect(pickAccount(ACC, "second").id).toBe("second");
    expect(() => pickAccount(ACC, undefined)).toThrow(/ACCOUNT_NOT_AUTHORIZED/);
    process.env.CC_ACCOUNT = "second";
    try { expect(() => pickAccount(ACC, undefined)).toThrow(/ACCOUNT_NOT_AUTHORIZED/); } finally { delete process.env.CC_ACCOUNT; }
    expect(() => pickAccount(ACC, "ghost")).toThrow(/unknown account "ghost"/);
  });
  it("every account gets its own master next to the base folder; none uses the base folder itself", () => {
    const base = path.join("base", "browser-master");
    expect(accountMaster(ACC.accounts[0], base)).toBe(path.join("base", "browser-master-first"));
    expect(accountMaster(ACC.accounts[1], base)).toBe(path.join("base", "browser-master-second"));
  });
  it("no account email or account id appears in src/ (account facts are data)", () => {
    const a = loadAccounts();
    const terms = a.accounts.flatMap((x) => [x.email, x.id, x.master, x.signIn?.google?.vaultLabel]).filter((t): t is string => !!t);
    const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
    const hits = walk("src").flatMap((f) => { const t = fs.readFileSync(f, "utf8").toLowerCase(); return terms.filter((x) => t.includes(x.toLowerCase())).map((x) => `${f}: ${x}`); });
    expect(hits).toEqual([]);
  });
});

describe("ACCT-C17 accounts are named by their handles in HELM's handles file", () => {
  const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "cc-handles-"));
  const write = (dir: string, name: string, v: unknown) => { const f = path.join(dir, name); fs.writeFileSync(f, typeof v === "string" ? v : JSON.stringify(v)); return f; };
  const reg = (ids: string[]) => ({ version: 1, accounts: ids.map((id) => ({ id, platforms: ["claude"], master: `m-${id}` })) });
  it.each(["main", "Primary".toLowerCase(), "default", "master", "owner", "secondary", "account-1", "account2", "acct3", "acc-4"])("refuses %s as an account id", (id) => {
    expect(validateAccounts(reg([id])).join()).toMatch(/rank or a number/);
  });
  it("accepts a handle that only starts like a rank", () => {
    expect(validateAccounts(reg(["maintainer", "owners-club"]))).toEqual([]);
  });
  it("the handles file comes from HELM_ACCOUNTS_FILE, else the HELM path for the platform", () => {
    expect(helmAccountsPath({ HELM_ACCOUNTS_FILE: "/x/accounts.json" }, "linux")).toBe("/x/accounts.json");
    expect(helmAccountsPath({}, "win32")).toBe("D:\\GDrive\\HELM\\ACCOUNTS\\accounts.json");
    expect(helmAccountsPath({}, "linux")).toBe(path.join(os.homedir(), ".helm", "accounts.json"));
  });
  it("a missing, malformed or empty handles file refuses and names its path; nothing falls back to a default", () => {
    const d = tmp();
    const missing = path.join(d, "nope.json");
    expect(() => loadHandles(missing)).toThrow(/nope\.json is missing or unreadable/);
    expect(() => loadHandles(write(d, "bad.json", "{not json"))).toThrow(/not valid JSON/);
    expect(() => loadHandles(write(d, "empty.json", { accounts: [] }))).toThrow(/lists no accounts/);
    expect(() => loadHandles(write(d, "rank.json", { accounts: [{ handle: "main" }] }))).toThrow(/own handle/);
    expect([...loadHandles(write(d, "ok.json", { accounts: [{ handle: "alpha", fingerprints: ["f"] }, { handle: "beta" }] }))]).toEqual(["alpha", "beta"]);
  });
  it("loadAccounts refuses an account id that is not a handle, and a missing accounts file", () => {
    const d = tmp();
    const handles = write(d, "h.json", { accounts: [{ handle: "alpha" }] });
    expect(loadAccounts(write(d, "a1.json", reg(["alpha"])), handles).accounts.map((x) => x.id)).toEqual(["alpha"]);
    expect(() => loadAccounts(write(d, "a2.json", reg(["alpha", "beta"])), handles)).toThrow(/"beta" not a handle/);
    expect(() => loadAccounts(path.join(d, "none.json"), handles)).toThrow(/no default account/);
    expect(() => loadAccounts(write(d, "a3.json", reg(["alpha"])), path.join(d, "no-handles.json"))).toThrow(/missing or unreadable/);
  });
});

describe("--account", () => {
  it("is parsed for platform ops and needs a value", () => {
    const p = parseFlags(["helm-x", "--platform", "claude", "--account", "second"]);
    expect(p).toMatchObject({ ids: ["helm-x"], platforms: ["claude"], account: "second" });
    expect(parseFlags(["--account"])).toEqual({ error: expect.stringMatching(/account id/) });
    expect(parseFlags(["--account", "--dry-run"])).toEqual({ error: expect.stringMatching(/account id/) });
  });
});

describe("runner with accounts", () => {
  const reg: Registry = { version: 1, connectors: [{ id: "demo", name: "Demo", url: { type: "literal", value: "https://demo.example.test/mcp" }, auth: { mode: "none" }, platforms: [...PLATFORMS] }] };
  const harness = () => {
    const masters: Record<string, string | undefined> = {};
    const fake = { close: async () => {}, touched: new Set<string>() } as unknown as BrowserSession;
    const adapter = (p: Platform): PlatformAdapter => ({ platform: p, list: async () => ({ names: ["Demo"] }), add: async () => ({ status: "ok" }), remove: async () => ({ status: "ok" }), update: async () => ({ status: "ok" }), verify: async (ctx) => { await ctx.session(); return { status: "ok", detail: "seen" }; }, probe: async () => ({ status: "ok" }) });
    return { masters, adapters: Object.fromEntries(PLATFORMS.map((p) => [p, adapter(p)])), sessionFactory: async (p: Platform, m?: string) => { masters[p] = m; return fake; } };
  };
  it("opens the account's own master and skips the platforms the account is not used on", async () => {
    const h = harness();
    const res = await run(reg, { op: "verify", connectors: ["demo"], platforms: [...PLATFORMS], account: "second" }, { accounts: ACC, adapters: h.adapters, sessionFactory: h.sessionFactory, readIdentity: async () => "second@example.test" });
    expect(res.ok).toBe(true);
    expect(res.items.map((i) => [i.platform, i.status, i.account])).toEqual([["claude", "ok", "second"], ["chatgpt", "skipped", "second"], ["grok", "skipped", "second"]]);
    expect(h.masters).toEqual({ claude: "browser-master-second" });
  });
  it("every account's results are tagged with it and it opens its own master; none is the default (ACCT-C05 ACCT-C17)", async () => {
    const h = harness();
    const res = await run(reg, { op: "verify", connectors: ["demo"], platforms: [...PLATFORMS], account: "first" }, { accounts: ACC, adapters: h.adapters, sessionFactory: h.sessionFactory, readIdentity: async () => "first@example.test" });
    expect(res.items.every((i) => i.status === "ok" && i.account === "first")).toBe(true);
    expect(Object.keys(h.masters).sort()).toEqual([...PLATFORMS].sort());
    expect(Object.values(h.masters).every((m) => m === "browser-master-first")).toBe(true);
  });
  it("no account named: refused and no browser opens (ACCT-001)", async () => {
    const h = harness();
    const res = await run(reg, { op: "verify", connectors: ["demo"], platforms: [...PLATFORMS] }, { accounts: ACC, adapters: h.adapters, sessionFactory: h.sessionFactory });
    expect(res.ok).toBe(false);
    expect(res.items.every((i) => /^ACCOUNT_NOT_AUTHORIZED: /.test(i.detail ?? ""))).toBe(true);
    expect(h.masters).toEqual({});
  });
  it("an unknown account fails the call without opening a browser", async () => {
    const h = harness();
    const res = await run(reg, { op: "verify", connectors: ["demo"], platforms: ["claude"], account: "ghost" }, { accounts: ACC, adapters: h.adapters, sessionFactory: h.sessionFactory });
    expect(res.ok).toBe(false);
    expect(res.items[0].detail).toMatch(/unknown account/);
    expect(h.masters).toEqual({});
  });
});

describe("account credential from the vault", () => {
  const second = ACC.accounts[1];
  it("uses the entry, and fills in the account email when the entry has no username", async () => {
    const c = await accountCredential(second, 0, { vault: async () => ({ password: "pw-INVENTED-1", signInMethod: "google" }) });
    expect(c).toMatchObject({ username: "second@example.test", password: "pw-INVENTED-1" });
  });
  it("refuses an entry whose username is another email (never signs the wrong account in)", async () => {
    await expect(accountCredential(second, 0, { vault: async () => ({ username: "first@example.test", password: "pw-INVENTED-2" }) })).rejects.toThrow(/different email/);
  });
  it("waits for a missing entry when asked, and says what to add without printing a secret", async () => {
    const lines: string[] = [];
    let waited = 0;
    const c = await accountCredential(second, 60_000, { vault: async () => undefined, waitForVault: async (_l, ms) => { waited = ms; return { username: "second@example.test", password: "pw-INVENTED-3", signInMethod: "google" }; } }, (l) => lines.push(l));
    expect(waited).toBe(60_000);
    expect(c.password).toBe("pw-INVENTED-3");
    expect(lines.join("\n")).toMatch(/Google \(second\)/);
    expect(lines.join("\n")).not.toContain("pw-INVENTED");
  });
  it("fails clearly when the entry is still missing", async () => {
    await expect(accountCredential(second, 0, { vault: async () => undefined })).rejects.toThrow(/has no password/);
    // ACCT-C11 ACCT-C12: an entry without a method is settled on pull (here the vault is unreachable: refused); another method mismatches
    await expect(accountCredential(second, 0, { vault: async () => ({ password: "pw-INVENTED-4" }) })).rejects.toThrow(/^ACCOUNT_NOT_AUTHORIZED: .*records no sign-in method/);
    await expect(accountCredential(second, 0, { vault: async () => ({ password: "pw-INVENTED-5", signInMethod: "email" }) })).rejects.toThrow(/^ACCOUNT_MISMATCH: .*performs only a google sign-in.*recorded for this account is email/);
  });
});
