/** Windows native approval: renderer data is displayed as text, never executable code. */
import {parseAiCatalog} from '../../../packages/contracts/ai-model-catalog.ts';
import {buildNativeConfirmationScript,runNativeConfirmation} from './windows-native-confirmation.ts';
export const APPROVAL_SCRIPT_SOURCE=buildNativeConfirmationScript({"title":"WeaveSpace - Approve AI provider catalog","message":"Replace the entire AI provider catalog on next Host startup? Review every endpoint. Only approve destinations you trust. Keys and project permissions are not changed.","approve":"Approve for next startup"});
export type CatalogApproval=(catalog:unknown,signal:AbortSignal)=>Promise<boolean>;
/** Escape invisible direction/control characters so endpoint and model text cannot spoof the prompt. */
export function approvalText(catalog:unknown):string{
 const normalized=parseAiCatalog(catalog);
 return JSON.stringify(normalized,null,2).replace(/[\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));
}
export const approveCatalogOnWindows:CatalogApproval=async(catalog,signal)=>{
 if(process.platform!=='win32'||signal.aborted)return false;
 const text=approvalText(catalog);
 return (await runNativeConfirmation(APPROVAL_SCRIPT_SOURCE,text,signal,131072,false,120000))===true;
};
