
import type {AiTurnHistory,AiTurnMessage,AiConversationTurn} from '../../packages/contracts/ai-turn-view.ts';
export interface PendingConversationTurn {
 readonly baseRevision:number;readonly requestId?:string;readonly content:string;readonly userCommitted:boolean;readonly partial:string;readonly phase:'streaming'|'unconfirmed';
 readonly selectedModel?:{readonly profileId:string;readonly label:string;readonly wireModel:string};
}
export interface ConversationMessage {
 readonly role:'user'|'assistant';readonly content:string;readonly label:string;readonly chars:number;readonly at?:string;readonly profileId?:string;readonly wireModel?:string;readonly confirmed:boolean;readonly revision?:number;
}
export interface ConversationRow {readonly key:string;readonly status:AiConversationTurn['status']|'streaming';readonly user?:ConversationMessage;readonly assistant?:ConversationMessage}
const confirmed=(m:AiTurnMessage):ConversationMessage=>Object.freeze({role:m.role,content:m.content,label:m.role==='user'?m.displayName??'你':m.model?.label??'AI · 模型未记录',chars:m.chars,confirmed:true,revision:m.revision,...(m.at?{at:m.at}:{}),...(m.model?{profileId:m.model.profileId,wireModel:m.model.wireModel}:{})});
export function buildConversationRows(history:AiTurnHistory,pending?:PendingConversationTurn|null):readonly ConversationRow[]{
 const rows:ConversationRow[]=history.turns.map(t=>Object.freeze({key:'revision-'+(t.user??t.assistant)!.revision,status:t.status,...(t.user?{user:confirmed(t.user)}:{}),...(t.assistant?{assistant:confirmed(t.assistant)}:{})}));
 if(pending?.userCommitted&&pending.baseRevision===history.revision){
  const user:ConversationMessage=Object.freeze({role:'user',content:pending.content,label:'你 · 待核对',chars:Array.from(pending.content).length,confirmed:false});
  const assistant:ConversationMessage|undefined=pending.partial?Object.freeze({role:'assistant',content:pending.partial,label:pending.selectedModel?pending.selectedModel.label+' · 所选模型':'AI · 待核对',chars:Array.from(pending.partial).length,confirmed:false}):undefined;
  rows.push(Object.freeze({key:'pending-'+history.revision,status:pending.phase,user,...(assistant?{assistant}:{})}));
 }
 return Object.freeze(rows);
}
export function isNearConversationBottom(top:number,height:number,scrollHeight:number,threshold=48):boolean{
 return [top,height,scrollHeight,threshold].every(v=>Number.isFinite(v)&&v>=0)&&Math.max(0,scrollHeight-height-top)<=threshold;
}
