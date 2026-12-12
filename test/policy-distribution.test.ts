import {it,expect} from "vitest";
import {parsePluginCard} from "../src/adapters/claude.js";
import {loadRegistry} from "../src/core/registry.js";
import {resolveConnector} from "../src/core/runner.js";
import {Redactor} from "../src/core/redact.js";
import {registryFixture} from "./fixtures.js";
it("keeps card names and does not infer a connection from Active",()=>{
 expect(parsePluginCard("Example","Custom connector","Active")).toEqual({name:"Example",custom:true,connected:false,status:"Active; connection unverified"});
 expect(parsePluginCard("Example","Skill","Active")).toBeUndefined();
 expect(parsePluginCard("","Custom connector","Active")).toBeUndefined();
});
it("resolves the exact test name and four separate account keys with no usable default",async()=>{
 const reg=loadRegistry("registry/connectors.json");
 const c=reg.connectors.find(c=>c.id==="helm-policy")!;
 expect([c.tier,c.name,c.platforms]).toEqual(["test","HELM Policy Connector",["claude"]]);
 const {deps}=registryFixture(reg);
 const ids=Object.keys(c.byAccount!);
 expect(ids.length).toBe(4);
 const auth=new Set();
 const env={...deps.env,HELM_POLICY_TEST_MCP_URL:"https://example.invalid/mcp"};
 for(const id of ids){
  const rc=await resolveConnector(c,"claude",new Redactor(),{...deps,env},id);
  expect(rc.headerValue).toBeTruthy();
  expect(rc.url).toBe(env.HELM_POLICY_TEST_MCP_URL);
  auth.add(rc.headerValue);
 }
 expect(auth.size).toBe(4);
 await expect(resolveConnector(c,"claude",new Redactor(),{...deps,env:{HELM_POLICY_TEST_MCP_URL:env.HELM_POLICY_TEST_MCP_URL}},"other")).rejects.toThrow(/not set/);
 await expect(resolveConnector(c,"claude",new Redactor(),{...deps,env:{}},ids[0])).rejects.toThrow(/not set/);
});