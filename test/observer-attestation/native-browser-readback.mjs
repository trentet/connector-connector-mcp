// Pure independent browser command-line binding; no browser launch or signer.
// Use only actual CommandLineToArgvW/filesystem readback from a reviewed observer.
// Patchright launch() allocates playwright_<name>dev_profile-* under its own tmpdir;
// raw launchChrome uses the explicit disposable userDataDir. Never substitute a
// persistent context or owner profile for either path.
import path from 'node:path';
const fail=s=>{throw Error('NATIVE_BROWSER_READBACK: '+s)};
const abs=s=>typeof s==='string'&&/^[A-Za-z]:\\[^\\]/.test(s)&&path.win32.normalize(s)===s&&!s.slice(2).includes(':')&&!/[\u0000-\u001f"<>|?*]/.test(s)&&s.split('\\').slice(1).every(p=>p&&p!=='.'&&p!=='..'&&!/[. ]$/.test(p));
const same=(a,b)=>abs(a)&&abs(b)&&a.toLowerCase()===b.toLowerCase();
const sha=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
export function browserFixtureMarker(marker){
 if(typeof marker!=='string'||!/^[a-f0-9]{32}$/.test(marker))fail('invalid fixture marker');
 return '--cc-native-auth-fixture-probe='+[marker.slice(0,8),marker.slice(8,12),marker.slice(12,16),marker.slice(16,20),marker.slice(20)].join('-');
}
export function bindActualBrowserReadback({mode,marker,profileRoot,expected,actual}){
 if(!['raw','patchright'].includes(mode)||!/^[a-f0-9]{32}$/.test(marker)||!abs(profileRoot)||!expected||expected.mode!==mode||!sha(expected.browserSha256)||!abs(expected.executablePath)||typeof expected.flags!=='string'||!expected.flags.startsWith('--disable-features=')||!actual||actual.mode!==mode||actual.browserSha256!==expected.browserSha256||!same(actual.browserPath,expected.executablePath)||!Array.isArray(actual.argv)||actual.argv.some(a=>typeof a!=='string')||!same(actual.argv[0],actual.browserPath)||actual.profileNoReparse!==true||actual.rootCount!==1)fail('exact mode/executable/root readback mismatch');
 const args=actual.argv.slice(1);
 const mitigations=['AutofillAiWalletPrivatePasses','AutofillAmbientAutofill'];
 if(mitigations.some(x=>!expected.flags.slice('--disable-features='.length).split(',').includes(x)))fail('missing expected upstream mitigation');
 const select=n=>args.filter(a=>a===n||a.startsWith(n+'='));
 const flags=select('--disable-features'),profile=select('--user-data-dir'),markers=select('--cc-native-auth-fixture-probe'),ports=select('--remote-debugging-port'),pipes=select('--remote-debugging-pipe');
 if(flags.length!==1||flags[0]!==expected.flags||profile.length!==1||!profile[0].startsWith('--user-data-dir=')||markers.length!==1||markers[0]!==browserFixtureMarker(marker)||select('--helm-fixture-native-marker').length||select('--profile-directory').length||select('--type').length)fail('wrong or ambiguous native flags/profile/marker or nonroot process');
 if(select('--enable-features').some(a=>a==='--enable-features'||a.slice('--enable-features='.length).split(',').some(f=>mitigations.includes(f.split(/[<:]/)[0]))))fail('actual flags re-enable upstream mitigation');
 const observedProfile=profile[0].slice('--user-data-dir='.length);
 if(!same(observedProfile,actual.profilePath)||!same(observedProfile,actual.realProfilePath))fail('actual native profile path mismatch');
 if(mode==='raw'){
   if(!same(observedProfile,profileRoot)||pipes.length!==0||ports.length!==1||!/^--remote-debugging-port=[1-9]\d{0,4}$/.test(ports[0])||Number(ports[0].split('=')[1])>65535)fail('wrong raw mode profile or transport');
 }else{
   if(!same(path.win32.dirname(observedProfile),profileRoot)||!/^playwright_chromiumdev_profile-[A-Za-z0-9]+$/.test(path.win32.basename(observedProfile))||ports.length!==0||pipes.length!==1||pipes[0]!=='--remote-debugging-pipe')fail('wrong Patchright launch temporary profile or transport');
 }
 return {mode,browserPath:actual.browserPath,browserFlags:flags[0],profilePath:observedProfile,marker:browserFixtureMarker(marker),browserProcessCount:1};
}
