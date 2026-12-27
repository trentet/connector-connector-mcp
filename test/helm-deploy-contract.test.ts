// @reqs REQ-D036
// trace: TC-DEP-01, TC-DEP-02, TC-D036-01, TC-D036-02
import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";

const path = resolve(process.cwd(), "helm-deploy.json");
const contract = (): Record<string, unknown> => {
  expect(existsSync(path)).toBe(true);
  return JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
};

describe("deployment contract", () => {
  it("TC-D036-01 TC-DEP-01 declares the standard deployment contract", () => {
    expect(contract()).toEqual({
      component: "connector-connector-mcp",
      kind: "helm-install",
      env: "production",
      destinations: { from: "placement" },
    });
  });

  it("TC-D036-02 TC-DEP-02 contains no fixed hosts or additional fields", () => {
    const c = contract();
    expect(Object.keys(c).sort()).toEqual(["component", "destinations", "env", "kind"]);
    expect(c.destinations).toEqual({ from: "placement" });
  });
});
