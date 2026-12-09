// @reqs REQ-D023
import fs from "node:fs";
import path from "node:path";
import { PLATFORMS, type Platform } from "./types.js";
import { AccountNotAuthorizedError } from "./accountChoice.js";
import { ccDataDir } from "./runLock.js";

/**
 * The platform accounts cc works in. Data, not code (REQ-D023): the host's accounts file (CC_ACCOUNTS_FILE, else accounts.json in cc's
 * data folder), else the repository's registry/accounts.json as the seed, else none; or an account named by its email in the call.
 * An account's email and vault label never live in src/.
 * Each account has its OWN cold master profile, so a run for one account can never see or change another account's connectors.
 */
export interface AccountDef {
  id: string;
  description?: string;
  /** The account's sign-in email. The vault entry's username must match it, so cc can never sign the wrong account in. */
  email?: string;
  /** Platforms this account is used on; a run for any other platform is skipped. */
  platforms: Platform[];
  /** ACCT-C10 ACCT-C12: a cross-check only (e.g. { "grok": "x" }): when the owner's registry entry records a login method it must be this one. Never itself the expected method. */
  loginProvider?: Partial<Record<Platform, LoginProvider>>;
  /** Folder name of this account's master profile, next to the default master. Absent = the default master itself (one account at most). */
  master?: string;
  /** How `cc browser signin` signs this account in to claude.ai: with Google, using this vault entry (username + password, resolved in-process, never logged). */
  signIn?: { google?: { vaultLabel: string; /** the vault entry also holds the authenticator secret; cc types the current code when Google asks */ totp?: boolean } };
  /**
   * What `cc settings apply|verify` keeps in place on claude.ai for this account (CLAUDE.md rule 9). References only: each project's
   * instruction text stays in its file and never enters the registry, the repo, output or logs.
   */
  settings?: AccountSettings;
}
/** A text file on this machine. `%VAR%` is expanded; the result must be an absolute path. A reference, never the content. */
export interface TextFileRef { type: "file"; path: string }
export interface ProjectSettings { /** The project's name exactly as claude.ai shows it. */ name: string; instructions: TextFileRef }
export interface AccountSettings { projects: ProjectSettings[] }
export interface Accounts {
  version: 1;
  /** Optional: the account the "use" lookups fall back to (never for sign-in, runs or explicit ops; ACCT-001). */
  default?: string;
  accounts: AccountDef[];
  /** Where the list was read from (set by loadAccounts, never written to a file). */
  source?: string;
}

/** ACCT-C10: login methods an identity reader can report (data/selectors/identity.json providerMap values). */
export const LOGIN_PROVIDERS = ["email", "google", "x", "apple", "github", "sso", "phone", "cursor", "android"] as const;
export type LoginProvider = (typeof LOGIN_PROVIDERS)[number];

export const DEFAULT_ACCOUNTS_PATH = () => path.resolve("registry", "accounts.json");
const ID_RE = /^[a-z0-9][a-z0-9-]*$/;
const FOLDER_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export function validateAccounts(a: unknown): string[] {
  const errs: string[] = [];
  const o = a as Partial<Accounts>;
  if (!o || o.version !== 1) errs.push("version: must be 1");
  if (!Array.isArray(o?.accounts)) { errs.push("accounts: a list of accounts"); return errs; }
  const ids = new Set<string>(), folders = new Set<string>();
  let defaults = 0;
  o.accounts.forEach((x, i) => {
    const w = `accounts[${i}]`;
    if (typeof x?.id !== "string" || !ID_RE.test(x.id)) errs.push(`${w}.id: lowercase letters, digits and dashes`);
    else if (ids.has(x.id)) errs.push(`${w}.id: duplicate "${x.id}"`); else ids.add(x.id);
    if (!Array.isArray(x?.platforms) || x.platforms.some((p) => !PLATFORMS.includes(p))) errs.push(`${w}.platforms: a list of ${PLATFORMS.join(", ")}`);
    if (x?.master === undefined) defaults++;
    else if (typeof x.master !== "string" || !FOLDER_RE.test(x.master) || x.master === "browser-master") errs.push(`${w}.master: a plain folder name (no path, not "browser-master")`);
    else if (folders.has(x.master.toLowerCase())) errs.push(`${w}.master: "${x.master}" is used by two accounts`); else folders.add(x.master.toLowerCase());
    if (x?.email !== undefined && (typeof x.email !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(x.email))) errs.push(`${w}.email: an email address`);
    const g = x?.signIn?.google;
    if (x?.signIn !== undefined && (!g || typeof g.vaultLabel !== "string" || !g.vaultLabel)) errs.push(`${w}.signIn.google.vaultLabel: required when signIn is present`);
    if (x?.settings !== undefined) errs.push(...validateSettings(x.settings, `${w}.settings`));
    if (x?.loginProvider !== undefined) {
      const lp = x.loginProvider as unknown;
      if (!lp || typeof lp !== "object" || Array.isArray(lp)) errs.push(`${w}.loginProvider: an object such as { "grok": "x" }`);
      else for (const [p, v] of Object.entries(lp as Record<string, unknown>)) {
        if (!PLATFORMS.includes(p as Platform)) errs.push(`${w}.loginProvider.${p}: not a platform (${PLATFORMS.join(", ")})`);
        if (!LOGIN_PROVIDERS.includes(v as LoginProvider)) errs.push(`${w}.loginProvider.${p}: one of ${LOGIN_PROVIDERS.join(", ")}`);
      }
    }
  });
  if (defaults > 1) errs.push("accounts: only one account may use the default master (leave out `master`)");
  if (o.default !== undefined && (typeof o.default !== "string" || !ids.has(o.default))) errs.push(`default: must name one of the accounts`);
  return errs;
}

/** A project name cc can match exactly: non-empty, no leading/trailing or doubled spaces, no control characters, at most 200 characters. */
export function projectNameProblem(name: unknown): string | undefined {
  if (typeof name !== "string" || name.length === 0) return "a non-empty string";
  if (name !== name.trim() || /\s{2,}/.test(name) || /[\u0000-\u001f\u007f]/.test(name)) return "an exact name: no leading, trailing or doubled spaces and no control characters";
  if (name.length > 200) return "at most 200 characters";
  return undefined;
}

export function validateSettings(s: unknown, w = "settings"): string[] {
  const errs: string[] = [];
  const o = s as Partial<AccountSettings> | undefined;
  if (!o || typeof o !== "object" || !Array.isArray(o.projects) || o.projects.length === 0) return [`${w}.projects: at least one project is required`];
  const names = new Set<string>();
  o.projects.forEach((p, i) => {
    const pw = `${w}.projects[${i}]`;
    const bad = projectNameProblem(p?.name);
    if (bad) errs.push(`${pw}.name: ${bad}`);
    else if (names.has(p.name)) errs.push(`${pw}.name: duplicate "${p.name}"`); else names.add(p.name);
    const r = p?.instructions as Partial<TextFileRef> | undefined;
    if (!r || r.type !== "file" || typeof r.path !== "string" || !r.path.trim()) errs.push(`${pw}.instructions: { "type": "file", "path": "<absolute path, %VAR% allowed>" } (a reference; the text itself never goes in the registry)`);
    const extra = Object.keys(p ?? {}).filter((k) => k !== "name" && k !== "instructions");
    if (extra.length) errs.push(`${pw}: unknown field(s) ${extra.join(", ")} (only name and instructions)`);
  });
  return errs;
}

/** REQ-D023: the host's own accounts file, outside the code: CC_ACCOUNTS_FILE, else accounts.json in cc's data folder (CC_DATA_DIR, else the HELM data root). */
export function hostAccountsPath(env: NodeJS.ProcessEnv = process.env): string {
  return env.CC_ACCOUNTS_FILE || path.join(ccDataDir(env), "accounts.json");
}

function readAccountsFile(file: string): Accounts {
  const a = JSON.parse(fs.readFileSync(file, "utf8")) as Accounts;
  const errs = validateAccounts(a);
  if (errs.length) throw new Error(`invalid accounts file ${file}:\n  ${errs.join("\n  ")}`);
  return { ...a, source: file };
}

/**
 * The accounts cc works in (REQ-D023). With `file`, that file only (it must exist). Otherwise the host's accounts file when it exists,
 * else the repository's registry/accounts.json (the seed), else an empty list: no account is ever built into the code.
 */
export function loadAccounts(file?: string, where: { hostFile?: string; seedFile?: string } = {}): Accounts {
  if (file !== undefined) {
    if (!fs.existsSync(file)) throw new Error(`accounts file ${file} is missing`);
    return readAccountsFile(file);
  }
  const host = where.hostFile ?? hostAccountsPath();
  if (fs.existsSync(host)) return readAccountsFile(host);
  const seed = where.seedFile ?? DEFAULT_ACCOUNTS_PATH();
  if (fs.existsSync(seed)) return readAccountsFile(seed);
  return { version: 1, accounts: [], source: `none (no ${host}, no ${seed})` };
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
/** Accounts built from an email in the call (REQ-D023), not read from a file; recordAccount writes one to the host file. */
const fromCall = new WeakSet<AccountDef>();
export const isNewAccount = (acc: AccountDef): boolean => fromCall.has(acc);

/**
 * REQ-D023: the account an email names. A listed account matches by email in any letter case. An email no file lists gives a new
 * account built from the call alone: id = the part before the @, its own master "browser-master-<id>", the Google vault login
 * "Google Account (<email>)" (the form every listed account uses), and `platforms` (the run's platforms, else claude).
 */
function accountByEmail(a: Accounts, raw: string, platforms: Platform[]): AccountDef {
  const email = raw.trim().toLowerCase();
  if (!EMAIL_RE.test(email)) throw new Error(`account "${raw}" is not an email address or an account id`);
  const listed = a.accounts.find((x) => x.email?.toLowerCase() === email);
  if (listed) return listed;
  const id = email.slice(0, email.indexOf("@"));
  if (!ID_RE.test(id)) throw new Error(`account "${email}": the part before the @ ("${id}") is not usable as an account id (lower-case letters, digits and dashes); add the account to the host accounts file with an id of its own`);
  if (a.accounts.some((x) => x.id === id)) throw new Error(`account id "${id}" is already listed with another email; refusing to mix the two (fix the accounts file${a.source ? ` ${a.source}` : ""})`);
  if (a.accounts.some((x) => x.master === `browser-master-${id}`)) throw new Error(`master folder browser-master-${id} already belongs to another account; refusing`);
  const acc: AccountDef = { id, email, platforms: [...new Set(platforms)], master: `browser-master-${id}`, signIn: { google: { vaultLabel: `Google Account (${email})` } } };
  fromCall.add(acc);
  return acc;
}

/**
 * REQ-D023: writes an account built from the call into the host's accounts file, so its id alone names it later. The file is created
 * from the seed's accounts when it does not exist yet; every account already there is kept. One replace (temporary file, then rename),
 * then read back: when another writer changed the file at the same moment and the account is not there, it fails; run the call again.
 */
export function recordAccount(acc: AccountDef, hostFile = hostAccountsPath(), seedFile = DEFAULT_ACCOUNTS_PATH()): "written" | "already-listed" {
  const base: Accounts = fs.existsSync(hostFile) ? readAccountsFile(hostFile) : fs.existsSync(seedFile) ? readAccountsFile(seedFile) : { version: 1, accounts: [] };
  const same = base.accounts.find((x) => x.id === acc.id);
  if (same) {
    if ((same.email ?? "").toLowerCase() !== (acc.email ?? "").toLowerCase()) throw new Error(`account id "${acc.id}" is already listed with another email in ${hostFile}; not recording`);
    if (fs.existsSync(hostFile)) return "already-listed";
  }
  const { source: _source, ...rest } = base;
  const next: Accounts = { ...rest, accounts: same ? base.accounts : [...base.accounts, { id: acc.id, email: acc.email, platforms: acc.platforms, master: acc.master, signIn: acc.signIn } as AccountDef] };
  const errs = validateAccounts(next);
  if (errs.length) throw new Error(`recording account "${acc.id}" would make ${hostFile} invalid:\n  ${errs.join("\n  ")}`);
  fs.mkdirSync(path.dirname(hostFile), { recursive: true });
  const tmp = `${hostFile}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(next, null, 2) + "\n");
  fs.renameSync(tmp, hostFile);
  const back = readAccountsFile(hostFile).accounts.find((x) => x.id === acc.id);
  if (!back || (back.email ?? "").toLowerCase() !== (acc.email ?? "").toLowerCase()) throw new Error(`account "${acc.id}" was written to ${hostFile} but is not there on read-back (another writer changed the file at the same moment); run the call again`);
  return "written";
}

/**
 * The named account, else CC_ACCOUNT, else the file's default. An unknown id is an error, never a silent fallback to another account.
 * Purpose "explicit" (ACCT-001, ACCT-C01: cc browser *, cc_signin): only the account named in the call; the default, CC_ACCOUNT and
 * "the only account" never choose one, so no name is ACCOUNT_NOT_AUTHORIZED. cc_run requires its account before calling this (runner.ts).
 * REQ-D023: the name may be an account id or its email address; an email no file lists builds a new account on `newPlatforms`.
 */
export function pickAccount(a: Accounts, id?: string, env = process.env, purpose: "use" | "explicit" = "use", newPlatforms: Platform[] = ["claude"]): AccountDef {
  const unknown = (want: string) => new Error(`unknown account "${want}" (known: ${a.accounts.map((x) => x.id).join(", ") || "none"}); name a new account by its email address, or add it to the host accounts file${a.source ? ` (accounts read from ${a.source})` : ""}`);
  if (id !== undefined && id.includes("@")) return accountByEmail(a, id, newPlatforms);
  if (purpose === "explicit") {
    if (id === undefined) throw new AccountNotAuthorizedError("no account was named; name one with --account / account (the accounts file's default and CC_ACCOUNT never choose one)");
    const named = a.accounts.find((x) => x.id === id);
    if (!named) throw unknown(id);
    return named;
  }
  const want = id ?? env.CC_ACCOUNT ?? a.default;
  if (want === undefined) throw new AccountNotAuthorizedError("no account was named; name one with --account / account");
  if (want.includes("@")) return accountByEmail(a, want, newPlatforms);
  const acc = a.accounts.find((x) => x.id === want);
  if (!acc) throw unknown(want);
  return acc;
}

/** This account's master profile directory, given the default master. */
export function accountMaster(acc: AccountDef, defaultMaster: string): string {
  return acc.master ? path.join(path.dirname(defaultMaster), acc.master) : defaultMaster;
}
