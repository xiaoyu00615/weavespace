import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { resolve, join, relative, isAbsolute, dirname, basename } from 'node:path';
import { existsSync, realpathSync, lstatSync } from 'node:fs';

/** Resolve existing ancestors too, so a junction cannot hide an in-repo store. */
export function canonical(path) {
  const full = resolve(path);
  try {
    lstatSync(full);
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
    const parent = dirname(full);
    if (parent === full) throw Error('Cannot resolve path: ' + full);
    return join(canonical(parent), basename(full));
  }
  // An existing dangling link must fail rather than be treated as a new path.
  return realpathSync.native(full);
}
function contains(parent, child) {
  const rel = relative(parent, child);
  return rel === '' || (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + (process.platform === 'win32' ? '\\' : '/')));
}
export function externalPath(root, path) {
  const target = canonical(path);
  const repo = canonical(root);
  if (contains(repo, target) || contains(target, repo)) throw Error('Development data/config must be outside the source tree');
  return target;
}
function port(raw) {
  if (!/^\d{1,5}$/.test(raw) || Number(raw) < 1024 || Number(raw) > 65535) throw Error('Invalid development port');
  const n = Number(raw);
  if ([5177, 5178, 5179].includes(n)) throw Error('Reserved release/legacy port; choose a separate development port');
  return n;
}
export function parseDevArgs(argv, root, home = homedir()) {
  const args = [...argv];
  const command = args.shift() ?? 'all';
  if (!['all', 'host', 'shell', 'preview', 'doctor', 'ai', 'ai-host', 'ai-init', 'ai-doctor', 'store-init'].includes(command)) throw Error('Unknown development mode: ' + command);
  const bootstrap = command === 'ai' || command === 'ai-host';
  const mode = command === 'ai' ? 'all' : command === 'ai-host' ? 'host' : command;
  const flags = new Map();
  let projectAuthorization = false;
  let terminalFlag = false;
  while (args.length) {
    const k = args.shift();
    if (k === '--project-authorization') {
      if (projectAuthorization) throw Error('Duplicate option: ' + k);
      if (!bootstrap) throw Error('Project authorization is available only for dev:ai / dev:ai:host');
      projectAuthorization = true;
      continue;
    }
    if (k === '--terminal') {
      if (terminalFlag) throw Error('Duplicate option: ' + k);
      if (bootstrap || !['all', 'preview'].includes(mode)) throw Error('Terminal mode is available only for dev / dev:preview');
      terminalFlag = true;
      continue;
    }
    const v = args.shift();
    if (!['--host-port', '--shell-port', '--terminal-port', '--store', '--ai-config', '--approval-mode'].includes(k) || !v || v.startsWith('--') || flags.has(k)) throw Error('Unknown, duplicate or incomplete option: ' + k);
    flags.set(k, v);
  }
  if (flags.has('--terminal-port') && !terminalFlag) throw Error('--terminal-port requires --terminal');
  const hostPort = port(flags.get('--host-port') ?? '5197');
  const shellPort = port(flags.get('--shell-port') ?? '5198');
  if (hostPort === shellPort) throw Error('Host and Shell ports must differ');
  const terminalPort = port(flags.get('--terminal-port') ?? '5196');
  if (terminalFlag && (terminalPort === hostPort || terminalPort === shellPort)) throw Error('Host, Shell and Terminal ports must differ');
  const hash = createHash('sha256').update(canonical(root)).digest('hex').slice(0, 20);
  const store = externalPath(root, flags.get('--store') ?? join(home, '.weavespace-dev', hash, 'store'));
  const aiConfig = flags.has('--ai-config') ? externalPath(root, flags.get('--ai-config')) : undefined;
  if (existsSync(store) && !lstatSync(store).isDirectory()) throw Error('Store must be a directory');
  if (aiConfig && (bootstrap || mode === 'ai-init' || mode === 'store-init')) throw Error('Bootstrap and explicit AI config cannot be combined');
  if (aiConfig && ['shell','preview'].includes(mode)) throw Error('AI config belongs to the Host only');
  const approvalMode=flags.get('--approval-mode')??'strict';
  if(!['strict','personal'].includes(approvalMode))throw Error('AI approval mode must be strict or personal');
  if(flags.has('--approval-mode')&&!bootstrap)throw Error('AI approval mode is available only for dev:ai / dev:ai:host');
  return { mode, hostPort, shellPort, terminalEnabled: terminalFlag, terminalPort, store, aiConfig, bootstrap, approvalMode, approvalModeExplicit:flags.has('--approval-mode'), projectAuthorization, explicitStore: flags.has('--store') };
}
export function childEnv(env, hostPort, aiConfig, extra) {
  const result = { ...env };
  // Do not inherit another instance's startup settings (terminal origins included).
  const reserved = new Set(['WS_AI_HOST_CONFIG','NODE_OPTIONS','WS_PORT','WS_API_TARGET','WS_TERMINAL_ORIGIN','WS_SHELL_ORIGIN']);
  for (const key of Object.keys(result)) {
    if (reserved.has(key.toUpperCase())) delete result[key];
  }
  result.WS_API_TARGET = 'http://127.0.0.1:' + hostPort;
  if (aiConfig !== undefined) result.WS_AI_HOST_CONFIG = aiConfig;
  if (extra && extra.terminalOrigin !== undefined) result.WS_TERMINAL_ORIGIN = extra.terminalOrigin;
  if (extra && extra.shellOrigin !== undefined) result.WS_SHELL_ORIGIN = extra.shellOrigin;
  return result;
}
