import fs from "node:fs";
import path from "node:path";
import type { BrowserSession } from "./browser/chrome.js";

/**
 * `cc sessions` (docs/SPEC.md section 13, DS-01..DS-09): a READ-ONLY reader of a claude.ai Duet channel's thread sessions,
 * for the thread watchdog. Duet thread sessions are not in claude.ai/code's own list, so `cc threads` cannot see them.
 * This reader starts from the channel's own session, takes the thread roster from that session's events, and reads each
 * thread session's live record. Every request is a GET to claude.ai under /v1/code/; nothing is posted or changed.
 */

const BASE = "https://claude.ai";
export const DEFAULT_PAGES = 10;
const MAX_SESSIONS = 300;

export interface DuetRecord {
  session_id: string;
  thread_id: string | null;
  title: string;
  kind: "channel" | "thread";
  status_bucket: string;
  session_status: string;
  foreground_active: boolean | null;
  last_activity_at: string | null;
  status_category: string | null;
  /** The model the session is set to run: `config.model` of the live record, else `session_context.model`; null when absent (WD-15 of the watchdog). */
  model: string | null;
  reason: string | null;
  code: string | null;
}

export interface DuetReport {
  kind: "duet-sessions";
  at: string;
  account: string;
  channel: string;
  ok: boolean;
  sessions: DuetRecord[];
  errors: { session_id: string; error: string }[];
  roster: { fromList: number; fromStart: number; fromPrevious: number; named: number };
  blocker?: { kind: string; detail: string };
}

export type Getter = (url: string) => Promise<unknown>;

/** DS-01: a GET to claude.ai under /v1/code/, and nothing else. */
export function makeGet(fetchImpl: (url: string, init: { method: "GET"; headers: Record<string, string> }) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>, headers: Record<string, string> = {}): Getter {
  return async (url: string) => {
    const u = new URL(url, BASE);
    if (u.protocol !== "https:" || u.hostname !== "claude.ai" || !u.pathname.startsWith("/v1/code/")) throw new Error(`REFUSED: only GET https://claude.ai/v1/code/ is read: ${u.hostname}${u.pathname}`);
    const r = await fetchImpl(u.toString(), { method: "GET", headers });
    if (!r.ok) { const e = new Error(`GET ${u.pathname} gave ${r.status}`) as Error & { status?: number }; e.status = r.status; throw e; }
    return r.json();
  };
}

/** DS-08: of the page's own request headers, only anthropic-* and x-* (never cookie or authorization). */
export function safeHeaders(h: Record<string, string> | null | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(h ?? {})) if (/^(anthropic-|x-)/i.test(k) && !/cookie|authorization|token|key/i.test(k)) out[k] = v;
  return out;
}

/** The API accepts session_ ids; the Duet tools show cse_ ids for the same session. */
export const asSession = (id: string) => id.replace(/^cse_/, "session_");
const ID = /\b(?:cse|session)_[0-9A-Za-z]{10,}\b/g;

const textOf = (c: unknown): string => typeof c === "string" ? c
  : Array.isArray(c) ? c.map((b) => (b && typeof b === "object" ? ((b as { text?: unknown }).text ?? textOf((b as { content?: unknown }).content)) : String(b))).map(String).join("\n") : "";

/** The content blocks of one event, in either shape the events endpoint has used. */
function blocksOf(e: unknown): unknown[] {
  const x = e as { payload?: { message?: { content?: unknown } }; message?: { content?: unknown } } | null;
  const c = x?.payload?.message?.content ?? x?.message?.content;
  return Array.isArray(c) ? c : [];
}

const items = (j: unknown): unknown[] => Array.isArray(j) ? j : ((j as { data?: unknown[]; events?: unknown[]; sessions?: unknown[] })?.data ?? (j as { events?: unknown[] })?.events ?? []);
const nextOf = (j: unknown): string | null => Array.isArray(j) ? null : ((j as { next_cursor?: string; resume_cursor?: string })?.next_cursor ?? (j as { resume_cursor?: string })?.resume_cursor ?? null);

export interface Roster { list: Map<string, { thread_id: string | null; title: string }>; started: Set<string>; listAt: string | null }

/**
 * DS-03: the thread roster from the channel session's events. The newest list_thread_sessions result names every thread
 * session with its thread id and title; every start_thread_session result names a new one. Events may come in any order.
 */
export function rosterFromEvents(events: unknown[]): Roster {
  const calls = new Map<string, string>();
  for (const e of events) for (const b of blocksOf(e)) {
    const x = b as { type?: string; id?: string; name?: string };
    if (x?.type === "tool_use" && x.id && x.name) calls.set(x.id, x.name);
  }
  const lists: { at: string; rows: { session_id: string; thread_id: string | null; title: string }[] }[] = [];
  const started = new Set<string>();
  for (const e of events) {
    const at = String((e as { created_at?: string })?.created_at ?? "");
    for (const b of blocksOf(e)) {
      const x = b as { type?: string; tool_use_id?: string; is_error?: boolean; content?: unknown };
      if (x?.type !== "tool_result" || x.is_error || !x.tool_use_id) continue;
      const name = calls.get(x.tool_use_id) ?? "";
      const t = textOf(x.content);
      if (/__list_thread_sessions$/.test(name)) {
        const i = t.indexOf('{"sessions"');
        if (i < 0) continue;
        let depth = 0, end = -1;
        for (let k = i; k < t.length; k++) { const ch = t[k]; if (ch === "{") depth++; else if (ch === "}") { depth--; if (depth === 0) { end = k + 1; break; } } }
        if (end < 0) continue;
        try {
          const j = JSON.parse(t.slice(i, end)) as { sessions?: { session_id?: string; thread_id?: string; title?: string }[] };
          const rows = (j.sessions ?? []).filter((s) => typeof s.session_id === "string").map((s) => ({ session_id: asSession(String(s.session_id)), thread_id: s.thread_id ?? null, title: String(s.title ?? "") }));
          lists.push({ at, rows });
        } catch { /* not JSON: skipped */ }
      } else if (/__start_thread_session$/.test(name)) {
        for (const m of t.matchAll(ID)) started.add(asSession(m[0]));
      }
    }
  }
  lists.sort((a, b) => a.at.localeCompare(b.at));
  const list = new Map<string, { thread_id: string | null; title: string }>();
  for (const l of lists) for (const r of l.rows) list.set(r.session_id, { thread_id: r.thread_id, title: r.title });
  return { list, started, listAt: lists.length ? lists[lists.length - 1].at : null };
}

const bucketOf = (b: unknown) => String(b ?? "").replace(/^SESSION_STATUS_BUCKET_/i, "").toLowerCase() || "unknown";
const statusOf = (s: unknown) => String(s ?? "").replace(/^SESSION_STATUS_/i, "").toLowerCase() || "unknown";

const modelOfRecord = (j: Record<string, unknown>): string | null => {
  const pick = (o: unknown): string | null => {
    const m = (o as { model?: unknown } | null | undefined)?.model;
    return typeof m === "string" && m.trim() ? m.trim() : null;
  };
  return pick(j.config) ?? pick(j.session_context) ?? null;
};

/** DS-04: one session's live record, from GET /v1/code/sessions/<id>. */
export function recordOf(raw: unknown, id: string, known: { thread_id: string | null; title: string } | undefined, kind: "channel" | "thread"): DuetRecord {
  // The record arrives as { response_shape: {...} } from GET /v1/code/sessions/<id> (seen live Dec 6); { ccr: {...} } is the connector tool's shape.
  const r = (raw ?? {}) as { response_shape?: unknown; ccr?: unknown };
  const j = (r.response_shape ?? r.ccr ?? raw ?? {}) as Record<string, unknown>;
  const bind = (j.hearth_binding ?? {}) as Record<string, unknown>;
  const pts = (j.post_turn_summary ?? (j.external_metadata as Record<string, unknown> | undefined)?.post_turn_summary ?? {}) as Record<string, unknown>;
  const needs = typeof pts.needs_action === "string" && pts.needs_action ? pts.needs_action : null;
  const detail = typeof pts.status_detail === "string" && pts.status_detail ? pts.status_detail : null;
  const cat = typeof pts.status_category === "string" && pts.status_category ? pts.status_category : null;
  const code = (`${needs ?? ""}\n${detail ?? ""}`.match(/\bASK-\d+\b/) ?? [null])[0];
  return {
    session_id: id,
    thread_id: known?.thread_id ?? (typeof bind.thread_id === "string" && bind.thread_id ? bind.thread_id : null),
    title: String(j.title ?? known?.title ?? ""),
    kind,
    status_bucket: bucketOf(j.status_bucket),
    session_status: statusOf(j.session_status ?? j.worker_status),
    foreground_active: typeof j.foreground_active === "boolean" ? j.foreground_active : null,
    last_activity_at: typeof j.last_event_at === "string" ? j.last_event_at : typeof j.updated_at === "string" ? j.updated_at : null,
    status_category: cat,
    model: modelOfRecord(j),
    reason: needs ?? detail ?? cat,
    code,
  };
}

/** DS-03: open sessions of the previous report are watched until they complete, even after the roster stops naming them. */
export function previousOpen(prev: unknown, channel: string): string[] {
  const p = prev as Partial<DuetReport> | null;
  if (!p || p.kind !== "duet-sessions" || p.channel !== channel || !Array.isArray(p.sessions)) return [];
  return p.sessions.filter((s) => s && s.kind === "thread" && s.status_bucket !== "completed").map((s) => asSession(String(s.session_id)));
}

export interface ReadOptions { get: Getter; account: string; channel: string; pages?: number; named?: string[]; previous?: unknown; now?: () => Date }

/** DS-03..DS-06: the whole read, given a GET. Never throws for a failed request: it is in errors. */
export async function readSessions(o: ReadOptions): Promise<DuetReport> {
  const channel = asSession(o.channel);
  const rep: DuetReport = { kind: "duet-sessions", at: (o.now?.() ?? new Date()).toISOString(), account: o.account, channel, ok: false, sessions: [], errors: [], roster: { fromList: 0, fromStart: 0, fromPrevious: 0, named: 0 } };
  const fail = (id: string, e: unknown) => rep.errors.push({ session_id: id, error: String((e as Error)?.message ?? e).split("\n")[0].slice(0, 200) });
  let chan: unknown;
  try { chan = await o.get(`${BASE}/v1/code/sessions/${channel}`); } catch (e) { fail(channel, e); rep.blocker = { kind: "channel-unreadable", detail: rep.errors[0].error }; return rep; }
  rep.sessions.push(recordOf(chan, channel, undefined, "channel"));
  const events: unknown[] = [];
  let cursor: string | null = null;
  for (let p = 0; p < (o.pages ?? DEFAULT_PAGES); p++) {
    const q = new URLSearchParams({ limit: "100", sort_order: "desc" });
    if (cursor) q.set("cursor", cursor);
    let j: unknown;
    try { j = await o.get(`${BASE}/v1/code/sessions/${channel}/events?${q}`); } catch (e) { fail(channel, e); break; }
    const arr = items(j);
    events.push(...arr);
    const next = nextOf(j);
    if (!arr.length || !next || next === cursor) break;
    cursor = next;
  }
  const roster = rosterFromEvents(events);
  const ids: string[] = [];
  const add = (id: string) => { const s = asSession(id); if (s !== channel && !ids.includes(s) && ids.length < MAX_SESSIONS) ids.push(s); };
  for (const id of roster.list.keys()) add(id);
  rep.roster.fromList = roster.list.size;
  const before = ids.length;
  for (const id of roster.started) add(id);
  rep.roster.fromStart = ids.length - before;
  const b2 = ids.length;
  for (const id of previousOpen(o.previous, channel)) add(id);
  rep.roster.fromPrevious = ids.length - b2;
  const b3 = ids.length;
  for (const id of o.named ?? []) add(id);
  rep.roster.named = ids.length - b3;
  const prevById = new Map<string, DuetRecord>();
  for (const s of ((o.previous as Partial<DuetReport> | null)?.sessions ?? [])) if (s?.session_id) prevById.set(asSession(s.session_id), s);
  for (const id of ids) {
    try {
      const known = roster.list.get(id) ?? (prevById.has(id) ? { thread_id: prevById.get(id)!.thread_id, title: prevById.get(id)!.title } : undefined);
      rep.sessions.push(recordOf(await o.get(`${BASE}/v1/code/sessions/${id}`), id, known, "thread"));
    } catch (e) { fail(id, e); }
  }
  rep.ok = true;
  return rep;
}

/** DS-07: write the report to a temporary name, then rename it over the target. */
export function writeReport(file: string, rep: DuetReport): void {
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(rep, null, 2));
  fs.renameSync(tmp, file);
}

export interface RunSessionsOptions { open: () => Promise<BrowserSession>; account: string; channel: string; pages?: number; named?: string[]; previous?: unknown; headerWaitMs?: number }

/** DS-02, DS-08: one verified browser, the page's own API headers (safe ones only), the read, close. The browser is always closed. */
export async function runSessions(o: RunSessionsOptions): Promise<DuetReport> {
  const empty = (kind: string, detail: string): DuetReport => ({ kind: "duet-sessions", at: new Date().toISOString(), account: o.account, channel: asSession(o.channel), ok: false, sessions: [], errors: [], roster: { fromList: 0, fromStart: 0, fromPrevious: 0, named: 0 }, blocker: { kind, detail } });
  let s: BrowserSession;
  try { s = await o.open(); } catch (e) { return empty("error", `could not open a verified browser: ${String((e as Error).message).split("\n")[0]}`); }
  try {
    s.touched?.add("claude");
    const page = s.page;
    let headers: Record<string, string> | null = null;
    page.on("request", (req) => {
      try { const u = new URL(req.url()); if (u.hostname === "claude.ai" && u.pathname.startsWith("/v1/code/") && req.method() === "GET" && !headers) headers = req.headers(); } catch { /* ignore */ }
    });
    await page.goto(`${BASE}/code`, { waitUntil: "domcontentloaded", timeout: 60000 });
    const deadline = Date.now() + (o.headerWaitMs ?? 20000);
    while (!headers && Date.now() < deadline) await new Promise((r) => setTimeout(r, 500));
    const H = safeHeaders(headers);
    const pageFetch = async (url: string, init: { method: "GET"; headers: Record<string, string> }) => {
      const r = await page.evaluate(async ([u, h]) => { const x = await fetch(u as string, { method: "GET", headers: h as Record<string, string>, credentials: "include" }); return { status: x.status, text: await x.text() }; }, [url, init.headers] as const);
      return { ok: r.status === 200, status: r.status, json: async () => JSON.parse(r.text) as unknown };
    };
    return await readSessions({ get: makeGet(pageFetch, H), account: o.account, channel: o.channel, pages: o.pages, named: o.named, previous: o.previous });
  } catch (e) {
    return empty("error", String((e as Error).message ?? e).split("\n")[0].replace(/\?[^\s)]*/g, "?…"));
  } finally { await s.close().catch(() => {}); }
}

/** Plain words for the terminal: one line per session, then the errors. */
export function formatSessions(r: DuetReport): string[] {
  const out = [`account: ${r.account}  channel: ${r.channel}  ok: ${r.ok}  read: ${r.sessions.length}  errors: ${r.errors.length}`];
  if (r.blocker) out.push(`blocked: ${r.blocker.kind}: ${r.blocker.detail}`);
  for (const s of r.sessions) out.push(`${s.session_id}  ${s.kind.padEnd(7)}  ${s.status_bucket.padEnd(12)}  ${s.session_status.padEnd(8)}  ${s.last_activity_at ?? "-"}  ${s.title}`);
  for (const e of r.errors) out.push(`error  ${e.session_id}  ${e.error}`);
  out.push(`roster: ${r.roster.fromList} from the newest thread list, ${r.roster.fromStart} more from thread starts, ${r.roster.fromPrevious} still open from the last read, ${r.roster.named} named`);
  return out;
}
