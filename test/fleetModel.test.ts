import { describe, it, expect } from "vitest";
import { createHash } from "node:crypto";
import { FLEET_MODEL_INSTRUCTIONS, FLEET_MODEL_INSTRUCTIONS_SHA256 } from "../src/fleetModel.js";

describe("FMI-01: canonical HELM fleet model MCP instructions", () => {
  it("matches pinned SHA-256 from helm-host-kit and includes owner quotes", () => {
    expect(FLEET_MODEL_INSTRUCTIONS).toContain("fleet_list_targets");
    expect(FLEET_MODEL_INSTRUCTIONS).toContain("fleet_list_installed");
    expect(FLEET_MODEL_INSTRUCTIONS).toContain("It is impossible to install a connector without making it both a hub and a client");
    expect(FLEET_MODEL_INSTRUCTIONS).toContain("only one host for one connector");
    const actual = createHash("sha256").update(FLEET_MODEL_INSTRUCTIONS, "utf8").digest("hex");
    expect(actual).toBe(FLEET_MODEL_INSTRUCTIONS_SHA256);
    expect(actual).toBe("486e0ac3642148e2c5258f183c6a2058464e56437758dff1bac8b27988adf57a");
  });
});
