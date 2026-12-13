import test from 'node:test';
import assert from 'node:assert/strict';
import {DOCUMENT_ID,plan} from './update-manual-connector-sheet.mjs';
const text='HELM Connector Setup Cheat Sheet\nRegistry SHA-256: abc\n';
const doc={document_id:DOCUMENT_ID,title:'HELM Connector Setup Cheat Sheet',body:[{type:'paragraph',start_index:1,end_index:text.length+1,runs:[{text}]}]};
test('unchanged content is a no-op',()=>assert.deepEqual(plan(doc,text),[]));
test('changed content creates in-place update and headings',()=>{
 const r=plan(doc,text.replace('abc','def'));
 assert.equal(r[0].deleteContentRange.range.endIndex,text.length);
 assert.match(r[1].insertText.text,/def/);
 assert.equal(r[2].updateParagraphStyle.paragraphStyle.namedStyleType,'TITLE');
});
test('wrong target or unexpected structure refuses',()=>{
 assert.throws(()=>plan({...doc,document_id:'other'},text));
 assert.throws(()=>plan({...doc,body:[...doc.body,{type:'table'}]},text));
});
