import {createHash, randomUUID} from 'node:crypto';
import {
  TERMINAL_APPROVAL_TTL_MS, TERMINAL_BUFFER_BYTES, TERMINAL_PROFILES, TERMINAL_SETTINGS_DEFAULTS,
  TERMINAL_SHUTDOWN_MS, TERMINAL_UI_LIMITS, opaqueId, type TerminalActivitySnapshot,
  type TerminalCreateIntent, type TerminalSettings, type TerminalStatusReason,
  type TerminalWireErrorCode, type TerminalAddressRequest, type TerminalResizeRequest,
  type TerminalWriteRequest
} from '../../../packages/contracts/terminal.ts';
import {parseLoopbackOrigin} from '../../../packages/contracts/terminal-origin.ts';
import type {ProjectRuntime} from '../../../apps/server/src/project-runtime.ts';
import type {PermissionService} from '../../../packages/permission/index.ts';
import {createWindowsPtyAdapter} from './windows-pty.ts';
import {createSessionSupervisor} from './session-supervisor.ts';
import {createTerminalApprovalGate} from './terminal-approval-gate.ts';
import {createTerminalLocalApproval} from './terminal-local-approval.ts';
import {createTerminalRuntimeBinding} from './terminal-runtime-binding.ts';
import {createTerminalLifecycle} from './terminal-lifecycle.ts';
import {createTerminalShutdownPolicy} from './terminal-shutdown-policy.ts';
import {createTerminalSettingsStore, type TerminalSettingsStore} from './terminal-settings.ts';
import type {TerminalSessionHandle, TerminalSessionSnapshot} from './session-registry.ts';
import type {TerminalSessionPhase} from './session-state.ts';
import type {WorkerContext} from './worker-lifecycle.ts';
import {terminalFail, terminalOk, type TerminalWireReply} from './terminal-wire.ts';

export type TerminalUiProfileId = 'cmd' | 'windows-powershell-5.1';

export interface TerminalPtyAdapterPort {
  acquire(handle: TerminalSessionHandle, context: WorkerContext): Promise<unknown> | unknown;
  write(handle: TerminalSessionHandle, text: unknown): boolean;
  resize(handle: TerminalSessionHandle, cols: unknown, rows: unknown): boolean;
  interrupt(handle: TerminalSessionHandle): boolean;
  drainOutput(handle: TerminalSessionHandle): string | null;
}

export interface TerminalPtyAdapterConfig {
  readonly ptyModuleEntry: string;
  readonly cwd: string;
  readonly profileId: TerminalUiProfileId;
  readonly startupMs: number;
  readonly cleanupMs: number;
}

export interface TerminalConsoleOptions {
  readonly actorId: string;
  readonly terminalOrigin: string;
  readonly runtime: ProjectRuntime;
  readonly permission: PermissionService;
  readonly isDisposed: () => unknown;
  readonly availability: TerminalStatusReason;
  readonly ptyModuleEntry?: string | null;
  readonly createAdapter?: (config: TerminalPtyAdapterConfig) => TerminalPtyAdapterPort;
  readonly runConfirmation?: (script: string, text: string, signal: AbortSignal, maxBytes: number) => unknown;
  readonly now?: () => number;
  readonly scheduleDeadline?: (callback: () => void) => unknown;
  readonly scheduleStartupDeadline?: (callback: () => void) => unknown;
  readonly scheduleTimer?: (ms: number, fn: () => void) => unknown;
  readonly approvalTtlMs?: number;
  readonly checkMs?: number;
  readonly checkTimeoutMs?: number;
  readonly shutdownMs?: number;
  readonly pumpIntervalMs?: number;
  readonly limits?: {readonly maxActive: number; readonly maxRecords: number};
  readonly settingsStore?: TerminalSettingsStore;
}

type Cleanup =
  | Readonly<{status: 'released'; restartRequired: false}>
  | Readonly<{status: 'unconfirmed'; restartRequired: true; code: 'terminal-cleanup-unconfirmed'}>;
const RELEASED_CLEANUP: Cleanup = Object.freeze({status: 'released', restartRequired: false});
const UNCONFIRMED_CLEANUP: Cleanup = Object.freeze({
  status: 'unconfirmed', restartRequired: true, code: 'terminal-cleanup-unconfirmed'
});
const DRAIN = Object.freeze({status: 'released'} as const);
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g;

export interface TerminalConsole {
  status(): TerminalWireReply;
  projects(): TerminalWireReply;
  sessions(): TerminalWireReply;
  create(intent: TerminalCreateIntent): Promise<TerminalWireReply>;
  attach(req: TerminalAddressRequest, stream: (event: unknown) => void, signal: AbortSignal): Promise<TerminalWireReply & {streamHandled?: true}>;
  write(req: TerminalWriteRequest): TerminalWireReply;
  resize(req: TerminalResizeRequest): TerminalWireReply;
  interrupt(req: TerminalAddressRequest): TerminalWireReply;
  closeSession(sessionId: string): Promise<TerminalWireReply>;
  settings(): Promise<TerminalWireReply>;
  saveSettings(settings: TerminalSettings): Promise<TerminalWireReply>;
  activity(): TerminalActivitySnapshot;
  shutdown(): Promise<Readonly<{status: 'released' | 'unconfirmed'}>>;
  close(): Promise<void>;
}

interface Subscriber {
  readonly send: (event: unknown) => void;
  readonly signal: AbortSignal;
  readonly onAbort: () => void;
  readonly resolve: (value: TerminalWireReply & {streamHandled?: true}) => void;
  closed: boolean;
}

interface SessionState {
  readonly sessionId: string;
  readonly generation: number;
  readonly operationId: string;
  readonly projectId: string;
  readonly profileId: TerminalUiProfileId;
  lastSnap: TerminalSessionSnapshot;
  lastPhase: TerminalSessionPhase;
  lastFaulted: boolean;
  readonly chunks: {text: string; bytes: number}[];
  bufferBytes: number;
  totalOutputBytes: number;
  nextSeq: number;
  readonly subscribers: Set<Subscriber>;
  cleanup?: Cleanup;
  closeJob?: Promise<Cleanup>;
  finished: boolean;
}

function reply(httpStatus: number, body: unknown): TerminalWireReply {
  return Object.freeze({httpStatus, body});
}
function failReply(code: TerminalWireErrorCode, httpStatus?: number): TerminalWireReply {
  return reply(httpStatus ?? terminalFailStatus(code), terminalFail(code));
}
function terminalFailStatus(code: TerminalWireErrorCode): number {
  switch (code) {
    case 'ERR_TERMINAL_FORBIDDEN':
    case 'ERR_TERMINAL_PROJECT_UNAVAILABLE':
      return 403;
    case 'ERR_TERMINAL_INVALID':
      return 400;
    case 'ERR_TERMINAL_NOT_FOUND':
      return 404;
    case 'ERR_TERMINAL_NOT_RUNNING':
    case 'ERR_TERMINAL_CONFLICT':
    case 'ERR_TERMINAL_CAPACITY':
    case 'ERR_TERMINAL_BUSY':
      return 409;
    default:
      return 503;
  }
}
function displayProjectName(name: unknown): string {
  if (typeof name !== 'string') return '未命名项目';
  const clean = name.replace(CONTROL_CHARS, '').trim();
  if (!clean) return '未命名项目';
  return Array.from(clean).slice(0, 128).join('');
}
function byteLength(text: string): number {
  return Buffer.byteLength(text, 'utf8');
}
function tailByBytes(text: string, maxBytes: number): string {
  if (byteLength(text) <= maxBytes) return text;
  let bytes = 0, start = text.length;
  for (let end = text.length; end > 0;) {
    let begin = end - 1;
    const low = text.charCodeAt(begin);
    if (low >= 0xdc00 && low <= 0xdfff && begin > 0) {
      const high = text.charCodeAt(begin - 1);
      if (high >= 0xd800 && high <= 0xdbff) begin--;
    }
    const piece = text.slice(begin, end);
    const size = byteLength(piece);
    if (bytes + size > maxBytes) break;
    bytes += size;
    start = begin;
    end = begin;
  }
  return text.slice(start);
}
function bufferText(state: SessionState): string {
  return state.chunks.map(chunk => chunk.text).join('');
}
function positiveDuration(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= 120000 ? value : fallback;
}

export function createTerminalConsole(options: TerminalConsoleOptions): TerminalConsole {
  const origin = parseLoopbackOrigin(options.terminalOrigin);
  if (!origin) throw Error('Invalid terminal origin');
  if (!opaqueId(options.actorId, 256)) throw Error('Invalid terminal actor');
  if (typeof options.isDisposed !== 'function') throw Error('Invalid terminal disposal probe');
  if (!options.runtime || typeof options.runtime.assertUsable !== 'function' ||
      typeof options.runtime.list !== 'function' || !options.permission ||
      typeof options.permission.authorize !== 'function') throw Error('Invalid terminal runtime ports');
  const reason = options.availability;
  if (reason !== 'ready' && reason !== 'unsupported-platform' && reason !== 'unsupported-build' &&
      reason !== 'native-launcher-missing') throw Error('Invalid terminal availability');
  const createAdapter = options.createAdapter ?? ((config: TerminalPtyAdapterConfig) => createWindowsPtyAdapter(config) as TerminalPtyAdapterPort);
  if (typeof createAdapter !== 'function') throw Error('Invalid terminal adapter factory');
  const ptyModuleEntry = options.ptyModuleEntry ?? null;
  if (reason === 'ready' && !options.createAdapter) {
    if (typeof ptyModuleEntry !== 'string' || ptyModuleEntry.length === 0 || ptyModuleEntry.length > 32767 ||
        !/^(?:[A-Za-z]:[\\/]|\/)/.test(ptyModuleEntry) || ptyModuleEntry.includes('\0')) {
      throw Error('Invalid terminal PTY module entry');
    }
  }
  const approvalTtlMs = positiveDuration(options.approvalTtlMs ?? TERMINAL_APPROVAL_TTL_MS, TERMINAL_APPROVAL_TTL_MS);
  const checkMs = positiveDuration(options.checkMs ?? 1000, 1000);
  const checkTimeoutMs = Math.max(checkMs, positiveDuration(options.checkTimeoutMs ?? 5000, 5000));
  const shutdownMs = positiveDuration(options.shutdownMs ?? TERMINAL_SHUTDOWN_MS, TERMINAL_SHUTDOWN_MS);
  const pumpIntervalMs = positiveDuration(options.pumpIntervalMs ?? 16, 16);
  const limits = options.limits ?? TERMINAL_UI_LIMITS;
  const settingsStore = options.settingsStore ?? createTerminalSettingsStore();
  const now = options.now ?? (() => Date.now());
  if (typeof now !== 'function') throw Error('Invalid terminal clock');
  const scheduleTimer = options.scheduleTimer ?? ((ms: number, fn: () => void) => {
    const timer = setTimeout(fn, ms);
    (timer as {unref?: () => void}).unref?.();
    return () => clearTimeout(timer);
  });
  if (typeof scheduleTimer !== 'function') throw Error('Invalid terminal timer');
  const supervisorDeadline = options.scheduleDeadline ?? ((callback: () => void) => {
    const timer = setTimeout(callback, shutdownMs);
    (timer as {unref?: () => void}).unref?.();
    return () => clearTimeout(timer);
  });
  const supervisorStartupDeadline = options.scheduleStartupDeadline ?? ((callback: () => void) => {
    const timer = setTimeout(callback, 30000);
    (timer as {unref?: () => void}).unref?.();
    return () => clearTimeout(timer);
  });
  if (typeof supervisorDeadline !== 'function' || typeof supervisorStartupDeadline !== 'function') {
    throw Error('Invalid terminal supervisor scheduler');
  }

  const principalKey = createHash('sha256')
    .update('weavespace-terminal-ui-v1:' + options.actorId + ':' + origin.origin).digest('hex');
  const contextId = randomUUID();
  let sealed = false, clientSealed = false, shutdownJob: Promise<Readonly<{status: 'released' | 'unconfirmed'}>> | undefined;
  function disposed(): boolean {
    try { return options.isDisposed() !== false; } catch { return true; }
  }
  function isAlive(): boolean {
    return !sealed && !clientSealed && !disposed();
  }
  function sanitizeActivity(raw: unknown): TerminalActivitySnapshot | null {
    if (!raw || typeof raw !== 'object') return null;
    const value = raw as Partial<TerminalActivitySnapshot>;
    const fields = [value.pendingApprovals, value.starting, value.running, value.closing];
    if (value.state !== 'known' || fields.some(n => typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0)) return null;
    return Object.freeze({
      state: 'known' as const,
      pendingApprovals: value.pendingApprovals as number,
      starting: value.starting as number,
      running: value.running as number,
      closing: value.closing as number
    });
  }
  function projectInfo(projectId: string): {projectId: string; displayName: string} | null {
    try {
      if (disposed()) return null;
      const summary = options.runtime.list().find(item => item.projectId === projectId);
      if (!summary || summary.status !== 'READY') return null;
      const handle = options.runtime.assertUsable(projectId);
      if (handle.projectId !== projectId) return null;
      for (const action of ['read', 'write'] as const) {
        if (options.permission.authorize({actorId: options.actorId, action, resourcePath: '', providerId: handle.providerId}).allowed !== true) {
          return null;
        }
      }
      return {projectId, displayName: displayProjectName(summary.name)};
    } catch { return null; }
  }
  function projectLabelFor(projectId: string): string {
    return projectInfo(projectId)?.displayName ?? '项目已不可用';
  }
  function profileLabel(profileId: string): string {
    return profileId === 'cmd' ? 'CMD' : profileId === 'windows-powershell-5.1' ? 'Windows PowerShell 5.1' : profileId;
  }
  function sessionDto(snap: TerminalSessionSnapshot): Readonly<Record<string, unknown>> {
    return Object.freeze({
      sessionId: snap.sessionId,
      profileId: snap.profileId,
      projectId: snap.projectId,
      projectLabel: projectLabelFor(snap.projectId),
      profileLabel: profileLabel(snap.profileId),
      phase: snap.phase,
      faulted: snap.faulted,
      generation: snap.generation
    });
  }

  const clients = Object.freeze({
    // Narrow Host-process UI principal lifetime port (see T6-2 plan §2). It is not
    // a renderer-supplied identity and carries no authority beyond this Host.
    attach: (_raw: unknown) => null,
    heartbeat: (_lease: unknown) => false,
    resolveClientContext: (clientKey: unknown) => isAlive() && clientKey === principalKey ? contextId : null,
    invalidate: (_lease: unknown) => Promise.resolve(Object.freeze({status: 'unknown' as const})),
    sweep: () => Promise.resolve(DRAIN),
    shutdown: () => {
      clientSealed = true;
      return Promise.resolve(DRAIN);
    }
  });
  const runtimeBinding = createTerminalRuntimeBinding({
    actorId: options.actorId,
    runtime: options.runtime,
    permission: options.permission,
    isDisposed: disposed,
    resolveClientContext: clients.resolveClientContext,
    executionEligible: (key: string, projectId: string) =>
      isAlive() && key === principalKey && typeof projectId === 'string' && projectId.length > 0
  } as unknown as Record<string, unknown>);
  const localApproval = createTerminalLocalApproval({
    resolveDetails: runtimeBinding.resolveDetails,
    ...(options.runConfirmation ? {runConfirmation: options.runConfirmation} : {})
  });

  const sessions = new Map<string, SessionState>();
  const operationIndex = new Map<string, string>();
  const adapters = new WeakMap<object, TerminalPtyAdapterPort>();
  let gate: ReturnType<typeof createTerminalApprovalGate> | null = null;

  const operations = Object.freeze({
    write: (handle: TerminalSessionHandle, text: string) => adapters.get(handle)?.write(handle, text) ?? false,
    resize: (handle: TerminalSessionHandle, cols: number, rows: number) => adapters.get(handle)?.resize(handle, cols, rows) ?? false,
    interrupt: (handle: TerminalSessionHandle) => adapters.get(handle)?.interrupt(handle) ?? false,
    drainOutput: (handle: TerminalSessionHandle) => adapters.get(handle)?.drainOutput(handle) ?? null
  });

  async function acquireForSession(handle: TerminalSessionHandle, context: WorkerContext): Promise<unknown> {
    if (reason !== 'ready' || sealed || disposed() || !gate || ptyModuleEntry === null) {
      return Object.freeze({status: 'not-acquired' as const});
    }
    const snap = gate.read(principalKey, handle.sessionId);
    if (!snap || snap.generation !== handle.generation) return Object.freeze({status: 'not-acquired' as const});
    if (snap.profileId !== 'cmd' && snap.profileId !== 'windows-powershell-5.1') {
      return Object.freeze({status: 'not-acquired' as const});
    }
    const details = runtimeBinding.resolveDetails(principalKey, snap.projectId);
    if (!details) return Object.freeze({status: 'not-acquired' as const});
    let adapter: TerminalPtyAdapterPort;
    try {
      adapter = createAdapter({
        ptyModuleEntry, cwd: details.canonicalRoot, profileId: snap.profileId,
        startupMs: 25000, cleanupMs: 8000
      });
    } catch { return Object.freeze({status: 'not-acquired' as const}); }
    if (!adapter || typeof adapter.acquire !== 'function') return Object.freeze({status: 'not-acquired' as const});
    adapters.set(handle, adapter);
    try { return await adapter.acquire(handle, context); }
    catch { return Object.freeze({status: 'not-acquired' as const}); }
  }

  const supervisor = createSessionSupervisor({
    limits, acquire: acquireForSession, scheduleDeadline: supervisorDeadline,
    scheduleStartupDeadline: supervisorStartupDeadline
  });
  gate = createTerminalApprovalGate({
    supervisor, now, approvalTtlMs,
    resolveContext: runtimeBinding.resolveContext,
    requestApproval: localApproval.requestApproval,
    operations,
    scheduleApprovalDeadline: scheduleTimer
  });
  const lifecycle = createTerminalLifecycle({
    gate, clients, confirmation: localApproval, isDisposed: disposed,
    checkMs, checkTimeoutMs, shutdownMs, scheduleDeadline: scheduleTimer
  });
  const policy = createTerminalShutdownPolicy({
    shutdown: () => lifecycle.shutdown(), shutdownMs, scheduleDeadline: scheduleTimer
  });
  if (!lifecycle.start()) throw Error('Terminal lifecycle could not start');

  function broadcastEvent(state: SessionState, event: unknown): void {
    for (const sub of [...state.subscribers]) {
      if (sub.closed) continue;
      if (sub.signal.aborted) { releaseSubscriber(state, sub); continue; }
      try { sub.send(event); }
      catch { releaseSubscriber(state, sub); }
    }
  }
  function releaseSubscriber(state: SessionState | undefined, sub: Subscriber): void {
    if (sub.closed) return;
    sub.closed = true;
    try { sub.signal.removeEventListener('abort', sub.onAbort); } catch { /* detached */ }
    if (state) state.subscribers.delete(sub);
    try { sub.resolve(Object.freeze({httpStatus: 200, body: null, streamHandled: true as const})); } catch { /* settled */ }
  }
  function releaseAllSubscribers(state: SessionState): void {
    for (const sub of [...state.subscribers]) releaseSubscriber(state, sub);
  }
  function transitionState(state: SessionState, snap: TerminalSessionSnapshot): void {
    state.lastSnap = snap;
    if (state.finished) return;
    if (state.lastPhase !== snap.phase || state.lastFaulted !== snap.faulted) {
      state.lastPhase = snap.phase;
      state.lastFaulted = snap.faulted;
      broadcastEvent(state, Object.freeze({type: 'state', phase: snap.phase, faulted: snap.faulted}));
    }
  }
  function finalizeClosed(state: SessionState, cleanup: Cleanup, snap: TerminalSessionSnapshot): void {
    if (state.finished) return;
    state.finished = true;
    state.cleanup = cleanup;
    state.lastSnap = snap;
    state.lastPhase = snap.phase;
    state.lastFaulted = snap.faulted;
    broadcastEvent(state, Object.freeze({type: 'closed', phase: snap.phase, cleanup}));
    releaseAllSubscribers(state);
  }
  function appendOutput(state: SessionState, text: string): void {
    const bytes = byteLength(text);
    state.totalOutputBytes += bytes;
    state.chunks.push({text, bytes});
    state.bufferBytes += bytes;
    while (state.bufferBytes > TERMINAL_BUFFER_BYTES) {
      const first = state.chunks[0];
      if (!first) break;
      const excess = state.bufferBytes - TERMINAL_BUFFER_BYTES;
      if (first.bytes <= excess) {
        state.chunks.shift();
        state.bufferBytes -= first.bytes;
      } else {
        const trimmed = tailByBytes(first.text, first.bytes - excess);
        const trimmedBytes = byteLength(trimmed);
        state.chunks[0] = {text: trimmed, bytes: trimmedBytes};
        state.bufferBytes -= first.bytes - trimmedBytes;
        break;
      }
    }
    const seq = state.nextSeq++;
    broadcastEvent(state, Object.freeze({type: 'output', seq, text}));
  }
  function ensureClose(state: SessionState): Promise<Cleanup> {
    if (state.finished && state.cleanup) return Promise.resolve(state.cleanup);
    if (state.closeJob) return state.closeJob;
    const currentGate = gate;
    if (!currentGate) return Promise.resolve(UNCONFIRMED_CLEANUP);
    const job = (async (): Promise<Cleanup> => {
      let raw: unknown;
      try { raw = await currentGate.close(principalKey, state.sessionId); }
      catch { raw = null; }
      const status = raw && typeof raw === 'object' ? (raw as {status?: unknown}).status : undefined;
      const cleanup: Cleanup = status === 'released' ? RELEASED_CLEANUP : UNCONFIRMED_CLEANUP;
      state.cleanup = cleanup;
      const snap = currentGate.read(principalKey, state.sessionId) ?? state.lastSnap;
      transitionState(state, snap);
      finalizeClosed(state, cleanup, snap);
      return cleanup;
    })();
    state.closeJob = job;
    job.catch(() => { /* settled through stored cleanup; never unhandled */ });
    return job;
  }
  function rememberSession(snap: TerminalSessionSnapshot, operationId: string): SessionState {
    const existing = sessions.get(snap.sessionId);
    if (existing) {
      existing.lastSnap = snap;
      return existing;
    }
    const state: SessionState = {
      sessionId: snap.sessionId,
      generation: snap.generation,
      operationId,
      projectId: snap.projectId,
      profileId: snap.profileId as TerminalUiProfileId,
      lastSnap: snap,
      lastPhase: snap.phase,
      lastFaulted: snap.faulted,
      chunks: [],
      bufferBytes: 0,
      totalOutputBytes: 0,
      nextSeq: 1,
      subscribers: new Set(),
      finished: false
    };
    sessions.set(snap.sessionId, state);
    operationIndex.set(operationId, snap.sessionId);
    return state;
  }
  let pumpBusy = false;
  function pumpOnce(): void {
    if (sealed || pumpBusy || disposed() || !gate) return;
    pumpBusy = true;
    try {
      const currentGate = gate;
      for (const state of [...sessions.values()]) {
        const snap = currentGate.read(principalKey, state.sessionId);
        if (!snap || snap.generation !== state.generation) continue;
        if (snap.phase === 'running') {
          const out = currentGate.operate(principalKey, {
            sessionId: state.sessionId, generation: state.generation, kind: 'drain'
          }) as unknown as {status?: unknown; text?: unknown} | null;
          if (out?.status === 'output' && typeof out.text === 'string' && out.text.length > 0) {
            appendOutput(state, out.text);
          }
        }
        const latest = currentGate.read(principalKey, state.sessionId);
        if (!latest) continue;
        transitionState(state, latest);
        if (latest.phase === 'closing' && !state.cleanup) {
          void ensureClose(state);
        } else if ((latest.phase === 'closed' || latest.phase === 'failed') && !state.finished) {
          state.cleanup = state.cleanup ?? RELEASED_CLEANUP;
          finalizeClosed(state, state.cleanup, latest);
        }
      }
    } catch { /* pump must not crash Host; next tick or lifecycle reconciles */ }
    finally { pumpBusy = false; }
  }
  const pumpTimer = setInterval(() => pumpOnce(), pumpIntervalMs);
  (pumpTimer as {unref?: () => void}).unref?.();

  function unavailableSessionReply(): TerminalWireReply | null {
    if (sealed || disposed()) return failReply('ERR_TERMINAL_UNAVAILABLE', 503);
    if (reason !== 'ready') return failReply('ERR_TERMINAL_UNAVAILABLE', 501);
    return null;
  }
  function activitySnapshot(): TerminalActivitySnapshot {
    const raw = supervisor.activity();
    const clean = sanitizeActivity(raw);
    if (!clean) throw Error('Terminal activity unavailable');
    return clean;
  }
  function shutdownConsole(): Promise<Readonly<{status: 'released' | 'unconfirmed'}>> {
    if (shutdownJob) return shutdownJob;
    sealed = true;
    clearInterval(pumpTimer);
    shutdownJob = (async () => {
      let outcome: Readonly<{status: 'released' | 'unconfirmed'}>;
      try { outcome = await policy.shutdown(); }
      catch { outcome = Object.freeze({status: 'unconfirmed' as const}); }
      const cleanup: Cleanup = outcome.status === 'released' ? RELEASED_CLEANUP : UNCONFIRMED_CLEANUP;
      for (const state of sessions.values()) {
        if (state.finished) continue;
        state.cleanup = state.cleanup ?? cleanup;
        const snap = gate?.read(principalKey, state.sessionId) ?? state.lastSnap;
        if (snap) transitionState(state, snap);
        finalizeClosed(state, state.cleanup, snap ?? state.lastSnap);
      }
      for (const state of sessions.values()) releaseAllSubscribers(state);
      return outcome;
    })();
    return shutdownJob;
  }

  return Object.freeze({
    status(): TerminalWireReply {
      if (sealed || disposed()) return failReply('ERR_TERMINAL_UNAVAILABLE', 503);
      if (reason !== 'ready') {
        return reply(200, terminalOk({
          available: false, reason, profiles: [], activity: activitySnapshot()
        }));
      }
      return reply(200, terminalOk({
        available: true, reason: 'ready', profiles: TERMINAL_PROFILES, activity: activitySnapshot()
      }));
    },
    projects(): TerminalWireReply {
      const blocked = unavailableSessionReply();
      if (blocked) return blocked;
      const projects: {projectId: string; displayName: string}[] = [];
      try {
        for (const summary of options.runtime.list()) {
          if (summary.status !== 'READY') continue;
          const info = projectInfo(summary.projectId);
          if (info) projects.push(info);
        }
      } catch { return failReply('ERR_TERMINAL_UNAVAILABLE', 503); }
      return reply(200, terminalOk({projects: Object.freeze(projects)}));
    },
    sessions(): TerminalWireReply {
      const blocked = unavailableSessionReply();
      if (blocked) return blocked;
      if (!gate) return failReply('ERR_TERMINAL_UNAVAILABLE', 503);
      const currentGate = gate;
      const list: Readonly<Record<string, unknown>>[] = [];
      for (const state of sessions.values()) {
        const snap = currentGate.read(principalKey, state.sessionId);
        if (!snap) continue;
        list.push(sessionDto(snap));
      }
      return reply(200, terminalOk({sessions: Object.freeze(list)}));
    },
    async create(intent: TerminalCreateIntent): Promise<TerminalWireReply> {
      const blocked = unavailableSessionReply();
      if (blocked) return blocked;
      if (!gate) return failReply('ERR_TERMINAL_UNAVAILABLE', 503);
      const currentGate = gate;
      if (intent.profileId !== 'cmd' && intent.profileId !== 'windows-powershell-5.1') {
        return failReply('ERR_TERMINAL_INVALID', 400);
      }
      const existingId = operationIndex.get(intent.operationId);
      if (existingId) {
        const existing = sessions.get(existingId);
        if (existing && (existing.projectId !== intent.projectId || existing.profileId !== intent.profileId)) {
          return failReply('ERR_TERMINAL_CONFLICT', 409);
        }
      } else {
        const activity = activitySnapshot();
        if (activity.pendingApprovals > 0) return failReply('ERR_TERMINAL_BUSY', 409);
      }
      const result = currentGate.begin(principalKey, intent);
      switch (result.status) {
        case 'reserved': {
          rememberSession(result.session, intent.operationId);
          return reply(200, terminalOk({outcome: 'pending', session: sessionDto(result.session)}));
        }
        case 'replayed': {
          rememberSession(result.session, intent.operationId);
          return reply(200, terminalOk({outcome: 'replayed', session: sessionDto(result.session)}));
        }
        case 'conflict': return failReply('ERR_TERMINAL_CONFLICT', 409);
        case 'capacity': return failReply('ERR_TERMINAL_CAPACITY', 409);
        case 'sealed': return failReply('ERR_TERMINAL_UNAVAILABLE', 503);
        case 'invalid': return failReply('ERR_TERMINAL_INVALID', 400);
        case 'denied': return failReply('ERR_TERMINAL_PROJECT_UNAVAILABLE', 403);
        default: return failReply('ERR_TERMINAL_UNAVAILABLE', 503);
      }
    },
    async attach(req: TerminalAddressRequest, stream: (event: unknown) => void, signal: AbortSignal): Promise<TerminalWireReply & {streamHandled?: true}> {
      const blocked = unavailableSessionReply();
      if (blocked) return blocked;
      if (!gate) return failReply('ERR_TERMINAL_UNAVAILABLE', 503);
      const state = sessions.get(req.sessionId);
      if (!state) return failReply('ERR_TERMINAL_NOT_FOUND', 404);
      const snap = gate.read(principalKey, req.sessionId);
      if (!snap) return failReply('ERR_TERMINAL_NOT_FOUND', 404);
      if (snap.generation !== req.generation) return failReply('ERR_TERMINAL_NOT_RUNNING', 409);
      if (signal.aborted) return failReply('ERR_TERMINAL_UNAVAILABLE', 503);
      const gap = state.totalOutputBytes > state.bufferBytes;
      try {
        stream(Object.freeze({type: 'attached', session: sessionDto(snap), gap}));
        stream(Object.freeze({type: 'buffer', text: bufferText(state)}));
      } catch { return failReply('ERR_TERMINAL_UNAVAILABLE', 503); }
      if (state.finished || snap.phase === 'closed' || snap.phase === 'failed' || state.cleanup) {
        const cleanup = state.cleanup ?? RELEASED_CLEANUP;
        state.cleanup = cleanup;
        state.finished = true;
        try { stream(Object.freeze({type: 'closed', phase: snap.phase, cleanup})); } catch { /* disconnected */ }
        return Object.freeze({httpStatus: 200, body: null, streamHandled: true as const});
      }
      let resolveStream!: (value: TerminalWireReply & {streamHandled?: true}) => void;
      const promise = new Promise<TerminalWireReply & {streamHandled?: true}>(resolve => { resolveStream = resolve; });
      const subscriber: Subscriber = {
        send: stream, signal, closed: false, resolve: resolveStream,
        onAbort: () => { releaseSubscriber(state, subscriber); }
      };
      state.subscribers.add(subscriber);
      signal.addEventListener('abort', subscriber.onAbort, {once: true});
      if (signal.aborted) releaseSubscriber(state, subscriber);
      return promise;
    },
    write(req: TerminalWriteRequest): TerminalWireReply {
      const blocked = unavailableSessionReply();
      if (blocked) return blocked;
      if (!gate) return failReply('ERR_TERMINAL_UNAVAILABLE', 503);
      const state = sessions.get(req.sessionId);
      if (!state) return failReply('ERR_TERMINAL_NOT_FOUND', 404);
      const snap = gate.read(principalKey, req.sessionId);
      if (!snap) return failReply('ERR_TERMINAL_NOT_FOUND', 404);
      if (snap.generation !== req.generation || snap.phase !== 'running') {
        return failReply('ERR_TERMINAL_NOT_RUNNING', 409);
      }
      const out = gate.operate(principalKey, {
        sessionId: req.sessionId, generation: req.generation, kind: 'write', text: req.text
      }) as unknown as {status?: unknown} | null;
      if (out?.status === 'accepted') return reply(200, terminalOk({accepted: true}));
      if (out?.status === 'backpressure') return reply(200, terminalOk({accepted: false}));
      if (out?.status === 'invalid') return failReply('ERR_TERMINAL_INVALID', 400);
      return failReply('ERR_TERMINAL_NOT_RUNNING', 409);
    },
    resize(req: TerminalResizeRequest): TerminalWireReply {
      const blocked = unavailableSessionReply();
      if (blocked) return blocked;
      if (!gate) return failReply('ERR_TERMINAL_UNAVAILABLE', 503);
      const state = sessions.get(req.sessionId);
      if (!state) return failReply('ERR_TERMINAL_NOT_FOUND', 404);
      const snap = gate.read(principalKey, req.sessionId);
      if (!snap) return failReply('ERR_TERMINAL_NOT_FOUND', 404);
      if (snap.generation !== req.generation || snap.phase !== 'running') {
        return failReply('ERR_TERMINAL_NOT_RUNNING', 409);
      }
      const out = gate.operate(principalKey, {
        sessionId: req.sessionId, generation: req.generation, kind: 'resize', cols: req.cols, rows: req.rows
      }) as unknown as {status?: unknown} | null;
      if (out?.status === 'accepted') return reply(200, terminalOk({accepted: true}));
      if (out?.status === 'backpressure') return reply(200, terminalOk({accepted: false}));
      if (out?.status === 'invalid') return failReply('ERR_TERMINAL_INVALID', 400);
      return failReply('ERR_TERMINAL_NOT_RUNNING', 409);
    },
    interrupt(req: TerminalAddressRequest): TerminalWireReply {
      const blocked = unavailableSessionReply();
      if (blocked) return blocked;
      if (!gate) return failReply('ERR_TERMINAL_UNAVAILABLE', 503);
      const state = sessions.get(req.sessionId);
      if (!state) return failReply('ERR_TERMINAL_NOT_FOUND', 404);
      const snap = gate.read(principalKey, req.sessionId);
      if (!snap) return failReply('ERR_TERMINAL_NOT_FOUND', 404);
      if (snap.generation !== req.generation || snap.phase !== 'running') {
        return failReply('ERR_TERMINAL_NOT_RUNNING', 409);
      }
      const out = gate.operate(principalKey, {
        sessionId: req.sessionId, generation: req.generation, kind: 'interrupt'
      }) as unknown as {status?: unknown} | null;
      if (out?.status === 'accepted') return reply(200, terminalOk({accepted: true}));
      if (out?.status === 'backpressure') return reply(200, terminalOk({accepted: false}));
      if (out?.status === 'invalid') return failReply('ERR_TERMINAL_INVALID', 400);
      return failReply('ERR_TERMINAL_NOT_RUNNING', 409);
    },
    async closeSession(sessionId: string): Promise<TerminalWireReply> {
      const blocked = unavailableSessionReply();
      if (blocked) return blocked;
      if (!gate) return failReply('ERR_TERMINAL_UNAVAILABLE', 503);
      const state = sessions.get(sessionId);
      if (!state || !gate.read(principalKey, sessionId)) return failReply('ERR_TERMINAL_NOT_FOUND', 404);
      const cleanup = await ensureClose(state);
      return reply(200, terminalOk({cleanup}));
    },
    async settings(): Promise<TerminalWireReply> {
      if (sealed || disposed()) return failReply('ERR_TERMINAL_UNAVAILABLE', 503);
      let settings: TerminalSettings;
      try {
        settings = await settingsStore.read();
      } catch {
        settings = TERMINAL_SETTINGS_DEFAULTS;
      }
      if (sealed || disposed()) return failReply('ERR_TERMINAL_UNAVAILABLE', 503);
      return reply(200, terminalOk({settings}));
    },
    async saveSettings(settings: TerminalSettings): Promise<TerminalWireReply> {
      if (sealed || disposed()) return failReply('ERR_TERMINAL_UNAVAILABLE', 503);
      let saved = false;
      try {
        saved = await settingsStore.save(settings);
      } catch {
        saved = false;
      }
      if (!saved) return failReply('ERR_TERMINAL_SETTINGS_SAVE_FAILED', 503);
      if (sealed || disposed()) return failReply('ERR_TERMINAL_UNAVAILABLE', 503);
      return reply(200, terminalOk({settings}));
    },
    activity(): TerminalActivitySnapshot {
      if (!isAlive()) throw Error('Terminal activity unavailable');
      return activitySnapshot();
    },
    shutdown: shutdownConsole,
    async close(): Promise<void> {
      const outcome = await shutdownConsole();
      if (outcome.status !== 'released') throw Error('Terminal cleanup incomplete');
    }
  });
}
