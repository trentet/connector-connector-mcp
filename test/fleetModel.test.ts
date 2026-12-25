import { describe, it, expect } from "vitest";
import { createHash } from "node:crypto";
import { FLEET_MODEL_INSTRUCTIONS, FLEET_MODEL_INSTRUCTIONS_SHA256 } from "../src/fleetModel.js";

describe("FMI-01: canonical HELM fleet model MCP instructions", () => {
  it("matches pinned SHA-256 from helm-host-kit and includes owner quotes", () => {
    expect(FLEET_MODEL_INSTRUCTIONS).toContain("live HELM fleet inventory");
    expect(FLEET_MODEL_INSTRUCTIONS).toContain("hub+client");
    expect(FLEET_MODEL_INSTRUCTIONS).toContain("It is impossible to install a connector without making it both a hub and a client");
    expect(FLEET_MODEL_INSTRUCTIONS).toContain("only one host for one connector");
    const actual = createHash("sha256").update(FLEET_MODEL_INSTRUCTIONS, "utf8").digest("hex");
    expect(actual).toBe(FLEET_MODEL_INSTRUCTIONS_SHA256);
    expect(actual).toBe("95da481aafc38fc04fe47e3d4cd84d850e6a49b40a24e4d3b7a217bc680c4899");
  });
});

it('FLEET_MODEL_INSTRUCTIONS is connector-independent (2026-11-28)', () => {
  expect(FLEET_MODEL_INSTRUCTIONS).not.toMatch(/fleet[-_ ]connect/i);
  expect(FLEET_MODEL_INSTRUCTIONS).not.toMatch(/fleet_list_targets|fleet_list_installed/i);
  expect(FLEET_MODEL_INSTRUCTIONS).toMatch(/live HELM fleet inventory/);
  expect(FLEET_MODEL_INSTRUCTIONS).toMatch(/hub\+client/);
});
