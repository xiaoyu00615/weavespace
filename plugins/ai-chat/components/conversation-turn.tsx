
import {selectAiModelVisual,type AiModelVisual} from '../../../packages/contracts/ai-adapter-visual.ts';
import type {ConversationMessage,ConversationRow} from '../conversation-view.ts';
import {MessageIdentityIcon} from './message-identity-icon.tsx';
import {ChatMarkdown,CopyText} from './chat-markdown.tsx';
function Identity({message,visuals}:{message:ConversationMessage;visuals:readonly AiModelVisual[]}){
 return <header className="ws-ai-message__header">
  <strong className="ws-ai-message__name"><MessageIdentityIcon role={message.role} modelVisual={selectAiModelVisual(visuals,message.profileId,message.wireModel)}/><span>{message.label}</span></strong>
  <div className="ws-ai-message__metadata"><span data-ai-chars={message.chars}>{message.chars} 字符</span><span aria-hidden="true">·</span>{message.at?<time dateTime={message.at}>{new Date(message.at).toLocaleString()}</time>:<span>时间未记录</span>}{!message.confirmed&&<span>· 待核对</span>}</div>
 </header>;
}
export function UserMessage({message}:{message:ConversationMessage}){
 return <article className="ws-ai-chat__message ws-ai-chat__message--user"><Identity message={message} visuals={[]}/><div className="ws-ai-message__body">{message.content}</div><CopyText content={message.content}/></article>;
}
export function ModelMessage({message,visuals}:{message:ConversationMessage;visuals:readonly AiModelVisual[]}){
 return <article className="ws-ai-chat__message ws-ai-chat__message--assistant"><Identity message={message} visuals={visuals}/><div className="ws-ai-message__body">{message.confirmed?<ChatMarkdown source={message.content}/>:message.content}</div>{message.confirmed&&<CopyText content={message.content}/>}</article>;
}
const statusLabels:Record<ConversationRow['status'],string>={completed:'已完成',failed:'生成失败',cancelled:'已取消',unconfirmed:'结果未确认',unknown:'状态未确认',legacy:'旧版记录',streaming:'正在生成'};
export function TurnMetrics({row}:{row:ConversationRow}){
 return <footer className="ws-ai-turn__metrics"><span role="status">{statusLabels[row.status]}</span><span>Token / 耗时：未记录</span></footer>;
}
export function ConversationTurn({row,visuals}:{row:ConversationRow;visuals:readonly AiModelVisual[]}){
 return <section className="ws-ai-turn" data-ai-turn={row.key} data-ai-turn-status={row.status} aria-label="对话轮次">
  {row.user&&<UserMessage message={row.user}/>}
  {row.assistant&&<ModelMessage message={row.assistant} visuals={visuals}/>}
  <TurnMetrics row={row}/>
 </section>;
}
