/** Explicit read-only inspection of the same store and vault used by dev:ai. */
import {existsSync} from 'node:fs';
import {join} from 'node:path';
import {createBootstrapStore,loadBootstrapVault} from './v01-ai-bootstrap.mjs';
import {createApprovedProviderStore} from '../../apps/server/src/ai-approved-provider-store.ts';
import {createApprovedCatalogStore} from '../../apps/server/src/ai-approved-catalog.ts';
import {ensureStoreKind} from '../release/manager.mjs';

export function inspectDevAi(root,store,loadVault=loadBootstrapVault){
 const report={storeExists:existsSync(store),workspaceLockPresent:existsSync(join(store,'workspace.lock')),
  storeKind:'unconfirmed',native:'not-checked',authorization:{state:'not-checked'},catalog:{state:'not-checked'}};
 if(!report.storeExists)return report;
 try{ensureStoreKind(store,'development',{requireExisting:true});report.storeKind='development';}catch{return report;}
 let vault;
 try{vault=loadVault(root);report.native='ready';}catch{report.native='unavailable';return report;}
 try{
  const boot=createBootstrapStore(store,vault);
  report.authorization=boot.exists()?{state:'verified',projectCount:JSON.parse(boot.load()).projects.length}:{state:'absent'};
 }catch{report.authorization={state:'unavailable'};}
 try{
  const v2=createApprovedProviderStore(store,vault).inspect();
  report.catalog=v2.state==='absent'?createApprovedCatalogStore(store,vault).inspect():{...v2,version:2};
 }
 catch{report.catalog={state:'unavailable'};}
 return report;
}
