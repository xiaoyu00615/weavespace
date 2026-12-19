/** V2 AI compatibility port; legacy V1 remains unchanged. */
import {runNativeConfirmation,type NativeConfirmationOutcome} from './windows-native-confirmation.ts';
export type ProviderApprovalOutcome=NativeConfirmationOutcome;
export {NATIVE_CONFIRMATION_MS as PROVIDER_APPROVAL_MS,localizeNativeConfirmation as localizeProviderApproval} from './windows-native-confirmation.ts';
export function runProviderApproval(script:string,text:string,signal:AbortSignal,maxBytes:number):Promise<ProviderApprovalOutcome>{
 return runNativeConfirmation(script,text,signal,maxBytes);
}
