import {useEffect,useRef,useState} from 'react';
import type {AiClientPort,AiConversation,AiMessage,AiProfile,AiProject} from '../../../packages/contracts/ai-client.ts';
import './chat-panel.css';

function ModelSetupNotice({projectId,context}:{projectId:string;context:'chat'|'settings'}){
 const command='npm run configure:ai -- --store "YOUR_WORKSPACE_STORE_PATH" --project "'+projectId+'" --profile-id "openai" --label "OpenAI" --model "YOUR_MODEL_ID" --endpoint "https://api.openai.com/v1/chat/completions"';
 return <section className="ws-ai-chat__setup" data-context={context} role="status" aria-label="模型配置说明">
  <h3>尚未配置模型</h3>
  <p>当前 Host 没有提供可用模型。先添加一个兼容 OpenAI Chat Completions 的模型配置，并明确授权当前项目。</p>
  <ol>
   <li>在 WeaveSpace 仓库根目录运行下面的命令。将工作区存储路径、模型 ID 和服务地址替换为实际值。</li>
   <li>重启 WeaveSpace Host，让新的 <code>ai-host.json</code> 生效。</li>
   <li>重新打开 AI 对话，在「设置」中保存 API Key 并测试连接。</li>
  </ol>
  <pre><code>{command}</code></pre>
  <p>模型配置只保存服务信息和项目授权；API Key 不写入配置文件，而是保存在 Windows 凭据管理器中。</p>
 </section>;
}

export function ChatPanel({port}:{port:AiClientPort}){
 const [projects,setProjects]=useState<readonly AiProject[]>([]);
 const [project,setProject]=useState('');
 const [dataId,setDataId]=useState<string|null>(null);
 const [ids,setIds]=useState<readonly string[]>([]);
 const [session,setSession]=useState('');
 const [profiles,setProfiles]=useState<readonly AiProfile[]>([]);
 const [profile,setProfile]=useState('');
 const [messages,setMessages]=useState<readonly AiMessage[]>([]);
 const [draft,setDraft]=useState('');
 const [partial,setPartial]=useState('');
 const [busy,setBusy]=useState(false);
 const [loading,setLoading]=useState(false);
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
  void port.projects().then(p=>{if(current){setProjects(p);setProject(old=>p.some(x=>x.projectId===old)?old:p[0]?.projectId??'');}}).catch(()=>{if(current)setNotice('无法连接本机 Host。请检查托管模式及 AI 启动配置。');});
  return()=>{current=false;live.current=false;active.current?.abort();};
 },[port]);
 useEffect(()=>{
  let current=true;generation.current++;
  active.current?.abort();setIds([]);setDataId(null);setSession('');setMessages([]);setProfiles([]);setProfile('');setPartial('');setDraft('');setNotice('');setConfigured(null);
  if(!project){setLoading(false);return()=>{current=false;};}
  setLoading(true);
  void Promise.all([port.list(project),port.models(project)]).then(([list,models])=>{
   if(!current)return;
   setDataId(list.projectDataId);setIds(list.sessionIds);setSession(list.sessionIds[0]??'');setProfiles(models);setProfile(models[0]?.id??'');
  }).catch(()=>{if(current)setNotice('当前项目的 AI 服务不可用或未授权。');}).finally(()=>{if(current)setLoading(false);});
  return()=>{current=false;};
 },[port,project]);
 useEffect(()=>{
  let current=true;historyGeneration.current++;setMessages([]);setPartial('');
  if(!project||!dataId||!session)return()=>{current=false;};
  const ref={projectId:project,projectDataId:dataId,sessionId:session};
  setLoading(true);
  void port.read(ref).then(m=>{if(current)setMessages(m);}).catch(()=>{if(current)setNotice('无法确认会话历史，请重新选择会话。');}).finally(()=>{if(current)setLoading(false);});
  return()=>{current=false;};
 },[port,project,dataId,session]);
 useEffect(()=>{
  let current=true;settingGeneration.current++;setConfigured(null);
  if(!settings||!project||!profile)return()=>{current=false;};
  void port.credentialStatus(project,profile).then(value=>{if(current)setConfigured(value);}).catch(()=>{if(current)setNotice('凭据状态不可用。');});
  return()=>{current=false;};
 },[port,project,profile,settings]);
 const locked=busy||loading||configBusy;
 function ref():AiConversation|null{return project&&dataId&&session?{projectId:project,projectDataId:dataId,sessionId:session}:null;}
 async function create(){
  if(locked||!project)return;
  const g=generation.current;setLoading(true);setNotice('');
  try{
   const r=await port.create(project);
   if(!live.current||generation.current!==g)return;
   setDataId(r.projectDataId);setIds(old=>[...new Set([...old,r.sessionId])]);setSession(r.sessionId);setDraft('');setMessages([]);setPartial('');
  }catch{if(live.current&&generation.current===g)setNotice('新建会话未确认，请重新打开面板核对。');}
  finally{if(live.current&&generation.current===g)setLoading(false);}
 }
 async function send(){
  const r=ref(),content=draft.trim();
  if(!r||!content||!profile||locked||active.current)return;
  const controller=new AbortController();active.current=controller;
  const h=historyGeneration.current;setBusy(true);setPartial('');setNotice('');
  const same=()=>live.current&&historyGeneration.current===h&&scope.current.project===r.projectId&&scope.current.session===r.sessionId;
  try{
   const result=await port.send(r,profile,content,event=>{
    if(!same())return;
    if(event.type==='user-committed'){setDraft('');setMessages(old=>[...old,{role:'user',content}]);}
    if(event.type==='delta')setPartial(old=>old+event.text);
   },controller.signal);
   if(!same())return;
   try{
    const confirmed=await port.read(r);
    if(same()){setMessages(confirmed);setPartial('');}
   }catch{if(same())setNotice('历史记录未确认，请重新选择会话核对。');return;}
   if(same())setNotice(result.status==='completed'?'':result.status==='cancelled'?'已停止生成；历史已重新核对。':'本次生成未完成，已重新核对历史。');
  }catch{if(same())setNotice('通信异常，请核对历史后再发送。');}
  finally{if(active.current===controller)active.current=null;if(same())setBusy(false);}
 }
 async function configure(kind:'set'|'clear'|'test'){
  if(locked||!project||!profile)return;
  const g=settingGeneration.current,p=project,m=profile;
  const secret=kind==='set'?(keyInput.current?.value??''):'';
  if(keyInput.current)keyInput.current.value='';
  if(kind==='set'&&!secret){setNotice('请输入 API Key。');return;}
  if(kind==='clear'&&!window.confirm('删除此模型的本机 API Key？不会删除历史会话。'))return;
  setConfigBusy(true);setNotice('');
  try{
   if(kind==='set')await port.setCredential(p,m,secret);
   if(kind==='clear')await port.clearCredential(p,m);
   if(kind==='test')await port.testConnection(p,m);
   const status=await port.credentialStatus(p,m);
   if(live.current&&settingGeneration.current===g){setConfigured(status);setNotice(kind==='test'?'模型连接测试通过。':kind==='set'?'密钥已保存到系统凭据管理器。':'密钥已删除。');}
  }catch{if(live.current&&settingGeneration.current===g)setNotice('设置或连接测试未确认，请核对配置。');}
  finally{if(live.current)setConfigBusy(false);}
 }
 return <section className="ws-ai-chat" aria-label="AI 对话">
  <header className="ws-ai-chat__header"><h2>AI 对话</h2><button type="button" aria-pressed={settings} disabled={locked} onClick={()=>setSettings(v=>!v)}>{settings?'返回':'设置'}</button></header>
  <div className="ws-ai-chat__scope">
   <label>项目<select value={project} disabled={locked} onChange={e=>setProject(e.target.value)}><option value="">选择项目</option>{projects.map(p=><option key={p.projectId} value={p.projectId}>{p.name}</option>)}</select></label>
   <label>模型<select value={profile} disabled={locked||profiles.length===0} onChange={e=>setProfile(e.target.value)}><option value="">{profiles.length?"选择模型":"尚未配置模型"}</option>{profiles.map(p=><option key={p.id} value={p.id}>{p.label} · {p.model}</option>)}</select></label>
  </div>
  {settings?(profiles.length===0?<ModelSetupNotice projectId={project} context="settings"/>:<div className="ws-ai-chat__settings">
   <h3>模型凭据</h3><p>模型地址与名称由 Host 启动配置提供。凭据保存于 Windows 系统凭据管理器。</p>
   <p>API Key：{configured===null?'未确认':configured?'已配置':'未配置'}</p>
   <label>新 API Key<input ref={keyInput} type="password" autoComplete="off" maxLength={2560} disabled={locked||!profile} placeholder="输入后保存"/></label>
   <div className="ws-ai-chat__actions"><button disabled={locked||!profile} onClick={()=>void configure('set')}>保存密钥</button><button disabled={locked||!profile||configured!==true} onClick={()=>void configure('clear')}>删除</button><button disabled={locked||!profile||configured!==true} onClick={()=>void configure('test')}>测试连接</button></div>
  </div>):<>
   {!loading&&project&&profiles.length===0&&<ModelSetupNotice projectId={project} context="chat"/>}
   <div className="ws-ai-chat__sessions"><label>会话<select value={session} disabled={locked} onChange={e=>{setSession(e.target.value);setDraft('');}}><option value="">选择会话</option>{ids.map((id,i)=><option key={id} value={id}>会话 {i+1} · {id.slice(0,8)}</option>)}</select></label><button type="button" disabled={locked||!project||!profile} title={!profile?"请先配置模型":undefined} onClick={()=>void create()}>＋ 新建</button></div>
   <div className="ws-ai-chat__history" role="log" aria-label="聊天历史" aria-live="polite">
    {!messages.length&&!partial&&<p className="ws-ai-chat__empty">{loading?'正在读取会话…':session?'开始与 AI 对话':'请新建或选择项目会话'}</p>}
    {messages.map((m,i)=><article key={i} className={'ws-ai-chat__message ws-ai-chat__message--'+m.role}><strong>{m.role==='user'?'你':'AI'}</strong><div>{m.content}</div></article>)}
    {partial&&<article className="ws-ai-chat__message ws-ai-chat__message--assistant"><strong>AI · 生成中</strong><div>{partial}</div></article>}
   </div>
   <form className="ws-ai-chat__composer" onSubmit={e=>{e.preventDefault();void send();}}>
    <label className="ws-ai-chat__input-label">消息<textarea aria-label="输入消息" value={draft} onChange={e=>setDraft(e.target.value)} disabled={locked||!session||!profile} rows={3} maxLength={16384} placeholder={profile?"输入消息…":"请先配置模型后再发送"}/></label>
    <div className="ws-ai-chat__actions"><span>项目内保存 · 文本对话</span>{busy?<button type="button" onClick={()=>active.current?.abort()}>停止生成</button>:<button type="submit" disabled={locked||!session||!profile||!draft.trim()}>发送</button>}</div>
   </form>
  </>}
  {notice&&<p className="ws-ai-chat__notice" role="status">{notice}</p>}
 </section>;
}
