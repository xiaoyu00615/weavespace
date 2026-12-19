import {useEffect,useState} from 'react';
import type {SidePanelCapability,SettingsPageCapability} from '../../packages/contracts/types.ts';
import type {AiClientPort} from '../../packages/contracts/ai-client.ts';
import type {PluginModule} from '../../packages/plugin-runtime/index.ts';
import {WORKBENCH_PANEL_IDENTITIES,WORKBENCH_SIDE_PLACEMENTS} from '../../packages/contracts/project-workbench-regions.ts';
import {ChatPanel} from './panels/chat-panel.tsx';
import {ProviderSettingsPage} from './panels/provider-settings-page.tsx';
import {AiSettingsPage} from './panels/settings-page.tsx';
import {ProjectAuthorizationSettings} from './panels/project-authorization-settings.tsx';
import {createAiWorkState,type AiWorkState} from './work-state.ts';
import {resolveAiSettingsRoute,type AiSettingsRoute} from './settings-route.ts';

function Settings({port,work}:{port:AiClientPort;work:AiWorkState}){
 const [route,setRoute]=useState<AiSettingsRoute|null>(null);
 const [retry,setRetry]=useState(0);
 useEffect(()=>{
  let live=true;
  setRoute(null);
  void resolveAiSettingsRoute(port).then(next=>{if(live)setRoute(next);});
  return()=>{live=false;};
 },[port,retry]);
 if(route===null)return <p role="status">正在确认设置接口…</p>;
 if(route==='unavailable'||route==='unconfirmed')return <div className="ws-ai-settings" aria-label="AI 对话设置">
  <p role="status">{route==='unavailable'?'普通 AI Host 未启用或当前工作区不支持 AI。保存文档、正常关闭后，使用相同 store 运行 npm run dev:ai。首次授权才运行 npm run dev:ai:init。':'无法确认 AI 设置接口。请检查当前工作区与 Host 后重试。'}</p>
  <button type="button" onClick={()=>{setRoute(null);setRetry(n=>n+1);}}>重新检查 Host</button>
  <ProjectAuthorizationSettings read={port.projectAuthorization} manage={port.projectAuthorizationManage} edit={port.projectAuthorizationEdit}/>
 </div>;
 return <>
  <ProjectAuthorizationSettings read={port.projectAuthorization} manage={port.projectAuthorizationManage} edit={port.projectAuthorizationEdit}/>
  {route==='provider'&&port.providerSettings?<ProviderSettingsPage port={port.providerSettings} work={work}/>:<AiSettingsPage port={port} work={work}/>}
 </>;
}
export function createAiChatClientModule(port:AiClientPort):PluginModule{
 const beforeUnload=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue='';};
 let listening=false;
 const storage={getItem:(key:string)=>window.localStorage.getItem(key),setItem:(key:string,value:string)=>window.localStorage.setItem(key,value)};
 const work=createAiWorkState(blocked=>{
  if(blocked===listening)return;
  listening=blocked;
  if(blocked)window.addEventListener('beforeunload',beforeUnload);
  else window.removeEventListener('beforeunload',beforeUnload);
 },storage);
 const panel:SidePanelCapability={id:WORKBENCH_PANEL_IDENTITIES.aiChat.contributionLocalId,title:'AI 对话',order:10,apiVersion:1,placements:WORKBENCH_SIDE_PLACEMENTS,render:input=> <ChatPanel port={port} work={work} openSettings={input.openSettings}/>};
 const settings:SettingsPageCapability={apiVersion:1,panelId:panel.id,render:()=> <Settings port={port} work={work}/>};
 return {capabilities:{'workspace.side-panel':panel,'workspace.settings-page':settings},canDeactivate:work.canDeactivate,deactivate:()=>{work.resetClean();}};
}
