import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PLATFORMS = ['claude','chatgpt','grok'];
const names = {claude:'Claude',chatgpt:'ChatGPT',grok:'Grok'};
const clean = x => String(x ?? '').replace(/[\r\n]/g,' ');
const ref = s => {
  if(!s) return 'missing source';
  switch(s.type){
    case 'envFile': return 'Key '+clean(s.key)+' in '+(s.paths??[]).map(clean).join(' OR ');
    case 'env': return 'Environment variable '+clean(s.name);
    case 'vault': return 'Vault entry '+clean(s.label)+' ('+clean(s.field??'password')+')';
    case 'fileRegex': return 'Configured file '+clean(s.path)+' (use its registry-defined matching field)';
    case 'literal': return 'Registry literal; consult authorized local configuration if credential-bearing';
    default: return 'Unsupported source type '+clean(s.type)+'; consult registry';
  }
};
function url(s,id,platform){
  if(!s) return {url:'UNRESOLVED: no endpoint in registry',refs:[]};
  if(s.type==='literal'){
    try{const u=new URL(s.value);if(u.protocol!=='https:'||u.username||u.password)throw Error();
      const base=u.origin+u.pathname;
      const params=[...u.searchParams].map(([k,v])=>k==='client'&&v==='claude'&&id==='dsm-connect'&&platform==='claude'?'client=claude':encodeURIComponent(k)+'=REPLACE_'+k.toUpperCase().replace(/[^A-Z0-9_]/g,'_'));
      return {url:base+(params.length?'?'+params.join('&'):''),refs:params.some(p=>p.includes('REPLACE_'))?['Credential-bearing literal: resolve locally from authorized registry configuration.']:[]};
    }catch{return {url:'UNRESOLVED: unsupported URL literal',refs:[]}}
  }
  if(s.type==='template'){
    const t=s.template??'', safe=/^https:\/\/[a-z0-9.-]+\/[a-zA-Z0-9/_-]+(?:\?[a-zA-Z0-9_-]+=\{\{[a-zA-Z0-9_]+\}\}(?:&[a-zA-Z0-9_-]+=\{\{[a-zA-Z0-9_]+\}\})*)?$/.test(t);
    if(!safe)return {url:'UNRESOLVED: template requires local inspection',refs:[]};
    const used=[...t.matchAll(/\{\{([a-zA-Z0-9_]+)\}\}/g)].map(x=>x[1]);
    return {url:t.replace(/\{\{([a-zA-Z0-9_]+)\}\}/g,(_,k)=>'REPLACE_'+k.toUpperCase()),refs:[...new Set(used)].map(k=>'REPLACE_'+k.toUpperCase()+': '+ref(s.variables?.[k]))};
  }
  if(s.type==='fileRegex'&&id==='helm-drive'&&String(s.pattern).startsWith('https://mcp\\.trentt\\.me/mcp\\?token=')){
    return {url:'https://mcp.trentt.me/mcp?token=REPLACE_DRIVE_TOKEN',refs:['REPLACE_DRIVE_TOKEN: '+ref(s)+'; use the existing production token, not test.']};
  }
  return {url:'UNRESOLVED: use configured URL source',refs:[ref(s)]};
}
function route(c,p,account){
  const o=c.byAccount?.[account];
  const s=o?.urlByPlatform?.[p]??o?.url??c.urlByPlatform?.[p]??c.url;
  const a=url(s,c.id,p);
  const header=p==='claude'&&c.auth?.mode==='header'?(c.auth.headerName??'x-api-key')+': REPLACE_HEADER_VALUE':null;
  const href=header?ref(o?.headerValue??c.auth.headerValue):null;
  return {name:c.nameByPlatform?.[p]??c.name,url:a.url,refs:a.refs,header,href,oauth:c.auth?.mode==='oauth'};
}
export function generate(raw){
 const registry=JSON.parse(raw);
 if(!Array.isArray(registry.connectors))throw Error('Invalid registry');
 const entries=registry.connectors;
 if(new Set(entries.map(x=>x.id)).size!==entries.length)throw Error('Duplicate connector ID');
 const hash=crypto.createHash('sha256').update(raw).digest('hex');
 const lines=['HELM Connector Setup Cheat Sheet','Claude | ChatGPT | Grok','Source: Connector Connector registry / registry/connectors.json','Registry SHA-256: '+hash,
 'Use this sheet for manual connector setup. Names and endpoint templates are registry-derived. Replace REPLACE_ placeholders locally using the indicated authorized source; never paste placeholders or put live access tokens in this shared document. OAuth entries use the platform sign-in flow. No test connector should be enabled as a substitute for production. Availability is not implied by a registry entry.',
 'Manual setup: open the platform connector/app settings, choose add custom MCP connector, enter the exact display name and endpoint; use the listed custom header only where supported. For a tokenized URL, substitute URL-encoded values. For OAuth, complete the authorized sign-in and consent. Verify an actual tool call after connecting. Platform UI labels can change.',
 'Account-specific overrides: use only the named account; do not substitute one account credential for another. The registry is the authority; missing platform entries are not automatically approved.'];
 for(const tier of ['production','test']){
  lines.push(tier==='production'?'PRODUCTION CONNECTORS':'ON-DEMAND TEST CONNECTORS — not routine production');
  for(const c of entries.filter(c=>(c.tier??'production')===tier).sort((a,b)=>a.id.localeCompare(b.id,'en'))){
   lines.push(c.name+' ['+c.id+']');
   if(!c.platforms?.length){lines.push('Internal service only — no manual MCP registration.');continue}
   for(const p of PLATFORMS){
    if(!c.platforms.includes(p)){lines.push(names[p]+': not registered for this platform');continue}
    const v=route(c,p);
    lines.push(names[p]+' — Name: '+v.name,'URL: '+v.url);
    if(v.header)lines.push('Header: '+v.header,'Header source: '+v.href);
    if(v.oauth)lines.push('Authentication: platform OAuth; authorize the intended account.');
    for(const k of v.refs)lines.push('Source: '+k);
    for(const account of Object.keys(c.byAccount??{}).sort()){
      const a=route(c,p,account);
      if(JSON.stringify(a)!==JSON.stringify(v)){
        lines.push('Account override: '+account);
        if(a.url!==v.url||JSON.stringify(a.refs)!==JSON.stringify(v.refs)){lines.push('URL: '+a.url);for(const x of a.refs)lines.push('Source: '+x)}
        if(a.header!==v.header||a.href!==v.href)lines.push('Header: '+a.header,'Header source: '+a.href);
      }
    }
   }
  }
 }
 lines.push('Maintenance','Regenerate from the current authorized registry with scripts/generate-manual-connector-sheet.mjs. Never copy real tokens into the generated document. The generator is deterministic for identical registry bytes. Internal and test entries are included separately; missing or unsupported source shapes are reported rather than guessed.','Repository: https://github.com/trentet/connector-connector-mcp');
 return lines.join('\n')+'\n';
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const input=process.argv[2]??fileURLToPath(new URL('../registry/connectors.json',import.meta.url));
 const output=process.argv[3];
 const result=generate(fs.readFileSync(input,'utf8'));
 if(output)fs.writeFileSync(output,result,'utf8');else process.stdout.write(result);
}
