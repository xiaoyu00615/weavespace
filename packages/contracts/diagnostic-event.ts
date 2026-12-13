/** DIAG-CORE-01: renderer-safe diagnostic projection.
 * A diagnostic event is observational evidence, never a command receipt.
 * No caller-supplied display text, arbitrary module names or opaque payload.
 * Planned event names are a vocabulary, not evidence that producers exist.
 */
import type {ErrorCode} from './errors.ts';
import type {LogLevel} from './types.ts';
export const DIAGNOSTIC_RETENTION=Object.freeze({maxAgeDays:7,maxFileBytes:5*1024*1024,maxTotalBytes:35*1024*1024,maxPageSize:200,maxRecordBytes:2048});
export const DIAGNOSTIC_EVENT_RULES=Object.freeze({
 HOST_STARTING:'host',HOST_READY:'host',HOST_START_FAILED:'host',HOST_STOPPING:'host',HOST_STOPPED:'host',HOST_STOP_FAILED:'host',
 SHELL_READY:'shell',NAVIGATION_CHANGED:'shell',
 PLUGIN_REGISTERED:'plugin',PLUGIN_BLOCKED:'plugin',PLUGIN_ACTIVATED:'plugin',PLUGIN_FAILED:'plugin',PLUGIN_DEACTIVATE_BLOCKED:'plugin',PLUGIN_DEACTIVATED:'plugin',PLUGIN_DEACTIVATE_FAILED:'plugin',
 CONFIG_APPROVAL:'configuration',CONFIG_SAVE_RESULT:'configuration',CONFIG_MODE_RESULT:'configuration',PLUGIN_CHANGE_RESULT:'plugin',
 COMMAND_REJECTED:'command',COMMAND_COMPLETED:'command',COMMAND_DEDUPLICATED:'command',
 AI_REQUEST_RESULT:'ai',FILE_OPERATION_RESULT:'file',FILE_OPERATION_REPLAY:'file',
} as const);
export type DiagnosticEventName=keyof typeof DIAGNOSTIC_EVENT_RULES;
export type DiagnosticModule=typeof DIAGNOSTIC_EVENT_RULES[DiagnosticEventName];
export const DIAGNOSTIC_RESULTS=Object.freeze(['APPLIED','REJECTED','FAILED','UNKNOWN','CANCELLED','DENIED','READY','UNAVAILABLE','CONFLICT','INVALID','COMPLETED','REGISTERED','BLOCKED_DEPENDENCY','ACTIVE','QUARANTINED','INACTIVE','STARTING','STOPPING','STOPPED','APPROVED','APPROVAL_TIMEOUT','APPROVAL_UNAVAILABLE','BUSY'] as const);
export type DiagnosticResult=typeof DIAGNOSTIC_RESULTS[number];
export type DiagnosticCommand='document.open'|'document.applyEdit'|'document.save';
export type DiagnosticDestination='projects'|'trash'|'plugins'|'diagnostics'|'profile'|'extension';
export interface DiagnosticEvent {
 readonly schemaVersion:1;
 readonly timestamp:string;
 readonly level:LogLevel;
 readonly module:DiagnosticModule;
 readonly event:DiagnosticEventName;
 readonly runId:string;
 /** Explicit renderer observation; absent for existing Host projections. */
 readonly source?:'shell';
 readonly traceId?:string;
 readonly operationId?:string;
 readonly result?:DiagnosticResult;
 readonly errorCode?:ErrorCode;
 readonly durationMs?:number;
 readonly pluginId?:string;
 readonly commandType?:DiagnosticCommand;
 readonly destination?:DiagnosticDestination;
 readonly action?:'enable'|'disable'|'provider-save'|'approval-mode'|'create-file'|'create-directory'|'rename'|'move'|'copy'|'trash'|'restore'|'send-text'|'send-images'|'cancel-request';
}
