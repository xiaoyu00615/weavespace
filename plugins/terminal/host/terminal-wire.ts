import {
  decodeTerminalAddressRequest,
  decodeTerminalCloseRequest,
  decodeTerminalCreateIntent,
  decodeTerminalEmptyRequest,
  decodeTerminalResizeRequest,
  decodeTerminalSettingsSaveRequest,
  decodeTerminalWriteRequest,
  type TerminalAddressRequest,
  type TerminalCloseRequest,
  type TerminalCreateIntent,
  type TerminalEmptyRequest,
  type TerminalResizeRequest,
  type TerminalSettings,
  type TerminalWireErrorCode,
  type TerminalWriteRequest
} from '../../../packages/contracts/terminal.ts';

export type TerminalAction =
  'status' | 'projects' | 'sessions' | 'create' | 'attach' | 'write' | 'resize' | 'interrupt' | 'close' |
  'settings' | 'settings-save';

export type TerminalActionValue =
  | TerminalEmptyRequest | TerminalCreateIntent | TerminalAddressRequest
  | TerminalWriteRequest | TerminalResizeRequest | TerminalCloseRequest | TerminalSettings;

export type TerminalDecoded =
  | Readonly<{ok: true; value: TerminalActionValue}>
  | Readonly<{ok: false; errorCode: 'ERR_TERMINAL_INVALID'}>;

export type TerminalWireReply = Readonly<{httpStatus: number; body: unknown}>;

const INVALID = Object.freeze({ok: false as const, errorCode: 'ERR_TERMINAL_INVALID' as const});

/** Exact request-body decoding for one action. No coercion, getters or raw field echo. */
export function decodeTerminalAction(action: unknown, body: unknown): TerminalDecoded {
  if (typeof action !== 'string') return INVALID;
  switch (action) {
    case 'status':
    case 'projects':
    case 'sessions':
    case 'settings': {
      const value = decodeTerminalEmptyRequest(body);
      return value ? Object.freeze({ok: true as const, value}) : INVALID;
    }
    case 'settings-save': {
      const value = decodeTerminalSettingsSaveRequest(body);
      return value ? Object.freeze({ok: true as const, value}) : INVALID;
    }
    case 'create': {
      const value = decodeTerminalCreateIntent(body);
      // T6 offers only cmd and Windows PowerShell 5.1; PS7 stays in the type for later.
      if (!value || (value.profileId !== 'cmd' && value.profileId !== 'windows-powershell-5.1')) return INVALID;
      return Object.freeze({ok: true as const, value});
    }
    case 'attach':
    case 'interrupt': {
      const value = decodeTerminalAddressRequest(body);
      return value ? Object.freeze({ok: true as const, value}) : INVALID;
    }
    case 'write': {
      const value = decodeTerminalWriteRequest(body);
      return value ? Object.freeze({ok: true as const, value}) : INVALID;
    }
    case 'resize': {
      const value = decodeTerminalResizeRequest(body);
      return value ? Object.freeze({ok: true as const, value}) : INVALID;
    }
    case 'close': {
      const value = decodeTerminalCloseRequest(body);
      return value ? Object.freeze({ok: true as const, value}) : INVALID;
    }
    default:
      return INVALID;
  }
}

export function terminalOk(extra: Readonly<Record<string, unknown>> = {}): Readonly<Record<string, unknown>> {
  return Object.freeze({...extra, status: 'ok' as const});
}

export function terminalFail(errorCode: TerminalWireErrorCode): Readonly<{status: 'error'; errorCode: TerminalWireErrorCode}> {
  return Object.freeze({status: 'error' as const, errorCode});
}

/** Fixed HTTP mapping for structured terminal wire errors. */
export function terminalHttpStatus(code: unknown): number {
  switch (code) {
    case 'ERR_TERMINAL_FORBIDDEN':
    case 'ERR_TERMINAL_PROJECT_UNAVAILABLE':
      return 403;
    case 'ERR_TERMINAL_INVALID':
      return 400;
    case 'ERR_TERMINAL_NOT_FOUND':
    case 'ERR_TERMINAL_DISABLED':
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
