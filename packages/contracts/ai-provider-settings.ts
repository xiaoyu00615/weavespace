import type {AiProviderCatalogV2} from './ai-provider-catalog.ts';
/** Renderer-safe management port; independent of project selection.
 * A Host must opt in only after trusted management admission is implemented.
 * No readable secrets, vault handles, arbitrary network fetch or credential references.
 */
export interface AiProviderSettingsState {
 readonly catalog:AiProviderCatalogV2;
 readonly revision:string|null;
 readonly configuredProviderIds:readonly string[];
 readonly canSave:boolean;
}
export type AiProviderKeyEdit =
 | {readonly providerId:string;readonly operation:'set';readonly secret:string}
 | {readonly providerId:string;readonly operation:'clear'};
export type AiProviderSettingsSaveResult =
 | {readonly status:'ready';readonly state:AiProviderSettingsState}
 | {readonly status:'conflict'|'denied'|'invalid'|'unavailable'|'unknown'|'cancelled'};
export interface AiProviderSettingsPort {
 read():Promise<AiProviderSettingsState>;
 save(catalog:AiProviderCatalogV2,edits:readonly AiProviderKeyEdit[],expectedRevision:string|null):Promise<AiProviderSettingsSaveResult>;
}
