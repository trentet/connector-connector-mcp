// @reqs REQ-D026
import { describe, expect, it, vi, beforeEach } from "vitest";
import type { Page } from "patchright";
import type { ResolvedConnector } from "../src/adapters/types.js";
const m=vi.hoisted(()=>({ connect:vi.fn(),list:vi.fn(),close:vi.fn(),transport:vi.fn() }));
vi.mock("@modelcontextprotocol/sdk/client/index.js",()=>({Client:class{connect=m.connect;listTools=m.list;close=m.close;}}));
vi.mock("@modelcontextprotocol/sdk/client/streamableHttp.js",()=>({StreamableHTTPClientTransport:class{constructor(...args:unknown[]){m.transport(...args)}}}));
import { readLiveServerToolCatalog } from "../src/core/liveToolCatalog.js";
import { readChatGPTInstalledToolCatalog,inputContractCatalog } from "../src/adapters/chatgptCatalog.js";
const id="fixture_id", name="Fixture connector";
const tool={name:"fixture_tool",inputSchema:{type:"object",properties:{value:{type:"string"}},required:["value"]}};
const payload={id,actions:[{name:tool.name,title:"Fixture",description_model:"Fixture description",params:tool.inputSchema,return_type:{type:"object"}}]};
const c:ResolvedConnector={name,url:"https://fixture.invalid/mcp?key=fixture-query",headerValue:"fixture-specific-header",def:{id:"fixture",name,platforms:["chatgpt"],auth:{mode:"header",headerName:"x-api-key"}} as never};
beforeEach(()=>{vi.resetAllMocks();m.connect.mockResolvedValue(undefined);m.close.mockResolvedValue(undefined);m.list.mockResolvedValue({tools:[tool]})});
describe("REQ-D026 source catalog transport",()=>{
 it("TC-D026-06 uses the account-resolved endpoint and credential with bounded pagination",async()=>{
  m.list.mockResolvedValueOnce({tools:[tool],nextCursor:"next"}).mockResolvedValueOnce({tools:[{...tool,name:"second"}]});
  const r=await readLiveServerToolCatalog(c,"chatgpt");
  expect(r.tools.map(t=>t.name)).toEqual(["fixture_tool","second"]);
  expect(m.transport).toHaveBeenCalledWith(new URL(c.url),expect.objectContaining({requestInit:expect.objectContaining({headers:{"x-api-key":c.headerValue},redirect:"error"})}));
  expect(m.list).toHaveBeenLastCalledWith({cursor:"next"},{timeout:10000});
  expect(m.close).toHaveBeenCalledTimes(1);
 });
 it("TC-D026-07 refuses unauthorized or invalid endpoints without exposing credentials",async()=>{
  await expect(readLiveServerToolCatalog(c,"grok")).rejects.toThrow("not configured");
  await expect(readLiveServerToolCatalog({...c,def:{...c.def,auth:{mode:"oauth"}}},"chatgpt")).rejects.toThrow("OAuth");
  for(const url of ["http://fixture.invalid/mcp","https://name:secret@fixture.invalid/mcp","https://fixture.invalid/mcp#secret","broken fixture-url"]){
   await expect(readLiveServerToolCatalog({...c,url},"chatgpt")).rejects.toThrow("endpoint resolution failed");
  }
  await expect(readLiveServerToolCatalog({...c,headerValue:undefined},"chatgpt")).rejects.toThrow("endpoint resolution failed");
  expect(m.transport).not.toHaveBeenCalled();
  m.connect.mockRejectedValueOnce(Error("fixture secret"));
  await expect(readLiveServerToolCatalog(c,"chatgpt")).rejects.toThrow("MCP source catalog could not be verified");
  expect(m.close).toHaveBeenCalledTimes(1);
 });
});
function pageFixture(opts:{url?:string;afterUrl?:string;status?:number;counts?:number[];invalidJson?:boolean;badEndpoint?:boolean}={}){
 let url=opts.url??"https://chatgpt.com/settings/plugins-settings/plugin_"+id,i=0;
 const response={url:()=>opts.badEndpoint?"https://example.test/backend-api/aip/connectors/"+id:"https://chatgpt.com/backend-api/aip/connectors/"+id,request:()=>({method:()=>"GET"}),status:()=>opts.status??200,json:async()=>{if(opts.invalidJson)throw Error("not JSON");return payload}};
 const p={url:()=>url,getByRole:()=>({count:async()=>opts.counts?.[i++]??1,waitFor:async()=>{}}),waitForResponse:async(fn:any)=>{if(!fn(response))throw Error("no matching response");return response},reload:async()=>{url=opts.afterUrl??url}};
 return p as unknown as Page;
}
describe("REQ-D026 authenticated native catalog readback",()=>{
 it("TC-D026-08 accepts the exact authenticated connector GET and validated readback",async()=>{
  const r=await readChatGPTInstalledToolCatalog(pageFixture(),name,id);
  expect(r).toMatchObject({installationId:id,complete:true,tools:[{name:tool.name,inputSchema:tool.inputSchema}]});
  expect(inputContractCatalog(r).tools).toEqual([tool]);
 });
 it("TC-D026-09 rejects wrong detail, changed identity, unauthorized response and malformed input contracts",async()=>{
  for(const opts of [{url:"https://example.test/settings/plugins-settings/plugin_"+id},{counts:[2]},{afterUrl:"https://chatgpt.com/settings/plugins-settings/plugin_other"},{status:401},{counts:[1,0]},{invalidJson:true},{badEndpoint:true}]){
   await expect(readChatGPTInstalledToolCatalog(pageFixture(opts),name,id)).rejects.toThrow();
  }
  expect(()=>inputContractCatalog({complete:true,tools:[{name:"fixture"}]})).toThrow("invalid input");
  expect(()=>inputContractCatalog({complete:true,tools:[{name:"fixture",inputSchema:{type:"object",required:[1]}}]})).toThrow("invalid input");
 });
});
