import type {AiApprovedParameterView} from './ai-approved-parameter-view.ts';
import type {AiProviderProtocol} from './ai-provider-catalog.ts';
import type {AiProviderCatalogV2} from './ai-provider-catalog.ts';
/** Renderer-safe management port; independent of project selection.
 * A Host must opt in only after trusted management admission is implemented.
 * No readable secrets, vault handles, arbitrary network fetch or credential references.
 */
export type AiProviderApprovalMode='strict'|'personal';
export interface AiProviderSettingsState {
 /** Read-only, selected by trusted Host startup; absent means legacy strict. */
 readonly approvalMode?:AiProviderApprovalMode;
 readonly approvalModeEditable?:boolean;
 readonly approvalModeRemembered?:boolean;
 readonly approvedParameters?:readonly AiApprovedParameterView[];
 readonly catalog:AiProviderCatalogV2;
 readonly revision:string|null;
 readonly configuredProviderIds:readonly string[];
 readonly canSave:boolean;
}
export type AiProviderKeyEdit =
 | {readonly providerId:string;readonly operation:'set';readonly secret:string}
 | {readonly providerId:string;readonly operation:'clear'};
export type AiProviderOperationPhase='approval'|'connecting'|'persisting';
export interface AiProviderOperationOptions {
 readonly signal?:AbortSignal;
 readonly expectedApprovalMode?:AiProviderApprovalMode;
 readonly onPhase?:(phase:AiProviderOperationPhase)=>void;
}
export type AiProviderSettingsSaveResult =
 | {readonly status:'ready';readonly state:AiProviderSettingsState}
 | {readonly status:'conflict'|'denied'|'invalid'|'unavailable'|'unknown'|'cancelled'|'approval-timeout'|'approval-unavailable'};
export type AiProviderProbeRequest={
 readonly providerId:string;
 readonly protocol:AiProviderProtocol;
 readonly baseUrl:string;
 readonly expectedRevision:string|null;
 readonly credential:{readonly source:'saved'}|{readonly source:'draft';readonly secret:string};
} & ({readonly operation:'discover'}|{readonly operation:'test';readonly modelId:string});
export type AiProviderProbeFailure='denied'|'cancelled'|'approval-timeout'|'approval-unavailable'|'conflict'|'invalid'|'missing-key'|'auth'|'forbidden'|'not-found'|'rate-limit'|'payment'|'network'|'timeout'|'protocol'|'provider'|'unavailable'|'limit'|'busy';
export const AI_PROVIDER_NETWORK_CODES=['ENOTFOUND','EAI_AGAIN','ECONNREFUSED','ECONNRESET','ECONNABORTED','ETIMEDOUT','EHOSTUNREACH','ENETUNREACH','EPIPE','UND_ERR_CONNECT_TIMEOUT','UND_ERR_HEADERS_TIMEOUT','UND_ERR_BODY_TIMEOUT','UND_ERR_SOCKET','UND_ERR_RES_CONTENT_LENGTH_MISMATCH','CERT_HAS_EXPIRED','CERT_NOT_YET_VALID','DEPTH_ZERO_SELF_SIGNED_CERT','SELF_SIGNED_CERT_IN_CHAIN','UNABLE_TO_VERIFY_LEAF_SIGNATURE','UNABLE_TO_GET_ISSUER_CERT','UNABLE_TO_GET_ISSUER_CERT_LOCALLY','ERR_TLS_CERT_ALTNAME_INVALID','ERR_SSL_WRONG_VERSION_NUMBER','ERR_TLS_HANDSHAKE_TIMEOUT','UNKNOWN_NETWORK'] as const;
export type AiProviderNetworkCode=typeof AI_PROVIDER_NETWORK_CODES[number];
/** Only bounded scalar diagnostics; never raw remote text, headers, credentials or stack. */
export const AI_PROVIDER_PROTOCOL_CODES=['SSE_ADAPTER_CONFLICT','SSE_CONTENT_TYPE','SSE_NO_BODY','SSE_INVALID_JSON','SSE_INVALID_FRAME','SSE_REMOTE_ERROR','SSE_CHOICES','SSE_DELTA_SHAPE','SSE_DELTA_FIELDS','SSE_DELTA_VALUE','SSE_FINISH_REASON','SSE_DONE_BEFORE_STOP','SSE_FRAME_AFTER_STOP','SSE_MISSING_DONE','SSE_INVALID_LINE','SSE_STREAM_READ','SSE_EMPTY_ANSWER','MODELS_NO_BODY','MODELS_CONTENT_TYPE','MODELS_INVALID_JSON','MODELS_INVALID_SHAPE','MODELS_INVALID_ID','MODELS_STREAM_READ'] as const;
export type AiProviderProtocolCode=typeof AI_PROVIDER_PROTOCOL_CODES[number];
export interface AiProviderProbeDiagnostic {
 readonly protocolCode?:AiProviderProtocolCode;
 readonly adapterId?:string;
 readonly elapsedMs:number;
 readonly httpStatus?:number;
 readonly networkCode?:AiProviderNetworkCode;
}
export function parseAiProviderProbeDiagnostic(value:unknown):AiProviderProbeDiagnostic|undefined{
 if(!value||typeof value!=='object'||Array.isArray(value))return undefined;
 const v=value as Record<string,unknown>;
 if(typeof v.elapsedMs!=='number'||!Number.isSafeInteger(v.elapsedMs)||v.elapsedMs<0||v.elapsedMs>600_000)return undefined;
 const httpStatus=typeof v.httpStatus==='number'&&Number.isInteger(v.httpStatus)&&v.httpStatus>=100&&v.httpStatus<=599?v.httpStatus:undefined;
 const networkCode=AI_PROVIDER_NETWORK_CODES.find(code=>code===v.networkCode);
 const protocolCode=AI_PROVIDER_PROTOCOL_CODES.find(code=>code===v.protocolCode);
 const adapterId=typeof v.adapterId==='string'&&/^[a-z0-9][a-z0-9.-]{0,100}$/.test(v.adapterId)?v.adapterId:undefined;
 return {elapsedMs:v.elapsedMs,...(adapterId?{adapterId}:{}),...(protocolCode?{protocolCode}:{}),...(httpStatus!==undefined?{httpStatus}:{}),...(networkCode?{networkCode}:{})};
}
export type AiProviderProbeResult=
 | {readonly status:'ready';readonly operation:'discover';readonly models:readonly string[]}
 | {readonly status:'ready';readonly operation:'test';readonly adapterId?:string}
 | {readonly status:AiProviderProbeFailure;readonly diagnostic?:AiProviderProbeDiagnostic};
export type AiApprovalModeResult={readonly status:'ready';readonly mode:AiProviderApprovalMode;readonly remembered:boolean}|{readonly status:'busy'|'denied'|'invalid'|'cancelled'|'approval-timeout'|'approval-unavailable'|'unavailable'|'conflict'};
export interface AiProviderSettingsPort {
 changeApprovalMode?(mode:AiProviderApprovalMode,remember:boolean,expectedMode:AiProviderApprovalMode,signal?:AbortSignal):Promise<AiApprovalModeResult>;
 /** False only for an explicitly legacy Host. Unreachable Hosts remain editable drafts. */
 supported?():Promise<boolean>;
 /** Explicit user-initiated test; Host applies its locally selected approval policy. */
 probe?(request:AiProviderProbeRequest,options?:AiProviderOperationOptions):Promise<AiProviderProbeResult>;
 read():Promise<AiProviderSettingsState>;
 save(catalog:AiProviderCatalogV2,edits:readonly AiProviderKeyEdit[],expectedRevision:string|null,options?:AiProviderOperationOptions):Promise<AiProviderSettingsSaveResult>;
}
