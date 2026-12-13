/** Data-only suggestions from already activated, trusted adapter contributions.
 * Match the same approved canonical endpoint and exact wire model as transport.
 * Conflicting or malformed suggestions never select by registration order.
 */
import {parseAiModelParameterOverrides,resolveAiModelParameters,type AiModelParameterOverrides,type ResolvedAiModelParameters} from '../../contracts/ai-model-parameters.ts';
export interface ParameterContribution {matches(endpoint:string,model:string):boolean;readonly parameterSuggestions?:unknown}
export type ParameterSuggestionDiagnostic='conflict'|'invalid'|'incompatible';
export interface AdapterParameterSuggestion {readonly overrides?:AiModelParameterOverrides;readonly diagnostic?:'conflict'|'invalid'}
export type AdapterParameterResolver=(endpoint:URL,model:string)=>AdapterParameterSuggestion;
export interface ModelParameterCandidate extends ResolvedAiModelParameters {readonly diagnostic?:ParameterSuggestionDiagnostic}
const invalid=():AdapterParameterSuggestion=>Object.freeze({diagnostic:'invalid'});
const absent=():AdapterParameterSuggestion=>Object.freeze({});
export function resolveAdapterParameterSuggestion(endpoint:URL,model:string,active:readonly ParameterContribution[]):AdapterParameterSuggestion{
 try{
  if(!(endpoint instanceof URL)||endpoint.protocol!=='https:'||endpoint.username||endpoint.password||endpoint.search||endpoint.hash||typeof model!=='string'||!model||model.length>256||!Array.isArray(active)||active.length>32)return invalid();
  const matched:ParameterContribution[]=[];
  for(const c of active){
   if(!c||typeof c.matches!=='function')return invalid();
   const result=c.matches(endpoint.href,model);
   if(typeof result!=='boolean')return invalid();
   if(result)matched.push(c);
  }
  if(matched.length>1)return Object.freeze({diagnostic:'conflict'});
  if(!matched.length)return absent();
  const c=matched[0],d=Object.getOwnPropertyDescriptor(c,'parameterSuggestions');
  if(!d)return 'parameterSuggestions' in c?invalid():absent();
  if(!d.enumerable||!Object.hasOwn(d,'value')||d.value===undefined)return invalid();
  const overrides=parseAiModelParameterOverrides(d.value);
  return Object.keys(overrides).length?Object.freeze({overrides}):absent();
 }catch{return invalid();}
}
/** User metadata is already validated independently. If the plugin introduces a cross-field
 * contradiction, discard its suggestion as a unit, never discard or silently clip user values.
 * These are candidate configuration values, not live Host admission limits.
 */
export function resolveModelParameterCandidate(userProvider:AiModelParameterOverrides|undefined,userModel:AiModelParameterOverrides|undefined,suggestion:AdapterParameterSuggestion={}):ModelParameterCandidate{
 const own=resolveAiModelParameters({userProvider,userModel});
 if(suggestion.diagnostic)return Object.freeze({...own,diagnostic:suggestion.diagnostic});
 if(!suggestion.overrides)return own;
 try{return resolveAiModelParameters({plugin:suggestion.overrides,userProvider,userModel});}
 catch{return Object.freeze({...own,diagnostic:'incompatible' as const});}
}
