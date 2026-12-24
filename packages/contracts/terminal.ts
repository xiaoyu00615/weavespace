/** Non-executing terminal request syntax. Host authorization is a separate future gate. */
export const TERMINAL_EXECUTION_DEFAULT = false as const;
export type TerminalProfileId = 'cmd' | 'windows-powershell-5.1' | 'powershell-7';
export type TerminalCreateIntent = Readonly<{
  projectId: string;
  profileId: TerminalProfileId;
  operationId: string;
}>;
export type TerminalActivitySnapshot = Readonly<{
  state: 'known';
  pendingApprovals: number;
  starting: number;
  running: number;
  closing: number;
}>;

/** Read exact own enumerable data fields, without coercing or invoking getters. */
/** @internal Shared terminal-only shape reader; not exported from the contracts barrel. */
export function exactData(raw: unknown, keys: readonly string[]): Record<string, unknown> | null {
  try {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const proto = Object.getPrototypeOf(raw);
    if (proto !== Object.prototype && proto !== null) return null;
    if (Reflect.ownKeys(raw).length !== keys.length) return null;
    const values: Record<string, unknown> = Object.create(null);
    for (const key of keys) {
      const field = Object.getOwnPropertyDescriptor(raw, key);
      if (!field || !field.enumerable || !('value' in field)) return null;
      values[key] = field.value;
    }
    return values;
  } catch {
    return null;
  }
}

/** @internal Terminal-only opaque identity syntax, not an authorization check. */
export function opaqueId(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max &&
    value.trim() === value && !/[\u0000-\u001f\u007f/\\:]/.test(value);
}

export function decodeTerminalCreateIntent(raw: unknown): TerminalCreateIntent | null {
  const values = exactData(raw, ['projectId', 'profileId', 'operationId']);
  if (!values) return null;
  const { projectId, profileId, operationId } = values;
  // Same 128-character opaque project transport bound as the AI grant contract.
  // Actual managed project membership/root identity must be resolved by Host.
  if (!opaqueId(projectId, 128) || !opaqueId(operationId, 256)) return null;
  if (profileId !== 'cmd' && profileId !== 'windows-powershell-5.1' && profileId !== 'powershell-7') return null;
  return Object.freeze({ projectId, profileId, operationId });
}

/** Pure projection only: caller must supply a fresh authoritative Host snapshot. */
export function canDeactivateTerminal(raw: unknown): boolean {
  const values = exactData(raw, ['state', 'pendingApprovals', 'starting', 'running', 'closing']);
  return values !== null && values.state === 'known' &&
    values.pendingApprovals === 0 && values.starting === 0 &&
    values.running === 0 && values.closing === 0;
}

/* ---------------- T6-2 wire constants, types and exact request decoders ---------------- */

export const TERMINAL_UI_LIMITS = Object.freeze({maxActive: 8, maxRecords: 64} as const);
export const TERMINAL_BUFFER_BYTES = 65536;
export const TERMINAL_INPUT_BYTES = 4096;
export const TERMINAL_OUTPUT_BYTES = 131072;
export const TERMINAL_APPROVAL_TTL_MS = 60000;
export const TERMINAL_SHUTDOWN_MS = 15000;

export type TerminalUiProfileId = 'cmd' | 'windows-powershell-5.1';
export type TerminalProfileOption = Readonly<{profileId: TerminalUiProfileId; label: string}>;
export const TERMINAL_PROFILES: readonly TerminalProfileOption[] = Object.freeze([
  Object.freeze({profileId: 'cmd', label: 'CMD'}),
  Object.freeze({profileId: 'windows-powershell-5.1', label: 'Windows PowerShell 5.1'})
]);

export type TerminalStatusReason =
  | 'ready' | 'unsupported-platform' | 'unsupported-build' | 'native-launcher-missing';

export type TerminalWireErrorCode =
  | 'ERR_TERMINAL_DISABLED'
  | 'ERR_TERMINAL_FORBIDDEN'
  | 'ERR_TERMINAL_INVALID'
  | 'ERR_TERMINAL_NOT_FOUND'
  | 'ERR_TERMINAL_NOT_RUNNING'
  | 'ERR_TERMINAL_PROJECT_UNAVAILABLE'
  | 'ERR_TERMINAL_CONFLICT'
  | 'ERR_TERMINAL_CAPACITY'
  | 'ERR_TERMINAL_BUSY'
  | 'ERR_TERMINAL_UNAVAILABLE'
  | 'ERR_TERMINAL_SETTINGS_SAVE_FAILED';

export const TERMINAL_ERROR_MESSAGES: Readonly<Record<TerminalWireErrorCode, string>> = Object.freeze({
  ERR_TERMINAL_DISABLED: '终端服务未启用',
  ERR_TERMINAL_FORBIDDEN: '请求被拒绝',
  ERR_TERMINAL_INVALID: '请求参数无效',
  ERR_TERMINAL_NOT_FOUND: '会话不存在或不可用',
  ERR_TERMINAL_NOT_RUNNING: '会话当前无法操作',
  ERR_TERMINAL_PROJECT_UNAVAILABLE: '项目已不可用或授权已撤销',
  ERR_TERMINAL_CONFLICT: '操作编号存在冲突',
  ERR_TERMINAL_CAPACITY: '终端会话数量已达上限',
  ERR_TERMINAL_BUSY: '已有待确认的终端请求，请先完成本机确认',
  ERR_TERMINAL_UNAVAILABLE: '终端当前不可用',
  ERR_TERMINAL_SETTINGS_SAVE_FAILED: '终端设置无法保存，请稍后重试'
});

/** Fixed user-facing text for a wire error code; never includes raw exception text. */
export function terminalErrorMessage(code: unknown): string {
  return typeof code === 'string' && Object.hasOwn(TERMINAL_ERROR_MESSAGES, code)
    ? TERMINAL_ERROR_MESSAGES[code as TerminalWireErrorCode]
    : '操作未完成，请稍后重试';
}

export type TerminalEmptyRequest = Readonly<Record<string, never>>;
export type TerminalAddressRequest = Readonly<{sessionId: string; generation: number}>;
export type TerminalCloseRequest = Readonly<{sessionId: string}>;
export type TerminalWriteRequest = Readonly<{sessionId: string; generation: number; text: string}>;
export type TerminalResizeRequest = Readonly<{sessionId: string; generation: number; cols: number; rows: number}>;

const EMPTY_REQUEST: TerminalEmptyRequest = Object.freeze({});

function utf8ByteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

export function validTerminalInput(text: unknown): text is string {
  return typeof text === 'string' && text.length > 0 && text.length <= TERMINAL_INPUT_BYTES &&
    utf8ByteLength(text) <= TERMINAL_INPUT_BYTES;
}

export function validTerminalSize(cols: unknown, rows: unknown): boolean {
  return typeof cols === 'number' && Number.isInteger(cols) && cols >= 2 && cols <= 500 &&
    typeof rows === 'number' && Number.isInteger(rows) && rows >= 2 && rows <= 200;
}

function decodeAddress(raw: unknown, keys: readonly string[]): TerminalAddressRequest | null {
  const x = exactData(raw, keys);
  return x && opaqueId(x.sessionId, 256) && typeof x.generation === 'number' &&
    Number.isSafeInteger(x.generation) && x.generation > 0
    ? Object.freeze({sessionId: x.sessionId, generation: x.generation})
    : null;
}

export function decodeTerminalEmptyRequest(raw: unknown): TerminalEmptyRequest | null {
  return exactData(raw, []) ? EMPTY_REQUEST : null;
}

export function decodeTerminalAddressRequest(raw: unknown): TerminalAddressRequest | null {
  return decodeAddress(raw, ['sessionId', 'generation']);
}

export function decodeTerminalCloseRequest(raw: unknown): TerminalCloseRequest | null {
  const x = exactData(raw, ['sessionId']);
  return x && opaqueId(x.sessionId, 256) ? Object.freeze({sessionId: x.sessionId}) : null;
}

export function decodeTerminalWriteRequest(raw: unknown): TerminalWriteRequest | null {
  const x = exactData(raw, ['sessionId', 'generation', 'text']);
  return x && opaqueId(x.sessionId, 256) && typeof x.generation === 'number' &&
    Number.isSafeInteger(x.generation) && x.generation > 0 && validTerminalInput(x.text)
    ? Object.freeze({sessionId: x.sessionId, generation: x.generation, text: x.text})
    : null;
}

export function decodeTerminalResizeRequest(raw: unknown): TerminalResizeRequest | null {
  const x = exactData(raw, ['sessionId', 'generation', 'cols', 'rows']);
  return x && opaqueId(x.sessionId, 256) && typeof x.generation === 'number' &&
    Number.isSafeInteger(x.generation) && x.generation > 0 && validTerminalSize(x.cols, x.rows)
    ? Object.freeze({sessionId: x.sessionId, generation: x.generation, cols: x.cols as number, rows: x.rows as number})
    : null;
}

/* ---------------- T7-2 non-sensitive terminal settings ---------------- */

export type TerminalSettings = Readonly<{
  defaultProfileId: TerminalUiProfileId | null;
  followActiveProject: boolean;
  fontSize: number;
  cursorBlink: boolean;
}>;

export const TERMINAL_SETTINGS_LIMITS = Object.freeze({fontSizeMin: 12, fontSizeMax: 20} as const);
export const TERMINAL_SETTINGS_FILE_MAX_BYTES = 512;
export const TERMINAL_SETTINGS_DEFAULTS: TerminalSettings = Object.freeze({
  defaultProfileId: null,
  followActiveProject: true,
  fontSize: 13,
  cursorBlink: false
});

/** Exact four-field settings value/request decoder; no coercion, getters or extra keys. */
export function decodeTerminalSettings(raw: unknown): TerminalSettings | null {
  const x = exactData(raw, ['defaultProfileId', 'followActiveProject', 'fontSize', 'cursorBlink']);
  if (!x) return null;
  const {defaultProfileId, followActiveProject, fontSize, cursorBlink} = x;
  if (defaultProfileId !== null && defaultProfileId !== 'cmd' && defaultProfileId !== 'windows-powershell-5.1') return null;
  if (typeof followActiveProject !== 'boolean') return null;
  if (typeof fontSize !== 'number' || !Number.isSafeInteger(fontSize) ||
      fontSize < TERMINAL_SETTINGS_LIMITS.fontSizeMin || fontSize > TERMINAL_SETTINGS_LIMITS.fontSizeMax) return null;
  if (typeof cursorBlink !== 'boolean') return null;
  return Object.freeze({defaultProfileId, followActiveProject, fontSize, cursorBlink});
}

export function decodeTerminalSettingsSaveRequest(raw: unknown): TerminalSettings | null {
  return decodeTerminalSettings(raw);
}
