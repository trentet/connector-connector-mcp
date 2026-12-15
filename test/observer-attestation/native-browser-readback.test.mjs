import {describe,it,expect} from 'vitest';
import {bindActualBrowserReadback,browserFixtureMarker} from './native-browser-readback.mjs';
function data(mode='raw'){
 const marker='a'.repeat(32),root='C:\\Temp\\fixture-'+marker+'\\profile-'+mode,exe='C:\\cache\\chrome.exe',sha='b'.repeat(64),flags='--disable-features=AutofillAiWalletPrivatePasses,AutofillAmbientAutofill',profilePath=mode==='raw'?root:root+'\\playwright_chromiumdev_profile-Ab12Cd';
 const args=[exe,flags,'--user-data-dir='+profilePath,browserFixtureMarker(marker),mode==='raw'?'--remote-debugging-port=9555':'--remote-debugging-pipe'];
 return {mode,marker,profileRoot:root,expected:{mode,executablePath:exe,browserSha256:sha,flags},actual:{mode,browserPath:exe,browserSha256:sha,argv:args,profilePath,realProfilePath:profilePath,profileNoReparse:true,rootCount:1}};
}
describe('exact browser command-line readback synthetic binding',()=>{
 for(const mode of ['raw','patchright'])it('matches '+mode+' actual distinct fixture profile and transport',()=>expect(bindActualBrowserReadback(data(mode)).mode).toBe(mode));
 const cases=[
 ['wrong browser SHA',x=>x.actual.browserSha256='c'.repeat(64)],
 ['wrong executable',x=>x.actual.browserPath='C:\\Other\\chrome.exe'],
 ['wrong argv executable',x=>x.actual.argv[0]='C:\\Other\\chrome.exe'],
 ['wrong mode',x=>x.actual.mode='patchright'],
 ['no mitigation flag',x=>x.actual.argv.splice(1,1)],
 ['duplicate disable switches',x=>x.actual.argv.push('--disable-features=other')],
 ['wrong flags',x=>x.actual.argv[1]='--disable-features=other'],
 ['expected flags missing mitigation',x=>{x.expected.flags=x.actual.argv[1]='--disable-features=AutofillAmbientAutofill'}],
 ['actual mitigation reenabled',x=>x.actual.argv.push('--enable-features=AutofillAiWalletPrivatePasses<Trial')],
 ['actual malformed enable switch',x=>x.actual.argv.push('--enable-features')],
 ['duplicate profile',x=>x.actual.argv.push('--user-data-dir=C:\\Owner')],
 ['owner profile',x=>{x.actual.profilePath=x.actual.realProfilePath='C:\\Owner';x.actual.argv[2]='--user-data-dir=C:\\Owner'}],
 ['different filesystem realpath',x=>x.actual.realProfilePath='C:\\Owner'],
 ['profile reparse',x=>x.actual.profileNoReparse=false],
 ['missing marker',x=>x.actual.argv.splice(3,1)],
 ['wrong marker',x=>x.actual.argv[3]='--cc-native-auth-fixture-probe=wrong'],
 ['retired marker switch',x=>x.actual.argv[3]='--helm-fixture-native-marker='+x.marker],
 ['duplicate marker',x=>x.actual.argv.push(x.actual.argv[3])],
 ['owner profile directory',x=>x.actual.argv.push('--profile-directory=Default')],
 ['child not browser root',x=>x.actual.argv.push('--type=renderer')],
 ['two roots',x=>x.actual.rootCount=2],
 ['wrong raw transport',x=>x.actual.argv[4]='--remote-debugging-pipe'],
 ['invalid raw port',x=>x.actual.argv[4]='--remote-debugging-port=99999'],
 ['duplicate port',x=>x.actual.argv.push('--remote-debugging-port=9556')],
 ];
 for(const [name,change] of cases)it('rejects '+name,()=>{const x=data();change(x);expect(()=>bindActualBrowserReadback(x)).toThrow()});
 it('rejects a Patchright profile outside the dedicated tmpdir',()=>{const x=data('patchright');x.actual.profilePath=x.actual.realProfilePath='C:\\Owner\\playwright_chromiumdev_profile-Ab12Cd';x.actual.argv[2]='--user-data-dir='+x.actual.profilePath;expect(()=>bindActualBrowserReadback(x)).toThrow()});
 it('rejects persistent context substitution in Patchright mode',()=>{const x=data('patchright');x.actual.profilePath=x.actual.realProfilePath=x.profileRoot;x.actual.argv[2]='--user-data-dir='+x.profileRoot;expect(()=>bindActualBrowserReadback(x)).toThrow()});
 it('rejects raw CDP transport in Patchright mode',()=>{const x=data('patchright');x.actual.argv[4]='--remote-debugging-port=9555';expect(()=>bindActualBrowserReadback(x)).toThrow()});
});
