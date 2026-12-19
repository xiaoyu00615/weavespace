import {isAbsolute} from 'node:path';
import {randomBytes} from 'node:crypto';
import {exactData, opaqueId} from '../../../packages/contracts/terminal.ts';
import type {TerminalSessionHandle} from './session-registry.ts';

/** Internal environment key carrying the private owner channel address and one-time token. */
export const TERMINAL_CHANNEL_ENV = 'WEAVESPACE_TERMINAL_CHANNEL';
export type TerminalChannelSpec = Readonly<{pipe: string; token: string}>;
const CHANNEL_PIPE = /^\\\\\.\\pipe\\weavespace-terminal-[0-9a-f]{16,64}$/;
const CHANNEL_TOKEN = /^[0-9a-f]{64}$/;

export function createTerminalChannelSpec(): TerminalChannelSpec {
  return Object.freeze({
    pipe: '\\\\.\\pipe\\weavespace-terminal-' + randomBytes(16).toString('hex'),
    token: randomBytes(32).toString('hex')
  });
}

function decodeChannelSpec(raw: unknown): TerminalChannelSpec | null {
  const s = exactData(raw, ['pipe', 'token']);
  if (!s || typeof s.pipe !== 'string' || !CHANNEL_PIPE.test(s.pipe) ||
      typeof s.token !== 'string' || !CHANNEL_TOKEN.test(s.token)) return null;
  return Object.freeze({pipe: s.pipe, token: s.token});
}

export function encodeChannelEnvironment(spec: unknown): string {
  const valid = decodeChannelSpec(spec);
  if (!valid) throw Error('Invalid terminal channel specification');
  return JSON.stringify({pipe: valid.pipe, token: valid.token});
}

export function decodeChannelEnvironment(raw: unknown): TerminalChannelSpec | null {
  if (typeof raw !== 'string' || raw.length < 2 || raw.length > 1024) return null;
  let parsed: unknown;
  try { parsed = JSON.parse(raw); } catch { return null; }
  return decodeChannelSpec(parsed);
}

export type OwnerOptions = Readonly<{
  workerEntry: string; workerArgs: readonly string[]; startupMs: number; cleanupMs: number; pty?: true;
}>;
export type OwnerConfig = Readonly<{
  workerEntry: string; workerArgs: readonly string[]; nativeLauncherEntry: string;
  startupMs: number; cleanupMs: number; pty?: true;
}>;
export type OwnerKind = 'ready' | 'fault' | 'exited' | 'released' | 'close';
function boundedPath(v: unknown): v is string {
  return typeof v === 'string' && v.length <= 32767 && isAbsolute(v) && !v.includes('\0');
}
function duration(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 100 && v <= 60000;
}
function readWorkerArgs(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > 8) return null;
  const args: string[] = [];
  // Do not invoke array accessors or accept sparse/extra fields.
  if (Reflect.ownKeys(value).length !== value.length + 1) return null;
  for (let i = 0; i < value.length; i++) {
    const d = Object.getOwnPropertyDescriptor(value, String(i));
    if (!d || !d.enumerable || !('value' in d) || typeof d.value !== 'string' ||
        d.value.length > 1024 || d.value.includes('\0')) return null;
    args.push(d.value);
  }
  return args;
}
/** Trusted internal fixture/packaging inputs only, never renderer data. */
export function decodeOwnerOptions(raw: unknown): OwnerOptions | null {
  const extended = exactData(raw, ['workerEntry','workerArgs','startupMs','cleanupMs','pty']);
  const x = extended ?? exactData(raw, ['workerEntry','workerArgs','startupMs','cleanupMs']);
  if (extended && extended.pty !== true) return null;
  if (!x || !boundedPath(x.workerEntry) || !duration(x.startupMs) || !duration(x.cleanupMs)) return null;
  const args = readWorkerArgs(x.workerArgs);
  if (!args) return null;
  return Object.freeze({workerEntry:x.workerEntry, workerArgs:Object.freeze(args),
    startupMs:x.startupMs, cleanupMs:x.cleanupMs,...(extended ? {pty:true as const} : {})});
}
/** Owner-wire configuration: same fields plus the trusted native launcher module entry. */
export function decodeOwnerConfig(raw: unknown): OwnerConfig | null {
  const extended = exactData(raw, ['workerEntry','workerArgs','nativeLauncherEntry','startupMs','cleanupMs','pty']);
  const x = extended ?? exactData(raw, ['workerEntry','workerArgs','nativeLauncherEntry','startupMs','cleanupMs']);
  if (extended && extended.pty !== true) return null;
  if (!x || !boundedPath(x.workerEntry) || !boundedPath(x.nativeLauncherEntry) ||
      !duration(x.startupMs) || !duration(x.cleanupMs)) return null;
  const args = readWorkerArgs(x.workerArgs);
  if (!args) return null;
  return Object.freeze({workerEntry:x.workerEntry, workerArgs:Object.freeze(args),
    nativeLauncherEntry:x.nativeLauncherEntry, startupMs:x.startupMs, cleanupMs:x.cleanupMs,
    ...(extended ? {pty:true as const} : {})});
}
export function decodeOwnerHandle(raw: unknown): TerminalSessionHandle | null {
  const h = exactData(raw, ['sessionId','generation']);
  return h && opaqueId(h.sessionId, 128) && typeof h.generation === 'number' &&
    Number.isSafeInteger(h.generation) && h.generation > 0
    ? Object.freeze({sessionId:h.sessionId,generation:h.generation}) : null;
}
export function ownerMessage(handle: TerminalSessionHandle, kind: OwnerKind) {
  return {sessionId:handle.sessionId,generation:handle.generation,kind};
}
export function readOwnerMessage(raw: unknown, handle: TerminalSessionHandle): OwnerKind | null {
  const m = exactData(raw, ['sessionId','generation','kind']);
  if (!m || m.sessionId !== handle.sessionId || m.generation !== handle.generation) return null;
  return m.kind === 'ready' || m.kind === 'fault' || m.kind === 'exited' ||
    m.kind === 'released' || m.kind === 'close' ? m.kind : null;
}
/** Minimal inherited environment for B1 inert Node fixture, not a shell environment policy. */
export function ownerEnvironment(pty=false, source: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const keys=pty?/^(SystemRoot|WINDIR|PATH|TEMP|TMP|PATHEXT|ComSpec|USERPROFILE|HOMEDRIVE|HOMEPATH|LOCALAPPDATA|APPDATA|SystemDrive|PSModulePath|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|PUBLIC|USERDOMAIN|LOGONSERVER|SESSIONNAME|PROCESSOR_ARCHITECTURE|PROCESSOR_IDENTIFIER|NUMBER_OF_PROCESSORS)$/i:/^(SystemRoot|WINDIR|PATH|TEMP|TMP)$/i;
  return Object.fromEntries(Object.entries(source).filter(([k])=>keys.test(k)));
}
/**
 * Worker environment: the owner's own allowlisted process environment plus the
 * worker's fresh private channel credential. Any outer channel credential present
 * in the owner environment is filtered out by ownerEnvironment before encoding.
 */
export function workerEnvironment(pty: boolean, spec: TerminalChannelSpec,
  source: NodeJS.ProcessEnv = process.env): Readonly<Record<string, string>> {
  if (typeof spec !== 'object' || spec === null) throw Error('Invalid terminal channel specification');
  return Object.freeze({
    ...(ownerEnvironment(pty, source) as Record<string, string>),
    [TERMINAL_CHANNEL_ENV]: encodeChannelEnvironment(spec)
  });
}
