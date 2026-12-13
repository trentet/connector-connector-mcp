// @reqs REQ-D025
import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { expandPath, resolve } from "../src/core/secrets.js";
import { expandEnv } from "../src/core/transport.js";
import { findDriveRoot } from "../src/core/driveRoot.js";
import { Redactor } from "../src/core/redact.js";

const INFO = "%HELM_GDRIVE%/HELM/DEV-PROJECTS/Connectors/HELM Drive MCP Connector/Repos/helm-drive-mcp/connector-info.txt";
const reg = JSON.parse(fs.readFileSync(new URL("../registry/connectors.json", import.meta.url), "utf8"));
const accounts = fs.readFileSync(new URL("../registry/accounts.json", import.meta.url), "utf8");
const selftest = fs.readFileSync(new URL("../registry/selftest.json", import.meta.url), "utf8");

describe("REQ-D025 the HELM Drive is found on whichever host runs cc", () => {
  it("TC-D025-01 expands HELM_GDRIVE from the environment first", () => {
    const looked: string[] = [];
    expect(expandPath(INFO, { HELM_GDRIVE: "E:\\Drive" }, (p) => { looked.push(p); return true; })).toBe(
      "E:/Drive/HELM/DEV-PROJECTS/Connectors/HELM Drive MCP Connector/Repos/helm-drive-mcp/connector-info.txt");
    expect(looked).toEqual([]);
  });

  it("TC-D025-02 finds G:/My Drive when D:/GDrive has no HELM folder", () => {
    const has = (p: string) => p === "G:/My Drive/HELM";
    expect(findDriveRoot(has)).toBe("G:/My Drive");
    expect(expandPath(INFO, {}, has).startsWith("G:/My Drive/HELM/DEV-PROJECTS/")).toBe(true);
    expect(expandEnv("%HELM_GDRIVE%\\HELM\\LOADERS\\x", {}, has)).toBe("G:/My Drive\\HELM\\LOADERS\\x");
    expect(findDriveRoot((p) => p === "D:/GDrive/HELM" || p === "G:/My Drive/HELM")).toBe("D:/GDrive");
  });

  it("TC-D025-03 refuses an unresolved HELM_GDRIVE and reads nothing", async () => {
    const read: string[] = [];
    const deps = { env: {}, readFile: (p: string) => { read.push(p); return undefined; }, vault: async () => undefined };
    // a machine with no Drive folder: neither candidate exists in this test's environment unless the real host has one
    if (findDriveRoot() === undefined) {
      await expect(resolve({ type: "fileRegex", path: INFO, pattern: "x" }, new Redactor(), deps as never)).rejects.toThrow(/HELM_GDRIVE.*D:\/GDrive\/HELM or G:\/My Drive\/HELM/);
      expect(read).toEqual([]);
    }
    expect(() => expandPath(INFO, {}, () => false)).toThrow(/HELM_GDRIVE.*D:\/GDrive\/HELM or G:\/My Drive\/HELM/);
    expect(expandEnv("%HELM_GDRIVE%/x", {}, () => false)).toBe("%HELM_GDRIVE%/x");
  });

  it("TC-D025-04 no registry or account path names a drive letter for the HELM Drive", () => {
    for (const [name, text] of [["connectors.json", JSON.stringify(reg)], ["accounts.json", accounts], ["selftest.json", selftest]] as const) {
      expect(text, name).not.toMatch(/[A-Za-z]:[\\/]+(GDrive|My Drive)/i);
    }
    expect(JSON.stringify(reg)).toContain("%HELM_GDRIVE%/HELM/DEV-PROJECTS/");
  });

  it("TC-D025-05 the thread monitor reads its server's own token file", () => {
    const tm = reg.connectors.find((c: { id: string }) => c.id === "helm-thread-monitor");
    const want = "%LOCALAPPDATA%/HELM/helm-thread-monitor/production/secrets/connector.token";
    expect(tm.auth.headerValue).toMatchObject({ type: "fileRegex", path: want });
    for (const pf of ["chatgpt", "grok"]) expect(tm.urlByPlatform[pf].variables.bearerToken).toMatchObject({ type: "fileRegex", path: want });
    const re = new RegExp(tm.auth.headerValue.pattern);
    const sample = "0123456789abcdef".repeat(4); // 64 hex characters, shape only, not a real token
    expect(re.exec(sample)?.[0]).toBe(sample);
    expect(JSON.stringify(tm)).not.toContain("THREAD_MONITOR_TOKEN");
  });
});
