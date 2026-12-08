import type {SidePanelCapability} from '../../packages/contracts/types.ts';
import type {AiClientPort} from '../../packages/contracts/ai-client.ts';
import type {PluginModule} from '../../packages/plugin-runtime/index.ts';
import {ChatPanel} from './panels/chat-panel.tsx';
export function createAiChatClientModule(port:AiClientPort):PluginModule{
 const panel:SidePanelCapability={id:'ai-chat',title:'AI 对话',order:10,apiVersion:1,render:()=> <ChatPanel port={port}/>};
 return {capabilities:{'workspace.side-panel':panel}};
}
