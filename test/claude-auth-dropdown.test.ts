// @reqs REQ-D024
import { describe, expect, it, vi } from "vitest";
import { configureClaudeAuthDropdown } from "../src/adapters/claude-auth-dropdown.js";
import type { ResolvedConnector } from "../src/adapters/types.js";
vi.mock("../src/browser/dom.js", () => ({
  sleep: async () => {},
  domFill: async (l: Fake, value: string) => { l.value = value; l.fills.push(value); },
}));
class Fake {
  value = "";
  fills: string[] = [];
  constructor(public label = "", public children: Fake[] = [], public onClick: () => void = () => {}, public visible = true){}
  async count(){return this.children.length || (this.label ? 1 : 0)}
  nth(i: number){return this.children[i]}
  async isVisible(){return this.visible}
  async innerText(){return this.label}
  async click(){this.onClick()}
  async inputValue(){return this.value}
}
function fixture({legacy=false,duplicate=false,missingHeader=false,missingField=false,wrongReadback=false,duplicateMethod=false}={}) {
  let method = "Detect when connecting", send = "Authorization: Bearer", menu = "";
  const key=new Fake("Paste your API key");
  const methods=[
    ["API key Claude sends your key with every request.","API key"],
    ["No sign-in For servers that work without an account or key.","No sign-in"],
    ["OAuth You sign in to the service with your own account.","OAuth"]
  ];
  const dialog={locator:(sel: string)=>{
    if(sel.includes("input")) return missingField?new Fake():key;
    if(legacy)return new Fake();
    const nodes=[new Fake(method,[],()=>{menu="method"})];
    if(duplicate)nodes.push(new Fake(method));
    if(method==="API key")nodes.push(new Fake(send,[],()=>{menu="send"}));
    return new Fake("",nodes);
  }};
  const page={locator:()=>{
    if(menu==="method"){
      const nodes=methods.map(([label,next])=>new Fake(label,[],()=>{method=wrongReadback?"Unknown":next;menu=""}));
      if(duplicateMethod)nodes.push(new Fake(methods[0][0]));
      return new Fake("",nodes);
    }
    if(menu==="send")return new Fake("",["Authorization: Bearer","x-api-key","api-key","x-api-token","x-auth-token"].filter(x=>!missingHeader||x!=="x-api-key").map(x=>new Fake(x,[],()=>{send=x;menu=""})));
    return new Fake();
  }};
  const config=(mode:"header"|"none"|"oauth",headerName="x-api-key",headerValue="fixture-only-key")=>
    ({def:{auth:{mode,headerName}},headerValue} as ResolvedConnector);
  return {key, config, run:(mode:"header"|"none"|"oauth"="header",name="x-api-key",value="fixture-only-key")=>configureClaudeAuthDropdown(page as never,dialog as never,config(mode,name,value)),get send(){return send},get method(){return method}};
}
describe("Claude changed sign-in dropdown, observed account-four 2026-12-14",()=>{
  it("TC-D024-17 selects API key, exact x-api-key, verifies both and fills only once",async()=>{
    const f=fixture(); expect(await f.run()).toBe(true);expect(f.method).toBe("API key");expect(f.send).toBe("x-api-key");expect(f.key.fills).toEqual(["fixture-only-key"]);
  });
  it("selects explicit OAuth without key",async()=>{const f=fixture();expect(await f.run("oauth")).toBe(true);expect(f.method).toBe("OAuth");expect(f.key.fills).toEqual([])});
  it("selects explicit No sign-in without key",async()=>{const f=fixture();expect(await f.run("none")).toBe(true);expect(f.method).toBe("No sign-in");expect(f.key.fills).toEqual([])});
  it("leaves actual legacy flow intact",async()=>{expect(await fixture({legacy:true}).run()).toBe(false)});
  it("TC-D024-19 rejects ambiguous dropdown before filling",async()=>{const f=fixture({duplicate:true});await expect(f.run()).rejects.toThrow(/ambiguous/);expect(f.key.fills).toEqual([])});
  it("rejects ambiguous method before filling",async()=>{const f=fixture({duplicateMethod:true});await expect(f.run()).rejects.toThrow(/ambiguous/);expect(f.key.fills).toEqual([])});
  it("TC-D024-18 rejects missing header option without falling back to Bearer",async()=>{const f=fixture({missingHeader:true});await expect(f.run()).rejects.toThrow(/header option/);expect(f.key.fills).toEqual([])});
  it("rejects unverified header name",async()=>{const f=fixture();await expect(f.run("header","Authorization")).rejects.toThrow(/mapping/);expect(f.key.fills).toEqual([])});
  it("rejects missing key value",async()=>{const f=fixture();await expect(f.run("header","x-api-key","")).rejects.toThrow(/mapping/);expect(f.key.fills).toEqual([])});
  it("rejects missing key control after verified method",async()=>{const f=fixture({missingField:true});await expect(f.run()).rejects.toThrow(/key field/);expect(f.key.fills).toEqual([])});
  it("requires method readback",async()=>{const f=fixture({wrongReadback:true});await expect(f.run()).rejects.toThrow(/not verified/);expect(f.key.fills).toEqual([])});
});
