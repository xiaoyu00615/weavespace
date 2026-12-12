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
export type AiProviderProbeResult=
 | {readonly status:'ready';readonly operation:'discover';readonly models:readonly string[]}
 | {readonly status:'ready';readonly operation:'test'}
 | {readonly status:AiProviderProbeFailure};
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
