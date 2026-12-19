import type {AiProjectAuthorizationRead} from './ai-project-authorization-read.ts';
import type {AiProjectGrantEdit,AiProjectGrantManage,AiProjectGrantOutcome} from './ai-project-authorization.ts';
import type {AiInputLimits} from './ai-local-model-limits.ts';
import type {AiAdapterPluginsPort} from './ai-adapter-plugins.ts';
import type {AiProviderSettingsPort} from './ai-provider-settings.ts';
import type {AiCatalogProfile} from './ai-model-catalog.ts';
import type {AiModelVisual} from './ai-adapter-visual.ts';
import type {SessionTitleView,SessionTitleEdit,SessionTitleEditResult} from './ai-session-title-view.ts';
import type {AiTurnHistory} from './ai-turn-view.ts';
import type {AiImageWire} from './ai-image-input.ts';
export interface AiImageTurnsPort {
 supports(projectId:string,signal?:AbortSignal):Promise<boolean>;
 send(ref:AiConversation,profileId:string,content:string,images:readonly AiImageWire[],emit:(event:AiTurnEvent)=>void,signal:AbortSignal,stopSignal?:AbortSignal):Promise<AiTurnResult>;
 read(ref:AiConversation):Promise<AiTurnHistory>;
 readImages(ref:AiConversation,revision:number):Promise<readonly AiImageWire[]>;
}
export interface AiConversationTurnsPort {
 read(ref:AiConversation):Promise<AiTurnHistory>;
 send(ref:AiConversation,profileId:string,content:string,emit:(event:AiTurnEvent)=>void,signal:AbortSignal,stopSignal?:AbortSignal):Promise<AiTurnResult>;
}
/** Renderer-safe port. The plugin has no transport, raw handles, or credential read API. */
export interface AiProject {readonly projectId:string;readonly name:string}
export interface AiConversation {readonly projectId:string;readonly projectDataId:string;readonly sessionId:string}
export interface AiMessage {readonly role:'user'|'assistant';readonly content:string;readonly displayLabel?:string;readonly profileId?:string;readonly wireModel?:string}
export interface AiProfile {readonly id:string;readonly label:string;readonly model:string;readonly supportsImages?:boolean;readonly providerId?:string;readonly providerName?:string;readonly inputLimits?:AiInputLimits}
export type AiTurnEvent=
 | {readonly type:'accepted';readonly requestId:string}
 | {readonly type:'delta';readonly text:string}
 | {readonly type:'user-committed'}
 | {readonly type:'assistant-committed'};
export type AiTurnResult={readonly status:'completed'|'cancelled'|'failed'|'unavailable'|'busy'|'invalid';readonly code?:string};
export type AiHostAvailability='available'|'not-allowed'|'unavailable';
export interface AiCatalogState {readonly catalog:readonly AiCatalogProfile[];readonly activeCount:number;readonly pending:boolean;readonly revision:string;readonly canStage:boolean}
export interface AiClientPort {
 readonly projectAuthorization?: (signal:AbortSignal)=>Promise<AiProjectAuthorizationRead>;
 /** Development-only management view; absent or unavailable on read-only Hosts. */
 readonly projectAuthorizationManage?: (signal:AbortSignal)=>Promise<AiProjectGrantManage>;
 /** Request one grant/revoke; the Host shows a native confirmation before any durable change. */
 readonly projectAuthorizationEdit?: (edit:AiProjectGrantEdit)=>Promise<AiProjectGrantOutcome>;
 /** Explicit V2 capability; old Host stays on V1 until integration. */
 readonly providerSettings?:AiProviderSettingsPort;
 readonly adapterPlugins?:AiAdapterPluginsPort;
 readonly turns?:AiConversationTurnsPort;
 readonly imageTurns?:AiImageTurnsPort;
 /** Explicit user stop leaves the admitted stream alive until its terminal result; lifecycle abort remains separate. */
 readonly explicitStop?:true;
 readonly sessionTitles?:{list(projectId:string,projectDataId:string,sessionIds:readonly string[]):Promise<readonly SessionTitleView[]|null>;rename(ref:AiConversation,edit:SessionTitleEdit):Promise<SessionTitleEditResult>};
 readonly modelVisuals?:{list(projectId:string):Promise<readonly AiModelVisual[]>;revision():number;subscribe(listener:()=>void):()=>void};
 /** Read-only distinction between mode denial and a Host without the AI extension. */
 availability?():Promise<AiHostAvailability>;
 projects():Promise<readonly AiProject[]>;
 list(projectId:string):Promise<{readonly projectDataId:string|null;readonly sessionIds:readonly string[];readonly selectionScope?:string}>;
 create(projectId:string):Promise<AiConversation>;
 read(ref:AiConversation):Promise<readonly AiMessage[]>;
 models(projectId:string):Promise<readonly AiProfile[]>;
 /** Read-only metadata; no capability to change live Host configuration. */
 modelCatalog?(projectId:string):Promise<readonly AiCatalogProfile[]>;
 /** Read durable next-startup catalog and live count, without granting transport authority. */
 modelCatalogState?(projectId:string):Promise<AiCatalogState>;
 /** Stage a full catalog for next startup after trusted native approval. */
 stageModelCatalog?(projectId:string,catalog:readonly AiCatalogProfile[],expectedRevision?:string):Promise<void>;
 credentialStatus(projectId:string,profileId:string):Promise<boolean>;
 setCredential(projectId:string,profileId:string,secret:string):Promise<void>;
 clearCredential(projectId:string,profileId:string):Promise<void>;
 testConnection(projectId:string,profileId:string):Promise<void>;
 send(ref:AiConversation,profileId:string,content:string,emit:(event:AiTurnEvent)=>void,signal:AbortSignal,stopSignal?:AbortSignal):Promise<AiTurnResult>;
}
