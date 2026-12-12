import {useEffect,useRef,useState,useSyncExternalStore} from 'react';
import type {AiClientPort,AiConversation,AiMessage,AiProfile,AiProject} from '../../../packages/contracts/ai-client.ts';
import './chat-panel.css';
import {ProviderCatalogPanel} from './provider-catalog-panel.tsx';
import type {AiWorkState} from '../work-state.ts';

export function ChatPanel({port,work}:{port:AiClientPort;work:AiWorkState}){
 useSyncExternalStore(work.subscribe,work.revision);
 const [projects,setProjects]=useState<readonly AiProject[]>([]);
 const [projectStatus,setProjectStatus]=useState<'loading'|'ready'|'error'|'unavailable'>('loading');
 const [project,setProject]=useState('');
 const [dataId,setDataId]=useState<string|null>(null);
 const [ids,setIds]=useState<readonly string[]>([]);
 const [session,setSession]=useState('');
 const [profiles,setProfiles]=useState<readonly AiProfile[]>([]);
 const [profile,setProfile]=useState('');
 const [messages,setMessages]=useState<readonly AiMessage[]>([]);
 const [partial,setPartial]=useState('');
 const [busy,setBusy]=useState(false);
 const [loading,setLoading]=useState(false);
 const [historyReceipt,setHistoryReceipt]=useState<string|null>(null);
 const [historyLoading,setHistoryLoading]=useState(false);
 const [historyRetry,setHistoryRetry]=useState(0);
 const [notice,setNotice]=useState('');
 const [settings,setSettings]=useState(false);
 const [configured,setConfigured]=useState<boolean|null>(null);
 const [configBusy,setConfigBusy]=useState(false);
 const keyInput=useRef<HTMLInputElement>(null);
 const active=useRef<AbortController|null>(null);
 const live=useRef(false),generation=useRef(0),historyGeneration=useRef(0),settingGeneration=useRef(0);
 const scope=useRef({project:'',session:'',profile:''});
 scope.current={project,session,profile};
 useEffect(()=>{
  live.current=true;let current=true;
  setProjectStatus('loading');setProjects([]);setProject('');
  void (async()=>{
   const availability=await port.availability?.()??'available';
   if(!current)return;
   if(availability==='unavailable'){setProjectStatus('unavailable');return;}
   if(availability==='not-allowed'){setProjectStatus('error');return;}
   const p=await port.projects();
   if(current){setProjects(p);setProject(old=>p.some(x=>x.projectId===old)?old:p[0]?.projectId??'');setProjectStatus('ready');}
  })().catch(()=>{if(current){setProjects([]);setProject('');setProjectStatus('error');}});
  return()=>{current=false;live.current=false;active.current?.abort();};
 },[port]);
 useEffect(()=>{
  let current=true;generation.current++;
  active.current?.abort();setIds([]);setDataId(null);setSession('');setMessages([]);setProfiles([]);setProfile('');setPartial('');setNotice('');setConfigured(null);setHistoryReceipt(null);
  if(!project){setLoading(false);return()=>{current=false;};}
  setLoading(true);
  void Promise.all([port.list(project),port.models(project)]).then(([list,models])=>{
   if(!current)return;
   const selected=work.selection(project,list.projectDataId,list.sessionIds,models.map(m=>m.id));
   setDataId(list.projectDataId);setIds(list.sessionIds);setSession(selected.sessionId);setProfiles(models);setProfile(selected.profileId);
  }).catch(()=>{if(current)setNotice('当前项目的 AI 服务不可用或未授权。');}).finally(()=>{if(current)setLoading(false);});
  return()=>{current=false;};
 },[port,project]);
 useEffect(()=>{
  let current=true;historyGeneration.current++;setMessages([]);setPartial('');setHistoryReceipt(null);
  if(!project||!dataId||!session){setHistoryLoading(false);return()=>{current=false;};}
  const ref={projectId:project,projectDataId:dataId,sessionId:session};
  setHistoryLoading(true);
  void port.read(ref).then(m=>{if(current){setMessages(m);setHistoryReceipt(JSON.stringify(ref));setNotice('');}}).catch(()=>{if(current)setNotice('无法确认会话历史，已暂停发送，请重试读取历史。');}).finally(()=>{if(current)setHistoryLoading(false);});
  return()=>{current=false;};
 },[port,project,dataId,session,historyRetry]);
 useEffect(()=>{
  let current=true;settingGeneration.current++;setConfigured(null);
  if(!settings||!project||!profile)return()=>{current=false;};
  void port.credentialStatus(project,profile).then(value=>{if(current)setConfigured(value);}).catch(()=>{if(current)setNotice('凭据状态不可用。');});
  return()=>{current=false;};
 },[port,project,profile,settings]);
 const locked=busy||loading||historyLoading||configBusy||work.isBusy();
 function ref():AiConversation|null{return project&&dataId&&session?{projectId:project,projectDataId:dataId,sessionId:session}:null;}
 const conversation=ref();
 const historyConfirmed=conversation!==null&&historyReceipt===JSON.stringify(conversation);
 const draft=conversation?work.message(conversation):'';
 function setDraft(value:string){const r=ref();if(r)work.setMessage(r,value);}
 async function create(){
  if(locked||!project)return;
  const finish=work.begin();if(!finish)return;
  const g=generation.current;setLoading(true);setNotice('');
  try{
   const r=await port.create(project);
   if(!live.current||generation.current!==g)return;
   work.rememberSelection(project,r.projectDataId,r.sessionId,profile);
   setDataId(r.projectDataId);setIds(old=>[...new Set([...old,r.sessionId])]);setSession(r.sessionId);setMessages([]);setPartial('');
  }catch{if(live.current&&generation.current===g)setNotice('新建会话未确认，请重新打开面板核对。');}
  finally{finish();if(live.current&&generation.current===g)setLoading(false);}
 }
 async function send(){
  const r=ref(),content=draft.trim();
  if(!r||!content||!profile||locked||!historyConfirmed||active.current)return;
  const finish=work.begin();if(!finish)return;
  const original=draft;
  const controller=new AbortController();active.current=controller;
  const h=historyGeneration.current;setBusy(true);setHistoryReceipt(null);setPartial('');setNotice('');
  const same=()=>live.current&&historyGeneration.current===h&&scope.current.project===r.projectId&&scope.current.session===r.sessionId;
  try{
   const result=await port.send(r,profile,content,event=>{
    if(event.type==='user-committed')work.commitMessage(r,original);
    if(!same())return;
    if(event.type==='user-committed')setMessages(old=>[...old,{role:'user',content}]);
    if(event.type==='delta')setPartial(old=>old+event.text);
   },controller.signal);
   if(!same())return;
   try{
    const confirmed=await port.read(r);
    if(same()){setMessages(confirmed);setPartial('');setHistoryReceipt(JSON.stringify(r));}
   }catch{if(same())setNotice('历史记录未确认，已暂停发送，请重试读取历史。');return;}
   if(same())setNotice(result.status==='completed'?'':result.status==='cancelled'?'已停止生成；历史已重新核对。':'本次生成未完成，已重新核对历史。');
  }catch{if(same())setNotice('通信异常，已暂停发送，请重试读取历史后核对。');}
  finally{finish();if(active.current===controller)active.current=null;if(same())setBusy(false);}
 }
 async function configure(kind:'set'|'clear'|'test'){
  if(locked||!project||!profile)return;
  const g=settingGeneration.current,p=project,m=profile;
  const secret=kind==='set'?(keyInput.current?.value??''):'';
  if(keyInput.current)keyInput.current.value='';
  if(kind==='set'&&!secret){setNotice('请输入 API Key。');return;}
  if(kind==='clear'&&!window.confirm('删除此模型的本机 API Key？不会删除历史会话。'))return;
  const finish=work.begin();if(!finish)return;
  setConfigBusy(true);setNotice('');
  try{
   if(kind==='set')await port.setCredential(p,m,secret);
   if(kind==='clear')await port.clearCredential(p,m);
   if(kind==='test')await port.testConnection(p,m);
   const status=await port.credentialStatus(p,m);
   if(live.current&&settingGeneration.current===g){setConfigured(status);setNotice(kind==='test'?'模型连接测试通过。':kind==='set'?'密钥已保存到系统凭据管理器。':'密钥已删除。');}
  }catch{if(live.current&&settingGeneration.current===g)setNotice('设置或连接测试未确认，请核对配置。');}
  finally{finish();if(live.current)setConfigBusy(false);}
 }
 return <section className="ws-ai-chat" aria-label="AI 对话">
  <header className="ws-ai-chat__header"><h2>AI 对话</h2><button type="button" aria-pressed={settings} disabled={locked} onClick={()=>setSettings(v=>!v)}>{settings?'返回':'设置'}</button></header>
  <div className="ws-ai-chat__scope">
   <label>项目<select value={project} disabled={locked} onChange={e=>setProject(e.target.value)}><option value="">{projectStatus==='loading'?'正在读取授权项目…':projectStatus==='error'?'授权列表不可用':projects.length===0?'暂无已授权项目':'选择项目'}</option>{projects.map(p=><option key={p.projectId} value={p.projectId}>{p.name}</option>)}</select></label>
   <label>模型<select value={profile} disabled={locked} onChange={e=>{setProfile(e.target.value);work.rememberSelection(project,dataId,session,e.target.value);}}><option value="">选择模型</option>{profiles.map(p=><option key={p.id} value={p.id}>{p.label} · {p.model}</option>)}</select></label>
  </div>
  {projectStatus==='error'&&<p className="ws-ai-chat__notice" role="status">无法确认 AI 项目授权列表，请检查 Host 配置后重新打开面板。</p>}
  {projectStatus==='unavailable'&&<p className="ws-ai-chat__notice" role="status">当前 Host 没有启用普通 AI 扩展。开发环境中，普通 npm run dev 只启动核心工作台；请正常关闭 Host 后，使用相同 workspace store 运行 npm run dev:ai，再刷新页面。首次 AI 项目授权才需要先运行 npm run dev:ai:init。正式环境须使用启用了 AI 的可信 Host 启动配置。</p>}
  {projectStatus==='ready'&&projects.length===0&&<p className="ws-ai-chat__notice" role="status">暂无已授权的 AI 项目。请在本机启动配置中明确选择项目后重启 Host。</p>}
  {projectStatus==='ready'&&projects.length>0&&!loading&&profiles.length===0&&<p className="ws-ai-chat__notice" role="status">AI Host 已启用，但当前没有生效模型。请进入设置，在模型供应商目录中添加模型、保存并经本机批准；正常关闭 Host 后，使用相同 workspace store 运行 npm run dev:ai 并刷新页面。API Key 输入框会在模型生效后解锁。</p>}
  {work.hasDrafts()&&<div className="ws-ai-chat__actions"><span>有未提交草稿 · 当前页面内保留</span><button type="button" disabled={locked} onClick={()=>{if(window.confirm('放弃所有未发送消息和未提交供应商草稿？已确认会话、已批准配置及密钥不会删除。'))work.discardDrafts();}}>放弃全部草稿</button></div>}
  {work.isBusy()&&!busy&&<p role="status">AI 操作尚未结束，暂不能发起新操作或停用插件。</p>}
  {settings?<div className="ws-ai-chat__settings">
   <h3>当前生效模型的凭据</h3><p>凭据保存于 Windows 系统凭据管理器。下面的供应商草稿不会改变当前模型。</p>
   {profiles.length===0&&<p role="status">没有已生效的模型时，API Key 输入框会保持禁用。先在下方添加模型并完成本机批准，重启 AI Host 后再输入密钥。</p>}
   <p>API Key：{configured===null?'未确认':configured?'已配置':'未配置'}</p>
   <label>新 API Key<input ref={keyInput} type="password" autoComplete="off" maxLength={2560} disabled={locked||!profile} placeholder="输入后保存"/></label>
   <div className="ws-ai-chat__actions"><button disabled={locked||!profile} onClick={()=>void configure('set')}>保存密钥</button><button disabled={locked||!profile||configured!==true} onClick={()=>void configure('clear')}>删除</button><button disabled={locked||!profile||configured!==true} onClick={()=>void configure('test')}>测试连接</button></div>
   <ProviderCatalogPanel key={project} port={port} project={project} locked={locked} work={work}/>
  </div>:<>
   <div className="ws-ai-chat__sessions"><label>会话<select value={session} disabled={locked} onChange={e=>{setSession(e.target.value);work.rememberSelection(project,dataId,e.target.value,profile);}}><option value="">选择会话</option>{ids.map((id,i)=><option key={id} value={id}>会话 {i+1} · {id.slice(0,8)}</option>)}</select></label><button type="button" disabled={locked||!project} onClick={()=>void create()}>＋ 新建</button></div>
   {conversation&&!historyConfirmed&&!locked&&<div className="ws-ai-chat__actions"><span role="status">历史未确认 · 暂停发送</span><button type="button" onClick={()=>setHistoryRetry(v=>v+1)}>重试读取历史</button></div>}
   <div className="ws-ai-chat__history" role="log" aria-label="聊天历史" aria-live="polite">
    {!messages.length&&!partial&&<p className="ws-ai-chat__empty">{loading||historyLoading?'正在读取会话…':session?'开始与 AI 对话':'请新建或选择项目会话'}</p>}
    {messages.map((m,i)=><article key={i} className={'ws-ai-chat__message ws-ai-chat__message--'+m.role}><strong>{m.role==='user'?'你':'AI'}</strong><div>{m.content}</div></article>)}
    {partial&&<article className="ws-ai-chat__message ws-ai-chat__message--assistant"><strong>AI · 生成中</strong><div>{partial}</div></article>}
   </div>
   <form className="ws-ai-chat__composer" onSubmit={e=>{e.preventDefault();void send();}}>
    <label className="ws-ai-chat__input-label">消息<textarea aria-label="输入消息" value={draft} onChange={e=>setDraft(e.target.value)} disabled={locked||!session} rows={3} maxLength={16384} placeholder="输入消息…"/></label>
    <div className="ws-ai-chat__actions"><span>项目内保存 · 文本对话</span>{busy?<button type="button" onClick={()=>active.current?.abort()}>停止生成</button>:<button type="submit" disabled={locked||!session||!profile||!historyConfirmed||!draft.trim()}>发送</button>}</div>
   </form>
  </>}
  {notice&&<p className="ws-ai-chat__notice" role="status">{notice}</p>}
 </section>;
}
