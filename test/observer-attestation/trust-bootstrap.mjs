// Test-only Windows source verification. No ACL writes, no impersonation,
// no source trust based on caller-supplied paths or environment.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { assertProtectedArtifactTrust, assertProtectedAncestorChain } from './artifact-trust.mjs';

const fail=s=>{throw new Error('FIXTURE_OBSERVER_BOOTSTRAP: '+s)};
const SID=/^S-1-5-21-\d+-\d+-\d+-\d+$/;
const canonical=p=>path.win32.normalize(p).toLowerCase();
const ROOT_NAME='cc-fixture-native-auth-attestation';
const readMetadata=String.raw`
$ErrorActionPreference='Stop'
$id=[Security.Principal.WindowsIdentity]::GetCurrent()
$uid=$id.User.Value
if($uid -notmatch '^S-1-5-21-\d+-\d+-\d+-\d+$'){throw 'Not exact local Windows account'}
$hostName=[Environment]::MachineName
if($id.Name.Split('\')[0] -ine $hostName){throw 'Exact local account not established'}
$programData=[Environment]::GetFolderPath([Environment+SpecialFolder]::CommonApplicationData)
$base=Join-Path $programData 'HELM'
$root=Join-Path $base 'cc-fixture-native-auth-attestation'
$subject=Join-Path $root $uid
$source=Join-Path $subject 'source.json'
function ReadMeta($p) {
 $f=Get-Item -LiteralPath $p -Force -ErrorAction Stop
 $a=Get-Acl -LiteralPath $p -ErrorAction Stop
 $r=@($a.Access|ForEach-Object {[pscustomobject]@{sid=$_.IdentityReference.Translate([Security.Principal.SecurityIdentifier]).Value;mask=[int]$_.FileSystemRights;type=$_.AccessControlType.ToString().ToLowerInvariant();inheritOnly=[bool]($_.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly)}})
 [pscustomobject]@{path=$f.FullName;canonical=($f.FullName -ieq [IO.Path]::GetFullPath($p));reparse=[bool]($f.Attributes -band [IO.FileAttributes]::ReparsePoint);ownerSid=$a.GetOwner([Security.Principal.SecurityIdentifier]).Value;protected=$a.AreAccessRulesProtected;rules=$r;isDirectory=$f.PSIsContainer}
}
$drive=[IO.Path]::GetPathRoot($programData)
$ancestors=@(ReadMeta $drive; ReadMeta $programData; ReadMeta $base)
$artifacts=@(ReadMeta $root;ReadMeta $subject;ReadMeta $source;ReadMeta (Join-Path $subject 'proof-patchright.json');ReadMeta (Join-Path $subject 'proof-raw.json'))
[pscustomobject]@{identity=$id.Name;host=$hostName;sid=$uid;programData=$programData;sourcePath=$source;ancestors=$ancestors;artifacts=$artifacts}|ConvertTo-Json -Compress -Depth 8
`;
export function inspectWindowsArtifactTrust() {
  if(process.platform!=='win32')fail('Windows trust inspection required');
  try{return JSON.parse(execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',readMetadata],{encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe'],timeout:10000}));}catch{fail('independent protected artifact metadata unavailable');}
}
export function validateBootstrapMetadata(meta) {
  if(!meta||!SID.test(meta.sid)||!meta.host||!meta.identity||!meta.programData||!path.win32.isAbsolute(meta.programData)||!Array.isArray(meta.ancestors)||meta.ancestors.length!==3||!Array.isArray(meta.artifacts)||meta.artifacts.length!==5)fail('wrong identity or missing path chain');
  if(meta.identity.split('\\')[0].toUpperCase()!==meta.host.toUpperCase())fail('not exact local user');
  const base=path.win32.join(meta.programData,'HELM');
  const root=path.win32.join(base,ROOT_NAME);
  const subject=path.win32.join(root,meta.sid);
  const source=path.win32.join(subject,'source.json');
  const expectedAncestors=[path.win32.parse(meta.programData).root,meta.programData,base];
  const proofPaths={patchright:path.win32.join(subject,'proof-patchright.json'),raw:path.win32.join(subject,'proof-raw.json')};
  const expectedArtifacts=[root,subject,source,proofPaths.patchright,proofPaths.raw];
  if(meta.ancestors.some((a,i)=>canonical(a.path)!==canonical(expectedAncestors[i])||a.isDirectory!==true)||meta.artifacts.some((a,i)=>canonical(a.path)!==canonical(expectedArtifacts[i])||a.isDirectory!==(i<2))||canonical(meta.sourcePath)!==canonical(source))fail('source path differs from deterministic protected path');
  assertProtectedAncestorChain(meta.ancestors);
  for(const a of meta.artifacts)assertProtectedArtifactTrust(a,meta.sid);
  return {host:meta.host,identity:meta.identity,sid:meta.sid,sourcePath:source,proofPaths};
}
// Win32_Process creation metadata is readable for the ordinary filtered token;
// Get-Process.StartTime is null for the protected observer on the actual host.
// Exact PID/creation instant is still required; no access or ACL change.
export function validateObserverProcessIdentity(meta,source) {
  if(!meta||meta.pid!==source?.observerPid||typeof meta.name!=='string'||meta.name.toLowerCase()!=='node.exe'||!Number.isSafeInteger(meta.startedAtMs)||meta.startedAtMs!==source?.observerStartedAtMs)fail('observer start identity mismatch');
  return meta.startedAtMs;
}
export function readActualObserverSource() {
  const identity=validateBootstrapMetadata(inspectWindowsArtifactTrust());
  const p=identity.sourcePath;
  // The protected directory/owner/ACE chain was verified before any key read.
  let source;
  try{
    if(canonical(fs.realpathSync(p))!==canonical(p))fail('protected source resolved through reparse path');
    if(!fs.statSync(p).isFile()||fs.statSync(p).size>10000)fail('invalid protected source file');
    source=JSON.parse(fs.readFileSync(p,'utf8'));
  }catch{fail('protected source key unreadable or changed');}
  // Re-read ACL/owner/path before using key; a limited caller cannot replace
  // any verified protected component in between.
  const after=validateBootstrapMetadata(inspectWindowsArtifactTrust());
  if(after.sid!==identity.sid||canonical(after.sourcePath)!==canonical(p))fail('protected source trust changed');
  const pid=source?.observerPid;
  if(!Number.isSafeInteger(pid)||pid<=0)fail('invalid protected observer process identifier');
  let processMetadata;
  const cmd=`$ErrorActionPreference='Stop'; $p=@(Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}' -ErrorAction Stop); if($p.Count -ne 1 -or !$p[0].CreationDate){throw 'Exact process creation metadata unavailable'}; [pscustomobject]@{pid=[int]$p[0].ProcessId;name=$p[0].Name;startedAtMs=[DateTimeOffset]::new($p[0].CreationDate.ToUniversalTime()).ToUnixTimeMilliseconds()}|ConvertTo-Json -Compress`;
  try{processMetadata=JSON.parse(execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',cmd],{encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe'],timeout:5000}).trim());}catch{fail('bounded observer unavailable');}
  const start=validateObserverProcessIdentity(processMetadata,source);
  return {source,identity,verifiedObserverPid:pid,verifiedObserverStartedAtMs:start};
}
