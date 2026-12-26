import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m=vi.hoisted(()=>({
 spawn:vi.fn(),spawnSync:vi.fn(),createConnection:vi.fn(),buildApp:vi.fn(),listening:false,timeout:false,
}));
vi.mock("node:child_process",async orig=>({...(await orig<any>()),spawn:m.spawn,spawnSync:m.spawnSync}));
vi.mock("node:net",async orig=>({...(await orig<any>()),createConnection:m.createConnection}));
vi.mock("../src/server/app.js",()=>({buildApp:m.buildApp}));

let dir:string, oldCwd:string, argv:string[];
let sigs:Record<string,any[]>;
beforeEach(()=>{
 oldCwd=process.cwd();argv=process.argv;
 dir=fs.mkdtempSync(path.join(os.tmpdir(),"cc-entry-"));
 process.chdir(dir);
 sigs={SIGINT:process.listeners("SIGINT"),SIGTERM:process.listeners("SIGTERM")};
 vi.resetModules();
 m.spawn.mockReset();m.spawnSync.mockReset();m.createConnection.mockReset();m.buildApp.mockReset();
 m.listening=false;m.timeout=false;
 vi.stubEnv("HELM_DATA_ROOT",dir);
 vi.spyOn(console,"log").mockImplementation(()=>{});
 vi.spyOn(console,"error").mockImplementation(()=>{});
 vi.spyOn(process,"exit").mockImplementation(((code?:number)=>{throw new Error("exit "+code);}) as never);
 m.createConnection.mockImplementation((_o:any,cb:any)=>{
   const s:any=new EventEmitter();
   s.destroy=vi.fn();
   s.setTimeout=(_ms:number,fn:any)=>{s.timeout=fn;return s;};
   queueMicrotask(()=>{
     if(m.timeout)s.timeout();
     else if(m.listening)cb();
     else s.emit("error",new Error("refused"));
   });
   return s;
 });
});
afterEach(()=>{
 for(const s of ["SIGINT","SIGTERM"]){
   for(const l of process.listeners(s)) if(!sigs[s].includes(l)) process.removeListener(s,l as any);
 }
 process.chdir(oldCwd);process.argv=argv;
 vi.restoreAllMocks();vi.unstubAllEnvs();
 fs.rmSync(dir,{recursive: true, maxRetries: 5, retryDelay: 100,force:true});
});

describe("environment paths",()=>{
 it("uses the platform's data directory unless overridden",async()=>{
   // @ts-expect-error untyped script
   const e=await import("../scripts/env.mjs");
   expect(e.helmBase({HELM_DATA_ROOT:"/custom"})).toBe("/custom");
   expect(e.helmBase({},"win32","/home")).toBe(path.join("/home","AppData","Local","HELM","connector-connector-mcp"));
   expect(e.helmBase({LOCALAPPDATA:"/local"},"win32","/home")).toBe(path.join("/local","HELM","connector-connector-mcp"));
   expect(e.helmBase({},"darwin","/home")).toBe(path.join("/home","Library","Application Support","HELM","connector-connector-mcp"));
   expect(e.helmBase({},"linux","/home")).toBe(path.join("/home",".local","share","helm","connector-connector-mcp"));
   expect(e.helmBase({XDG_DATA_HOME:"/xdg"},"linux","/home")).toBe(path.join("/xdg","helm","connector-connector-mcp"));
   expect(e.helmBase()).toBe(dir);
   expect(e.deployDir("test")).toBe(path.join(dir,"deploy","test"));
   expect(e.secretsFile("test")).toBe(path.join(dir,"test","secrets","connector.env"));
 });
});

describe("start script",()=>{
 const start=async(...args:string[])=>{
   process.argv=[argv[0],"start.mjs",...args];
   vi.resetModules();
   // @ts-expect-error untyped script
   return await import("../scripts/start.mjs");
 };
 it("refuses invalid, undeployed and unconfigured starts",async()=>{
   await expect(start("bad")).rejects.toThrow("exit 2");
   await expect(start("test")).rejects.toThrow("exit 2");
   fs.mkdirSync(path.join(dir,"deploy","test","dist","server"),{recursive:true});
   fs.writeFileSync(path.join(dir,"deploy","test","dist","server","http.js"),"");
   await expect(start("test")).rejects.toThrow("exit 2");
   expect(m.spawn).not.toHaveBeenCalled();
 });
 it("loads secrets, enforces environment settings and forwards signals",async()=>{
   const d=path.join(dir,"deploy","test");
   fs.mkdirSync(path.join(d,"dist","server"),{recursive:true});
   fs.writeFileSync(path.join(d,"dist","server","http.js"),"");
   fs.mkdirSync(path.join(dir,"test","secrets"),{recursive:true});
   fs.writeFileSync(path.join(dir,"test","secrets","connector.env"),"# comment\n\ninvalid\nCC_FIXTURE=\"quoted\"\nPORT=1\n");
   vi.stubEnv("CC_REGISTRY",undefined as any);
   const child:any=new EventEmitter();child.kill=vi.fn();
   m.spawn.mockReturnValue(child);
   await start("test");
   const env=m.spawn.mock.calls[0][2].env;
   expect(env).toMatchObject({CC_FIXTURE:"quoted",PORT:"8811",HOST:"127.0.0.1",CC_REGISTRY:path.join(d,"registry","connectors.json")});
   process.emit("SIGTERM");
   expect(child.kill).toHaveBeenCalledWith("SIGTERM");
   expect(()=>child.emit("exit",null)).toThrow("exit 1");
   expect(()=>child.emit("exit",0)).toThrow("exit 0");
 });
});

describe("deploy script",()=>{
 const deploy=async(...args:string[])=>{
   process.argv=[argv[0],"deploy.mjs",...args];
   vi.resetModules();
   // @ts-expect-error untyped script
   return await import("../scripts/deploy.mjs");
 };
 it("refuses an unknown environment or a running instance",async()=>{
   await expect(deploy("bad")).rejects.toThrow("exit 2");
   m.listening=true;
   await expect(deploy("test")).rejects.toThrow("exit 3");
   expect(m.spawnSync).not.toHaveBeenCalled();
 });
 it("clones, builds and records a deployment",async()=>{
   const d=path.join(dir,"deploy","test");
   fs.mkdirSync(d,{recursive:true});
   m.spawnSync.mockReturnValue({status:0,stdout:"value with space\n"});
   await deploy("test");
   expect(JSON.parse(fs.readFileSync(path.join(d,"DEPLOYED.json"),"utf8"))).toMatchObject({env:"test",ref:"main",commit:"value with space",port:8811});

   fs.mkdirSync(path.join(d,".git"));
   m.timeout=true;
   m.spawnSync.mockReset();
   m.spawnSync.mockImplementation((cmd:any,args:any)=>{
     const a=Array.isArray(args)?args:[];
     return {status:a[0]==="show-ref"?1:0,stdout:"abc\n"};
   });
   await deploy("test","v1");
   expect(JSON.parse(fs.readFileSync(path.join(d,"DEPLOYED.json"),"utf8")).ref).toBe("v1");
 });
 it("stops when a deployment command fails",async()=>{
   m.spawnSync.mockReturnValue({status:1,stdout:""});
   await expect(deploy("test")).rejects.toThrow("exit 1");
 });
});

describe("HTTP entry point",()=>{
 it("refuses a short token and starts with a valid one",async()=>{
   vi.stubEnv("CC_MCP_BEARER_TOKEN","short");
   await expect(import("../src/server/http.js")).rejects.toThrow("exit 1");
   vi.resetModules();
   fs.writeFileSync(path.join(dir,".env"),["# comment","","invalid","=empty","CC_FIXTURE_A=\"one\"","CC_FIXTURE_B='two'","CC_FIXTURE_C=three","HOST=ignored"].join("\n"));
   vi.stubEnv("CC_MCP_BEARER_TOKEN","x".repeat(32));
   vi.stubEnv("HOST","127.0.0.2");
   vi.stubEnv("PORT","9999");
   vi.stubEnv("CC_ALLOWED_HOSTS","localhost, ,127.0.0.1");
   vi.stubEnv("CC_REGISTRY",path.join(dir,"registry.json"));
   const listen=vi.fn((_p:number,_h:string,cb:()=>void)=>cb());
   m.buildApp.mockReturnValue({listen});
   try{
     await import("../src/server/http.js");
     expect(m.buildApp).toHaveBeenCalledWith({token:"x".repeat(32),registryPath:path.join(dir,"registry.json"),host:"127.0.0.2",allowedHosts:["localhost","127.0.0.1"]});
     expect(listen).toHaveBeenCalledWith(9999,"127.0.0.2",expect.any(Function));
     expect([process.env.CC_FIXTURE_A,process.env.CC_FIXTURE_B,process.env.CC_FIXTURE_C]).toEqual(["one","two","three"]);
   }finally{
     delete process.env.CC_FIXTURE_A;delete process.env.CC_FIXTURE_B;delete process.env.CC_FIXTURE_C;
   }
 });
});
