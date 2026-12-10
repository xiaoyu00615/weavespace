import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createRequire} from 'node:module';
import {randomUUID} from 'node:crypto';
import {mkdtempSync,realpathSync,rmSync,writeFileSync,readFileSync,readdirSync,linkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {readStoredSession,appendStoredSession} from '../../packages/storage/ai-session-store.ts';
const require=createRequire(import.meta.url);
const native=require(resolve('packages/storage/native/windows/build/Release/ai_session_native.node'));
const temp=realpathSync.native(tmpdir());
const request=(expectedHead=null,content='hello')=>({mutationId:randomUUID(),expectedHead,message:{role:'user',content}});
function fixture(fn){
 const dir=mkdtempSync(join(temp,'ws-ai-store-'));let parent;
 try{
  parent=native.openDirectory(dir);
  const scope={projectDataId:randomUUID(),sessionId:randomUUID()};
  const context={port:native,parent,scope,authorized:()=>true};
  fn(context,dir);
 }finally{if(parent)native.close(parent);rmSync(dir,{recursive:true,force:true});}
}
test('S01 empty read does not create; append persists after fresh handle acquisition',()=>fixture((c,dir)=>{
 assert.deepEqual(readStoredSession(c),{status:'ready',revision:0,head:null,messages:[]});
 assert.deepEqual(readdirSync(dir),[]);
 const q=request();const first=appendStoredSession(c,q);assert.equal(first.status,'committed');
 assert.deepEqual(readdirSync(dir),['commit-000001.json']);
 const h=native.openDirectory(dir);
 try{
  const reopened={...c,parent:h};const s=readStoredSession(reopened);
  assert.equal(s.status,'ready');assert.equal(s.head,first.digest);assert.deepEqual(s.messages,[q.message]);
  assert.equal(appendStoredSession(reopened,q).status,'duplicate');
  const next=request(first.digest,'第二条');const second=appendStoredSession(reopened,next);assert.equal(second.status,'committed');
  assert.deepEqual(readStoredSession(reopened).messages,[q.message,next.message]);
  assert.equal(appendStoredSession(reopened,q).status,'duplicate');
  assert.equal(appendStoredSession(reopened,request(first.digest)).status,'conflict');
  assert.equal(appendStoredSession(reopened,{...q,message:{role:'user',content:'changed'}}).status,'conflict');
 }finally{native.close(h);}
}));
test('S02 holes and invalid UTF8 are not empty history',()=>fixture((c,dir)=>{
 writeFileSync(join(dir,'commit-000002.json'),'FOREIGN');
 assert.equal(readStoredSession(c).status,'conflict');assert.equal(appendStoredSession(c,request()).status,'conflict');
 assert.equal(readFileSync(join(dir,'commit-000002.json'),'utf8'),'FOREIGN');
}));
test('S03 hardlinked commit cannot be read or overwritten',()=>fixture((c,dir)=>{
 const other=join(dir,'foreign');writeFileSync(other,'FOREIGN');linkSync(other,join(dir,'commit-000001.json'));
 assert.equal(readStoredSession(c).status,'unavailable');assert.equal(appendStoredSession(c,request()).status,'unavailable');
 assert.equal(readFileSync(other,'utf8'),'FOREIGN');
}));
test('S04 invalid UTF8 and mismatched scope fail closed',()=>fixture((c,dir)=>{
 const first=appendStoredSession(c,request());assert.equal(first.status,'committed');
 assert.equal(readStoredSession({...c,scope:{...c.scope,sessionId:randomUUID()}}).status,'conflict');
 writeFileSync(join(dir,'commit-000001.json'),Buffer.from([0xff]));
 assert.equal(readStoredSession(c).status,'conflict');
}));
test('S05 revoked before publication discards only never-published stage',()=>fixture((c,dir)=>{
 let allowed=true;
 const port={...c.port,readFile:native.readFile,createFile:(...args)=>{const h=native.createFile(...args);allowed=false;return h;},publishNoReplace:native.publishNoReplace,discardStagedFile:native.discardStagedFile,close:native.close};
 assert.equal(appendStoredSession({...c,port,authorized:()=>allowed},request()).status,'unavailable');
 assert.deepEqual(readdirSync(dir),[]);
}));
test('S06 ambiguous publication is not retried; exact mutation recovers as duplicate',()=>fixture((c,dir)=>{
 const q=request();
 const port={readFile:native.readFile,createFile:native.createFile,publishNoReplace:(...args)=>{native.publishNoReplace(...args);throw Object.assign(new Error('lost receipt'),{code:'EIO'});},discardStagedFile:()=>{assert.fail('must not discard attempted stage');},close:native.close};
 assert.equal(appendStoredSession({...c,port},q).status,'unknown');
 assert.equal(appendStoredSession(c,q).status,'duplicate');assert.equal(readStoredSession(c).revision,1);
}));
test('S07 losing writer retains stage and never overwrites committed bytes',()=>fixture((c,dir)=>{
 const winner=request(null,'winner'),loser=request(null,'loser');let won;
 const port={readFile:native.readFile,createFile:(...args)=>{const h=native.createFile(...args);won=appendStoredSession(c,winner);return h;},publishNoReplace:native.publishNoReplace,discardStagedFile:()=>{assert.fail('must not discard attempted stage');},close:native.close};
 assert.equal(appendStoredSession({...c,port},loser).status,'conflict');assert.equal(won.status,'committed');
 assert.deepEqual(readStoredSession(c).messages,[winner.message]);
 assert.equal(readdirSync(dir).filter(x=>x.startsWith('stage-')).length,1);
}));
test('S08 no authority means no native calls or data exposure',()=>{
 const port=new Proxy({}, {get(){assert.fail('denied operation accessed native port');}});
 const c={port,parent:null,scope:{projectDataId:randomUUID(),sessionId:randomUUID()},authorized:()=>false};
 assert.equal(readStoredSession(c).status,'unavailable');assert.equal(appendStoredSession(c,request()).status,'unavailable');
});
