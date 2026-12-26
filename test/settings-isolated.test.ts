import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runSettings, settingsLogFile } from "../src/core/settings.js";

let dir:string;
beforeEach(()=>{dir=fs.mkdtempSync(path.join(os.tmpdir(),"cc-settings-"));});
afterEach(()=>{fs.rmSync(dir,{recursive: true, maxRetries: 5, retryDelay: 100,force:true});});

const account=(extra:any={}):any=>({id:"a",platforms:["claude"],settings:{projects:[{name:"Project",instructions:{type:"file",path:path.resolve("fixture-instructions.txt")}}]},...extra});

describe("settings with an isolated browser",()=>{
 it("resolves log locations",()=>{
   expect(settingsLogFile("a",{CC_LOG_DIR:dir})).toBe(path.join(dir,"settings","a.log"));
   expect(settingsLogFile("a",{HELM_DATA_ROOT:dir})).toBe(path.join(dir,"logs","settings","a.log"));
   expect(settingsLogFile("a",{HOME:dir})).toContain(dir);
   expect(settingsLogFile("a",{USERPROFILE:dir,LOCALAPPDATA:dir,XDG_DATA_HOME:dir})).toContain(dir);
   expect(settingsLogFile("a",{})).toContain("settings");
   const cwd=process.cwd();
   try{process.chdir(dir);expect(settingsLogFile("a",{})).toBeNull();}finally{process.chdir(cwd);}
 });

 it("refuses invalid settings before opening a browser",async()=>{
   const open=vi.fn();
   const readFile=()=>"private fixture instructions";
   expect((await runSettings("apply",account({platforms:["grok"]}),{open})).ok).toBe(false);
   expect((await runSettings("apply",account({settings:undefined}),{open})).ok).toBe(false);
   expect((await runSettings("apply",account({settings:{projects:[]}}),{open})).items[0].detail).toContain("invalid settings");
   expect((await runSettings("apply",account(),{open,readFile:()=>{throw new Error("missing file");}})).items[0].detail).toBe("missing file");
   expect(open).not.toHaveBeenCalled();
   for(const op of ["apply","verify"] as const){
     const r=await runSettings(op,account(),{dryRun:true,readFile,open,unverifiedSelectors:["selector"]});
     expect(r.ok).toBe(true);
     expect(r.items[0].status).toBe("dry-run");
     expect(JSON.stringify(r)).not.toContain("private fixture instructions");
   }
   expect((await runSettings("apply",account(),{readFile})).items[0].detail).toBe("no browser available");
   expect((await runSettings("apply",account(),{readFile,open:async()=>{throw new Error("offline\nmore");}})).items[0].detail).toBe("could not open the browser: offline");
 });

 it("creates, verifies and protects project instructions",async()=>{
   let projects:any[]=[];
   let text="";
   let discardWrites=false;
   const close=vi.fn(async()=>{});
   const page:any={
     listProjects:async()=>projects,
     createProject:async(name:string)=>{projects=[{name,href:"https://claude.ai/project/1"}];},
     openProject:async()=>{},
     readInstructions:async()=>text,
     writeInstructions:async(t:string)=>{if(!discardWrites)text=t;},
   };
   const open=async()=>({page,close,blockedKind:(e:any)=>e?.blocked?"captcha":undefined});
   const run=(op:"apply"|"verify",extra:any={})=>runSettings(op,account(),{open,readFile:()=>"desired instructions",readBack:{attempts:2,delayMs:0},sleep:async()=>{},...extra});
   expect((await run("verify")).items[0].detail).toContain("no project named");
   expect((await run("apply")).items[0].action).toBe("created");
   expect((await run("verify")).items[0].action).toBe("matches");
   expect((await run("apply")).items[0].action).toBe("unchanged");
   text="different";
   expect((await run("verify")).items[0].detail).toContain("instructions differ");
   expect((await run("apply")).items[0].detail).toContain("already has different instructions");
   text="";
   expect((await run("apply")).items[0].action).toBe("set");
   text="";discardWrites=true;
   expect((await run("apply")).items[0].detail).toContain("reading them back");
   projects=[];
   page.createProject=async()=>{};
   expect((await run("apply")).items[0].detail).toContain("clicked create");
   page.listProjects=async()=>{throw Object.assign(new Error("blocked"),{blocked:true});};
   expect((await run("apply")).items[0].detail).toBe("STOPPED (captcha): blocked");
   page.listProjects=async()=>{throw new Error("list failed");};
   expect((await run("apply")).items[0].detail).toBe("list failed");
   expect(close).toHaveBeenCalled();
 });
});
