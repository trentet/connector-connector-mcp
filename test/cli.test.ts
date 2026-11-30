// @reqs ACCT-C07
import { describe, expect, it } from "vitest";
import { parseFlags, parseThreadsArgs } from "../src/cli.js";
import type { Accounts } from "../src/core/accounts.js";

describe("cli --platform", () => {
  it("accepts several platforms and keeps connector ids separate", () => {
    const r = parseFlags(["vault-mcp", "--platform", "chatgpt", "grok", "--dry-run"]);
    expect(r).toMatchObject({ ids: ["vault-mcp"], platforms: ["chatgpt", "grok"], dryRun: true });
  });
  it("a connector id after the platform list is still an id", () => {
    expect(parseFlags(["--platform", "claude", "grok", "helm-drive"])).toMatchObject({ ids: ["helm-drive"], platforms: ["claude", "grok"] });
  });
  it("single value, 'all', and the default still work", () => {
    expect(parseFlags(["x", "--platform", "grok"])).toMatchObject({ platforms: ["grok"] });
    expect(parseFlags(["x", "--platform", "all"])).toMatchObject({ platforms: ["claude", "chatgpt", "grok"] });
    expect(parseFlags(["x"])).toMatchObject({ platforms: ["claude", "chatgpt", "grok"] });
  });
  it("rejects an unknown or missing platform", () => {
    expect(parseFlags(["x", "--platform", "bing"])).toEqual({ error: "unknown platform: bing" });
    expect(parseFlags(["x", "--platform"])).toHaveProperty("error");
    expect(parseFlags(["x", "--platform", "--dry-run"])).toHaveProperty("error");
  });
});

describe("cli reauth --only-if-older-than", () => {
  it("parses a positive number of days", () => {
    expect(parseFlags(["robot", "--only-if-older-than", "4.75"])).toMatchObject({ ids: ["robot"], onlyIfOlderThanDays: 4.75 });
    expect(parseFlags(["robot"])).toMatchObject({ onlyIfOlderThanDays: undefined });
  });
  it("rejects zero, negative, missing and non-numeric values", () => {
    for (const bad of [["--only-if-older-than", "0"], ["--only-if-older-than", "-1"], ["--only-if-older-than"], ["--only-if-older-than", "soon"]]) {
      expect(parseFlags(["robot", ...bad])).toHaveProperty("error");
    }
  });
});

describe("cli threads --account (issue #81)", () => {
  const accts = { version: 1, accounts: [
    { id: "first-acct", platforms: ["claude"], master: "browser-master-first" },
    { id: "third", platforms: ["claude"], master: "browser-master-third" },
  ] } as unknown as Accounts;
  it("no --account is refused; --account picks the account; --json is kept", () => {
    // ACCT-C07 ACCT-C17: there is no default account, and CC_ACCOUNT never chooses one.
    expect(parseThreadsArgs([], accts)).toEqual({ error: expect.stringMatching(/ACCOUNT_NOT_AUTHORIZED: /) });
    expect(parseThreadsArgs(["--account", "third", "--json"], accts)).toMatchObject({ account: { id: "third" }, json: true });
    process.env.CC_ACCOUNT = "third";
    try { expect(parseThreadsArgs([], accts)).toEqual({ error: expect.stringMatching(/ACCOUNT_NOT_AUTHORIZED: /) }); } finally { delete process.env.CC_ACCOUNT; }
  });
  it("an unknown account, a missing value or a stray argument is an error and opens nothing", () => {
    expect(parseThreadsArgs(["--account", "nobody"], accts)).toHaveProperty("error");
    expect(parseThreadsArgs(["--account"], accts)).toHaveProperty("error");
    expect(parseThreadsArgs(["--account", "--json"], accts)).toHaveProperty("error");
    expect(parseThreadsArgs(["--acount", "third"], accts)).toHaveProperty("error");
    expect(parseThreadsArgs(["third"], accts)).toHaveProperty("error");
  });
});
