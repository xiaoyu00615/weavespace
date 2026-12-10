import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {createFileLineage,resolveFileLineage,advanceFileLineage} from '../../packages/storage/ai-file-lineage.ts';
function fixture(){
 const file={path:'docs/a.md',identity:'wsid1:1:88946092642404940',birthtimeNs:'123456789000'};
 const rootToken='1:2:123456789000',projectDataId=randomUUID();
 const input={version:1,projectDataId,lineageId:randomUUID(),sessionId:randomUUID(),rootToken,revision:0,state:'active',file};
 const b=createFileLineage(input);assert.equal(b.status,'ready');
 return {b:b.binding,scope:{projectDataId,rootToken},file,event:{rootToken,expectedRevision:0,before:file}};
}
test('L01 exact project and file evidence resolves, not same path alone',()=>{
 const f=fixture();assert.equal(resolveFileLineage(f.b,f.scope,f.file).status,'ready');
 for(const change of [{identity:'wsid1:1:88946092642404944'},{birthtimeNs:'123456789001'},{path:'docs/b.md'}])
  assert.equal(resolveFileLineage(f.b,f.scope,{...f.file,...change}).status,'conflict');
 assert.equal(resolveFileLineage(f.b,{...f.scope,projectDataId:randomUUID()},f.file).status,'conflict');
 assert.equal(resolveFileLineage(f.b,{...f.scope,rootToken:'1:3:123456789000'},f.file).status,'conflict');
});
test('L02 confirmed save only accepts independent post-save match of committed identity',()=>{
 const f=fixture(),after={...f.file,identity:'wsid1:1:9007199254740999',birthtimeNs:'123456789200'};
 const event={...f.event,kind:'save',status:'committed',committedIdentity:after.identity,after};
 const r=advanceFileLineage(f.b,event);assert.equal(r.status,'ready');assert.equal(r.binding.revision,1);
 assert.equal(r.binding.sessionId,f.b.sessionId);assert.deepEqual(r.binding.file,after);
 assert.equal(resolveFileLineage(r.binding,f.scope,f.file).status,'conflict');
 assert.equal(resolveFileLineage(r.binding,f.scope,after).status,'ready');
 const bad=advanceFileLineage(f.b,{...event,committedIdentity:f.file.identity});
 assert.equal(bad.binding.state,'unresolved');
 assert.equal(resolveFileLineage(bad.binding,f.scope,after).status,'conflict');
});
test('L03 confirmed move preserves exact object and session; replacement freezes association',()=>{
 const f=fixture(),after={...f.file,path:'other/b.md'};
 const event={...f.event,kind:'move',status:'confirmed',targetPath:after.path,after};
 const r=advanceFileLineage(f.b,event);assert.equal(r.binding.state,'active');assert.equal(r.binding.sessionId,f.b.sessionId);
 assert.equal(resolveFileLineage(r.binding,f.scope,after).status,'ready');
 const wrong=advanceFileLineage(f.b,{...event,after:{...after,birthtimeNs:'123456789001'}});
 assert.equal(wrong.binding.state,'unresolved');
 const wrongTarget=advanceFileLineage(f.b,{...event,targetPath:'other/c.md'});
 assert.equal(wrongTarget.binding.state,'unresolved');
});
test('L04 unknown mutations freeze, rejected operations preserve and confirmed detach denies context',()=>{
 const f=fixture();
 for(const kind of ['save','move','detach']){
  const u=advanceFileLineage(f.b,{...f.event,kind,status:'unknown'});assert.equal(u.binding.state,'unresolved');
  assert.equal(resolveFileLineage(u.binding,f.scope,f.file).status,'conflict');
  assert.equal(advanceFileLineage(u.binding,{...f.event,expectedRevision:1,kind,status:'rejected'}).status,'conflict');
  assert.deepEqual(advanceFileLineage(f.b,{...f.event,kind,status:'rejected'}).binding,f.b);
 }
 const d=advanceFileLineage(f.b,{...f.event,kind:'detach',status:'confirmed'});
 assert.equal(d.binding.state,'detached');assert.equal(resolveFileLineage(d.binding,f.scope,f.file).status,'conflict');
});
test('L05 stale revision, different root, and stale source evidence cannot advance',()=>{
 const f=fixture(),event={...f.event,kind:'detach',status:'confirmed'};
 for(const change of [{expectedRevision:2},{rootToken:'1:3:123456789000'},{before:{...f.file,identity:'wsid1:1:3'}}])
  assert.equal(advanceFileLineage(f.b,{...event,...change}).status,'conflict');
});
test('L06 unsafe path and legacy/rounded identity are rejected at initial binding',()=>{
 const f=fixture();
 for(const path of ['../a.md','C:/a.md','.weavespace/ai/x','docs/a.','docs/NUL.txt'])
  assert.equal(createFileLineage({...f.b,file:{...f.file,path}}).status,'invalid');
 for(const identity of ['1:88946092642404940','wsid1:0:1','wsid1:1:01','wsid1:1:18446744073709551616'])
  assert.equal(createFileLineage({...f.b,file:{...f.file,identity}}).status,'invalid');
 assert.equal(createFileLineage({...f.b,file:{...f.file,birthtimeNs:'0'}}).status,'invalid');
 assert.equal(createFileLineage({...f.b,file:{...f.file,get identity(){throw Error('getter invoked');}}}).status,'invalid');
});
