import {isAbsolute} from 'node:path';
import {exactData, opaqueId} from '../../../packages/contracts/terminal.ts';
import type {TerminalSessionHandle} from './session-registry.ts';

export type OwnerConfig = Readonly<{
  workerEntry: string; workerArgs: readonly string[]; jobModuleEntry: string;
  startupMs: number; cleanupMs: number; pty?: true;
}>;
export type OwnerKind = 'ready' | 'fault' | 'exited' | 'released' | 'close';
function boundedPath(v: unknown): v is string {
  return typeof v === 'string' && v.length <= 32767 && isAbsolute(v) && !v.includes('\0');
}
function duration(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 100 && v <= 60000;
}
/** Trusted internal fixture/packaging inputs only, never renderer data. */
export function decodeOwnerConfig(raw: unknown): OwnerConfig | null {
  const extended = exactData(raw, ['workerEntry','workerArgs','jobModuleEntry','startupMs','cleanupMs','pty']);
  const x = extended ?? exactData(raw, ['workerEntry','workerArgs','jobModuleEntry','startupMs','cleanupMs']);
  if (extended && extended.pty!==true) return null;
  if (!x || !boundedPath(x.workerEntry) || !boundedPath(x.jobModuleEntry) ||
      !duration(x.startupMs) || !duration(x.cleanupMs) || !Array.isArray(x.workerArgs) ||
      x.workerArgs.length > 8) return null;
  const args: string[] = [];
  // Do not invoke array accessors or accept sparse/extra fields.
  if (Reflect.ownKeys(x.workerArgs).length !== x.workerArgs.length + 1) return null;
  for (let i = 0; i < x.workerArgs.length; i++) {
    const d = Object.getOwnPropertyDescriptor(x.workerArgs, String(i));
    if (!d || !d.enumerable || !('value' in d) || typeof d.value !== 'string' ||
        d.value.length > 1024 || d.value.includes('\0')) return null;
    args.push(d.value);
  }
  return Object.freeze({workerEntry:x.workerEntry, workerArgs:Object.freeze(args),
    jobModuleEntry:x.jobModuleEntry, startupMs:x.startupMs, cleanupMs:x.cleanupMs,...(extended?{pty:true as const}:{})});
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
export function ownerEnvironment(pty=false): NodeJS.ProcessEnv {
  const keys=pty?/^(SystemRoot|WINDIR|PATH|TEMP|TMP|PATHEXT|ComSpec|USERPROFILE|HOMEDRIVE|HOMEPATH|LOCALAPPDATA|APPDATA|SystemDrive|PSModulePath|ProgramFiles|ProgramFiles\(x86\)|ProgramW6432|PUBLIC|USERDOMAIN|LOGONSERVER|SESSIONNAME|PROCESSOR_ARCHITECTURE|PROCESSOR_IDENTIFIER|NUMBER_OF_PROCESSORS)$/i:/^(SystemRoot|WINDIR|PATH|TEMP|TMP)$/i;
  return Object.fromEntries(Object.entries(process.env).filter(([k])=>keys.test(k)));
}
