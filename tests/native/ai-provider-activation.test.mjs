import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,mkdirSync,rmSync,readdirSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createApprovedCatalogStore} from '../../apps/server/src/ai-approved-catalog.ts';
import {approvalText,APPROVAL_SCRIPT_SOURCE} from '../../apps/server/src/ai-catalog-approval.ts';
const p={id:'one',label:'Primary',model:'model',endpoint:'https://example.test/v1/chat/completions'};
const next={...p,endpoint:'https://other.example/v1/chat/completions'};
function fixture(fn){
 const root=mkdtempSync(join(tmpdir(),'ws-ai-approved-'));const a=join(root,'a'),b=join(root,'b');mkdirSync(a);mkdirSync(b);
 const values=new Map();let fail=false;
 const vault={read:k=>values.get(k)??null,write:(k,v)=>{if(fail)return false;values.set(k,v);return true;},remove:k=>values.delete(k)};
 try{return fn({a,b,values,vault,failWrites(){fail=true;}});}finally{rmSync(root,{recursive:true,force:true});}
}
test('ACT01 approved catalog survives recreation, is store-scoped, and contains no credential',()=>fixture(f=>{
 const s=createApprovedCatalogStore(f.a,f.vault);
 assert.deepEqual(s.load([p]),[p]);s.save([next]);
 assert.deepEqual(createApprovedCatalogStore(f.a,f.vault).load([p]),[next]);
 assert.deepEqual(createApprovedCatalogStore(f.b,f.vault).load([p]),[p]);
 const files=readdirSync(f.a);assert.equal(files.length,1);
 assert.deepEqual(JSON.parse(readFileSync(join(f.a,files[0]),'utf8')),[next]);
 assert.equal(f.values.size,1);assert.match([...f.values.values()][0],/^v1:[0-9a-f-]+:[0-9a-f]{64}$/);
 s.save([]);assert.deepEqual(s.load([p]),[]);
}));
test('ACT02 modified or missing approved file fails closed without fallback or network target change',()=>fixture(f=>{
 const s=createApprovedCatalogStore(f.a,f.vault);s.save([p]);
 const file=join(f.a,readdirSync(f.a)[0]);
 writeFileSync(file,JSON.stringify([next]));assert.throws(()=>s.load([p]));
 rmSync(file);assert.throws(()=>s.load([p]));
}));
test('ACT03 vault commit failure keeps old approved file and ignores uncommitted file',()=>fixture(f=>{
 const s=createApprovedCatalogStore(f.a,f.vault);s.save([p]);f.failWrites();
 assert.throws(()=>s.save([next]));
 assert.deepEqual(s.load([]),[p]);
 assert.equal(readdirSync(f.a).length,2);
}));
test('ACT04 malformed receipt, invalid metadata and invisible control display are fail-closed',()=>fixture(f=>{
 const s=createApprovedCatalogStore(f.a,f.vault);
 assert.throws(()=>s.save([{...p,apiKey:'synthetic'}]));assert.equal(readdirSync(f.a).length,0);
 s.save([p]);const key=[...f.values.keys()][0];f.values.set(key,'v1:../../outside:bad');assert.throws(()=>s.load([p]));
 const text=approvalText([{...p,label:'test\u202e.exe'}]);
 assert.ok(text.includes('test\\u202e.exe'));assert.ok(!text.includes('\u202e'));
 assert.ok(text.includes(p.endpoint));
 assert.match(APPROVAL_SCRIPT_SOURCE,/ReadToEnd/);assert.match(APPROVAL_SCRIPT_SOURCE,/ReadOnly = \$true/);
 assert.ok(!APPROVAL_SCRIPT_SOURCE.includes(p.endpoint));
}));

test('ACT09 diagnostic distinguishes absent, verified empty, verified nonempty and corrupt without writes',()=>fixture(f=>{
 const s=createApprovedCatalogStore(f.a,f.vault);
 assert.deepEqual(s.inspect(),{state:'absent'});assert.equal(f.values.size,0);
 s.save([]);assert.deepEqual(s.inspect(),{state:'verified',count:0});
 s.save([p]);assert.deepEqual(s.inspect(),{state:'verified',count:1});
 const before=[...f.values.entries()],files=readdirSync(f.a);
 assert.deepEqual(s.inspect(),{state:'verified',count:1});
 assert.deepEqual([...f.values.entries()],before);assert.deepEqual(readdirSync(f.a),files);
 const target=before[0][1].split(':')[1];
 writeFileSync(join(f.a,'ai-approved-catalog-'+target+'.json'),'[]');
 assert.deepEqual(s.inspect(),{state:'unavailable'});
 assert.throws(()=>s.load([next]));assert.deepEqual([...f.values.entries()],before);
}));
