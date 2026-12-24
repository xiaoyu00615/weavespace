/**
 * Shell-side deactivation guard for the terminal plugin.
 *
 * Before disabling `weavespace.terminal`, Shell asks the trusted Host for its
 * read-only activity counters. Any pending approval, starting, running or
 * closing session blocks deactivation; unknown/unreachable Host states fail
 * closed. No token is stored, logged or returned; no DOM bridge is involved.
 */

export const TERMINAL_GUARD_TIMEOUT_MS = 1500;
export const TERMINAL_DEACTIVATE_BLOCKED_CODE = 'ERR_TERMINAL_DEACTIVATE_BLOCKED' as const;
export const TERMINAL_GUARD_UNAVAILABLE_CODE = 'ERR_TERMINAL_GUARD_UNAVAILABLE' as const;
export const TERMINAL_DEACTIVATE_RACE_CODE = 'ERR_TERMINAL_DEACTIVATE_RACE' as const;
export const TERMINAL_DEACTIVATE_ROLLBACK_FAILED_CODE = 'ERR_TERMINAL_DEACTIVATE_ROLLBACK_FAILED' as const;
export const TERMINAL_DEACTIVATE_BLOCKED_REASON = '终端仍有会话或等待审批，请先在终端面板结束全部会话';
export const TERMINAL_GUARD_UNAVAILABLE_REASON = '无法确认终端会话状态，已拒绝停用，请稍后重试';
export const TERMINAL_DEACTIVATE_RACE_REASON = '停用期间检测到终端会话或状态无法确认，已取消停用，请核对后重试';
export const TERMINAL_DEACTIVATE_ROLLBACK_FAILED_REASON = '停用结果未确认，请刷新并核对插件状态与终端会话';

export type TerminalDeactivationGuardResult =
  | Readonly<{ ok: true; decision: 'allow'; reason: 'idle' | 'disabled' }>
  | Readonly<{ ok: false; decision: 'busy'; errorCode: typeof TERMINAL_DEACTIVATE_BLOCKED_CODE; reason: string }>
  | Readonly<{ ok: false; decision: 'unavailable'; errorCode: typeof TERMINAL_GUARD_UNAVAILABLE_CODE; reason: string }>;

export interface TerminalDeactivationGuardPort {
  check(signal?: AbortSignal): Promise<TerminalDeactivationGuardResult>;
  canDeactivate(): boolean;
  noteActivated(): void;
}

export interface TerminalDeactivationGuardOptions {
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
  readonly isActive?: () => boolean;
}

const ALLOW_IDLE: TerminalDeactivationGuardResult = Object.freeze({
  ok: true, decision: 'allow', reason: 'idle'
});
const ALLOW_DISABLED: TerminalDeactivationGuardResult = Object.freeze({
  ok: true, decision: 'allow', reason: 'disabled'
});
const BLOCKED: TerminalDeactivationGuardResult = Object.freeze({
  ok: false, decision: 'busy',
  errorCode: TERMINAL_DEACTIVATE_BLOCKED_CODE,
  reason: TERMINAL_DEACTIVATE_BLOCKED_REASON
});
const UNAVAILABLE: TerminalDeactivationGuardResult = Object.freeze({
  ok: false, decision: 'unavailable',
  errorCode: TERMINAL_GUARD_UNAVAILABLE_CODE,
  reason: TERMINAL_GUARD_UNAVAILABLE_REASON
});

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
function nonNegInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}
function idleActivity(raw: unknown): 'idle' | 'busy' | null {
  if (!isPlainRecord(raw)) return null;
  const keys = Object.keys(raw);
  const hasState = Object.prototype.hasOwnProperty.call(raw, 'state');
  if (keys.length !== (hasState ? 5 : 4)) return null;
  if (hasState && raw.state !== 'known') return null;
  const fields = ['pendingApprovals', 'starting', 'running', 'closing'] as const;
  const allowed = new Set<string>(hasState ? ['state', ...fields] : [...fields]);
  if (keys.some(key => !allowed.has(key))) return null;
  let total = 0;
  for (const field of fields) {
    const value = raw[field];
    if (!nonNegInt(value)) return null;
    total += value;
  }
  return total === 0 ? 'idle' : 'busy';
}
function defaultFetch(): typeof fetch | null {
  try {
    return typeof fetch === 'function' ? fetch : null;
  } catch {
    return null;
  }
}

export function createTerminalDeactivationGuard(
  options: TerminalDeactivationGuardOptions = {}
): TerminalDeactivationGuardPort {
  const timeoutMs = typeof options.timeoutMs === 'number' && Number.isSafeInteger(options.timeoutMs) &&
    options.timeoutMs >= 1 && options.timeoutMs <= 120000 ? options.timeoutMs : TERMINAL_GUARD_TIMEOUT_MS;
  const isActive = typeof options.isActive === 'function' ? options.isActive : () => false;
  let everActivated = false;
  let snapshot: 'unknown' | 'idle' | 'busy' = 'unknown';

  function canDeactivate(): boolean {
    if (!everActivated) {
      try {
        if (isActive() !== true) return true;
      } catch {
        return false;
      }
    }
    return snapshot === 'idle';
  }
  function noteActivated(): void {
    everActivated = true;
    snapshot = 'unknown';
  }

  async function check(signal?: AbortSignal): Promise<TerminalDeactivationGuardResult> {
    snapshot = 'unknown';
    if (signal?.aborted) return UNAVAILABLE;
    const fetchImpl = options.fetchImpl ?? defaultFetch();
    if (typeof fetchImpl !== 'function') return UNAVAILABLE;
    const controller = new AbortController();
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const tokenResponse = await fetchImpl('/api/session-token', {
        method: 'GET',
        credentials: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        signal: controller.signal
      });
      if (!tokenResponse || !tokenResponse.ok) return UNAVAILABLE;
      const tokenBody: unknown = await tokenResponse.json();
      if (!isPlainRecord(tokenBody) || typeof tokenBody.token !== 'string' || tokenBody.token.length === 0 ||
          tokenBody.token.length > 4096) return UNAVAILABLE;
      const token = tokenBody.token;
      const guardResponse = await fetchImpl('/api/terminal/guard', {
        method: 'POST',
        credentials: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        headers: { 'content-type': 'application/json', 'x-ws-token': token },
        body: '{}',
        signal: controller.signal
      });
      if (!guardResponse) return UNAVAILABLE;
      if (guardResponse.status === 404) {
        snapshot = 'idle';
        return ALLOW_DISABLED;
      }
      if (!guardResponse.ok) return UNAVAILABLE;
      const body: unknown = await guardResponse.json();
      if (!isPlainRecord(body) || body.status !== 'ok' || body.state !== 'known') return UNAVAILABLE;
      const activity = idleActivity(body.activity);
      if (activity === null) return UNAVAILABLE;
      if (activity === 'busy') {
        snapshot = 'busy';
        return BLOCKED;
      }
      snapshot = 'idle';
      return ALLOW_IDLE;
    } catch {
      return UNAVAILABLE;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  }

  return { check, canDeactivate, noteActivated };
}
