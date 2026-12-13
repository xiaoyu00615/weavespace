import {useEffect,useRef,useState,useSyncExternalStore} from 'react';
import type {AiClientPort,AiProfile,AiProject} from '../../../packages/contracts/ai-client.ts';
import type {AiWorkState} from '../work-state.ts';
import {ProviderCatalogPanel} from './provider-catalog-panel.tsx';
import './chat-panel.css';
import './settings-page.css';

/** Independent plugin view: no Shell imports and no conversation lifecycle ownership. */
export function AiSettingsPage({port,work}:{port:AiClientPort;work:AiWorkState}){
 useSyncExternalStore(work.subscribe,work.revision);
 const [projects,setProjects]=useState<readonly AiProject[]>([]);
 const [project,setProject]=useState('');
 const [profiles,setProfiles]=useState<readonly AiProfile[]>([]);
 const [profile,setProfile]=useState('');
 const [status,setStatus]=useState<'loading'|'ready'|'unavailable'|'error'>('loading');
 const [modelStatus,setModelStatus]=useState<'loading'|'ready'|'error'>('loading');
 const [configured,setConfigured]=useState<boolean|null>(null);
 const [busy,setBusy]=useState(false);
 const [notice,setNotice]=useState('');
 const [retry,setRetry]=useState(0);
 const keyInput=useRef<HTMLInputElement>(null);
 const alive=useRef(false),generation=useRef(0);
 const scope=useRef({project,profile});scope.current={project,profile};
 useEffect(()=>{
  alive.current=true;let current=true;
  setStatus('loading');
  void (async()=>{
   const available=await port.availability?.()??'available';
   if(!current)return;
   if(available!=='available'){setStatus(available==='unavailable'||available==='not-allowed'?'unavailable':'error');return;}
   const p=await port.projects();
   if(!current)return;
   setProjects(p);setProject(old=>p.some(x=>x.projectId===old)?old:p.some(x=>x.projectId===work.preferredChatProject())?work.preferredChatProject():p[0]?.projectId??'');setStatus('ready');
  })().catch(()=>{if(current)setStatus('error');});
  return()=>{current=false;alive.current=false;};
 },[port,work,retry]);
 useEffect(()=>{
  let current=true;setProfiles([]);setProfile('');setModelStatus('loading');setNotice('');
  if(status!=='ready'||!project)return()=>{current=false;};
  void port.models(project).then(m=>{if(current){setProfiles(m);setProfile(m[0]?.id??'');setModelStatus('ready');}}).catch(()=>{if(current)setModelStatus('error');});
  return()=>{current=false;};
 },[port,project,status,retry]);
 useEffect(()=>{
  let current=true;generation.current++;setConfigured(null);
  if(keyInput.current)keyInput.current.value='';
  if(status!=='ready'||modelStatus!=='ready'||!project||!profile)return()=>{current=false;};
  void port.credentialStatus(project,profile).then(v=>{if(current)setConfigured(v);}).catch(()=>{if(current)setNotice('无法确认凭据状态。');});
  return()=>{current=false;};
 },[port,project,profile,status,modelStatus]);
 const locked=busy||work.isBusy()||status!=='ready'||modelStatus==='loading';
 async function configure(kind:'set'|'clear'|'test'){
  if(locked||modelStatus!=='ready'||!project||!profile||!profiles.some(m=>m.id===profile))return;
  const p=project,m=profile,g=generation.current;
  const secret=kind==='set'?(keyInput.current?.value??''):'';
  if(keyInput.current)keyInput.current.value='';
  if(kind==='set'&&!secret){setNotice('请输入 API Key。');return;}
  if(kind==='clear'&&!window.confirm('删除此模型的本机 API Key？不会删除历史会话。'))return;
  const finish=work.begin();if(!finish)return;
  setBusy(true);setNotice('');
  const same=()=>alive.current&&generation.current===g&&scope.current.project===p&&scope.current.profile===m;
  try{
   if(kind==='set')await port.setCredential(p,m,secret);
   if(kind==='clear')await port.clearCredential(p,m);
   if(kind==='test')await port.testConnection(p,m);
   const confirmed=await port.credentialStatus(p,m);
   if(same()){setConfigured(confirmed);setNotice(kind==='test'?'模型连接测试通过。':kind==='set'&&confirmed?'密钥已保存到系统凭据管理器。':kind==='clear'&&!confirmed?'密钥已删除。':'凭据结果未确认，请重新核对。');}
  }catch{if(same()){setConfigured(null);setNotice('设置或连接测试未确认，请核对配置。');}}
  finally{finish();if(alive.current)setBusy(false);}
 }
 const available=status==='ready'&&!!project;
 return <div className="ws-ai-settings" aria-label="AI 对话设置">
  <p className="ws-ai-settings__intro">配置模型、系统凭据和连接。此页不会切换当前对话或工作面板。</p>
  <div className="ws-ai-settings__context">
   <label>授权项目<select value={project} disabled={locked} onChange={e=>{setNotice('');setProject(e.target.value);}}><option value="">选择授权项目</option>{projects.map(p=><option key={p.projectId} value={p.projectId}>{p.name}</option>)}</select></label>
   <button type="button" disabled={work.isBusy()||status==='loading'} onClick={()=>setRetry(v=>v+1)}>重新检查 Host</button>
  </div>
  {status==='loading'&&<p role="status">正在读取 AI 授权…</p>}
  {status==='unavailable'&&<p role="status">普通 AI Host 未启用。保存文档、正常关闭后，使用相同 store 运行 npm run dev:ai。首次授权才运行 npm run dev:ai:init。</p>}
  {status==='error'&&<p role="status">无法确认 AI 授权列表。请检查当前工作区与 Host。</p>}
  {status==='ready'&&!projects.length&&<p role="status">暂无已授权项目。请通过本机启动授权选择项目。</p>}
  {available&&<>
   <div className="ws-ai-settings__state" role="status">
    {modelStatus==='loading'?'正在读取生效模型…':modelStatus==='error'?'生效模型列表读取失败，不代表没有模型。':profiles.length?'当前 Host 已生效 '+profiles.length+' 个模型':'当前 Host 没有生效模型 · 请先配置模型目录'}
   </div>
   <ProviderCatalogPanel key={project} port={port} project={project} locked={locked} work={work}/>
   <section className="ws-ai-settings__credentials" aria-label="当前生效模型的凭据">
    <h3>API Key 与连接测试</h3>
    {profiles.length===0?<p role="status">先保存模型目录、完成本机批准并重启 Host；模型生效后即可设置密钥。</p>:<>
     <label>生效模型<select value={profile} disabled={locked||modelStatus!=='ready'} onChange={e=>{setNotice('');setProfile(e.target.value);}}><option value="">选择模型</option>{profiles.map(p=><option key={p.id} value={p.id}>{p.label} · {p.model}</option>)}</select></label>
     <p>API Key：{configured===null?'未确认':configured?'已配置':'未配置'}</p>
     <label>新 API Key<input ref={keyInput} type="password" autoComplete="off" maxLength={2560} disabled={locked||!profile} placeholder="输入后保存"/></label>
     <div className="ws-ai-chat__actions"><button type="button" disabled={locked||!profile} onClick={()=>void configure('set')}>保存密钥</button><button type="button" disabled={locked||!profile||configured!==true} onClick={()=>void configure('clear')}>删除</button><button type="button" disabled={locked||!profile||configured!==true} onClick={()=>void configure('test')}>测试连接</button></div>
     <p>密钥仅保存在 Windows 系统凭据管理器。未保存密钥在离开设置页时清空。</p>
    </>}
    {notice&&<p role="status">{notice}</p>}
   </section>
   {work.hasDrafts()&&<div className="ws-ai-chat__actions"><span>未提交草稿将在本次页面运行中保留</span><button type="button" disabled={locked} onClick={()=>{if(window.confirm('放弃所有未发送消息和未提交供应商草稿？已确认会话、已批准配置及密钥不会删除。'))work.discardDrafts();}}>放弃全部草稿</button></div>}
  </>}
 </div>;
}
