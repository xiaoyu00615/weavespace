import assert from 'node:assert/strict';
import {test} from 'node:test';
import {scanJson,rewriteJson,JSON_MAX_DEPTH} from '../../plugins/json-tools/tools/syntax.ts';
import {formatJson,compactJson} from '../../plugins/json-tools/tools/transforms.ts';
import {prepareEditInput,applyDocumentEditPatch} from '../../packages/document-tools/edit-transform.ts';
import {DOCUMENT_EDIT_MAX_LENGTH} from '../../packages/contracts/document-edit-command.ts';
function rewrite(s:string,mode:'pretty'|'compact'){const r=rewriteJson(s,mode);assert.ok(r.ok);return r.text;}
function lex(s:string){const p=scanJson(s);assert.ok(p.ok);return p.tokens.map(t=>t.raw);}
test('DOC07B1-01 lossless numbers, duplicate keys, escapes, BOM and CRLF',()=>{
 const raw='\uFEFF{ "n":900719925474099312345, "n":-0, "x":1.00e+999, "s":"\\u0041\\/\\\\", "a":[true,null,{}] }\r\n';
 const pretty=rewrite(raw,'pretty'),compact=rewrite(raw,'compact');
 assert.deepEqual(lex(pretty),lex(raw));assert.deepEqual(lex(compact),lex(raw));
 assert.equal(compact,'\uFEFF{"n":900719925474099312345,"n":-0,"x":1.00e+999,"s":"\\u0041\\/\\\\","a":[true,null,{}]}\r\n');
 assert.ok(pretty.includes('\r\n  "n": 900719925474099312345,'));
 assert.equal(rewrite(pretty,'pretty'),pretty);assert.equal(rewrite(compact,'compact'),compact);
});
test('DOC07B1-02 strict JSON grammar accepts scalar and nested values, rejects malformed input',()=>{
 for(const raw of ['null','true','false','-0','1e-2','"😀"','{}','[]','{"__proto__":{}}','[1, {"a":2}, []]'])assert.ok(scanJson(raw).ok,raw);
 for(const raw of ['', 'undefined','NaN','01','-01','1.','1e','[1,]','{"a":1,}','{"a" 1}','{a:1}','[1 2]','/*x*/1','1 2','"\\q"','"\\u12xz"','"line\nbreak"','[','{','\uFEFF\uFEFF{}'])assert.equal(scanJson(raw).ok,false,raw);
 assert.equal(rewrite('[]','pretty'),'[]');assert.equal(rewrite('{}','pretty'),'{}');
 assert.equal(rewrite('{"a":[1,2]}','pretty'),'{\n  "a": [\n    1,\n    2\n  ]\n}');
});
test('DOC07B1-03 error coordinates are UTF-16 offsets, CRLF is one line ending',()=>{
 const r=scanJson('{\r\n  "a" 1\r\n}');assert.equal(r.ok,false);
 if(!r.ok)assert.deepEqual(r.issue,{code:'expected-colon',offset:9,line:2,column:7});
 const broken=scanJson('"abc\\q"');assert.equal(broken.ok,false);
 if(!broken.ok)assert.equal(broken.issue.offset,5);
});
test('DOC07B1-04 depth/input/output limits are explicit and leave source unchanged',()=>{
 assert.ok(scanJson('['.repeat(JSON_MAX_DEPTH)+'0'+']'.repeat(JSON_MAX_DEPTH)).ok);
 const deep=scanJson('['.repeat(JSON_MAX_DEPTH+1)+'0'+']'.repeat(JSON_MAX_DEPTH+1));assert.equal(deep.ok,false);if(!deep.ok)assert.equal(deep.issue.code,'depth-limit');
 assert.equal(scanJson(' '.repeat(DOCUMENT_EDIT_MAX_LENGTH+1)).ok,false);
 const wide='['.repeat(JSON_MAX_DEPTH)+'0,'.repeat(16000)+'0'+']'.repeat(JSON_MAX_DEPTH);
 assert.ok(scanJson(wide).ok);const overflow=rewriteJson(wide,'pretty');assert.equal(overflow.ok,false);if(!overflow.ok)assert.equal(overflow.issue.code,'size-limit');
});
test('DOC07B1-05 source edit patch maps exact selection and declines invalid JSON',()=>{
 const raw='\uFEFF{"x":9007199254740993,"s":"😀"}\r\n',start=raw.indexOf('900'),end=start+16;
 const input=prepareEditInput(raw,{start,end,direction:'backward'});assert.ok(input);
 const patch=formatJson(input);assert.ok(patch);const r=applyDocumentEditPatch(input,patch);assert.ok(r);
 assert.equal(r.text.slice(r.selection.start,r.selection.end),'9007199254740993');assert.equal(r.selection.direction,'backward');
 const next=prepareEditInput(r.text,r.selection);assert.ok(next);const compressed=compactJson(next);assert.ok(compressed);
 assert.equal(applyDocumentEditPatch(next,compressed)?.text,raw);
 const bad=prepareEditInput('{"x":}',{start:0,end:0,direction:'none'});assert.ok(bad);assert.equal(formatJson(bad),null);assert.equal(compactJson(bad),null);
});

test('DOC07B1-06 token-edge mapping excludes newly formatted spaces and collapses whitespace-only selections',()=>{
 const raw='{"a":1,"b":2}',pos=raw.indexOf('1');
 const input=prepareEditInput(raw,{start:pos,end:pos+1,direction:'forward'});assert.ok(input);
 const patch=formatJson(input);assert.ok(patch);const out=applyDocumentEditPatch(input,patch);assert.ok(out);
 assert.equal(out.text.slice(out.selection.start,out.selection.end),'1');
 const white='{"a":    1}',a=white.indexOf(' '),b=white.indexOf('1');
 const selection=prepareEditInput(white,{start:a,end:b,direction:'backward'});assert.ok(selection);
 const compact=compactJson(selection);assert.ok(compact);const done=applyDocumentEditPatch(selection,compact);assert.ok(done);
 assert.equal(done.selection.start,done.selection.end);
 assert.equal(done.text,'{"a":1}');
});
