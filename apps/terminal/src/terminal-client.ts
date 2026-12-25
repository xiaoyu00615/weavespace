/**
 * Same-origin terminal API client. The bootstrap token lives only in this closure;
 * no storage, logging, message bridge or absolute URL is used here.
 */
import {
  TERMINAL_BUFFER_BYTES, TERMINAL_OUTPUT_BYTES, TERMINAL_ERROR_MESSAGES,
  decodeTerminalSettings, exactData, terminalErrorMessage,
  type TerminalActivitySnapshot, type TerminalProfileOption, type TerminalSettings,
  type TerminalStatusReason, type TerminalUiProfileId, type TerminalWireErrorCode
} from '../../../packages/contracts/terminal.ts';
import type { TerminalUiPhase } from './terminal-input.ts';

const API_BASE = '/api/extensions/terminal/';
const TOKEN_PATH = '/api/session-token';
const encoder = new TextEncoder();

export const TERMINAL_CLIENT_LIMITS = Object.freeze({
  maxFrameBytes: 512 * 1024,
  maxStreamBufferBytes: 1024 * 1024
});

export class TerminalClientFailure extends Error {
  readonly code: TerminalWireErrorCode;
  constructor(code: TerminalWireErrorCode) {
    super(terminalErrorMessage(code));
    this.name = 'TerminalClientFailure';
    this.code = code;
  }
}

export type TerminalAddress = Readonly<{ sessionId: string; generation: number }>;
export type TerminalProject = Readonly<{ projectId: string; displayName: string }>;
export type TerminalSession = Readonly<{
  sessionId: string;
  profileId: string;
  projectId: string;
  projectLabel: string;
  profileLabel: string;
  phase: TerminalUiPhase;
  faulted: boolean;
  generation: number;
}>;
export type TerminalAvailability = Readonly<{
  available: boolean;
  reason: TerminalStatusReason;
  profiles: readonly TerminalProfileOption[];
  activity: TerminalActivitySnapshot;
}>;
export type TerminalCleanup =
  | Readonly<{ status: 'released'; restartRequired: false }>
  | Readonly<{ status: 'unconfirmed'; restartRequired: true; code: 'terminal-cleanup-unconfirmed' }>;
export type TerminalCreateOutcome = Readonly<{ outcome: 'pending' | 'replayed'; session: TerminalSession }>;
export type TerminalAttachEvent =
  | Readonly<{ type: 'attached'; session: TerminalSession; gap: boolean }>
  | Readonly<{ type: 'buffer'; text: string }>
  | Readonly<{ type: 'output'; seq: number; text: string }>
  | Readonly<{ type: 'state'; phase: TerminalUiPhase; faulted: boolean }>
  | Readonly<{ type: 'closed'; phase: TerminalUiPhase; cleanup: TerminalCleanup }>;

export interface TerminalClientOptions {
  readonly fetchImpl?: typeof fetch;
  readonly maxFrameBytes?: number;
  readonly maxStreamBufferBytes?: number;
}

export interface TerminalClient {
  bootstrap(): Promise<void>;
  status(): Promise<TerminalAvailability>;
  projects(): Promise<readonly TerminalProject[]>;
  sessions(): Promise<readonly TerminalSession[]>;
  create(intent: Readonly<{ projectId: string; profileId: TerminalUiProfileId; operationId: string }>): Promise<TerminalCreateOutcome>;
  attach(
    addr: TerminalAddress,
    onEvent: (event: TerminalAttachEvent) => void,
    signal?: AbortSignal,
    onFault?: (code: TerminalWireErrorCode) => void
  ): Promise<void>;
  write(addr: TerminalAddress, text: string): Promise<boolean>;
  resize(addr: TerminalAddress, cols: number, rows: number): Promise<boolean>;
  interrupt(addr: TerminalAddress): Promise<boolean>;
  close(sessionId: string): Promise<TerminalCleanup>;
  settings(): Promise<TerminalSettings>;
  saveSettings(settings: TerminalSettings): Promise<TerminalSettings>;
}

function byteLength(text: string): number {
  return encoder.encode(text).length;
}
function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
function isPhase(value: unknown): value is TerminalUiPhase {
  return value === 'pendingApproval' || value === 'starting' || value === 'running' ||
    value === 'closing' || value === 'closed' || value === 'failed';
}
function isReason(value: unknown): value is TerminalStatusReason {
  return value === 'ready' || value === 'unsupported-platform' ||
    value === 'unsupported-build' || value === 'native-launcher-missing';
}
function nonNegInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
function positiveInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}
function boundedText(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max;
}
function limitOf(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

function decodeSession(raw: unknown): TerminalSession | null {
  const x = exactData(raw, [
    'sessionId', 'profileId', 'projectId', 'projectLabel', 'profileLabel', 'phase', 'faulted', 'generation'
  ]);
  if (!x) return null;
  if (!boundedText(x.sessionId, 256) || !boundedText(x.profileId, 64) ||
      !boundedText(x.projectId, 256) || !boundedText(x.projectLabel, 256) ||
      !boundedText(x.profileLabel, 128) || !isPhase(x.phase) ||
      typeof x.faulted !== 'boolean' || !positiveInt(x.generation)) return null;
  return Object.freeze({
    sessionId: x.sessionId,
    profileId: x.profileId,
    projectId: x.projectId,
    projectLabel: x.projectLabel,
    profileLabel: x.profileLabel,
    phase: x.phase,
    faulted: x.faulted,
    generation: x.generation
  });
}

function decodeCleanup(raw: unknown): TerminalCleanup | null {
  if (!isPlainRecord(raw)) return null;
  if (raw.status === 'released') {
    const x = exactData(raw, ['status', 'restartRequired']);
    if (!x || x.restartRequired !== false) return null;
    return Object.freeze({ status: 'released' as const, restartRequired: false as const });
  }
  if (raw.status === 'unconfirmed') {
    const x = exactData(raw, ['status', 'restartRequired', 'code']);
    if (!x || x.restartRequired !== true || x.code !== 'terminal-cleanup-unconfirmed') return null;
    return Object.freeze({
      status: 'unconfirmed' as const,
      restartRequired: true as const,
      code: 'terminal-cleanup-unconfirmed' as const
    });
  }
  return null;
}

/** Strict decoder for one attach NDJSON frame; malformed frames are rejected, never coerced. */
export function decodeAttachEvent(raw: unknown): TerminalAttachEvent | null {
  if (!isPlainRecord(raw)) return null;
  switch (raw.type) {
    case 'attached': {
      const x = exactData(raw, ['type', 'session', 'gap']);
      if (!x || x.type !== 'attached' || typeof x.gap !== 'boolean') return null;
      const session = decodeSession(x.session);
      if (!session) return null;
      return Object.freeze({ type: 'attached' as const, session, gap: x.gap });
    }
    case 'buffer': {
      const x = exactData(raw, ['type', 'text']);
      if (!x || typeof x.text !== 'string' || byteLength(x.text) > TERMINAL_BUFFER_BYTES) return null;
      return Object.freeze({ type: 'buffer' as const, text: x.text });
    }
    case 'output': {
      const x = exactData(raw, ['type', 'seq', 'text']);
      if (!x || !positiveInt(x.seq) || typeof x.text !== 'string' ||
          byteLength(x.text) > TERMINAL_OUTPUT_BYTES) return null;
      return Object.freeze({ type: 'output' as const, seq: x.seq, text: x.text });
    }
    case 'state': {
      const x = exactData(raw, ['type', 'phase', 'faulted']);
      if (!x || !isPhase(x.phase) || typeof x.faulted !== 'boolean') return null;
      return Object.freeze({ type: 'state' as const, phase: x.phase, faulted: x.faulted });
    }
    case 'closed': {
      const x = exactData(raw, ['type', 'phase', 'cleanup']);
      if (!x || !isPhase(x.phase)) return null;
      const cleanup = decodeCleanup(x.cleanup);
      if (!cleanup) return null;
      return Object.freeze({ type: 'closed' as const, phase: x.phase, cleanup });
    }
    default:
      return null;
  }
}

function decodeActivity(raw: unknown): TerminalActivitySnapshot | null {
  const x = exactData(raw, ['state', 'pendingApprovals', 'starting', 'running', 'closing']);
  if (!x || x.state !== 'known') return null;
  const { pendingApprovals, starting, running, closing } = x;
  if (!nonNegInt(pendingApprovals) || !nonNegInt(starting) ||
      !nonNegInt(running) || !nonNegInt(closing)) return null;
  return Object.freeze({ state: 'known' as const, pendingApprovals, starting, running, closing });
}

function decodeStatus(raw: unknown): TerminalAvailability | null {
  const x = exactData(raw, ['status', 'available', 'reason', 'profiles', 'activity']);
  if (!x || x.status !== 'ok' || typeof x.available !== 'boolean' ||
      !isReason(x.reason) || !Array.isArray(x.profiles)) return null;
  if (x.available !== (x.reason === 'ready')) return null;
  const activity = decodeActivity(x.activity);
  if (!activity) return null;
  const profiles: TerminalProfileOption[] = [];
  for (const item of x.profiles) {
    const p = exactData(item, ['profileId', 'label']);
    if (!p || !boundedText(p.profileId, 64) || !boundedText(p.label, 128)) return null;
    profiles.push(Object.freeze({ profileId: p.profileId as TerminalUiProfileId, label: p.label }));
  }
  return Object.freeze({
    available: x.available,
    reason: x.reason,
    profiles: Object.freeze(profiles),
    activity
  });
}

function decodeProjects(raw: unknown): readonly TerminalProject[] | null {
  const x = exactData(raw, ['status', 'projects']);
  if (!x || x.status !== 'ok' || !Array.isArray(x.projects)) return null;
  const projects: TerminalProject[] = [];
  for (const item of x.projects) {
    const p = exactData(item, ['projectId', 'displayName']);
    if (!p || !boundedText(p.projectId, 256) || !boundedText(p.displayName, 256)) return null;
    projects.push(Object.freeze({ projectId: p.projectId, displayName: p.displayName }));
  }
  return Object.freeze(projects);
}

function decodeSessions(raw: unknown): readonly TerminalSession[] | null {
  const x = exactData(raw, ['status', 'sessions']);
  if (!x || x.status !== 'ok' || !Array.isArray(x.sessions)) return null;
  const sessions: TerminalSession[] = [];
  for (const item of x.sessions) {
    const session = decodeSession(item);
    if (!session) return null;
    sessions.push(session);
  }
  return Object.freeze(sessions);
}

function decodeCreate(raw: unknown): TerminalCreateOutcome | null {
  const x = exactData(raw, ['status', 'outcome', 'session']);
  if (!x || x.status !== 'ok' || (x.outcome !== 'pending' && x.outcome !== 'replayed')) return null;
  const session = decodeSession(x.session);
  if (!session) return null;
  return Object.freeze({ outcome: x.outcome, session });
}

function decodeAccepted(raw: unknown): boolean | null {
  const x = exactData(raw, ['status', 'accepted']);
  if (!x || x.status !== 'ok' || typeof x.accepted !== 'boolean') return null;
  return x.accepted;
}

function decodeClose(raw: unknown): TerminalCleanup | null {
  const x = exactData(raw, ['status', 'cleanup']);
  if (!x || x.status !== 'ok') return null;
  return decodeCleanup(x.cleanup);
}

function decodeSettings(raw: unknown): TerminalSettings | null {
  const x = exactData(raw, ['status', 'settings']);
  if (!x || x.status !== 'ok') return null;
  return decodeTerminalSettings(x.settings);
}

export function createTerminalClient(options: TerminalClientOptions = {}): TerminalClient {
  const fetchImpl = options.fetchImpl ?? fetch;
  const maxFrameBytes = limitOf(options.maxFrameBytes, TERMINAL_CLIENT_LIMITS.maxFrameBytes);
  const maxStreamBufferBytes = limitOf(options.maxStreamBufferBytes, TERMINAL_CLIENT_LIMITS.maxStreamBufferBytes);
  let token: string | null = null;

  function authHeaders(): Record<string, string> {
    return { 'content-type': 'application/json', 'x-ws-token': token as string };
  }
  function unavailable(): TerminalClientFailure {
    return new TerminalClientFailure('ERR_TERMINAL_UNAVAILABLE');
  }
  async function parseFailure(response: Response): Promise<TerminalClientFailure> {
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(await response.text()) as unknown;
    } catch {
      parsed = null;
    }
    if (isPlainRecord(parsed) && typeof parsed.errorCode === 'string' &&
        Object.hasOwn(TERMINAL_ERROR_MESSAGES, parsed.errorCode)) {
      return new TerminalClientFailure(parsed.errorCode as TerminalWireErrorCode);
    }
    if (response.status === 404) return new TerminalClientFailure('ERR_TERMINAL_DISABLED');
    return unavailable();
  }
  async function readJson(response: Response): Promise<unknown> {
    let text: string;
    try {
      text = await response.text();
    } catch {
      throw unavailable();
    }
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw unavailable();
    }
  }
  async function requestJson(action: string, body: unknown): Promise<Record<string, unknown>> {
    if (token === null) throw new TerminalClientFailure('ERR_TERMINAL_DISABLED');
    let response: Response;
    try {
      response = await fetchImpl(API_BASE + action, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify(body),
        credentials: 'omit',
        cache: 'no-store',
        redirect: 'error'
      });
    } catch {
      throw unavailable();
    }
    if (response.status !== 200) throw await parseFailure(response);
    const parsed = await readJson(response);
    if (!isPlainRecord(parsed) || parsed.status !== 'ok') throw unavailable();
    return parsed;
  }
  function expect<T>(value: T | null): T {
    if (value === null) throw unavailable();
    return value;
  }

  const api: TerminalClient = {
    async bootstrap(): Promise<void> {
      let response: Response;
      try {
        response = await fetchImpl(TOKEN_PATH, {
          method: 'GET',
          credentials: 'omit',
          cache: 'no-store',
          redirect: 'error'
        });
      } catch {
        token = null;
        throw unavailable();
      }
      if (response.status === 404) {
        token = null;
        throw new TerminalClientFailure('ERR_TERMINAL_DISABLED');
      }
      if (response.status !== 200) {
        token = null;
        throw await parseFailure(response);
      }
      const parsed = await readJson(response);
      if (!isPlainRecord(parsed) || !boundedText(parsed.token, 4096)) {
        token = null;
        throw new TerminalClientFailure('ERR_TERMINAL_DISABLED');
      }
      token = parsed.token;
    },

    async status(): Promise<TerminalAvailability> {
      return expect(decodeStatus(await requestJson('status', {})));
    },

    async projects(): Promise<readonly TerminalProject[]> {
      return expect(decodeProjects(await requestJson('projects', {})));
    },

    async sessions(): Promise<readonly TerminalSession[]> {
      return expect(decodeSessions(await requestJson('sessions', {})));
    },

    async create(intent): Promise<TerminalCreateOutcome> {
      return expect(decodeCreate(await requestJson('create', {
        projectId: intent.projectId,
        profileId: intent.profileId,
        operationId: intent.operationId
      })));
    },

    async attach(addr, onEvent, signal, onFault): Promise<void> {
      if (token === null) throw new TerminalClientFailure('ERR_TERMINAL_DISABLED');
      if (signal?.aborted) return;
      let response: Response;
      try {
        response = await fetchImpl(API_BASE + 'attach', {
          method: 'POST',
          headers: authHeaders(),
          body: JSON.stringify({ sessionId: addr.sessionId, generation: addr.generation }),
          credentials: 'omit',
          cache: 'no-store',
          redirect: 'error',
          signal
        });
      } catch {
        if (signal?.aborted) return;
        throw unavailable();
      }
      if (response.status !== 200) throw await parseFailure(response);
      if (!response.body) throw unavailable();

      const reader = response.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';
      let lastSeq = 0;
      let haveSeq = false;
      let closed = false;
      let aborted = false;
      const onAbort = (): void => {
        aborted = true;
        void reader.cancel().catch(() => undefined);
      };
      signal?.addEventListener('abort', onAbort, { once: true });

      try {
        while (!closed && !aborted) {
          let chunk: ReadableStreamReadResult<Uint8Array>;
          try {
            chunk = await reader.read();
          } catch {
            if (aborted || signal?.aborted) return;
            throw unavailable();
          }
          if (chunk.done) {
            if (aborted || signal?.aborted || closed) return;
            throw unavailable();
          }
          const piece = decoder.decode(chunk.value, { stream: true });
          if (piece.length === 0) continue;
          buffer += piece;
          if (buffer.indexOf('\n') < 0 && byteLength(buffer) > maxStreamBufferBytes) throw unavailable();
          for (;;) {
            const newline = buffer.indexOf('\n');
            if (newline < 0) break;
            const line = buffer.slice(0, newline);
            buffer = buffer.slice(newline + 1);
            if (line.trim().length === 0) continue;
            if (byteLength(line) > maxFrameBytes) throw unavailable();
            let parsed: unknown;
            try {
              parsed = JSON.parse(line) as unknown;
            } catch {
              throw unavailable();
            }
            const event = decodeAttachEvent(parsed);
            if (!event) throw unavailable();
            if (event.type === 'output') {
              if (!haveSeq) {
                haveSeq = true;
                lastSeq = event.seq - 1;
              }
              if (event.seq !== lastSeq + 1) {
                onFault?.('ERR_TERMINAL_UNAVAILABLE');
                continue;
              }
              lastSeq = event.seq;
            }
            onEvent(event);
            if (event.type === 'closed') {
              closed = true;
              break;
            }
          }
          if (!closed && byteLength(buffer) > maxStreamBufferBytes) throw unavailable();
        }
      } finally {
        signal?.removeEventListener('abort', onAbort);
        try {
          await reader.cancel();
        } catch {
          // Reader already closed or cancelled.
        }
      }
      if (!closed && !aborted && !signal?.aborted) throw unavailable();
    },

    async write(addr, text): Promise<boolean> {
      return expect(decodeAccepted(await requestJson('write', {
        sessionId: addr.sessionId, generation: addr.generation, text
      })));
    },

    async resize(addr, cols, rows): Promise<boolean> {
      return expect(decodeAccepted(await requestJson('resize', {
        sessionId: addr.sessionId, generation: addr.generation, cols, rows
      })));
    },

    async interrupt(addr): Promise<boolean> {
      return expect(decodeAccepted(await requestJson('interrupt', {
        sessionId: addr.sessionId, generation: addr.generation
      })));
    },

    async close(sessionId): Promise<TerminalCleanup> {
      return expect(decodeClose(await requestJson('close', { sessionId })));
    },

    async settings(): Promise<TerminalSettings> {
      return expect(decodeSettings(await requestJson('settings', {})));
    },

    async saveSettings(settings): Promise<TerminalSettings> {
      return expect(decodeSettings(await requestJson('settings-save', {
        defaultProfileId: settings.defaultProfileId,
        followActiveProject: settings.followActiveProject,
        fontSize: settings.fontSize,
        cursorBlink: settings.cursorBlink
      })));
    }
  };
  return Object.freeze(api);
}
