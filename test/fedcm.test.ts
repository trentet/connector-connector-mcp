// @reqs ACCT-C01 ACCT-C06
import { describe, expect, it } from "vitest";
import { googleAccountIndex } from "../src/browser/fedcm.js";

const a = { email: "operator@example.test", idpConfigUrl: "https://accounts.google.com/gsi/fedcm.json", idpLoginUrl: "https://accounts.google.com/signin" };
describe("native FedCM account chooser", () => {
  it("selects only the sole exact Google account", () => expect(googleAccountIndex([a], "OPERATOR@example.test")).toBe(0));
  it("refuses a different or unspecified identity", () => {
    expect(googleAccountIndex([a], "other@example.test")).toBe(-1);
    expect(googleAccountIndex([a], undefined)).toBe(-1);
  });
  it("refuses multiple or missing accounts", () => {
    expect(googleAccountIndex([a, {...a, email:"other@example.test"}], a.email)).toBe(-1);
    expect(googleAccountIndex([], a.email)).toBe(-1);
  });
  it("refuses non-Google and unsecured providers", () => {
    expect(googleAccountIndex([{...a,idpConfigUrl:"https://accounts.google.com.evil.test/config"}], a.email)).toBe(-1);
    expect(googleAccountIndex([{...a,idpLoginUrl:"http://accounts.google.com/signin"}], a.email)).toBe(-1);
  });
});