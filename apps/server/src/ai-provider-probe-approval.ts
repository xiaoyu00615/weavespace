/** Trusted native approval for a single explicitly requested probe, never secret text. */
import {runProviderApproval,localizeProviderApproval,type ProviderApprovalOutcome} from './ai-provider-native-approval.ts';
import {APPROVAL_SCRIPT_SOURCE} from './ai-catalog-approval.ts';
import type {ProbeApprovalDetails} from './ai-provider-probe.ts';
export const PROBE_APPROVAL_SCRIPT=localizeProviderApproval(APPROVAL_SCRIPT_SOURCE
 .replace('WeaveSpace - Approve AI provider catalog','WeaveSpace - AI 连接批准')
 .replace('Replace the entire AI provider catalog on next Host startup? Review every endpoint. Only approve destinations you trust. Keys and project permissions are not changed.','请核对下方请求地址与模型。批准后将向该地址发送 API Key，可能产生费用，本次测试不会保存配置。')
 .replace('Approve for next startup','允许本次请求'));
export function probeApprovalText(d:ProbeApprovalDetails){
 // Pick fields explicitly; never serialize caller extras or credentials.
 return JSON.stringify({operation:d.operation,endpoint:d.endpoint,providerId:d.providerId,modelId:d.modelId,credentialSource:d.credentialSource},null,2)
 .replace(/[\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));
}
export async function approveProviderProbeOnWindows(details:ProbeApprovalDetails,signal:AbortSignal):Promise<ProviderApprovalOutcome>{
 return runProviderApproval(PROBE_APPROVAL_SCRIPT,probeApprovalText(details),signal,8192);
}
