// @reqs ACCT-001 ACCT-002 ACCT-003 ACCT-C01 ACCT-C02 ACCT-C03 ACCT-C04 ACCT-C05 ACCT-C06 ACCT-C07 ACCT-C10 ACCT-C11 ACCT-C12 ACCT-C13 ACCT-C14 REQ-D002
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { generateKeyPairSync, sign } from "node:crypto";
import { chromium, type Browser } from "patchright";
import { afterAll, describe, expect, it } from "vitest";
import { LOGIN_PROVIDERS, pickAccount, validateAccounts, type Accounts } from "../src/core/accounts.js";
import { AccountMismatchError, AccountNotAuthorizedError, registryIdentity, assertLoginAccount, assertSameAccount, assertSameIdentity, assertSignInAccount, entryMatchesService, resolveVaultLoginMethod, signInService } from "../src/core/accountChoice.js";
import { lookupAccount, verifyEntry, type Lookup, type RegistryItem } from "../src/core/accountRegistry.js";
import { advanceOneStep, assertGoogleAccount, clickAccountChooserEntry, googleIdentity, loadConsentSpec } from "../src/browser/googleConsent.js";
import { loadIdentityProbes, openVerifiedSession, readPlatformAccount, readPlatformIdentity } from "../src/browser/identity.js";
import { runThreads } from "../src/threads.js";
import { run } from "../src/core/runner.js";
import type { Registry } from "../src/core/types.js";
import type { BrowserSession } from "../src/browser/chrome.js";
import type { PlatformAdapter } from "../src/adapters/types.js";
import { defaultSigninFn } from "../src/server/app.js";

const A = "first@example.test";
const B = "second@example.test";

const accounts = (n: number): Accounts => ({
  version: 1,
  default: "main",
  accounts: [
    { id: "main", email: A, platforms: ["claude"], signIn: { google: { vaultLabel: "Google main" } } },
    ...(n > 1 ? [{ id: "second-acct", email: B, platforms: ["claude"], master: "m-second", signIn: { google: { vaultLabel: "Google second" } } }] : []),
    { id: "nosignin", platforms: ["claude"], master: "m-nosignin" },
  ],
} as unknown as Accounts);

const reg = (byService: Record<string, Lookup>) => async (s: string): Promise<Lookup> => byService[s] ?? { status: "none", service: s };
const authorized = (service: string, account: string, signInMethod = "google"): Lookup => ({ status: "authorized", service, account, signInMethod });
const failsWith = async (p: Promise<unknown> | (() => unknown), cls: typeof AccountNotAuthorizedError | typeof AccountMismatchError, code: RegExp) => {
  const e = typeof p === "function" ? (() => { try { p(); return undefined; } catch (x) { return x; } })() : await p.then(() => undefined, (x) => x);
  expect(e).toBeInstanceOf(cls);
  expect(String((e as Error).message)).toMatch(code);
};
const refused = (p: Promise<unknown> | (() => unknown)) => failsWith(p, AccountNotAuthorizedError, /^ACCOUNT_NOT_AUTHORIZED: /);
const mismatched = (p: Promise<unknown> | (() => unknown)) => failsWith(p, AccountMismatchError, /^ACCOUNT_MISMATCH: /);

describe("ACCT-003 the signed-in account must be exactly the specified one", () => {
  it("match allowed (case and spaces ignored); mismatch refused; unknown refused; nothing specified refused", async () => {
    assertSameAccount("x", A, ` ${A.toUpperCase()} `);
    assertSameAccount("x", A, [A, A]);
    await mismatched(() => assertSameAccount("x", A, B));
    await mismatched(() => assertSameAccount("x", A, [A, B]));
    await refused(() => assertSameAccount("x", A, undefined));
    await refused(() => assertSameAccount("x", A, []));
    await refused(() => assertSameAccount("x", A, ""));
    await refused(() => assertSameAccount("x", undefined, A));
  });
  it("refusals never echo an account email", () => {
    for (const f of [() => assertSameAccount("x", A, B), () => assertSameAccount("x", A, undefined)]) {
      try { f(); } catch (e) { expect(String((e as Error).message)).not.toMatch(/@/); }
    }
  });
});

describe("ACCT-001 ACCT-C01 cc_signin / cc browser: the account is the one named in the call, nothing else", () => {
  it("no --account: refused even with a default, CC_ACCOUNT and only one account that can sign in", async () => {
    await refused(() => pickAccount(accounts(2), undefined, { CC_ACCOUNT: "second-acct" }, "explicit"));
    await refused(() => pickAccount(accounts(1), undefined, { CC_ACCOUNT: "main" }, "explicit"));
  });
  it("a named account is that account; unknown ids still fail", () => {
    expect(pickAccount(accounts(2), "second-acct", {}, "explicit").id).toBe("second-acct");
    expect(() => pickAccount(accounts(2), "nope", {}, "explicit")).toThrow(/unknown account/);
  });
  it("the named account must carry its email; an owner registry entry must agree; tampered refuses", async () => {
    const all = accounts(2);
    const second = all.accounts[1]!;
    await refused(assertSignInAccount(all.accounts.find((a) => a.id === "nosignin")!, { lookup: reg({}) }));
    await assertSignInAccount(second, { lookup: reg({}) });
    await assertSignInAccount(second, { lookup: reg({ [signInService("second-acct")]: authorized(signInService("second-acct"), B) }) });
    await mismatched(assertSignInAccount(second, { lookup: reg({ [signInService("second-acct")]: authorized(signInService("second-acct"), A) }) }));
    await refused(assertSignInAccount(second, { lookup: reg({ [signInService("second-acct")]: { status: "tampered", service: "x", reason: "bad" } }) }));
  });
  it("cc_signin's default handler with no account refuses before any browser or vault is touched (one account or two)", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cc-acct-"));
    for (const n of [1, 2]) {
      const file = path.join(dir, `accounts-${n}.json`);
      fs.writeFileSync(file, JSON.stringify(accounts(n)));
      await refused(defaultSigninFn(file, undefined, 0));
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe("ACCT-C02 grok.com email login only for the run's specified account", () => {
  const label = "Grok (grok.com email login)";
  const base = { service: "grok.com", label, username: A, expected: A };
  it("no account specified for the run: refused", async () => {
    await refused(assertLoginAccount({ ...base, expected: undefined }, { lookup: reg({}) }));
  });
  it("the vault entry is another account than the run's: refused", async () => {
    await mismatched(assertLoginAccount({ ...base, expected: B }, { lookup: reg({}) }));
  });
  it("the vault entry is the run's account: allowed; an owner entry naming someone else or tampered refuses", async () => {
    await assertLoginAccount(base, { lookup: reg({}) });
    await assertLoginAccount({ ...base, username: "FIRST@example.test" }, { lookup: reg({ "grok.com": authorized("grok.com", A, "email") }) });
    await mismatched(assertLoginAccount(base, { lookup: reg({ "grok.com": authorized("grok.com", B) }) }));
    await refused(assertLoginAccount(base, { lookup: reg({ "grok.com": { status: "tampered", service: "grok.com", reason: "bad" } }) }));
  });
});

describe("ACCT-C07 cc threads / cc settings: the named account is verified signed in before anything is read or changed", () => {
  const fake = () => { const h = { opened: 0, closed: 0 }; const s = { close: async () => { h.closed++; } } as unknown as BrowserSession; return { h, open: async () => { h.opened++; return s; }, s }; };
  it("signed in as the named account: the session is returned", async () => {
    const f = fake();
    expect(await openVerifiedSession("claude", A, f.open, async () => A.toUpperCase())).toBe(f.s);
    expect(f.h).toEqual({ opened: 1, closed: 0 });
  });
  it("another account signed in: ACCOUNT_MISMATCH and the session is closed", async () => {
    const f = fake();
    await failsWith(openVerifiedSession("claude", A, f.open, async () => B), AccountMismatchError, /ACCOUNT_MISMATCH: /);
    expect(f.h).toEqual({ opened: 1, closed: 1 });
  });
  it("signed-in account unknown (nothing read, or the reader failed): ACCOUNT_NOT_AUTHORIZED and the session is closed", async () => {
    for (const read of [async () => undefined, async () => { throw new Error("page crashed"); }]) {
      const f = fake();
      await failsWith(openVerifiedSession("claude", A, f.open, read), AccountNotAuthorizedError, /ACCOUNT_NOT_AUTHORIZED: /);
      expect(f.h).toEqual({ opened: 1, closed: 1 });
    }
  });
  it("no account specified: refused before any browser opens", async () => {
    const f = fake();
    await failsWith(openVerifiedSession("claude", undefined, f.open, async () => A), AccountNotAuthorizedError, /ACCOUNT_NOT_AUTHORIZED: /);
    expect(f.h.opened).toBe(0);
  });
  it("cc threads with a session signed in as another account reads nothing and reports the refusal", async () => {
    const f = fake();
    const rep = await runThreads({ open: () => openVerifiedSession("claude", A, f.open, async () => B), account: "main" });
    expect(rep.ok).toBe(false);
    expect(JSON.stringify(rep)).toContain("ACCOUNT_MISMATCH");
    expect(f.h.closed).toBe(1);
  });
});

describe("ACCT-C05 cc_run: the run's account is required and each session's signed-in account is verified", () => {
  const demo: Registry = { version: 1, connectors: [{ id: "demo", name: "Demo", url: { type: "literal", value: "https://demo.example.test/mcp" }, auth: { mode: "none" }, platforms: ["claude"] }] };
  const harness = (seen: string | undefined) => {
    const h = { opened: 0, closed: 0, acted: 0, read: 0 };
    const fake = { close: async () => { h.closed++; }, touched: new Set<string>() } as unknown as BrowserSession;
    const adapter: PlatformAdapter = { platform: "claude", list: async () => ({ names: [] }), add: async () => ({ status: "ok" }), remove: async () => ({ status: "ok" }), update: async () => ({ status: "ok" }), verify: async (ctx) => { await ctx.session(); h.acted++; return { status: "ok" }; }, probe: async () => ({ status: "ok" }) };
    const opts = { accounts: accounts(2), adapters: { claude: adapter }, sessionFactory: async () => { h.opened++; return fake; }, readIdentity: async () => { h.read++; return seen; } };
    return { h, opts };
  };
  const req = (account?: string) => ({ op: "verify" as const, connectors: ["demo"], platforms: ["claude" as const], ...(account ? { account } : {}) });
  it("no account specified: every item refused, no browser opened", async () => {
    const { h, opts } = harness(A);
    const r = await run(demo, req(), opts);
    expect(r.ok).toBe(false);
    expect(r.items[0]!.detail).toMatch(/^ACCOUNT_NOT_AUTHORIZED: /);
    expect(h).toMatchObject({ opened: 0, acted: 0 });
  });
  it("signed in as the run's account: allowed", async () => {
    const { h, opts } = harness(A);
    const r = await run(demo, req("main"), opts);
    expect(r.ok).toBe(true);
    expect(h).toMatchObject({ opened: 1, read: 1, acted: 1 });
  });
  it("signed in as another account: refused, session closed, the adapter never acts", async () => {
    const { h, opts } = harness(B);
    const r = await run(demo, req("main"), opts);
    expect(r.ok).toBe(false);
    expect(r.items[0]!.detail).toMatch(/ACCOUNT_MISMATCH: /);
    expect(h.acted).toBe(0);
    expect(h.closed).toBeGreaterThanOrEqual(1);
  });
  it("signed-in account unknown (no reader, unreadable, or the reader failed): refused", async () => {
    for (const seen of [undefined, ""]) {
      const { h, opts } = harness(seen);
      const r = await run(demo, req("main"), opts);
      expect(r.items[0]!.detail).toMatch(/ACCOUNT_NOT_AUTHORIZED: /);
      expect(h.acted).toBe(0);
    }
    const { h, opts } = harness(A);
    const r = await run(demo, req("main"), { ...opts, readIdentity: async () => { throw new Error("page crashed"); } });
    expect(r.items[0]!.detail).toMatch(/ACCOUNT_NOT_AUTHORIZED: /);
    expect(h.acted).toBe(0);
  });
  it("a platform without a reader is unknown and nothing is navigated; claude and grok (ACCT-C10) have readers", async () => {
    let navigated = 0;
    const s = { page: { goto: async () => { navigated++; }, evaluate: async () => ({}) } } as unknown as BrowserSession;
    expect(await readPlatformIdentity("nowhere", s)).toBeUndefined();
    expect(navigated).toBe(0);
    expect(loadIdentityProbes().claude).toMatchObject({ fetch: "https://claude.ai/api/account", emailField: "email_address" });
    expect(loadIdentityProbes().grok?.fetch).toBe("https://grok.com/api/auth/session");
  });
});

describe("ACCT-C10 grok.com: the signed-in email and its login method are read, and must match the run's account", () => {
  const grok = loadIdentityProbes().grok!;
  const sessionWith = (body: unknown) => {
    const h = { navigated: [] as string[], fetched: [] as string[] };
    const s = { page: { goto: async (u: string) => { h.navigated.push(u); }, evaluate: async (_f: unknown, u: string) => { h.fetched.push(u); return body; } } } as unknown as BrowserSession;
    return { h, s };
  };
  it("the reader is grok.com's same-origin session endpoint: session.email and session.signInMethod (not yet seen signed in live)", () => {
    expect(grok).toMatchObject({ page: "https://grok.com/", fetch: "https://grok.com/api/auth/session", statusField: "status", okStatus: "authenticated", emailField: "session.email", providerField: "session.signInMethod", liveVerified: true });
  });
  it("tells an email login, Google and X apart, by enum name or number", async () => {
    for (const [m, want] of [["EMAIL_PASSWORD", "email"], [1, "email"], ["EMAIL_CODE", "email"], ["GOOGLE_OAUTH2", "google"], [2, "google"], ["X_OAUTH2", "x"], [3, "x"], ["x_oauth2", "x"], ["APPLE_OAUTH2", "apple"]] as const) {
      const { h, s } = sessionWith({ status: "authenticated", session: { email: A, userId: "u-1", signInMethod: m } });
      expect(await readPlatformAccount("grok", s)).toEqual({ email: A, provider: want, providerRaw: String(m) });
      expect(h).toEqual({ navigated: ["https://grok.com/"], fetched: ["https://grok.com/api/auth/session"] });
    }
  });
  it("signed out (the live response {\"status\":\"unauthenticated\"}), blocked, no email, or no JSON: nothing is identified", async () => {
    for (const body of [{ status: "unauthenticated" }, { status: "blocked", session: { email: A, signInMethod: "X_OAUTH2" } }, { status: "authenticated", session: { signInMethod: "X_OAUTH2" } }, null, "not json"]) {
      expect(await readPlatformAccount("grok", sessionWith(body).s)).toEqual({});
    }
  });
  it("a missing, UNSPECIFIED or unrecognised login method reports the email with no provider", async () => {
    for (const m of [undefined, "UNSPECIFIED", 0, "SOMETHING_NEW"]) {
      const r = await readPlatformAccount("grok", sessionWith({ session: { email: A, ...(m === undefined ? {} : { signInMethod: m }) } }).s);
      expect(r.email).toBe(A);
      expect(r.provider).toBeUndefined();
    }
  });
  it("every provider the reader can report is one an account entry may specify", () => {
    for (const v of Object.values(grok.providerMap ?? {})) expect(LOGIN_PROVIDERS).toContain(v);
  });
  it("the email must match; the login method must match too when the account specifies one", async () => {
    assertSameIdentity("grok", { email: A }, { email: A, provider: "google" });
    assertSameIdentity("grok", { email: A, provider: "x" }, { email: A.toUpperCase(), provider: "X" });
    await mismatched(() => assertSameIdentity("grok", { email: A, provider: "x" }, { email: B, provider: "x" }));
    await mismatched(() => assertSameIdentity("grok", { email: A, provider: "x" }, { email: A, provider: "google" }));
    await refused(() => assertSameIdentity("grok", { email: A, provider: "x" }, { email: A }));
    await refused(() => assertSameIdentity("grok", { email: A, provider: "x" }, A));
    await refused(() => assertSameIdentity("grok", { email: A }, {}));
    await refused(() => assertSameIdentity("grok", { email: A }, undefined));
  });
  it("cc_run: a session signed in with another login method than the owner recorded is refused and nothing acts (ACCT-C11)", async () => {
    const reg: Registry = { version: 1, connectors: [{ id: "demo", name: "Demo", url: { type: "literal", value: "https://demo.example.test/mcp" }, auth: { mode: "none" }, platforms: ["claude"] }] };
    const accts = { version: 1, default: "main", accounts: [{ id: "main", email: A, platforms: ["claude"], loginProvider: { claude: "google" } }] } as unknown as Accounts;
    const go = async (seen: unknown) => {
      let acted = 0;
      const fake = { close: async () => {}, touched: new Set<string>() } as unknown as BrowserSession;
      const adapter: PlatformAdapter = { platform: "claude", list: async () => ({ names: [] }), add: async () => ({ status: "ok" }), remove: async () => ({ status: "ok" }), update: async () => ({ status: "ok" }), verify: async (ctx) => { await ctx.session(); acted++; return { status: "ok" }; }, probe: async () => ({ status: "ok" }) };
      const r = await run(reg, { op: "verify", connectors: ["demo"], platforms: ["claude"], account: "main" }, { accounts: accts, adapters: { claude: adapter }, sessionFactory: async () => fake, readIdentity: async () => seen as never, lookup: async (svc) => (svc === "claude.ai" ? authorized("claude.ai", A, "google") : { status: "none", service: svc }) });
      return { detail: r.items[0]!.detail ?? "", acted };
    };
    expect((await go({ email: A, provider: "google" })).acted).toBe(1);
    const m = await go({ email: A, provider: "x" });
    expect(m.detail).toMatch(/ACCOUNT_MISMATCH: /);
    expect(m.acted).toBe(0);
    for (const seen of [{ email: A }, A]) {
      const u = await go(seen);
      expect(u.detail).toMatch(/ACCOUNT_NOT_AUTHORIZED: /);
      expect(u.acted).toBe(0);
    }
  });
  it("cc threads / settings / seed: openVerifiedSession checks the login method too", async () => {
    let closed = 0;
    const s = { close: async () => { closed++; } } as unknown as BrowserSession;
    await mismatched(openVerifiedSession("grok", { email: A, provider: "x" }, async () => s, async () => ({ email: A, provider: "google" })));
    expect(closed).toBe(1);
    expect(await openVerifiedSession("grok", { email: A, provider: "x" }, async () => s, async () => ({ email: A, provider: "x" }))).toBe(s);
  });
  it("accounts.json: loginProvider names a platform and a known login method", () => {
    const base = { version: 1, default: "main", accounts: [{ id: "main", email: A, platforms: ["grok"] }] };
    const withLp = (lp: unknown) => ({ ...base, accounts: [{ ...base.accounts[0], loginProvider: lp }] });
    expect(validateAccounts(withLp({ grok: "x" }))).toEqual([]);
    expect(validateAccounts(withLp({ grok: "twitter" })).join(" ")).toMatch(/loginProvider\.grok/);
    expect(validateAccounts(withLp({ amazon: "email" })).join(" ")).toMatch(/loginProvider\.amazon: not a platform/);
    expect(validateAccounts(withLp("x")).join(" ")).toMatch(/loginProvider: an object/);
  });
});

describe("ACCT-C11 ACCT-C12 the expected login method is only the one the owner recorded; older entries stay valid", () => {
  const incomplete: Lookup = { status: "incomplete", service: "grok.com", account: A, reason: "no method" };
  it("registryIdentity: the recorded method is the expected provider; loginProvider is only a cross-check; an older entry still names its account", async () => {
    expect(await registryIdentity("grok", { email: A }, { lookup: reg({ "grok.com": authorized("grok.com", A, "email") }) })).toEqual({ email: A, provider: "email" });
    expect(await registryIdentity("grok", { email: A, provider: "x" }, { lookup: reg({}) })).toEqual({ email: A });
    expect(await registryIdentity("grok", { email: A }, { lookup: reg({ "grok.com": incomplete }) })).toEqual({ email: A });
    await mismatched(registryIdentity("grok", { email: A }, { lookup: reg({ "grok.com": { ...incomplete, account: B } }) }));
    await mismatched(registryIdentity("grok", { email: A, provider: "google" }, { lookup: reg({ "grok.com": authorized("grok.com", A, "email") }) }));
    await mismatched(registryIdentity("grok", { email: A }, { lookup: reg({ "grok.com": authorized("grok.com", B, "email") }) }));
  });
  it("assertLoginAccount returns only the registry's recorded method (none: undefined), never one for the platform", async () => {
    const base = { service: "grok.com", label: "Grok (grok.com email login)", username: A, expected: A };
    expect(await assertLoginAccount(base, { lookup: reg({}) })).toBeUndefined();
    expect(await assertLoginAccount(base, { lookup: reg({ "grok.com": authorized("grok.com", A, "x") }) })).toBe("x");
    expect(await assertLoginAccount(base, { lookup: reg({ "grok.com": incomplete }) })).toBeUndefined();
    await mismatched(assertLoginAccount(base, { lookup: reg({ "grok.com": { ...incomplete, account: B } }) }));
  });
  it("claude.ai's Google sign-in: a recorded method other than google mismatches; an older entry without one is fine", async () => {
    const second = accounts(2).accounts[1]!;
    const svc = signInService("second-acct");
    await mismatched(assertSignInAccount(second, { lookup: reg({ [svc]: authorized(svc, B, "email") }) }));
    await assertSignInAccount(second, { lookup: reg({ [svc]: { status: "incomplete", service: svc, account: B, reason: "x" } }) });
  });
  it("cc_run: an older entry without a method verifies the email only; a recorded method must be the session's", async () => {
    const regy: Registry = { version: 1, connectors: [{ id: "demo", name: "Demo", url: { type: "literal", value: "https://demo.example.test/mcp" }, auth: { mode: "none" }, platforms: ["claude"] }] };
    const accts = { version: 1, default: "main", accounts: [{ id: "main", email: A, platforms: ["claude"] }] } as unknown as Accounts;
    const go = async (lookup: Lookup, seen: unknown) => {
      let acted = 0;
      const fake = { close: async () => {}, touched: new Set<string>() } as unknown as BrowserSession;
      const adapter: PlatformAdapter = { platform: "claude", list: async () => ({ names: [] }), add: async () => ({ status: "ok" }), remove: async () => ({ status: "ok" }), update: async () => ({ status: "ok" }), verify: async (ctx) => { await ctx.session(); acted++; return { status: "ok" }; }, probe: async () => ({ status: "ok" }) };
      const r = await run(regy, { op: "verify", connectors: ["demo"], platforms: ["claude"], account: "main" }, { accounts: accts, adapters: { claude: adapter }, sessionFactory: async () => fake, readIdentity: async () => seen as never, lookup: async () => lookup });
      return { detail: r.items[0]!.detail ?? "", acted };
    };
    expect((await go({ status: "incomplete", service: "claude.ai", account: A, reason: "x" }, { email: A, provider: "email" })).acted).toBe(1);
    const other = await go({ status: "incomplete", service: "claude.ai", account: A, reason: "x" }, { email: B, provider: "google" });
    expect(other.detail).toMatch(/ACCOUNT_MISMATCH: /); expect(other.acted).toBe(0);
    expect((await go(authorized("claude.ai", A, "google"), { email: A, provider: "google" })).acted).toBe(1);
    const mm = await go(authorized("claude.ai", A, "email"), { email: A, provider: "google" });
    expect(mm.detail).toMatch(/ACCOUNT_MISMATCH: /); expect(mm.acted).toBe(0);
  });
});

describe("ACCT-C04 registry entries are verified against vault-mcp's key", () => {
  const { privateKey, publicKey } = generateKeyPairSync("ed25519");
  const other = generateKeyPairSync("ed25519");
  const pem = publicKey.export({ type: "spki", format: "pem" }).toString();
  const entry = (service: string, account: string, key = privateKey): RegistryItem => {
    const issued = "2026-11-11T23:00:00.000Z";
    const sig = sign(null, Buffer.from(`account-authorization-v2|${service}|${account}|email|${issued}`), key).toString("base64url");
    return { name: `account-authorization/${service}`, notes: `service=${service}\nsign_in_method=email\nissued_at=${issued}\nauth_sig=${sig}`, login: { username: account } };
  };
  it("ACCT-C11: the signed sign-in method is reported; a changed or unknown one is tampered; a v1 entry without one is incomplete", () => {
    expect(verifyEntry("grok.com", entry("grok.com", A), pem)).toEqual(authorized("grok.com", A, "email"));
    const e = entry("grok.com", A);
    expect(verifyEntry("grok.com", { ...e, notes: e.notes!.replace("sign_in_method=email", "sign_in_method=google") }, pem).status).toBe("tampered");
    expect(verifyEntry("grok.com", { ...e, notes: e.notes!.replace("sign_in_method=email", "sign_in_method=twitter") }, pem).status).toBe("tampered");
    const at = "2026-11-11T23:00:00.000Z";
    const v1 = sign(null, Buffer.from(`account-authorization-v1|grok.com|${A}|${at}`), privateKey).toString("base64url");
    const old = verifyEntry("grok.com", { name: "account-authorization/grok.com", notes: `service=grok.com\nissued_at=${at}\nauth_sig=${v1}`, login: { username: A } }, pem);
    expect(old.status).toBe("incomplete");
  });
  it("a signed entry is authorized; another key, a changed account or no signature is tampered", () => {
    expect(verifyEntry("grok.com", entry("grok.com", A), pem)).toEqual(authorized("grok.com", A, "email"));
    expect(verifyEntry("grok.com", entry("grok.com", A, other.privateKey), pem).status).toBe("tampered");
    expect(verifyEntry("grok.com", { ...entry("grok.com", A), login: { username: B } }, pem).status).toBe("tampered");
    expect(verifyEntry("grok.com", { name: "account-authorization/grok.com", login: { username: A } }, pem).status).toBe("tampered");
  });
  it("two entries for one service are tampered; none is none; an unreachable vault is unavailable", async () => {
    const src = (items: RegistryItem[]) => ({ listItems: async () => items, publicKeyPem: async () => pem });
    expect((await lookupAccount("WWW.Grok.com", src([entry("grok.com", A)]))).status).toBe("authorized");
    expect((await lookupAccount("grok.com", src([entry("grok.com", A), entry("grok.com", B)]))).status).toBe("tampered");
    expect((await lookupAccount("grok.com", src([entry("cc-signin:main", A)]))).status).toBe("none");
    expect((await lookupAccount("grok.com", { listItems: async () => { throw new Error("down"); }, publicKeyPem: async () => pem })).status).toBe("unavailable");
  });
});

function findChrome(): string | undefined {
  if (process.env.CC_TEST_CHROME) return process.env.CC_TEST_CHROME;
  const root = process.env.PLAYWRIGHT_BROWSERS_PATH;
  if (!root || !fs.existsSync(root)) return undefined;
  const dir = fs.readdirSync(root).filter((d) => /^chromium-\d+$/.test(d)).sort().at(-1);
  if (!dir) return undefined;
  return ["chrome-win64", "chrome-win"].map((d) => path.join(root, dir, d, "chrome.exe")).find((exe) => fs.existsSync(exe));
}
const browser: Browser | undefined = await chromium.launch({ headless: true, executablePath: findChrome() }).catch(() => undefined);
afterAll(async () => { await browser?.close(); }, 30_000); // closing Chromium can take >10s while the full suite loads the host

describe.skipIf(!browser)("ACCT-C03 the Google account chooser: only our own tile, never the first one (real Chromium)", { timeout: 30_000 }, () => {
  const html = `<body><ul>
    <li id="t1" onclick="document.body.dataset.clicked='t1'">Trent One ${A}</li>
    <li id="t2" onclick="document.body.dataset.clicked='t2'">Trent Two ${B}</li>
    <li id="t3" onclick="document.body.dataset.clicked='t3'">Use another account</li></ul>
    <div role="button" onclick="document.body.dataset.clicked='both'">${A} ${B}</div></body>`;
  const clicked = async (ownEmail?: string) => {
    const page = await browser!.newPage();
    try {
      await page.setContent(html);
      const r = await clickAccountChooserEntry(page, loadConsentSpec(), ownEmail);
      return { r, clicked: await page.evaluate(() => document.body.dataset.clicked ?? "") };
    } finally { await page.close(); }
  };
  it("no own account: nothing is clicked (the old first-tile fallback is gone)", async () => {
    expect(await clicked(undefined)).toEqual({ r: undefined, clicked: "" });
  });
  it("our account not on the chooser: nothing is clicked", async () => {
    expect(await clicked("third@example.test")).toEqual({ r: undefined, clicked: "" });
  });
  it("our account on the chooser: exactly its tile, never an element naming two accounts", async () => {
    const out = await clicked(B.toUpperCase());
    expect(out.clicked).toBe("t2");
    expect(out.r).toMatch(/our own account/);
  }, 20000);
  it("a live tile keeps name, email and 'Signed out' in separate blocks: still our tile (their text glues together with no space)", async () => {
    const page = await browser!.newPage();
    try {
      await page.setContent(`<body><ul><li><div role="link" id="own" onclick="document.body.dataset.clicked='own'"><div>Trent Two</div><div>${B}</div><div>Signed out</div></div></li>
        <li><div role="link" onclick="document.body.dataset.clicked='other'"><div>Use another account</div></div></li></ul></body>`);
      const r = await clickAccountChooserEntry(page, loadConsentSpec(), B);
      expect(r).toMatch(/our own account/);
      expect(await page.evaluate(() => document.body.dataset.clicked ?? "")).toBe("own");
    } finally { await page.close(); }
  }, 20000);
});

describe.skipIf(!browser)("ACCT-C05 the claude identity reader against a fake claude.ai (real Chromium)", { timeout: 30_000 }, () => {
  it("reads the email from the account endpoint; no email is unknown", async () => {
    let email: string | undefined = A;
    const srv = http.createServer((req, res) => {
      if (req.url === "/api/account") { res.setHeader("content-type", "application/json"); return res.end(JSON.stringify(email ? { email_address: email } : {})); }
      res.setHeader("content-type", "text/html"); res.end("<p>chats</p>");
    });
    await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
    const base = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`;
    const page = await browser!.newPage();
    try {
      const probes = { claude: { page: `${base}/`, fetch: `${base}/api/account`, emailField: "email_address", liveVerified: false, note: "test" } };
      const s = { page } as unknown as BrowserSession;
      expect(await readPlatformIdentity("claude", s, probes)).toBe(A);
      email = undefined;
      expect(await readPlatformIdentity("claude", s, probes)).toBeUndefined();
    } finally { await page.close(); srv.close(); }
  });
});

describe.skipIf(!browser)("ACCT-C06 cc_reauth / cc_signin: Google pages are acted on only while showing the specified account (real Chromium)", { timeout: 30_000 }, () => {
  const spec = loadConsentSpec();
  const onPage = async <T>(html: string, f: (p: import("patchright").Page) => Promise<T>) => {
    const page = await browser!.newPage();
    try { await page.setContent(html); return await f(page); } finally { await page.close(); }
  };
  const consent = (chip: string) => `<body>${chip}<button onclick="document.body.dataset.clicked='allow'">Allow</button><button onclick="document.body.dataset.clicked='continue'">Continue</button></body>`;
  const clicked = (p: import("patchright").Page) => p.evaluate(() => document.body.dataset.clicked ?? "");
  it("reads [data-email] and the account chip's aria-label", async () => {
    expect(await onPage(`<div data-email="${A}"></div><a aria-label="Google Account: Someone (${B})"></a><p>${B} in text is not identity</p>`, (p) => googleIdentity(p, spec))).toEqual([A, B]);
    expect(await onPage(`<p>${A}</p>`, (p) => googleIdentity(p, spec))).toEqual([]);
  });
  it("own account shown: allowed and the step proceeds", async () => {
    await onPage(consent(`<div data-email="${A}"></div>`), async (p) => {
      await assertGoogleAccount(p, spec, A);
      expect(await advanceOneStep(p, { username: A }, spec, "consent")).toBe("clicked Continue");
      expect(await clicked(p)).toBe("continue");
    });
  });
  it("another account signed in: ACCOUNT_MISMATCH and nothing is clicked (consent and sign-in modes)", async () => {
    for (const mode of ["consent", "signin"] as const) {
      await onPage(consent(`<div data-email="${B}"></div>`), async (p) => {
        await mismatched(advanceOneStep(p, { username: A }, spec, mode));
        expect(await clicked(p)).toBe("");
      });
    }
  });
  it("our account and another both shown: ACCOUNT_MISMATCH, nothing clicked", async () => {
    await onPage(consent(`<div data-email="${A}"></div><a aria-label="Google Account: X (${B})"></a>`), async (p) => {
      await mismatched(advanceOneStep(p, { username: A }, spec, "consent"));
      expect(await clicked(p)).toBe("");
    });
  });
  it("no account shown (unverifiable) or no account specified: ACCOUNT_NOT_AUTHORIZED, nothing clicked", async () => {
    await onPage(consent(""), async (p) => {
      await refused(advanceOneStep(p, { username: A }, spec, "consent"));
      expect(await clicked(p)).toBe("");
    });
    await onPage(consent(`<div data-email="${A}"></div>`), async (p) => {
      await refused(advanceOneStep(p, {}, spec, "consent"));
      expect(await clicked(p)).toBe("");
    });
  });
});

describe("ACCT-C13 the expected login method comes from the matching vault login", () => {
  const vault = (entries: { label: string; method?: string }[]) => async () => entries;
  const none = reg({});

  it("a vault item is for a service by URI host or by the service host in its label", () => {
    expect(entryMatchesService("Grok (grok.com email login)", [], "grok.com")).toBe(true);
    expect(entryMatchesService("Grok (grok.com email login)", [], "www.grok.com")).toBe(true);
    expect(entryMatchesService("Google Account (ulostthegamers@gmail.com)", [], "grok.com")).toBe(false);
    expect(entryMatchesService("Grok login", ["grok.com"], "grok.com")).toBe(true);
    expect(entryMatchesService("Grok login", ["www.grok.com"], "grok.com")).toBe(true);
    expect(entryMatchesService("Grok login", ["accounts.x.ai"], "grok.com")).toBe(false);
    expect(entryMatchesService("other", [], "grok.com")).toBe(false);
  });

  it("one matching vault login supplies the method even when the registry has none", () => {
    expect(resolveVaultLoginMethod([{ label: "Grok (grok.com email login)", method: "email" }])).toBe("email");
    expect(resolveVaultLoginMethod([{ label: "Grok (grok.com email login)", method: "email" }, { label: "Grok spare" }])).toBe("email");
    expect(resolveVaultLoginMethod([])).toBeUndefined();
    expect(resolveVaultLoginMethod([], "google")).toBe("google");
  });

  it("several vault logins that agree use that method; the vault wins over a differing registry method", () => {
    expect(resolveVaultLoginMethod([{ label: "a", method: "email" }, { label: "b", method: "EMAIL" }])).toBe("email");
    expect(resolveVaultLoginMethod([{ label: "a", method: "email" }], "google")).toBe("email");
  });

  it("several that disagree are refused unless the registry picks one of them", () => {
    expect(() => resolveVaultLoginMethod([{ label: "a", method: "email" }, { label: "b", method: "google" }])).toThrow(AccountNotAuthorizedError);
    expect(() => resolveVaultLoginMethod([{ label: "a", method: "email" }, { label: "b", method: "google" }])).toThrow(/disagree on sign-in method \(email, google\)/);
    expect(resolveVaultLoginMethod([{ label: "a", method: "email" }, { label: "b", method: "google" }], "email")).toBe("email");
  });

  it("several that disagree, with a registry method that is not one of them, are refused", async () => {
    await refused(() => resolveVaultLoginMethod([{ label: "a", method: "email" }, { label: "b", method: "google" }], "x"));
    await refused(() => resolveVaultLoginMethod([{ label: "a", method: "not-a-method" }]));
  });

  it("registryIdentity uses the single vault login method when the registry is empty or incomplete", async () => {
    const logins = vault([{ label: "Grok (grok.com email login)", method: "email" }]);
    expect(await registryIdentity("grok", { email: A }, { lookup: none, listVaultLogins: logins })).toEqual({ email: A, provider: "email" });
    expect(await registryIdentity("grok", { email: A }, { lookup: reg({ "grok.com": { status: "incomplete", service: "grok.com", account: A, reason: "no method" } }), listVaultLogins: logins })).toEqual({ email: A, provider: "email" });
  });

  it("a Google session is refused when the vault login records email", async () => {
    const id = await registryIdentity("grok", { email: A }, { lookup: none, listVaultLogins: vault([{ label: "Grok (grok.com email login)", method: "email" }]) });
    expect(id).toEqual({ email: A, provider: "email" });
    await mismatched(() => assertSameIdentity("grok", id, { email: A, provider: "google" }));
    assertSameIdentity("grok", id, { email: A, provider: "email" });
    await refused(() => assertSameIdentity("grok", id, { email: A }));
  });

  it("cc_run takes the vault login method when the registry has none, and refuses a Google session", async () => {
    const regy: Registry = { version: 1, connectors: [{ id: "demo", name: "Demo", url: { type: "literal", value: "https://demo.example.test/mcp" }, auth: { mode: "none" }, platforms: ["grok"] }] };
    const accts = { version: 1, default: "main", accounts: [{ id: "main", email: A, platforms: ["grok"] }] } as unknown as Accounts;
    const go = async (seen: unknown) => {
      let acted = 0;
      const fake = { close: async () => {}, touched: new Set<string>() } as unknown as BrowserSession;
      const adapter: PlatformAdapter = { platform: "grok", list: async () => ({ names: [] }), add: async () => ({ status: "ok" }), remove: async () => ({ status: "ok" }), update: async () => ({ status: "ok" }), verify: async (ctx) => { await ctx.session(); acted++; return { status: "ok" }; }, probe: async () => ({ status: "ok" }) };
      const r = await run(regy, { op: "verify", connectors: ["demo"], platforms: ["grok"], account: "main" }, { accounts: accts, adapters: { grok: adapter }, sessionFactory: async () => fake, readIdentity: async () => seen as never, lookup: async () => ({ status: "none", service: "grok.com" }), listVaultLogins: async () => [{ label: "Grok (grok.com email login)", method: "email" }] });
      return { detail: r.items[0]!.detail ?? "", acted };
    };
    expect((await go({ email: A, provider: "email" })).acted).toBe(1);
    const google = await go({ email: A, provider: "google" });
    expect(google.detail).toMatch(/ACCOUNT_MISMATCH: /); expect(google.acted).toBe(0);
    const unread = await go({ email: A });
    expect(unread.detail).toMatch(/ACCOUNT_NOT_AUTHORIZED: /); expect(unread.acted).toBe(0);
  });
});

describe("ACCT-C14 signed-out sessions may sign in with the vault login, then are re-verified", () => {
  const demo: Registry = { version: 1, connectors: [{ id: "demo", name: "Demo", url: { type: "literal", value: "https://demo.example.test/mcp" }, auth: { mode: "none" }, platforms: ["grok"] }] };
  const accts = { version: 1, default: "main", accounts: [{ id: "main", email: A, platforms: ["grok"], loginProvider: { grok: "email" } }] } as unknown as Accounts;
  const vault = async () => [{ label: "Grok (grok.com email login)", method: "email" }];
  const go = async (reads: unknown[], ensure?: () => Promise<void>) => {
    const h = { opened: 0, closed: 0, acted: 0, read: 0, ensure: 0 };
    const fake = { close: async () => { h.closed++; }, touched: new Set<string>() } as unknown as BrowserSession;
    const adapter: PlatformAdapter = {
      platform: "grok",
      list: async () => ({ names: [] }),
      add: async () => ({ status: "ok" }),
      remove: async () => ({ status: "ok" }),
      update: async () => ({ status: "ok" }),
      verify: async (ctx) => { await ctx.session(); h.acted++; return { status: "ok" }; },
      probe: async () => ({ status: "ok" }),
      ...(ensure ? { ensureSignedIn: async () => { h.ensure++; await ensure(); } } : {}),
    };
    let i = 0;
    const r = await run(demo, { op: "verify", connectors: ["demo"], platforms: ["grok"], account: "main" }, {
      accounts: accts,
      adapters: { grok: adapter },
      sessionFactory: async () => { h.opened++; return fake; },
      readIdentity: async () => { h.read++; return reads[Math.min(i++, reads.length - 1)] as never; },
      listVaultLogins: vault,
    });
    return { detail: r.items[0]!.detail ?? "", ok: r.ok, h };
  };
  it("signed out, then vault email login yields the expected email and method: allowed, and the adapter acts", async () => {
    const r = await go([undefined, { email: A, provider: "email" }], async () => {});
    expect(r.ok).toBe(true);
    expect(r.h).toMatchObject({ opened: 1, read: 2, ensure: 1, acted: 1 });
  });
  it("signed out, then login yields a Google session: refused, the session is closed, nothing acts", async () => {
    const r = await go([undefined, { email: A, provider: "google" }], async () => {});
    expect(r.detail).toMatch(/ACCOUNT_MISMATCH: /);
    expect(r.h.ensure).toBe(1);
    expect(r.h.acted).toBe(0);
    expect(r.h.closed).toBeGreaterThanOrEqual(1);
  });
  it("signed out, then login yields a different account: refused, nothing acts", async () => {
    const r = await go([undefined, { email: B, provider: "email" }], async () => {});
    expect(r.detail).toMatch(/ACCOUNT_MISMATCH: /);
    expect(r.h.ensure).toBe(1);
    expect(r.h.acted).toBe(0);
  });
  it("already signed in as another account: ensureSignedIn is not called, mismatch, nothing acts", async () => {
    const r = await go([{ email: B, provider: "email" }], async () => {});
    expect(r.detail).toMatch(/ACCOUNT_MISMATCH: /);
    expect(r.h).toMatchObject({ ensure: 0, acted: 0, read: 1 });
  });
  it("already signed in with a method other than the vault's: ensureSignedIn is not called, mismatch, nothing acts", async () => {
    const r = await go([{ email: A, provider: "google" }], async () => {});
    expect(r.detail).toMatch(/ACCOUNT_MISMATCH: /);
    expect(r.h).toMatchObject({ ensure: 0, acted: 0, read: 1 });
  });
  it("already signed in as the expected email and email method: ensureSignedIn is not called, and the adapter acts", async () => {
    const r = await go([{ email: A, provider: "email" }], async () => {});
    expect(r.ok).toBe(true);
    expect(r.h).toMatchObject({ ensure: 0, acted: 1, read: 1 });
  });
  it("identity still unreadable after ensureSignedIn (signed in but unreadable, or sign-in failed to establish a session): refused", async () => {
    const r = await go([undefined, undefined], async () => {});
    expect(r.detail).toMatch(/ACCOUNT_NOT_AUTHORIZED: /);
    expect(r.h).toMatchObject({ ensure: 1, acted: 0, read: 2 });
  });
  it("a platform with no ensureSignedIn keeps today's refusal when the session cannot be read", async () => {
    const r = await go([undefined]);
    expect(r.detail).toMatch(/ACCOUNT_NOT_AUTHORIZED: /);
    expect(r.h).toMatchObject({ ensure: 0, acted: 0, read: 1 });
  });
  it("ensureSignedIn throwing is an error, the session is closed, and nothing acts", async () => {
    const r = await go([undefined], async () => { throw new Error("login failed"); });
    expect(r.ok).toBe(false);
    expect(r.detail).toMatch(/login failed/);
    expect(r.h).toMatchObject({ ensure: 1, acted: 0 });
    expect(r.h.closed).toBeGreaterThanOrEqual(1);
  });
});
