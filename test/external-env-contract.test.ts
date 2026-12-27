// @reqs REQ-D035
// trace: TC-EXT-01, TC-EXT-02, TC-D035-01, TC-D035-02
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

type Contract = {
  external_env?: string[];
  secrets?: string[];
  settings?: Record<string, unknown>;
  host_settings?: string[];
  roles?: { env_var?: string };
};

const expected: Record<string, string[]> = {
  "helm-install.json": [
    "CC_CHROME_PROFILE"
  ]
};

describe("SI-45 external_env contract", () => {
  for (const [file, keys] of Object.entries(expected)) {
    const contract = (): Contract => JSON.parse(readFileSync(resolve(process.cwd(), file), "utf8")) as Contract;

    it(`TC-D035-01 TC-EXT-01 ${file} declares the externally written keys`, () => {
      expect(contract().external_env).toEqual(keys);
    });

    it(`TC-D035-02 TC-EXT-02 ${file} declares valid, unique keys that do not overlap managed keys`, () => {
      const c = contract();
      expect(Array.isArray(c.external_env)).toBe(true);
      const actual = c.external_env ?? [];
      expect(new Set(actual).size).toBe(actual.length);
      const managed = [
        ...(c.secrets ?? []),
        ...Object.keys(c.settings ?? {}),
        ...(c.host_settings ?? []),
        ...(c.roles?.env_var ? [c.roles.env_var] : []),
      ];
      for (const k of actual) {
        expect(k).toMatch(/^[A-Za-z_][A-Za-z0-9_]*$/);
        expect(managed).not.toContain(k);
      }
    });
  }
});
