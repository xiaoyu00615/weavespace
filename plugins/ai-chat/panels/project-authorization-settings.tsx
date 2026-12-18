import {useEffect,useId,useState} from 'react';
import type {AiClientPort} from '../../../packages/contracts/ai-client.ts';
import type {AiProjectAuthorizationRead,AiProjectAuthorizationState} from '../../../packages/contracts/ai-project-authorization-read.ts';
import './project-authorization-settings.css';

const LABELS:Record<AiProjectAuthorizationState,string>={
 authorized:'已授权','not-authorized':'未授权',unavailable:'不可用',
};
type Read=AiClientPort['projectAuthorization'];
type State=AiProjectAuthorizationRead|Readonly<{status:'loading'}>|Readonly<{status:'unconfirmed'}>;

function AuthorizationView({read}:{read:Read}){
 const [state,setState]=useState<State>({status:'loading'});
 const [attempt,setAttempt]=useState(0);
 useEffect(()=>{
  const abort=new AbortController();
  setState({status:'loading'});
  void (async()=>{
   try{
    const next=read?await read(abort.signal):{status:'unavailable'} as const;
    if(!abort.signal.aborted)setState(next);
   }catch{if(!abort.signal.aborted)setState({status:'unconfirmed'});}
  })();
  return()=>abort.abort();
 },[read,attempt]);
 return <div className="ws-ai-authorization__body">
  <p>仅查看当前工作台的普通 AI 项目授权。不改变现有授权或会话。</p>
  {state.status==='loading'?<p role="status">正在读取项目授权…</p>:
   state.status==='unavailable'?<p role="status">当前 Host 不支持项目授权查询，或查询不可用。</p>:
   state.status==='unconfirmed'?<p role="status">无法确认项目授权状态，请重试。</p>:
   state.projects.length===0?<p role="status">当前工作台暂无可显示的项目。</p>:
   <ul aria-label="项目授权状态">
    {state.projects.map(item=><li key={item.projectId}><span>{item.name}</span><span>{LABELS[item.state]}</span></li>)}
   </ul>}
  <button type="button" disabled={state.status==='loading'} onClick={()=>{setState({status:'loading'});setAttempt(n=>n+1);}}>刷新授权状态</button>
 </div>;
}

export function ProjectAuthorizationSettings({read}:{read:Read}){
 const [expanded,setExpanded]=useState(false);
 const id=useId();
 return <section className="ws-ai-authorization" aria-label="项目授权">
  <button type="button" aria-expanded={expanded} aria-controls={id} onClick={()=>setExpanded(v=>!v)}>项目授权（只读）</button>
  <div id={id} hidden={!expanded}>{expanded?<AuthorizationView read={read}/>:null}</div>
 </section>;
}
