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
const ids=["trenterrolthomas","trentfromrid","ulostthegamers","gorgaroth23"];
const label=(id:string)=>"helm-policy/test/HELM_POLICY_TEST_KEY_"+id.toUpperCase();
const url="https://policy-test.trentt.me/mcp";
it("resolves the provisioned test URL and exact four independent Vault labels, never a default",async()=>{
 const reg=loadRegistry("registry/connectors.json");
 const c=reg.connectors.find(c=>c.id==="helm-policy")!;
 expect([c.tier,c.name,c.platforms]).toEqual(["test","HELM Policy Connector",["claude"]]);
 expect(Object.keys(c.byAccount!)).toEqual(ids);
 expect(c.url).toEqual({type:"literal",value:url});
 const {deps}=registryFixture(reg);
 const seen:string[]=[];
 const values=new Map(ids.map((id,i)=>[label(id),"fixture-key-"+i]));
 const source={...deps,env:{},vault:async (name:string)=>{seen.push(name);return values.has(name)?{password:values.get(name)}:undefined;}};
 const auth=new Set();
 for(const id of ids){
  expect(c.byAccount![id].headerValue).toEqual({type:"vault",label:label(id),field:"password"});
  const rc=await resolveConnector(c,"claude",new Redactor(),source,id);
  expect(rc.headerValue).toBe(values.get(label(id)));
  expect(rc.url).toBe(url);
  auth.add(rc.headerValue);
 }
 expect(seen).toEqual(ids.map(label));
 expect(auth.size).toBe(4);
 await expect(resolveConnector(c,"claude",new Redactor(),source,"other")).rejects.toThrow(/not set/);
 expect(seen).toEqual(ids.map(label));
});
it("refuses missing matched account key without consulting another slot",async()=>{
 const reg=loadRegistry("registry/connectors.json");
 const c=reg.connectors.find(c=>c.id==="helm-policy")!;
 const {deps}=registryFixture(reg);
 const seen:string[]=[];
 const source={...deps,env:{},vault:async (name:string)=>{seen.push(name);return undefined;}};
 await expect(resolveConnector(c,"claude",new Redactor(),source,ids[1])).rejects.toThrow(/not found/);
 expect(seen).toEqual([label(ids[1])]);
});
