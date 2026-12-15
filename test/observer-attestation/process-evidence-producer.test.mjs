import assert from 'node:assert/strict';
import {test} from 'vitest';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {produceProcessEvidenceV2 as produce} from './process-evidence-producer.mjs';
import {validateProcessEvidenceV2 as privileged} from './trusted-observer-signer.mjs';
import {syntheticV2} from './synthetic-process-evidence-v2.mjs';
const end=Date.parse('2026-12-15T10:00:00Z');
function input(mode='patchright'){
 const sample={at:new Date(end).toISOString(),securityRecord:100,lastFailureRecord:4,lastFailureAt:new Date(end-7200000).toISOString(),windowMinutes:30};
 const p=syntheticV2({mode,flags:'--disable-features=A',executablePath:'C:\\cache\\chrome.exe',before:{...sample,securityRecord:90},after:sample});
 const {processEvidence:t,...proof}=p,l=t.launcher;
 return {proof,reviewed:{mode,cacheRoot:'C:\\cache',launcherPath:l.path,launcherSha256:l.sha256,launcherArgvSha256:l.argvSha256,profilePath:l.profilePath,marker:l.marker},
 observed:{mode,launcher:l.process,launcherPath:l.path,launcherSha256:l.sha256,launcherArgvSha256:l.argvSha256,browser:t.root,browserPath:proof.executablePath,browserFlags:proof.flags,profilePath:l.profilePath,marker:l.marker,browserProcessCount:1},
 trace:{source:t.source,startedMs:t.startedMs,endedMs:t.endedMs,eventsLost:0,buffersLost:0,rows:t.events.map(({kind,atMs,process,parent,path})=>({kind,atMs,process,parent,path}))},
 job:t.job,baselineCache:t.baselineCache,finalCache:t.finalCache,nativeSamples:t.nativeSamples};
}
const reject=(mutate,why)=>{const x=input();mutate(x);assert.throws(()=>produce(x),why);};
test('REQ-G003 maps observed Patchright wrapper/browser and all exits to independently verified proof',()=>assert.equal(privileged(produce(input())),true));
test('REQ-G003 maps observed raw wrapper/browser and all exits to independently verified proof',()=>assert.equal(privileged(produce(input('raw'))),true));
test('REQ-G003 unrelated native process is not misattributed',()=>{const x=input();x.trace.rows.unshift({kind:'start',atMs:x.trace.startedMs,process:{pid:500,createdMs:x.trace.startedMs,processSequence:'50000'},parent:null,path:'C:\\Windows\\system32\\notepad.exe'});assert.equal(privileged(produce(x)),true);});
test('REQ-G003 rejects background cache process even if absent at final snapshot',()=>reject(x=>x.trace.rows.unshift({kind:'start',atMs:x.trace.startedMs,process:{pid:500,createdMs:x.trace.startedMs,processSequence:'50000'},parent:null,path:'C:\\cache\\chrome.exe'}),/unattributed cache process/));
test('REQ-G003 rejects descendant outside actual job',()=>reject(x=>x.job.members.pop(),/unattributed cache process|descendant outside observed job/));
test('REQ-G003 rejects altered launcher binary path',()=>reject(x=>x.observed.launcherPath='C:\\other\\node.exe',/do not match/));
test('REQ-G003 rejects altered launcher hash',()=>reject(x=>x.observed.launcherSha256='c'.repeat(64),/do not match/));
test('REQ-G003 rejects altered argument digest',()=>reject(x=>x.observed.launcherArgvSha256='c'.repeat(64),/do not match/));
test('REQ-G003 rejects wrong actual profile',()=>reject(x=>x.observed.profilePath='C:\\real-profile',/do not match/));
test('REQ-G003 rejects wrong actual marker',()=>reject(x=>x.observed.marker='wrong',/do not match/));
test('REQ-G003 rejects wrong actual flags',()=>reject(x=>x.observed.browserFlags='wrong',/do not match/));
test('REQ-G003 rejects wrong actual browser path',()=>reject(x=>x.observed.browserPath='C:\\other\\chrome.exe',/do not match/));
test('REQ-G003 rejects duplicate browser root count',()=>reject(x=>x.observed.browserProcessCount=2,/do not match/));
test('REQ-G003 rejects wrong launch mode',()=>reject(x=>x.observed.mode='raw',/do not match/));
test('REQ-G003 rejects missing native job membership',()=>reject(x=>x.job.members.shift(),/not in actual job/));
test('REQ-G003 rejects missing browser startup',()=>reject(x=>x.trace.rows.splice(1,1),/observation proof not exact/));
test('REQ-G003 rejects missing final wrapper exit',()=>reject(x=>x.trace.rows.pop(),/observation proof not exact/));
test('REQ-G003 rejects altered descendant parent identity',()=>reject(x=>x.trace.rows[2].parent={...x.trace.rows[2].parent,createdMs:x.trace.rows[2].parent.createdMs-1},/without exact observed job parent/));
test('REQ-G003 rejects reused process sequence',()=>reject(x=>{const a=x.job.members[2],b=x.job.members[1];a.processSequence=b.processSequence;for(const row of x.trace.rows)if(row.process.pid===a.pid)row.process.processSequence=b.processSequence;},/observation proof not exact/));
test('REQ-G003 rejects native lost events',()=>reject(x=>x.trace.eventsLost=1,/trace or job incomplete/));
test('REQ-G003 rejects native lost buffers',()=>reject(x=>x.trace.buffersLost=1,/trace or job incomplete/));
test('REQ-G003 rejects native sample gap',()=>reject(x=>x.nativeSamples.splice(1,4),/observation proof not exact/));
test('REQ-G003 rejects delayed native failure',()=>reject(x=>x.nativeSamples.at(-1).lastFailureRecord++,/observation proof not exact/));
test('REQ-G003 rejects insufficient window after final wrapper exit',()=>reject(x=>x.trace.rows.at(-1).atMs=end-1799999,/observation proof not exact/));
test('REQ-G003 rejects residual cache process',()=>reject(x=>x.finalCache.push(x.observed.browser),/observation proof not exact/));
test('REQ-G003 privileged verifier rejects browser-only historical proof',()=>{const p=produce(input());delete p.processEvidence.launcher;assert.throws(()=>privileged(p),/missing exact reviewed launcher identity/);});

test('REQ-G003 legacy marker-only executable refuses before importing or launching any browser',()=>{
 const r=spawnSync(process.execPath,[fileURLToPath(new URL('../support/probe-windows-fixture-native-auth.mjs',import.meta.url)),'patchright','unused'],{encoding:'utf8',timeout:5000});
 assert.equal(r.status,1);assert.match(r.stderr,/actual native collector required before browser launch/);
});
