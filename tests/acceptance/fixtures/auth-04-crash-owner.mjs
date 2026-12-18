/** Disposable-process fixture, never a production launcher or credential backend. */
import {closeSync,fsyncSync,openSync,readFileSync,renameSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {createFileProjectStore} from '../../../apps/server/src/store/file-store.ts';
import {createOwnedAiBootstrapPersistence} from '../../../apps/server/src/ai-owned-bootstrap-persistence.ts';

export const A={projectId:'project-a',rootToken:'1:2:3'};
export const B={projectId:'project-b',rootToken:'4:5:6'};
export const config={version:1,projects:[A,B],catalog:[]};

export function fixtureVault(root,hooks={}){
 const file=join(root,'fixture-receipts.json');
 const readAll=()=>{
  try{return JSON.parse(readFileSync(file,'utf8'));}
  catch(error){if(error?.code==='ENOENT')return {};throw error;}
 };
 return {
  file,
  read:key=>readAll()[key]??null,
  write(key,value){
   hooks.before?.();
   const next={...readAll(),[key]:value},staging=join(root,'fixture-receipt-new');
   const fd=openSync(staging,'wx',0o600);
   try{writeFileSync(fd,JSON.stringify(next));fsyncSync(fd);}
   finally{closeSync(fd);}
   renameSync(staging,file);
   hooks.after?.();
   return true;
  },
 };
}

if(process.argv[2]==='--run-disposable-child'){
 const [, , ,parent,point]=process.argv;
 if(!['before-receipt','after-receipt','after-verified'].includes(point))throw Error('invalid fixture phase');
 const pause=phase=>{
  if(phase!==point)return;
  const marker=join(parent,'child-phase-new');
  writeFileSync(marker,JSON.stringify({phase,pid:process.pid}),{flag:'wx'});
  renameSync(marker,join(parent,'child-phase'));
  // Parent terminates this one child without allowing close()/finally to run.
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,25000);
  throw Error('fixture parent did not terminate the child in time');
 };
 const owner=createFileProjectStore({dir:join(parent,'store'),enableOwnedReadAuthority:true});
 try{
  const vault=fixtureVault(parent,{before:()=>pause('before-receipt'),after:()=>pause('after-receipt')});
  const store=createOwnedAiBootstrapPersistence(owner.readWithOwnedStore,vault);
  const before=store.read();if(before.status!=='ready')throw Error('fixture startup unavailable');
  const result=store.commit({revision:before.revision,next:[B]},()=>true);
  if(result!=='verified')throw Error('fixture commit not verified: '+result);
  pause('after-verified');
 }finally{owner.close();}
}
