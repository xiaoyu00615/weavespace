import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {createProjectChatRuntime} from '../../packages/ai/project-chat-runtime.ts';
import {prepareImages} from '../../packages/storage/ai-image-attachment.ts';
import {pngFixture} from './helpers/ai-image-fixture.mjs';
const ref={projectId:'p',projectDataId:randomUUID(),sessionId:randomUUID()};
const image=()=>({mimeType:'image/png',data:pngFixture(2,2)});
function fixture(){
 const rows=[],images=new Map(),calls=[],requests=[];let visual=true,allowed=true,missing=false,mutate=false;
 const append=(request,message=request.message)=>{rows.push(message);return {status:'committed',digest:'h'+rows.length,revision:rows.length};};
 const sessions={
  async read(){return {status:'ready',revision:rows.length,head:rows.length?'h'+rows.length:null,messages:[...rows]};},
  async append(){assert.fail('legacy append');},
  async appendTurn(_r,q){calls.push('text-append');return append(q);},
  async appendImageTurn(_r,q,m,parts){calls.push('image-append');assert.equal(m.chars,Array.from(q.message.content).length);const p=prepareImages(parts);images.set(rows.length+1,p);return append(q,{...q.message,images:p.map(x=>x.reference)});},
  async readTurnImages(_r,rev,permit){calls.push('image-read');assert.equal(permit(),true);if(missing)return {status:'missing'};const p=images.get(rev);return {status:'ready',images:p.map(x=>({...x,data:mutate?Buffer.alloc(x.data.length):x.data}))};},
  async writeTerminal(){return {status:'committed'};}
 };
 const models={list:()=>[{id:'m',label:'Vision',model:'wire',supportsImages:visual}],async run(_a,_p,m){calls.push('model');requests.push(m);return {status:'completed',runId:'r',text:'answer'};},cancel(){return false;}};
 const chat=createProjectChatRuntime({actorId:'host',sessions,models});
 const send=(content,parts,protocol=true)=>chat.send(ref,'m',content,()=>{},undefined,{turnId:randomUUID(),displayName:'User',permit:()=>allowed,...(protocol?{imageProtocol:1}:{}),...(parts?{images:parts}:{})});
 return {send,rows,calls,requests,setVisual(v){visual=v;},setMissing(v){missing=v;},setMutate(v){mutate=v;},deny(){allowed=false;}};
}
test('D04 image-only turn commits before model; follow-up resolves original revision and bytes',async()=>{
 const f=fixture(),p=image(),original=Buffer.from(p.data);
 const pending=f.send('',[p]);p.data.fill(0);
 assert.equal((await pending).status,'completed');
 assert.deepEqual(f.calls,['image-append','model','text-append']);
 assert.equal(f.requests[0][0].content[0].type,'image');
 assert.deepEqual(Buffer.from(f.requests[0][0].content[0].data),original);
 assert.equal((await f.send('follow up')).status,'completed');
 assert.deepEqual(Buffer.from(f.requests[1][0].content[0].data),original);
 assert.deepEqual(f.requests[1].at(-1),{role:'user',content:'follow up'});
});
test('D05 text-only model, old protocol, missing or changed attachment fail before user append/model',async()=>{
 const f=fixture();f.setVisual(false);
 assert.equal((await f.send('x',[image()])).code,'capability');
 assert.deepEqual(f.calls,[]);
 f.setVisual(true);assert.equal((await f.send('x',[image()])).status,'completed');
 const n=f.rows.length,models=f.requests.length;
 f.setVisual(false);assert.equal((await f.send('next')).code,'capability');
 f.setVisual(true);assert.equal((await f.send('next',undefined,false)).code,'image-context-unavailable');
 f.setMissing(true);assert.equal((await f.send('next')).code,'image-context-conflict');
 f.setMissing(false);f.setMutate(true);assert.equal((await f.send('next')).code,'image-context-conflict');
 assert.equal(f.rows.length,n);assert.equal(f.requests.length,models);
});
test('D06 image context count overflow rejects before append, no silent truncation',async()=>{
 const f=fixture(),parts=Array.from({length:4},image);
 assert.equal((await f.send('first',parts)).status,'completed');
 assert.equal((await f.send('second',parts)).status,'completed');
 const n=f.rows.length;
 assert.equal((await f.send('third',[image()])).code,'image-context-limit');
 assert.equal(f.rows.length,n);assert.equal(f.requests.length,2);
});
