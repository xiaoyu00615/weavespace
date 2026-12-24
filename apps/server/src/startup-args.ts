/**
 * Host 启动参数解析（S11-UX-00 / UX-02B-03）。
 *
 * 为什么单独成模块：`main.ts` 顶层会真正建监听，无法被测试 import；
 * 参数规则又必须能在 Node 里直接覆盖（沙箱禁止 spawn 子进程）。
 * 这里只做**纯字符串解析**：不读文件系统、不建服务、不写日志。
 *
 * 三种模式互斥：
 *   Legacy ：`<项目根目录> [端口]`
 *   Multi  ：`--workspace <workspace.json> [端口]`（也接受 `--workspace=<file>`）
 *   托管   ：`--workspace-store <dir> [端口]`（也接受 `--workspace-store=<dir>`）
 *
 * 托管模式是唯一具备"运行期添加项目"能力的模式：项目集合来自存储目录，
 * 目录只能由 Host 内部的本机选择器给出（ADR-021）。静态模式的变更端点一律 501。
 *
 * 位置参数的身份由**是否像端口（全数字）**判断，而不是看它在第几位：
 * Multi 下唯一的位置参数只能是端口，不是全数字就说明用户同时给了项目根，
 * 必须按模式冲突拒绝——否则会被当成端口传进 `listen()`，在 `validatePort` 处崩溃。
 * 数字但越界（如 `65536`）仍按端口处理，交给 `resolvePort` 报"端口非法"，
 * 以免真正的错误原因被"模式冲突"掩盖。
 *
 * 位置参数的数量是硬边界：Legacy 最多两个（`<项目根> [端口]`），多出的第三个及之后
 * 一律拒绝（`ERR_STARTUP_UNEXPECTED_POSITIONAL`）。静默忽略会让拼错的命令
 * "看起来启动成功"，与实际意图不符。
 */

import {parseLoopbackOrigin} from '../../../packages/contracts/terminal-origin.ts';

/** 端口默认值；`WS_PORT` 环境变量可覆盖，命令行显式端口优先级最高。 */
export const DEFAULT_PORT = 5177;

export const USAGE =
  '用法:\n' +
  '  node apps/server/src/main.ts <项目根目录> [端口]                    （Legacy 单项目）\n' +
  '  node apps/server/src/main.ts --workspace <workspace.json> [端口]    （Multi 多项目，静态）\n' +
  '  node apps/server/src/main.ts --workspace-store <dir> [端口]         （Multi 多项目，可运行期添加）\n' +
  '  node apps/server/src/main.ts --workspace-store <dir> --project-authorization\n' +
  '                                                                      （development Store 专用：开放 AI 项目授权管理）\n';

/** 启动参数错误码：测试断言错误码，不依赖中文文案。 */
export type StartupArgsErrorCode =
  | 'ERR_STARTUP_NO_TARGET'
  | 'ERR_STARTUP_WORKSPACE_MISSING_VALUE'
  | 'ERR_STARTUP_WORKSPACE_STORE_MISSING_VALUE'
  | 'ERR_STARTUP_MODE_CONFLICT'
  | 'ERR_STARTUP_UNKNOWN_OPTION'
  | 'ERR_STARTUP_INVALID_PORT'
  | 'ERR_STARTUP_UNEXPECTED_POSITIONAL'
  | 'ERR_STARTUP_INVALID_TERMINAL';

export class StartupArgsError extends Error {
  readonly code: StartupArgsErrorCode;

  constructor(code: StartupArgsErrorCode, message: string) {
    super(message);
    this.name = 'StartupArgsError';
    this.code = code;
  }
}

/**
 * 解析结果用可判别联合表达：`mode` 决定哪个目标字段存在。
 * 这样调用方拿 `rootDir` / `workspacePath` 时不需要强制类型转换。
 */
export type StartupArgs =
  | {
      readonly mode: 'legacy';
      readonly rootDir: string;
      readonly port: number;
    }
  | {
      readonly mode: 'multi';
      readonly workspacePath: string;
      readonly port: number;
    }
  | {
      /** 托管：存储目录（配置 v2 + 墓碑日志 + 锁）。 */
      readonly mode: 'managed';
      readonly storeDir: string;
      readonly port: number;
      readonly aiApprovalMode?: 'strict'|'personal'|'auto';
      /** Explicit development-only opt-in for AUTH-03 project authorization management. */
      readonly projectAuthorization?: true;
      /** Trusted terminal UI origin; present only with explicit --terminal. */
      readonly terminal?: Readonly<{origin: string}>;
    };

/** 只声明用到的环境变量，避免把整个 `process.env` 当输入。 */
export interface StartupEnv {
  readonly WS_PORT?: string | undefined;
}

const PORT_PATTERN = /^\d{1,5}$/;

function resolvePort(raw: string | undefined, env: StartupEnv): number {
  const value = raw ?? env.WS_PORT ?? String(DEFAULT_PORT);
  if (!PORT_PATTERN.test(value)) {
    throw new StartupArgsError('ERR_STARTUP_INVALID_PORT', `端口必须是 0-65535 的整数，收到: ${JSON.stringify(value)}`);
  }
  const port = Number(value);
  if (port > 65535) {
    throw new StartupArgsError('ERR_STARTUP_INVALID_PORT', `端口必须是 0-65535 的整数，收到: ${JSON.stringify(value)}`);
  }
  return port;
}

/**
 * 位置参数是否「看起来是端口」——只看是否全数字，**不判范围**。
 *
 * 范围非法（如 `65536`）必须留给 `resolvePort` 报"端口非法"，
 * 否则会被误判成"用户同时给了项目根"而报成模式冲突，掩盖真正的原因。
 */
function looksLikePortNumber(value: string | undefined): boolean {
  if (value === undefined) return false;
  return /^\d+$/.test(value);
}

/**
 * 解析启动参数。**纯函数**：同一组 argv/env 永远得到同一结果。
 *
 * @throws {StartupArgsError} 参数非法时抛出，调用方负责打印文案并 `exit 2`。
 */
export function parseStartup(argv: readonly string[], env: StartupEnv = {}): StartupArgs {
  const positional: string[] = [];
  /** `--workspace` 的值（用于识别重复指定）；出现即代表静态 Multi。 */
  const workspaceValues: string[] = [];
  /** `--workspace-store` 的值；出现即代表托管 Multi。 */
  const storeValues: string[] = [];
  let workspaceFlagSeen = false;
  let storeFlagSeen = false;
  let missingWorkspaceValue = false;
  let missingStoreValue = false;
  let aiApprovalMode:'strict'|'personal'|'auto'|undefined;
  let projectAuthorization = false;
  let terminalFlag = false;
  let terminalOriginRaw: string | undefined;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--project-authorization') {
      if (projectAuthorization) {
        throw new StartupArgsError('ERR_STARTUP_UNKNOWN_OPTION', '--project-authorization 只能指定一次');
      }
      projectAuthorization = true;
      continue;
    }
    if (arg === '--terminal') {
      if (terminalFlag) throw new StartupArgsError('ERR_STARTUP_INVALID_TERMINAL', '--terminal 只能指定一次');
      terminalFlag = true;
      continue;
    }
    if (arg === '--terminal-origin') {
      if (terminalOriginRaw !== undefined) throw new StartupArgsError('ERR_STARTUP_INVALID_TERMINAL', '--terminal-origin 只能指定一次');
      const next = argv[i + 1];
      i += 1;
      if (next === undefined || next.trim() === '' || next.startsWith('--')) {
        throw new StartupArgsError('ERR_STARTUP_INVALID_TERMINAL', '--terminal-origin 需要一个精确的回环来源地址');
      }
      terminalOriginRaw = next;
      continue;
    }
    if(arg==='--ai-approval'){
      const mode=argv[++i];
      if(aiApprovalMode!==undefined||(mode!=='strict'&&mode!=='personal'&&mode!=='auto'))throw new StartupArgsError('ERR_STARTUP_UNKNOWN_OPTION','Invalid or duplicate AI approval mode');
      aiApprovalMode=mode;continue;
    }
    if (arg === '--workspace') {
      workspaceFlagSeen = true;
      const next = argv[i + 1];
      i += 1;
      // 缺值、空值、或下一个又是选项 → 一律按缺值拒绝（fail closed，不猜用户意图）
      if (next === undefined || next.trim() === '' || next.startsWith('--')) {
        missingWorkspaceValue = true;
        continue;
      }
      workspaceValues.push(next);
      continue;
    }
    if (arg.startsWith('--workspace=')) {
      workspaceFlagSeen = true;
      const value = arg.slice('--workspace='.length);
      if (value.trim() === '') {
        missingWorkspaceValue = true;
        continue;
      }
      workspaceValues.push(value);
      continue;
    }
    if (arg === '--workspace-store') {
      storeFlagSeen = true;
      const next = argv[i + 1];
      i += 1;
      if (next === undefined || next.trim() === '' || next.startsWith('--')) {
        missingStoreValue = true;
        continue;
      }
      storeValues.push(next);
      continue;
    }
    if (arg.startsWith('--workspace-store=')) {
      storeFlagSeen = true;
      const value = arg.slice('--workspace-store='.length);
      if (value.trim() === '') {
        missingStoreValue = true;
        continue;
      }
      storeValues.push(value);
      continue;
    }
    if (arg.startsWith('--')) {
      // 拼错的选项不能被当成项目根或端口（否则会在更深的地方以难懂的方式失败）
      throw new StartupArgsError('ERR_STARTUP_UNKNOWN_OPTION', `未知选项: ${arg}\n${USAGE}`);
    }
    positional.push(arg);
  }

  if (missingWorkspaceValue) {
    throw new StartupArgsError('ERR_STARTUP_WORKSPACE_MISSING_VALUE', '--workspace 需要一个工作区配置文件路径');
  }
  if (missingStoreValue) {
    throw new StartupArgsError(
      'ERR_STARTUP_WORKSPACE_STORE_MISSING_VALUE',
      '--workspace-store 需要一个存储目录路径',
    );
  }
  if (workspaceValues.length > 1) {
    // 重复指定不取最后一个：两个候选工区意味着调用方意图不明
    throw new StartupArgsError(
      'ERR_STARTUP_MODE_CONFLICT',
      `--workspace 只能指定一次，收到 ${workspaceValues.length} 次`,
    );
  }
  if (storeValues.length > 1) {
    throw new StartupArgsError(
      'ERR_STARTUP_MODE_CONFLICT',
      `--workspace-store 只能指定一次，收到 ${storeValues.length} 次`,
    );
  }
  if (workspaceFlagSeen && storeFlagSeen) {
    // 两套项目权威同时存在：谁说了算不明确，必须拒绝（ADR-021 §7）
    throw new StartupArgsError(
      'ERR_STARTUP_MODE_CONFLICT',
      '启动参数冲突：--workspace 与 --workspace-store 互斥（静态配置与托管存储不能同时作为项目权威）',
    );
  }

  if(aiApprovalMode!==undefined&&!storeFlagSeen)throw new StartupArgsError('ERR_STARTUP_MODE_CONFLICT','AI approval mode requires a managed Store');
  if(projectAuthorization&&!storeFlagSeen)throw new StartupArgsError('ERR_STARTUP_MODE_CONFLICT','项目授权管理需要 --workspace-store 托管模式');
  let terminalOrigin: string | undefined;
  if (terminalFlag || terminalOriginRaw !== undefined) {
    if (!terminalFlag || terminalOriginRaw === undefined) {
      throw new StartupArgsError('ERR_STARTUP_INVALID_TERMINAL', '--terminal 与 --terminal-origin 必须成对出现');
    }
    if (!storeFlagSeen || workspaceFlagSeen) {
      throw new StartupArgsError('ERR_STARTUP_INVALID_TERMINAL', '终端服务仅在 managed 模式（--workspace-store）可用');
    }
    const parsed = parseLoopbackOrigin(terminalOriginRaw);
    if (!parsed) {
      throw new StartupArgsError('ERR_STARTUP_INVALID_TERMINAL', '--terminal-origin 必须是精确的 http://127.0.0.1:<1024-65535>');
    }
    terminalOrigin = parsed.origin;
  }

  // 关键修复：`--workspace` / `--workspace-store` 一旦出现就是 Multi，**与是否有端口无关**。
  if (workspaceFlagSeen || storeFlagSeen) {
    if (positional.length > 1) {
      throw new StartupArgsError(
        'ERR_STARTUP_MODE_CONFLICT',
        '启动参数冲突：Multi 模式下位置参数只能是端口（不能同时给出项目根）',
      );
    }
    const portArg = positional[0];
    // 唯一的位置参数必须是端口；不是端口就说明用户同时给了项目根 → 模式冲突
    if (portArg !== undefined && !looksLikePortNumber(portArg)) {
      throw new StartupArgsError(
        'ERR_STARTUP_MODE_CONFLICT',
        '启动参数冲突：不能同时指定项目根与工作区配置（Legacy 与 Multi 互斥）',
      );
    }
    const port = resolvePort(portArg, env);
    if (terminalOrigin !== undefined) {
      const terminalPort = parseLoopbackOrigin(terminalOrigin)?.port;
      if (terminalPort === port) {
        throw new StartupArgsError('ERR_STARTUP_INVALID_TERMINAL', '终端来源端口不得与 Host 端口相同');
      }
    }
    return storeFlagSeen
      ? { mode: 'managed', storeDir: storeValues[0], port, ...(aiApprovalMode?{aiApprovalMode}:{}), ...(projectAuthorization?{projectAuthorization:true as const}:{}), ...(terminalOrigin?{terminal:{origin:terminalOrigin}}:{}) }
      : { mode: 'multi', workspacePath: workspaceValues[0], port };
  }

  const rootDir = positional[0];
  if ((rootDir ?? '').trim() === '') {
    // 与 main.ts 既有行为一致：既没给项目根也没给 --workspace → 打印用法后 exit 2
    throw new StartupArgsError('ERR_STARTUP_NO_TARGET', USAGE.trimEnd());
  }
  // Legacy 只有 `<项目根> [端口]` 两个位置参数。第三个及之后一律拒绝：
  // 静默忽略会让"拼错命令"看起来启动成功，实际没按用户意图运行（UX-00-R1）。
  if (positional.length > 2) {
    const extra = positional.slice(2);
    throw new StartupArgsError(
      'ERR_STARTUP_UNEXPECTED_POSITIONAL',
      `Legacy 模式最多接受 <项目根目录> [端口]，多出 ${extra.length} 个位置参数: ${extra[0]}\n${USAGE}`,
    );
  }
  return { mode: 'legacy', rootDir, port: resolvePort(positional[1], env) };
}
