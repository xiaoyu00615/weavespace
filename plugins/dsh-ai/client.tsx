import type {SidePanelCapability} from '../../packages/contracts/types.ts';
import type {AgentClientPort} from '../../packages/contracts/agent-client.ts';
import type {PluginModule} from '../../packages/plugin-runtime/index.ts';
import {AgentPanel} from './panels/agent-panel.tsx';
export function createDshAgentClientModule(port:AgentClientPort):PluginModule{
 const panel:SidePanelCapability={id:'dsh-agent',title:'DSH Agent',order:20,apiVersion:1,render:()=> <AgentPanel port={port}/>};
 return {capabilities:{'workspace.side-panel':panel}};
}
