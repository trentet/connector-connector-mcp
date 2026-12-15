// Fail closed for new real fixture launch paths that do not use the shared guarded helpers.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../test');
const allowed=new Set(['fixture-browser.mjs','fixture-raw-browser.ts']);
const failures=[];
function walk(dir) {
  for(const entry of fs.readdirSync(dir,{withFileTypes:true})) {
    const f=path.join(dir,entry.name);
    if(entry.isDirectory()){walk(f);continue;}
    if(!/\.(?:[cm]?[jt]s)$/.test(entry.name)||allowed.has(path.relative(root,f)))continue;
    const source=ts.createSourceFile(f,fs.readFileSync(f,'utf8'),ts.ScriptTarget.Latest,true);
    const reject=(node,why)=>failures.push(path.relative(root,f)+':'+(source.getLineAndCharacterOfPosition(node.getStart()).line+1)+' '+why);
    function visit(node) {
      if(ts.isImportDeclaration(node)&&ts.isStringLiteral(node.moduleSpecifier)&&/\/src\/browser\/chrome\.js$/.test(node.moduleSpecifier.text)) {
        const named=node.importClause?.namedBindings;
        if(named&&ts.isNamespaceImport(named)) reject(node,'raw browser namespace import outside fixture guard');
        if(named&&ts.isNamedImports(named)&&named.elements.some(el=>['launchChrome','openSession'].includes((el.propertyName??el.name).text))) reject(node,'direct raw browser launch/session import outside fixture guard');
      }
      if(ts.isCallExpression(node)) {
        const e=node.expression;
        const member=ts.isPropertyAccessExpression(e)?e.name.text:ts.isElementAccessExpression(e)&&ts.isStringLiteral(e.argumentExpression)?e.argumentExpression.text:undefined;
        if(['launch','launchPersistentContext','launchServer'].includes(member)) reject(node,'direct browser launch outside fixture guard');
      }
      ts.forEachChild(node,visit);
    }
    visit(source);
  }
}
walk(root);
if(failures.length){console.error(failures.join('\n'));process.exitCode=1;}else console.log('fixture launch coverage: all real test launches use shared guarded entry points');
