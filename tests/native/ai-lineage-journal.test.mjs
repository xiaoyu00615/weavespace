import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createRequire} from 'node:module';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,realpathSync,rmSync,readdirSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {initializeLineageJournal,readLineageJournal,beginLineageMutation,finishLineageMutation} from '../../packages/storage/ai-lineage-journal.ts';
const native=createRequire(import.meta.url)(resolve('packages/storage/native/windows/build/Release/ai_session_native.node'));
const temp=realpathSync.native(tmpdir());
function fixture(fn){
 const dir=mkdtempSync(join(temp,'ws-ai-lineage-journal-'));let parent;
 try{
  parent=native.openDirectory(dir);
  const scope={projectDataId:randomUUID(),sessionId:randomUUID(),lineageId:randomUUID(),rootToken:'1:2:123456789000'};
  const file={path:'docs/a.md',identity:'wsid1:1:88946092642404940',birthtimeNs:'123456789000'};
  const binding={version:1,...scope,revision:0,state:'active',file};
  const c={...scope,port:native,parent,authorized:()=>true};
  const event={rootToken:scope.rootToken,expectedRevision:0,before:file,kind:'move',status:'confirmed',targetPath:'docs/b.md',after:{...file,path:'docs/b.md'}};
  fn({dir,c,binding,event,file});
 }finally{if(parent)native.close(parent);rmSync(dir,{recursive:true,force:true});}
}
test('J01 durable intent blocks association until confirmed result; fresh handle recovers',()=>fixture(f=>{
 assert.equal(readLineageJournal(f.c).status,'unavailable');assert.deepEqual(readdirSync(f.dir),[]);
 assert.equal(initializeLineageJournal(f.c,f.binding).status,'ready');
 const p=beginLineageMutation(f.c,'move',0,f.file);assert.equal(p.status,'prepared');
 const h=native.openDirectory(f.dir);
 try{
  const c={...f.c,parent:h};
  assert.equal(readLineageJournal(c).status,'pending');
  assert.equal(beginLineageMutation(c,'move',0,f.file).status,'pending');
  const r=finishLineageMutation(c,p.ticket,f.event);assert.equal(r.status,'ready');
  assert.equal(r.binding.file.path,'docs/b.md');assert.equal(r.binding.revision,1);
  assert.deepEqual(readLineageJournal(f.c),r);
  assert.equal(finishLineageMutation(c,p.ticket,f.event).status,'conflict');
 }finally{native.close(h);}
}));
test('J02 unknown result stays unresolved; no silent rebinding',()=>fixture(f=>{
 assert.equal(initializeLineageJournal(f.c,f.binding).status,'ready');
 const p=beginLineageMutation(f.c,'move',0,f.file);assert.equal(p.status,'prepared');
 const e={kind:'move',status:'unknown',rootToken:f.event.rootToken,expectedRevision:0,before:f.file};
 const r=finishLineageMutation(f.c,p.ticket,e);assert.equal(r.status,'ready');assert.equal(r.binding.state,'unresolved');
 assert.equal(readLineageJournal(f.c).binding.state,'unresolved');
 assert.equal(beginLineageMutation(f.c,'move',1,f.file).status,'conflict');
}));
test('J03 rejected operation preserves binding and a fresh intent uses next slot',()=>fixture(f=>{
 assert.equal(initializeLineageJournal(f.c,f.binding).status,'ready');
 const p=beginLineageMutation(f.c,'move',0,f.file);assert.equal(p.status,'prepared');
 const e={kind:'move',status:'rejected',rootToken:f.event.rootToken,expectedRevision:0,before:f.file};
 assert.deepEqual(finishLineageMutation(f.c,p.ticket,e).binding,f.binding);
 const next=beginLineageMutation(f.c,'move',0,f.file);assert.equal(next.status,'prepared');assert.equal(next.ticket.index,2);
 assert.equal(finishLineageMutation(f.c,next.ticket,f.event).status,'ready');
}));
test('J04 orphan slots and conflicting initialization preserve bytes',()=>fixture(f=>{
 const orphan=join(f.dir,'lineage-000002-result.json');writeFileSync(orphan,'FOREIGN');
 assert.equal(initializeLineageJournal(f.c,f.binding).status,'conflict');
 assert.equal(readFileSync(orphan,'utf8'),'FOREIGN');
 assert.deepEqual(readdirSync(f.dir),['lineage-000002-result.json']);
}));
test('J05 invalid ticket and authority revocation leave durable pending record',()=>fixture(f=>{
 assert.equal(initializeLineageJournal(f.c,f.binding).status,'ready');
 const p=beginLineageMutation(f.c,'move',0,f.file);assert.equal(p.status,'prepared');
 assert.equal(finishLineageMutation(f.c,{...p.ticket,intentDigest:'0'.repeat(64)},f.event).status,'conflict');
 assert.equal(finishLineageMutation({...f.c,authorized:()=>false},p.ticket,f.event).status,'unavailable');
 assert.equal(readLineageJournal(f.c).status,'pending');
 assert.equal(readLineageJournal({...f.c,projectDataId:randomUUID()}).status,'conflict');
}));
test('J06 invalid post-save identity freezes rather than binds replacement',()=>fixture(f=>{
 assert.equal(initializeLineageJournal(f.c,f.binding).status,'ready');
 const p=beginLineageMutation(f.c,'save',0,f.file);assert.equal(p.status,'prepared');
 const e={kind:'save',status:'committed',rootToken:f.event.rootToken,expectedRevision:0,before:f.file,committedIdentity:'wsid1:1:3',after:{...f.file,identity:'wsid1:1:4'}};
 const r=finishLineageMutation(f.c,p.ticket,e);
 assert.equal(r.status,'ready');assert.equal(r.binding.state,'unresolved');
 assert.deepEqual(readLineageJournal(f.c),r);
}));
