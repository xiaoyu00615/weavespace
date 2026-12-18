/** AUTH-04B2 test-only wiring. Never imported by production or connected to HTTP. */
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createAiProjectAuthorizationEdit} from '../../../apps/server/src/ai-project-authorization-edit.ts';
import {createAiProjectAdmission} from '../../../apps/server/src/ai-project-admission.ts';
import {createOwnedAiBootstrapPersistence} from '../../../apps/server/src/ai-owned-bootstrap-persistence.ts';
import {runProviderApproval} from '../../../apps/server/src/ai-provider-native-approval.ts';
import {createFileProjectStore} from '../../../apps/server/src/store/file-store.ts';
import {createBootstrapStore} from '../../../tools/dev/v01-ai-bootstrap.mjs';
import {fixtureVault,nativeFixtureVault} from './auth-04-crash-owner.mjs';

const script=readFileSync(new URL('./auth-04b2-project-dialog.ps1',import.meta.url),'utf8');
const project=Object.freeze({projectId:'auth04b2-only',rootToken:'1:2:3'});
const operations=['grant','revoke'];

export function presentProjectDialog(operation,signal,transport=runProviderApproval){
 if(!operations.includes(operation))return Promise.resolve('approval-unavailable');
 return transport(script,operation,signal,16);
}

export async function exerciseDialog({operation,signal,present,mode='file'}){
 assert.ok(operations.includes(operation),'unsupported synthetic operation');
 assert.ok(['file','native'].includes(mode),'unsupported receipt backend');
 const initial=operation==='revoke'?[project]:[];
 const root=mkdtempSync(join(realpathSync.native(tmpdir()),'ws-auth04b2-'));
 let owner,backend,claimed=false;
 try{
  const dir=join(root,'store');mkdirSync(dir);
  backend=mode==='native'?nativeFixtureVault(randomBytes(32).toString('hex')):fixtureVault(root);
  if(mode==='native'){backend.assertEmpty();claimed=true;}
  let key,commitWrites=0;
  const vault={
   read:k=>backend.read(k),
   write(k,value){key=k;commitWrites++;return backend.write(k,value);},
  };
  createBootstrapStore(dir,vault).save({version:1,projects:initial,catalog:[]});
  commitWrites=0;
  const baseline=backend.read(key);assert.ok(baseline!==null,'fixture receipt was not seeded');
  owner=createFileProjectStore({dir,enableOwnedReadAuthority:true});
  const persistence=createOwnedAiBootstrapPersistence(owner.readWithOwnedStore,vault);
  const admission=createAiProjectAdmission(initial);
  const snapshot=()=>{
   const state=persistence.read();assert.equal(state.status,'ready');
   return {revision:state.revision,eligible:[{...project,name:'AUTH-04B2 示例项目'}],grants:state.config.projects};
  };
  let decision='not-presented';
  const service=createAiProjectAuthorizationEdit({
   enabled:()=>true,
   ownsStore:()=>owner.readWithOwnedStore(()=> 'owned').status==='ready',
   readSnapshot:snapshot,
   approve:async(plan,approvalSignal)=>{
    if(plan.operation!==operation||plan.target.projectId!==project.projectId)return false;
    const result=await present(plan.operation,approvalSignal);
    decision=result===true?'approved':result===false?'declined':
     result==='approval-timeout'?'timeout':'unavailable';
    return result===true;
   },
   tryReserveProject:id=>admission.tryReserveProject(id),
   withCommit:work=>work(), // Exactly one request per disposable fixture.
   commit:async(plan,canCommit)=>persistence.commit(plan,canCommit),
   publish:next=>admission.publish(next),restrict:id=>admission.restrict(id),
  });
  const result=await service.edit({expectedRevision:snapshot().revision,operation,projectId:project.projectId},
   {signal,isAuthorized:()=>true});
  return {decision,result,receiptChanged:backend.read(key)!==baseline,commitWrites,grantExists:snapshot().grants.length===1};
 }finally{
  try{owner?.close();}
  finally{
   try{if(claimed)backend.remove();}
   finally{rmSync(root,{recursive:true,force:true});}
  }
 }
}

export const manualCases=Object.freeze({
 'allow-grant':['grant','approved','committed',true,1,true],
 'allow-revoke':['revoke','approved','committed',true,1,false],
 reject:['grant','declined','denied',false,0,false],
 close:['revoke','declined','denied',false,0,true],
 timeout:['grant','timeout','denied',false,0,false],
 unavailable:['revoke','unavailable','denied',false,0,true],
 disconnect:['grant','declined','denied',false,0,false],
});
if(process.argv[1]===fileURLToPath(import.meta.url)){
 const [, , flag,caseId,...rest]=process.argv;
 if(process.platform!=='win32'||process.arch!=='x64'||process.env.CI||flag!=='--desktop-fixture'||
    process.env.WEAVESPACE_AUTH04B2_DESKTOP_FIXTURE!=='1'||!Object.hasOwn(manualCases,caseId)||rest.length){
  console.error('AUTH-04B2 manual entry requires an explicitly enabled disposable Windows x64 desktop.');
  process.exitCode=2;
 }else{
  const [operation,decision,result,receiptChanged,commitWrites,grantExists]=manualCases[caseId];
  const controller=new AbortController();
  const observed=await exerciseDialog({operation,signal:controller.signal,mode:'native',present:async(op,signal)=>{
   // Deterministic presenter-unavailable control does not display a prompt.
   if(caseId==='unavailable')return runProviderApproval(script,'invalid',signal,16);
   const timer=caseId==='disconnect'?setTimeout(()=>controller.abort(),8000):undefined;
   try{return await presentProjectDialog(op,signal);}finally{clearTimeout(timer);}
  }});
  console.log(JSON.stringify({caseId,operation,...observed}));
  assert.deepEqual(observed,{decision,result,receiptChanged,commitWrites,grantExists});
 }
}
