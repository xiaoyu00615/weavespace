/** Read-only approved model settings; no credentials, endpoints or write authority. */
import {AI_MODEL_PARAMETER_KEYS,AI_MODEL_PARAMETER_DEFAULTS,parseAiModelParameterOverrides,resolveAiModelParameters,type AiModelParameterSource,type AiModelParameterKey,type AiModelParameters,type ResolvedAiModelParameters} from './ai-model-parameters.ts';
import {resolveLocalModelLimits} from './ai-local-model-limits.ts';
import type {AiProviderCatalogV2} from './ai-provider-catalog.ts';
export interface AiApprovedParameterView extends ResolvedAiModelParameters{
 readonly profileId:string;readonly wireModel:string;readonly timeoutMs:number;readonly diagnostic?:'invalid'|'conflict'|'incompatible';
}
function record(v:unknown,keys:readonly string[],optional:readonly string[]=[]):Record<string,unknown>{
 if(!v||typeof v!=='object'||Array.isArray(v)||![Object.prototype,null].includes(Object.getPrototypeOf(v)))throw new TypeError('Invalid parameter view');
 for(const k of Reflect.ownKeys(v)){if(typeof k!=='string'||(!keys.includes(k)&&!optional.includes(k)))throw new TypeError('Invalid parameter view');const d=Object.getOwnPropertyDescriptor(v,k);if(!d||!d.enumerable||!('value' in d))throw new TypeError('Invalid parameter view');}
 if(keys.some(k=>!Object.hasOwn(v,k)))throw new TypeError('Invalid parameter view');
 return v as Record<string,unknown>;
}
export function effectiveApprovedParameters(v:AiApprovedParameterView){return resolveLocalModelLimits(v.values,v.timeoutMs);}
export function parseAiApprovedParameterViews(raw:unknown,catalog:AiProviderCatalogV2):readonly AiApprovedParameterView[]{
 if(!Array.isArray(raw)||raw.length>32)throw new TypeError('Invalid parameter views');
 const seen=new Set<string>(),rows:AiApprovedParameterView[]=[];
 for(const x of raw){
  const r=record(x,['profileId','wireModel','values','sources','timeoutMs'],['diagnostic']);
  if(typeof r.profileId!=='string'||seen.has(r.profileId))throw new TypeError('Invalid parameter identity');
  const p=catalog.providers.find(p=>p.enabled&&p.models.some(m=>m.enabled&&m.id===r.profileId)),m=p?.models.find(m=>m.id===r.profileId);
  if(!p||!m||m.modelId!==r.wireModel)throw new TypeError('Invalid parameter identity');
  const v=parseAiModelParameterOverrides(record(r.values,AI_MODEL_PARAMETER_KEYS)) as AiModelParameters;
  resolveAiModelParameters({userModel:v});
  const rawSources=record(r.sources,AI_MODEL_PARAMETER_KEYS),sources={} as Record<AiModelParameterKey,AiModelParameterSource>;
  for(const k of AI_MODEL_PARAMETER_KEYS){
   const source=rawSources[k];
   const own=Object.hasOwn(m.parameters??{},k)?'user-model':Object.hasOwn(p.parameterDefaults??{},k)?'user-provider':null;
   if(source!=='builtin'&&source!=='plugin'&&source!=='user-provider'&&source!=='user-model')throw new TypeError('Invalid parameter source');
   if(own?(source!==own||v[k]!==(own==='user-model'?m.parameters?.[k]:p.parameterDefaults?.[k])):(source==='user-model'||source==='user-provider'||source==='builtin'&&v[k]!==AI_MODEL_PARAMETER_DEFAULTS[k]))throw new TypeError('Invalid parameter source');
   sources[k]=source;
  }
  if(typeof r.timeoutMs!=='number'||resolveLocalModelLimits(v,r.timeoutMs).timeoutMs!==r.timeoutMs)throw new TypeError('Invalid effective timeout');
  const diagnostic=r.diagnostic;
  if(diagnostic!==undefined&&diagnostic!=='invalid'&&diagnostic!=='conflict'&&diagnostic!=='incompatible')throw new TypeError('Invalid diagnostic');
  if(diagnostic!==undefined&&Object.values(sources).includes('plugin'))throw new TypeError('Invalid fallback');
  seen.add(r.profileId);rows.push(Object.freeze({profileId:r.profileId,wireModel:m.modelId,values:v,sources:Object.freeze(sources),timeoutMs:r.timeoutMs,...(diagnostic?{diagnostic}:{})}));
 }
 return Object.freeze(rows);
}
