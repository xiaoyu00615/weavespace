import assert from 'node:assert/strict';
import {test} from 'node:test';
import {AI_MODEL_PARAMETER_DEFAULTS,AI_MODEL_PARAMETER_KEYS,AI_LOCAL_CAPACITY_PRESETS,AI_OUTPUT_TOKEN_PRESETS,AI_CONTEXT_TOKEN_PRESETS,parseAiModelParameterOverrides,resolveAiModelParameters} from '../../packages/contracts/ai-model-parameters.ts';
import {AI_CONTEXT_MAX_BYTES,AI_CONTEXT_MAX_DRAFT_BYTES,AI_CONTEXT_MAX_MESSAGES} from '../../packages/contracts/ai-context-selection.ts';

test('ML01-01 default preserves current actual legacy budgets; unknown provider values are null',()=>{
 const r=resolveAiModelParameters();
 assert.deepEqual(r.values,AI_MODEL_PARAMETER_DEFAULTS);
 assert.equal(r.values.maxInputChars,16384);assert.equal(r.values.maxInputBytes,AI_CONTEXT_MAX_DRAFT_BYTES);
 assert.equal(r.values.maxContextBytes,AI_CONTEXT_MAX_BYTES);assert.equal(r.values.maxContextMessages,AI_CONTEXT_MAX_MESSAGES);
 for(const key of AI_MODEL_PARAMETER_KEYS)assert.equal(r.sources[key],'builtin');
 assert.equal(r.values.contextWindowTokens,null);assert.equal(r.values.maxOutputTokens,null);
});
test('ML01-02 per-field priority: builtin < plugin < user provider < user model',()=>{
 const r=resolveAiModelParameters({plugin:{maxInputChars:32768,contextWindowTokens:131072,maxOutputTokens:8192,temperature:0.6},userProvider:{maxInputChars:65536,maxOutputTokens:16384},userModel:{maxInputChars:131072,temperature:0}});
 assert.equal(r.values.maxInputChars,131072);assert.equal(r.sources.maxInputChars,'user-model');
 assert.equal(r.values.contextWindowTokens,131072);assert.equal(r.sources.contextWindowTokens,'plugin');
 assert.equal(r.values.maxOutputTokens,16384);assert.equal(r.sources.maxOutputTokens,'user-provider');
 assert.equal(r.values.temperature,0);assert.equal(r.sources.temperature,'user-model');
 assert.equal(r.sources.maxInputBytes,'builtin');
});
test('ML01-03 explicit null differs from missing; zero valid sampling values are not ignored',()=>{
 const a=resolveAiModelParameters({plugin:{contextWindowTokens:65536,maxOutputTokens:8192,temperature:1,topP:0.9},userModel:{maxOutputTokens:null,temperature:0,topP:0}});
 assert.equal(a.values.maxOutputTokens,null);assert.equal(a.sources.maxOutputTokens,'user-model');
 assert.equal(a.values.temperature,0);assert.equal(a.values.topP,0);assert.equal(a.values.contextWindowTokens,65536);
 assert.equal(resolveAiModelParameters({plugin:{maxOutputTokens:8192},userModel:{}}).values.maxOutputTokens,8192);
});
test('ML01-04 removing plugin suggestions preserves user fields; other fields fall back',()=>{
 const userModel={maxInputChars:32768,maxOutputTokens:4096};
 const a=resolveAiModelParameters({plugin:{contextWindowTokens:128000,temperature:0.4,maxOutputTokens:1024},userModel});
 const b=resolveAiModelParameters({userModel});
 assert.equal(a.values.maxOutputTokens,b.values.maxOutputTokens);assert.equal(b.values.maxInputChars,32768);
 assert.equal(b.values.contextWindowTokens,null);assert.equal(b.sources.contextWindowTokens,'builtin');
 assert.equal(b.values.temperature,null);
});
test('ML01-05 reject unknown fields, malformed types, nonfinite and excessive values',()=>{
 for(const raw of [null,[],{extra:true},{maxInputChars:0},{maxInputChars:131073},{maxInputChars:1.5},{maxInputBytes:null},{maxContextBytes:Infinity},{maxContextMessages:1025},{maxOutputTokens:-1},{maxOutputTokens:'8192'},{contextWindowTokens:NaN},{temperature:2.01},{topP:-0.1},{timeoutMs:999},{timeoutMs:600001},{maxOutputTokens:undefined},JSON.parse('{"__proto__":{"x":1}}'),new Date(),{[Symbol('x')]:1}]){
  assert.throws(()=>parseAiModelParameterOverrides(raw),TypeError);
 }
 let calls=0;const getter=Object.defineProperty({},'maxInputChars',{enumerable:true,get(){calls++;return 100;}});
 assert.throws(()=>parseAiModelParameterOverrides(getter),TypeError);assert.equal(calls,0);
 assert.throws(()=>resolveAiModelParameters({plugin:{maxOutputTokens:'8192'}}),TypeError);
});
test('ML01-06 validate combined resolved relationships; no silent clipping',()=>{
 assert.throws(()=>resolveAiModelParameters({userProvider:{maxContextBytes:1000},userModel:{maxInputBytes:1001}}),TypeError);
 assert.throws(()=>resolveAiModelParameters({plugin:{contextWindowTokens:8192},userModel:{maxOutputTokens:16384}}),TypeError);
 const r=resolveAiModelParameters({plugin:{contextWindowTokens:8192},userModel:{contextWindowTokens:null,maxOutputTokens:16384}});
 assert.equal(r.values.maxOutputTokens,16384);assert.equal(r.values.contextWindowTokens,null);
});
test('ML01-07 presets are validated proposals and do not mutate current runtime limits',()=>{
 for(const preset of Object.values(AI_LOCAL_CAPACITY_PRESETS))assert.deepEqual(resolveAiModelParameters({userProvider:preset}).values,{...AI_MODEL_PARAMETER_DEFAULTS,...preset});
 for(const maxOutputTokens of AI_OUTPUT_TOKEN_PRESETS)assert.equal(resolveAiModelParameters({userModel:{maxOutputTokens}}).values.maxOutputTokens,maxOutputTokens);
 for(const contextWindowTokens of AI_CONTEXT_TOKEN_PRESETS)assert.equal(resolveAiModelParameters({userModel:{contextWindowTokens}}).values.contextWindowTokens,contextWindowTokens);
 assert.equal(AI_CONTEXT_MAX_BYTES,256*1024);assert.equal(AI_CONTEXT_MAX_DRAFT_BYTES,64*1024);assert.equal(AI_CONTEXT_MAX_MESSAGES,128);
});
test('ML01-08 input objects are not mutated and resolution result is frozen',()=>{
 const input={maxOutputTokens:4096};const r=resolveAiModelParameters({userModel:input});input.maxOutputTokens=8192;
 assert.equal(r.values.maxOutputTokens,4096);assert.ok(Object.isFrozen(r));assert.ok(Object.isFrozen(r.values));assert.ok(Object.isFrozen(r.sources));
 assert.ok(Object.isFrozen(AI_LOCAL_CAPACITY_PRESETS.long));
});
