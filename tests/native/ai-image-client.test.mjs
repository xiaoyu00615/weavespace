import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {createAiClient} from '../../apps/shell/src/client/ai-client.ts';
import {pngFixture} from './helpers/ai-image-fixture.mjs';
const ref={projectId:'p',projectDataId:randomUUID(),sessionId:randomUUID()},id=randomUUID();
const image={mimeType:'image/png',base64:pngFixture(2,2).toString('base64')};
const wire=(...x)=>new Response(x.map(v=>JSON.stringify(v)+'\n').join(''),{headers:{'content-type':'application/x-ndjson'}});
test('D07 new image client negotiates, sends once, reads image descriptors and bytes',async()=>{
 const original=globalThis.fetch,calls=[];
 const user={revision:1,role:'user',content:'',chars:0,metadataState:'missing',images:[{mimeType:image.mimeType,bytes:Buffer.from(image.base64,'base64').length}]};
 globalThis.fetch=async(url,init)=>{
  calls.push({url,body:init?.body});
  if(url.endsWith('/availability'))return Response.json({status:'APPLIED',available:true});
  if(url.endsWith('/session-token'))return Response.json({token:'fixture'});
  if(url.endsWith('/turn-capabilities'))return Response.json({status:'ready',turnProtocol:1,imageProtocol:1});
  if(url.endsWith('/send-images'))return wire({type:'accepted',requestId:id,turnProtocol:1,imageProtocol:1},{type:'event',event:{version:1,type:'message-accepted'}},{type:'event',event:{version:1,type:'assistant-committed'}},{type:'result',result:{status:'completed'}});
  if(url.endsWith('/read-image-turns'))return Response.json({status:'ready',revision:1,turns:[{turnId:null,status:'legacy',user}]});
  if(url.endsWith('/read-turn-images'))return Response.json({status:'ready',images:[image]});
  throw Error('unexpected route '+url);
 };
 try{
  const p=createAiClient(()=>true,()=> 'User').imageTurns;
  assert.equal((await p.send(ref,'vision','',[image],()=>{},new AbortController().signal)).status,'completed');
  assert.deepEqual(JSON.parse(calls.find(c=>c.url.endsWith('/send-images')).body),{...ref,profileId:'vision',content:'',turnProtocol:1,displayName:'User',imageProtocol:1,images:[image]});
  assert.deepEqual((await p.read(ref)).turns[0].user.images,user.images);
  assert.deepEqual(await p.readImages(ref,1),[image]);
 }finally{globalThis.fetch=original;}
});
test('D08 absent image protocol never falls back or replays, lost stream is unconfirmed',async()=>{
 const original=globalThis.fetch;try{
  for(const scenario of ['old','lost','wrong-ack']){
   const calls=[];
   globalThis.fetch=async(url)=>{
    calls.push(url);
    if(url.endsWith('/availability'))return Response.json({status:'APPLIED',available:true});
    if(url.endsWith('/session-token'))return Response.json({token:'fixture'});
    if(url.endsWith('/turn-capabilities'))return Response.json({status:'ready',turnProtocol:1,...(scenario==='old'?{}:{imageProtocol:1})});
    if(url.endsWith('/send-images'))return wire({type:'accepted',requestId:id,turnProtocol:1,...(scenario==='wrong-ack'?{}:{imageProtocol:1})},{type:'event',event:{version:1,type:'message-accepted'}});
    throw Error('unexpected route '+url);
   };
   assert.equal((await createAiClient(()=>true).imageTurns.send(ref,'vision','q',[image],()=>{},new AbortController().signal)).status,'unavailable');
   assert.equal(calls.filter(x=>x.endsWith('/send-images')).length,scenario==='old'?0:1);
   assert.equal(calls.filter(x=>x.endsWith('/send')).length,0);
  }
 }finally{globalThis.fetch=original;}
});
