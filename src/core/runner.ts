// @reqs REQ-D023 ACCT-001 ACCT-C05 ACCT-C10 ACCT-C11 ACCT-C12 ACCT-C13 ACCT-C14 REQ-D002 REQ-D008
import type { BrowserContext } from "patchright";
import type { BrowserSession } from "../browser/chrome.js";
import { watchLogin, type LoginCredential, type LoginWatcher } from "../browser/oauthLogin.js";
import { notImplementedAdapter, type PlatformAdapter, type ResolvedConnector } from "../adapters/types.js";
import { accountMaster, loadAccounts, pickAccount, type AccountDef, type Accounts } from "./accounts.js";
import { Redactor } from "./redact.js";
import { AccountNotAuthorizedError, assertSameIdentity, expectedIdentity, registryIdentity, type SeenIdentity } from "./accountChoice.js";
import type { Lookup } from "./accountRegistry.js";
import { readPlatformAccount } from "../browser/identity.js";
import { reportItem, reportWorkDone } from "./jobProcs.js";
import { resolve, defaultDeps, type ResolveDeps } from "./secrets.js";
import type { ConnectorDef, ItemResult, Platform, Registry, RunRequest, RunResult } from "./types.js";

export interface RunnerOptions {
  adapters?: Partial<Record<Platform, PlatformAdapter>>;
  deps?: ResolveDeps;
  /** Opens the browser session a platform's adapter uses; defaults to a fresh per-run Chrome on the account's master (`master` undefined = the default master). Called at most once per platform per run. */
  sessionFactory?: (platform: Platform, master?: string) => Promise<BrowserSession>;
  /** The accounts list (injectable for tests); defaults to loadAccounts() (the host's accounts file, else the seed; REQ-D023). */
  accounts?: Accounts;
  /** How many platforms run at the same time (default CC_PLATFORM_PARALLELISM, else all of them; the lane admission gate keeps that polite, see docs/SPEC.md section 9). */
  platformParallelism?: number;
  /** Starts the connector-login watcher (injectable for tests); defaults to the real one. */
  watchLogin?: (context: BrowserContext, connectorUrl: string, cred: LoginCredential | undefined) => LoginWatcher;
  /** Reads which account a platform session is signed in as (ACCT-C05; injectable for tests); defaults to data/selectors/identity.json. */
  readIdentity?: (platform: Platform, session: BrowserSession) => Promise<SeenIdentity>;
  /** ACCT-C11: the owner's account authorization registry (default: the vault's). */
  lookup?: (service: string) => Promise<Lookup>;
  /** ACCT-C13: vault logins for an account on a service (default: the vault; tests inject a fake). */
  listVaultLogins?: (account: string, service: string) => Promise<import("./accountChoice.js").VaultLoginRef[]>;
}

interface Task { idx: number; platform: Platform; connector?: ConnectorDef }

/**
 * The single code path used by BOTH the CLI and the MCP server. Knows ops and platforms, never a specific connector.
 *
 * Platforms are independent (separate accounts, logins and pages), so each platform gets its own worker with its own browser;
 * `platformParallelism` (CC_PLATFORM_PARALLELISM) caps how many workers run at the same time (default: all platforms). Workers are
 * only ALLOWED to overlap as far as the host has headroom: each browser asks the lane admission gate (browser/lanes.ts) before it starts,
 * so on a weak or busy host the platforms effectively run one after another and on a strong idle host they overlap. Items within one
 * platform always stay sequential (two connectors added at once in one account could race on that platform's list).
 * Results come back in the original connector-major, platform-minor order.
 */
export async function run(reg: Registry, req: RunRequest, opts: RunnerOptions = {}): Promise<RunResult> {
  const red = new Redactor();
  // The account picks the browser profile (each account has its own sign-ins) and the platforms it may touch. An unknown account fails the whole call.
  let acc: AccountDef, tag: { account?: string };
  // ACCT-001 ACCT-C05: the run names its account; the accounts file's default and CC_ACCOUNT never choose one.
  try {
    if (!req.account) throw new AccountNotAuthorizedError("no account was specified for this run; pass the account (cc_run account, --account)");
    const all = opts.accounts ?? loadAccounts(); acc = pickAccount(all, req.account, process.env, "use", req.platforms); tag = acc.id === all.default ? {} : { account: acc.id };
  }
  catch (e) { return { ok: false, items: req.platforms.map((p) => ({ connector: req.connectors.join(",") || "*", platform: p, op: req.op, status: "error" as const, detail: (e as Error).message })) }; }
  const deps = opts.deps ?? defaultDeps;
  const adapter = (p: Platform) => opts.adapters?.[p] ?? notImplementedAdapter(p);
  const results: ItemResult[] = [];
  const sessions = new Map<Platform, Promise<BrowserSession>>();
  // One browser per platform, opened lazily. A failed open is remembered, so every remaining item on that platform fails fast with the same error instead of each waiting for a lane again.
  const trace = (m: string) => { if (process.env.CC_TRACE) console.error(`[trace +${((Date.now() - t0) / 1000).toFixed(1)}s] ${m}`); }; // ids and seconds only, never values
  const t0 = Date.now();
  const sessionFor = (platform: Platform) => async () => {
    let p = sessions.get(platform);
    if (!p) {
      const t = Date.now();
      const open = opts.sessionFactory ? opts.sessionFactory(platform, acc.master) : (async () => { const c = await import("../browser/chrome.js"); return c.openSession({ master: accountMaster(acc, c.masterDir()) }); })();
      p = open.then((s) => verifiedSession(platform, s));
      sessions.set(platform, p);
      void p.then(() => trace(`${platform}: browser ready in ${((Date.now() - t) / 1000).toFixed(1)}s`), () => trace(`${platform}: browser failed to open`));
    }
    const s = await p;
    s.touched?.add(platform); // records that this browser drove this platform (decides whether its refreshed sign-in is merged back)
    return s;
  };
  // ACCT-003 ACCT-C05: no adapter acts in a session until its signed-in account is read and is exactly the run's account.
  async function verifiedSession(platform: Platform, s: BrowserSession): Promise<BrowserSession> {
    try {
      const read = opts.readIdentity ?? readPlatformAccount;
      let seen = await read(platform, s).catch(() => undefined);
      // ACCT-C14: a signed-out (unreadable) session may be signed in with the vault login, then re-read.
      // A session already showing another account or method is not overwritten.
      let email: string | undefined;
      if (typeof seen === "string") email = seen;
      else if (Array.isArray(seen)) email = seen.find((x) => !!x);
      else if (seen && typeof seen === "object" && !Array.isArray(seen)) email = (seen as { email?: string }).email;
      const signIn = adapter(platform).ensureSignedIn;
      if (!(typeof email === "string" && email.includes("@")) && signIn) {
        await signIn({ platform, account: acc, redact: (x) => red.redact(x), session: async () => s });
        seen = await read(platform, s).catch(() => undefined);
      }
      // ACCT-C10 ACCT-C11 ACCT-C12 ACCT-C13: and the login method, when the vault (or registry tie-break) records one.
      assertSameIdentity(platform, await registryIdentity(platform, expectedIdentity(acc, platform), { lookup: opts.lookup, listVaultLogins: opts.listVaultLogins, caller:acc.id }), seen);
      return s;
    } catch (e) { await s.close().catch(() => undefined); throw e; }
  }
  const closeSession = async (platform: Platform) => {
    const p = sessions.get(platform);
    sessions.delete(platform);
    if (p) { try { await (await p).close(); } catch { /* a session that never opened has nothing to close */ } }
  };
  // REQ-D008: browser shutdowns run alongside, and the job learns the result before they finish.
  const closing: Promise<void>[] = [];
  const final = (): RunResult => { const items = results.filter(Boolean).map((i) => ({ ...i, ...tag })); return { ok: items.every((i) => i.status !== "error"), items }; };
  try {
    await runTasks();
    reportWorkDone(final());
  } finally {
    await Promise.allSettled([...closing, ...req.platforms.map((p) => closeSession(p))]);
  }
  return final();

  async function runTasks(): Promise<void> {
    const wanted = req.connectors.includes("*") ? reg.connectors.filter((c) => req.includeTest || c.tier !== "test") : req.connectors.map((id) => reg.connectors.find((c) => c.id === id) ?? id);
    const needsConnector = req.op !== "list" && req.op !== "probe";
    const tasks: Task[] = [];
    let idx = 0;
    const off = (platform: Platform, connector: string) => { results[idx++] = { connector, platform, op: req.op, status: "skipped", detail: `account "${acc.id}" is not used on ${platform}` }; };
    if (!needsConnector) {
      for (const platform of req.platforms) if (acc.platforms.includes(platform)) tasks.push({ idx: idx++, platform }); else off(platform, "*");
    } else {
      for (const c of wanted) {
        if (typeof c === "string") { for (const p of req.platforms) results[idx++] = { connector: c, platform: p, op: req.op, status: "error", detail: "unknown connector id" }; continue; }
        for (const platform of req.platforms) {
          if (!c.platforms.includes(platform)) { results[idx++] = { connector: c.id, platform, op: req.op, status: "skipped", detail: "platform not enabled for this connector" }; continue; }
          if (!acc.platforms.includes(platform)) { off(platform, c.id); continue; }
          tasks.push({ idx: idx++, platform, connector: c });
        }
      }
    }
    const byPlatform = new Map<Platform, Task[]>();
    for (const t of tasks) byPlatform.set(t.platform, [...(byPlatform.get(t.platform) ?? []), t]);
    const limit = Math.max(1, opts.platformParallelism ?? (Number(process.env.CC_PLATFORM_PARALLELISM) || req.platforms.length));
    const queue = [...byPlatform.values()];
    await Promise.all(Array.from({ length: Math.min(limit, queue.length) }, async () => {
      for (let w = queue.shift(); w; w = queue.shift()) {
        for (const t of w) { results[t.idx] = await runTask(t, needsConnector); reportItem({ ...results[t.idx], ...tag }); }
        // Done with this platform: start freeing its browser and lane NOW. REQ-D008: the job's status does not wait for the shutdown.
        closing.push(closeSession(w[0].platform));
      }
    }));
  }

  async function runTask(t: Task, needsConnector: boolean): Promise<ItemResult> {
    const { platform, connector: c } = t;
    const base = { connector: c?.id ?? "*", platform, op: req.op } as const;
    const started = Date.now();
    trace(`${platform}: ${req.op} ${base.connector} start`);
    try {
      return await doTask(t, needsConnector, base);
    } finally { trace(`${platform}: ${req.op} ${base.connector} done in ${((Date.now() - started) / 1000).toFixed(1)}s`); }
  }

  async function doTask(t: Task, needsConnector: boolean, base: { connector: string; platform: Platform; op: RunRequest["op"] }): Promise<ItemResult> {
    const { platform, connector: c } = t;
    let watcher: LoginWatcher | undefined;
    try {
      const rc = c && needsConnector ? await resolveConnector(c, platform, red, deps, acc.id) : undefined;
      const label = c?.auth.mode === "oauth" ? c.auth.oauthLogin?.vaultLabel : undefined;
      const cred = label ? await deps.vault(label) : undefined;
      red.add(cred?.password); red.add(cred?.username);
      if (req.dryRun) return { ...base, status: "dry-run", detail: c ? describe(c, rc, red) + (label ? `, sign-in credential: vault "${label}" ${cred?.password ? "found" : "MISSING"}` : "") : "would " + req.op };
      const wantLogin = !!label && (req.op === "add" || req.op === "update");
      const baseSession = sessionFor(platform);
      const session = async () => {
        const s = await baseSession();
        if (wantLogin && !watcher) watcher = (opts.watchLogin ?? watchLogin)(s.context, rc!.url, cred);
        return s;
      };
      const ctx = { platform, account: acc, redact: (x: string) => red.redact(x), session: wantLogin ? session : baseSession };
      const a = adapter(platform);
      const ifx = req.ifExisting ?? reg.defaults?.ifExisting ?? "skip";
      const out =
        req.op === "list" ? { status: "ok" as const, detail: (await a.list(ctx)).names.join(", ") }
        : req.op === "probe" ? await a.probe(ctx)
        : req.op === "add" ? await a.add(ctx, rc!, ifx)
        : req.op === "remove" ? await a.remove(ctx, rc!)
        : req.op === "update" ? await a.update(ctx, rc!)
        : await a.verify(ctx, rc!);
      const rep = await (watcher as LoginWatcher | undefined)?.stop();
      const note = rep ? (rep.signedIn ? ` [connector login page signed in via vault x${rep.signedIn}]` : "") + (rep.needsLogin ? " [connector login page appeared but no sign-in credential is configured: not filled]" : "") : "";
      return { ...base, status: out.status, detail: out.detail || note ? red.redact((out.detail ?? "") + note) : undefined };
    } catch (e) {
      await watcher?.stop().catch(() => {});
      return { ...base, status: "error", detail: red.redact((e as Error).message) };
    }
  }
}

/**
 * ACCT-C16: the account's own override (registry byAccount) wins, field by field, over the connector's own URL and
 * header value, so each Claude account registers the connector with its own credential. The run's account is the one
 * ACCT-001 chose (req.account); nothing else picks the override.
 */
export async function resolveConnector(c: ConnectorDef, platform: Platform, red: Redactor, deps: ResolveDeps, account?: string): Promise<ResolvedConnector> {
  const o = account ? c.byAccount?.[account] : undefined;
  const url = await resolve(o?.urlByPlatform?.[platform] ?? o?.url ?? c.urlByPlatform?.[platform] ?? c.url!, red, deps);
  red.add(url.includes("?") ? url.slice(url.indexOf("?") + 1) : undefined);
  const hv = c.auth.mode === "header" ? o?.headerValue ?? c.auth.headerValue : undefined;
  const headerValue = hv ? await resolve(hv, red, deps) : undefined;
  return { def: c, name: c.nameByPlatform?.[platform] ?? c.name, url, headerValue };
}

function describe(c: ConnectorDef, rc: ResolvedConnector | undefined, red: Redactor): string {
  if (!rc) return `${c.name}: ok`;
  let target = "<unparseable url>";
  try { const u = new URL(rc.url); target = `${u.origin}${u.pathname}${u.search ? "?<query redacted>" : ""}`; } catch { /* keep placeholder */ }
  const hdr = rc.headerValue ? `, header ${c.auth.headerName} set (${rc.headerValue.length} chars)` : "";
  return red.redact(`${c.name}: url=${target}${hdr}`);
}
