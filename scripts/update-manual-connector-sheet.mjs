import fs from 'node:fs';
import path from 'node:path';
import {createRequire} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {generate} from './generate-manual-connector-sheet.mjs';

export const DOCUMENT_ID='1wK714vf66ZNa5Hj7T5YPaNo8dKP30-W6vQHpy3hE3VU';
const TITLE='HELM Connector Setup Cheat Sheet';
const normalized=s=>s.replace(/\r\n/g,'\n').trimEnd();
export function existingText(doc){
 if(doc.document_id!==DOCUMENT_ID||doc.title!==TITLE||!Array.isArray(doc.body))throw Error('Unexpected document identity');
 if(doc.body.some(p=>!['paragraph','section_break'].includes(p.type)))throw Error('Unexpected non-text structure; refusing replacement');
 const text=doc.body.filter(p=>p.type==='paragraph').map(p=>(p.runs??[]).map(r=>r.text??'').join('')).join('');
 if(!text.startsWith(TITLE+'\n')||!text.includes('Registry SHA-256: '))throw Error('Generated sheet marker missing');
 return text;
}
export function plan(doc,next){
 const old=existingText(doc);
 if(normalized(old)===normalized(next))return [];
 const last=doc.body.filter(p=>p.type==='paragraph').at(-1);
 const requests=[];
 if(last.end_index>2)requests.push({deleteContentRange:{range:{startIndex:1,endIndex:last.end_index-1}}});
 const body=normalized(next)+'\n';
 requests.push({insertText:{location:{index:1},text:body}});
 let index=1;
 for(const line of body.split('\n').slice(0,-1)){
  const end=index+line.length+1;
  let named='NORMAL_TEXT',size;
  if(line===TITLE){named='TITLE';size=22}
  else if(line==='Claude | ChatGPT | Grok'){named='SUBTITLE';size=13}
  else if(line==='PRODUCTION CONNECTORS'||line.startsWith('ON-DEMAND TEST CONNECTORS')||line==='Maintenance'){named='HEADING_1';size=18}
  else if(/\[[a-z0-9-]+\]$/.test(line)&&!line.startsWith('Source:')){named='HEADING_2';size=16}
  requests.push({updateParagraphStyle:{range:{startIndex:index,endIndex:end},paragraphStyle:{namedStyleType:named},fields:'namedStyleType'}});
  if(size)requests.push({updateTextStyle:{range:{startIndex:index,endIndex:end-1},textStyle:{fontSize:{magnitude:size,unit:'PT'}},fields:'fontSize'}});
  else if(line.startsWith('URL: '))requests.push({updateTextStyle:{range:{startIndex:index+5,endIndex:end-1},textStyle:{weightedFontFamily:{fontFamily:'Roboto Mono'}},fields:'weightedFontFamily'}});
  index=end;
 }
 return requests;
}
async function main(){
 const registry=process.argv[2]??fileURLToPath(new URL('../registry/connectors.json',import.meta.url));
 const next=generate(fs.readFileSync(registry,'utf8'));
 if(next.includes('UNRESOLVED:'))throw Error('Unresolved source; inspect registry before publishing');
 const endpoint=process.env.HELM_DRIVE_MCP_URL;
 if(!endpoint)throw Error('Set HELM_DRIVE_MCP_URL using approved local configuration');
 const u=new URL(endpoint);
 if(u.protocol!=='https:'&&!(u.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(u.hostname)))throw Error('Expected HTTPS or local loopback endpoint');
 const base=process.env.HELM_MCP_SDK_BASE??path.dirname(fileURLToPath(import.meta.url));
 const require=createRequire(path.join(base,'package.json'));
 const {Client}=await import(pathToFileURL(require.resolve('@modelcontextprotocol/sdk/client/index.js')).href);
 const {StreamableHTTPClientTransport}=await import(pathToFileURL(require.resolve('@modelcontextprotocol/sdk/client/streamableHttp.js')).href);
 const key=process.env.HELM_DRIVE_MCP_API_KEY;
 const client=new Client({name:'helm-manual-connector-sheet',version:'1.0.0'});
 const call=async(name,args)=>{
  const r=await client.callTool({name,arguments:args});
  if(r.isError)throw Error(name+' failed');
  return JSON.parse(r.content.filter(x=>x.type==='text').map(x=>x.text).join(''));
 };
 try{
  await client.connect(new StreamableHTTPClientTransport(u,{requestInit:{headers:key?{'x-api-key':key}:{}}}));
  const read=()=>call('helm_read_document',{document_id:DOCUMENT_ID,response_format:'json'});
  const before=await read(), requests=plan(before,next);
  if(!requests.length){console.log('Verified generated document already current; no write');return}
  if(!process.argv.includes('--apply')){console.log('Update required; rerun with --apply after confirming document is not being edited');return}
  const check=await read();
  if(before.revision_id!==check.revision_id||existingText(before)!==existingText(check))throw Error('Concurrent edit detected; refusing');
  await call('helm_batch_update_document',{document_id:DOCUMENT_ID,requests});
  const after=await read();
  if(normalized(existingText(after))!==normalized(next))throw Error('Readback differs from generated document');
  console.log('Updated and verified the existing document');
 }finally{await client.close().catch(()=>{})}
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))main().catch(()=>{console.error('Sheet refresh failed; check configured endpoint, registry and document access. Credential values are not printed.');process.exitCode=1});
