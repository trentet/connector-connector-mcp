// @reqs REQ-D023
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadAccounts, pickAccount, projectNameProblem, recordAccount, validateAccounts, validateSettings, type Accounts } from "../src/core/accounts.js";

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), "cc-accounts-")); });
afterEach(() => { vi.restoreAllMocks(); fs.rmSync(dir, { recursive: true, maxRetries: 5, retryDelay: 100, force: true }); });

describe("REQ-D023 account file validation and conflicts", () => {
  it("reports invalid account fields", () => {
    expect(validateAccounts(null)).toEqual(["version: must be 1", "accounts: a list of accounts"]);
    const e = validateAccounts({ version: 1, accounts: [
      null,
      { id: "a", platforms: ["claude"], master: "Shared" },
      { id: "b", platforms: ["claude"], master: "shared", email: "bad", signIn: {} },
      { id: "c", platforms: ["claude"], email: 3, signIn: { google: { vaultLabel: "" } } },
    ] }).join("\n");
    for (const s of ["accounts[0].id", "used by two accounts", "accounts[2].email", "accounts[3].email", "accounts[2].signIn", "accounts[3].signIn"]) expect(e).toContain(s);
    expect(projectNameProblem("x".repeat(201))).toBe("at most 200 characters");
    expect(validateSettings({ projects: [null] }).join("\n")).toContain("projects[0].name");
  });

  it("refuses missing and invalid account files", () => {
    const f = path.join(dir, "accounts.json");
    expect(() => loadAccounts(f)).toThrow("is missing");
    fs.writeFileSync(f, "{}");
    expect(() => loadAccounts(f)).toThrow("invalid accounts file");
  });

  it("refuses ambiguous email accounts and unnamed choices", () => {
    const a: Accounts = { version: 1, accounts: [
      { id: "a", email: "a@example.test", platforms: ["claude"] },
      { id: "b", platforms: ["claude"], master: "browser-master-c" },
    ] };
    expect(() => pickAccount(a, "a@other.test", {})).toThrow('account id "a" is already listed');
    expect(() => pickAccount({ ...a, source: "file" }, "a@other.test", {})).toThrow("fix the accounts file file");
    expect(() => pickAccount(a, "c@example.test", {})).toThrow("already belongs to another account");
    expect(() => pickAccount(a, undefined, {})).toThrow("no account was named");
  });

  it("records accounts without overwriting conflicting ones", () => {
    const f = path.join(dir, "host.json"), seed = path.join(dir, "seed.json");
    const acc = pickAccount({ version: 1, accounts: [] }, "new@example.test", {});
    expect(recordAccount(acc, f, seed)).toBe("written");
    expect(recordAccount(acc, f, seed)).toBe("already-listed");
    expect(() => recordAccount({ ...acc, email: "other@example.test" }, f, seed)).toThrow("not recording");
    expect(() => recordAccount({ ...acc, email: undefined }, f, seed)).toThrow("not recording");
    const invalid = { id: "bad", email: "invalid", platforms: ["claude" as const], master: "bad-master" };
    expect(() => recordAccount(invalid, f, seed)).toThrow("would make");
    expect(loadAccounts(f).accounts.map((x) => x.id)).toEqual(["new"]);

    const noEmail = path.join(dir, "noemail.json");
    fs.writeFileSync(noEmail, JSON.stringify({ version: 1, accounts: [{ id: "x", platforms: ["claude"] }] }));
    expect(recordAccount({ id: "x", platforms: ["claude"] }, noEmail, seed)).toBe("already-listed");
  });

  it("detects a concurrent change after writing", () => {
    const f = path.join(dir, "host.json"), seed = path.join(dir, "seed.json");
    const acc = pickAccount({ version: 1, accounts: [] }, "new@example.test", {});
    const rename = fs.renameSync;
    for (const replacement of [[], [{ id: "new", email: "other@example.test", platforms: ["claude"], master: "browser-master-new" }], [{ id: "new", platforms: ["claude"] }]]) {
      fs.rmSync(f, { force: true });
      const spy = vi.spyOn(fs, "renameSync").mockImplementation((a, b) => {
        rename(a, b);
        fs.writeFileSync(f, JSON.stringify({ version: 1, accounts: replacement }));
      });
      expect(() => recordAccount(acc, f, seed)).toThrow("not there on read-back");
      spy.mockRestore();
    }
  });
});
