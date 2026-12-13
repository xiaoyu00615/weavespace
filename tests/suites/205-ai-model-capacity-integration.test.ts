import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createProviderModelConfig} from '../../packages/ai/provider-model-config.ts';
import {createProjectChatRuntime} from '../../packages/ai/project-chat-runtime.ts';
import {parseAiInputLimits,draftFitsAiInput,AI_DEFAULT_INPUT_LIMITS} from '../../packages/contracts/ai-local-model-limits.ts';
import {canSubmitComposer} from '../../plugins/ai-chat/composer-policy.ts';
import {randomUUID} from 'node:crypto';
const ref={projectId:'p',projectDataId:randomUUID(),sessionId:randomUUID()};
const small={maxInputChars:8,context:{maxMessages:3,maxBytes:20,maxDraftBytes:8}};
const model=(id:string,parameters:unknown)=>({id,modelId:id,displayName:id,enabled:true,parameters});
function fixture(){
 let calls=0,reads=0,allowed=true;const captured:unknown[]=[];
 const svc=createProviderModelConfig({catalog:{version:2,providers:[{id:'provider',name:'P',protocol:'openai-chat-completions',baseUrl:'https://example.test/v1',enabled:true,models:[model('small',{maxInputChars:8,maxInputBytes:8,maxContextBytes:20,maxContextMessages:3}),model('large',{maxInputChars:65536})]}]},storeScope:'fixture',vault:{read(){reads++;return 'fixture';},write:()=>false,remove:()=>false},canManageProvider:()=>false,canUseModel:a=>allowed&&a==='chat',canMutateCredential:()=>false,fetcher:async(_u,init)=>{calls++;captured.push(JSON.parse(String(init?.body)));return new Response('data: {"choices":[{"index":0,"delta":{"content":"OK"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});}});
 return {svc,calls:()=>calls,reads:()=>reads,captured,deny:()=>{allowed=false;}};
}
test('ML03B2-01 strict renderer projection and UTF-8/UTF-16 gates',()=>{
 const f=fixture();const rows=f.svc.listWithLimits('chat');assert.deepEqual(rows[0].inputLimits,small);assert.equal(rows[1].inputLimits.maxInputChars,65536);
 assert.deepEqual(f.svc.listWithLimits('foreign'),[]);assert.equal(f.reads(),0);
 assert.deepEqual(parseAiInputLimits(JSON.parse(JSON.stringify(small))),small);
 for(const raw of [{...small,maxInputChars:65537},{...small,extra:true},{...small,context:{...small.context,maxDraftBytes:21}},{...small,context:{...small.context,maxMessages:129}}])assert.throws(()=>parseAiInputLimits(raw));
 assert.equal(draftFitsAiInput('😀😀',small),true);assert.equal(draftFitsAiInput('中中中',small),false);assert.equal(draftFitsAiInput('123456789',small),false);assert.equal(draftFitsAiInput('\ud800',small),false);
});
test('ML03B2-02 model switch blocks existing oversized draft without mutation; byte gate also applies',()=>{
 const draft='123456789',g={draft,inputDisabled:false,sendDisabled:false,busy:false,composing:false};
 assert.equal(canSubmitComposer({...g,inputLimits:AI_DEFAULT_INPUT_LIMITS}),true);assert.equal(canSubmitComposer({...g,inputLimits:small}),false);assert.equal(g.draft,draft);
 assert.equal(canSubmitComposer({...g,draft:'中中中',inputLimits:small}),false);assert.equal(canSubmitComposer({...g,draft:'😀😀',inputLimits:small}),true);
});
test('ML03B2-03 project admission blocks before read/append; same selected budget reaches actual provider JSON',async()=>{
 const f=fixture(),history=[{role:'user' as const,content:'old'},{role:'assistant' as const,content:'recent'},{role:'user' as const,content:'last'}];let reads=0,appends=0;const h=[...history];
 const sessions={async read(){reads++;return {status:'ready' as const,head:null,revision:h.length,messages:h};},async append(_ref:unknown,q:{message:typeof history[number]}){appends++;h.push(q.message);return {status:'committed' as const,digest:'a'.repeat(64),revision:h.length};}};
 const chat=createProjectChatRuntime({actorId:'chat',sessions: sessions as never,models:f.svc});
 assert.deepEqual(await chat.send(ref,'small','中中中',()=>{}),{status:'failed',stage:'model',code:'limit'});
 assert.equal(reads,0);assert.equal(appends,0);assert.equal(f.reads(),0);assert.equal(f.calls(),0);
 assert.equal((await chat.send(ref,'small','hello',()=>{})).status,'completed');
 assert.equal(reads,1);assert.equal(appends,2);assert.deepEqual((f.captured[0] as {messages:unknown}).messages,[...history.slice(1),{role:'user',content:'hello'}]);
});
test('ML03B2-04 direct service cannot bypass selected budget or access credential before rejection',async()=>{
 const f=fixture();for(const messages of [[{role:'user' as const,content:'123456789'}],Array.from({length:4},()=>({role:'user' as const,content:'x'})),[{role:'assistant' as const,content:'x'.repeat(20)},{role:'user' as const,content:'a'}]]){
 const result=await f.svc.run('chat','small',messages,()=>{});assert.equal(result.status,'failed');assert.equal(result.status==='failed'&&result.code,'limit');
 }
 assert.equal(f.reads(),0);assert.equal(f.calls(),0);
 const prepared=f.svc.prepareRun('chat','small');assert.ok(prepared);f.deny();
 const result=await prepared.run([{role:'user',content:'ok'}],()=>{});assert.equal(result.status,'failed');assert.equal(result.status==='failed'&&result.code,'permission');assert.equal(f.reads(),0);
});
