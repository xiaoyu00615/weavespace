import assert from 'node:assert/strict';
import {test} from 'node:test';
import {editParameter,applyCapacityPreset,previewParameterDraft,PARAMETER_FIELDS} from '../../plugins/ai-chat/components/model-parameter-editor-policy.ts';
import {parseAiProviderCatalogV2} from '../../packages/contracts/ai-provider-catalog.ts';
test('ML04-01 draft distinguishes absence, explicit null, numeric zero and preset',()=>{
 const v=editParameter({maxOutputTokens:4096},'maxOutputTokens',null);assert.deepEqual(v,{maxOutputTokens:null});
 const z=editParameter(v,'temperature',0);assert.equal(z.temperature,0);
 const inherited=editParameter(z,'maxOutputTokens',undefined);assert.deepEqual(inherited,{temperature:0});
 assert.equal(applyCapacityPreset(z,'extended').maxInputChars,32768);assert.equal(applyCapacityPreset(z,'extended').maxOutputTokens,null);assert.equal(z.temperature,0);
 assert.equal(new Set(PARAMETER_FIELDS.map(p=>p.key)).size,9);
});
test('ML04-02 draft preview exposes effective ceiling and conflicting fields without pretending plugin advice is known',()=>{
 const v=previewParameterDraft({maxOutputTokens:8192,...applyCapacityPreset(undefined,'large')},{maxOutputTokens:null,temperature:0,timeoutMs:600000})!;
 assert.equal(v.resolved.values.maxOutputTokens,null);assert.equal(v.resolved.sources.temperature,'user-model');assert.equal(v.effective.maxInputChars,65536);assert.equal(v.effective.timeoutMs,300000);assert.ok(v.effective.limited.includes('maxContextBytes'));
 assert.equal(previewParameterDraft({maxOutputTokens:8192},{contextWindowTokens:4096}),null);
 assert.equal(previewParameterDraft({temperature:3}),null);
});
test('ML04-03 reset all overrides restores old canonical catalog byte shape',()=>{
 const p={id:'p',name:'P',protocol:'openai-chat-completions',baseUrl:'https://example.test/v1',enabled:true,models:[{id:'m',modelId:'wire',displayName:'M',enabled:true,supportsImages:false}]};
 const original=parseAiProviderCatalogV2({version:2,providers:[p]});
 const reset=parseAiProviderCatalogV2({version:2,providers:[{...p,parameterDefaults:{},models:[{...p.models[0],parameters:{}}]}]});
 assert.equal(JSON.stringify(reset),JSON.stringify(original));
});
