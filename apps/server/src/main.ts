/**
 * localhost 服务启动入口（S9-B / G1 / UX-00 / UX-02B-03）。
 *
 * 三种互斥模式：
 *   Legacy：`node apps/server/src/main.ts <项目根目录> [端口]`
 *   Multi ：`node apps/server/src/main.ts --workspace <workspace.json> [端口]`
 *   托管   ：`node apps/server/src/main.ts --workspace-store <dir> [端口]`
 *
 * 项目根 / 工作区配置只能由启动参数（可信配置）给出；服务不接受请求里指定的目录。
 * 托管模式下运行期添加项目也**不接受**请求路径：目录只能由 Host 内部的本机
 * 选择器（Windows 系统对话框 / 交互式终端）给出，浏览器只发起意图。
 *
 * 参数解析本身在 `startup-args.ts`：那是纯函数，可被测试直接 import；
 * 本文件只负责「解析 → 建服务 → 打日志 → 信号关闭」。
 */
import { resolve } from 'node:path';
import {createDiagnosticRecorder,observeHostStart,observeHostStop} from '../../../packages/observability/index.ts';
import agnesManifest from '../../../plugins/agnes-adapter/manifest.json' with {type:'json'};
import { createShellServer } from './server.ts';
import {approvePersonalInTerminal} from './ai-terminal-approval.ts';
import {readAiStartup} from './ai-startup.ts';
import {createTerminalHostStartup} from './terminal-startup.ts';
import {isDevelopmentStore} from './store/store-kind.ts';
import { StartupArgsError, parseStartup, type StartupArgs } from './startup-args.ts';

let args: StartupArgs;
try {
  args = parseStartup(process.argv.slice(2), process.env);
} catch (err) {
  // 参数错误一律 exit 2：既区分「参数写错」与「没给目标」，也不把堆栈刷给用户
  const message =
    err instanceof StartupArgsError
      ? err.message
      : `启动参数解析失败: ${(err as Error).message}`;
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

// Process-owned diagnostic buffer; never receives arbitrary browser payloads.
const diagnostics=createDiagnosticRecorder([agnesManifest.id]);
const projectAuthorization = args.mode==='managed'&&args.projectAuthorization===true&&isDevelopmentStore(args.storeDir);
if(args.mode==='managed'&&args.projectAuthorization===true&&!projectAuthorization){
  process.stderr.write('[ai] project authorization disabled: development managed Store required\n');
}
let createLocalExtension:ReturnType<typeof readAiStartup>;
try{
  if(args.mode==='managed')createLocalExtension=readAiStartup(process.env.WS_AI_HOST_CONFIG,process.platform,undefined,resolve(args.storeDir),true,args.aiApprovalMode??'strict',args.aiApprovalMode!==undefined&&process.connected?approvePersonalInTerminal:undefined,diagnostics.logger,projectAuthorization);
}catch{
  process.stderr.write('[extension] AI startup configuration unavailable; base workspace remains enabled\n');
}
let terminalStartup: ReturnType<typeof createTerminalHostStartup> | undefined;
if (args.mode === 'managed' && args.terminal) {
  try { terminalStartup = createTerminalHostStartup({ terminalOrigin: args.terminal.origin, storeDir: resolve(args.storeDir) }); }
  catch { process.stderr.write('[terminal] startup configuration unavailable; terminal remains disabled\n'); }
}
type HostOptions = Parameters<typeof createShellServer>[0];
let extensionOptions: Partial<Pick<HostOptions,'createLocalExtension'|'localExtensionFactories'|'terminalGuard'>> = {};
if (args.mode === 'managed' && terminalStartup) {
  extensionOptions = {
    localExtensionFactories: [
      ...(createLocalExtension ? [{namespace:'ai', create:createLocalExtension}] : []),
      terminalStartup.factory
    ],
    terminalGuard: terminalStartup.guard
  };
} else if (createLocalExtension) {
  extensionOptions = { createLocalExtension };
}
const server = await observeHostStart(diagnostics.logger,async()=>
  args.mode === 'managed'
    ? createShellServer({ managedStore: { dir: resolve(args.storeDir), ...(projectAuthorization?{enableOwnedReadAuthority:true}:{}) }, port: args.port, diagnosticLogger:diagnostics.logger, diagnosticRecorder:diagnostics, ...extensionOptions })
    : args.mode === 'multi'
      ? createShellServer({ workspacePath: resolve(args.workspacePath), port: args.port, diagnosticLogger:diagnostics.logger })
      : createShellServer({ rootDir: resolve(args.rootDir), port: args.port, diagnosticLogger:diagnostics.logger }));

// Multi 日志不打印任何项目根，避免把本机路径写进可分享的运行日志
process.stdout.write(
  args.mode === 'managed'
    ? `[g1] live api  ${server.url}  mode=multi  store=${args.storeDir}\n` +
        `[g1] 本进程仅提供 Host API；请使用 Shell 启动器实际报告的浏览器地址（/api 代理须指向本服务）\n` +
        `[g1] 添加项目会弹出本机目录选择器；目录永远不会经由网页传入\n`
    : args.mode === 'multi'
      ? `[g1] live api  ${server.url}  mode=multi  workspace=${args.workspacePath}\n` +
          `[g1] 本进程仅提供 Host API；请使用 Shell 启动器实际报告的浏览器地址（/api 代理须指向本服务）\n`
      : `[s9b] live api  ${server.url}  root=${server.rootDir}  actor=${server.actorId}\n` +
          `[s9b] 本进程仅提供 Host API；请使用 Shell 启动器实际报告的浏览器地址（/api 代理须指向本服务）\n`,
);

let shuttingDown = false;
const shutdown = async (signal: string): Promise<void> => {
  if (shuttingDown) return;
  shuttingDown = true;
  process.stdout.write(`[s9b] ${signal} 收到，正在关闭...\n`);
  await observeHostStop(diagnostics.logger,()=>server.close());
  process.exit(0);
};
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
