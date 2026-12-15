// A deliberately non-browser qualification of the exact mode/marker/profile argv.
// Never loads Chromium, existing browser profiles, credentials or a proof signer.
import fs from 'node:fs';
import path from 'node:path';
import {spawn} from 'node:child_process';
const [mode,marker,profile,...extra]=process.argv.slice(2);
if(process.platform!=='win32'||extra.length||!['raw','patchright'].includes(mode)||!/^[a-f0-9]{32}$/.test(marker)||!profile)throw Error('Invalid qualification args');
const root=path.dirname(profile);
if(path.basename(root)!=='fixture-'+marker||path.basename(profile)!=='profile-'+mode||fs.realpathSync(root).toLowerCase()!==root.toLowerCase()||fs.lstatSync(root).isSymbolicLink())throw Error('Not a dedicated native qualification root');
const markerPath=path.join(root,'marker-'+mode+'.txt');
fs.mkdirSync(profile); // exclusive, fails if profile already exists
fs.writeFileSync(markerPath,marker,{flag:'wx',encoding:'utf8'});
const child=spawn(process.execPath,['-e','setTimeout(()=>{},12000)'],{windowsHide:true,stdio:'ignore'});
await new Promise((resolve,reject)=>{child.once('error',reject);child.once('exit',code=>code===0?resolve():reject(Error('benign child exit '+code)))});
