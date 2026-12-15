// Fixture-only restricted-reader verifier. CLI outputs an acceptance record
// (not a browser launch). The synchronous fixture wrapper must throw if this
// exits nonzero, including unavailable broker or rejected response.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { chromium } from 'patchright';
import { featureFlagDigest, makeChallenge, proofDigest, verifyFreshObservation } from './attestation.mjs';
import { readActualObserverSource } from './trust-bootstrap.mjs';
import { requestOverLocalPipe } from './local-pipe.mjs';
import { fixtureIdentity, patchrightFixtureState, resolveCacheChromium, validateWindowsProof } from '../fixture-native-auth.mjs';

const fail=s=>{throw new Error('FIXTURE_NATIVE_OBSERVER_CLIENT: '+s)};
if(process.platform!=='win32')fail('Windows limited fixture verifier only');
const [mode,qualification]=process.argv.slice(2);
if(!['patchright','raw'].includes(mode)||qualification!==undefined&&qualification!=='--qualification-only')fail('exact fixture mode required');
const actualHead=execFileSync('git',['rev-parse','HEAD'],{cwd:process.cwd(),windowsHide:true,encoding:'utf8',timeout:5000}).trim();
if(!/^[a-f0-9]{40}$/.test(actualHead))fail('exact fixture source head unavailable');
const trusted=readActualObserverSource();
const {source,identity}=trusted;
const cache=path.join(os.homedir(),'AppData','Local','ms-playwright');
const executable=resolveCacheChromium(chromium.executablePath(),cache);
const core=patchrightFixtureState();
const expected=fixtureIdentity(executable,mode,core);
const proofPath=identity.proofPaths[mode];
if(path.win32.normalize(fs.realpathSync(proofPath)).toLowerCase()!==path.win32.normalize(proofPath).toLowerCase())fail('protected mode proof path changed');
const proofBytes=fs.readFileSync(proofPath);
if(proofBytes.length>50_000)fail('measured proof size invalid');
const proof=JSON.parse(proofBytes.toString('utf8'));
const binding={head:actualHead,mode,host:identity.host,identity:identity.identity,sid:identity.sid,proofSha256:proofDigest(proofBytes),browserSha256:expected.browserSha256,coreSha256:expected.coreSha256,flagsSha256:featureFlagDigest(expected.flags)};
const prior={...binding,securityRecord:proof?.after?.securityRecord,lastFailureRecord:proof?.after?.lastFailureRecord,lastFailureAtMs:proof?.after?.lastFailureAt===null?null:Date.parse(proof?.after?.lastFailureAt),windowMinutes:proof?.after?.windowMinutes};
// Normal actual fixture launches must descend from the exact pinned ordinary
// scheduled gate worker, same local account/head. A controlled read-only
// qualification mode never launches anything and cannot return launch approval.
if(qualification!== '--qualification-only'){
 const ps=`
$ErrorActionPreference='Stop'
$id=[Security.Principal.WindowsIdentity]::GetCurrent()
$principal=New-Object Security.Principal.WindowsPrincipal($id)
if($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){throw 'This verifier is for the ordinary limited official gate only'}
$base=Join-Path ([Environment]::GetFolderPath([Environment+SpecialFolder]::CommonApplicationData)) 'HELM\\cc-req-gate'
$pinned=Join-Path $base 'pinned'
$script=Join-Path $pinned 'scripts\\change-gate.mjs'
$poster=Join-Path $pinned 'scripts\\status-poster.mjs'
$node='C:\\Program Files\\nodejs\\node.exe'
$repo=Join-Path (Join-Path $base 'wt') '${actualHead.slice(0,12)}'
$out=Join-Path (Join-Path $base 'wt') '${actualHead.slice(0,12)}.json'
$head='${actualHead}'
$task=Get-ScheduledTask -TaskName 'cc-req-gate Status Poster' -ErrorAction Stop
if($task.State -ne 'Running' -or $task.Principal.RunLevel -ne 'Limited' -or $task.Principal.LogonType -ne 'Interactive' -or ($task.Principal.UserId -ine $id.Name -and $task.Principal.UserId -ine ($id.Name.Split('\\')[1]))){throw 'Exact ordinary scheduled task not established'}
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class FixtureArgv {
 [DllImport("shell32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
 public static extern IntPtr CommandLineToArgvW(string cmd, out int n);
 [DllImport("kernel32.dll")] public static extern IntPtr LocalFree(IntPtr p);
 public static string[] Parse(string cmd) {
  if (String.IsNullOrEmpty(cmd)) throw new ArgumentException("Missing process argv");
  int n; IntPtr p=CommandLineToArgvW(cmd,out n);
  if(p==IntPtr.Zero || n<1 || n>64){if(p!=IntPtr.Zero)LocalFree(p);throw new ArgumentException("Invalid process argv");}
  try { var a=new string[n];for(int i=0;i<n;i++)a[i]=Marshal.PtrToStringUni(Marshal.ReadIntPtr(p,i*IntPtr.Size));return a; }
  finally{LocalFree(p);}
 }
}
'@
function SameArgs($actual,$expected){
 if($actual.Count -ne $expected.Count){return $false}
 for($i=0;$i -lt $expected.Count;$i++){if($actual[$i] -cne $expected[$i]){return $false}}
 return $true
}
function AssertOwner($p){
 $u=Invoke-CimMethod -InputObject $p -MethodName GetOwner
 if($u.ReturnValue -ne 0 -or ("$($u.Domain)\\$($u.User)") -ine $id.Name){throw 'Gate owner mismatch'}
}
$map=@{};Get-CimInstance Win32_Process|ForEach-Object {$map[[int]$_.ProcessId]=$_}
$next=${process.pid};$found=$false;$previous=$null
for($i=0;$i -lt 16 -and $map.ContainsKey($next);$i++){
 $p=$map[$next];AssertOwner $p
 if($previous -and $p.CreationDate -gt $previous.CreationDate){throw 'Gate ancestry PID reuse'}
 if($p.ExecutablePath -ieq $node){
  $av=[FixtureArgv]::Parse($p.CommandLine)
  if($av.Count -ge 2 -and $av[1] -ieq $script){
   $expected=@('--repo',$repo,'--base','origin/main','--head',$head,'--out',$out,'--pinned',$pinned)
   if(!(SameArgs @($av|Select-Object -Skip 2) $expected)){throw 'Exact pinned gate arguments mismatch'}
   $parent=[int]$p.ParentProcessId
   if(!$map.ContainsKey($parent)){throw 'Exact poster parent unavailable'}
   $pp=$map[$parent];AssertOwner $pp
   if($pp.ExecutablePath -ine $node -or $pp.CreationDate -gt $p.CreationDate){throw 'Exact poster native executable/creation mismatch'}
   $pv=[FixtureArgv]::Parse($pp.CommandLine)
   if($pv.Count -ne 4 -or $pv[1] -ine $poster -or !(SameArgs @($pv|Select-Object -Skip 2) @('--home',$base))){throw 'Exact pinned poster arguments mismatch'}
   $found=$true;break
  }
 }
 $previous=$p;$next=[int]$p.ParentProcessId
}
if(!$found){throw 'Exact pinned gate process lineage unavailable'}
[pscustomobject]@{repo=$repo;head=$head;identity=$id.Name;gatePid=$p.ProcessId;posterPid=$pp.ProcessId}|ConvertTo-Json -Compress
`;
 let gate;try{gate=JSON.parse(execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',ps],{encoding:'utf8',stdio:['ignore','pipe','pipe'],windowsHide:true,timeout:10000}));}catch{fail('exact limited scheduled gate lineage not established');}
 if(path.win32.normalize(gate.repo).toLowerCase()!==path.win32.normalize(process.cwd()).toLowerCase()||gate.head!==actualHead||gate.identity.toUpperCase()!==identity.identity.toUpperCase())fail('exact pinned gate checkout or identity mismatch');
}
const q=makeChallenge(binding);
const result=await requestOverLocalPipe(source,q);
if(!result||result.ok!==true)fail('authorized observer refused the exact native request');
const observed=verifyFreshObservation(result.envelope,q,source,{host:identity.host,identity:identity.identity,sid:identity.sid,head:actualHead,observerPid:trusted.verifiedObserverPid,observerStartedAtMs:trusted.verifiedObserverStartedAtMs,sessionId:source.sessionId,keyId:source.keyId,liveReadOnlyObserver:true,protectedArtifactTrust:true},prior,new Set());
const current={at:new Date(observed.sampledAtMs).toISOString(),host:observed.host,identity:observed.identity,locked:observed.locked,status:observed.status,securityRecord:observed.securityRecord,lastFailureRecord:observed.lastFailureRecord,lastFailureAt:observed.lastFailureAtMs===null?null:new Date(observed.lastFailureAtMs).toISOString(),windowMinutes:observed.windowMinutes};
validateWindowsProof(proof,current,expected);
console.log(JSON.stringify({ok:true,qualificationOnly:qualification==='--qualification-only',head:actualHead,mode,observerSession:source.sessionId,lastFailureRecord:observed.lastFailureRecord,sampledAtMs:observed.sampledAtMs,browserSha256:expected.browserSha256,coreSha256:expected.coreSha256,flagsSha256:binding.flagsSha256,executablePath:expected.executablePath}));
