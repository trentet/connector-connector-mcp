import { generateKeyPairSync, sign, createPublicKey, verify } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { HostItem } from "../src/core/hostVault.js";

/** REQ-D033: a fake hub that checks each request's signature the way vault-mcp's POST /host/items does, and a bw serve that must never be called. */
const hostKeys = generateKeyPairSync("ed25519");
const authKeys = generateKeyPairSync("ed25519");
const allow = new Set(["Google Account (a@gmail.com)", "account-authorization/claude.ai", "sign-in-options/accounts.google.com"]);
const sigOf = (svc: string, acct: string, method: string, at: string) =>
  sign(null, Buffer.from(`account-authorization-v2|${svc}|${acct}|${method}|${at}`, "utf8"), authKeys.privateKey).toString("base64url");
const at = "2026-12-16T05:00:00Z";
const items: HostItem[] = [
  { label: "Google Account (a@gmail.com)", username: "a@gmail.com", password: "pw-a", totp: "123456", uris: ["https://accounts.google.com"], sign_in_method: "email", notes: null },
  { label: "account-authorization/claude.ai", username: "a@gmail.com", password: null, totp: null, uris: [], sign_in_method: null, notes: `service=claude.ai\nsign_in_method=google\nissued_at=${at}\nauth_sig=${sigOf("claude.ai", "a@gmail.com", "google", at)}` },
  { label: "sign-in-options/accounts.google.com", username: null, password: null, totp: null, uris: [], sign_in_method: null, notes: "site=accounts.google.com\noptions=email\ndetected_at=2026-12-16T05:00:00Z\nsource=detected" },
];
let hub: http.Server; let bw: http.Server; let bwHits = 0; const seen: { host: string; labels?: string[]; nonce: string }[] = [];
let hubStatus = 0;
let tmp = "";

beforeAll(async () => {
  hub = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      if (req.url === "/account-authorization/public-key") { res.setHeader("content-type", "text/plain"); return void res.end(authKeys.publicKey.export({ type: "spki", format: "pem" })); }
      if (req.url !== "/host/items" || req.method !== "POST") { res.statusCode = 404; return void res.end("{}"); }
      if (hubStatus) { res.statusCode = hubStatus; return void res.end(JSON.stringify({ error: "vault_error" })); }
      const raw = Buffer.concat(chunks);
      const sig = Buffer.from(String(req.headers["x-helm-host-sig"] ?? ""), "base64url");
      if (!verify(null, raw, createPublicKey(hostKeys.publicKey.export({ type: "spki", format: "pem" })), sig)) { res.statusCode = 403; return void res.end(JSON.stringify({ error: "bad_signature" })); }
      const body = JSON.parse(raw.toString("utf8")) as { host: string; ts: string; nonce: string; labels?: string[] };
      seen.push(body);
      if (body.host !== "win-test" || Math.abs(Date.now() - Date.parse(body.ts)) > 60_000) { res.statusCode = 403; return void res.end(JSON.stringify({ error: "stale" })); }
      if (body.labels?.some((l) => !allow.has(l))) { res.statusCode = 403; return void res.end(JSON.stringify({ error: "not_allowed" })); }
      const want = body.labels ?? [...allow];
      res.end(JSON.stringify({ host: body.host, items: items.filter((i) => want.includes(i.label)), missing: [] }));
    });
  });
  bw = http.createServer((_req, res) => { bwHits++; res.statusCode = 500; res.end("{}"); });
  await new Promise<void>((r) => hub.listen(0, "127.0.0.1", r));
  await new Promise<void>((r) => bw.listen(0, "127.0.0.1", r));
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cc-hostkey-"));
  fs.writeFileSync(path.join(tmp, "host.key"), hostKeys.privateKey.export({ type: "pkcs8", format: "pem" }));
});
afterAll(() => { hub?.close(); bw?.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

const ENV = ["HELM_ROLE", "VAULT_MCP_URL", "HELM_HOST_LABEL", "HELM_HOST_KEY_FILE", "BW_SERVE_URL"] as const;
function asClient() {
  process.env.HELM_ROLE = "client";
  process.env.VAULT_MCP_URL = `http://127.0.0.1:${(hub.address() as AddressInfo).port}`;
  process.env.HELM_HOST_LABEL = "win-test";
  process.env.HELM_HOST_KEY_FILE = path.join(tmp, "host.key");
  process.env.BW_SERVE_URL = `http://127.0.0.1:${(bw.address() as AddressInfo).port}`;
}
afterEach(() => { for (const k of ENV) delete process.env[k]; hubStatus = 0; });

describe("REQ-D033 a client reads the vault through the hub's signed host route", () => {
  it("TC-D033-01 each request is the exact body the hub checks, signed with this host's own key, with a fresh nonce", async () => {
    const { signedRequest } = await import("../src/core/hostVault.js");
    const pem = fs.readFileSync(path.join(tmp, "host.key"), "utf8");
    const a = signedRequest({ host: "win-test" }, pem, ["x"]);
    const b = signedRequest({ host: "win-test" }, pem);
    expect(verify(null, Buffer.from(a.body), hostKeys.publicKey, Buffer.from(a.sig, "base64url"))).toBe(true);
    const ja = JSON.parse(a.body); const jb = JSON.parse(b.body);
    expect(ja).toMatchObject({ host: "win-test", labels: ["x"] });
    expect(jb.labels).toBeUndefined();
    expect(ja.nonce).not.toBe(jb.nonce);
    expect(ja.nonce).toMatch(/^[A-Za-z0-9_-]{16,128}$/);
    expect(Math.abs(Date.now() - Date.parse(ja.ts))).toBeLessThan(5000);
    const rsa = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey.export({ type: "pkcs8", format: "pem" }) as string;
    expect(() => signedRequest({ host: "win-test" }, rsa)).toThrow(/Ed25519/);
  });

  it("TC-D033-02 in the client role the login, its code, the account's logins, the site record and the registry all come from the hub, and bw serve is never called", async () => {
    asClient();
    const v = await import("../src/core/vaultClient.js");
    const r = await import("../src/core/accountRegistry.js");
    expect(await v.getCredential("Google Account (a@gmail.com)")).toEqual({ username: "a@gmail.com", password: "pw-a", signInMethod: "email" });
    expect(await v.getTotp("Google Account (a@gmail.com)")).toBe("123456");
    expect(await v.listVaultLogins("A@gmail.com", "google.com")).toEqual([{ label: "Google Account (a@gmail.com)", method: "email" }]);
    const site = await v.signInStore.readSite("accounts.google.com");
    expect(site?.site).toBe("accounts.google.com");
    expect(await r.lookupAccount("claude.ai")).toEqual({ status: "authorized", service: "claude.ai", account: "a@gmail.com", signInMethod: "google" });
    expect(bwHits).toBe(0);
    expect(seen.every((s) => s.host === "win-test")).toBe(true);
  });

  it("TC-D033-03 a client never writes the vault: every write is refused before any request is sent", async () => {
    asClient();
    const v = await import("../src/core/vaultClient.js");
    const before = seen.length;
    await expect(v.deleteCredential("Google Account (a@gmail.com)")).rejects.toThrow(/does not write the vault/);
    await expect(v.signInStore.writeSite({ site: "x.com", options: ["email"], detectedAt: at, source: "detected" })).rejects.toThrow(/does not write the vault/);
    await expect(v.signInStore.writeEntryMethod("Google Account (a@gmail.com)", "email", "auto")).rejects.toThrow(/does not write the vault/);
    expect(seen.length).toBe(before);
    expect(bwHits).toBe(0);
  });

  it("TC-D033-04 a label outside this host's list reads as absent, a hub error is raised, and a missing setting names itself", async () => {
    asClient();
    const v = await import("../src/core/vaultClient.js");
    const h = await import("../src/core/hostVault.js");
    expect(await v.getCredential("Some Other Login")).toBeUndefined();
    expect(await v.getTotp("Some Other Login")).toBeUndefined();
    hubStatus = 502;
    await expect(v.getCredential("Google Account (a@gmail.com)")).rejects.toThrow(/HTTP 502/);
    hubStatus = 0;
    expect(() => h.hostVaultConfig({ HELM_ROLE: "client", VAULT_MCP_URL: "http://evil.example", HELM_HOST_LABEL: "win-test", HELM_HOST_KEY_FILE: "k" })).toThrow(/VAULT_MCP_URL/);
    expect(() => h.hostVaultConfig({ HELM_ROLE: "client", VAULT_MCP_URL: "https://vault.example", HELM_HOST_LABEL: "", HELM_HOST_KEY_FILE: "k" })).toThrow(/HELM_HOST_LABEL/);
    expect(() => h.hostVaultConfig({ HELM_ROLE: "client", VAULT_MCP_URL: "https://vault.example", HELM_HOST_LABEL: "win-test" })).toThrow(/HELM_HOST_KEY_FILE/);
    expect(h.hostVaultConfig({ VAULT_MCP_URL: "https://vault.example/", HELM_HOST_LABEL: "WIN-TEST", HELM_HOST_KEY_FILE: "k" })).toEqual({ url: "https://vault.example", host: "win-test", keyFile: "k" });
    expect(bwHits).toBe(0);
  });

  it("TC-D033-05 the hub role is unchanged: with HELM_ROLE unset or hub the reads go to bw serve, not the host route", async () => {
    const h = await import("../src/core/hostVault.js");
    expect(h.isClient({})).toBe(false);
    expect(h.isClient({ HELM_ROLE: "hub" })).toBe(false);
    expect(h.isClient({ HELM_ROLE: " Client " })).toBe(true);
    process.env.BW_SERVE_URL = `http://127.0.0.1:${(bw.address() as AddressInfo).port}`;
    const v = await import("../src/core/vaultClient.js");
    const before = seen.length;
    await expect(v.getCredential("Google Account (a@gmail.com)")).rejects.toThrow(/bw serve error/);
    expect(bwHits).toBeGreaterThan(0);
    expect(seen.length).toBe(before);
    bwHits = 0;
  });
});
