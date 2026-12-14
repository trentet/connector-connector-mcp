// @reqs ACCT-C14 REQ-D026
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AdapterContext } from "../src/adapters/types.js";
const m=vi.hoisted(()=>({registry:vi.fn(),credential:vi.fn(),authorize:vi.fn(),step:vi.fn(),assertGoogle:vi.fn(),assertIdentity:vi.fn(),assertAccount:vi.fn()}));
vi.mock("../src/core/accountChoice.js",async(importOriginal)=>({...await importOriginal<typeof import("../src/core/accountChoice.js")>(),registryIdentity:m.registry,assertLoginAccount:m.authorize,assertSameIdentity:m.assertIdentity,assertSameAccount:m.assertAccount}));
vi.mock("../src/browser/signin.js",()=>({accountCredential:m.credential}));
vi.mock("../src/browser/googleConsent.js",()=>({loadConsentSpec:()=>({passwordInput:"password",paths:{challenge:"/challenge/",totpChallenge:"/challenge/totp"},limits:{overallTimeoutMs:1000,settleMs:1,sameUrlStreak:2}}),advanceOneStep:m.step,assertGoogleAccount:m.assertGoogle}));
vi.mock("../src/browser/dom.js",()=>({sleep:async()=>{}}));
import {chatGPTSessionState,ensureChatGPTSignedIn} from "../src/adapters/chatgptSignIn.js";
const email="fixture@example.test";
const spec={loginUrl:"https://chatgpt.com/auth/login",login:{continueWithGoogle:"continue with google"}};
function fixture(o:{state?:"signed-out"|"unknown"|"signed-in";googleOrigin?:string;googlePath?:string;after?:string;ambiguous?:boolean;missingAccount?:boolean;password?:boolean}={}){
 let current="https://chatgpt.com/",signed=false;
 const page:any={url:()=>current,isClosed:()=>false,evaluate:vi.fn(async()=>signed?{email:o.after??email,signedOut:false}:o.state==="unknown"?null:o.state==="signed-in"?{email,signedOut:false}:{signedOut:true}),
 goto:vi.fn(async(v:string)=>{current=v;}),
 getByRole:()=>({first:()=>({waitFor:async()=>{}}),count:async()=>o.ambiguous?2:1,click:async()=>{current=(o.googleOrigin??"https://accounts.google.com")+(o.googlePath??"/signin/password");}}),
 locator:()=>({first:()=>({isVisible:async()=>o.password??true})})};
 const ctx:AdapterContext={platform:"chatgpt",account:o.missingAccount?undefined:{id:"fixture",email,platforms:["chatgpt"],signIn:{google:{vaultLabel:"fixture-reference"}}},redact:s=>s,session:async()=>({page,context:{pages:()=>[page]},touched:new Set()}) as never};
 m.step.mockImplementation(async()=>{signed=true;current="https://chatgpt.com/";return "fixture";});
 return {page,ctx};
}
beforeEach(()=>{vi.resetAllMocks();m.registry.mockResolvedValue({email,provider:"google"});m.credential.mockResolvedValue({username:email,password:"fixture-only"});m.authorize.mockResolvedValue("google");m.assertAccount.mockImplementation((_p,want,got)=>{if(want!==got)throw Error("wrong account");});});
describe("ACCT-C14 ChatGPT sign-in recovery",()=>{
 it("TC-D026-10 proves signed-out state and named credential before sign-in then checks the returned account",async()=>{
   const f=fixture();await ensureChatGPTSignedIn(f.ctx,spec);
   expect(m.authorize).toHaveBeenCalledWith(expect.objectContaining({service:"chatgpt.com",expected:email,username:email}));
   expect(m.assertGoogle).toHaveBeenCalledTimes(1);
   expect(m.step).toHaveBeenCalledWith(f.page,expect.objectContaining({username:email}),expect.anything(),"signin");
   expect(m.assertAccount).toHaveBeenCalledWith("chatgpt",email,email);
 });
 it("TC-D026-11 refuses unreadable sessions, missing account, wrong method and unapproved credential",async()=>{
   const f=fixture({state:"unknown"});await expect(ensureChatGPTSignedIn(f.ctx,spec)).rejects.toThrow("logout is not verified");expect(f.page.goto).not.toHaveBeenCalled();
   await expect(ensureChatGPTSignedIn(fixture({missingAccount:true}).ctx,spec)).rejects.toThrow("named ChatGPT account");
   m.registry.mockResolvedValueOnce({email,provider:"email"});await expect(ensureChatGPTSignedIn(fixture().ctx,spec)).rejects.toThrow("not Google");
   m.authorize.mockResolvedValueOnce(undefined);await expect(ensureChatGPTSignedIn(fixture().ctx,spec)).rejects.toThrow("explicit Google");
   expect(m.step).not.toHaveBeenCalled();
 });
 it("TC-D026-12 does not overwrite a session with a readable identity",async()=>{
   const f=fixture({state:"signed-in"});m.assertIdentity.mockImplementationOnce(()=>{throw Error("identity mismatch");});
   await expect(ensureChatGPTSignedIn(f.ctx,spec)).rejects.toThrow("identity mismatch");expect(f.page.goto).not.toHaveBeenCalled();expect(m.credential).not.toHaveBeenCalled();
 });
 it("TC-D026-13 stops unexpected origins, ambiguous controls and owner verification challenges",async()=>{
   await expect(ensureChatGPTSignedIn(fixture({googleOrigin:"https://unexpected.test"}).ctx,spec)).rejects.toThrow("Unexpected sign-in origin");
   await expect(ensureChatGPTSignedIn(fixture({ambiguous:true}).ctx,spec)).rejects.toThrow("ambiguous");
   await expect(ensureChatGPTSignedIn(fixture({googlePath:"/challenge/phone",password:false}).ctx,spec)).rejects.toThrow("owner action");
   expect(m.step).not.toHaveBeenCalled();
 });
 it("TC-D026-14 refuses to type a password when Google account identity is not established",async()=>{
   m.assertGoogle.mockRejectedValueOnce(Error("missing identity"));
   await expect(ensureChatGPTSignedIn(fixture().ctx,spec)).rejects.toThrow("guarded browser step");
   expect(m.step).not.toHaveBeenCalled();
 });
});

describe("REQ-D026 native session state evidence",()=>{
 it("requires HTTP success, JSON empty session and visible login before treating it as signed out",async()=>{
  const login={textContent:"Log in",getClientRects:()=>[{}]};
  vi.stubGlobal("document",{querySelectorAll:()=>[login]});
  let payload:unknown={},status=200,mime="application/json";
  vi.stubGlobal("fetch",async()=>({ok:status===200,headers:{get:()=>mime},json:async()=>payload}));
  const p:any={url:()=>"https://chatgpt.com/",evaluate:async(fn:any,arg:any)=>fn(arg)};
  try{
   expect(await chatGPTSessionState(p)).toEqual({kind:"signed-out"});
   payload={user:{email:"fixture@example.test"},accessToken:"must-not-appear"};
   expect(await chatGPTSessionState(p)).toEqual({kind:"signed-in",identity:{email:"fixture@example.test"}});
   payload={user:{}};expect(await chatGPTSessionState(p)).toEqual({kind:"unknown"});
   payload={};status=401;expect(await chatGPTSessionState(p)).toEqual({kind:"unknown"});
   status=200;mime="text/html";expect(await chatGPTSessionState(p)).toEqual({kind:"unknown"});
   mime="application/json";vi.stubGlobal("document",{querySelectorAll:()=>[]});
   expect(await chatGPTSessionState(p)).toEqual({kind:"unknown"});
   expect(await chatGPTSessionState({...p,url:()=>"https://example.test/"})).toEqual({kind:"unknown"});
  }finally{vi.unstubAllGlobals();}
 });
});
