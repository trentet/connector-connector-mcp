// @reqs REQ-D024
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseFlags } from "../src/cli.js";
import { probeGoogle } from "../src/core/googleProbe.js";
import { signInStatuses } from "../src/core/reauth.js";
import { applyAlert, evaluateAlert } from "../src/core/signinHealth.js";
import type { Transport } from "../src/core/transport.js";
import type { GoogleOAuthDef, Registry } from "../src/core/types.js";

const NOW = Date.parse("2026-12-10T18:00:00.000Z");
const CLIENT_ID = "client-id-123.apps.example";
const CLIENT_SECRET = "SECRET-client-abc";
const REFRESH = "1//REFRESH-token-xyz";
const ACCESS = "ya29.ACCESS-token-qqq";
const creds = JSON.stringify({ installed: { client_id: CLIENT_ID, client_secret: CLIENT_SECRET, redirect_uris: ["http://localhost"] } });
const token = JSON.stringify({ access_token: "old", refresh_token: REFRESH, scope: "s", token_type: "Bearer", expiry_date: 1 });
const record = (hoursAgo: number) => JSON.stringify({ renewedAt: new Date(NOW - hoursAgo * 3_600_000).toISOString(), byHost: "KNOTTYAI-PC" });

function transport(files: Record<string, string | undefined>): Transport {
  return {
    where: "fake", join: (d, n) => `${d}/${n}`, readFile: async (f) => files[f],
    replaceFile: async () => { throw new Error("the check must never write"); },
    exec: async () => { throw new Error("the check must never run a command"); },
    fetchText: async () => { throw new Error("the check must never fetch from the host"); },
  };
}
type Call = { url: string; body: URLSearchParams; method?: string };
function fakeFetch(answer: () => Response | Promise<Response>, calls: Call[] = []): typeof fetch {
  return (async (url: string | URL, init?: RequestInit) => { calls.push({ url: String(url), body: new URLSearchParams(String(init?.body ?? "")), method: init?.method }); return answer(); }) as typeof fetch;
}
const json = (status: number, body: object) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const files = (over: Record<string, string | undefined> = {}) => ({ "/s/credentials.json": creds, "/s/token.json": token, "/s/token.renewed.json": record(10), ...over });
const reg = (): Registry => ({ version: 1, connectors: [{ id: "a", name: "a", url: { type: "literal", value: "https://x.example/mcp" }, auth: { mode: "none" }, platforms: ["claude"], googleOAuth: { secretsDir: "/s", scopes: ["s"], account: { vaultLabel: "L" } } as GoogleOAuthDef }] });

describe("REQ-D024 the status check asks Google itself", () => {
  it("TC-D024-01 the probe sends one refresh-token request with the client id and refresh token it read over the transport", async () => {
    const calls: Call[] = [];
    await probeGoogle(transport(files()), "/s", fakeFetch(() => json(200, { access_token: ACCESS, expires_in: 3599 }), calls));
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://oauth2.googleapis.com/token");
    expect(calls[0].method).toBe("POST");
    expect(calls[0].body.get("grant_type")).toBe("refresh_token");
    expect(calls[0].body.get("client_id")).toBe(CLIENT_ID);
    expect(calls[0].body.get("client_secret")).toBe(CLIENT_SECRET);
    expect(calls[0].body.get("refresh_token")).toBe(REFRESH);
  });
  it("TC-D024-02 an access token in the answer is accepted", async () => {
    expect(await probeGoogle(transport(files()), "/s", fakeFetch(() => json(200, { access_token: ACCESS })))).toBe("accepted");
  });
  it("TC-D024-03 invalid_grant is refused, a timeout or 5xx is not-reached, a missing token is no-token", async () => {
    expect(await probeGoogle(transport(files()), "/s", fakeFetch(() => json(400, { error: "invalid_grant", error_description: "Token has been expired or revoked." })))).toBe("refused");
    expect(await probeGoogle(transport(files()), "/s", fakeFetch(() => json(401, { error: "invalid_client" })))).toBe("refused");
    expect(await probeGoogle(transport(files()), "/s", fakeFetch(() => json(503, { error: "backendError" })))).toBe("not-reached");
    expect(await probeGoogle(transport(files()), "/s", fakeFetch(() => { throw new Error("The operation was aborted due to timeout"); }))).toBe("not-reached");
    expect(await probeGoogle(transport(files()), "/s", fakeFetch(() => json(200, {})))).toBe("not-reached");
    const none: Call[] = [];
    expect(await probeGoogle(transport(files({ "/s/token.json": undefined })), "/s", fakeFetch(() => json(200, { access_token: ACCESS }), none))).toBe("no-token");
    expect(await probeGoogle(transport(files({ "/s/token.json": JSON.stringify({ access_token: "x" }) })), "/s", fakeFetch(() => json(200, { access_token: ACCESS }), none))).toBe("no-token");
    expect(await probeGoogle(transport(files({ "/s/token.json": "{garbage" })), "/s", fakeFetch(() => json(200, { access_token: ACCESS }), none))).toBe("no-token");
    expect(await probeGoogle(transport(files({ "/s/credentials.json": undefined })), "/s", fakeFetch(() => json(200, { access_token: ACCESS }), none))).toBe("no-token");
    expect(none).toHaveLength(0);
  });
  it("TC-D024-04 a refused sign-in with 160 hours on its record is expired and raises the alert", async () => {
    const out = await signInStatuses(reg(), { connectors: ["*"] }, { transport: () => transport(files({ "/s/token.renewed.json": record(8) })), now: () => NOW, probe: (t, dir) => probeGoogle(t, dir, fakeFetch(() => json(400, { error: "invalid_grant" }))) }, 72);
    expect(out[0]).toMatchObject({ connector: "a", hoursLeft: 160, state: "expired", google: "refused" });
    const alert = evaluateAlert(out, { warnHours: 72, nowIso: new Date(NOW).toISOString() });
    expect(alert.raised).toBe(true);
    expect(alert.file.connectors[0]).toMatchObject({ connector: "a", state: "expired", google: "refused" });
  });
  it("TC-D024-05 no-token is unknown; accepted and not-reached keep the record's state", async () => {
    const run = async (f: Record<string, string | undefined>, ans: () => Response) => (await signInStatuses(reg(), { connectors: ["*"] }, { transport: () => transport(f), now: () => NOW, probe: (t, dir) => probeGoogle(t, dir, fakeFetch(ans)) }, 72))[0];
    expect(await run(files({ "/s/token.json": undefined }), () => json(200, { access_token: ACCESS }))).toMatchObject({ state: "unknown", google: "no-token" });
    expect(await run(files(), () => json(200, { access_token: ACCESS }))).toMatchObject({ state: "ok", google: "accepted", hoursLeft: 158 });
    expect(await run(files({ "/s/token.renewed.json": record(150) }), () => json(200, { access_token: ACCESS }))).toMatchObject({ state: "warn", google: "accepted" });
    expect(await run(files(), () => json(502, {}))).toMatchObject({ state: "ok", google: "not-reached" });
  });
  it("TC-D024-06 the lines, the JSON and the alert file say what Google answered", async () => {
    const a = evaluateAlert([
      { connector: "a", hoursLeft: 158, state: "ok", google: "accepted" },
      { connector: "b", hoursLeft: 160, state: "expired", google: "refused" },
      { connector: "c", hoursLeft: 100, state: "ok", google: "not-reached" },
      { connector: "d", state: "unknown", google: "no-token" },
      { connector: "e", hoursLeft: 120, state: "ok" },
    ], { warnHours: 72, nowIso: new Date(NOW).toISOString() });
    const text = a.lines.join("\n");
    expect(text).toMatch(/^ok\s+a: .*Google accepted the sign-in/m);
    expect(text).toMatch(/^ALERT: b: .*Google refused the sign-in/m);
    expect(text).toMatch(/^ok\s+c: .*Google could not be reached/m);
    expect(text).toMatch(/^ALERT: d: .*no token to check/m);
    expect(text).toMatch(/^ok\s+e: Google sign-in 120 hours left$/m);
    expect(a.file.connectors.map((c) => [c.connector, c.google])).toEqual([["b", "refused"], ["d", "no-token"]]);
  });
  it("TC-D024-07 no refresh token, client secret or access token in any line, the JSON or the alert file", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cc-probe-"));
    const out = await signInStatuses(reg(), { connectors: ["*"] }, { transport: () => transport(files({ "/s/token.renewed.json": record(8) })), now: () => NOW, probe: (t, d) => probeGoogle(t, d, fakeFetch(() => json(400, { error: "invalid_grant", error_description: `bad ${REFRESH} ${CLIENT_SECRET}` }))) }, 72);
    const a = evaluateAlert(out, { warnHours: 72, nowIso: new Date(NOW).toISOString() });
    const applied = await applyAlert(a, { dir });
    const all = [JSON.stringify(out), applied.lines.join("\n"), fs.readFileSync(path.join(dir, "reauth-ALERT.json"), "utf8")].join("\n");
    for (const s of [REFRESH, CLIENT_SECRET, ACCESS, CLIENT_ID]) expect(all).not.toContain(s);
  });
  it("TC-D024-08 without --probe nothing is sent to Google, and --probe without --status is refused", async () => {
    const out = await signInStatuses(reg(), { connectors: ["*"] }, { transport: () => transport(files()), now: () => NOW }, 72);
    expect(out[0].google).toBeUndefined();
    expect(parseFlags(["--all", "--status", "--probe"])).toMatchObject({ status: true, probe: true });
    expect(parseFlags(["--all", "--status"])).toMatchObject({ probe: false });
    expect(parseFlags(["--all", "--probe"])).toEqual({ error: expect.stringMatching(/--probe/) });
  });
  it("TC-D024-09 the runner passes --probe and checks its -Connectors ids instead of --all", () => {
    const run = fs.readFileSync(path.resolve(import.meta.dirname, "..", "scripts", "run-reauth.ps1"), "utf8");
    const statusCalls = run.split("\n").filter((l) => /bin\\cc\.mjs reauth .*--status/.test(l));
    expect(statusCalls.length).toBeGreaterThanOrEqual(2);
    for (const l of statusCalls) expect(l).toMatch(/--probe/);
    expect(statusCalls.some((l) => /reauth @ids --status/.test(l))).toBe(true);
    expect(statusCalls.some((l) => /reauth --all --status/.test(l))).toBe(true);
    expect(run).toMatch(/if \(\$ids\.Count\)/);
  });
});

describe("REQ-D024.AC8 the CLI exits cleanly after asking Google", () => {
  it("TC-D024-10 finish sets exitCode, calls no exit at once, and its fallback exit after 5 seconds uses the same code on an unref'd timer", async () => {
    const { finish } = await import("../src/core/finish.js");
    const exits: number[] = [];
    let unrefd = false; let delay = -1; let fire: () => void = () => {};
    const proc = { exitCode: undefined as number | undefined, exit: (c: number) => { exits.push(c); } };
    const timer = (fn: () => void, ms: number) => { delay = ms; fire = fn; return { unref: () => { unrefd = true; } }; };
    finish(4, proc, timer);
    expect(proc.exitCode).toBe(4);
    expect(exits).toEqual([]);
    expect(delay).toBe(5000);
    expect(unrefd).toBe(true);
    fire();
    expect(exits).toEqual([4]);
  });
  it("TC-D024-11 bin/cc.mjs ends through finish and calls process.exit nowhere itself", () => {
    const bin = fs.readFileSync(path.resolve(import.meta.dirname, "..", "bin", "cc.mjs"), "utf8");
    expect(bin).toMatch(/finish\(/);
    expect(bin).not.toMatch(/process\.exit\(/);
  });
});
