// @reqs REQ-D018 REQ-U027
import os from "node:os";
import { afterEach, describe, expect, it, vi } from "vitest";
import { isLocalSshTarget, transportFor, LocalTransport, SshTransport, GateTransport, type LocalHostIdentity } from "../src/core/transport.js";
import type { GoogleOAuthDef } from "../src/core/types.js";

const own: LocalHostIdentity = { platform: "win32", username: "Operator", addresses: ["192.0.2.10"] };
const base: GoogleOAuthDef = {
  secretsDir: "C:\\Users\\Operator\\HELM\\production\\secrets",
  scopes: [],
  account: { vaultLabel: "fixture" },
  host: { ssh: "operator@192.0.2.10", keyFile: "missing-fixture", os: "windows" },
};
const withHost = (over: Partial<NonNullable<GoogleOAuthDef["host"]>>): GoogleOAuthDef => ({ ...base, host: { ...base.host!, ...over } });
afterEach(() => vi.restoreAllMocks());
describe("co-resident renewal transport", () => {
  it("TC-D018-07 verified local Windows identity uses LocalTransport without an SSH key", () => {
    expect(isLocalSshTarget(base, own)).toBe(true);
    vi.spyOn(os, "platform").mockReturnValue("win32");
    vi.spyOn(os, "userInfo").mockReturnValue({ username: own.username, uid: -1, gid: -1, shell: null, homedir: "C:\\Users\\Operator" });
    vi.spyOn(os, "networkInterfaces").mockReturnValue({ fixture: [{ address: "192.0.2.10", netmask: "255.255.255.0", family: "IPv4", mac: "00:00:00:00:00:00", internal: false, cidr: "192.0.2.10/24" }] });
    expect(transportFor(base)).toBeInstanceOf(LocalTransport);
    expect(transportFor(withHost({ ssh: "other@192.0.2.10" }))).toBeInstanceOf(SshTransport);
    expect(transportFor(withHost({ ssh: "operator@192.0.2.11" }))).toBeInstanceOf(SshTransport);
  });
  it("TC-D018-08 gates, remote targets, ambiguous paths and nonstandard ports stay on their configured transport", () => {
    for (const over of [{ transport: "gate" as const }, { port: 2222 }, { ssh: "operator@some-host" }, { ssh: "another@192.0.2.10" }, { ssh: "operator@192.0.2.11" }, { os: "posix" as const }]) {
      expect(isLocalSshTarget(withHost(over), own)).toBe(false);
    }
    for (const secretsDir of ["%LOCALAPPDATA%\\HELM", "\\\\server\\share", "relative\\secrets"]) expect(isLocalSshTarget({ ...base, secretsDir }, own)).toBe(false);
    expect(transportFor({ ...base, host: undefined })).toBeInstanceOf(LocalTransport);
    expect(transportFor(withHost({ ssh: "operator@invalid.example" }))).toBeInstanceOf(SshTransport);
    expect(transportFor({ ...withHost({ transport: "gate", credentialsFile: "/fixture/credentials.json" }), secretsDir: "/var/lib/fixture" })).toBeInstanceOf(GateTransport);
  });
  it("TC-D018-09 POSIX user and absolute path are exact; identity discovery failure preserves SSH", () => {
    const posix: LocalHostIdentity = { platform: "linux", username: "operator", addresses: ["192.0.2.10"] };
    const d = { ...withHost({ os: "posix" }), secretsDir: "/var/lib/helm/secrets" };
    expect(isLocalSshTarget(d, posix)).toBe(true);
    expect(isLocalSshTarget({ ...d, host: { ...d.host!, ssh: "Operator@192.0.2.10" } }, posix)).toBe(false);
    expect(isLocalSshTarget({ ...d, secretsDir: "relative" }, posix)).toBe(false);
    vi.spyOn(os, "userInfo").mockImplementation(() => { throw Error("fixture identity unavailable"); });
    expect(isLocalSshTarget(base)).toBe(false);
    expect(transportFor(base)).toBeInstanceOf(SshTransport);
  });
});
