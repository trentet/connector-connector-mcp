// @reqs ACCT-C17
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PLATFORMS, type Platform } from "./types.js";
import { AccountNotAuthorizedError } from "./accountChoice.js";

/**
 * The platform accounts cc works in (registry/accounts.json). Data, not code: an account's email and vault label live there, never in src/.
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
  /** Folder name of this account's own master profile, next to the base master folder. Required (ACCT-C17): no account owns the base folder. */
  master: string;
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
/** ACCT-C17: no account is the default one; every run, sign-in and tool call names its account. */
export interface Accounts { version: 1; accounts: AccountDef[] }

/** ACCT-C10: login methods an identity reader can report (data/selectors/identity.json providerMap values). */
export const LOGIN_PROVIDERS = ["email", "google", "x", "apple", "github", "sso", "phone", "cursor", "android"] as const;
export type LoginProvider = (typeof LOGIN_PROVIDERS)[number];

export const DEFAULT_ACCOUNTS_PATH = () => path.resolve("registry", "accounts.json");
const ID_RE = /^[a-z0-9][a-z0-9-]*$/;
/** ACCT-C17: an account is named by its own handle, never by a rank or a number. */
const RANK_IDS = new Set(["main", "primary", "secondary", "default", "master", "owner"]);
const NUMBERED_ID = /^(account|acct|acc)[-_]?\d+$/;
export const rankOrNumber = (id: string): boolean => RANK_IDS.has(id.toLowerCase()) || NUMBERED_ID.test(id.toLowerCase());
const FOLDER_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

export function validateAccounts(a: unknown): string[] {
  const errs: string[] = [];
  const o = a as Partial<Accounts> & { default?: unknown };
  if (!o || o.version !== 1) errs.push("version: must be 1");
  if (o && "default" in o) errs.push("default: there is no default account; every call names its account (ACCT-C17). Remove the field");
  if (!Array.isArray(o?.accounts) || o.accounts.length === 0) { errs.push("accounts: at least one account is required"); return errs; }
  const ids = new Set<string>(), folders = new Set<string>();
  o.accounts.forEach((x, i) => {
    const w = `accounts[${i}]`;
    if (typeof x?.id !== "string" || !ID_RE.test(x.id)) errs.push(`${w}.id: lowercase letters, digits and dashes`);
    else if (rankOrNumber(x.id)) errs.push(`${w}.id: "${x.id}" is a rank or a number, not an account; use the account's own handle (ACCT-C17)`);
    else if (ids.has(x.id)) errs.push(`${w}.id: duplicate "${x.id}"`); else ids.add(x.id);
    if (!Array.isArray(x?.platforms) || x.platforms.some((p) => !PLATFORMS.includes(p))) errs.push(`${w}.platforms: a list of ${PLATFORMS.join(", ")}`);
    if (typeof x?.master !== "string" || !FOLDER_RE.test(x.master) || x.master === "browser-master") errs.push(`${w}.master: required, a plain folder name of the account's own (no path, not "browser-master"; ACCT-C17)`);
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

/**
 * ACCT-C17: HELM's one handles file, shared by every HELM tool: HELM_ACCOUNTS_FILE, else D:\\GDrive\\HELM\\ACCOUNTS\\accounts.json on
 * Windows, else ~/.helm/accounts.json. Format { "accounts": [ { "handle": "...", ... } ] }. cc reads only the handles.
 */
export function helmAccountsPath(env = process.env, platform = process.platform): string {
  if (env.HELM_ACCOUNTS_FILE) return env.HELM_ACCOUNTS_FILE;
  return platform === "win32" ? "D:\\GDrive\\HELM\\ACCOUNTS\\accounts.json" : path.join(os.homedir(), ".helm", "accounts.json");
}

/** The handles in HELM's handles file. Missing, unreadable, malformed or empty refuses, naming the path; nothing picks a default. */
export function loadHandles(file = helmAccountsPath()): Set<string> {
  let raw: string;
  try { raw = fs.readFileSync(file, "utf8"); } catch { throw new Error(`HELM accounts file ${file} is missing or unreadable; cc names accounts only by the handles listed there (ACCT-C17). Set HELM_ACCOUNTS_FILE or create the file`); }
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { throw new Error(`HELM accounts file ${file} is not valid JSON (ACCT-C17)`); }
  const list = (parsed as { accounts?: unknown })?.accounts;
  if (!Array.isArray(list) || list.length === 0) throw new Error(`HELM accounts file ${file} lists no accounts (ACCT-C17)`);
  const handles = new Set<string>();
  list.forEach((x, i) => {
    const h = (x as { handle?: unknown })?.handle;
    if (typeof h !== "string" || !ID_RE.test(h) || rankOrNumber(h)) throw new Error(`HELM accounts file ${file}: accounts[${i}].handle must be an account's own handle (ACCT-C17)`);
    handles.add(h);
  });
  return handles;
}

/**
 * registry/accounts.json, checked against HELM's handles file: every account id must be one of its handles.
 * A missing accounts file refuses (ACCT-C17); there is no built-in default account.
 */
export function loadAccounts(file = DEFAULT_ACCOUNTS_PATH(), handlesFile = helmAccountsPath()): Accounts {
  if (!fs.existsSync(file)) throw new Error(`accounts file ${file} is missing; cc has no default account (ACCT-C17)`);
  const a = JSON.parse(fs.readFileSync(file, "utf8")) as Accounts;
  const errs = validateAccounts(a);
  if (errs.length) throw new Error(`invalid accounts file ${file}:\n  ${errs.join("\n  ")}`);
  const handles = loadHandles(handlesFile);
  const unknown = a.accounts.map((x) => x.id).filter((id) => !handles.has(id));
  if (unknown.length) throw new Error(`accounts file ${file}: ${unknown.map((u) => `"${u}"`).join(", ")} not a handle in ${handlesFile} (ACCT-C17)`);
  return a;
}

/**
 * The account named in the call. No name is ACCOUNT_NOT_AUTHORIZED (ACCT-001, ACCT-C01, ACCT-C05, ACCT-C17): there is no default
 * account, and CC_ACCOUNT or "the only account" never chooses one. An unknown id is an error, never a fallback to another account.
 */
export function pickAccount(a: Accounts, id?: string): AccountDef {
  if (id === undefined) throw new AccountNotAuthorizedError("no account was named; name one with --account / account (there is no default account, and CC_ACCOUNT never chooses one)");
  const named = a.accounts.find((x) => x.id === id);
  if (!named) throw new Error(`unknown account "${id}" (known: ${a.accounts.map((x) => x.id).join(", ")})`);
  return named;
}

/** This account's own master profile directory, a sibling of the base master folder (ACCT-C17: no account uses the base folder itself). */
export function accountMaster(acc: AccountDef, baseMaster: string): string {
  return path.join(path.dirname(baseMaster), acc.master);
}
