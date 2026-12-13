
import type {AiImageWire} from '../../../packages/contracts/ai-image-input.ts';
import {MessageImages} from './chat-images.tsx';
import {selectAiModelVisual,type AiModelVisual} from '../../../packages/contracts/ai-adapter-visual.ts';
import {formatMetricCount,formatMetricDuration,type ConversationMessage,type ConversationRow} from '../conversation-view.ts';
import {MessageIdentityIcon} from './message-identity-icon.tsx';
import {ChatMarkdown,CopyText} from './chat-markdown.tsx';
function Identity({message,visuals,copy}:{message:ConversationMessage;visuals:readonly AiModelVisual[];copy:boolean}){
 return <header className="ws-ai-message__header">
  <div className="ws-ai-message__identity"><strong className="ws-ai-message__name"><MessageIdentityIcon role={message.role} modelVisual={selectAiModelVisual(visuals,message.profileId,message.wireModel)}/><span>{message.label}</span></strong>{copy&&<CopyText content={message.content}/>}</div>
  <div className="ws-ai-message__metadata"><span data-ai-chars={message.chars} aria-label={message.chars+' 字符'}>{formatMetricCount(message.chars)} 字符</span><span aria-hidden="true">·</span>{message.at?<time dateTime={message.at}>{new Date(message.at).toLocaleString()}</time>:<span>时间未记录</span>}{!message.confirmed&&<span>· 待核对</span>}</div>
 </header>;
}
export function UserMessage({message,readImages}:{message:ConversationMessage;readImages?:(revision:number)=>Promise<readonly AiImageWire[]>}){
 return <article className="ws-ai-chat__message ws-ai-chat__message--user"><Identity message={message} visuals={[]} copy={!!message.content}/><MessageImages message={message} readImages={readImages}/>{message.content&&<div className="ws-ai-message__body">{message.content}</div>}</article>;
}
export function ModelMessage({message,visuals}:{message:ConversationMessage;visuals:readonly AiModelVisual[]}){
 return <article className="ws-ai-chat__message ws-ai-chat__message--assistant"><Identity message={message} visuals={visuals} copy={message.confirmed}/><div className="ws-ai-message__body">{message.confirmed?<ChatMarkdown source={message.content}/>:message.content}</div></article>;
}
const statusLabels:Record<ConversationRow['status'],string>={completed:'已完成',failed:'生成失败',cancelled:'已取消',unconfirmed:'结果未确认',unknown:'状态未确认',legacy:'旧版记录',streaming:'正在生成'};
function MetricIcon({kind}:{kind:'clock'|'first'|'tokens'}){
 const common={viewBox:'0 0 16 16',width:'13',height:'13',fill:'none',stroke:'currentColor',strokeWidth:'1.35',strokeLinecap:'round' as const,strokeLinejoin:'round' as const,'aria-hidden':true as const};
 if(kind==='clock')return <svg {...common}><circle cx="8" cy="8" r="6"/><path d="M8 4.5V8l2.3 1.5"/></svg>;
 if(kind==='first')return <svg {...common}><path d="M8 1.8v2M8 12.2v2M1.8 8h2M12.2 8h2"/><circle cx="8" cy="8" r="4.2"/><path d="m6.5 8 1.1 1.1 2-2.2"/></svg>;
 return <svg {...common}><path d="M3 4.2 8 1.8l5 2.4-5 2.4-5-2.4Z"/><path d="m3 7.1 5 2.4 5-2.4M3 10l5 2.4 5-2.4"/></svg>;
}
function missingMetricsLabel(row:ConversationRow):string{
 if(row.status==='streaming')return '统计将在生成完成后显示';
 if(row.status==='legacy')return '旧版会话 · 无统计记录';
 if(row.metricsState==='invalid')return '统计记录异常，未展示';
 if(row.metricsState==='unavailable')return '统计暂不可读取';
 if(row.status==='unknown')return '统计状态未确认';
 return '统计未记录';
}
export function TurnMetrics({row}:{row:ConversationRow}){
 const metrics=row.metrics,usage=metrics?.usage;
 const state=metrics?'recorded':row.metricsState??'missing';
 return <footer className="ws-ai-turn__metrics" data-ai-metrics-state={state}>
  <span className="ws-ai-turn__status" role="status">{statusLabels[row.status]}</span>
  <div className="ws-ai-turn__stats">
   {metrics?<>
    <span className="ws-ai-turn__metric" data-ai-metric="elapsed"><MetricIcon kind="clock"/><span>耗时 {formatMetricDuration(metrics.elapsedMs)}</span></span>
    <span className="ws-ai-turn__metric" data-ai-metric="first-visible"><MetricIcon kind="first"/><span>首字 {metrics.firstVisibleMs===null?'—':formatMetricDuration(metrics.firstVisibleMs)}</span></span>
    {usage?<>
     <span className="ws-ai-turn__metric" data-ai-metric="input-tokens"><MetricIcon kind="tokens"/><span>输入 {formatMetricCount(usage.inputTokens)}</span></span>
     <span className="ws-ai-turn__metric" data-ai-metric="output-tokens"><MetricIcon kind="tokens"/><span>输出 {formatMetricCount(usage.outputTokens)}</span></span>
     <strong className="ws-ai-turn__metric ws-ai-turn__metric--total" data-ai-metric="total-tokens"><MetricIcon kind="tokens"/><span>合计 {formatMetricCount(usage.totalTokens)} Token</span></strong>
    </>:<span className="ws-ai-turn__metric" data-ai-metric="usage-unavailable">Token 用量未提供</span>}
   </>:<span className="ws-ai-turn__metric" data-ai-metric="unavailable">{missingMetricsLabel(row)}</span>}
  </div>
 </footer>;
}
export function ConversationTurn({row,visuals,readImages}:{row:ConversationRow;visuals:readonly AiModelVisual[];readImages?:(revision:number)=>Promise<readonly AiImageWire[]>}){
 return <section className="ws-ai-turn" data-ai-turn={row.key} data-ai-turn-status={row.status} aria-label="对话轮次">
  {row.user&&<UserMessage message={row.user} readImages={readImages}/>}
  {row.assistant&&<ModelMessage message={row.assistant} visuals={visuals}/>}
  <TurnMetrics row={row}/>
 </section>;
}
