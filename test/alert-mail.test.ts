// @reqs REQ-D025
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { sendAlertMail } from "../src/core/alertMail.js";
import { applyAlert, evaluateAlert, type SignInStatus } from "../src/core/signinHealth.js";
import os from "node:os";

const TO = "owner@example.com";
const CLIENT_ID = "client-id-123.apps.example";
const CLIENT_SECRET = "SECRET-client-abc";
const REFRESH = "1//REFRESH-mail-xyz";
const ACCESS = "ya29.ACCESS-mail-qqq";
const MAILDIR = "/mail";
const creds = JSON.stringify({ installed: { client_id: CLIENT_ID, client_secret: CLIENT_SECRET } });
const token = JSON.stringify({ refresh_token: REFRESH });
const config = JSON.stringify({ to: TO, secretsDir: MAILDIR });
const baseFiles = (): Record<string, string | undefined> => ({ "/cfg/alert-mail.json": config, [`${MAILDIR}/credentials.json`]: creds, [`${MAILDIR}/token.json`]: token });
const reader = (files: Record<string, string | undefined>) => (p: string) => files[p.replace(/\\/g, "/")];

type Call = { url: string; body: string; headers: Record<string, string> };
const json = (status: number, body: object) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
function fakeFetch(answers: { token?: () => Response; send?: () => Response }, calls: Call[] = []): typeof fetch {
  return (async (url: string | URL, init?: RequestInit) => {
    const u = String(url);
    calls.push({ url: u, body: String(init?.body ?? ""), headers: Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>)) });
    if (u.includes("oauth2.googleapis.com")) return (answers.token ?? (() => json(200, { access_token: ACCESS })))();
    return (answers.send ?? (() => json(200, { id: "m1" })))();
  }) as typeof fetch;
}
const statuses: SignInStatus[] = [
  { connector: "helm-drive", state: "expired", hoursLeft: 160, byHost: "KNOTTYAI-PC", google: "refused" } as SignInStatus,
  { connector: "helm-audio", state: "ok", hoursLeft: 120 } as SignInStatus,
];
const raised = () => evaluateAlert(statuses, { warnHours: 72, nowIso: "2026-12-10T18:30:00.000Z" });
const decode = (b64url: string) => Buffer.from(b64url.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8");
const opts = (over: Partial<Parameters<typeof sendAlertMail>[1]> = {}) => ({ configPath: "/cfg/alert-mail.json", connectorDirs: ["/s/drive"], host: "KNOTTYAI-PC", readFile: reader(baseFiles()), ...over });

describe("REQ-D025 a raised sign-in alert is emailed through a mail sign-in of its own", () => {
  it("TC-D025-01 a raised alert makes one token request and one Gmail send to the config's address", async () => {
    const calls: Call[] = [];
    const line = await sendAlertMail(raised(), { ...opts(), fetchFn: fakeFetch({}, calls) });
    expect(line).toBe("alert email sent");
    expect(calls).toHaveLength(2);
    expect(calls[0].url).toBe("https://oauth2.googleapis.com/token");
    const form = new URLSearchParams(calls[0].body);
    expect(form.get("grant_type")).toBe("refresh_token");
    expect(form.get("refresh_token")).toBe(REFRESH);
    expect(calls[1].url).toBe("https://gmail.googleapis.com/gmail/v1/users/me/messages/send");
    expect(calls[1].headers.authorization).toBe(`Bearer ${ACCESS}`);
    const msg = decode(JSON.parse(calls[1].body).raw);
    expect(msg).toMatch(new RegExp(`^To: ${TO}\\r?$`, "m"));
  });

  it("TC-D025-02 the subject counts the sign-ins and the body carries the ALERT lines and the machine name", async () => {
    const calls: Call[] = [];
    await sendAlertMail(raised(), { ...opts(), fetchFn: fakeFetch({}, calls) });
    const msg = decode(JSON.parse(calls[1].body).raw);
    expect(msg).toMatch(/^Subject: Google sign-in alert: 1 sign-in needs attention\r?$/m);
    expect(msg).toMatch(/Content-Type: text\/plain; charset=utf-8/);
    expect(msg).toContain("ALERT: helm-drive: Google sign-in expired");
    expect(msg).toContain("KNOTTYAI-PC");
    expect(msg).not.toContain("ok     helm-audio");
    const failed = evaluateAlert([], { warnHours: 72, nowIso: "2026-12-10T18:30:00.000Z", runFailed: true });
    const calls2: Call[] = [];
    await sendAlertMail(failed, { ...opts(), fetchFn: fakeFetch({}, calls2) });
    expect(decode(JSON.parse(calls2[1].body).raw)).toMatch(/^Subject: Google sign-in alert: the renewal run failed\r?$/m);
  });

  it("TC-D025-03 a config that reuses a connector's secretsDir is refused and nothing is sent", async () => {
    const calls: Call[] = [];
    const line = await sendAlertMail(raised(), { ...opts({ connectorDirs: ["/s/drive", "/mail/"] }), fetchFn: fakeFetch({}, calls) });
    expect(line).toBe("ALERT email not sent (the mail sign-in is a connector's own sign-in)");
    expect(calls).toHaveLength(0);
  });

  it("TC-D025-04 no config, a refused mail sign-in, no answer and a refused send each add one not-sent line and keep exit 1", async () => {
    const cases: [Partial<Parameters<typeof sendAlertMail>[1]>, string][] = [
      [{ configPath: undefined }, "ALERT email not sent (no alert-mail config)"],
      [{ readFile: reader({ ...baseFiles(), "/cfg/alert-mail.json": "{not json" }) }, "ALERT email not sent (alert-mail config unreadable)"],
      [{ readFile: reader({ ...baseFiles(), [`${MAILDIR}/token.json`]: undefined }) }, "ALERT email not sent (mail sign-in missing)"],
      [{ fetchFn: fakeFetch({ token: () => json(400, { error: "invalid_grant" }) }) }, "ALERT email not sent (mail sign-in refused)"],
      [{ fetchFn: (async () => { throw new Error("ECONNRESET"); }) as unknown as typeof fetch }, "ALERT email not sent (Google not reached)"],
      [{ fetchFn: fakeFetch({ send: () => json(403, { error: { message: "insufficient scope" } }) }) }, "ALERT email not sent (send not accepted)"],
    ];
    for (const [over, want] of cases) expect(await sendAlertMail(raised(), { ...opts(), fetchFn: fakeFetch({}), ...over })).toBe(want);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alert-mail-"));
    const r = await applyAlert(raised(), { dir, mail: async () => "ALERT email not sent (mail sign-in refused)" });
    expect(r.exit).toBe(1);
    expect(r.lines).toContain("ALERT email not sent (mail sign-in refused)");
    expect(fs.existsSync(path.join(dir, "reauth-ALERT.json"))).toBe(true);
    const thrown = await applyAlert(raised(), { dir, mail: async () => { throw new Error("boom"); } });
    expect(thrown.exit).toBe(1);
    expect(thrown.lines).toContain("ALERT email not sent (error)");
  });

  it("TC-D025-05 no token, secret, client id or recipient address in any line", async () => {
    const lines: string[] = [];
    for (const f of [fakeFetch({}), fakeFetch({ token: () => json(400, { error: "invalid_grant", error_description: `${REFRESH} ${TO}` }) }), fakeFetch({ send: () => json(400, { error: { message: `${ACCESS} ${TO}` } }) })])
      lines.push(await sendAlertMail(raised(), { ...opts(), fetchFn: f }));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alert-mail-"));
    const r = await applyAlert(raised(), { dir, mail: () => sendAlertMail(raised(), { ...opts(), fetchFn: fakeFetch({}) }) });
    const all = [...lines, ...r.lines].join("\n");
    for (const secret of [REFRESH, ACCESS, CLIENT_SECRET, CLIENT_ID, TO]) expect(all).not.toContain(secret);
  });

  it("TC-D025-06 nothing is sent when no alert is raised", async () => {
    const calls: Call[] = [];
    const quiet = evaluateAlert([{ connector: "helm-drive", state: "ok", hoursLeft: 150 } as SignInStatus], { warnHours: 72, nowIso: "2026-12-10T18:30:00.000Z" });
    expect(await sendAlertMail(quiet, { ...opts(), fetchFn: fakeFetch({}, calls) })).toBe("");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "alert-mail-"));
    let mailed = false;
    const r = await applyAlert(quiet, { dir, mail: async () => { mailed = true; return "alert email sent"; } });
    expect(mailed).toBe(false);
    expect(r.exit).toBe(0);
    expect(calls).toHaveLength(0);
  });

  it("TC-D025-07 the runner sets CC_ALERT_MAIL_CONFIG when alert-mail.json exists", () => {
    const run = fs.readFileSync(path.resolve(import.meta.dirname, "..", "scripts", "run-reauth.ps1"), "utf8");
    expect(run).toMatch(/alert-mail\.json/);
    expect(run).toMatch(/if \(Test-Path \$mailConfig\) \{ \$env:CC_ALERT_MAIL_CONFIG = \$mailConfig \}/);
  });
});
