/**
 * 通用文本插件的客户端入口（S10-A）。
 * 提供查看器及纯文本编辑变换；不直接触碰存储、会话或保存。
 */
import type { PluginModule } from '../../packages/plugin-runtime/index.ts';
import { createPlaintextViewer } from './viewer.tsx';
import {plaintextTools,plaintextEditCommands} from './tools/index.ts';

export function createPlaintextClientModule(): PluginModule {
  return {
    capabilities: {
      'file.viewer': createPlaintextViewer(),
      'document.tools':plaintextTools,
      'document.edit-commands':plaintextEditCommands,
    },
  };
}
