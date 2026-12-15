// @reqs REQ-D024
// Local-only real Chromium fixture for the form observed in issue #135.
import type { Browser } from "patchright";
import { launchFixtureChromium } from "./fixture-browser.mjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { configureClaudeAuthDropdown } from "../src/adapters/claude-auth-dropdown.js";
import type { ResolvedConnector } from "../src/adapters/types.js";
let browser: Browser;
beforeAll(async()=>{ browser=await launchFixtureChromium({headless:true}); }, 60000);
// Browser shutdown on W540 exceeded 10 s under concurrent fixture load; retain a bounded teardown.
afterAll(async()=>{await browser?.close()}, 30000);
const html = (missing=false) => '<div role="dialog"><button role="combobox" id="method">Detect when connecting</button><div id="fields"></div><button id="submit">Add</button></div><div id="menu"></div><script>'+
'document.getElementById("submit").setAttribute("data-click-count","0"); document.getElementById("submit").onclick=()=>document.getElementById("submit").setAttribute("data-click-count","1"); const menu=document.getElementById("menu"),method=document.getElementById("method");'+
'const choices=(names,select)=>{menu.replaceChildren(); for(const name of names){const e=document.createElement("div");e.setAttribute("role","option");e.textContent=name;e.onclick=()=>{menu.replaceChildren();select(name)};menu.appendChild(e)}};'+
'method.onclick=()=>choices(["API key Claude sends your key with every request.","No sign-in For servers that work without an account or key.","OAuth You sign in to the service with your own account."], n=>{method.textContent=n.startsWith("API key")?"API key":n.startsWith("OAuth")?"OAuth":"No sign-in";if(method.textContent==="API key"){document.getElementById("fields").innerHTML=\'<input type="password" placeholder="Paste your API key"><button role="combobox" id="send">Authorization: Bearer</button>\';const send=document.getElementById("send");send.onclick=()=>choices(["Authorization: Bearer",'+(missing?'':'"x-api-key",')+'"api-key"],v=>{send.textContent=v});}});</script>';
const c={def:{auth:{mode:"header", headerName:"x-api-key"}},headerValue:"local-fixture-no-real-credential"} as ResolvedConnector;
describe("current Claude auth UI on local Chromium only",()=>{
  it("actual locator clicks and exact input value for x-api-key, no submit",async()=>{
    const context=await browser.newContext();await context.route("**/*",r=>r.abort());try{
      const page=await context.newPage();await page.setContent(html());
      expect(await configureClaudeAuthDropdown(page,page.getByRole("dialog"),c)).toBe(true);
      expect(await page.locator("#method").innerText()).toBe("API key");
      expect(await page.locator("#send").innerText()).toBe("x-api-key");
      expect(await page.locator("input").inputValue()).toBe(c.headerValue);
      expect(await page.locator("#submit").getAttribute("data-click-count")).toBe("0");
    }finally{await context.close()}
  },20000);
  it("missing x-api-key stops before credential or final submission in real DOM",async()=>{
    const context=await browser.newContext();await context.route("**/*",r=>r.abort());try{
      const page=await context.newPage();await page.setContent(html(true));
      await expect(configureClaudeAuthDropdown(page,page.getByRole("dialog"),c)).rejects.toThrow("exact header option");
      expect(await page.locator("input").inputValue()).toBe("");
      expect(await page.locator("#submit").getAttribute("data-click-count")).toBe("0");
    }finally{await context.close()}
  },20000);
});
