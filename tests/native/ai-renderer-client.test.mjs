import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {createAiClient} from '../../apps/shell/src/client/ai-client.ts';
import {createAgentClient} from '../../apps/shell/src/client/agent-client.ts';
const ref={projectId:'p',projectDataId:randomUUID(),sessionId:randomUUID()};
const requestId=randomUUID();
async function fixture(fn,frames,availability=true){
 const original=globalThis.fetch,calls=[];
 globalThis.fetch=async(url,init)=>{
  calls.push({url,init});
  if(url==='/api/extensions/ai/availability')return Response.json({status:'APPLIED',available:availability});
  if(url==='/api/session-token')return Response.json({token:'synthetic'});
  if(url==='/api/extensions/ai/send'){
   const bytes=new TextEncoder().encode(frames);
   return new Response(new ReadableStream({start(c){for(let i=0;i<bytes.length;i+=7)c.enqueue(bytes.subarray(i,i+7));c.close();}}),{headers:{'content-type':'application/x-ndjson'}});
  }
  throw Error('unexpected route');
 };
 try{await fn(createAiClient(()=>true),calls);}finally{globalThis.fetch=original;}
}
const accept={type:'accepted',requestId};
const user={type:'event',event:{version:1,type:'message-accepted',revision:1}};
const delta={type:'event',event:{version:1,type:'model',event:{type:'delta',text:'你好'}}};
const assistant={type:'event',event:{version:1,type:'assistant-committed',revision:2}};
const done={type:'result',result:{status:'completed'}};
const wire=(...f)=>f.map(v=>JSON.stringify(v)+'\n').join('');
test('UI01 renderer client decodes fragmented UTF-8 and requires committed completion',()=>fixture(async(port,calls)=>{
 const events=[];const r=await port.send(ref,'model','question',e=>events.push(e),new AbortController().signal);
 assert.equal(r.status,'completed');assert.deepEqual(events.map(e=>e.type),['accepted','user-committed','delta','assistant-committed']);
 assert.equal(events[2].text,'你好');assert.equal(calls.length,3);
 assert.equal(calls[0].url,'/api/extensions/ai/availability');
 assert.equal(calls[2].init.headers['x-ws-token'],'synthetic');
},wire(accept,user,delta,assistant,done)));
test('UI02 truncated or falsely completed stream is unconfirmed and never replayed',async()=>{
 for(const frames of [wire(accept,user,delta),wire(accept,user,delta,done)]){
  await fixture(async(port,calls)=>{
   const r=await port.send(ref,'model','q',()=>{},new AbortController().signal);
   assert.equal(r.status,'unavailable');assert.equal(calls.length,3);
  },frames);
 }
});
test('UI03 pre-aborted send makes no request',()=>fixture(async(port,calls)=>{
 const c=new AbortController();c.abort();
 assert.equal((await port.send(ref,'model','q',()=>{},c.signal)).status,'cancelled');assert.equal(calls.length,0);
},''));

test('UI04 Demo guard rejects before any real request',()=>fixture(async(_port,calls)=>{
 const p=createAiClient(()=>false);await assert.rejects(p.projects());await assert.rejects(p.create('p'));assert.equal((await p.send(ref,'model','q',()=>{},new AbortController().signal)).status,'unavailable');assert.equal(calls.length,0);
},''));

test('UI05 missing AI Host extension blocks requests before session token or AI POST',()=>fixture(async(port,calls)=>{
 await assert.rejects(port.projects());
 await assert.rejects(port.create('p'));
 assert.equal((await port.send(ref,'model','q',()=>{},new AbortController().signal)).status,'unavailable');
 assert.equal(calls.length,3);
 assert.ok(calls.every(c=>c.url==='/api/extensions/ai/availability'));
},'',false));

test('UI06 Agent client does not call the AI extension when Host reports it unavailable',async()=>{
 const original=globalThis.fetch,calls=[];
 globalThis.fetch=async(url,init)=>{
  calls.push({url,init});
  if(url==='/api/extensions/ai/availability')return Response.json({status:'APPLIED',available:false});
  throw Error('unexpected route '+url);
 };
 try{
  const port=createAgentClient(()=>true),signal=new AbortController().signal;
  await assert.rejects(port.projects(signal));
  await assert.rejects(port.status('p',signal));
  assert.ok(calls.length===2&&calls.every(c=>c.url==='/api/extensions/ai/availability'));
 }finally{globalThis.fetch=original;}
});


test('UI07 AI project selector intersects confirmed Host admission and READY projects',async()=>{
 const original=globalThis.fetch,calls=[];
 globalThis.fetch=async(url,init)=>{
  calls.push({url:String(url),init});
  if(url==='/api/extensions/ai/availability')return Response.json({status:'APPLIED',available:true});
  if(url==='/api/session-token')return Response.json({token:'synthetic'});
  if(url==='/api/extensions/ai/projects')return Response.json({status:'ready',projectIds:['allowed','offline','not-listed']});
  if(String(url)==='/api/projects')return Response.json({status:'APPLIED',projects:[
   {projectId:'unapproved',name:'Unapproved',status:'READY'},
   {projectId:'allowed',name:'Allowed',status:'READY'},
   {projectId:'offline',name:'Offline',status:'UNAVAILABLE'}
  ]});
  throw Error('unexpected route '+url);
 };
 try{
  assert.deepEqual(await createAiClient(()=>true).projects(),[{projectId:'allowed',name:'Allowed'}]);
  const admission=calls.find(c=>c.url==='/api/extensions/ai/projects');
  assert.equal(admission.init.headers['x-ws-token'],'synthetic');
  assert.equal(admission.init.body,'{}');
 }finally{globalThis.fetch=original;}
});
test('UI08 malformed or unavailable AI admission never falls back to all workspace projects',async()=>{
 const original=globalThis.fetch;
 try{
  for(const body of [{status:'ready',projectIds:['allowed','allowed']},{status:'ready',projectIds:[42]},{status:'unavailable'}]){
   let workspaceCalls=0;
   globalThis.fetch=async(url)=>{
    if(url==='/api/extensions/ai/availability')return Response.json({status:'APPLIED',available:true});
    if(url==='/api/session-token')return Response.json({token:'synthetic'});
    if(url==='/api/extensions/ai/projects')return Response.json(body);
    if(String(url)==='/api/projects')workspaceCalls++;
    throw Error('unexpected route '+url);
   };
   await assert.rejects(createAiClient(()=>true).projects());
   assert.equal(workspaceCalls,0);
  }
 }finally{globalThis.fetch=original;}
});
