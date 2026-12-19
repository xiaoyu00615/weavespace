/** Isolated development-Store adapter. No production caller at this stage. */
import {createAiBootstrapReceiptCodec,type AiBootstrapConfig,type AiBootstrapVault} from '../../../packages/ai/ai-bootstrap-receipt.ts';
import type {Grant} from './ai-project-authorization-plan.ts';
import type {ReadWithOwnedStore} from './store/owned-bootstrap-reader.ts';

type Read=Readonly<{status:'ready';config:AiBootstrapConfig;revision:string}|{status:'unavailable'}>;
type Outcome='verified'|'not-committed'|'unknown';
const unavailable={status:'unavailable'} as const;

export function createOwnedAiBootstrapPersistence(owned:ReadWithOwnedStore|undefined,vault:AiBootstrapVault){
 let writing=false,uncertain=false;
 const read=():Read=>{
  let current:Read=unavailable;
  const gate=owned?.(dir=>{
   const {revision,config}=createAiBootstrapReceiptCodec(dir,vault).load();
   current={status:'ready',config,revision};
   return 'validated';
  });
  return gate?.status==='ready'?current:unavailable;
 };
 return Object.freeze({
  read,
  commit(plan:Readonly<{revision:string;next:readonly Grant[]}>,admit:()=>boolean):Outcome{
   if(writing||uncertain||!owned)return 'not-committed';
   writing=true;
   let attempted=false,verified=false;
   try{
    const gate=owned(dir=>{
     const codec=createAiBootstrapReceiptCodec(dir,vault);
     const current=codec.load();
     if(current.revision!==plan.revision||admit()!==true||owned(()=> 'owned').status!=='ready')return 'refused';
     const staged=codec.stage({...current.config,projects:plan.next});
     if(codec.load().revision!==plan.revision||admit()!==true||owned(()=> 'owned').status!=='ready')return 'refused';
     // Final synchronous boundary: no receipt has been touched before this line.
     attempted=true;
     staged.publish();
     verified=codec.load().revision===staged.revision;
     return 'attempted';
    });
    if(!attempted)return 'not-committed';
    if(gate.status==='ready'&&verified)return 'verified';
    uncertain=true;return 'unknown';
   }catch{
    if(!attempted)return 'not-committed';
    uncertain=true;return 'unknown';
   }finally{writing=false;}
  }
 });
}
