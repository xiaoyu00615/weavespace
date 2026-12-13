import {useEffect,useRef,useState,useSyncExternalStore} from 'react';
import type {AiClientPort,AiConversation,AiProfile,AiProject} from '../../../packages/contracts/ai-client.ts';
import './chat-panel.css';
import {ChatActionButton} from '../components/chat-action.tsx';
import {AI_DEFAULT_INPUT_LIMITS,draftFitsAiInput} from '../../../packages/contracts/ai-local-model-limits.ts';
import type {AiWorkState} from '../work-state.ts';
import {type AiModelVisual} from '../../../packages/contracts/ai-adapter-visual.ts';
import {legacyAiTurnHistory,type AiTurnHistory} from '../../../packages/contracts/ai-turn-view.ts';
import {buildConversationRows,type PendingConversationTurn} from '../conversation-view.ts';
import {ConversationHistory} from '../components/conversation-history.tsx';
import {summarizeSessionUsage} from '../../../packages/contracts/ai-session-usage.ts';
import {selectAiContext} from '../../../packages/contracts/ai-context-selection.ts';
import {SessionUsageFooter} from '../components/session-usage-footer.tsx';
import {readDraftImages,imageCodecNotice} from '../image-draft.ts';
import {ChatComposer} from '../components/chat-composer.tsx';
import {ProjectPicker,SessionPicker,ModelPicker,SessionRename} from '../components/session-pickers.tsx';
import {selectSessionModel} from '../session-navigation.ts';
import type {SessionTitleView} from '../../../packages/contracts/ai-session-title-view.ts';
const noVisuals:readonly AiModelVisual[]=[];
const noSubscribe=(_listener:()=>void)=>()=>{};
const zeroRevision=()=>0;
const emptyHistory:AiTurnHistory=Object.freeze({revision:0,turns:Object.freeze([])});
async function readHistory(port:AiClientPort,ref:AiConversation):Promise<AiTurnHistory>{
 if(port.imageTurns&&await port.imageTurns.supports(ref.projectId))return port.imageTurns.read(ref);
 return port.turns?port.turns.read(ref):legacyAiTurnHistory(await port.read(ref));
}

export function ChatPanel({port,work,openSettings}:{port:AiClientPort;work:AiWorkState;openSettings?:()=>void}){
 useSyncExternalStore(work.subscribe,work.revision);
 const [projects,setProjects]=useState<readonly AiProject[]>([]);
 const [projectStatus,setProjectStatus]=useState<'loading'|'ready'|'error'|'unavailable'>('loading');
 const [project,setProject]=useState('');
 const [selectionScope,setSelectionScope]=useState<string|undefined>();
 const [dataId,setDataId]=useState<string|null>(null);
 const [ids,setIds]=useState<readonly string[]>([]);
 const [titleState,setTitleState]=useState<{key:string;rows:readonly SessionTitleView[];loading:boolean;legacy:boolean}|null>(null);
 const [titleRetry,setTitleRetry]=useState(0),[recentRevision,setRecentRevision]=useState(0);
 const [session,setSession]=useState('');
 const [profiles,setProfiles]=useState<readonly AiProfile[]>([]);
 const [modelStatus,setModelStatus]=useState<'loading'|'ready'|'error'>('loading');
 const [profile,setProfile]=useState('');
 const [historyState,setHistoryState]=useState<{key:string;history:AiTurnHistory}|null>(null);
 const [pending,setPending]=useState<{key:string;turn:PendingConversationTurn}|null>(null);
 const [followSignal,setFollowSignal]=useState(0);
 const [busy,setBusy]=useState(false);
 const [loading,setLoading]=useState(false);
 const [historyReceipt,setHistoryReceipt]=useState<string|null>(null);
 const [historyLoading,setHistoryLoading]=useState(false);
 const [historyRetry,setHistoryRetry]=useState(0);
 const [notice,setNotice]=useState('');
 const modelRevision=work.modelRevision();
 const [imageCapability,setImageCapability]=useState<{project:string;ready:boolean}|null>(null);
 const [imageNotice,setImageNotice]=useState<{key:string;text:string}|null>(null);
 useEffect(()=>{let current=true;setImageCapability(null);if(project&&port.imageTurns)void port.imageTurns.supports(project).then(ready=>{if(current)setImageCapability({project,ready});}).catch(()=>{if(current)setImageCapability({project,ready:false});});return()=>{current=false;};},[port,project,modelRevision]);
 const visualPort=port.modelVisuals;
 const visualRevision=useSyncExternalStore(visualPort?.subscribe??noSubscribe,visualPort?.revision??zeroRevision);
 const [visualState,setVisualState]=useState<{project:string;revision:number;modelsRevision:number;rows:readonly AiModelVisual[]}|null>(null);
 const visualRows=visualState?.project===project&&visualState.revision===visualRevision&&visualState.modelsRevision===modelRevision?visualState.rows:noVisuals;
 useEffect(()=>{
  let current=true;
  if(!project||!visualPort){setVisualState(null);return;}
  void visualPort.list(project).then(rows=>{if(current)setVisualState({project,revision:visualRevision,modelsRevision:modelRevision,rows});})
   .catch(()=>{if(current)setVisualState(null);});
  return ()=>{current=false;};
 },[visualPort,project,visualRevision,modelRevision]);
 const [confirmedModelRevision,setConfirmedModelRevision]=useState(-1);
 const active=useRef<AbortController|null>(null);
 const activeStop=useRef<AbortController|null>(null);
 const live=useRef(false),generation=useRef(0),historyGeneration=useRef(0);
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
   if(current){setProjects(p);setProject(old=>p.some(x=>x.projectId===old)?old:p.some(x=>x.projectId===work.preferredChatProject())?work.preferredChatProject():p[0]?.projectId??'');setProjectStatus('ready');}
  })().catch(()=>{if(current){setProjects([]);setProject('');setProjectStatus('error');}});
  return()=>{current=false;live.current=false;active.current?.abort();};
 },[port]);
 useEffect(()=>{
  let current=true;generation.current++;
  active.current?.abort();setIds([]);setSelectionScope(undefined);setDataId(null);setSession('');setHistoryState(null);setProfiles([]);setProfile('');setModelStatus('loading');setPending(null);setNotice('');setHistoryReceipt(null);
  if(!project){setLoading(false);return()=>{current=false;};}
  work.rememberChatProject(project);
  setLoading(true);
  void Promise.all([port.list(project),port.models(project)]).then(([list,models])=>{
   if(!current)return;
   const selected=work.selection(project,list.projectDataId,list.sessionIds,models.map(m=>m.id),list.selectionScope);
   setSelectionScope(list.selectionScope);setDataId(list.projectDataId);setIds(list.sessionIds);setSession(selected.sessionId);setProfiles(models);setProfile(list.projectDataId&&selected.sessionId?selectSessionModel(work.sessionPreferences.model(list.selectionScope,project,list.projectDataId,selected.sessionId)??selected.profileId,models.map(m=>m.id)):selected.profileId);setConfirmedModelRevision(modelRevision);setModelStatus('ready');
  }).catch(()=>{if(current){setModelStatus('error');setNotice('当前项目的 AI 服务不可用或未授权。');}}).finally(()=>{if(current)setLoading(false);});
  return()=>{current=false;};
 },[port,project]);
 useEffect(()=>{
  let current=true;historyGeneration.current++;setHistoryState(null);setPending(null);setHistoryReceipt(null);
  if(!project||!dataId||!session){setHistoryLoading(false);return()=>{current=false;};}
  const ref={projectId:project,projectDataId:dataId,sessionId:session};
  setHistoryLoading(true);
  void readHistory(port,ref).then(m=>{if(current){setHistoryState({key:JSON.stringify(ref),history:m});setHistoryReceipt(JSON.stringify(ref));setNotice('');}}).catch(()=>{if(current)setNotice('无法确认会话历史，已暂停发送，请重试读取历史。');}).finally(()=>{if(current)setHistoryLoading(false);});
  return()=>{current=false;};
 },[port,project,dataId,session,historyRetry]);
 useEffect(()=>{
  if(!project||loading||modelRevision===confirmedModelRevision)return;
  let current=true;setModelStatus('loading');
  void port.models(project).then(models=>{
   if(!current)return;
   setProfiles(models);setProfile(old=>models.some(p=>p.id===old)?old:'');setConfirmedModelRevision(modelRevision);setModelStatus('ready');
  }).catch(()=>{if(current){setProfiles([]);setProfile('');setModelStatus('error');setNotice('模型列表未确认，已暂停发送。');}});
  return()=>{current=false;};
 },[port,project,modelRevision,loading,confirmedModelRevision]);
 const locked=busy||loading||historyLoading||work.isBusy();
 function ref():AiConversation|null{return project&&dataId&&session?{projectId:project,projectDataId:dataId,sessionId:session}:null;}
 const conversation=ref();
 const conversationKey=conversation?JSON.stringify(conversation):'';
 const history=historyState?.key===conversationKey?historyState.history:emptyHistory;
 const visiblePending=pending?.key===conversationKey?pending.turn:null;
 const rows=buildConversationRows(history,visiblePending);
 const historyConfirmed=conversation!==null&&historyReceipt===conversationKey&&historyState?.key===conversationKey;
 const draft=conversation?work.message(conversation):'';
 const inputLimits=profiles.find(p=>p.id===profile)?.inputLimits??AI_DEFAULT_INPUT_LIMITS;
 const images=conversation?work.imageDraft(conversation):[];
 const imageMode=imageCapability?.project===project&&imageCapability.ready;
 const imagesAllowed=!!imageMode&&modelStatus==='ready'&&confirmedModelRevision===modelRevision&&profiles.some(p=>p.id===profile&&p.supportsImages===true);
 const historicalImages=history.turns.some(t=>!!t.user?.images?.length);
 async function addImages(files:readonly File[]){
  const r=ref();if(!r||locked||!imagesAllowed)return;
  const finish=work.begin();if(!finish)return;
  const key=JSON.stringify(r),original=work.imageDraft(r);
  try{const next=await readDraftImages(files,original);if(!live.current||scope.current.project!==r.projectId||scope.current.session!==r.sessionId)return;
   if(!work.setImageDraft(r,next))throw Error('图片草稿总容量已达上限');setImageNotice(null);
  }catch(e){if(live.current)setImageNotice({key,text:e instanceof Error?e.message:'无法读取图片'});}finally{finish();}
 }
 const contextHistory=history.turns.flatMap(turn=>[
  ...(turn.user?[{role:'user' as const,content:turn.user.content}]:[]),
  ...(turn.assistant?[{role:'assistant' as const,content:turn.assistant.content}]:[])
 ]);
 const sessionUsage=historyConfirmed?summarizeSessionUsage(history):null;
 let contextPreview=null,contextPreviewError=false;
 if(historyConfirmed){
  try{contextPreview=selectAiContext(contextHistory,draft.trim(),inputLimits.context).preview;}
  catch{contextPreviewError=true;}
 }
 const titleKey=JSON.stringify([project,dataId,ids,titleRetry]);
 const titleRows=titleState?.key===titleKey?titleState.rows:[];
 const titleLoading=!!dataId&&ids.length>0&&(titleState?.key!==titleKey||titleState.loading);
 const titleLegacy=titleState?.key===titleKey&&titleState.legacy;
 useEffect(()=>{
  let current=true;
  if(!project||!dataId||!ids.length||!port.sessionTitles){setTitleState({key:titleKey,rows:[],loading:false,legacy:!port.sessionTitles});return;}
  setTitleState({key:titleKey,rows:[],loading:true,legacy:false});
  void(async()=>{
   const rows:SessionTitleView[]=[];
   // Read selected page first, then bounded sequential pages. Never enumerate chat contents.
   const ordered=[...(ids.includes(session)?[session]:[]),...ids.filter(id=>id!==session)];
   for(let i=0;i<ordered.length;i+=8){
    if(!current)return;const page=ordered.slice(i,i+8);
    let values:readonly SessionTitleView[]|null;
    try{values=await port.sessionTitles!.list(project,dataId,page);}
    catch{values=page.map(sessionId=>({sessionId,status:'unconfirmed'} as const));}
    if(!current)return;
    if(values===null){setTitleState({key:titleKey,rows:[],loading:false,legacy:true});return;}
    rows.push(...values);setTitleState({key:titleKey,rows:[...rows],loading:i+8<ordered.length,legacy:false});
   }
  })();
  return()=>{current=false;};
 },[port,titleKey]);
 useEffect(()=>{
  if(historyConfirmed&&dataId&&session&&ids.includes(session)){
   if(work.sessionPreferences.model(selectionScope,project,dataId,session)===undefined)work.sessionPreferences.setModel(selectionScope,project,dataId,session,profile);
   work.sessionPreferences.visit(selectionScope,project,dataId,session,ids);
   setRecentRevision(v=>v+1);
  }
 },[historyConfirmed,conversationKey,selectionScope]);
 const recent= dataId?work.sessionPreferences.recent(selectionScope,project,dataId,ids):[];
 void recentRevision;
 function chooseSession(id:string){
  if(locked||!dataId||!ids.includes(id)&&id!=='')return;
  const saved=work.sessionPreferences.model(selectionScope,project,dataId,id);
  const chosen=selectSessionModel(saved??profile,profiles.map(m=>m.id));
  setSession(id);setProfile(chosen);work.rememberSelection(project,dataId,id,chosen,selectionScope);
 }
 function chooseModel(id:string){
  if(locked||modelStatus!=='ready'||confirmedModelRevision!==modelRevision||id!==''&&!profiles.some(m=>m.id===id))return;
  setProfile(id);work.rememberSelection(project,dataId,session,id,selectionScope);
  if(dataId&&session)work.sessionPreferences.setModel(selectionScope,project,dataId,session,id);
 }
 async function renameTitle(title:string):Promise<boolean>{
  const r=ref(),row=titleRows.find(t=>t.sessionId===session);
  if(locked||!r||!port.sessionTitles||row?.status!=='ready'||row.revision>=64)return false;
  const finish=work.begin();if(!finish)return false;
  const g=generation.current;
  try{
   const result=await port.sessionTitles.rename(r,{expectedRevision:row.revision,expectedHead:row.head,mutationId:crypto.randomUUID(),title});
   if(!live.current||generation.current!==g||scope.current.project!==r.projectId||scope.current.session!==r.sessionId)return false;
   setTitleRetry(v=>v+1);
   if(result.status==='committed'||result.status==='duplicate')return true;
   setNotice(result.status==='limit'?'标题修改次数达到上限。':'标题未确认，请核对后再修改。');return false;
  }finally{finish();}
 }
 function setDraft(value:string){const r=ref();if(r)work.setMessage(r,value);}
 async function create(){
  if(locked||!project)return;
  const finish=work.begin();if(!finish)return;
  const g=generation.current;setLoading(true);setNotice('');
  try{
   const r=await port.create(project);
   if(!live.current||generation.current!==g)return;
   work.rememberSelection(project,r.projectDataId,r.sessionId,profile,selectionScope);
   work.sessionPreferences.setModel(selectionScope,project,r.projectDataId,r.sessionId,profile);
   setDataId(r.projectDataId);setIds(old=>[...new Set([...old,r.sessionId])]);setSession(r.sessionId);setHistoryState(null);setPending(null);
  }catch{if(live.current&&generation.current===g)setNotice('新建会话未确认，请重新打开面板核对。');}
  finally{finish();if(live.current&&generation.current===g)setLoading(false);}
 }
 async function send(){
  const r=ref(),original=r?work.message(r):'',content=original.trim();
  if(!r||(!content&&!images.length)||(images.length>0&&!imagesAllowed)||(historicalImages&&!imagesAllowed)||!draftFitsAiInput(original,inputLimits)||!profile||(modelStatus!=='ready'||confirmedModelRevision!==modelRevision)||locked||!historyConfirmed||active.current)return;
  const finish=work.begin();if(!finish)return;
  const controller=new AbortController(),stop=new AbortController();active.current=controller;activeStop.current=stop;
  const h=historyGeneration.current,key=JSON.stringify(r),selected=profiles.find(p=>p.id===profile);
  const originalImages=work.imageDraft(r);
  const initial:PendingConversationTurn={baseRevision:history.revision,content,...(originalImages.length?{draftImages:originalImages}:{}),userCommitted:false,partial:'',phase:'streaming',...(selected?{selectedModel:{profileId:selected.id,label:selected.label,wireModel:selected.model}}:{})};
  setBusy(true);setHistoryReceipt(null);setPending({key,turn:initial});setFollowSignal(v=>v+1);setNotice('');
  const updatePending=(fn:(turn:PendingConversationTurn)=>PendingConversationTurn)=>setPending(old=>old?.key===key?{key,turn:fn(old.turn)}:old);
  const same=()=>live.current&&historyGeneration.current===h&&scope.current.project===r.projectId&&scope.current.session===r.sessionId;
  try{
   const transport=port.turns??port;
   const onEvent:Parameters<AiClientPort['send']>[3]=event=>{
    if(event.type==='user-committed'){work.commitMessage(r,original);work.commitImages(r,originalImages);}
    if(!same())return;
    if(event.type==='accepted')updatePending(t=>({...t,requestId:event.requestId}));
    if(event.type==='user-committed')updatePending(t=>({...t,userCommitted:true}));
    if(event.type==='delta')updatePending(t=>({...t,partial:t.partial+event.text}));
   };
   const result=(originalImages.length||historicalImages)&&imageMode&&port.imageTurns?await port.imageTurns.send(r,profile,content,originalImages,onEvent,controller.signal,stop.signal):await transport.send(r,profile,content,onEvent,controller.signal,stop.signal);
   if(!same())return;
   try{
    const confirmed=await readHistory(port,r);
    if(same()){setHistoryState({key,history:confirmed});setPending(null);setHistoryReceipt(key);}
   }catch{if(same()){updatePending(t=>({...t,phase:'unconfirmed'}));setNotice('历史记录未确认，已暂停发送，请重试读取历史。');}return;}
   if(same())setNotice(result.status==='completed'?'':result.status==='cancelled'?'已停止生成；历史已重新核对。':result.code==='image-context-limit'?'历史图片超过模型请求预算，请新建会话继续。':result.code==='capability'?'当前模型不支持图片输入。':(imageCodecNotice(result.code)??'本次生成未完成，已重新核对历史。'));
  }catch{if(same()){updatePending(t=>({...t,phase:'unconfirmed'}));setNotice('通信异常，已暂停发送，请重试读取历史后核对。');}}
  finally{finish();if(active.current===controller){active.current=null;activeStop.current=null;}if(same())setBusy(false);}
 }
 return <section className="ws-ai-chat" aria-label="AI 对话">
  <header className="ws-ai-chat__header"><h2>AI 对话</h2><ChatActionButton icon="settings" label="设置" hint="AI 对话设置 · 模型与服务商" aria-haspopup="dialog" disabled={!openSettings} onClick={openSettings}/></header>
  <nav className="ws-ai-chat__navigation" aria-label="项目与会话导航">
  <div className="ws-ai-chat__scope">
   <ProjectPicker key={project} projects={projects} value={project} disabled={locked} onChange={id=>{if(!locked&&(id===''||projects.some(p=>p.projectId===id))){setDataId(null);setIds([]);setSession('');setProfiles([]);setProfile('');setHistoryReceipt(null);setProject(id);}}} placeholder={projectStatus==='loading'?'正在读取授权项目…':projectStatus==='error'?'授权列表不可用':projects.length===0?'暂无已授权项目':'选择项目'}/>
  </div>
   <div className="ws-ai-chat__sessions"><SessionPicker key={JSON.stringify([project,dataId])} ids={ids} titles={titleRows} recent={recent} value={session} disabled={locked||!project} onChange={chooseSession} loading={titleLoading}/><ChatActionButton icon="plus" label="新建会话" legacyText="＋ 新建" hint="在当前项目中创建新会话" disabled={locked||!project} onClick={()=>void create()}/><SessionRename key={'rename:'+conversationKey} row={titleRows.find(t=>t.sessionId===session)} disabled={locked||titleLegacy} onRename={renameTitle}/></div>
  </nav>
  {projectStatus==='error'&&<p className="ws-ai-chat__notice" role="status">无法确认 AI 项目授权列表，请检查 Host 配置后重新打开面板。</p>}
  {projectStatus==='unavailable'&&<p className="ws-ai-chat__notice" role="status">当前 Host 未启用普通 AI。请打开设置查看启动说明。</p>}
  {projectStatus==='ready'&&projects.length===0&&<p className="ws-ai-chat__notice" role="status">暂无已授权的 AI 项目。请在本机启动配置中明确选择项目后重启 Host。</p>}
  {projectStatus==='ready'&&projects.length>0&&modelStatus==='ready'&&profiles.length===0&&<p className="ws-ai-chat__notice" role="status">暂无生效模型。请打开设置完成模型配置。</p>}
  {modelStatus==='ready'&&profiles.length>0&&!profile&&<p role="status">请选择可用模型；之前的模型可能已停用或移除。</p>}
  {work.hasDrafts()&&<div className="ws-ai-chat__actions"><span>有未提交草稿 · 当前页面内保留</span><button type="button" disabled={locked} onClick={()=>{if(window.confirm('放弃所有未发送消息和未提交供应商草稿？已确认会话、已批准配置及密钥不会删除。'))work.discardDrafts();}}>放弃全部草稿</button></div>}
  {work.isBusy()&&!busy&&<p role="status">AI 操作尚未结束，暂不能发起新操作或停用插件。</p>}

   {titleLegacy&&<span className="ws-ai-chat__notice">当前 Host 不支持会话标题。</span>}
   {!titleLoading&&titleRows.some(t=>t.status==='unconfirmed')&&<div className="ws-ai-chat__actions"><span>部分会话标题未确认</span><button type="button" disabled={locked} onClick={()=>setTitleRetry(v=>v+1)}>重读标题</button></div>}
   {conversation&&!historyConfirmed&&!locked&&<div className="ws-ai-chat__actions"><span role="status">历史未确认 · 暂停发送</span><button type="button" onClick={()=>setHistoryRetry(v=>v+1)}>重试读取历史</button></div>}
   <ConversationHistory key={'history:'+conversationKey} rows={rows} visuals={visualRows} readImages={conversation&&imageMode&&port.imageTurns?revision=>port.imageTurns!.readImages(conversation,revision):undefined} followSignal={followSignal} empty={loading||historyLoading?'正在读取会话…':session?'开始与 AI 对话':'请新建或选择项目会话'}/>
  <SessionUsageFooter hasSession={!!conversation} historyLoading={historyLoading} historyConfirmed={historyConfirmed} summary={sessionUsage} preview={contextPreview} previewError={contextPreviewError}/>
  {notice&&<p className="ws-ai-chat__notice" role="status">{notice}</p>}
   <ChatComposer key={'composer:'+conversationKey} draft={draft} inputLimits={inputLimits} images={images} imagesAllowed={imagesAllowed} imageNotice={(images.length||historicalImages)&&!imagesAllowed?'当前模型或 Host 不支持图片输入；图片草稿仍保留。':imageNotice?.key===conversationKey?imageNotice.text:undefined} onImages={port.imageTurns?files=>void addImages(files):undefined} onRemoveImage={i=>{if(conversation&&!locked)work.setImageDraft(conversation,images.filter((_,j)=>i!==j));}} modelPicker={<ModelPicker profiles={profiles} value={profile} disabled={locked||modelStatus!=='ready'||confirmedModelRevision!==modelRevision} onChange={chooseModel}/>} inputDisabled={locked||!session} sendDisabled={(historicalImages&&!imagesAllowed)||locked||modelStatus!=='ready'||confirmedModelRevision!==modelRevision||!session||!profile||!historyConfirmed} busy={busy} historyUnconfirmed={!!conversation&&!historyConfirmed&&!locked} onDraft={setDraft} onSend={()=>void send()} onStop={()=>port.explicitStop?activeStop.current?.abort():active.current?.abort()}/>
 </section>;
}
