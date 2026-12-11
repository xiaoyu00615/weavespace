import type {SidePanelCapability} from '../../packages/contracts/types.ts';
import type {AiClientPort} from '../../packages/contracts/ai-client.ts';
import type {PluginModule} from '../../packages/plugin-runtime/index.ts';
import {ChatPanel} from './panels/chat-panel.tsx';
import {createAiWorkState} from './work-state.ts';

export function createAiChatClientModule(port:AiClientPort):PluginModule{
 const beforeUnload=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue='';};
 let listening=false;
 const work=createAiWorkState(blocked=>{
  if(blocked===listening)return;
  listening=blocked;
  if(blocked)window.addEventListener('beforeunload',beforeUnload);
  else window.removeEventListener('beforeunload',beforeUnload);
 });
 const panel:SidePanelCapability={id:'ai-chat',title:'AI 对话',order:10,apiVersion:1,render:()=> <ChatPanel port={port} work={work}/>};
 return {capabilities:{'workspace.side-panel':panel},canDeactivate:work.canDeactivate,deactivate:()=>{work.resetClean();}};
}
