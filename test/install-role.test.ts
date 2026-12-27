// @reqs REQ-D027, REQ-D037, REQ-D038
// One install, two roles chosen by a switch (helm-host-kit SI-44). Static checks: this container has no PowerShell, so
// the script's client branch is read, not run; the live run on a Windows host is the install's own verify.
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const contract = JSON.parse(readFileSync("helm-install.json", "utf8"));
const script = readFileSync("scripts/install-tasks.ps1", "utf8");

describe("REQ-D027 hub and client switch", () => {
  it("TC-D027-01 the contract names HELM_ROLE and a client that serves nothing, generates nothing and has its own verify", () => {
    expect(contract.roles.env_var).toBe("HELM_ROLE");
    const c = contract.roles.client;
    expect(c.serves).toBe(false);
    expect(c.generate).toEqual([]);
    expect(c.prerequisites).toEqual([]);
    // Revised by REQ-D038: a client is verified by its local health endpoint.
    expect(c.verify).toEqual(["node", "scripts/verify-client.mjs", "{env}"]);
    expect(c.tasks).toContain("-Role");
  });
  it("TC-D037-01 the client contract runs a local listener with the existing bearer token", () => {
    const c = contract.roles.client;
    expect(c.secrets).toEqual(["CC_MCP_BEARER_TOKEN"]);
    expect(c.generate).toEqual([]);
    expect(c.tasks).toEqual(["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "scripts/install-tasks.ps1", "-Environment", "{env}", "-Role", "{role}", "-Start"]);
  });
  it("TC-D027-02 the hub install is unchanged: its tasks name no role, so an older host kit installs it as before", () => {
    expect(contract.tasks).toEqual(["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", "scripts/install-tasks.ps1", "-Environment", "{env}", "-Start"]);
    expect(contract.secrets).toEqual(["CC_MCP_BEARER_TOKEN"]);
    expect(contract.prerequisites).toEqual(["cloudflared"]);
  });
  it("TC-D027-03 install-tasks.ps1 takes -Role hub|client, hub by default", () => {
    expect(script).toMatch(/\[ValidateSet\("hub", "client"\)\]\[string\]\$Role = "hub"/);
  });
  it("TC-D027-04 the client branch removes the server and tunnel tasks and returns before any is registered", () => {
    // Revised by REQ-D037: the client still removes its public tunnel and never registers one.
    const i = script.indexOf('if ($Role -eq "client")');
    const branch = script.slice(i, script.indexOf('foreach ($kind in $kinds)'));
    expect(i).toBeGreaterThan(0);
    expect(branch).toMatch(/Unregister-ScheduledTask -TaskName "\$prefix Tunnel" -Confirm:\$false/);
  });
  it("TC-D037-02 the client branch registers only the server task and removes the tunnel task", () => {
    expect(script).toMatch(/\$kinds = if \(\$Role -eq "client"\) \{ @\("Server"\) \} else \{ @\("Server", "Tunnel"\) \}/);
    expect(script).toMatch(/foreach \(\$kind in \$kinds\)/);
    expect(script).toMatch(/Enable-ScheduledTask/);
  });
});
