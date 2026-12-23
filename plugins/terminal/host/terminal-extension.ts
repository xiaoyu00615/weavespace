import type {LocalHostExtension, LocalHostExtensionRequest} from '../../../apps/server/src/local-host-extensions.ts';
import type {
  TerminalAddressRequest, TerminalCloseRequest, TerminalCreateIntent,
  TerminalResizeRequest, TerminalSettings, TerminalWriteRequest
} from '../../../packages/contracts/terminal.ts';
import type {TerminalConsole} from './terminal-console.ts';
import {decodeTerminalAction, terminalFail, type TerminalWireReply} from './terminal-wire.ts';

const PREFIX = '/api/extensions/terminal/';
const ACTIONS = new Set([
  'status', 'projects', 'sessions', 'create', 'attach', 'write', 'resize', 'interrupt', 'close',
  'settings', 'settings-save'
]);

export interface TerminalExtensionOptions {
  readonly console: TerminalConsole | null;
  readonly terminalOrigin: string;
}

type ExtensionReply = TerminalWireReply & {readonly streamHandled?: true};

function forbidden(): ExtensionReply {
  return Object.freeze({httpStatus: 403, body: terminalFail('ERR_TERMINAL_FORBIDDEN')});
}
function unavailable(): ExtensionReply {
  return Object.freeze({httpStatus: 503, body: terminalFail('ERR_TERMINAL_UNAVAILABLE')});
}

/** Trusted Host-local terminal extension. Every request rechecks exact origin/site/token. */
export function createTerminalExtension(options: TerminalExtensionOptions): LocalHostExtension {
  const controller = options.console;
  const terminalOrigin = options.terminalOrigin;
  async function handlePost(path: string, body: Record<string, unknown>, request: LocalHostExtensionRequest): Promise<ExtensionReply | null> {
    try {
      if (typeof path !== 'string' || !path.startsWith(PREFIX)) return null;
      const origin = typeof request.origin === 'string' ? request.origin : undefined;
      const secFetchSite = typeof request.secFetchSite === 'string' ? request.secFetchSite : undefined;
      if (origin !== terminalOrigin || secFetchSite !== 'same-origin' ||
          !request.isAuthorized() || request.signal.aborted) {
        return forbidden();
      }
      const action = path.slice(PREFIX.length);
      if (!ACTIONS.has(action)) {
        return Object.freeze({httpStatus: 404, body: terminalFail('ERR_TERMINAL_NOT_FOUND')});
      }
      const decoded = decodeTerminalAction(action, body);
      if (!decoded.ok) {
        return Object.freeze({httpStatus: 400, body: terminalFail('ERR_TERMINAL_INVALID')});
      }
      if (!controller) return unavailable();
      switch (action) {
        case 'status':
          return controller.status();
        case 'projects':
          return controller.projects();
        case 'sessions':
          return controller.sessions();
        case 'settings': {
          const result = await controller.settings();
          if (!request.isAuthorized() && !request.signal.aborted) return forbidden();
          return result;
        }
        case 'settings-save': {
          const result = await controller.saveSettings(decoded.value as TerminalSettings);
          if (!request.isAuthorized() && !request.signal.aborted) return forbidden();
          return result;
        }
        case 'create': {
          const result = await controller.create(decoded.value as TerminalCreateIntent);
          if (!request.isAuthorized() && !request.signal.aborted) return forbidden();
          return result;
        }
        case 'write':
          return controller.write(decoded.value as TerminalWriteRequest);
        case 'resize':
          return controller.resize(decoded.value as TerminalResizeRequest);
        case 'interrupt':
          return controller.interrupt(decoded.value as TerminalAddressRequest);
        case 'close': {
          const result = await controller.closeSession((decoded.value as TerminalCloseRequest).sessionId);
          if (!request.isAuthorized() && !request.signal.aborted) return forbidden();
          return result;
        }
        case 'attach': {
          const guarded = (event: unknown): void => {
            if (!request.isAuthorized() || request.signal.aborted) throw Error('extension disconnected');
            request.stream(event);
          };
          const result = await controller.attach(
            decoded.value as TerminalAddressRequest, guarded, request.signal
          );
          if (result.httpStatus === 200 && result.streamHandled === true) {
            return Object.freeze({httpStatus: 200, body: null, streamHandled: true as const});
          }
          if (!request.isAuthorized() && !request.signal.aborted) return forbidden();
          return result;
        }
        default:
          return Object.freeze({httpStatus: 404, body: terminalFail('ERR_TERMINAL_NOT_FOUND')});
      }
    } catch {
      return unavailable();
    }
  }
  return Object.freeze({
    handlePost,
    async close(): Promise<void> {
      await controller?.close();
    }
  });
}
