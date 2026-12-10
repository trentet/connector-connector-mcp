// @reqs ACCT-C17
import { describe,it,expect } from "vitest";
import { generateKeyPairSync,sign } from "node:crypto";
import { lookupAccount,verifyEntry } from "../src/core/accountRegistry.js";
const {privateKey,publicKey}=generateKeyPairSync("ed25519");
const pem=publicKey.export({type:"spki",format:"pem"}).toString();
const site="example.test",account="owner@example.test",method="email",time="2026-12-10T12:00:00Z",id="credential-1";
const sig=sign(null,Buffer.from(JSON.stringify(["account-authorization-v4",site,"",account,method,time,id])),privateKey).toString("base64url");
const entry={name:"account-authorization/"+site,login:{username:account},notes:"service="+site+"\nsign_in_method="+method+"\nissued_at="+time+"\nauth_sig="+sig+"\ncredential_id="+id};
const cred={id,name:"Different credential label",login:{username:account}};
const lookup=(items:any[])=>lookupAccount(site,{listItems:async()=>items,publicKeyPem:async()=>pem});
describe("Signed website credential association",()=>{
 it("accepts the signed ID and site method independent of the default label or method",async()=>{expect(await lookup([entry,cred])).toMatchObject({status:"authorized",credentialId:id,signInMethod:method})});
 it("rejects a missing or different-account credential",async()=>{expect((await lookup([entry])).status).toBe("tampered");expect((await lookup([entry,{...cred,login:{username:"other@example.test"}}])).status).toBe("tampered")});
 it("rejects changes to the credential ID, method, and removal of the ID",()=>{for(const notes of [entry.notes.replace(id,"other-id"),entry.notes.replace("sign_in_method=email","sign_in_method=google"),entry.notes.replace("\ncredential_id="+id,"")]) expect(verifyEntry(site,{...entry,notes},pem).status).toBe("tampered")});
});
import { assertLoginAccount,registryIdentity } from "../src/core/accountChoice.js";
it("uses the signed per-site method, and refuses another credential with the same username",async()=>{const deps={lookup:async()=>lookup([entry,cred]),listVaultLogins:async()=>[{label:"right",method:"google"}]};expect(await registryIdentity(site,{email:account},deps)).toEqual({email:account,provider:"email"});await expect(assertLoginAccount({service:site,label:"wrong",username:account,expected:account,credentialId:"other"},deps)).rejects.toThrow();expect(await assertLoginAccount({service:site,label:"right",username:account,expected:account,credentialId:id},deps)).toBe("email")});

it("uses a caller-specific v4 mapping and never falls back if that mapping is tampered",async()=>{
 const caller="testcaller", scopedId="scoped-credential";
 const scopedSig=sign(null,Buffer.from(JSON.stringify(["account-authorization-v4",site,caller,account,"google",time,scopedId])),privateKey).toString("base64url");
 const scoped={name:entry.name+"#"+caller,login:{username:account},notes:"service="+site+"\ncaller="+caller+"\nsign_in_method=google\nissued_at="+time+"\nauth_sig="+scopedSig+"\ncredential_id="+scopedId};
 const other={id:scopedId,name:"scoped credential",login:{username:account}};
 const source=(s:any)=>({listItems:async()=>[entry,cred,s,other],publicKeyPem:async()=>pem});
 expect(await lookupAccount(site,source(scoped),caller)).toMatchObject({status:"authorized",scope:"caller",credentialId:scopedId,signInMethod:"google"});
 expect(await lookupAccount(site,source(scoped),"another")).toMatchObject({status:"authorized",scope:"service",credentialId:id});
 expect(await lookupAccount(site,source({...scoped,notes:scoped.notes.replace(scopedId,id)}),caller)).toMatchObject({status:"tampered",scope:"caller"});
});
