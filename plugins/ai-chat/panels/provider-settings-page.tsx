import {useEffect,useRef,useState,useSyncExternalStore} from 'react';
import {parseAiProviderCatalogV2,canonicalAiBaseUrl,type AiProviderCatalogV2,type AiProviderV2,type AiModelV2} from '../../../packages/contracts/ai-provider-catalog.ts';
import {parseAiProviderProbeDiagnostic} from '../../../packages/contracts/ai-provider-settings.ts';
import type {AiProviderKeyEdit,AiProviderSettingsPort,AiProviderSettingsState,AiProviderProbeRequest,AiProviderProbeFailure,AiProviderOperationPhase,AiProviderOperationOptions,AiProviderApprovalMode} from '../../../packages/contracts/ai-provider-settings.ts';
import {parseAiApprovedParameterViews} from '../../../packages/contracts/ai-approved-parameter-view.ts';
import {ModelParameterEditor} from '../components/model-parameter-editor.tsx';
import type {AiWorkState} from '../work-state.ts';
import './settings-page.css';
import './provider-settings-page.css';

const empty=():AiProviderCatalogV2=>({version:2,providers:[]});
const sameDestination=(a:AiProviderV2,b:AiProviderV2)=>{try{return a.id===b.id&&a.protocol===b.protocol&&canonicalAiBaseUrl(a.baseUrl)===canonicalAiBaseUrl(b.baseUrl);}catch{return false;}};
const readState=(s:AiProviderSettingsState):AiProviderSettingsState=>{
 const catalog=parseAiProviderCatalogV2(s.catalog);
 if(s.approvalMode!==undefined&&s.approvalMode!=='strict'&&s.approvalMode!=='personal')throw Error('invalid approval mode');
 if(!(s.revision===null||typeof s.revision==='string'&&s.revision.length>0&&s.revision.length<=256)||typeof s.canSave!=='boolean'||
  !Array.isArray(s.configuredProviderIds)||new Set(s.configuredProviderIds).size!==s.configuredProviderIds.length||
  s.configuredProviderIds.some(id=>!catalog.providers.some(p=>p.id===id))||
  (s.revision===null&&catalog.providers.length!==0))throw Error('invalid state');
 return {...s,catalog,...(s.approvedParameters===undefined?{}:{approvedParameters:parseAiApprovedParameterViews(s.approvedParameters,catalog)})};
};
const probeFailure:Record<AiProviderProbeFailure,string>={denied:'未授权',cancelled:'本次批准已取消','approval-timeout':'等待 Windows 批准超时，请重新测试','approval-unavailable':'无法打开 Windows 批准窗口，请检查本机 Host',conflict:'配置版本已变化，请重新读取',invalid:'配置无效', 'missing-key':'请填写当前地址的 API Key',auth:'密钥认证失败 (401)',forbidden:'服务商拒绝请求 (403)', 'not-found':'接口或模型不存在 (404)', 'rate-limit':'请求受限或额度不足 (429)',payment:'需要付费或额度不足 (402)',network:'网络连接失败',timeout:'请求超时',protocol:'响应协议不兼容',provider:'服务商请求失败',unavailable:'连接未确认',limit:'响应超出限制',busy:'已有操作正在进行'};
const failureText={conflict:'配置已变化，请核对已保存目录。当前草稿未覆盖。',denied:'Host 管理授权未确认。',invalid:'配置校验失败，请检查输入。',unavailable:'保存未确认，当前草稿保留。',unknown:'保存结果未知。请重新读取并核对，禁止自动重试。',cancelled:'已取消保存，当前草稿保留。','approval-timeout':'等待 Windows 批准超时，当前草稿保留。','approval-unavailable':'无法打开 Windows 批准窗口，当前草稿保留。'} as const;

type PendingKind='save'|'discover'|'test'|'mode';
type PendingOperation={kind:PendingKind;phase:AiProviderOperationPhase|'submitting';started:number;target?:string};
type ActiveOperation={controller:AbortController;signal:AbortSignal;finish:()=>void;timer:ReturnType<typeof setTimeout>};
function abortable<T>(promise:Promise<T>,signal:AbortSignal):Promise<T>{
 return new Promise((resolve,reject)=>{
  const stop=()=>{signal.removeEventListener('abort',stop);reject(Error('operation stopped'));};
  signal.addEventListener('abort',stop,{once:true});
  promise.then(v=>{signal.removeEventListener('abort',stop);resolve(v);},e=>{signal.removeEventListener('abort',stop);reject(e);});
  if(signal.aborted)stop();
 });
}
const phaseText=(p:PendingOperation)=>p.kind==='mode'?(p.target==='personal'?'请查看启动 WeaveSpace 的终端，按提示输入 TRUST 确认码；也可取消。':'正在切回严格批准并核对保存结果。'):p.phase==='approval'?'等待 Windows 本机批准。请查看任务栏或按 Alt+Tab 切换到批准窗口。':
 p.phase==='connecting'?'正在请求服务商，请等待真实连接结果。':
 p.phase==='persisting'?'正在写入系统凭据与配置，并核对保存结果。':'正在向本机 Host 提交请求…';
/** Plugin-owned page. No project selection, direct network, or credential readback. */
export function ProviderSettingsPage({port,work}:{port:AiProviderSettingsPort;work:AiWorkState}){
 useSyncExternalStore(work.subscribe,work.revision);
 const draft=work.providerDraft(),catalog=draft.catalog;
 const [selected,setSelected]=useState('');
 const current=catalog.providers.find(p=>p.id===selected)??catalog.providers[0];
 const [saved,setSaved]=useState<AiProviderSettingsState|null>(null);
 const [loadState,setLoadState]=useState<'loading'|'ready'|'error'|'conflict'>('loading');
 const [notice,setNotice]=useState('');
 const [modeChoice,setModeChoice]=useState<AiProviderApprovalMode>('strict');
 const [rememberMode,setRememberMode]=useState(true);
 const [modeNotice,setModeNotice]=useState('');
 const [keys,setKeys]=useState<ReadonlyMap<string,AiProviderKeyEdit>>(new Map());
 const [retry,setRetry]=useState(0);
 const [discovery,setDiscovery]=useState<{providerId:string;models:readonly string[]}|null>(null);
 const [probeNotice,setProbeNotice]=useState('');
 const [pending,setPending]=useState<PendingOperation|null>(null);
 const [elapsed,setElapsed]=useState(0);
 const [modelResults,setModelResults]=useState<ReadonlyMap<string,{ok:boolean;message:string}>>(new Map());
 const active=useRef<ActiveOperation|null>(null);
 const alive=useRef(false);
 const loading=useRef(0);
 const resetRevision=work.catalogResetRevision();
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;active.current?.controller.abort();work.setTransientKeyDraft(false);};},[work]);
 useEffect(()=>{if(!pending)return;const tick=()=>setElapsed(Math.floor((Date.now()-pending.started)/1000));tick();const id=setInterval(tick,1000);return()=>clearInterval(id);},[pending]);
 useEffect(()=>{setKeys(new Map());work.setTransientKeyDraft(false);},[work,resetRevision]);
 useEffect(()=>{
  let active=true;const ticket=++loading.current;
  setLoadState('loading');
  void port.read().then(readState).then(s=>{
   if(!active||ticket!==loading.current)return;
   setSaved(s);setModeChoice(s.approvalMode??'strict');setRememberMode(s.approvalMode==='personal'?s.approvalModeRemembered===true:true);
   const local=work.providerDraft();
   if(!local.dirty){work.setProviderDraft({catalog:s.catalog,initialized:true,dirty:false,revision:s.revision});setLoadState('ready');return;}
   // An offline draft cannot silently replace an unread existing catalog.
   if(local.initialized&&local.revision===s.revision||!local.initialized&&s.revision===null&&s.catalog.providers.length===0){
    work.setProviderDraft({...local,initialized:true,revision:s.revision});setLoadState('ready');return;
   }
   setLoadState('conflict');setNotice('已保存目录与当前草稿的基线不同。草稿保留，请核对后明确重新读取。');
  }).catch(()=>{if(active&&ticket===loading.current){setSaved(null);setLoadState('error');}});
  return()=>{active=false;};
 },[port,work,retry,resetRevision]);
 const busy=work.isBusy();
 function startOperation(kind:PendingKind,target?:string){
  const finish=work.begin();if(!finish)return null;
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort('deadline'),kind==='mode'?75_000:kind==='save'?95_000:115_000);
  const op:ActiveOperation={controller,signal:controller.signal,finish,timer};
  active.current=op;setElapsed(0);setPending({kind,phase:'submitting',started:Date.now(),target});return op;
 }
 function operationOptions(op:ActiveOperation):AiProviderOperationOptions{
  return {signal:op.signal,...(saved?.approvalMode?{expectedApprovalMode:saved.approvalMode}:{}),onPhase:phase=>{
   if(alive.current&&active.current===op&&!op.signal.aborted)setPending(old=>old?{...old,phase}:old);
  }};
 }
 function endOperation(op:ActiveOperation){
  clearTimeout(op.timer);if(active.current===op){active.current=null;if(alive.current)setPending(null);}op.finish();
 }
 function stopOperation(){active.current?.controller.abort('user');}
 async function applyMode(){
  if(busy||!saved?.approvalModeEditable||!port.changeApprovalMode||loadState==='loading')return;
  const target=modeChoice,remember=target==='personal'&&rememberMode;
  const op=startOperation('mode',target);if(!op)return;
  setModeNotice(target==='personal'?'请查看启动终端并完成确认（如需授权）。':'正在切回严格模式…');
  try{
   const r=await abortable(port.changeApprovalMode(target,remember,saved.approvalMode??'strict',op.signal),op.signal);
   if(!alive.current)return;
   if(r.status==='ready'){
    setSaved(old=>old?{...old,approvalMode:r.mode,approvalModeRemembered:r.remembered}:old);
    setModeNotice(r.mode==='personal'?(r.remembered?'个人信任模式已生效并记住选择。':'个人信任模式已生效，仅本次运行。'):'严格批准模式已生效。');
   }else{
    setModeNotice(r.status==='cancelled'?'已取消授权。':r.status==='approval-timeout'?'终端确认超时。':r.status==='approval-unavailable'?'启动终端确认通道不可用。':r.status==='busy'?'已有操作正在执行，请完成后再切换。':'模式变更未确认，请重新核对；如需强制严格模式，可用严格启动参数。');
    setRetry(n=>n+1);
   }
  }catch{if(alive.current){setModeNotice('已停止等待或请求中断，正在重新读取实际模式。');setRetry(n=>n+1);}}
  finally{endOperation(op);}
 }

 const change=(next:AiProviderCatalogV2)=>{const prev=work.providerDraft();work.setProviderDraft({...prev,catalog:next,dirty:true});setNotice('');setDiscovery(null);setProbeNotice('');setModelResults(new Map());};
 const update=(id:string,patch:Partial<AiProviderV2>)=>change({version:2,providers:work.providerDraft().catalog.providers.map(p=>p.id===id?{...p,...patch}:p)});
 function changeKey(id:string,edit:AiProviderKeyEdit|undefined){
  setDiscovery(null);setProbeNotice('');setModelResults(new Map());
  const next=new Map(keys);
  if(edit)next.set(id,edit);else next.delete(id);
  setKeys(next);work.setTransientKeyDraft(next.size>0);
  // Key-only edits must pin the same metadata revision, too. Never adopt a new
  // destination from a refresh while a key entered for the previous one is pending.
  if(edit){const local=work.providerDraft();if(!local.dirty)work.setProviderDraft({...local,dirty:true});}
 }
 function addProvider(){
  const id=crypto.randomUUID();
  change({version:2,providers:[...catalog.providers,{id,name:'',protocol:'openai-chat-completions',baseUrl:'',enabled:true,models:[]}]});
  setSelected(id);
 }
 function addModel(p:AiProviderV2){update(p.id,{models:[...p.models,{id:crypto.randomUUID(),modelId:'',displayName:'',enabled:true,supportsImages:false}]});}
 function editModel(p:AiProviderV2,id:string,patch:Partial<AiModelV2>){update(p.id,{models:p.models.map(m=>m.id===id?{...m,...patch}:m)});}
 function removeProvider(p:AiProviderV2){
  if(!window.confirm('移除此服务商及其模型？保存后不再可选，不删除历史会话。'))return;
  changeKey(p.id,undefined);change({version:2,providers:catalog.providers.filter(q=>q.id!==p.id)});setSelected('');
 }
 function discard(){
  if(!window.confirm('放弃未保存的服务商设置与密钥草稿，并重新读取已保存配置？'))return;
  setKeys(new Map());work.setTransientKeyDraft(false);work.setProviderDraft({catalog:empty(),dirty:false,initialized:false,revision:null});
  setNotice('');setRetry(n=>n+1);
 }
 let normalized:AiProviderCatalogV2|null=null;
 try{normalized=parseAiProviderCatalogV2(catalog);}catch{/* incomplete drafts remain editable */}
 const keyEdits=[...keys.values()].filter(e=>catalog.providers.some(p=>p.id===e.providerId));
 const keyValid=keyEdits.every(e=>e.operation==='clear'||/^[\x21-\x7e]{1,2560}$/.test(e.secret));
 const canSave=!busy&&loadState==='ready'&&draft.initialized&&saved?.canSave===true&&!!normalized&&keyValid&&(draft.dirty||keyEdits.length>0);
 async function save(){
  if(!canSave||!normalized)return;
  const next=normalized,expected=draft.revision,edits=keyEdits;
  const op=startOperation('save');if(!op)return;
  setNotice('正在提交保存请求…');
  try{
   const r=await abortable(port.save(next,edits,expected,operationOptions(op)),op.signal);
   if(!alive.current)return;
   if(r.status!=='ready'){
    setNotice(failureText[r.status]??'保存未确认。');
    if(r.status==='unknown'||r.status==='conflict')setLoadState('conflict');
    return;
   }
   const confirmed=readState(r.state);
   if((confirmed.approvalMode??'strict')!==(saved?.approvalMode??'strict')||confirmed.revision===null||confirmed.revision===expected||JSON.stringify(confirmed.catalog)!==JSON.stringify(next)||
    edits.some(e=>confirmed.configuredProviderIds.includes(e.providerId)!==(e.operation==='set')))throw Error('unconfirmed');
   work.setProviderDraft({catalog:confirmed.catalog,dirty:false,initialized:true,revision:confirmed.revision});
   work.notifyModelsChanged();setSaved(confirmed);setKeys(new Map());work.setTransientKeyDraft(false);setLoadState('ready');setNotice('服务商与模型已保存。');
  }catch{if(alive.current){setNotice(op.signal.reason==='user'?'已停止等待保存。结果尚未确认，请重新读取；草稿保留。':'保存结果未确认（可能超时或断开），请重新读取。当前草稿保留。');setLoadState('conflict');}}
  finally{endOperation(op);}
 }
 const configured=!!current&&!!saved&&saved.catalog.providers.some(p=>sameDestination(p,current))&&saved.configuredProviderIds.includes(current.id);
 const edit=current?keys.get(current.id):undefined;
 const count=catalog.providers.reduce((n,p)=>n+p.models.length,0);
 let baseUrl='';
 try{if(current)baseUrl=canonicalAiBaseUrl(current.baseUrl);}catch{/* incomplete address */}
 const canProbe=!!port.probe&&!busy&&loadState==='ready'&&draft.initialized&&!!current&&!!baseUrl&&
  (edit?.operation==='set'?/^[\x21-\x7e]{1,2560}$/.test(edit.secret):!edit&&configured);
 async function probe(operation:'discover'|'test',modelId?:string){
  if(!canProbe||!current||!port.probe)return;
  const credential:AiProviderProbeRequest['credential']=edit?.operation==='set'?{source:'draft',secret:edit.secret}:{source:'saved'};
  const common={providerId:current.id,protocol:current.protocol,baseUrl,expectedRevision:draft.revision,credential};
  const q:AiProviderProbeRequest=operation==='discover'?{...common,operation}:{...common,operation,modelId:modelId??''};
  const op=startOperation(operation,modelId);if(!op)return;
  const resultKey=current.id+':'+(modelId??'');
  const report=(ok:boolean,message:string)=>{setProbeNotice(message);if(operation==='test')setModelResults(old=>new Map(old).set(resultKey,{ok,message}));};
  if(operation==='test')setModelResults(old=>{const next=new Map(old);next.delete(resultKey);return next;});
  setProbeNotice('正在提交连接请求…');setDiscovery(null);
  try{
   const r=await abortable(port.probe(q,operationOptions(op)),op.signal);
   if(!alive.current)return;
   if(r.status!=='ready'){
    const d=parseAiProviderProbeDiagnostic(r.diagnostic);
    const detail=d?[d.httpStatus!==undefined?'HTTP '+d.httpStatus:'未收到 HTTP 响应',d.networkCode?'网络错误码：'+d.networkCode:null,d.protocolCode?'协议错误码：'+d.protocolCode:null,d.adapterId?'适配器：'+d.adapterId:null,'耗时 '+d.elapsedMs+' ms'].filter(Boolean).join(' · '):'';
    report(false,(probeFailure[r.status]??'连接未确认')+(detail?'；'+detail:''));
    if(r.status==='conflict')setLoadState('conflict');return;
   }
   if(r.operation!==operation)throw Error('invalid response');
   if(r.operation==='discover'){
    if(!Array.isArray(r.models)||r.models.length>512||r.models.some(m=>typeof m!=='string'||!m.trim()||m.length>256||/[\u0000-\u001f\u007f]/.test(m)))throw Error('invalid response');
    setDiscovery({providerId:current.id,models:[...new Set(r.models)]});setProbeNotice('模型列表获取成功，选择需要添加的模型。此结果不代表对话测试通过。');
   }else report(true,'模型 '+modelId+' 连接测试通过。'+(r.adapterId?' · 适配器：'+r.adapterId:''));
  }catch{if(alive.current)report(false,op.signal.reason==='user'?'已取消等待连接测试，填写内容已保留。':'连接未确认（可能超时或断开），填写内容已保留。');}
  finally{endOperation(op);}
 }
 function addDiscovered(id:string){
  if(!current||busy||count>=32||current.models.some(m=>m.modelId===id))return;
  const models=discovery?.models??[];
  update(current.id,{models:[...current.models,{id:crypto.randomUUID(),modelId:id,displayName:id.slice(0,128),enabled:true,supportsImages:false}]});
  setDiscovery({providerId:current.id,models});
 }
 return <div className="ws-ai-settings ws-ai-provider-settings" aria-label="AI 对话设置">
  <header><h3>模型服务商</h3><p>服务商基础配置和密钥在此管理，项目聊天权限独立控制。</p></header>
  <div role="status" data-provider-load-state={loadState}>
   {loadState==='loading'?'正在读取已保存配置，可先填写草稿。':loadState==='error'?'Host 配置不可读取，仍可填写草稿，暂不能保存。':loadState==='conflict'?'需要核对配置基线，暂不能保存。':saved?.canSave?'配置已读取。':'当前 Host 未授予保存权限。'}
  </div>
  {saved&&<section className="ws-ai-provider-approval-mode" aria-label="当前批准模式">
   <strong>当前模式：{saved.approvalMode==='personal'?'个人信任':'严格批准'}{saved.approvalMode==='personal'?(saved.approvalModeRemembered?'（已记住）':'（本次运行）'):''}</strong>
   <p>{saved.approvalMode==='personal'?'测试与保存不再逐次弹窗；请只启用可信插件。':'测试与保存需 Windows 本机批准。'}</p>
   {saved.approvalModeEditable&&port.changeApprovalMode?<><label>批准方式<select data-approval-mode disabled={busy||loadState==='loading'} value={modeChoice} onChange={e=>setModeChoice(e.target.value==='personal'?'personal':'strict')}><option value="strict">严格批准模式</option><option value="personal">个人信任模式</option></select></label>
    {modeChoice==='personal'&&<label className="ws-ai-provider-check"><input data-approval-remember type="checkbox" checked={rememberMode} disabled={busy} onChange={e=>setRememberMode(e.target.checked)}/>记住选择，下次启动自动恢复</label>}
    <p>开启个人模式需在启动终端完成一次确认。切回严格模式无需批准。项目权限与密钥保护不变。</p>
    <div className="ws-ai-provider-actions"><button type="button" data-approval-apply disabled={busy||loadState==='loading'||(modeChoice===(saved.approvalMode??'strict')&&(modeChoice==='strict'||rememberMode===(saved.approvalModeRemembered===true)))} onClick={()=>void applyMode()}>应用模式</button>{pending?.kind==='mode'&&<button type="button" onClick={stopOperation}>取消等待</button>}</div>
    {modeNotice&&<p role="status" data-approval-notice>{modeNotice}</p>}
   </>:<p>当前 Host 不支持页面切换；可通过受信任的本机启动方式选择模式。</p>}
  </section>}
  <div className="ws-ai-provider-actions"><button type="button" disabled={busy} onClick={()=>setRetry(n=>n+1)}>重新读取</button><button type="button" disabled={busy||(!draft.dirty&&!keys.size&&loadState!=='conflict')} onClick={discard}>放弃草稿并读取</button></div>
  <div className="ws-ai-provider-layout">
   <nav aria-label="服务商列表">
    {catalog.providers.map(p=><button key={p.id} type="button" disabled={busy} aria-pressed={current?.id===p.id} onClick={()=>{setSelected(p.id);setDiscovery(null);setProbeNotice('');}}>{p.name||'未命名服务商'} <span>{p.models.length}</span></button>)}
    <button type="button" disabled={busy||catalog.providers.length>=32} onClick={addProvider}>＋ 添加服务商</button>
   </nav>
   {current?<section className="ws-ai-provider-fields" aria-label="服务商基础配置">
    <div className="ws-ai-provider-heading"><h3>基础配置</h3><button type="button" disabled={busy} onClick={()=>removeProvider(current)}>移除服务商</button></div>
    <label>服务商名称<input data-provider-field="name" maxLength={128} disabled={busy} value={current.name} onChange={e=>update(current.id,{name:e.target.value})}/></label>
    <label>API 协议<select data-provider-field="protocol" disabled={busy} value={current.protocol} onChange={()=>{}}><option value="openai-chat-completions">OpenAI Chat Completions</option></select></label>
    <label>请求地址 / Base URL<input data-provider-field="url" maxLength={2048} disabled={busy} placeholder="https://api.example.com/v1" value={current.baseUrl} onChange={e=>{if(keys.has(current.id))changeKey(current.id,undefined);update(current.id,{baseUrl:e.target.value});}}/></label>
    <label>API Key<input data-provider-field="key" type="password" autoComplete="new-password" maxLength={2560} disabled={busy} placeholder={configured?'已配置，输入新值替换':'输入共享 API Key'} value={edit?.operation==='set'?edit.secret:''} onChange={e=>changeKey(current.id,e.target.value?{providerId:current.id,operation:'set',secret:e.target.value}:undefined)}/></label>
    <p>同一服务商的模型共享此密钥。改变请求地址会清除未保存密钥输入；旧地址密钥不会自动用于新地址。</p>
    <div className="ws-ai-provider-actions"><button type="button" disabled={busy||(!configured&&!edit)} onClick={()=>changeKey(current.id,{providerId:current.id,operation:'clear'})}>清除已保存密钥（待保存）</button>{edit?.operation==='clear'&&<button type="button" disabled={busy} onClick={()=>changeKey(current.id,undefined)}>撤销清除</button>}</div>
    <label className="ws-ai-provider-check"><input type="checkbox" checked={current.enabled} disabled={busy} onChange={e=>update(current.id,{enabled:e.target.checked})}/>启用服务商</label>
    <ModelParameterEditor key={'provider:'+current.id} scope="provider" value={current.parameterDefaults} disabled={busy} onChange={v=>update(current.id,{parameterDefaults:v})}/>
    <div className="ws-ai-provider-heading"><h3>模型管理</h3><button type="button" disabled={busy||count>=32} onClick={()=>addModel(current)}>＋ 添加模型</button></div>
    <p className="ws-ai-provider-model-note">每个模型独立声明图片输入能力。默认关闭；开启前请确认服务商实际支持接收图片。</p>
    {port.probe&&<div className="ws-ai-provider-actions"><button type="button" data-provider-discover disabled={!canProbe} onClick={()=>void probe('discover')}>获取模型列表</button></div>}
    {discovery?.providerId===current.id&&<div className="ws-ai-provider-model" aria-label="可添加模型">{discovery.models.map(id=><button type="button" key={id} disabled={busy||count>=32||current.models.some(m=>m.modelId===id)} onClick={()=>addDiscovered(id)}>＋ {id}</button>)}</div>}
    {probeNotice&&<p role="status" data-provider-probe-notice>{probeNotice}</p>}
    {!current.models.length&&<p>暂无模型，可以先保存服务商，也可以手动添加模型。</p>}
    {current.models.map(m=><div key={m.id} className="ws-ai-provider-model" data-provider-model={m.id} data-model-supports-images={m.supportsImages===true?'true':'false'}>
     <label>模型名称 / Model ID<input data-model-field="id" maxLength={256} disabled={busy} value={m.modelId} onChange={e=>editModel(current,m.id,{modelId:e.target.value})}/></label>
     <label>展示名称<input data-model-field="label" maxLength={128} disabled={busy} value={m.displayName} onChange={e=>editModel(current,m.id,{displayName:e.target.value})}/></label>
     <div className="ws-ai-provider-actions"><label className="ws-ai-provider-check"><input type="checkbox" checked={m.enabled} disabled={busy} onChange={e=>editModel(current,m.id,{enabled:e.target.checked})}/>启用模型</label><label className="ws-ai-provider-check"><input data-model-field="supports-images" type="checkbox" checked={m.supportsImages===true} disabled={busy} onChange={e=>editModel(current,m.id,{supportsImages:e.target.checked})}/>支持图片输入</label>{port.probe&&<button type="button" data-model-test disabled={!canProbe||!m.modelId.trim()} onClick={()=>void probe('test',m.modelId)}>{pending?.kind==='test'&&pending.target===m.modelId?'测试进行中…':'测试连接'}</button>}<button type="button" disabled={busy} onClick={()=>update(current.id,{models:current.models.filter(q=>q.id!==m.id)})}>移除模型</button></div>
     <ModelParameterEditor scope="model" value={m.parameters} providerDefaults={current.parameterDefaults} approved={saved?.approvedParameters?.find(p=>p.profileId===m.id&&p.wireModel===m.modelId)} disabled={busy} onChange={v=>editModel(current,m.id,{parameters:v})}/>
     {modelResults.has(current.id+':'+m.modelId)&&<p role="status" className="ws-ai-provider-result" data-model-result={modelResults.get(current.id+':'+m.modelId)?.ok?'success':'error'}>{modelResults.get(current.id+':'+m.modelId)?.ok?'✓ ':'! '}{modelResults.get(current.id+':'+m.modelId)?.message}</p>}
    </div>)}
   </section>:<p>添加服务商后填写基础配置及模型。</p>}
  </div>
  <footer className="ws-ai-provider-footer">
   {pending&&<div className="ws-ai-provider-pending" role="status" aria-live="polite" data-provider-phase={pending.phase}>
    <div><strong>{pending.kind==='mode'?'切换批准模式':pending.kind==='save'?'保存配置':pending.kind==='discover'?'获取模型列表':'测试连接'} · {elapsed} 秒</strong><p>{phaseText(pending)}</p></div>
    <button type="button" data-provider-cancel onClick={stopOperation}>{pending.kind==='mode'?'取消等待':pending.kind==='save'?'停止等待':'取消测试'}</button>
   </div>}
   <p>{draft.dirty||keys.size?'有未保存修改。离开此页面会清除未保存的密钥，其他草稿在当前运行中保留。':'无未保存修改。'} {!normalized?'请填写完整且有效的基础配置和模型名称。':''}</p>
   {catalog.providers.some(p=>Object.keys(p.parameterDefaults??{}).length||p.models.some(m=>Object.keys(m.parameters??{}).length))&&<p className="ws-ai-advanced__rollback" data-ai-parameter-rollback>高级参数保存后旧版严格解析器不兼容。若需回退，先在当前版本将所有高级参数恢复继承、保存并核对，再切换旧版。不要手动修改凭据或目录。</p>}
   <button type="button" data-provider-save disabled={!canSave} onClick={()=>void save()}>{pending?.kind==='save'?'保存处理中…':'保存配置'}</button>
   {notice&&<p role="status" data-provider-notice>{notice}</p>}
  </footer>
 </div>;
}
