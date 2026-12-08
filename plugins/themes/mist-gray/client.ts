import type { WorkbenchThemeCapability } from '../../../packages/contracts/types.ts';
import type { PluginModule } from '../../../packages/plugin-runtime/index.ts';
import { MIST_GRAY_TOKENS } from './palette.ts';

export function createMistGrayClientModule():PluginModule{
  const theme:WorkbenchThemeCapability={id:'mist-gray',title:'浅雾灰',apiVersion:1,order:0,tokens:MIST_GRAY_TOKENS};
  return {capabilities:{'workspace.theme':theme}};
}
