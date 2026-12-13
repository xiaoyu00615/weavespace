/** Plugin-local editor policy. Drafts use the existing provider catalog transaction. */
import {AI_LOCAL_CAPACITY_PRESETS,AI_OUTPUT_TOKEN_PRESETS,AI_CONTEXT_TOKEN_PRESETS,resolveAiModelParameters,type AiModelParameterKey,type AiModelParameterOverrides} from '../../../packages/contracts/ai-model-parameters.ts';
import {resolveLocalModelLimits} from '../../../packages/contracts/ai-local-model-limits.ts';
export const PARAMETER_FIELDS=Object.freeze([
 {key:'maxInputChars',label:'输入字符上限',unit:'UTF-16',nullable:false,presets:[16384,32768,65536,131072]},
 {key:'maxInputBytes',label:'单条输入字节上限',unit:'字节',nullable:false,presets:[65536,131072,262144,524288]},
 {key:'maxContextBytes',label:'本地上下文字节上限',unit:'字节',nullable:false,presets:[262144,524288,1048576,2097152]},
 {key:'maxContextMessages',label:'本地上下文消息数',unit:'条',nullable:false,presets:[32,64,128,256,512,1024]},
 {key:'maxOutputTokens',label:'最大输出 Token',unit:'Token',nullable:true,presets:AI_OUTPUT_TOKEN_PRESETS},
 {key:'contextWindowTokens',label:'模型上下文窗口',unit:'Token',nullable:true,presets:AI_CONTEXT_TOKEN_PRESETS},
 {key:'temperature',label:'Temperature',unit:'0–2',nullable:true,presets:[0,.2,.5,.7,1,1.5,2]},
 {key:'topP',label:'Top P',unit:'0–1',nullable:true,presets:[0,.5,.8,.9,1]},
 {key:'timeoutMs',label:'请求超时',unit:'毫秒',nullable:true,presets:[30000,60000,120000,180000,300000,600000]},
] satisfies readonly {key:AiModelParameterKey;label:string;unit:string;nullable:boolean;presets:readonly number[]}[]);
export function editParameter(draft:AiModelParameterOverrides|undefined,key:AiModelParameterKey,value:number|null|undefined):AiModelParameterOverrides{
 const next={...draft};
 if(value===undefined)delete next[key];else Object.assign(next,{[key]:value});
 return Object.freeze(next);
}
export function applyCapacityPreset(draft:AiModelParameterOverrides|undefined,preset:keyof typeof AI_LOCAL_CAPACITY_PRESETS):AiModelParameterOverrides{
 return Object.freeze({...draft,...AI_LOCAL_CAPACITY_PRESETS[preset]});
}
/** Only the local draft is known here. Actual matched plugin suggestions are resolved in Host.
 * Do not misrepresent an estimate as live provider limits. */
export function previewParameterDraft(provider:AiModelParameterOverrides|undefined,model?:AiModelParameterOverrides){
 try{const resolved=resolveAiModelParameters({userProvider:provider,userModel:model});return {resolved,effective:resolveLocalModelLimits(resolved.values)};}
 catch{return null;}
}
