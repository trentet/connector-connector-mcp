// @reqs ACCT-C14 ACCT-C02 ACCT-C10 REQ-D026
import type { Page } from "patchright";
import type { AdapterContext } from "./types.js";
import { accountCredential } from "../browser/signin.js";
import { advanceOneStep, assertGoogleAccount, loadConsentSpec } from "../browser/googleConsent.js";
import { loadIdentityProbes, type PlatformIdentity } from "../browser/identity.js";
import { sleep } from "../browser/dom.js";
import * as account from "../core/accountChoice.js";

type SessionState = { kind: "signed-out" } | { kind: "signed-in"; identity: PlatformIdentity } | { kind: "unknown" };
type LoginSpec = { loginUrl: string; login: { continueWithGoogle: string } };
const origin = (p: Page) => { try { return new URL(p.url()).origin; } catch { return ""; } };

/** A failed account read is NOT evidence of logout. Only the observed empty
 * native session and visible sign-in controls establish a signed-out state. */
export async function chatGPTSessionState(page: Page): Promise<SessionState> {
  const p = loadIdentityProbes().chatgpt;
  if (!p?.fetch || !p.emailField || origin(page) !== "https://chatgpt.com" || new URL(p.fetch).origin !== "https://chatgpt.com") return {kind:"unknown"};
  const result = await page.evaluate(async ({url,emailField,providerField,statusField}) => {
    try {
      const res = await fetch(url, {credentials:"include",redirect:"error",cache:"no-store"});
      if (!res.ok || !(res.headers.get("content-type")??"").includes("application/json")) return null;
      const body = await res.json();
      const pick = (o: unknown, field?: string): unknown => field?.split(".").reduce<unknown>((v,k)=>v && typeof v==="object"?(v as Record<string,unknown>)[k]:undefined,o);
      const email=pick(body,emailField), provider=pick(body,providerField), status=pick(body,statusField);
      const signedOut = body && typeof body === "object" && !Array.isArray(body) && Object.keys(body).length===0;
      const loginVisible = [...document.querySelectorAll("button,a")].some(e=>/^(log in|sign in)$/i.test(e.textContent?.trim()??"") && e.getClientRects().length>0);
      return {email:typeof email==="string"?email:undefined,providerRaw:typeof provider==="number"||typeof provider==="string"?String(provider):undefined,status:typeof status==="string"?status:undefined,signedOut: !!signedOut && loginVisible};
    } catch {return null;}
  },{url:p.fetch,emailField:p.emailField,providerField:p.providerField,statusField:p.statusField}).catch(()=>null);
  if(result?.email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(result.email)){
    if(p.statusField && result.status!==undefined && result.status!==(p.okStatus??"authenticated"))return {kind:"unknown"};
    const raw=result.providerRaw?.trim();
    const provider=raw?(p.providerMap?.[raw.toUpperCase()]??p.providerMap?.[raw]):undefined;
    return {kind:"signed-in",identity:{email:result.email,...(provider?{provider}: {})}};
  }
  return result?.signedOut ? {kind:"signed-out"} : {kind:"unknown"};
}

/** Recover only a positively signed-out named account through the existing
 * Google sign-in driver. No changes to the runner's final identity guard. */
export async function ensureChatGPTSignedIn(ctx:AdapterContext,spec:LoginSpec):Promise<void>{
  const acc=ctx.account;
  if(!acc?.email || !acc.platforms.includes("chatgpt"))throw new account.AccountNotAuthorizedError("a named ChatGPT account is required");
  const expected=await account.registryIdentity("chatgpt",account.expectedIdentity(acc,"chatgpt"));
  if(expected.provider!=="google")throw new account.AccountNotAuthorizedError("the recorded ChatGPT sign-in method is not Google");
  const s=await ctx.session(), page=s.page;
  const state=await chatGPTSessionState(page);
  if(state.kind==="signed-in"){account.assertSameIdentity("chatgpt",expected,state.identity);return;}
  if(state.kind!=="signed-out")throw new account.AccountNotAuthorizedError("ChatGPT logout is not verified; not starting sign-in");
  if(!acc.signIn?.google?.vaultLabel)throw new account.AccountNotAuthorizedError("the named account has no Google credential reference");
  const cred=await accountCredential(acc,0);
  if(!cred.username || !cred.password)throw new account.AccountNotAuthorizedError("the named Google login is incomplete");
  const method=await account.assertLoginAccount({service:"chatgpt.com",label:acc.signIn.google.vaultLabel,username:cred.username,expected:acc.email});
  if(method!=="google")throw new account.AccountNotAuthorizedError("explicit Google account authorization is required");
  const login=new URL(spec.loginUrl);
  if(login.origin!=="https://chatgpt.com"||login.pathname!=="/auth/login")throw Error("Unexpected ChatGPT login URL");
  const g=loadConsentSpec(), before=new Set(s.context.pages());
  const owned=()=>s.context.pages().filter(p=>!p.isClosed()&&(p===page||!before.has(p)));
  try {
    await page.goto(login.href,{waitUntil:"domcontentloaded",timeout:30000});
    if(origin(page)!=="https://chatgpt.com" && origin(page)!=="https://auth.openai.com")throw Error("Unexpected login origin");
    const button=page.getByRole("button",{name:new RegExp(spec.login.continueWithGoogle,"i")});
    await button.first().waitFor({state:"visible",timeout:15000});
    if(await button.count()!==1)throw Error("Google sign-in control ambiguous");
    await button.click({timeout:10000});
    let last="",same=0;
    const deadline=Date.now()+Math.min(g.limits.overallTimeoutMs,90000);
    while(Date.now()<deadline){
      const pages=owned();
      const gp=pages.filter(p=>origin(p)==="https://accounts.google.com");
      if(gp.length>1)throw Error("Ambiguous Google sign-in pages");
      if(gp.length===1){
        const p=gp[0];
        // No challenge bypass or blind password submission on a wrong account.
        if(new URL(p.url()).pathname.includes(g.paths.challenge) && !new URL(p.url()).pathname.includes(g.paths.totpChallenge) && !(await p.locator(g.passwordInput).first().isVisible().catch(()=>false)))throw Error("Google verification requires direct account-owner action");
        if(await p.locator(g.passwordInput).first().isVisible().catch(()=>false) || new URL(p.url()).pathname.includes(g.paths.totpChallenge)) await assertGoogleAccount(p,g,cred.username);
        const step=await advanceOneStep(p,cred,g,"signin");
        const at=new URL(p.url()).pathname;
        same=at===last?same+1:0;last=at;
        if(same>=g.limits.sameUrlStreak)throw Error(step?"Google sign-in did not progress":"Google sign-in requires review");
      }else{
        for(const p of pages){
          const o=origin(p);
          if(o==="https://chatgpt.com"){
            const after=await chatGPTSessionState(p);
            if(after.kind==="signed-in"){
              account.assertSameAccount("chatgpt",expected.email,after.identity.email);
              // The runner still checks the actual provider, never inferred here.
              // Only the fully verified runner may mark this platform touched.
              return;
            }
          } else if(o && o!=="https://auth.openai.com")throw Error("Unexpected sign-in origin; stopped");
          if(o==="https://auth.openai.com" && /mfa|challenge|verify|verification/i.test(new URL(p.url()).pathname))throw Error("OpenAI verification requires direct account-owner action");
        }
      }
      await sleep(g.limits.settleMs);
    }
    throw Error("ChatGPT sign-in did not finish before the bounded timeout");
  }catch(e){
    // No authentication screenshots, credential strings, or full callback URLs.
    const msg=e instanceof Error?e.message:"unknown";
    const safe=["Unexpected login origin","Google sign-in control ambiguous","Ambiguous Google sign-in pages","Google verification requires direct account-owner action","Google sign-in did not progress","Google sign-in requires review","Unexpected sign-in origin; stopped","OpenAI verification requires direct account-owner action","ChatGPT sign-in did not finish before the bounded timeout"];
    if(e instanceof account.AccountNotAuthorizedError||e instanceof account.AccountMismatchError)throw e;
    throw Error(safe.includes(msg)?msg:"ChatGPT sign-in failed at a guarded browser step");
  }
}
