import assert from 'node:assert/strict';
import {test} from 'node:test';
import {parseAiProviderCatalogV2,planLegacyAiProviderCatalog,canonicalAiBaseUrl} from '../../packages/contracts/ai-provider-catalog.ts';
import {normalizeAiEndpoint} from '../../packages/contracts/ai-model-catalog.ts';
const model=(id='m1',modelId='wire-model'):{id:string;modelId:string;displayName:string;enabled:boolean;[key:string]:unknown}=>({id,modelId,displayName:'展示名称',enabled:true});
const provider=(id='p1',models=[model()])=>({id,name:'供应商',protocol:'openai-chat-completions',baseUrl:'https://example.com/v1/',enabled:true,models});
const catalog=(...providers:unknown[])=>({version:2,providers});
test('CFG01-01 provider owns multiple independent model names; empty provider is allowed',()=>{
 const v=parseAiProviderCatalogV2(catalog(provider('p1',[model(),model('m2','other')]),provider('p2',[])));
 assert.equal(v.providers[0].baseUrl,'https://example.com/v1');
 assert.equal(v.providers[0].models[1].modelId,'other');
 assert.equal(v.providers[0].models[1].displayName,'展示名称');
 assert.equal(v.providers[1].models.length,0);
 assert.ok(Object.isFrozen(v.providers[0].models[0]));
 assert.deepEqual(parseAiProviderCatalogV2(v),v);
});
test('CFG01-02 rejects plaintext secrets, unknown keys and unsupported protocol',()=>{
 for(const p of [{...provider(),apiKey:'fixture-secret'},{...provider(),credentialRef:'forged'},{...provider(),protocol:'anthropic'},{...provider(),models:[{...model(),apiKey:'fixture'}]}]){
  assert.throws(()=>parseAiProviderCatalogV2(catalog(p)));
 }
});
test('CFG01-03 unique stable ids, per-provider wire ids and strict booleans',()=>{
 for(const v of [catalog(provider(),provider()),catalog(provider(),provider('p2')),catalog(provider('p1',[model(),model('m2')])),catalog({...provider(),enabled:'true'})]){
  assert.throws(()=>parseAiProviderCatalogV2(v));
 }
 assert.equal(parseAiProviderCatalogV2(catalog(provider(),provider('p2',[model('m2')]))).providers.length,2);
});
test('CFG01-04 canonical HTTPS endpoint does not silently change legacy destination',()=>{
 assert.equal(canonicalAiBaseUrl('https://example.com/v1/chat/completions'),'https://example.com/v1');
 for(const url of ['http://example.com/v1','https://a:b@example.com/v1','https://example.com/v1?key=fixture','https://example.com/v1#fragment','https://example.com/v1//chat/completions']){
  assert.throws(()=>canonicalAiBaseUrl(url));
 }
});
test('CFG01-05 legacy same endpoint does not imply same account; stable model identity preserved',()=>{
 const old=[{id:'a',label:'A',model:'wire-a',endpoint:'https://example.com/v1/chat/completions'},{id:'b',label:'B',model:'wire-b',endpoint:'https://example.com/v1/chat/completions'}];
 const next=planLegacyAiProviderCatalog(old);
 assert.equal(next.providers.length,2);
 for(let i=0;i<old.length;i++){
  assert.equal(next.providers[i].models[0].id,old[i].id);
  assert.equal(next.providers[i].models[0].modelId,old[i].model);
  assert.equal(normalizeAiEndpoint(next.providers[i].baseUrl,'base'),old[i].endpoint);
 }
 assert.deepEqual(planLegacyAiProviderCatalog(old),next);
 assert.throws(()=>planLegacyAiProviderCatalog([{...old[0],endpoint:'https://example.com/v1//chat/completions'}]));
});
test('CFG01-06 reject over-limit catalogs, malformed version and invalid labels',()=>{
 assert.throws(()=>parseAiProviderCatalogV2({version:1,providers:[]}));
 assert.throws(()=>parseAiProviderCatalogV2(catalog(provider('p1',Array.from({length:33},(_,i)=>model('m'+i,'wire'+i))))));
 assert.throws(()=>parseAiProviderCatalogV2(catalog({...provider(),name:'   '})));
 assert.deepEqual(parseAiProviderCatalogV2(catalog()),{version:2,providers:[]});
});

test('CFG01-07 legacy V2 models default to text-only; image capability is an explicit strict boolean',()=>{
 const legacy=parseAiProviderCatalogV2(catalog(provider('p1',[model(),model('m2','wire-two')])));
 assert.deepEqual(legacy.providers[0].models.map(m=>m.supportsImages),[false,false]);
 const configured=parseAiProviderCatalogV2(catalog(provider('p1',[
  {...model(),supportsImages:true},{...model('m2','wire-two'),supportsImages:false}
 ])));
 assert.deepEqual(configured.providers[0].models.map(m=>m.supportsImages),[true,false]);
 for(const value of ['true',1,null,{},[]])assert.throws(()=>parseAiProviderCatalogV2(catalog(provider('p1',[{...model(),supportsImages:value}]))));
 assert.throws(()=>parseAiProviderCatalogV2(catalog(provider('p1',[{...model(),supportsVision:true}]))));
});


test('ML02A-C01 old V2 and empty optional settings preserve legacy canonical bytes',()=>{
 const old=parseAiProviderCatalogV2(catalog(provider()));
 const empty=parseAiProviderCatalogV2(catalog({...provider(),parameterDefaults:{},models:[{...model(),parameters:{}}]}));
 assert.deepEqual(empty,old);assert.equal(JSON.stringify(empty),JSON.stringify(old));
 assert.equal(Object.hasOwn(old.providers[0],'parameterDefaults'),false);assert.equal(Object.hasOwn(old.providers[0].models[0],'parameters'),false);
});
test('ML02A-C02 per-provider defaults and model overrides roundtrip including explicit null and zero',()=>{
 const v=parseAiProviderCatalogV2(catalog({...provider(),parameterDefaults:{maxInputChars:32768,maxOutputTokens:8192},models:[{...model(),parameters:{maxOutputTokens:null,temperature:0}},{...model('m2','other'),parameters:{maxOutputTokens:4096}}]}));
 assert.deepEqual(v.providers[0].parameterDefaults,{maxInputChars:32768,maxOutputTokens:8192});
 assert.deepEqual(v.providers[0].models[0].parameters,{maxOutputTokens:null,temperature:0});
 assert.deepEqual(parseAiProviderCatalogV2(JSON.parse(JSON.stringify(v))),v);
 assert.ok(Object.isFrozen(v.providers[0].parameterDefaults));assert.ok(Object.isFrozen(v.providers[0].models[0].parameters));
});
test('ML02A-C03 reject malformed, unknown and conflicting parameter fields without clipping',()=>{
 for(const bad of [null,undefined,[],{apiKey:'secret'},{maxOutputTokens:'4096'},{maxInputChars:0},{temperature:3},{maxInputBytes:600000},{contextWindowTokens:4096,maxOutputTokens:8192}]){
  assert.throws(()=>parseAiProviderCatalogV2(catalog({...provider(),parameterDefaults:bad})));
  assert.throws(()=>parseAiProviderCatalogV2(catalog({...provider(),models:[{...model(),parameters:bad}]})));
 }
 assert.throws(()=>parseAiProviderCatalogV2(catalog({...provider(),parameterDefaults:{contextWindowTokens:4096},models:[{...model(),parameters:{maxOutputTokens:8192}}]})));
 const getter=Object.defineProperty(provider(),'parameterDefaults',{enumerable:true,get(){throw Error('getter must not run');}});
 assert.throws(()=>parseAiProviderCatalogV2(catalog(getter)),/Invalid AI provider catalog/);
});
