import { execFileSync } from 'node:child_process';
import { MAX_REQUEST_MS } from './attestation.mjs';
const fail=s=>new Error('FIXTURE_OBSERVER_PIPE: '+s);
const MAX_BYTES=16384;
// Name is derived ONLY from the protected trusted source. Never accept a caller
// supplied pipe path. Tests can separately inject a fake exchange adapter.
export function localPipeName(source) {
 if(!source||!/^[a-f0-9]{64}$/.test(source.sessionId))throw fail('invalid protected observer session');
 return '\\\\.\\pipe\\helm-cc-fixture-native-auth-'+source.sessionId;
}
export function decodeSingleLine(bytes,max=MAX_BYTES) {
 const data=Buffer.isBuffer(bytes)?bytes:Buffer.from(bytes);
 if(!data.length||data.length>max||data[data.length-1]!==10||data.subarray(0,-1).includes(10)||data.subarray(0,-1).includes(13))throw fail('missing, oversized or multi-message framing');
 try{return JSON.parse(data.subarray(0,-1).toString('utf8'));}catch{throw fail('invalid JSON message');}
}
// .NET's exact PipeAccessRights overload is present on the actual KPC
// Windows PowerShell runtime (read-only query job_mxofgyol38a9750b).
// Do not ask for GENERIC_WRITE: it can imply CreateNewInstance.
// PowerShell is a limited child of the exact verified Node observer-client.
const SYSTEM_PS='C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
const TRANSFER=String.raw`
$ErrorActionPreference='Stop'
$phase='input'
try {
$envelope=[Console]::In.ReadToEnd()|ConvertFrom-Json
if($envelope.sessionId -notmatch '^[a-f0-9]{64}$' -or $envelope.deadlineMs -lt 1 -or $envelope.deadlineMs -gt 15000){throw 'Invalid protected pipe exchange data'}
$name='helm-cc-fixture-native-auth-'+$envelope.sessionId
$bytes=[Text.UTF8Encoding]::new($false,$true).GetBytes($envelope.request+[char]10)
if(!$bytes.Length -or $bytes.Length -gt 16384){throw 'Oversized request'}
$phase='construct'
$rights=[IO.Pipes.PipeAccessRights]::ReadWrite
$pipe=[IO.Pipes.NamedPipeClientStream]::new('.',$name,$rights,[IO.Pipes.PipeOptions]::Asynchronous,[Security.Principal.TokenImpersonationLevel]::Anonymous,[IO.HandleInheritability]::None)
$ms=[IO.MemoryStream]::new()
try{
 $deadline=[DateTime]::UtcNow.AddMilliseconds([int]$envelope.deadlineMs)
 $phase='connect'
 $pipe.Connect([int]$envelope.deadlineMs)
 $phase='write'
 $w=$pipe.WriteAsync($bytes,0,$bytes.Length)
 if(!$w.Wait([Math]::Max(1,[int]($deadline-[DateTime]::UtcNow).TotalMilliseconds))){throw 'Request deadline'}
 $phase='read'
 $buf=New-Object byte[] 1024
 while([DateTime]::UtcNow -lt $deadline){
  $r=$pipe.ReadAsync($buf,0,$buf.Length)
  if(!$r.Wait([Math]::Max(1,[int]($deadline-[DateTime]::UtcNow).TotalMilliseconds))){throw 'Reply deadline'}
  $n=$r.Result;if($n -lt 1){throw 'Reply disconnected'}
  for($i=0;$i -lt $n;$i++){
   $ms.WriteByte($buf[$i]);if($ms.Length -gt 16384){throw 'Oversized response'}
   if($buf[$i] -eq 10){
    if($i -ne $n-1){throw 'Extra reply frames'}
    [Console]::Out.Write([Text.UTF8Encoding]::new($false,$true).GetString($ms.ToArray()))
    return
   }
  }
 }
 throw 'Reply expired'
}finally{$ms.Dispose();$pipe.Dispose()}
}catch{[Console]::Error.WriteLine('HELM_PIPE_DIAG:'+$phase+':'+$_.Exception.GetType().Name+':'+$_.Exception.HResult);exit 1}
`;
// Only a fixed stage, exception type and numeric HRESULT may leave the transport.
// Request, command lines and raw stderr are never exported.
export function transportFailureCode(error) {
 const out=Buffer.isBuffer(error?.stderr)?error.stderr.toString('utf8'):typeof error?.stderr==='string'?error.stderr:'';
 const matches=Array.from(out.matchAll(/(?:^|\r?\n)HELM_PIPE_DIAG:(input|construct|connect|write|read):([A-Za-z][A-Za-z0-9]{0,63}):(-?\d{1,11})(?=\r?\n|$)/g));
 if(matches.length===1)return matches[0].slice(1).join(':');
 return ['ETIMEDOUT','ENOENT','EACCES','EINVAL','ENOBUFS','ERR_UNKNOWN_ENCODING'].includes(error?.code)?error.code:'unclassified';
}
// Node 24 Windows rejects the pseudo-encoding 'buffer' for string stdin.
// Explicit UTF-8 bytes and omitted encoding work without text transformation.
export function pipeExchangeOptions(payload,deadlineMs) {
 return {input:Buffer.from(JSON.stringify(payload),'utf8'),stdio:['pipe','pipe','pipe'],windowsHide:true,timeout:deadlineMs,maxBuffer:MAX_BYTES*2};
}
export async function requestOverLocalPipe(source,request,now=Date.now()) {
 if(process.platform!=='win32')throw fail('Windows local named pipe required');
 localPipeName(source);
 const deadlineMs=request.requestedAtMs+MAX_REQUEST_MS-now;
 const encoded=JSON.stringify(request);
 if(Buffer.byteLength(encoded)>MAX_BYTES||deadlineMs<1||deadlineMs>MAX_REQUEST_MS)throw fail('invalid or expired challenge');
 // Exact request through stdin (not command line), no path or script supplied
 // by caller, no credential, no impersonation, no write to protected source.
 try{
   const stdout=execFileSync(SYSTEM_PS,['-NoProfile','-NonInteractive','-Command',TRANSFER],pipeExchangeOptions({sessionId:source.sessionId,deadlineMs,request:encoded},deadlineMs));
   return decodeSingleLine(stdout);
 }catch(error){throw fail('exact local protected observer unavailable or response refused ('+transportFailureCode(error)+')');}
}
