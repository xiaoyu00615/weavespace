/** MODEL-LIMIT-01: data-only proposed model parameters.
 * This resolver does NOT grant request, storage, credential or model authority.
 * Runtime budgets are unchanged until the Host/transport/storage integration is accepted.
 */
import {AI_CONTEXT_MAX_BYTES,AI_CONTEXT_MAX_DRAFT_BYTES,AI_CONTEXT_MAX_MESSAGES} from './ai-context-selection.ts';

export interface AiModelParameters {
 /** JavaScript UTF-16 code units, not tokens or Unicode code points. */
 readonly maxInputChars:number;
 readonly maxInputBytes:number;
 readonly maxContextBytes:number;
 readonly maxContextMessages:number;
 /** null = unknown; never infer a provider tokenizer or token window. */
 readonly contextWindowTokens:number|null;
 /** null = explicitly omit the parameter and let the provider decide. */
 readonly maxOutputTokens:number|null;
 readonly temperature:number|null;
 readonly topP:number|null;
 readonly timeoutMs:number|null;
}
export type AiModelParameterKey=keyof AiModelParameters;
export type AiModelParameterOverrides=Readonly<Partial<AiModelParameters>>;
export type AiModelParameterSource='builtin'|'plugin'|'user-provider'|'user-model';
export interface ResolvedAiModelParameters {
 readonly values:AiModelParameters;
 readonly sources:Readonly<Record<AiModelParameterKey,AiModelParameterSource>>;
}
export const AI_MODEL_PARAMETER_DEFAULTS:AiModelParameters=Object.freeze({
 maxInputChars:16384,maxInputBytes:AI_CONTEXT_MAX_DRAFT_BYTES,maxContextBytes:AI_CONTEXT_MAX_BYTES,
 maxContextMessages:AI_CONTEXT_MAX_MESSAGES,contextWindowTokens:null,maxOutputTokens:null,
 temperature:null,topP:null,timeoutMs:null,
});
export const AI_MODEL_PARAMETER_KEYS=Object.freeze(Object.keys(AI_MODEL_PARAMETER_DEFAULTS) as AiModelParameterKey[]);
/** Proposed local capacity presets, NOT provider specifications or live Host permissions. */
export const AI_LOCAL_CAPACITY_PRESETS=Object.freeze({
 standard:Object.freeze({maxInputChars:16384,maxInputBytes:64*1024,maxContextBytes:256*1024,maxContextMessages:128}),
 extended:Object.freeze({maxInputChars:32768,maxInputBytes:128*1024,maxContextBytes:512*1024,maxContextMessages:256}),
 long:Object.freeze({maxInputChars:65536,maxInputBytes:256*1024,maxContextBytes:1024*1024,maxContextMessages:512}),
 large:Object.freeze({maxInputChars:131072,maxInputBytes:512*1024,maxContextBytes:2*1024*1024,maxContextMessages:1024}),
});
export const AI_OUTPUT_TOKEN_PRESETS=Object.freeze([1024,2048,4096,8192,16384,32768,65536]);
export const AI_CONTEXT_TOKEN_PRESETS=Object.freeze([8192,16384,32768,65536,131072,262144,1048576]);
const LIMITS:Readonly<Record<AiModelParameterKey,readonly [number,number,boolean,boolean]>>=Object.freeze({
 maxInputChars:[1,AI_LOCAL_CAPACITY_PRESETS.large.maxInputChars,true,false],
 maxInputBytes:[1,AI_LOCAL_CAPACITY_PRESETS.large.maxInputBytes,true,false],
 maxContextBytes:[1,AI_LOCAL_CAPACITY_PRESETS.large.maxContextBytes,true,false],
 maxContextMessages:[1,AI_LOCAL_CAPACITY_PRESETS.large.maxContextMessages,true,false],
 contextWindowTokens:[1,10_000_000,true,true],maxOutputTokens:[1,10_000_000,true,true],
 temperature:[0,2,false,true],topP:[0,1,false,true],timeoutMs:[1000,600_000,true,true],
});
const invalid=()=>new TypeError('Invalid AI model parameter override');
/** Absence means inherit; null is a distinct explicit unknown/omit value.
 * Accept only own data properties of an ordinary record. No executable values or unknown keys.
 */
export function parseAiModelParameterOverrides(raw:unknown):AiModelParameterOverrides{
 if(raw===undefined)return Object.freeze({});
 if(raw===null||typeof raw!=='object'||Array.isArray(raw))throw invalid();
 const proto=Object.getPrototypeOf(raw);
 if(proto!==Object.prototype&&proto!==null)throw invalid();
 const parsed:Record<string,number|null>={};
 for(const key of Reflect.ownKeys(raw)){
  if(typeof key!=='string'||!AI_MODEL_PARAMETER_KEYS.includes(key as AiModelParameterKey))throw invalid();
  const descriptor=Object.getOwnPropertyDescriptor(raw,key);
  if(!descriptor||!Object.hasOwn(descriptor,'value')||!descriptor.enumerable)throw invalid();
  const value:unknown=descriptor.value;
  const [min,max,integer,nullable]=LIMITS[key as AiModelParameterKey];
  if(value===null&&nullable){parsed[key]=null;continue;}
  if(typeof value!=='number'||!Number.isFinite(value)||value<min||value>max||(integer&&!Number.isSafeInteger(value)))throw invalid();
  parsed[key]=value;
 }
 return Object.freeze(parsed);
}
export function resolveAiModelParameters(input:Readonly<{
 plugin?:unknown;userProvider?:unknown;userModel?:unknown;
}>={}):ResolvedAiModelParameters{
 let values:AiModelParameters={...AI_MODEL_PARAMETER_DEFAULTS};
 const sources=Object.fromEntries(AI_MODEL_PARAMETER_KEYS.map(key=>[key,'builtin'])) as Record<AiModelParameterKey,AiModelParameterSource>;
 for(const [source,raw] of [['plugin',input.plugin],['user-provider',input.userProvider],['user-model',input.userModel]] as const){
  const overrides=parseAiModelParameterOverrides(raw);
  values={...values,...overrides};
  for(const key of AI_MODEL_PARAMETER_KEYS)if(Object.hasOwn(overrides,key))sources[key]=source;
 }
 if(values.maxInputBytes>values.maxContextBytes)throw invalid();
 if(values.contextWindowTokens!==null&&values.maxOutputTokens!==null&&values.maxOutputTokens>values.contextWindowTokens)throw invalid();
 return Object.freeze({values:Object.freeze(values),sources:Object.freeze(sources)});
}
