
import {useLayoutEffect,useRef,useState} from 'react';
import type {AiImageWire} from '../../../packages/contracts/ai-image-input.ts';
import type {AiModelVisual} from '../../../packages/contracts/ai-adapter-visual.ts';
import {isNearConversationBottom,type ConversationRow} from '../conversation-view.ts';
import {ConversationTurn} from './conversation-turn.tsx';
import {ChatActionButton} from './chat-action.tsx';
export function ConversationHistory({rows,visuals,empty,followSignal,readImages}:{rows:readonly ConversationRow[];visuals:readonly AiModelVisual[];empty:string;followSignal:number;readImages?:(revision:number)=>Promise<readonly AiImageWire[]>}){
 const list=useRef<HTMLDivElement>(null),follow=useRef(true),previousSignal=useRef(followSignal);
 const [away,setAway]=useState(false);
 function bottom(){const e=list.current;if(e)e.scrollTop=e.scrollHeight;follow.current=true;setAway(false);}
 useLayoutEffect(()=>{
  if(previousSignal.current!==followSignal){previousSignal.current=followSignal;follow.current=true;}
  if(follow.current)bottom();
 },[rows,followSignal]);
 return <div className="ws-ai-history-frame">
  <div ref={list} className="ws-ai-chat__history" role="log" aria-label="聊天历史" aria-live="polite" onScroll={()=>{const e=list.current;if(!e)return;const near=isNearConversationBottom(e.scrollTop,e.clientHeight,e.scrollHeight);follow.current=near;setAway(!near);}}>
   {!rows.length&&<p className="ws-ai-chat__empty">{empty}</p>}
   {rows.map(row=><ConversationTurn key={row.key} row={row} visuals={visuals} readImages={readImages}/>)}
  </div>
  {away&&<ChatActionButton className="ws-ai-history__bottom" icon="arrow-down" label="回到底部" hint="跳到最新消息并恢复自动跟随" onClick={bottom}/>}
 </div>;
}
