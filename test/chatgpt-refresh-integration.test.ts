// @reqs REQ-D026
import { describe, expect, it, vi, beforeEach } from "vitest";
import type { AdapterContext, ResolvedConnector } from "../src/adapters/types.js";
const mocks = vi.hoisted(() => ({
  read: vi.fn(), source: vi.fn(), platform: vi.fn(), refresh: vi.fn(), registry: vi.fn(), assert: vi.fn(),
}));
vi.mock("../src/browser/identity.js", () => ({ readPlatformAccount: mocks.read }));
vi.mock("../src/core/accountChoice.js", () => ({
  registryIdentity: mocks.registry, expectedIdentity: (a: any) => ({ email: a.email }),
  assertSameIdentity: mocks.assert,
}));
vi.mock("../src/core/liveToolCatalog.js", () => ({readLiveServerToolCatalog: mocks.source}));
vi.mock("../src/adapters/chatgptCatalog.js", async (original) => ({
  ...await original<typeof import("../src/adapters/chatgptCatalog.js")>(), readChatGPTInstalledToolCatalog: mocks.platform,
}));
vi.mock("../src/adapters/chatgptRefresh.js", () => ({ refreshPluginUI: mocks.refresh }));
vi.mock("../src/browser/dom.js", () => ({ sleep: async () => {} }));
import { chatgptAdapter } from "../src/adapters/chatgpt.js";
const email = "fixture@example.test", name = "Fixture connector", id = "fixture_id";
const catalog = (required: string[] = ["value"], installationId?: string) => ({
  complete: true, installationId, tools: [{ name: "fixture_tool", inputSchema: { type:"object", properties:{ value:{type:"string"} }, required } }],
});
const connector: ResolvedConnector = {name, url:"https://fixture.invalid/mcp", headerValue:"fixture-only",def:{id:"fixture",name,platforms:["chatgpt"],auth:{mode:"header",headerName:"x-api-key"}} as never};
function fixture(opts: {links?: string[]; count?:number; badConnection?: boolean; redirect?:boolean;missingAccount?:boolean}={}) {
  let url="https://chatgpt.com/", closed=0;
  const detail="https://chatgpt.com/settings/plugins-settings/plugin_"+id;
  const page = {
    url:()=>url,
    goto:vi.fn(async (next:string)=>{url=opts.redirect?"https://example.test/":next;}),
    evaluate:async()=> "Plugins settings",
    locator:()=>({evaluateAll:async(fn:any,target:string)=>fn((opts.links??[detail]).map(href=>({innerText:name,href})),target)}),
    getByRole:()=>({waitFor:async()=>{},count:async()=>opts.count??1}),
    waitForFunction:async()=>{if(opts.badConnection)throw Error("not connected");},
    screenshot:async()=>{},
  };
  const session={page,context:{newPage:async()=>({close:async()=>{closed++;}})},artifactsDir:".",};
  const ctx:AdapterContext={platform:"chatgpt",account:opts.missingAccount?undefined:{id:"fixture",email,platforms:["chatgpt"]},redact:x=>x,session:async()=>session as never};
  return {ctx,page,closed:()=>closed};
}
beforeEach(()=>{
  vi.resetAllMocks();
  mocks.registry.mockResolvedValue({email,provider:"google"});
  mocks.read.mockResolvedValue({email,provider:"google"});
  mocks.assert.mockImplementation((_p,expected,seen)=>{if(expected.email!==seen.email||expected.provider!==seen.provider)throw Error("ACCOUNT_NOT_AUTHORIZED");});
  mocks.source.mockResolvedValue(catalog());
  mocks.platform.mockResolvedValue(catalog(["value"],id));
  mocks.refresh.mockResolvedValue({clicked:true,reviewRequired:false});
});
describe("REQ-D026 ChatGPT adapter integration",()=>{
  it("TC-D026-01 verifies exact named account and leaves matching installation unchanged",async()=>{
    const f=fixture(),r=await chatgptAdapter().update(f.ctx,connector);
    expect(r.status).toBe("ok");expect(r.detail).toContain("already match");
    expect(mocks.source).toHaveBeenCalledWith(connector,"chatgpt");
    expect(mocks.refresh).not.toHaveBeenCalled();expect(f.closed()).toBeGreaterThan(1);
  });
  it("TC-D026-02 refreshes only stale input contracts and reads both catalogs back",async()=>{
    mocks.platform.mockResolvedValueOnce(catalog([],id)).mockResolvedValueOnce(catalog(["value"],id));
    const f=fixture(),r=await chatgptAdapter().update(f.ctx,connector);
    expect(r.status).toBe("ok");expect(r.detail).toContain("Native Refresh completed");
    expect(mocks.source).toHaveBeenCalledTimes(2);expect(mocks.platform).toHaveBeenCalledTimes(2);
    expect(mocks.refresh).toHaveBeenCalledTimes(1);
  });
  it("TC-D026-03 refuses missing or mismatched identity before navigation or refresh",async()=>{
    const a=chatgptAdapter(),f=fixture();
    mocks.read.mockResolvedValueOnce({email,provider:"email"});
    await expect(a.update(f.ctx,connector)).rejects.toThrow("ACCOUNT_NOT_AUTHORIZED");
    expect(f.page.goto).not.toHaveBeenCalled();expect(mocks.source).not.toHaveBeenCalled();
    expect((await a.update(fixture({missingAccount:true}).ctx,connector)).status).toBe("error");
  });
  it("TC-D026-04 refuses ambiguous, cross-origin, or disconnected detail pages",async()=>{
    const a=chatgptAdapter();
    await expect(a.update(fixture({links:[]}).ctx,connector)).rejects.toThrow("uniquely identified");
    await expect(a.update(fixture({links:["https://example.test/settings/plugins-settings/plugin_x"]}).ctx,connector)).rejects.toThrow("Unexpected");
    await expect(a.update(fixture({badConnection:true}).ctx,connector)).rejects.toThrow("Connected on");
    await expect(a.update(fixture({count:2}).ctx,connector)).rejects.toThrow("heading differs");
    await expect(a.update(fixture({redirect:true}).ctx,connector)).rejects.toThrow("authenticated");
    expect(mocks.refresh).not.toHaveBeenCalled();
  });
  it("TC-D026-05 refuses review, mismatched installation and unsuccessful readback",async()=>{
    const a=chatgptAdapter(),f=fixture();
    mocks.platform.mockResolvedValue(catalog([],id));
    mocks.refresh.mockResolvedValueOnce({clicked:true,reviewRequired:true});
    expect((await a.update(f.ctx,connector)).status).toBe("error");
    mocks.refresh.mockResolvedValue({clicked:true,reviewRequired:false});
    expect((await a.update(f.ctx,connector)).status).toBe("error");
    mocks.platform.mockResolvedValue(catalog([],"other"));
    expect((await a.update(f.ctx,connector)).status).toBe("error");
  });
});
