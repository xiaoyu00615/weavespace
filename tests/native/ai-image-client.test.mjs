import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {createAiClient} from '../../apps/shell/src/client/ai-client.ts';
import {parseAiTurnHistory} from '../../packages/contracts/ai-turn-view.ts';
import {summarizeSessionUsage} from '../../packages/contracts/ai-session-usage.ts';
import {buildConversationRows} from '../../plugins/ai-chat/conversation-view.ts';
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

test('E01 confirmed image-only history remains renderable with actual per-turn usage',()=>{
 const turnId=randomUUID(),at='2026-12-13T10:00:00.000Z',model={profileId:'vision',label:'Vision',wireModel:'vision'};
 const images=[{mimeType:'image/png',bytes:200},{mimeType:'image/png',bytes:200}];
 const user={revision:1,role:'user',content:'',chars:0,metadataState:'recorded',displayName:'User',at,model,turnId,images};
 const assistant={revision:2,role:'assistant',content:'answer',chars:6,metadataState:'recorded',at,model,turnId};
 const metrics={version:1,startedAt:at,endedAt:at,elapsedMs:100,firstVisibleMs:20,usage:{inputTokens:3,outputTokens:2,totalTokens:5}};
 const wire={revision:2,turns:[{turnId,status:'completed',user,assistant,metrics,metricsState:'recorded'}]};
 const history=parseAiTurnHistory(wire,true);
 assert.throws(()=>parseAiTurnHistory(wire),/Invalid conversation turn response/,'legacy transport must still reject image history');
 const rows=buildConversationRows(history);
 assert.deepEqual(rows[0].user.images,images);
 assert.equal(rows[0].status,'completed');
 const summary=summarizeSessionUsage(history);
 assert.equal(summary.status,'complete');
 assert.equal(summary.totalTurns,1);
 assert.equal(summary.inputTokens,3);
 assert.equal(summary.outputTokens,2);
 assert.equal(summary.totalTokens,5);
 const malformed=structuredClone(wire);malformed.turns[0].user.images[0].bytes=0;
 assert.throws(()=>summarizeSessionUsage(malformed),/Invalid conversation turn response/);
 const legacy=parseAiTurnHistory({revision:2,turns:[{...wire.turns[0],user:{...user,content:'question',chars:8,images:undefined}}].map(t=>{delete t.user.images;return t;})});
 assert.deepEqual(summarizeSessionUsage(legacy),summary);
});


test('COMPAT02B client preserves safe codec failure without replay or fake commit',async()=>{
 const original=globalThis.fetch,calls=[],events=[];
 globalThis.fetch=async(url,init)=>{
  calls.push(url);
  if(url.endsWith('/availability'))return Response.json({status:'APPLIED',available:true});
  if(url.endsWith('/session-token'))return Response.json({token:'fixture'});
  if(url.endsWith('/turn-capabilities'))return Response.json({status:'ready',turnProtocol:1,imageProtocol:1});
  if(url.endsWith('/send-images'))return Response.json({status:'failed',code:'webp-codec-unavailable'},{status:409});
  throw Error('unexpected route '+url);
 };
 try{
  const part={mimeType:'image/webp',base64:'UklGRjQAAABXRUJQVlA4TCgAAAAvAkAAAC8gEEjaH3qN+RcQFPk/2vwHH0QCg0K2EeDQvQSncBH9j2MF'};
  assert.deepEqual(await createAiClient(()=>true).imageTurns.send(ref,'vision','q',[part],e=>events.push(e),new AbortController().signal),{status:'failed',code:'webp-codec-unavailable'});
  assert.deepEqual(events,[]);
  assert.equal(calls.filter(x=>x.endsWith('/send-images')).length,1);
  assert.equal(calls.filter(x=>x.endsWith('/send')).length,0);
 }finally{globalThis.fetch=original;}
});


test('AI availability is denied locally in Demo without probing the managed Host',async()=>{
 const original=globalThis.fetch;let calls=0;
 globalThis.fetch=async()=>{calls++;throw Error('Demo must not make an AI Host request');};
 try{
  assert.equal(await createAiClient(()=>false).availability(),'not-allowed');
  assert.equal(calls,0);
 }finally{globalThis.fetch=original;}
});


test('MERGE-FIX-02 unavailable Host prevents provider API negotiation and credential UI routing',async()=>{
 const {resolveAiSettingsRoute}=await import('../../plugins/ai-chat/settings-route.ts');
 let calls=0;const providerSettings={supported:async()=>{calls++;return true;}};
 for(const state of ['not-allowed','unavailable'])assert.equal(await resolveAiSettingsRoute({availability:async()=>state,providerSettings}),'unavailable');
 assert.equal(await resolveAiSettingsRoute({availability:async()=>{throw Error('offline');},providerSettings}),'unconfirmed');
 assert.equal(calls,0);
 const original=globalThis.fetch;let requests=0;
 globalThis.fetch=async()=>{requests++;throw Error('unexpected request');};
 try{assert.equal(await resolveAiSettingsRoute(createAiClient(()=>false)),'unavailable');assert.equal(requests,0);}
 finally{globalThis.fetch=original;}
});
test('MERGE-FIX-02 confirmed Host negotiates modern or explicitly unsupported legacy API',async()=>{
 const {resolveAiSettingsRoute}=await import('../../plugins/ai-chat/settings-route.ts');
 const availability=async()=> 'available';
 assert.equal(await resolveAiSettingsRoute({availability,providerSettings:{supported:async()=>true}}),'provider');
 assert.equal(await resolveAiSettingsRoute({availability,providerSettings:{supported:async()=>false}}),'legacy');
 assert.equal(await resolveAiSettingsRoute({availability}),'legacy');
 assert.equal(await resolveAiSettingsRoute({availability,providerSettings:{supported:async()=>{throw Error('connection');}}}),'unconfirmed');
});
