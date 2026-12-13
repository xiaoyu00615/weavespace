
import type {AiTurnHistory,AiTurnMessage,AiConversationTurn,AiTurnMetricsState} from '../../packages/contracts/ai-turn-view.ts';
import type {AiImageWire} from '../../packages/contracts/ai-image-input.ts';
import type {RunMetrics} from '../../packages/contracts/ai-run-metrics.ts';
export interface PendingConversationTurn {
 readonly baseRevision:number;readonly requestId?:string;readonly content:string;readonly userCommitted:boolean;readonly partial:string;readonly phase:'streaming'|'unconfirmed';
 readonly draftImages?:readonly AiImageWire[];
 readonly selectedModel?:{readonly profileId:string;readonly label:string;readonly wireModel:string};
}
export interface ConversationMessage {
 readonly role:'user'|'assistant';readonly content:string;readonly label:string;readonly chars:number;readonly at?:string;readonly profileId?:string;readonly wireModel?:string;readonly confirmed:boolean;readonly revision?:number;readonly images?:AiTurnMessage['images'];readonly draftImages?:readonly AiImageWire[];
}
export interface ConversationRow {readonly key:string;readonly status:AiConversationTurn['status']|'streaming';readonly user?:ConversationMessage;readonly assistant?:ConversationMessage;readonly metrics?:RunMetrics;readonly metricsState?:AiTurnMetricsState}
const confirmed=(m:AiTurnMessage):ConversationMessage=>Object.freeze({role:m.role,content:m.content,label:m.role==='user'?m.displayName??'你':m.model?.label??'AI · 模型未记录',chars:m.chars,confirmed:true,revision:m.revision,...(m.images?{images:m.images}:{}),...(m.at?{at:m.at}:{}),...(m.model?{profileId:m.model.profileId,wireModel:m.model.wireModel}:{})});
export function buildConversationRows(history:AiTurnHistory,pending?:PendingConversationTurn|null):readonly ConversationRow[]{
 const rows:ConversationRow[]=history.turns.map(t=>Object.freeze({key:'revision-'+(t.user??t.assistant)!.revision,status:t.status,...(t.user?{user:confirmed(t.user)}:{}),...(t.assistant?{assistant:confirmed(t.assistant)}:{}),...(t.metrics?{metrics:t.metrics}:{}),...(t.metricsState?{metricsState:t.metricsState}:{})}));
 if(pending?.userCommitted&&pending.baseRevision===history.revision){
  const user:ConversationMessage=Object.freeze({role:'user',content:pending.content,label:'你 · 待核对',chars:Array.from(pending.content).length,confirmed:false,...(pending.draftImages?{draftImages:pending.draftImages}:{})});
  const assistant:ConversationMessage|undefined=pending.partial?Object.freeze({role:'assistant',content:pending.partial,label:pending.selectedModel?pending.selectedModel.label+' · 所选模型':'AI · 待核对',chars:Array.from(pending.partial).length,confirmed:false}):undefined;
  rows.push(Object.freeze({key:'pending-'+history.revision,status:pending.phase,user,...(assistant?{assistant}:{})}));
 }
 return Object.freeze(rows);
}
export function isNearConversationBottom(top:number,height:number,scrollHeight:number,threshold=48):boolean{
 return [top,height,scrollHeight,threshold].every(v=>Number.isFinite(v)&&v>=0)&&Math.max(0,scrollHeight-height-top)<=threshold;
}

export function formatMetricCount(value:number):string{return new Intl.NumberFormat('zh-CN').format(value);}
export function formatMetricDuration(value:number):string{
 return value<1000?String(value)+' ms':new Intl.NumberFormat('zh-CN',{maximumFractionDigits:1}).format(value/1000)+' 秒';
}
