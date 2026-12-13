import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createModelService} from '../../packages/ai/model-service.ts';
import {createProviderModelConfig} from '../../packages/ai/provider-model-config.ts';
import {createChatCompletionsAdapter} from '../../packages/ai/chat-completions-adapter.ts';
import {openAiCompatibleAdapter} from '../../packages/ai/adapters/openai-compatible.ts';

const secret='fixture-multimodal-secret';
const profile={id:'vision',label:'Vision',model:'vision-model',adapterId:'provider',credentialId:'credential',supportsImages:true};
function png(size=24){
 const data=new Uint8Array(size);
 data.set([0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a,0,0,0,13,0x49,0x48,0x44,0x52,0,0,0,1,0,0,0,1]);
 return data;
}
function jpeg(){return Uint8Array.from([0xff,0xd8,0xff,0xe0]);}
function webp(){return Uint8Array.from([0x52,0x49,0x46,0x46,0,0,0,0,0x57,0x45,0x42,0x50]);}
const image=(data=png(),mimeType='image/png')=>({type:'image',mimeType,data});
const text=(value='What is in this picture?')=>({type:'text',text:value});
function service(adapter,profiles=[profile],overrides={}){
 return createModelService({profiles,adapters:new Map([['provider',adapter]]),credential:async()=>secret,allow:(actor,id)=>actor==='local'&&id==='vision',...overrides});
}
const endpoint='https://vision.example/v1/chat/completions';
const response=()=>new Response('data: {"choices":[{"index":0,"delta":{"content":"A cat"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});

test('MM01 model service admits only Host-authorized user image parts and clones image bytes before transport',async()=>{
 const source=png();let received;
 const s=service({async *stream(input){
  received=input.messages;
  assert.notEqual(received[0].content[1].data,source);
  assert.deepEqual([...received[0].content[1].data.slice(0,8)],[0x89,0x50,0x4e,0x47,0x0d,0x0a,0x1a,0x0a]);
  yield 'A cat';
 }});
 assert.deepEqual(s.list('local'),[{id:'vision',label:'Vision',model:'vision-model',supportsImages:true}]);
 const pending=s.run('local','vision',[{role:'user',content:[text(),image(source)]}],()=>{});
 source.fill(0);
 const result=await pending;
 assert.equal(result.status,'completed');
 assert.equal(result.text,'A cat');
 assert.equal(received[0].content[0].text,'What is in this picture?');
});

test('MM02 legacy and non-visual profiles reject image input before reading credentials or calling adapters',async()=>{
 let reads=0,calls=0;
 const s=service({async *stream(){calls++;yield 'unexpected';}},[{id:'vision',label:'Vision',model:'vision-model',adapterId:'provider',credentialId:'credential'}],{credential:async()=>{reads++;return secret;}});
 const result=await s.run('local','vision',[{role:'user',content:[image()]}],()=>{});
 assert.equal(result.status,'failed');
 assert.equal(result.code,'capability');
 assert.equal(reads,0);
 assert.equal(calls,0);
 assert.deepEqual(s.list('local'),[{id:'vision',label:'Vision',model:'vision-model'}]);
});

test('MM03 image input rejects bad signatures, unsupported MIME, non-user image roles and unknown part fields',async()=>{
 let reads=0,calls=0;
 const s=service({async *stream(){calls++;yield 'unexpected';}},[profile],{credential:async()=>{reads++;return secret;}});
 const invalid=[
  [{role:'user',content:[image(Uint8Array.from([1,2,3,4]))]}],
  [{role:'user',content:[image(png(),'image/svg+xml')]}],
  [{role:'assistant',content:[image()]}],
  [{role:'system',content:[image()]}],
  [{role:'user',content:[{...image(),source:'remote-url'}]}],
  [{role:'user',content:[{type:'text',text:'x',html:true}]}],
  [{role:'user',content:[{type:'image',mimeType:'image/png',data:[1,2,3]}]}]
 ];
 for(const messages of invalid){
  const result=await s.run('local','vision',messages,()=>{});
  assert.equal(result.status,'failed');
  assert.equal(result.code,'protocol');
 }
 assert.equal(reads,0);
 assert.equal(calls,0);
});

test('MM04 image byte, aggregate image, per-message count and text budgets are enforced',async()=>{
 const s=service({async *stream(){yield 'unexpected';}});
 const tooLarge=await s.run('local','vision',[{role:'user',content:[image(png(5*1024*1024+1))]}],()=>{});
 assert.equal(tooLarge.code,'limit');
 const tooMany=await s.run('local','vision',[{role:'user',content:[image(),image(),image(),image(),image()]}],()=>{});
 assert.equal(tooMany.code,'limit');
 const aggregate=await s.run('local','vision',[{role:'user',content:[image(png(4*1024*1024)),image(png(4*1024*1024)),image(png(4*1024*1024))]}],()=>{});
 assert.equal(aggregate.code,'limit');
 const textLimit=await s.run('local','vision',[{role:'user',content:[text('x'.repeat(256*1024+1)),image()]}],()=>{});
 assert.equal(textLimit.code,'limit');
});

test('MM05 JPEG, PNG and WebP signatures are accepted by the Host input contract',async()=>{
 const seen=[];
 const s=service({async *stream(input){seen.push(input.messages[0].content.length);yield 'ok';}});
 for(const part of [image(png()),image(jpeg(),'image/jpeg'),image(webp(),'image/webp')]){
  const result=await s.run('local','vision',[{role:'user',content:[part]}],()=>{});
  assert.equal(result.status,'completed');
 }
 assert.deepEqual(seen,[1,1,1]);
});

test('MM06 Chat Completions adapter serializes text and image bytes as OpenAI image_url data URLs and retains provider parser resolution',async()=>{
 const source=png(),base64=Buffer.from(source).toString('base64');let resolverCalls=0;
 const adapter=createChatCompletionsAdapter(endpoint,async(url,init)=>{
  assert.equal(url,endpoint);
  const body=JSON.parse(init.body);
  assert.deepEqual(body.messages,[{role:'user',content:[
   {type:'text',text:'What is in this picture?'},
   {type:'image_url',image_url:{url:'data:image/png;base64,'+base64,detail:'auto'}}
  ]}]);
  assert.equal(body.stream,true);
  assert.equal(body.n,1);
  return response();
 },(url,model)=>{
  resolverCalls++;
  assert.equal(url.href,endpoint);
  assert.equal(model,'vision-model');
  return openAiCompatibleAdapter;
 });
 const result=await service(adapter).run('local','vision',[{role:'user',content:[text(),image(source)]}],()=>{});
 assert.equal(result.status,'completed');
 assert.equal(result.text,'A cat');
 assert.equal(resolverCalls,1);
});

test('MM07 provider capability comes from trusted V2 catalog and gates execution before vault access',async()=>{
 const make=(supportsImages)=>{
  let reads=0,calls=0;
  const catalog={version:2,providers:[{id:'provider',name:'Provider',protocol:'openai-chat-completions',baseUrl:'https://vision.example/v1',enabled:true,models:[{id:'vision',modelId:'vision-model',displayName:'Vision',enabled:true,supportsImages}]}]};
  const config=createProviderModelConfig({catalog,storeScope:'fixture-store',vault:{read(){reads++;return secret;},write(){return true;},remove(){return true;}},canManageProvider:()=>true,canUseModel:()=>true,canMutateCredential:()=>true,fetcher:async()=>{calls++;return response();}});
  return {config,reads:()=>reads,calls:()=>calls};
 };
 const disabled=make(false);
 assert.deepEqual(disabled.config.list('local'),[{id:'vision',label:'Vision',model:'vision-model'}]);
 const denied=await disabled.config.run('local','vision',[{role:'user',content:[image()]}],()=>{});
 assert.equal(denied.code,'capability');
 assert.equal(disabled.reads(),0);
 assert.equal(disabled.calls(),0);
 const enabled=make(true);
 assert.deepEqual(enabled.config.list('local'),[{id:'vision',label:'Vision',model:'vision-model',supportsImages:true}]);
 const accepted=await enabled.config.run('local','vision',[{role:'user',content:[image()]}],()=>{});
 assert.equal(accepted.status,'completed');
 assert.equal(enabled.reads(),1);
 assert.equal(enabled.calls(),1);
});

test('MM08 text-only request wire format remains byte-for-byte shape compatible',async()=>{
 const adapter=createChatCompletionsAdapter(endpoint,async(_url,init)=>{
  const body=JSON.parse(init.body);
  assert.deepEqual(body.messages,[{role:'user',content:'hello'}]);
  return response();
 });
 const result=await service(adapter).run('local','vision',[{role:'user',content:'hello'}],()=>{});
 assert.equal(result.status,'completed');
});

test('MM09 model capability metadata is a strict trusted boolean',()=>{
 const adapter={async *stream(){yield 'unexpected';}};
 for(const supportsImages of ['true',1,null,{},[]]){
  assert.throws(()=>createModelService({profiles:[{...profile,supportsImages}],adapters:new Map([['provider',adapter]]),credential:async()=>secret,allow:()=>true}),{code:'configuration'});
 }
});
