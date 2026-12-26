import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { deleteCredential, getCredential, getTotp, listVaultLogins, signInStore, waitForCredential } from "../src/core/vaultClient.js";
import { METHOD_FIELD, METHOD_SOURCE_FIELD } from "../src/core/signInMethod.js";

let items:any[], calls:{url:string;method:string;body:any}[], failure:Response|null;
beforeEach(()=>{
 vi.stubEnv("HELM_ROLE","hub");
 vi.stubEnv("BW_SERVE_URL","http://vault.invalid");
 items=[];calls=[];failure=null;
 vi.stubGlobal("fetch",async(url:string,init:any)=>{
   const u=new URL(url),method=init.method;
   calls.push({url:u.pathname+u.search,method,body:init.body?JSON.parse(init.body):undefined});
   if(failure)return failure;
   let data:any;
   if(u.pathname==="/list/object/items")data={data:items};
   else if(u.pathname.startsWith("/object/totp/"))data={data:"123456"};
   else if(method==="GET")data=items.find(i=>u.pathname==="/object/item/"+i.id);
   return new Response(JSON.stringify({success:true,data}));
 });
});
afterEach(()=>{vi.unstubAllGlobals();vi.unstubAllEnvs();});

describe("vault client against a mocked local vault",()=>{
 it("reads, waits for and deletes credentials",async()=>{
   expect(await getCredential("a")).toBeUndefined();
   expect(await waitForCredential("a",0)).toBeUndefined();
   items=[{id:"1",name:"a",login:{username:"user@example.test",password:"fixture",uris:[{uri:""},{uri:"http://["},{uri:"claude.ai"},{uri:"https://claude.ai"}]},fields:[{name:"sign_in_method",value:" EMAIL "}]}];
   expect(await getCredential("a")).toEqual({username:"user@example.test",password:"fixture",signInMethod:" EMAIL "});
   expect(await waitForCredential("a",100,1)).toMatchObject({username:"user@example.test"});
   expect(await getTotp("a")).toBe("123456");
   expect(await getTotp("missing")).toBeUndefined();
   expect(await listVaultLogins("","claude.ai")).toEqual([]);
   expect(await listVaultLogins("user@example.test","claude.ai")).toEqual([{label:"a",method:"email"}]);
   expect(await deleteCredential("a")).toBe(true);
   expect(calls.at(-1)).toMatchObject({method:"DELETE",url:"/object/item/1?permanent=true"});
   expect(await deleteCredential("missing")).toBe(false);
 });
 it("refuses ambiguous labels and reports vault errors",async()=>{
   items=[{id:"1",name:"a"},{id:"2",name:"a"}];
   await expect(getCredential("a")).rejects.toThrow("ambiguous");
   await expect(getTotp("a")).rejects.toThrow("ambiguous");
   await expect(signInStore.writeEntryMethod("a","email","test")).rejects.toThrow("2 entries share");
   await expect(signInStore.writeEntryMethod("b","email","test")).rejects.toThrow("no entry");
   failure=new Response("bad",{status:500});
   await expect(getCredential("a")).rejects.toThrow("HTTP 500");
   failure=new Response(JSON.stringify({success:false,message:"locked"}));
   await expect(getCredential("a")).rejects.toThrow("locked");
 });
 it("preserves other fields when writing a sign-in method",async()=>{
   items=[{id:"1",name:"a",fields:[{name:"other",value:"keep"},{name:METHOD_FIELD,value:"google"},{name:METHOD_SOURCE_FIELD,value:"old"}]}];
   await signInStore.writeEntryMethod("a","email","test");
   expect(calls.at(-1)?.body.fields).toEqual([
     {name:"other",value:"keep"},
     {name:METHOD_FIELD,value:"email",type:0},
     {name:METHOD_SOURCE_FIELD,value:"test",type:0},
   ]);
 });
});
