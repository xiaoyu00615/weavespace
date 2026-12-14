import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {test} from 'node:test';
type Model={lines:readonly string[];digits:number;available:boolean};
type EditorModule={buildLineNumberModel(value:string):Model;logicalLineAt(value:string,offset:number):number};
async function editor():Promise<EditorModule>{
 const url=new URL('../../apps/shell/src/components/editor/line-number-model.ts',import.meta.url);
 assert.ok(existsSync(url),'line number model must exist');
 return import(url.href) as Promise<EditorModule>;
}
const source=(path:string)=>readFileSync(new URL('../../'+path,import.meta.url),'utf8');
test('F04L-01 logical lines preserve blank and trailing lines without changing buffer',async()=>{
 const m=await editor();
 for(const [value,lines] of [['',['']],['a',['a']],['a\n',['a','']],['\n\n',['','','']],['a\r\nb\r\n',['a','b','']]] as const){
  const result=m.buildLineNumberModel(value);assert.equal(result.available,true);assert.deepEqual(result.lines,lines);
 }
});
test('F04L-02 width grows at decimal boundaries',async()=>{
 const m=await editor();
 for(const n of [1,9,10,99,100,1000])assert.equal(m.buildLineNumberModel('\n'.repeat(n-1)).digits,String(n).length);
});
test('F04L-03 Unicode and tabs preserve logical line text',async()=>{
 const m=await editor();const value='中文\t😀\nabc'.repeat(100);
 assert.equal(m.buildLineNumberModel(value).lines.join('\n'),value);
 assert.equal(m.logicalLineAt('中文😀\nabc\n',4),1);
 assert.equal(m.logicalLineAt('中文😀\nabc\n',5),2);
 assert.equal(m.logicalLineAt('中文😀\nabc\n',99),3);
});
test('F04L-04 bounded visual overhead; large documents still editable',async()=>{
 const m=await editor();
 assert.equal(m.buildLineNumberModel('\n'.repeat(10000)).available,false);
 assert.equal(m.buildLineNumberModel('a'.repeat(1000001)).available,false);
 assert.equal(m.buildLineNumberModel('\n'.repeat(9999)).available,true);
});
test('F04L-05 source editor keeps original controlled edit contract and preview isolation',()=>{
 const s=source('apps/shell/src/components/DocumentViews.tsx');
 assert.match(s,/<LineNumberTextarea\b/);
 assert.match(s,/value=\{tab\.buffer\}/);
 assert.match(s,/useNativeEditorInput\(docId, viewInstanceId\)/);
 assert.match(s,/\{\.\.\.input\}/);
 const hook=source('apps/shell/src/document-tools/useNativeEditorInput.ts');
 const adapter=source('apps/shell/src/document-tools/native-editor-input.ts');
 assert.match(hook,/actionsRef\.current\.editDoc\(docId,text,source\)/);
 assert.match(adapter,/reconcileNativeTextareaInput\(origin\.text,dom\.value,dom\.selection\.start\)/);
 assert.match(s,/disabled=\{tab\.saving\}/);
 assert.doesNotMatch(s.slice(s.indexOf('export function PreviewPane')),/<LineNumberTextarea/);
 const c=source('apps/shell/src/components/editor/LineNumberTextarea.tsx');
 assert.match(c,/<textarea\b/);
 assert.match(c,/aria-hidden/);
 assert.match(c,/ResizeObserver/);
 assert.match(c,/scrollTop/);
 assert.doesNotMatch(c,/wrap=["']off|\/api\/|localStorage|editDoc\(/);
});


test('F04L-06 gutter reservation is independent of measurement success',()=>{
 const c=source('apps/shell/src/components/editor/LineNumberTextarea.tsx');
 assert.match(c,/\{model\.available && \(\s*<div\s+className="ws-line-editor__gutter"/);
 assert.match(c,/\{ready && geometry && \(\s*<div ref=\{labels\}/);
});


test('F04L-07 typography derives integer line advance from an inherited editor font-size preference',()=>{
 const s=source('apps/shell/src/components/editor/editor-line-numbers.css');
 assert.match(s,/\.ws-line-editor\s*\{[^}]*font-size:\s*var\(--ws-editor-font-size,\s*13px\)/);
 assert.match(s,/\.ws-line-editor > \.editor__area\s*\{[^}]*font-size:\s*inherit[^}]*line-height:\s*round\(up,\s*1\.8em,\s*1px\)/);
 assert.doesNotMatch(s,/\.ws-line-editor > \.editor__area\s*\{[^}]*line-height:\s*\d+(?:\.\d+)?px/);
 assert.match(s,/\.ws-line-editor__gutter\s*\{[^}]*font:\s*0\.92em/);
 const measure=source('apps/shell/src/components/editor/measure-line-gutter.ts');
 assert.match(measure,/'font-size'/);
 assert.match(measure,/'line-height'/);
});
