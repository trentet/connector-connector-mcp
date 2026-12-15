// Pure ACL validation for a dedicated NEW test-evidence directory, not any
// existing Security/task/service/group ACL. Metadata must come from the gate's
// ordinary own read-only Get-Acl/Get-Item calls, never from signed source itself.
const SYSTEM='S-1-5-18', ADMINS='S-1-5-32-544', TRUSTED_INSTALLER='S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464';
const OWNER_SET=new Set([SYSTEM,ADMINS]);
const FAIL=s=>{throw new Error('FIXTURE_ARTIFACT_TRUST: '+s)};
const MODIFY=0x00000116|0x00000040|0x00010000|0x00040000|0x00080000|0x10000000|0x40000000;
const CHANGE_CHILD=0x00000040|0x00010000|0x00040000|0x00080000|0x10000000|0x40000000;
const READ_REQUIRED=0x00020001; // READ_CONTROL + read data/list
const FULL=0x001f01ff;
const uint=x=>x>>>0;
function checkRule(rule) {
  if(!rule||typeof rule.sid!=='string'||!Number.isInteger(rule.mask)||!['allow','deny'].includes(rule.type)||typeof rule.inheritOnly!=='boolean')FAIL('unknown ACL rule metadata');
}
export function assertProtectedArtifactTrust(meta,exactUserSid) {
  if(!meta||!meta.canonical||meta.reparse||!OWNER_SET.has(meta.ownerSid)||meta.protected!==true||!Array.isArray(meta.rules))FAIL('artifact owner, ACL inheritance or canonical path not protected');
  const grants=new Map();
  for(const r of meta.rules){checkRule(r);if(r.inheritOnly)continue;if(r.type!=='allow'||![SYSTEM,ADMINS,exactUserSid].includes(r.sid))FAIL('unexpected protected artifact ACE');
    const mask=uint(r.mask); if(r.sid===exactUserSid&&(mask&MODIFY))FAIL('limited reader has artifact write/delete/ACL permission');
    grants.set(r.sid,uint((grants.get(r.sid)??0)|mask));
  }
  for(const sid of [SYSTEM,ADMINS])if(((grants.get(sid)??0)&FULL)!==FULL)FAIL('trusted administrator writer missing');
  if(((grants.get(exactUserSid)??0)&READ_REQUIRED)!==READ_REQUIRED)FAIL('exact limited reader not established');
  return true;
}
export function assertProtectedAncestorChain(ancestors) {
  if(!Array.isArray(ancestors)||!ancestors.length)FAIL('missing ancestor path evidence');
  for(const a of ancestors){
    if(!a.canonical||a.reparse||![SYSTEM,ADMINS,TRUSTED_INSTALLER].includes(a.ownerSid)||!Array.isArray(a.rules))FAIL('untrusted ancestor owner or reparse path');
    for(const r of a.rules){checkRule(r);if(r.inheritOnly||r.type!=='allow'||[SYSTEM,ADMINS,TRUSTED_INSTALLER].includes(r.sid))continue;if(uint(r.mask)&CHANGE_CHILD)FAIL('nontrusted ancestor ACE permits root replacement or ACL change');}
  }
  return true;
}
