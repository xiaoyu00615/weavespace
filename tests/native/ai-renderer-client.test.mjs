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

test('AIUX02-W01 snapshot display name before capability probe; one versioned send',async()=>{
 const original=globalThis.fetch,calls=[];let name='First';
 globalThis.fetch=async(url,init)=>{
  calls.push({url,init});
  if(url.endsWith('/availability'))return Response.json({status:'APPLIED',available:true});
  if(url==='/api/session-token')return Response.json({token:'synthetic'});
  if(url.endsWith('/turn-capabilities')){name='Later';return Response.json({status:'ready',turnProtocol:1});}
  if(url.endsWith('/send'))return new Response(wire({...accept,turnProtocol:1},user,delta,assistant,done),{headers:{'content-type':'application/x-ndjson'}});
  throw Error('unexpected route');
 };
 try{const port=createAiClient(()=>true,()=>name);
  assert.equal((await port.turns.send(ref,'model','q',()=>{},new AbortController().signal)).status,'completed');
  const sends=calls.filter(c=>c.url.endsWith('/send'));assert.equal(sends.length,1);
  assert.deepEqual(JSON.parse(sends[0].init.body),{...ref,profileId:'model',content:'q',turnProtocol:1,displayName:'First'});
 }finally{globalThis.fetch=original;}
});
test('AIUX02-W02 only explicit 404 before send permits V1; no replay on lost result',async()=>{
 const original=globalThis.fetch;
 try{for(const scenario of ['legacy','denied','malformed','lost']){
  let sends=0,body;
  globalThis.fetch=async(url,init)=>{
   if(url.endsWith('/availability'))return Response.json({status:'APPLIED',available:true});
   if(url==='/api/session-token')return Response.json({token:'synthetic'});
   if(url.endsWith('/turn-capabilities'))return scenario==='legacy'?Response.json({status:'unavailable'},{status:404}):scenario==='denied'?Response.json({status:'unavailable'},{status:403}):Response.json({status:'ready',turnProtocol:scenario==='malformed'?99:1});
   if(url.endsWith('/send')){sends++;body=JSON.parse(init.body);return new Response(scenario==='lost'?wire({...accept,turnProtocol:1},user):wire(accept,user,assistant,done),{headers:{'content-type':'application/x-ndjson'}});}
   throw Error('unexpected route');
  };
  const r=await createAiClient(()=>true,()=> 'Name').turns.send(ref,'model','q',()=>{},new AbortController().signal);
  assert.equal(r.status,scenario==='legacy'?'completed':'unavailable');assert.equal(sends,['legacy','lost'].includes(scenario)?1:0);
  if(scenario==='legacy')assert.deepEqual(body,{...ref,profileId:'model',content:'q'});
 }}finally{globalThis.fetch=original;}
});
test('AIUX02-W03 strict new history read and explicit legacy fallback',async()=>{
 const original=globalThis.fetch;
 const model={profileId:'model',label:'Actual',wireModel:'wire'},at='2026-12-13T01:00:00.000Z';
 const u={revision:1,role:'user',content:'你好😀',chars:3,metadataState:'recorded',turnId:requestId,at,model,displayName:'Name'};
 const a={revision:2,role:'assistant',content:'ok',chars:2,metadataState:'recorded',turnId:requestId,at,model};
 try{for(const scenario of ['new','legacy','bad','secret']){
  globalThis.fetch=async(url)=>{
   if(url.endsWith('/availability'))return Response.json({status:'APPLIED',available:true});
   if(url==='/api/session-token')return Response.json({token:'synthetic'});
   if(url.endsWith('/turn-capabilities'))return scenario==='legacy'?Response.json({status:'unavailable'},{status:404}):Response.json({status:'ready',turnProtocol:1});
   if(url.endsWith('/read-turns'))return Response.json({status:'ready',revision:2,turns:[{turnId:requestId,status:'completed',user:u,assistant:scenario==='bad'?{...a,revision:1}:scenario==='secret'?{...a,credential:'private'}:a}]});
   if(url.endsWith('/read')){assert.equal(scenario,'legacy');return Response.json({status:'ready',messages:[{role:'user',content:'old'},{role:'assistant',content:'old reply'}]});}
   throw Error('unexpected route');
  };
  const p=createAiClient(()=>true);
  if(scenario==='bad'||scenario==='secret')await assert.rejects(p.turns.read(ref));
  else {const r=await p.turns.read(ref);assert.equal(r.revision,2);assert.deepEqual(r.turns.map(t=>t.status),scenario==='legacy'?['legacy','legacy']:['completed']);if(scenario==='new')assert.equal(r.turns[0].assistant.model.wireModel,'wire');}
 }}finally{globalThis.fetch=original;}
});

test('AIUX02A-C01 visual port accepts bounded projection, rejects injected or duplicate rows, explicit old fallback',async()=>{
 const original=globalThis.fetch;
 const shape={kind:'circle',fill:'currentColor',stroke:'none',strokeWidth:1.6,cx:12,cy:12,r:4};
 const row={profileId:'test',wireModel:'wire',source:'plugin',visual:{version:1,icon:{viewBox:[0,0,24,24],shapes:[shape]}}};
 try{for(const scenario of ['ok','legacy','malicious','duplicate','denied']){
  globalThis.fetch=async(url,init)=>{
   if(url.endsWith('/availability'))return Response.json({status:'APPLIED',available:true});
   if(url==='/api/session-token')return Response.json({token:'synthetic'});
   if(url.endsWith('/model-visuals')){
    assert.deepEqual(JSON.parse(init.body),{projectId:'p'});
    if(scenario==='legacy')return Response.json({status:'unavailable'},{status:404});
    if(scenario==='denied')return Response.json({status:'unavailable'},{status:403});
    return Response.json({status:'ready',visuals:scenario==='malicious'?[{...row,visual:{...row.visual,icon:{...row.visual.icon,shapes:[{...shape,onload:'alert(1)'}]}}}]:scenario==='duplicate'?[row,row]:[row]});
   }
   throw Error('unexpected route');
  };
  const p=createAiClient(()=>true);
  if(['malicious','duplicate','denied'].includes(scenario))await assert.rejects(p.modelVisuals.list('p'));
  else assert.deepEqual(await p.modelVisuals.list('p'),scenario==='legacy'?[]:[row]);
 }}finally{globalThis.fetch=original;}
});
test('AIUX02A-C02 visual invalidation brackets even uncertain adapter change; no Demo network',async()=>{
 const original=globalThis.fetch;let calls=0;
 globalThis.fetch=async(url)=>{calls++;if(url.endsWith('/availability'))return Response.json({status:'APPLIED',available:true});if(url==='/api/session-token')return Response.json({token:'synthetic'});throw Error('lost reply');};
 try{
  const p=createAiClient(()=>true),revisions=[];const off=p.modelVisuals.subscribe(()=>revisions.push(p.modelVisuals.revision()));
  await assert.rejects(p.adapterPlugins.setEnabled('test',false,true));
  assert.deepEqual(revisions,[1,2]);off();
  const before=calls;await assert.rejects(createAiClient(()=>false).modelVisuals.list('p'));assert.equal(calls,before);
 }finally{globalThis.fetch=original;}
});

test('AIUX04-C03 explicit stop sends one scoped cancel with original token, keeps stream through confirmed terminal',async()=>{
 const original=globalThis.fetch,calls=[],stop=new AbortController(),life=new AbortController();
 let output,sendSignal,tokenCalls=0;
 const enc=new TextEncoder();
 globalThis.fetch=async(url,init)=>{
  calls.push({url,init});
  if(url.endsWith('/availability'))return Response.json({status:'APPLIED',available:true});
  if(url==='/api/session-token')return Response.json({token:'synthetic-'+(++tokenCalls)});
  if(url.endsWith('/send')){
   sendSignal=init.signal;
   return new Response(new ReadableStream({start(c){output=c;c.enqueue(enc.encode(wire(accept,user,delta)));}}),{headers:{'content-type':'application/x-ndjson'}});
  }
  if(url.endsWith('/cancel')){
   assert.equal(init.headers['x-ws-token'],'synthetic-1');
   assert.deepEqual(JSON.parse(init.body),{...ref,requestId});
   assert.equal(sendSignal.aborted,false);
   output.enqueue(enc.encode(wire({type:'event',event:{version:1,type:'turn-cancelled'}},{type:'result',result:{status:'cancelled'}})));
   output.close();
   return Response.json({status:'cancelled'});
  }
  throw Error('unexpected route '+url);
 };
 try{
  const port=createAiClient(()=>true);assert.equal(port.explicitStop,true);
  const r=await port.send(ref,'model','q',e=>{if(e.type==='delta'){stop.abort();stop.abort();}},life.signal,stop.signal);
  assert.equal(r.status,'cancelled');assert.equal(life.signal.aborted,false);
  assert.equal(calls.filter(x=>x.url.endsWith('/cancel')).length,1);assert.equal(calls.filter(x=>x.url.endsWith('/send')).length,1);
  assert.equal(tokenCalls,1);
 }finally{globalThis.fetch=original;}
});
test('AIUX04-C04 early stop after HTTP admission queues until accepted ID; pre-stop makes no request',async()=>{
 const original=globalThis.fetch,calls=[],stop=new AbortController();
 let output;const enc=new TextEncoder();
 globalThis.fetch=async(url,init)=>{
  calls.push({url,init});
  if(url.endsWith('/availability'))return Response.json({status:'APPLIED',available:true});
  if(url==='/api/session-token')return Response.json({token:'synthetic'});
  if(url.endsWith('/send')){
   stop.abort();
   return new Response(new ReadableStream({start(c){output=c;c.enqueue(enc.encode(wire(accept,user)));}}),{headers:{'content-type':'application/x-ndjson'}});
  }
  if(url.endsWith('/cancel')){
   assert.deepEqual(JSON.parse(init.body),{...ref,requestId});
   output.enqueue(enc.encode(wire({type:'result',result:{status:'cancelled'}})));output.close();
   return Response.json({status:'cancelled'});
  }
  throw Error('unexpected route');
 };
 try{
  const port=createAiClient(()=>true);
  assert.equal((await port.send(ref,'model','q',()=>{},new AbortController().signal,stop.signal)).status,'cancelled');
  assert.equal(calls.filter(x=>x.url.endsWith('/cancel')).length,1);
  const n=calls.length;
  assert.equal((await port.send(ref,'model','q',()=>{},new AbortController().signal,stop.signal)).status,'cancelled');
  assert.equal(calls.length,n);
 }finally{globalThis.fetch=original;}
});
test('AIUX04-C05 denied cancel never fabricates cancelled terminal or retries send',async()=>{
 const original=globalThis.fetch,calls=[],stop=new AbortController();let output;
 const enc=new TextEncoder();
 globalThis.fetch=async(url,init)=>{
  calls.push({url,init});
  if(url.endsWith('/availability'))return Response.json({status:'APPLIED',available:true});
  if(url==='/api/session-token')return Response.json({token:'synthetic'});
  if(url.endsWith('/send'))return new Response(new ReadableStream({start(c){output=c;c.enqueue(enc.encode(wire(accept,user,delta)));}}),{headers:{'content-type':'application/x-ndjson'}});
  if(url.endsWith('/cancel')){output.close();return Response.json({status:'unavailable'},{status:403});}
  throw Error('unexpected route');
 };
 try{
  const r=await createAiClient(()=>true).send(ref,'model','q',e=>{if(e.type==='delta')stop.abort();},new AbortController().signal,stop.signal);
  assert.equal(r.status,'unavailable');assert.equal(calls.filter(x=>x.url.endsWith('/cancel')).length,1);assert.equal(calls.filter(x=>x.url.endsWith('/send')).length,1);
 }finally{globalThis.fetch=original;}
});

test('AIUX05-C01 title page exact scope and order, explicit old Host fallback, no rename replay',async()=>{
 const original=globalThis.fetch,calls=[];let mode='ready';
 const edit={expectedRevision:0,expectedHead:null,mutationId:randomUUID(),title:'标题'};
 globalThis.fetch=async(url,init)=>{
  calls.push({url,init});
  if(url.endsWith('/availability'))return Response.json({status:'APPLIED',available:true});
  if(url==='/api/session-token')return Response.json({token:'synthetic'});
  if(url.endsWith('/session-titles')){
   assert.deepEqual(JSON.parse(init.body),{projectId:ref.projectId,projectDataId:ref.projectDataId,sessionIds:[ref.sessionId]});
   if(mode==='legacy')return Response.json({status:'unavailable'},{status:404});
   return Response.json({status:'ready',projectDataId:mode==='foreign'?randomUUID():ref.projectDataId,titles:[{sessionId:ref.sessionId,status:'ready',revision:0,head:null,title:null}]});
  }
  if(url.endsWith('/rename-session')){assert.deepEqual(JSON.parse(init.body),{...ref,rename:edit});return Response.json(mode==='lost'?{status:'committed',revision:2,head:'a'.repeat(64),title:edit.title}:{status:'committed',revision:1,head:'a'.repeat(64),title:edit.title});}
  throw Error('unexpected route');
 };
 try{
  const port=createAiClient(()=>true);
  assert.deepEqual(await port.sessionTitles.list(ref.projectId,ref.projectDataId,[ref.sessionId]),[{sessionId:ref.sessionId,status:'ready',revision:0,head:null,title:null}]);
  mode='foreign';await assert.rejects(port.sessionTitles.list(ref.projectId,ref.projectDataId,[ref.sessionId]));
  mode='legacy';assert.equal(await port.sessionTitles.list(ref.projectId,ref.projectDataId,[ref.sessionId]),null);
  mode='ready';assert.equal((await port.sessionTitles.rename(ref,edit)).status,'committed');
  mode='lost';assert.equal((await port.sessionTitles.rename(ref,edit)).status,'unknown');
  assert.equal(calls.filter(x=>x.url.endsWith('/rename-session')).length,2);
 }finally{globalThis.fetch=original;}
});
