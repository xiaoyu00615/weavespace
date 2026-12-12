import {useEffect,useState} from 'react';
import type {SidePanelCapability,SettingsPageCapability} from '../../packages/contracts/types.ts';
import type {AiClientPort} from '../../packages/contracts/ai-client.ts';
import type {PluginModule} from '../../packages/plugin-runtime/index.ts';
import {ChatPanel} from './panels/chat-panel.tsx';
import {ProviderSettingsPage} from './panels/provider-settings-page.tsx';
import {AiSettingsPage} from './panels/settings-page.tsx';
import {createAiWorkState,type AiWorkState} from './work-state.ts';

function Settings({port,work}:{port:AiClientPort;work:AiWorkState}){
 const [legacy,setLegacy]=useState<boolean|null>(port.providerSettings?.supported?null:!port.providerSettings);
 useEffect(()=>{
  let live=true;
  if(!port.providerSettings?.supported){setLegacy(!port.providerSettings);return;}
  void port.providerSettings.supported().then(ok=>{if(live)setLegacy(!ok);}).catch(()=>{if(live)setLegacy(false);});
  return()=>{live=false;};
 },[port]);
 if(legacy===null)return <p role="status">正在确认设置接口…</p>;
 return !legacy&&port.providerSettings?<ProviderSettingsPage port={port.providerSettings} work={work}/>:<AiSettingsPage port={port} work={work}/>;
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
 const panel:SidePanelCapability={id:'ai-chat',title:'AI 对话',order:10,apiVersion:1,render:input=> <ChatPanel port={port} work={work} openSettings={input.openSettings}/>};
 const settings:SettingsPageCapability={apiVersion:1,panelId:panel.id,render:()=> <Settings port={port} work={work}/>};
 return {capabilities:{'workspace.side-panel':panel,'workspace.settings-page':settings},canDeactivate:work.canDeactivate,deactivate:()=>{work.resetClean();}};
}
