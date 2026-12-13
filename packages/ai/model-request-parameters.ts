/** Host-only, protocol-neutral generation options. No arbitrary wire keys.
 * Null or absent means omit. Local byte and time ceilings are independent.
 */
import {parseAiModelParameterOverrides,type AiModelParameters} from '../contracts/ai-model-parameters.ts';
export type ModelRequestParameters=Readonly<Pick<AiModelParameters,'maxOutputTokens'|'temperature'|'topP'>>;
const keys=['maxOutputTokens','temperature','topP'] as const;
export function modelRequestParameters(values:ModelRequestParameters):ModelRequestParameters{
 const p=parseAiModelParameterOverrides(values);
 if(Object.keys(p).some(k=>!keys.includes(k as typeof keys[number]))||keys.some(k=>!Object.hasOwn(p,k)))throw new TypeError('Invalid generation parameters');
 return Object.freeze({maxOutputTokens:p.maxOutputTokens!,temperature:p.temperature!,topP:p.topP!});
}
export function openAiChatRequestParameters(input:ModelRequestParameters|undefined):Readonly<{max_tokens?:number;temperature?:number;top_p?:number}>{
 if(input===undefined)return Object.freeze({});
 const p=modelRequestParameters(input);
 return Object.freeze({
  ...(p.maxOutputTokens!==null?{max_tokens:p.maxOutputTokens}:{}),
  ...(p.temperature!==null?{temperature:p.temperature}:{}),
  ...(p.topP!==null?{top_p:p.topP}:{})
 });
}
