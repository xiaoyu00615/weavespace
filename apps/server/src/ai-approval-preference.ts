import {createHash} from 'node:crypto';
import {realpathSync,lstatSync} from 'node:fs';
import type {CredentialVault} from '../../../packages/ai/global-model-config.ts';
import type {AiProviderApprovalMode} from '../../../packages/contracts/ai-provider-settings.ts';
/** Single native-vault record, scoped to the canonical managed development Store. */
export function createApprovalPreference(dir:string,vault:CredentialVault){
 const root=realpathSync.native(dir),identity=lstatSync(root,{bigint:true});
 const scope=process.platform==='win32'?root.toLowerCase():root;
 const target=createHash('sha256').update(JSON.stringify(['weavespace-ai-approval-preference-v1',scope])).digest('hex');
 const unchanged=()=>{try{const s=lstatSync(root,{bigint:true});return realpathSync.native(dir)===root&&s.isDirectory()&&s.dev===identity.dev&&s.ino===identity.ino;}catch{return false;}};
 return {
  read():AiProviderApprovalMode{try{return unchanged()&&vault.read(target)==='v1:personal'?'personal':'strict';}catch{return 'strict';}},
  save(mode:AiProviderApprovalMode):boolean{
   try{if(!unchanged()||(mode!=='strict'&&mode!=='personal'))return false;
    const value='v1:'+mode;vault.write(target,value);return unchanged()&&vault.read(target)===value;
   }catch{return false;}
  }
 };
}
