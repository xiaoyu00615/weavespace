/** Trusted native V2 save approval; never includes credential bytes. */
import {runProviderApproval,localizeProviderApproval,type ProviderApprovalOutcome} from './ai-provider-native-approval.ts';
import {APPROVAL_SCRIPT_SOURCE} from './ai-catalog-approval.ts';
import {normalizeAiEndpoint} from '../../../packages/contracts/ai-model-catalog.ts';
import type {ProviderSaveApproval} from './ai-provider-management.ts';
export const PROVIDER_SAVE_SCRIPT=localizeProviderApproval(APPROVAL_SCRIPT_SOURCE
 .replace('WeaveSpace - Approve AI provider catalog','WeaveSpace - AI 配置保存批准')
 .replace('Replace the entire AI provider catalog on next Host startup? Review every endpoint. Only approve destinations you trust. Keys and project permissions are not changed.','请核对下方完整服务商、模型及密钥操作。批准后保存并应用于后续请求，不改变项目权限。')
 .replace('Approve for next startup','确认并保存'));
export function providerSaveApprovalText(d:ProviderSaveApproval):string{
 return JSON.stringify({migrateLegacy:d.migrateLegacy,providers:d.catalog.providers.map(p=>({id:p.id,name:p.name,protocol:p.protocol,endpoint:normalizeAiEndpoint(p.baseUrl,'base'),enabled:p.enabled,...(p.parameterDefaults?{parameterDefaults:p.parameterDefaults}:{}),models:p.models})),credentialOperations:d.credentialOperations.map(e=>({providerId:e.providerId,operation:e.operation}))},null,2)
 .replace(/[\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));
}
export async function approveProviderSaveOnWindows(details:ProviderSaveApproval,signal:AbortSignal):Promise<ProviderApprovalOutcome>{
 return runProviderApproval(PROVIDER_SAVE_SCRIPT,providerSaveApprovalText(details),signal,131072);
}
