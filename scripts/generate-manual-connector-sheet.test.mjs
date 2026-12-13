import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {generate} from './generate-manual-connector-sheet.mjs';
test('registry deterministic, complete, no credential resolution',()=>{
 const raw=fs.readFileSync(new URL('../registry/connectors.json',import.meta.url),'utf8');
 const a=generate(raw);assert.equal(a,generate(raw));
 const reg=JSON.parse(raw);
 for(const c of reg.connectors)assert.ok(a.includes('['+c.id+']'),c.id);
 assert.match(a,/REPLACE_BEARERTOKEN/);
 assert.match(a,/REPLACE_DRIVE_TOKEN/);
 assert.match(a,/client=claude/);
 assert.match(a,/Account override: trenterrolthomas/);
});
test('unknown literal query is replaced, never serialized',()=>{
 const raw=JSON.stringify({connectors:[{id:'x',name:'X',platforms:['chatgpt'],url:{type:'literal',value:'https://example.com/mcp?token=DO_NOT_EXPORT_abc'},auth:{mode:'none'}}]});
 const out=generate(raw);assert.ok(!out.includes('DO_NOT_EXPORT_abc'));assert.ok(out.includes('token=REPLACE_TOKEN'));
});
