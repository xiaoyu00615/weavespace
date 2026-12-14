import type {PluginModule} from '../../packages/plugin-runtime/index.ts';
import {createJsonViewer} from './viewer.tsx';
import {jsonTools,jsonEditCommands} from './tools/index.ts';
export function createJsonClientModule():PluginModule{
 return {capabilities:{'file.viewer':createJsonViewer(),'document.tools':jsonTools,'document.edit-commands':jsonEditCommands}};
}
