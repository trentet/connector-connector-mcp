// @reqs REQ-D024
// Local DOM fixture exercises the real card extraction and diagnostic callbacks,
// including nested headings and status cards observed on 2026-12-13.
import { afterEach, describe, expect, it, vi } from "vitest";
import { claudeAdapter } from "../src/adapters/claude.js";
import type { AdapterContext, ResolvedConnector } from "../src/adapters/types.js";
import os from "node:os";
import path from "node:path";
vi.mock("../src/browser/dom.js",()=>({sleep:async()=>{},domClick:async(l:any)=>l.click(),domFill:async(l:any,v:string)=>l.fill(v)}));

class E {
 parentElement:E|null=null; children:E[]=[]; offsetWidth=1;offsetHeight=1;
 constructor(public tag:string,public text="",public attrs:Record<string,string>={}){}
 add(...cs:E[]){for(const c of cs){c.parentElement=this;this.children.push(c)}return this}
 get innerText():string{return [this.text,...this.children.map(c=>c.innerText)].filter(Boolean).join("\n")}
 get href(){return this.attrs.href??"https://claude.ai/plugins/yours"}
 getAttribute(n:string){return this.attrs[n]??null}
 descendants():E[]{return this.children.flatMap(c=>[c,...c.descendants()])}
 ancestors():E[]{return this.parentElement?[this.parentElement,...this.parentElement.ancestors()]:[]}
 matches(q:string):boolean{
  const t=q.trim(),last=t.split(/\s+(?![^\[]*\])/).at(-1)!;
  const m=/^([\w-]+)?(?:\[([\w-]+)(?:(\^?=)['"]?([^'"\]]+)['"]?)?\])?$/.exec(last);
  if(!m)throw Error("unsupported fixture selector "+q);
  const [,tag,attr,op,val]=m;
  if(tag&&tag!==this.tag)return false;
  if(attr&&!(attr in this.attrs))return false;
  if(op==="="&&this.attrs[attr]!==val)return false;
  if(op==="^="&&!this.attrs[attr]?.startsWith(val))return false;
  if(t.startsWith("section ")&&!this.ancestors().some(e=>e.tag==="section"))return false;
  return true;
 }
 querySelectorAll(q:string):E[]{return this.descendants().filter(e=>q.split(",").some(s=>e.matches(s)))}
 querySelector(q:string){return this.querySelectorAll(q)[0]??null}
 compareDocumentPosition(b:E){const r=this.ancestors().at(-1)??this,ns=[r,...r.descendants()];return ns.indexOf(this)<ns.indexOf(b)?4:2}
}
const el=(t:string,s="",a:Record<string,string>={})=>new E(t,s,a);
const card=(n:string,status?:string,connect=false)=>el("article").add(el("button","",{"aria-label":"View "+n}),el("div",n),...(status?[el("p",status)]:[]),...(connect?[el("button","Connect")]:[]));
const section=(status:string,...cards:E[])=>el("section").add(el("div").add(el("h2",status)),el("div").add(el("h3","Connectors"),el("div").add(...cards)));
const pageFixture=()=>el("body").add(el("main").add(el("h1","Your plugins"),section("Needs attention",card("Unavailable fixture",undefined,true)),section("Active",card("Working fixture"),card("Second fixture","Connected")),section("Not active",card("Disabled fixture"),card("Other disabled fixture")),el("a","Browse",{href:"https://claude.ai/plugins"}),el("button","Tab",{role:"tab"}),el("li","List item")));
function localPage(getBody:()=>E){
 let href="https://claude.ai/plugins/yours";
 return {goto:async(u:string)=>{href=u},waitForSelector:async()=>null,url:()=>href,
 evaluate:async(fn:(a:any)=>any,arg:any)=>{const body=getBody();vi.stubGlobal("document",{body,querySelector:(q:string)=>body.querySelector(q)});vi.stubGlobal("location",new URL(href));vi.stubGlobal("Node",Object.assign(class FixtureNode {},{DOCUMENT_POSITION_FOLLOWING:4}));return fn(arg)},
 $$eval:async(q:string,fn:(a:E[])=>any)=>fn(getBody().querySelectorAll(q)),screenshot:async()=>{}}
}
const ctx=(page:any):AdapterContext=>({platform:"claude",redact:s=>s,session:async()=>({page,artifactsDir:path.join(os.tmpdir(),"cc-fixture-only")}) as never});
const fixture:ResolvedConnector={name:"New fixture",url:"https://fixture.invalid/mcp",headerValue:"fixture-header-value",def:{id:"fixture",name:"New fixture",platforms:["claude"],url:{type:"literal",value:"https://fixture.invalid/mcp"},auth:{mode:"header",headerName:"x-api-key",headerValue:{type:"literal",value:"fixture-header-value"}}} as never};
afterEach(()=>{vi.unstubAllGlobals();vi.restoreAllMocks()});
describe("REQ-D024 actual card extraction on a local DOM fixture",()=>{
 it("TC-D024-12 uses parent section status instead of the Connectors heading and keeps inactive cards",async()=>{
  const a=claudeAdapter(),c=ctx(localPage(pageFixture)),list=await a.list(c);
  expect(list.names).toEqual(["Unavailable fixture [not connected: Needs attention]","Working fixture","Second fixture","Disabled fixture [not connected: Not active]","Other disabled fixture [not connected: Not active]"]);
  expect((await a.verify(c,{...fixture,name:"Working fixture"})).status).toBe("ok");
  expect((await a.verify(c,{...fixture,name:"Disabled fixture"})).status).toBe("error");
 });
});

type Opt={duplicate?:boolean;old?:boolean;fallback?:boolean;warning?:boolean;initiallyAdded?:boolean;badDetail?:boolean;missingName?:boolean;wrongNameReadback?:boolean};
function dialogFixture(opt:Opt={}){
 let stage="list",href="https://claude.ai/plugins/yours",selected=false,extra=false,header=false,name="",url="",hn="",hv="",added=opt.initiallyAdded??false,opened=false;
 const clicks:string[]=[],fills:Record<string,string>={};
 const state=()=>({stage,selected,extra,header,name,url,hn,hv,added,opened});
 const body=()=>{
  if(stage==="duplicate")return el("body","You already have a connector with this URL. Use that one instead.");
  if(stage==="detail")return el("body").add(el("main",opt.badDetail?"Wrong fixture":"New fixture"));
  if(stage!=="list")return el("body").add(el("main","Customize connectors"));
  return el("body").add(el("main").add(section("Active",card("Existing fixture"),...(added?[card("New fixture")]:[]))));
 };
 const visible=(id:string)=>{
  switch(id){
   case "heading":return ["step1","step2"].includes(stage);
   case "url":case "continue":return stage==="step1";
   case "name":return !opt.missingName&&((!!opt.old&&stage==="step1")||stage==="step2");
   case "warning":return stage==="step2"&&!!opt.warning&&!clicks.includes(id);
   case "signin":return stage==="step2"&&!opt.old&&!opened;
   case "no-signin":return stage==="step2"&&(!!opt.old||opened);
   case "other":return stage==="step2"&&!extra;
   case "add-header":return stage==="step2"&&extra;
   case "header-name":case "header-value":return header;
   case "header-option":return header&&hn==="x-api-key";
   case "final":return stage==="step2";
   case "open-add":return stage==="list";
   case "open-menu-item":return stage==="menu";
   case "row":return added;
   case "more":return stage==="detail";
   case "remove-menu":return stage==="detail"&&clicks.includes("more");
   case "confirm":return stage==="confirm";
   case "main":case "dialog":return true;
   default:return false;
  }
 };
 function click(id:string){
  if(!visible(id))throw Error("unavailable "+id+" in "+stage);
  clicks.push(id);
  switch(id){
   case "continue":stage=opt.duplicate?"duplicate":"step2";break;
   case "signin":opened=true;break;
   case "no-signin":selected=true;break;
   case "other":extra=true;break;
   case "add-header":header=true;break;
   case "final":if(!selected||!header||name!==fixture.name||url!==fixture.url||hn!=="x-api-key"||hv!==fixture.headerValue)throw Error("incorrect submission fields");added=true;stage="list";break;
   case "open-add":stage="menu";break;
   case "open-menu-item":stage="step1";break;
   case "row":stage="detail";href="https://claude.ai/plugins/yours/id/fixture";break;
   case "remove-menu":stage="confirm";break;
   case "confirm":added=false;stage="list";break;
  }
 }
 function choose(role:string,re?:RegExp,parent?:string):string{
  const has=(s:string)=>typeof re==="string"?re===s:!!re?.test(s);
  if(role==="heading")return "heading";
  if(role==="dialog"||role==="alertdialog")return "dialog";
  if(has("Server URL"))return "url";
  if(has("Name"))return "name";
  if(has("Header name"))return "header-name";
  if(has("Header value"))return "header-value";
  if(has("x-api-key"))return "header-option";
  if(has("Continue"))return "continue";
  if(has("No sign-in"))return "no-signin";
  if(has("Sign-in method"))return "signin";
  if(parent==="main"&&has("More options"))return "more"; if(has("Other options"))return "other";
  if(has("Add extra header"))return "add-header";
  if(parent==="dialog"&&has("Add anyway"))return "final";
  if(parent==="dialog"&&has("Remove"))return "confirm";
  if(has("Add custom connector"))return "open-menu-item";
  if(has("Connect"))return "row-connect";
  if(has("Add"))return "open-add";
  if(has("More options"))return "more";
  if(has("Remove"))return "remove-menu";
  return "missing";
 }
 class L{
  constructor(public ids:string[]){}
  id(){return this.ids.find(visible)??this.ids[0]}
  first(){return this}last(){return this}nth(_n:number){return this}
  or(b:L){return new L([...new Set([...this.ids,...b.ids])])}
  async count(){return this.ids.some(visible)?1:0}
  async click(){click(this.id())}
  async fill(v:string){const id=this.id();if(!visible(id))throw Error("fill missing "+id);fills[id]=v;if(id==="name")name=opt.wrongNameReadback?"wrong fixture":v;if(id==="url")url=v;if(id==="header-value")hv=v}
  async inputValue(){return name}
  async pressSequentially(v:string){if(this.id()!=="header-name")throw Error("wrong header field");hn=v}
  async waitFor(){if(!visible(this.id()))throw Error("fixture not visible")}
  async innerText(){return this.id()==="dialog"?"Remove New fixture?":body().innerText}
  locator(_q:string){return new L(["missing"])}
  getByRole(r:string,o:any={}){return new L([choose(r,o.name,this.id())])}
 }
 const p:any=localPage(body);
 p.goto=async(u:string)=>{href=u;stage=u.includes("modal=add-custom-connector")&&!opt.fallback?"step1":"list"};
 p.url=()=>href;
 p.waitForURL=async(fn:(u:URL)=>boolean)=>{if(!fn(new URL(href)))throw Error("fixture URL unchanged")};
 p.getByRole=(r:string,o:any={})=>new L([choose(r,o.name)]);
 p.getByText=(re:RegExp)=>new L([re.test("Continue anyway")?"warning":re.test("Add custom connector")?"heading":choose("button",re)]);
 p.getByPlaceholder=(re:RegExp)=>new L([choose("textbox",re)]);
 p.getByLabel=(re:RegExp)=>new L([choose("button",re)]);
 p.locator=(q:string)=>new L([q==="main"?"main":"row"]);
 p.keyboard={press:async()=>{throw Error("unexpected key press")}};
 return {ctx:ctx(p),clicks,fills,state};
}
describe("REQ-D024 add and readback against local fixture controls",()=>{
 it("TC-D024-13 sets the new name, authentication and header fields; submits inside dialog and reads back",async()=>{
  const f=dialogFixture({warning:true}),r=await claudeAdapter().add(f.ctx,fixture,"skip");
  expect(r.status).toBe("ok");
  expect(f.clicks).toEqual(["continue","warning","signin","no-signin","other","add-header","header-name","header-option","final"]);
  expect(f.state()).toMatchObject({added:true,name:fixture.name,url:fixture.url,hn:"x-api-key",hv:fixture.headerValue});
 });
 it("TC-D024-14 recognizes the actual duplicate URL wording before attempting credentials or submission",async()=>{
  const f=dialogFixture({duplicate:true}),r=await claudeAdapter().add(f.ctx,fixture,"skip");
  expect(r.status).toBe("error");expect(r.detail).toContain("connector with this URL already exists");
  expect(f.clicks).toEqual(["continue"]);expect(f.state().added).toBe(false);
 });
 it("TC-D024-15 uses the list fallback and supports the old dialog name field",async()=>{
  const f=dialogFixture({fallback:true,old:true}),r=await claudeAdapter().add(f.ctx,fixture,"skip");
  expect(r.status).toBe("ok");expect(f.clicks.slice(0,3)).toEqual(["open-add","open-menu-item","continue"]);
  expect(f.fills.name).toBe(fixture.name);
 });
 it("TC-D024-20 refuses an existing exact entry without clicking or overwriting",async()=>{
  const f=dialogFixture({initiallyAdded:true}),r=await claudeAdapter().add(f.ctx,fixture,"fail");
  expect(r.status).toBe("error");expect(r.detail).toContain("already registered");expect(f.clicks).toEqual([]);expect(f.state().added).toBe(true);
 });
 it("TC-D024-21 refuses missing exact name before any authentication or Add",async()=>{
  const f=dialogFixture({missingName:true});await expect(claudeAdapter().add(f.ctx,fixture,"fail")).rejects.toThrow(/Unverified connector name/);
  expect(f.clicks).toEqual(["continue"]);expect(f.state().added).toBe(false);
 });
 it("TC-D024-22 refuses an incorrect readback before any authentication or Add",async()=>{
  const f=dialogFixture({wrongNameReadback:true});await expect(claudeAdapter().add(f.ctx,fixture,"fail")).rejects.toThrow(/Unverified connector name/);
  expect(f.clicks).toEqual(["continue"]);expect(f.state().added).toBe(false);
 });
 it("TC-D024-16 removes only the explicitly selected local fixture, and reads absence back",async()=>{
  const f=dialogFixture({initiallyAdded:true}),r=await claudeAdapter().remove(f.ctx,fixture);
  expect(r.status).toBe("ok");expect(f.state().added).toBe(false);
  expect(f.clicks).toEqual(["row","more","remove-menu","confirm"]);
 });
});
