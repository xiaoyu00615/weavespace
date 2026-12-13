import {isUsageTail,createChatFrameParser,type ChatFrameAdapter,type ChatFramePolicy} from '../../packages/ai/adapters/openai-compatible.ts';
import {AI_MODEL_ADAPTER_CAPABILITY,type ChatAdapterContribution} from '../../packages/ai/adapters/registry.ts';
import {parseAiAdapterVisual} from '../../packages/contracts/ai-adapter-visual.ts';
import type {PluginModule} from '../../packages/plugin-runtime/index.ts';
/** User-observed Agnes trailer: after stop, choices:[{index:0,delta:{}}]
 * plus usage, then [DONE]. Only the plugin permits this variant.
 * Never accept additional answer/reasoning/tool data or relax terminal markers. */
function acceptAgnesUsageTail(frame:Readonly<{choices?:unknown;usage?:unknown}>):boolean{
 if(isUsageTail(frame))return true;
 if(!Array.isArray(frame.choices)||frame.choices.length!==1)return false;
 if(Object.keys(frame).some(k=>!['id','object','created','model','choices','usage'].includes(k)))return false;
 const choice:unknown=frame.choices[0];
 if(!choice||typeof choice!=='object'||Array.isArray(choice))return false;
 const c=choice as Record<string,unknown>;
 if(Object.keys(c).length!==2||!Object.hasOwn(c,'index')||!Object.hasOwn(c,'delta')||c.index!==0)return false;
 if(!c.delta||typeof c.delta!=='object'||Array.isArray(c.delta)||Object.keys(c.delta).length!==0)return false;
 // Reuse standard numeric usage validation; extension metadata stays discarded.
 return isUsageTail({choices:[],usage:frame.usage});
}
const policy:ChatFramePolicy=Object.freeze({id:'agnes-3.0-flash',acceptUsageTail:acceptAgnesUsageTail});
const adapter:ChatFrameAdapter=Object.freeze({id:policy.id,createParser:()=>createChatFrameParser(policy)});
/** Verified matching only; no network, credential or filesystem port. */
const visual=parseAiAdapterVisual({version:1,displayName:'Agnes',description:'Agnes 3.0 Flash 适配器',icon:{viewBox:[0,0,24,24],shapes:[
 {kind:'path',fill:'none',stroke:'currentColor',strokeWidth:1.6,commands:[['M',4,20],['L',12,4],['L',20,20],['M',7,15],['L',17,15]]},
 {kind:'path',fill:'currentColor',stroke:'none',strokeWidth:1.6,commands:[['M',12,10],['L',14,14],['L',10,14],['Z']]}
]}});
if(!visual)throw Error('invalid bundled Agnes visual');
export const agnesContribution:ChatAdapterContribution=Object.freeze({
 adapter,visual,
 matches(endpoint:string,model:string){
  const u=new URL(endpoint);
  return u.protocol==='https:'&&u.port===''&&u.pathname==='/v1/chat/completions'&&
   ['apihub.agnes-ai.com','apihub.agnes-ai.cn','api.agnes-ai.cn'].includes(u.hostname)&&model==='agnes-3.0-flash';
 }
});
export function createAgnesAdapterModule():PluginModule{
 return {capabilities:{[AI_MODEL_ADAPTER_CAPABILITY]:agnesContribution}};
}
