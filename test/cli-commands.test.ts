import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m=vi.hoisted(()=>{
 const fns:Record<string,any>={};
 return {fns,f:(n:string)=>(fns[n]??=vi.fn())};
});
vi.mock("../src/core/registry.js",async o=>({...(await o<any>()),loadRegistry:m.f("loadRegistry")}));
vi.mock("../src/audit.js",async o=>({...(await o<any>()),audit:m.f("audit")}));
vi.mock("../src/googleCoverage.js",async o=>({...(await o<any>()),coverage:m.f("coverage"),formatReport:m.f("formatGoogleReport"),scanGithub:m.f("scanGithub"),scanLocal:m.f("scanLocal")}));
vi.mock("../src/core/runner.js",async o=>({...(await o<any>()),run:m.f("run")}));
vi.mock("../src/core/runJobs.js",async o=>({...(await o<any>()),enqueueRun:m.f("enqueueRun"),waitForJob:m.f("waitForJob")}));
vi.mock("../src/core/reauth.js",async o=>({...(await o<any>()),alertsDir:m.f("alertsDir"),reauth:m.f("reauth"),signInStatuses:m.f("signInStatuses")}));
vi.mock("../src/core/signinHealth.js",async o=>({...(await o<any>()),applyAlert:m.f("applyAlert"),evaluateAlert:m.f("evaluateAlert")}));
vi.mock("../src/browser/seed.js",async o=>({...(await o<any>()),checkMaster:m.f("checkMaster"),seedMaster:m.f("seedMaster")}));
vi.mock("../src/core/accounts.js",async o=>({...(await o<any>()),accountMaster:m.f("accountMaster"),hostAccountsPath:m.f("hostAccountsPath"),isNewAccount:m.f("isNewAccount"),loadAccounts:m.f("loadAccounts"),pickAccount:m.f("pickAccount"),recordAccount:m.f("recordAccount")}));
vi.mock("../src/threads.js",async o=>({...(await o<any>()),formatReport:m.f("formatReport"),runThreads:m.f("runThreads")}));
vi.mock("../src/core/settings.js",async o=>({...(await o<any>()),runSettings:m.f("runSettings"),settingsLogFile:m.f("settingsLogFile")}));
vi.mock("../src/adapters/claudeSettings.js",async o=>({...(await o<any>()),claudeSettingsDriver:m.f("claudeSettingsDriver"),loadSettingsSpec:m.f("loadSettingsSpec")}));
vi.mock("../src/browser/chrome.js",async o=>({...(await o<any>()),masterDir:m.f("masterDir"),openSession:m.f("openSession")}));
vi.mock("../src/browser/identity.js",async o=>({...(await o<any>()),openVerifiedSession:m.f("openVerifiedSession"),expectedIdentity:m.f("expectedIdentity"),registryIdentity:m.f("registryIdentity")}));
vi.mock("../src/browser/signin.js",async o=>({...(await o<any>()),signInAccount:m.f("signInAccount")}));
vi.mock("../src/core/accountChoice.js",async o=>({...(await o<any>()),assertSignInAccount:m.f("assertSignInAccount")}));

import { main,parseFlags } from "../src/cli.js";
const f=m.f;
let out:string[],err:string[];
const acc={id:"a",email:"a@example.test",platforms:["claude"]};
beforeEach(()=>{
 for(const fn of Object.values(m.fns))fn.mockReset();
 out=[];err=[];
 vi.spyOn(console,"log").mockImplementation((...a:unknown[])=>{out.push(a.join(" "));});
 vi.spyOn(console,"error").mockImplementation((...a:unknown[])=>{err.push(a.join(" "));});
 f("loadRegistry").mockReturnValue({registry:true});
 f("loadAccounts").mockReturnValue({default:"a",accounts:[acc,{id:"b",platforms:[]}]});
 f("pickAccount").mockImplementation((_a:any,id?:string)=>{if(id==="nobody")throw new Error("unknown account");return acc;});
 f("masterDir").mockReturnValue("/master");
 f("accountMaster").mockReturnValue("/master/a");
 f("hostAccountsPath").mockReturnValue("/accounts.json");
});
afterEach(()=>vi.restoreAllMocks());

describe("CLI commands with isolated dependencies",()=>{
 it("parses optional flags and prints usage",async()=>{
   expect(parseFlags(["--all","--include-test","--json","--if-existing","skip","--warn-hours","3","--platform","claude","all"]))
    .toMatchObject({ids:["*"],includeTest:true,json:true,ifExisting:"skip",warnHours:3,platforms:["claude","chatgpt","grok"]});
   expect(parseFlags(["--warn-hours","0"])).toHaveProperty("error");
   expect(await main([])).toBe(0);
   expect(await main(["unknown"])).toBe(2);
   expect(await main(["add","--account"])).toBe(2);
 });
 it("audits local and GitHub repositories",async()=>{
   expect(await main(["audit"])).toBe(2);
   expect(await main(["audit","--google"])).toBe(2);
   f("scanLocal").mockImplementation(()=>[{id:"local"}]);
   f("scanGithub").mockReturnValue({findings:[{id:"github"}],errors:["offline"]});
   f("coverage").mockReturnValue({uncovered:[],problems:[]});
   f("formatGoogleReport").mockReturnValue(["report"]);
   expect(await main(["audit","--google","--root","r","--github","owner","--registry","reg.json"])).toBe(0);
   expect(out).toContain("note       offline");
   f("coverage").mockReturnValue({uncovered:["x"],problems:[]});
   expect(await main(["audit","--google","--github","owner","--json"])).toBe(1);
   expect(JSON.parse(out.at(-1)!)).toMatchObject({scanned:2,errors:["offline"]});
   f("coverage").mockReturnValue({uncovered:[],problems:["p"]});
   expect(await main(["audit","--google","--root","r"])).toBe(1);
   f("audit").mockReturnValue([]);
   expect(await main(["audit","--scan","r"])).toBe(0);
   f("audit").mockReturnValue([{file:"x",reasons:["one","two"]}]);
   expect(await main(["audit","--scan","r"])).toBe(1);
   expect(await main(["audit","--scan","r","--json"])).toBe(1);
 });
 it("reports sign-in status and renewal results",async()=>{
   expect(await main(["reauth","--warn-hours","bad"])).toBe(2);
   expect(await main(["reauth"])).toBe(2);
   f("signInStatuses").mockResolvedValue([]);
   f("evaluateAlert").mockReturnValue({raised:false});
   f("applyAlert").mockResolvedValue({lines:["healthy"],exit:0});
   expect(await main(["reauth","--status"])).toBe(0);
   expect(out).toContain("healthy");
   expect(await main(["reauth","c","--status","--json"])).toBe(0);
   f("reauth").mockResolvedValue({ok:true,items:[{status:"ok",connector:"c",detail:"renewed"},{status:"ok",connector:"d"}]});
   expect(await main(["reauth","c","--dry-run"])).toBe(0);
   f("reauth").mockResolvedValue({ok:false,items:[]});
   expect(await main(["reauth","--all","--json"])).toBe(1);
 });
 it("runs settings and threads only for an explicit account",async()=>{
   expect(await main(["settings","bad"])).toBe(2);
   expect(await main(["settings","apply"])).toBe(2);
   expect(await main(["settings","apply","--account","--json"])).toBe(2);
   expect(await main(["settings","apply","--account","a","--stray"])).toBe(2);
   f("loadSettingsSpec").mockReturnValue({unverified:[],timing:{readBackAttempts:1,delayMs:0},protectedProjects:[]});
   const close=vi.fn();
   const session:any={page:"page",close,touched:new Set<string>()};
   f("openVerifiedSession").mockImplementation(async(_p:string,_id:unknown,open:()=>unknown)=>{await open();return session;});
   const {BlockedError}=await import("../src/adapters/claudeSettings.js");
   f("runSettings").mockImplementation(async(_s:string,_a:unknown,o:any)=>{
     o.log?.("settings log");
     const opened=await o.open();
     expect(opened.blockedKind(new Error("x"))).toBeUndefined();
     const b=Object.create(BlockedError.prototype);b.kind="captcha";
     expect(opened.blockedKind(b)).toBe("captcha");
     await opened.close();
     return {ok:true};
   });
   expect(await main(["settings","apply","--account","a","--dry-run"])).toBe(0);
   expect(session.touched.has("claude")).toBe(true);
   delete session.touched;
   expect(await main(["settings","verify","--account","a","--json"])).toBe(0);
   f("runSettings").mockResolvedValue({ok:false});
   expect(await main(["settings","verify","--account","a","--json"])).toBe(1);
   f("runSettings").mockRejectedValue(new Error("failed"));
   expect(await main(["settings","verify","--account","a"])).toBe(1);

   expect(await main(["threads","--account","nobody"])).toBe(2);
   f("runThreads").mockImplementation(async(o:any)=>{await o.open();return {ok:true};});
   f("formatReport").mockReturnValue(["thread"]);
   expect(await main(["threads","--account","a"])).toBe(0);
   f("runThreads").mockResolvedValue({ok:false});
   expect(await main(["threads","--account","a","--json"])).toBe(1);
   expect(await main(["accounts"])).toBe(0);
   f("loadAccounts").mockReturnValue({source:"file",accounts:[]});
   expect(await main(["accounts"])).toBe(0);
 });
 it("handles browser sign-in, seeding and checking",async()=>{
   expect(await main(["browser","signin","--wait-for-vault","-1"])).toBe(2);
   f("signInAccount").mockImplementation(async(_a:any,_m:any,o:any)=>{o.log("signing in");return {status:"ok",confirmed:true,email:acc.email};});
   expect(await main(["browser","signin"])).toBe(0);
   f("isNewAccount").mockReturnValue(true);
   f("recordAccount").mockReturnValue("written");
   expect(await main(["browser","signin","--wait-for-vault","1"])).toBe(0);
   f("recordAccount").mockReturnValue("existing");
   expect(await main(["browser","signin"])).toBe(0);
   f("signInAccount").mockResolvedValue({status:"ok",confirmed:false});
   expect(await main(["browser","signin"])).toBe(1);
   for(const ok of [true,false]){
     f("seedMaster").mockResolvedValue({copied:{claude:1},signedIn:{claude:ok}});
     f("checkMaster").mockResolvedValue({claude:ok});
     expect(await main(ok?["browser","seed"]:["browser","seed","--from-port","9333"])).toBe(ok?0:1);
     expect(await main(["browser","check"])).toBe(ok?0:1);
   }
   expect(await main(["browser","unknown"])).toBe(2);
   f("checkMaster").mockRejectedValue(new Error("no browser"));
   expect(await main(["browser","check"])).toBe(1);
 });
 it("runs dry runs and queued connector operations",async()=>{
   const items=[{status:"ok",op:"list",connector:"c",platform:"claude",account:"a",detail:"found"},{status:"ok",op:"list",connector:"d",platform:"grok"}];
   f("run").mockResolvedValue({ok:true,items});
   expect(await main(["list","--dry-run"])).toBe(0);
   f("run").mockResolvedValue({ok:false,items:[]});
   expect(await main(["add","--dry-run","--json"])).toBe(1);
   f("enqueueRun").mockImplementation((_r:any,start:()=>unknown)=>{start();return {job:{id:"j"},started:true};});
   f("waitForJob").mockResolvedValue({ok:true,items});
   expect(await main(["verify","c"])).toBe(0);
   f("waitForJob").mockResolvedValue({ok:false,items:[]});
   expect(await main(["probe","--json"])).toBe(1);
   for(const [job,expected] of [
     [{id:"j",detail:"busy"},"busy"],
     [{id:"j",result:{items:[{detail:"previous"}]}},"previous"],
     [{id:"j"},"job j"],
     [{},"already in progress"],
   ] as const){
     f("enqueueRun").mockReturnValue({job,started:false});
     expect(await main(["update","c"])).toBe(2);
     expect(err.at(-1)).toContain(expected);
   }
 });
});
