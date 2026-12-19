import {useEffect,useId,useState} from 'react';
import type {AiClientPort} from '../../../packages/contracts/ai-client.ts';
import type {AiProjectAuthorizationRead,AiProjectAuthorizationRow,AiProjectAuthorizationState} from '../../../packages/contracts/ai-project-authorization-read.ts';
import type {AiProjectGrantRow,AiProjectGrantOutcome} from '../../../packages/contracts/ai-project-authorization.ts';
import './project-authorization-settings.css';

const LABELS:Record<AiProjectAuthorizationState,string>={
 authorized:'已授权','not-authorized':'未授权',unavailable:'不可用',
};
const OUTCOME_NOTICE:Record<AiProjectGrantOutcome,string>={
 committed:'项目授权已更新。',
 unchanged:'项目授权状态未变化。',
 conflict:'项目授权已被其他操作更新，请核对后重试。',
 busy:'当前项目有进行中的 AI 请求或操作，请结束后重试。',
 denied:'未获批准，项目授权未改变。',
 unknown:'结果未确认，该项目已被暂停 AI 访问；请刷新并核对。',
 unavailable:'授权管理当前不可用（需 development Store、Host 持有锁并启用 --project-authorization）。',
 invalid:'请求无效，项目授权未改变。',
};
type Read=AiClientPort['projectAuthorization'];
type Manage=AiClientPort['projectAuthorizationManage'];
type Edit=AiClientPort['projectAuthorizationEdit'];
type View=
 | Readonly<{kind:'loading'}>
 | Readonly<{kind:'manage';revision:string;projects:readonly AiProjectGrantRow[]}>
 | Readonly<{kind:'read';projects:readonly AiProjectAuthorizationRow[]}>
 | Readonly<{kind:'unavailable'}>
 | Readonly<{kind:'unconfirmed'}>;

async function loadView(signal:AbortSignal,read:Read,manage:Manage):Promise<View>{
 if(manage){
  try{
   const managed=await manage(signal);
   if(signal.aborted)return {kind:'loading'};
   if(managed.status==='ready')return {kind:'manage',revision:managed.revision,projects:managed.projects};
  }catch{return signal.aborted?{kind:'loading'}:{kind:'unconfirmed'};}
 }
 try{
  const view:AiProjectAuthorizationRead=read?(await read(signal)):{status:'unavailable'};
  if(signal.aborted)return {kind:'loading'};
  return view.status==='ready'?{kind:'read',projects:view.projects}:{kind:'unavailable'};
 }catch{return signal.aborted?{kind:'loading'}:{kind:'unconfirmed'};}
}

function AuthorizationView({read,manage,edit}:{read:Read;manage:Manage;edit:Edit}){
 const [view,setView]=useState<View>({kind:'loading'});
 const [attempt,setAttempt]=useState(0);
 const [pending,setPending]=useState<string|null>(null);
 const [notice,setNotice]=useState<string|null>(null);
 useEffect(()=>{
  const abort=new AbortController();
  setView({kind:'loading'});
  void loadView(abort.signal,read,manage).then(next=>{if(!abort.signal.aborted)setView(next);});
  return()=>abort.abort();
 },[read,manage,attempt]);
 const busy=pending!==null;
 const refresh=()=>{if(!busy)setAttempt(n=>n+1);};
 const decide=async(projectId:string,operation:'grant'|'revoke')=>{
  if(!edit||busy||view.kind!=='manage')return;
  setPending(projectId);setNotice(null);
  try{
   const outcome=await edit({expectedRevision:view.revision,projectId,operation});
   setNotice(OUTCOME_NOTICE[outcome]);
  }catch{setNotice('无法确认项目授权结果，请刷新后核对。');}
  finally{setPending(null);setAttempt(n=>n+1);}
 };
 return <div className="ws-ai-authorization__body" aria-busy={busy}>
  <p>{view.kind==='manage'
   ?'管理当前工作台的普通 AI 项目授权。每次允许或撤销都会先在本机桌面弹窗确认项目名称与根目录。'
   :'仅查看当前工作台的普通 AI 项目授权。当前 Host 未开放授权写入；不改变现有授权或会话。'}</p>
  {view.kind==='loading'?<p role="status">正在读取项目授权…</p>:
   view.kind==='unavailable'?<p role="status">当前 Host 不支持项目授权查询，或查询不可用。</p>:
   view.kind==='unconfirmed'?<p role="status">无法确认项目授权状态，请重试。</p>:
   view.projects.length===0?<p role="status">当前工作台暂无可显示的项目。</p>:
   view.kind==='read'
    ?<ul aria-label="项目授权状态">{view.projects.map(item=><li key={item.projectId}><span>{item.name}</span><span>{LABELS[item.state]}</span></li>)}</ul>
    :<ul aria-label="项目授权管理">{view.projects.map(item=>{
      const operation:'grant'|'revoke'|null=item.canGrant?'grant':item.canRevoke?'revoke':null;
      const label=operation==='grant'?'允许 AI 访问':operation==='revoke'?'撤销授权':null;
      return <li key={item.projectId}>
       <span>{item.name}</span>
       <span className="ws-ai-authorization__actions">
        <span>{LABELS[item.state]}</span>
        {operation&&label&&<button type="button" disabled={busy} onClick={()=>void decide(item.projectId,operation)}>{pending===item.projectId?'等待确认…':label}</button>}
       </span>
      </li>;
     })}</ul>}
  {notice&&<p role="status" className="ws-ai-authorization__notice">{notice}</p>}
  <button type="button" disabled={view.kind==='loading'||busy} onClick={refresh}>刷新授权状态</button>
 </div>;
}

export function ProjectAuthorizationSettings({read,manage,edit}:{read:Read;manage?:Manage;edit?:Edit}){
 const [expanded,setExpanded]=useState(false);
 const id=useId();
 return <section className="ws-ai-authorization" aria-label="项目授权">
  <button type="button" aria-expanded={expanded} aria-controls={id} onClick={()=>setExpanded(v=>!v)}>项目授权</button>
  <div id={id} hidden={!expanded}>{expanded?<AuthorizationView read={read} manage={manage} edit={edit}/>:null}</div>
 </section>;
}
