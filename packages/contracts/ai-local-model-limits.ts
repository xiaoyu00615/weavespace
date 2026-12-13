/** Shared local ceilings: requested settings are not proof of provider capability.
 * This stage retains the current persisted message format and transport bounds.
 * The effective budget is a candidate for the next Host/renderer admission integration.
 */
import {AI_CONTEXT_MAX_BYTES,AI_CONTEXT_MAX_DRAFT_BYTES,AI_CONTEXT_MAX_MESSAGES,validateAiContextBudget,type AiContextBudget} from './ai-context-selection.ts';
import {AI_MODEL_PARAMETER_DEFAULTS,parseAiModelParameterOverrides,type AiModelParameters} from './ai-model-parameters.ts';
export const AI_MODEL_DEFAULT_TIMEOUT_MS=120000;
export const AI_MODEL_HARD_TIMEOUT_MS=300000;
export const AI_LOCAL_MODEL_CEILINGS=Object.freeze({maxInputChars:65536,maxInputBytes:AI_CONTEXT_MAX_DRAFT_BYTES,maxContextBytes:AI_CONTEXT_MAX_BYTES,maxContextMessages:AI_CONTEXT_MAX_MESSAGES});
type LocalKey=keyof typeof AI_LOCAL_MODEL_CEILINGS|'timeoutMs';
export interface LocalModelLimits {
 readonly maxInputChars:number;
 readonly context:AiContextBudget;
 readonly timeoutMs:number;
 readonly limited:readonly LocalKey[];
}
export function effectiveModelTimeout(requested:number|null|undefined,fallback=AI_MODEL_DEFAULT_TIMEOUT_MS):number{
 if(!Number.isSafeInteger(fallback)||fallback<1||fallback>AI_MODEL_HARD_TIMEOUT_MS)throw new TypeError('Invalid Host timeout');
 if(requested===null||requested===undefined)return fallback;
 if(!Number.isSafeInteger(requested)||requested<1000||requested>600000)throw new TypeError('Invalid configured timeout');
 return Math.min(requested,AI_MODEL_HARD_TIMEOUT_MS);
}
export function resolveLocalModelLimits(values:AiModelParameters,fallback=AI_MODEL_DEFAULT_TIMEOUT_MS):LocalModelLimits{
 const v={...AI_MODEL_PARAMETER_DEFAULTS,...parseAiModelParameterOverrides(values)};
 if(v.maxInputBytes>v.maxContextBytes)throw new TypeError('Invalid configured context relationship');
 const limited:LocalKey[]=[];
 const bound=(key:keyof typeof AI_LOCAL_MODEL_CEILINGS)=>{
  const n=Math.min(v[key],AI_LOCAL_MODEL_CEILINGS[key]);
  if(n!==v[key])limited.push(key);return n;
 };
 const maxInputChars=bound('maxInputChars'),maxBytes=bound('maxContextBytes'),maxMessages=bound('maxContextMessages');
 const rawDraft=bound('maxInputBytes'),maxDraftBytes=Math.min(rawDraft,maxBytes);
 if(maxDraftBytes!==rawDraft&&!limited.includes('maxInputBytes'))limited.push('maxInputBytes');
 const timeoutMs=effectiveModelTimeout(v.timeoutMs,fallback);
 if(v.timeoutMs!==null&&timeoutMs!==v.timeoutMs)limited.push('timeoutMs');
 return Object.freeze({maxInputChars,context:Object.freeze({maxBytes,maxMessages,maxDraftBytes}),timeoutMs,limited:Object.freeze(limited)});
}

/** Renderer-safe local input/context bounds only; not provider token capabilities. */
export interface AiInputLimits {readonly maxInputChars:number;readonly context:AiContextBudget}
export const AI_DEFAULT_INPUT_LIMITS:AiInputLimits=Object.freeze({maxInputChars:AI_MODEL_PARAMETER_DEFAULTS.maxInputChars,context:Object.freeze({maxMessages:AI_CONTEXT_MAX_MESSAGES,maxBytes:AI_CONTEXT_MAX_BYTES,maxDraftBytes:AI_CONTEXT_MAX_DRAFT_BYTES})});
export function parseAiInputLimits(raw:unknown):AiInputLimits{
 const data=(v:unknown,keys:string[])=>{
  if(!v||typeof v!=='object'||Array.isArray(v)||![Object.prototype,null].includes(Object.getPrototypeOf(v))||Reflect.ownKeys(v).length!==keys.length)throw new TypeError('Invalid input limits');
  const out:Record<string,unknown>={};for(const k of keys){const d=Object.getOwnPropertyDescriptor(v,k);if(!d||!d.enumerable||!('value' in d))throw new TypeError('Invalid input limits');out[k]=d.value;}return out;
 };
 const r=data(raw,['maxInputChars','context']),c=data(r.context,['maxMessages','maxBytes','maxDraftBytes']);
 if(typeof r.maxInputChars!=='number'||!Number.isSafeInteger(r.maxInputChars)||r.maxInputChars<1||r.maxInputChars>AI_LOCAL_MODEL_CEILINGS.maxInputChars)throw new RangeError('Invalid input chars');
 return Object.freeze({maxInputChars:r.maxInputChars,context:validateAiContextBudget(c as unknown as AiContextBudget)});
}
export function modelInputLimits(v:LocalModelLimits):AiInputLimits{return parseAiInputLimits({maxInputChars:v.maxInputChars,context:v.context});}
export function draftFitsAiInput(draft:string,limits:AiInputLimits=AI_DEFAULT_INPUT_LIMITS):boolean{
 if(typeof draft!=='string'||draft.length>limits.maxInputChars||new TextEncoder().encode(draft).length>limits.context.maxDraftBytes)return false;
 for(let i=0;i<draft.length;i++){const c=draft.charCodeAt(i);if(c>=0xd800&&c<=0xdbff){const n=draft.charCodeAt(++i);if(!(n>=0xdc00&&n<=0xdfff))return false;}else if(c>=0xdc00&&c<=0xdfff)return false;}
 return true;
}
