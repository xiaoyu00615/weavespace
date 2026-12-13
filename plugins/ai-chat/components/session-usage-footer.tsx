import type {SessionUsageSummary} from '../../../packages/contracts/ai-session-usage.ts';
import type {AiContextPreview} from '../../../packages/contracts/ai-context-selection.ts';

function number(value:number):string{return new Intl.NumberFormat().format(value);}
function tokenValue(value:number|null,status:SessionUsageSummary['status']):string{
 if(value!==null)return number(value);
 return status==='invalid'||status==='unavailable'?'不可用':'未提供';
}
function usageState(summary:SessionUsageSummary):string{
 if(summary.status==='empty')return '暂无已报告用量';
 if(summary.status==='complete')return `完整 · 已报告 ${summary.reportedTurns}/${summary.totalTurns} 轮`;
 if(summary.status==='partial')return `部分统计 · 已报告 ${summary.reportedTurns}/${summary.totalTurns} 轮`;
 if(summary.status==='unreported')return `Usage 未提供 · ${summary.unreportedTurns} 轮未报告`;
 if(summary.status==='unavailable')return `统计不可读取 · ${summary.unavailableTurns} 轮`;
 if(summary.invalidTurns>0)return `统计异常 · ${summary.invalidTurns} 轮`;
 return '累计数值超出安全整数范围，已停止展示';
}
function formatBytes(value:number):string{
 return value<1024?`${value} B`:`${(value/1024).toFixed(1)} KiB`;
}
export function SessionUsageFooter({
 hasSession,historyLoading,historyConfirmed,summary,preview,previewError
}:{hasSession:boolean;historyLoading:boolean;historyConfirmed:boolean;summary:SessionUsageSummary|null;preview:AiContextPreview|null;previewError:boolean}){
 if(!hasSession)return null;
 if(historyLoading||!historyConfirmed||!summary)return <section className="ws-ai-session-summary" aria-label="会话统计与上下文预算" data-ai-session-summary="unconfirmed">
  <span className="ws-ai-session-summary__state">{historyLoading?'正在读取历史 · 统计和上下文预览暂不可用':'历史未确认 · 统计和上下文预览暂不可用'}</span>
 </section>;
 const cumulativeLabel=summary.status==='complete'?'会话累计':'已报告累计';
 return <section className="ws-ai-session-summary" aria-label="会话统计与上下文预算" data-ai-session-summary={summary.status}>
  <div className="ws-ai-session-summary__row" data-ai-session-usage={summary.status}>
   <strong className="ws-ai-session-summary__label">{cumulativeLabel}</strong>
   <span className="ws-ai-session-summary__value">输入 {tokenValue(summary.inputTokens,summary.status)}</span>
   <span className="ws-ai-session-summary__value">输出 {tokenValue(summary.outputTokens,summary.status)}</span>
   <span className="ws-ai-session-summary__value">合计 {tokenValue(summary.totalTokens,summary.status)} Token</span>
   <span className="ws-ai-session-summary__state">{usageState(summary)}</span>
   {(summary.unreportedTurns>0||summary.invalidTurns>0||summary.unavailableTurns>0)&&
    <span className="ws-ai-session-summary__state">未报告 {summary.unreportedTurns} · 异常 {summary.invalidTurns} · 不可读取 {summary.unavailableTurns}</span>}
  </div>
  <div className="ws-ai-session-summary__row" data-ai-context-preview={previewError?'error':preview?'ready':'unavailable'}>
   <strong className="ws-ai-session-summary__label">本地上下文预算</strong>
   {previewError||!preview?<span className="ws-ai-session-summary__state">当前草稿或历史无法计算准确预览</span>:<>
    <span className="ws-ai-session-summary__value">历史 {preview.includedHistoryMessages} 条 + 输入位 1 / {preview.maxMessages}</span>
    <span className="ws-ai-session-summary__value">{formatBytes(preview.totalBytes)} / {formatBytes(preview.maxBytes)}</span>
    <span className="ws-ai-session-summary__value">剩余 {preview.remainingMessages} 条 · {formatBytes(preview.remainingBytes)}</span>
    {preview.omittedHistoryMessages>0&&<span className="ws-ai-session-summary__state">已按最近消息优先截断旧消息 {preview.omittedHistoryMessages} 条</span>}
    <span className="ws-ai-session-summary__state">{preview.draftIncluded?'已包含当前草稿':'当前输入位已预留，尚未计入草稿'}</span>
   </>}
  </div>
  <div className="ws-ai-session-summary__source">
   <span>来源：Host 已持久化的逐轮供应商 Usage；只累计已报告轮次。</span>
   <span>上下文预览复用 Host 实际发送选择规则。</span>
   <span>模型 Token 窗口：未提供，不计算剩余 Token 或百分比。</span>
  </div>
 </section>;
}
