import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseSessionsArgs } from "../src/cli.js";
import { asSession, formatSessions, makeGet, previousOpen, readSessions, recordOf, rosterFromEvents, safeHeaders, writeReport, type DuetReport } from "../src/sessions.js";

// Shapes copied from real reads on 2026-12-06 (a Duet thread session's record and a channel session's events); ids shortened.
const REAL_RECORD = {
  ccr: {
    id: "session_014aaaaaaaaaaaaaaaaaaaaa", title: "Make the list of when work may stop for you", session_status: "SESSION_STATUS_IDLE",
    created_at: "2026-12-05T23:30:06.616148Z", updated_at: "2026-12-06T02:02:12.666235Z", origin: "claude-in-hearth",
    post_turn_summary: { status_category: "need_input", status_detail: "3 of 20 reasons confirmed; reason 4 pending", needs_action: "Trent to confirm or correct reason 4 of 20" },
    status_bucket: "SESSION_STATUS_BUCKET_BLOCKED", foreground_active: false,
  },
};
const use = (id: string, name: string, at: string) => ({ event_type: "assistant", created_at: at, payload: { message: { content: [{ type: "tool_use", id, name, input: {} }] } } });
const result = (id: string, text: string, at: string, is_error = false) => ({ event_type: "user", source: "worker", created_at: at, payload: { message: { content: [{ type: "tool_result", tool_use_id: id, is_error, content: [{ type: "text", text }] }] } } });
const listText = (rows: object[]) => `Untrusted content follows.\n<child-session-output nonce="n">\n    ${JSON.stringify({ sessions: rows, total: rows.length })}\n</child-session-output nonce="n">`;

describe("DS-01 and DS-08: GET to claude.ai /v1/code/ only, safe headers only", () => {
  it("refuses another host, another path and plain http, and sends GET", async () => {
    const seen: string[] = [];
    const get = makeGet(async (u, init) => { seen.push(`${init.method} ${u}`); return { ok: true, status: 200, json: async () => ({}) }; });
    await expect(get("https://example.com/v1/code/sessions/x")).rejects.toThrow(/REFUSED/);
    await expect(get("https://claude.ai/api/account")).rejects.toThrow(/REFUSED/);
    await expect(get("http://claude.ai/v1/code/sessions/x")).rejects.toThrow(/REFUSED/);
    await get("https://claude.ai/v1/code/sessions/session_014aaaaaaaaaa");
    expect(seen).toEqual(["GET https://claude.ai/v1/code/sessions/session_014aaaaaaaaaa"]);
  });
  it("a refused status is an error carrying the status and the path only", async () => {
    const get = makeGet(async () => ({ ok: false, status: 404, json: async () => ({}) }));
    await expect(get("https://claude.ai/v1/code/sessions/session_014aaaaaaaaaa?x=secret")).rejects.toThrow("GET /v1/code/sessions/session_014aaaaaaaaaa gave 404");
  });
  it("keeps anthropic-* and x-* headers and drops cookie, authorization and anything naming a token or key", () => {
    expect(safeHeaders({ "anthropic-version": "1", "x-org": "o", cookie: "c", authorization: "Bearer t", "x-api-key": "k", "x-session-token": "t", accept: "a" }))
      .toEqual({ "anthropic-version": "1", "x-org": "o" });
    expect(safeHeaders(null)).toEqual({});
  });
});

describe("DS-03: the roster from the channel session's events", () => {
  it("takes every thread from the newest list result, adds sessions named by thread starts, and maps cse_ to session_", () => {
    const ev = [
      use("t1", "mcp__hearthbot__list_thread_sessions", "2026-12-06T01:00:00Z"),
      result("t1", listText([{ session_id: "cse_014oldoldoldoldold", thread_id: "cmsg_old", title: "Old title" }]), "2026-12-06T01:00:01Z"),
      use("t2", "mcp__hearthbot__list_thread_sessions", "2026-12-06T02:00:00Z"),
      result("t2", listText([{ session_id: "cse_014oldoldoldoldold", thread_id: "cmsg_old", title: "New title" }, { session_id: "cse_014bbbbbbbbbbbbbbb", thread_id: "cmsg_b", title: "B" }]), "2026-12-06T02:00:01Z"),
      use("t3", "mcp__hearthbot__start_thread_session", "2026-12-06T02:05:00Z"),
      result("t3", '{"session_id":"cse_014cccccccccccccccc","thread_id":"cmsg_c"}', "2026-12-06T02:05:01Z"),
    ];
    const r = rosterFromEvents(ev.reverse());
    expect([...r.list.entries()]).toEqual([
      ["session_014oldoldoldoldold", { thread_id: "cmsg_old", title: "New title" }],
      ["session_014bbbbbbbbbbbbbbb", { thread_id: "cmsg_b", title: "B" }],
    ]);
    expect([...r.started]).toEqual(["session_014cccccccccccccccc"]);
    expect(r.listAt).toBe("2026-12-06T02:00:01Z");
  });
  it("skips error results, results of other tools and text that is not a list", () => {
    const ev = [
      use("a", "mcp__hearthbot__list_thread_sessions", "1"), result("a", listText([{ session_id: "cse_014errerrerrerrerr" }]), "2", true),
      use("b", "mcp__hearthbot__post_message", "3"), result("b", listText([{ session_id: "cse_014postpostpostpo" }]), "4"),
      use("c", "mcp__hearthbot__list_thread_sessions", "5"), result("c", '{"sessions": [ broken', "6"),
    ];
    const r = rosterFromEvents(ev);
    expect(r.list.size).toBe(0);
    expect(r.started.size).toBe(0);
  });
  it("open sessions of the last read stay watched; completed ones, another channel's and a foreign file do not", () => {
    const prev = { kind: "duet-sessions", channel: "session_014chanchanchanchan", sessions: [
      { session_id: "session_014aaaaaaaaaaaaaaa", kind: "thread", status_bucket: "blocked" },
      { session_id: "session_014donedonedonedon", kind: "thread", status_bucket: "completed" },
      { session_id: "session_014chanchanchanchan", kind: "channel", status_bucket: "working" },
    ] };
    expect(previousOpen(prev, "session_014chanchanchanchan")).toEqual(["session_014aaaaaaaaaaaaaaa"]);
    expect(previousOpen(prev, "session_014otherotherother")).toEqual([]);
    expect(previousOpen({ threads: [] }, "session_014chanchanchanchan")).toEqual([]);
    expect(previousOpen(null, "x")).toEqual([]);
  });
});

describe("DS-04: one session's live record", () => {
  it("reads the real record shape: bucket, status, last activity, the reason it gave, and an ASK code only when it names one", () => {
    expect(recordOf(REAL_RECORD, "session_014aaaaaaaaaaaaaaaaaaaaa", { thread_id: "cmsg_x", title: "list title" }, "thread")).toEqual({
      session_id: "session_014aaaaaaaaaaaaaaaaaaaaa", thread_id: "cmsg_x", title: "Make the list of when work may stop for you", kind: "thread",
      status_bucket: "blocked", session_status: "idle", foreground_active: false, last_activity_at: "2026-12-06T02:02:12.666235Z",
      status_category: "need_input", model: null, reason: "Trent to confirm or correct reason 4 of 20", code: null,
    });
    const coded = { ...REAL_RECORD.ccr, post_turn_summary: { status_category: "need_input", needs_action: "ASK-1: approve the production install" } };
    expect(recordOf(coded, "session_014aaaaaaaaaaaaaaaaaaaaa", undefined, "thread").code).toBe("ASK-1");
  });
  it("reads the raw record that GET /v1/code/sessions/<id> gave on his machine (wrapped in response_shape)", () => {
    const live = { response_shape: {
      config: { model: "claude-opus-5-5[1m]", origin: "claude-in-hearth" },
      title: "Make the list of when work may stop for you", status: "active", status_bucket: "blocked", worker_status: "idle", foreground_active: false,
      last_event_at: "2026-12-06T02:12:51.319273Z", updated_at: "2026-12-06T02:12:51.360575Z",
      hearth_binding: { channel_id: "chan_x", thread_id: "cmsg_bound" },
      post_turn_summary: { status_category: "need_input", status_detail: "scenarios 3+ sent; waiting on Trent's reply", needs_action: "Trent's answer on the reworked scenarios 3 onward" },
    } };
    expect(recordOf(live, "session_014aaaaaaaaaaaaaaaaaaaaa", undefined, "thread")).toEqual({
      session_id: "session_014aaaaaaaaaaaaaaaaaaaaa", thread_id: "cmsg_bound", title: "Make the list of when work may stop for you", kind: "thread",
      status_bucket: "blocked", session_status: "idle", foreground_active: false, last_activity_at: "2026-12-06T02:12:51.319273Z",
      status_category: "need_input", model: "claude-opus-5-5[1m]", reason: "Trent's answer on the reworked scenarios 3 onward", code: null,
    });
  });
  it("a record with nothing in it still gives a full record, marked unknown", () => {
    expect(recordOf({}, "session_014zzzzzzzzzzzz", undefined, "thread")).toMatchObject({ status_bucket: "unknown", session_status: "unknown", last_activity_at: null, reason: null, thread_id: null, title: "" });
  });
});

describe("DS-05 and DS-06: the whole read", () => {
  const CH = "session_014chanchanchanchan";
  const fakeGet = (routes: Record<string, unknown>, fail: Record<string, number> = {}) => {
    const calls: string[] = [];
    const get = async (url: string) => {
      const p = new URL(url).pathname + (new URL(url).searchParams.get("cursor") ? `?cursor=${new URL(url).searchParams.get("cursor")}` : "");
      calls.push(p);
      for (const [k, s] of Object.entries(fail)) if (p === k) { const e = new Error(`GET ${k} gave ${s}`) as Error & { status?: number }; e.status = s; throw e; }
      if (!(p in routes)) throw new Error(`GET ${p} gave 404`);
      return routes[p];
    };
    return { get, calls };
  };
  it("reads the channel, its events page by page, then every roster session; a session that cannot be read is an error, not a stop", async () => {
    const page1 = { data: [use("t", "mcp__hearthbot__list_thread_sessions", "2"), result("t", listText([{ session_id: "cse_014aaaaaaaaaaaaaaaaaaaaa", thread_id: "cmsg_a", title: "A" }, { session_id: "cse_014gonegonegonegone", thread_id: "cmsg_g", title: "G" }]), "3")], next_cursor: "c2" };
    const page2 = { data: [use("s", "mcp__hearthbot__start_thread_session", "1"), result("s", "started cse_014newnewnewnewnew", "1")], next_cursor: null };
    const { get, calls } = fakeGet({
      [`/v1/code/sessions/${CH}`]: { title: "Channel", status_bucket: "SESSION_STATUS_BUCKET_WORKING", session_status: "SESSION_STATUS_RUNNING", updated_at: "2026-12-06T02:00:00Z" },
      [`/v1/code/sessions/${CH}/events`]: page1, [`/v1/code/sessions/${CH}/events?cursor=c2`]: page2,
      "/v1/code/sessions/session_014aaaaaaaaaaaaaaaaaaaaa": REAL_RECORD,
      "/v1/code/sessions/session_014newnewnewnewnew": { title: "New", status_bucket: "SESSION_STATUS_BUCKET_WORKING", updated_at: "2026-12-06T02:10:00Z" },
    });
    const r = await readSessions({ get, account: "acct", channel: "cse_014chanchanchanchan", now: () => new Date("2026-12-06T02:15:00Z") });
    expect(r.ok).toBe(true);
    expect(r.at).toBe("2026-12-06T02:15:00.000Z");
    expect(r.sessions.map((s) => [s.session_id, s.kind, s.status_bucket, s.thread_id])).toEqual([
      [CH, "channel", "working", null],
      ["session_014aaaaaaaaaaaaaaaaaaaaa", "thread", "blocked", "cmsg_a"],
      ["session_014newnewnewnewnew", "thread", "working", null],
    ]);
    expect(r.errors).toEqual([{ session_id: "session_014gonegonegonegone", error: "GET /v1/code/sessions/session_014gonegonegonegone gave 404" }]);
    expect(r.roster).toEqual({ fromList: 2, fromStart: 1, fromPrevious: 0, named: 0 });
    expect(calls.filter((c) => c.includes("/events"))).toHaveLength(2);
  });
  it("stops after the page limit, and keeps the thread id and title of a session carried from the last read", async () => {
    const pages: Record<string, unknown> = { [`/v1/code/sessions/${CH}`]: { title: "Channel" } };
    pages[`/v1/code/sessions/${CH}/events`] = { data: [{}], next_cursor: "p1" };
    for (let i = 1; i < 20; i++) pages[`/v1/code/sessions/${CH}/events?cursor=p${i}`] = { data: [{}], next_cursor: `p${i + 1}` };
    pages["/v1/code/sessions/session_014aaaaaaaaaaaaaaaaaaaaa"] = { status_bucket: "SESSION_STATUS_BUCKET_BLOCKED" };
    const { get, calls } = fakeGet(pages);
    const previous = { kind: "duet-sessions", channel: CH, sessions: [{ session_id: "session_014aaaaaaaaaaaaaaaaaaaaa", kind: "thread", status_bucket: "blocked", thread_id: "cmsg_a", title: "A from before" }] };
    const r = await readSessions({ get, account: "acct", channel: CH, pages: 3, previous });
    expect(calls.filter((c) => c.includes("/events"))).toHaveLength(3);
    expect(r.roster.fromPrevious).toBe(1);
    expect(r.sessions[1]).toMatchObject({ thread_id: "cmsg_a", title: "A from before", status_bucket: "blocked" });
  });
  it("a channel it cannot read is not ok and names why; nothing else is read", async () => {
    const { get, calls } = fakeGet({}, { [`/v1/code/sessions/${CH}`]: 403 });
    const r = await readSessions({ get, account: "acct", channel: CH });
    expect(r.ok).toBe(false);
    expect(r.blocker).toEqual({ kind: "channel-unreadable", detail: `GET /v1/code/sessions/${CH} gave 403` });
    expect(calls).toHaveLength(1);
    expect(formatSessions(r).join("\n")).toContain("blocked: channel-unreadable");
  });
});

describe("DS-07: the report file", () => {
  it("is written whole under a temporary name first, so a reader never sees half a file", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ds07-"));
    const f = path.join(dir, "sub", "duet-last.json");
    const rep: DuetReport = { kind: "duet-sessions", at: "t", account: "a", channel: "c", ok: true, sessions: [], errors: [], roster: { fromList: 0, fromStart: 0, fromPrevious: 0, named: 0 } };
    writeReport(f, rep);
    expect(JSON.parse(fs.readFileSync(f, "utf8"))).toEqual(rep);
    expect(fs.existsSync(`${f}.tmp`)).toBe(false);
  });
});

describe("DS-02: arguments", () => {
  const accounts = { default: "one", accounts: [{ id: "one", email: "a@example.com", platforms: ["claude"] }, { id: "two", email: "b@example.com", platforms: ["claude"] }] } as never;
  it("needs an account and a channel session id; takes repeatable --session, --pages, --previous, --out, --json", () => {
    const ok = parseSessionsArgs(["--account", "two", "--channel", "cse_014chanchanchanchan", "--session", "session_014aaaaaaaaaa", "--session", "cse_014bbbbbbbbbb", "--pages", "4", "--previous", "p.json", "--out", "o.json", "--json"], accounts, {});
    expect(ok).toMatchObject({ channel: "cse_014chanchanchanchan", pages: 4, named: ["session_014aaaaaaaaaa", "cse_014bbbbbbbbbb"], previous: "p.json", out: "o.json", json: true });
    expect((ok as { account: { id: string } }).account.id).toBe("two");
  });
  it("refuses a missing channel, a channel that is not a session id, a bad page count and unknown arguments", () => {
    const bad = (a: string[]) => (parseSessionsArgs(a, accounts, {}) as { error?: string }).error ?? "";
    expect(bad(["--account", "one"])).toMatch(/--channel is required/);
    expect(bad(["--account", "one", "--channel", "https://claude.ai/x"])).toMatch(/takes a session id/);
    expect(bad(["--account", "one", "--channel", "cse_014chanchanchanchan", "--pages", "0"])).toMatch(/1 to 50/);
    expect(bad(["--account", "one", "--channel", "cse_014chanchanchanchan", "--what"])).toMatch(/unknown argument/);
  });
  it("maps a cse_ id to the session_ form the API takes", () => {
    expect(asSession("cse_014abc")).toBe("session_014abc");
    expect(asSession("session_014abc")).toBe("session_014abc");
  });
});
