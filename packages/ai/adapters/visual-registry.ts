/** Visual selection only. Never invokes a parser, transport or credential port. */
import {defaultAiAdapterVisual,parseAiAdapterVisual,type AiAdapterVisual} from '../../contracts/ai-adapter-visual.ts';
export interface VisualContribution {matches(endpointHref:string,model:string):boolean;readonly visual?:unknown}
export interface ResolvedAdapterVisual {readonly source:'plugin'|'builtin'|'default';readonly visual:AiAdapterVisual;readonly diagnostic?:'conflict'|'invalid'}
const fallback=(diagnostic?:ResolvedAdapterVisual['diagnostic']):ResolvedAdapterVisual=>Object.freeze({source:'default',visual:defaultAiAdapterVisual(),...(diagnostic?{diagnostic}:{})});
function pick(endpoint:string,model:string,entries:readonly VisualContribution[],source:'plugin'|'builtin'):ResolvedAdapterVisual|null{
 if(!Array.isArray(entries)||entries.length>32)return fallback('invalid');
 const matched:VisualContribution[]=[];
 for(const c of entries){
  if(!c||typeof c.matches!=='function')return fallback('invalid');
  const result=c.matches(endpoint,model);
  if(typeof result!=='boolean')return fallback('invalid');
  if(result)matched.push(c);
 }
 if(matched.length>1)return fallback('conflict');
 if(!matched.length)return null;
 const c=matched[0],d=Object.getOwnPropertyDescriptor(c,'visual');
 if(!d)return 'visual' in c?fallback('invalid'):null;
 if(!('value' in d))return fallback('invalid');
 if(d.value===undefined)return null;
 const visual=parseAiAdapterVisual(d.value);
 return visual?Object.freeze({source,visual}):fallback('invalid');
}
export function resolveAdapterVisual(endpoint:URL,model:string,active:readonly VisualContribution[],builtins:readonly VisualContribution[]=[]):ResolvedAdapterVisual{
 try{
  if(!(endpoint instanceof URL)||endpoint.protocol!=='https:'||endpoint.username||endpoint.password||endpoint.search||endpoint.hash||typeof model!=='string'||!model||model.length>256)return fallback('invalid');
  return pick(endpoint.href,model,active,'plugin')??pick(endpoint.href,model,builtins,'builtin')??fallback();
 }catch{return fallback('invalid');}
}
