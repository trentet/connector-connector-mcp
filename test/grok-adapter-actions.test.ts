import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/browser/dom.js",async orig=>({...(await orig<any>()),sleep:async()=>{}}));
vi.mock("../src/browser/chrome.js",async orig=>({
 ...(await orig<any>()),
 guarded:async(_s:any,_label:string,_redact:any,fn:any)=>fn(),
}));
import { grokAdapter } from "../src/adapters/grok.js";

let names:string[], clicks:string[], confirmation:string|null, disabled:boolean, effective:boolean, interstitial:boolean;
let ctx:any;
const c:any={name:"Demo",url:"https://example.test/mcp"};

beforeEach(()=>{
 names=["Existing"];clicks=[];confirmation=null;disabled=false;effective=true;interstitial=false;
 const loc=(kind:string,name:string):any=>{
   const o:any={
     first:()=>o,last:()=>o,filter:()=>o,
     getByRole:(r:string,opt?:any)=>loc(r,String(opt?.name??"")),
     getByText:(t:any)=>loc("text",String(t)),
     locator:(q:string)=>loc("locator",q),
     count:async()=>{
       if(kind==="alertdialog")return confirmation===null?0:1;
       if(name.includes("meet your bot"))return interstitial?1:0;
       if(name.includes("reject all"))return 1;
       return 0;
     },
     isVisible:async()=>interstitial,
     isDisabled:async()=>disabled,
     innerText:async()=>confirmation??"",
     waitFor:async()=>{},
     pressSequentially:async(v:string)=>{clicks.push("type "+v);},
     click:async()=>{
       clicks.push(kind+" "+name);
       if(name.includes("add connector")&&effective)names.push(c.name);
       if(name.includes("disconnect")&&effective)names=names.filter(n=>n!==c.name);
     },
   };
   return o;
 };
 const page:any={
   goto:async()=>{},
   url:()=>"https://grok.com/connectors",
   keyboard:{press:async()=>{if(!disabled)interstitial=false;}},
   locator:(q:string,opt?:any)=>loc("locator",q+(opt?.hasText?" "+String(opt.hasText):"")),
   getByRole:(r:string,opt?:any)=>loc(r,String(opt?.name??"")),
   evaluate:async(fn:any,arg:any)=>{
     const buttons=names.map(n=>{
       const wrap:any={innerText:n+"\nAdded",parentElement:null,querySelectorAll:()=>[b]};
       const b:any={innerText:n,parentElement:wrap};
       return b;
     });
     vi.stubGlobal("document",{querySelectorAll:(q:string)=>q==="button"?[{innerText:""},...buttons]:[{innerText:"dialog text",offsetWidth:1}]});
     try{return fn(arg);}finally{vi.unstubAllGlobals();}
   },
 };
 ctx={session:async()=>({page}),redact:(x:string)=>x};
});
afterEach(()=>{vi.unstubAllEnvs();vi.restoreAllMocks();});

describe("Grok connector actions",()=>{
 it("adds a connector and handles existing ones",async()=>{
   vi.stubEnv("CC_DEBUG","1");
   const err=vi.spyOn(console,"error").mockImplementation(()=>{});
   const a=grokAdapter();
   expect((await a.add(ctx,c,"fail")).status).toBe("ok");
   expect(clicks).toContain("type Demo");
   expect(clicks).toContain("type https://example.test/mcp");
   expect((await a.add(ctx,c,"skip")).status).toBe("skipped");
   expect((await a.add(ctx,c,"fail")).status).toBe("error");
   expect((await a.add(ctx,c,"update")).status).toBe("ok");
   expect(err).toHaveBeenCalled();
 });
 it("reports a disabled submit button and an addition that never appears",async()=>{
   const a=grokAdapter();
   disabled=true;
   await expect(a.add(ctx,c,"fail")).rejects.toThrow("stayed disabled");
   disabled=false;effective=false;
   expect(await a.add(ctx,c,"fail")).toMatchObject({status:"error",detail:expect.stringContaining("did not appear")});
 });
 it("removes a connector only after a matching confirmation",async()=>{
   vi.stubEnv("CC_DEBUG","1");
   vi.spyOn(console,"error").mockImplementation(()=>{});
   const a=grokAdapter();
   expect((await a.remove(ctx,c)).status).toBe("skipped");
   names.push("Demo");
   confirmation="Something else";
   await expect(a.remove(ctx,c)).rejects.toThrow("confirmation does not mention");
   names=["Existing","Demo"];
   confirmation="Remove Demo?";
   expect((await a.remove(ctx,c)).status).toBe("ok");
   names=["Existing","Demo"];
   effective=false;confirmation=null;
   expect(await a.remove(ctx,c)).toMatchObject({status:"error",detail:expect.stringContaining("still in")});
 });
 it("closes an announcement with its close button when Escape does not close it",async()=>{
   interstitial=true;disabled=true;
   const s=await ctx.session();
   const original=s.page.locator;
   let checks=0;
   s.page.locator=(q:string,o?:any)=>{
     const l=original(q,o);
     if(String(o?.hasText??"").includes("meet your bot")){
       l.isVisible=async()=>{checks++;if(checks>=2)interstitial=false;return interstitial;};
     }
     return l;
   };
   expect((await grokAdapter().probe(ctx)).status).toBe("ok");
   expect(clicks.some(x=>x.includes("got it"))).toBe(true);
 });
});
