import assert from 'node:assert/strict';
import {test} from 'node:test';
import {existsSync,mkdirSync,mkdtempSync,realpathSync,rmSync,lstatSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {createProjectRuntime} from '../../apps/server/src/project-runtime.ts';
import {serializeConfig} from '../../apps/server/src/store/config.ts';
import {createFileProjectStore} from '../../apps/server/src/store/file-store.ts';
import {createOwnedAiBootstrapPersistence} from '../../apps/server/src/ai-owned-bootstrap-persistence.ts';
import {createAiProjectAuthorizationEdit} from '../../apps/server/src/ai-project-authorization-edit.ts';
import {createBootstrapStore} from '../../tools/dev/v01-ai-bootstrap.mjs';
import {createAiHostExtension} from '../../apps/server/src/ai-host-extension.ts';
import {createShellServer} from '../../apps/server/src/server.ts';
import {rootTokenOf} from '../../packages/storage/path-safety.ts';

const gatePath=new URL('../../apps/server/src/ai-project-admission.ts',import.meta.url);
const createAdmission=existsSync(fileURLToPath(gatePath))?
 (await import(gatePath.href)).createAiProjectAdmission:undefined;

function barrier(){
 const entered=Promise.withResolvers(),release=Promise.withResolvers();
 return {entered:entered.promise,release:release.resolve,async hold(){entered.resolve();await release.promise;}};
}
const request={signal:new AbortController().signal,isAuthorized:()=>true};

async function fixture(run){
 const base=mkdtempSync(join(realpathSync.native(tmpdir()),'ws-auth03-composition-'));
 const dir=join(base,'store');mkdirSync(dir);
 const projects=['a','b'].map(key=>{
  const rootDir=join(base,key);mkdirSync(rootDir);
  return {projectId:'project-'+key,name:key.toUpperCase(),rootDir};
 });
 const eligible=projects.map(p=>({projectId:p.projectId,name:p.name,rootToken:rootTokenOf(p.rootDir)}));
 const initial=eligible.map(({projectId,rootToken})=>({projectId,rootToken}));
 const receipts=new Map();
 let owner,server,readBarrier,commitBarrier,writes=0,uncertain=false,queue=Promise.resolve();
 const vault={read:key=>receipts.get(key)??null,write:(key,value)=>{writes++;receipts.set(key,value);return !uncertain;}};
 const bootstrap=createBootstrapStore(dir,vault);
 try{
  bootstrap.save({version:1,projects:initial,catalog:[]});
  writeFileSync(join(dir,'workspace.json'),serializeConfig({
   version:5,commitSeq:0,issuedIds:projects.map(p=>p.projectId),revoked:[],hidden:[],trash:[],metadata:[],
   projects:projects.map(p=>({...p,canonicalRoot:realpathSync.native(p.rootDir),rootToken:rootTokenOf(p.rootDir),
    grantedAt:'2026-12-18T00:00:00.000Z',grantSource:'os-dialog'})),
  }));
  owner=createFileProjectStore({dir,enableOwnedReadAuthority:true});
  const persistence=createOwnedAiBootstrapPersistence(owner.readWithOwnedStore,vault);
  const gate=createAdmission?.(initial);
  const unreachable=()=>assert.fail('isolated session-list test must not reach a provider or operating-system credentials');
  // The production index runs normally for an empty project. Only its OS handle
  // calls are substituted; actual root identity still comes from the temp disk.
  const native={openDirectory:path=>path,getInfo:path=>{
   const s=lstatSync(path,{bigint:true});
   return {isDirectory:s.isDirectory(),isReparsePoint:s.isSymbolicLink(),volumeSerial:String(s.dev),
    fileIndex:String(s.ino),birthtimeNs:String(s.birthtimeNs)};
  },openChildDirectory:()=>{throw Object.assign(Error('empty fixture'),{code:'ENOENT'});},close:()=>true};
  server=await createShellServer({managed:{create:deps=>createProjectRuntime({...deps,store:owner})},port:0,createLocalExtension:deps=>{
   const runtime={...deps.runtime,withDiskOp:async(id,op)=>deps.runtime.withDiskOp(id,async()=>{
    const next=id==='project-a'?readBarrier:undefined;
    if(next){readBarrier=undefined;await next.hold();}
    return op();
   })};
   return createAiHostExtension({...deps,runtime,projectAdmission:gate,
    config:{native,projects:initial,models:{catalog:[],vault:{read:unreachable,write:unreachable,remove:unreachable},
    canUse:()=>false,canManage:()=>false,fetcher:unreachable}}});
  }});
  const t=(await (await fetch(server.url+'/api/session-token')).json()).token;
  assert.equal(typeof t,'string');
  const post=async(action,body={})=>{
   const r=await fetch(server.url+'/api/extensions/ai/'+action,{method:'POST',
    headers:{'content-type':'application/json',origin:server.url,'x-ws-token':t},body:JSON.stringify(body),signal:AbortSignal.timeout(5000)});
   return {status:r.status,body:await r.json()};
  };
  const edit=createAiProjectAuthorizationEdit({
   enabled:()=>true,ownsStore:()=>owner.readWithOwnedStore(()=> 'owned').status==='ready',
   readSnapshot:()=>{
    const s=persistence.read();assert.equal(s.status,'ready');
    return {revision:s.revision,eligible,grants:s.config.projects};
   },
   approve:async()=>true,
   tryReserveProject:id=>gate?gate.tryReserveProject(id):()=>{},
   withCommit:work=>{const next=queue.then(work);queue=next.catch(()=>{});return next;},
   commit:async(plan,canCommit)=>{if(commitBarrier)await commitBarrier.hold();return persistence.commit(plan,canCommit);},
   publish:next=>gate?.publish(next),restrict:id=>gate?.restrict(id),
  });
  await run({
   post,list:(id='project-a')=>post('list',{projectId:id}),holdRead:()=>readBarrier=barrier(),
   holdCommit:()=>commitBarrier=barrier(),writes:()=>writes,uncertain:()=>{uncertain=true;},
   revoke:()=>{const s=persistence.read();assert.equal(s.status,'ready');return edit.edit({expectedRevision:s.revision,projectId:'project-a',operation:'revoke'},request);},
   saved:()=>JSON.parse(bootstrap.load()).projects.map(p=>p.projectId),
  });
 }finally{
  readBarrier?.release();commitBarrier?.release();
  try{await server?.close();}finally{try{owner?.close();}finally{rmSync(base,{recursive:true,force:true});}}
 }
}

test('AUTH03-COMP-C01 real AI session-list HTTP works without changing the receipt',()=>fixture(async f=>{
 assert.equal((await f.list()).status,200);
 assert.deepEqual(f.saved(),['project-a','project-b']);
 assert.equal(f.writes(),1);
}));

test('AUTH03-COMP-R01 a running project list returns normally and revocation must wait',()=>fixture(async f=>{
 const held=f.holdRead(),open=f.list();await Promise.race([held.entered,open.then(r=>assert.fail('list ended before reaching the barrier: '+r.status))]);
 try{
  assert.equal(await f.revoke(),'busy');
  assert.deepEqual(f.saved(),['project-a','project-b']);
  assert.equal(f.writes(),1);
 }finally{held.release();await open;}
 assert.equal((await open).status,200,'pre-existing request was not interrupted');
 assert.equal((await f.list()).status,200);
}));

test('AUTH03-COMP-R02 reservation blocks new same-project requests; verified revoke remains effective',()=>fixture(async f=>{
 const held=f.holdCommit(),edit=f.revoke();await Promise.race([held.entered,edit.then(r=>assert.fail('edit ended before reaching the barrier: '+r))]);
 try{
  assert.equal((await f.list()).status,403);
  assert.equal((await f.list('project-b')).status,200);
  assert.deepEqual(f.saved(),['project-a','project-b']);
 }finally{held.release();await edit;}
 assert.equal(await edit,'committed');
 assert.equal((await f.list()).status,403);
 assert.deepEqual((await f.post('projects')).body.projectIds,['project-b']);
 assert.deepEqual(f.saved(),['project-b']);
 assert.equal((await f.post('models',{projectId:'project-a'})).status,403);
 assert.equal(f.writes(),2);
}));

test('AUTH03-COMP-R03 uncertain receipt restricts only the target and is not retried',()=>fixture(async f=>{
 f.uncertain();
 assert.equal(await f.revoke(),'unknown');
 assert.equal((await f.list()).status,403);
 assert.equal((await f.list('project-b')).status,200);
 assert.equal((await f.post('project-authorization-read')).body.projects.find(p=>p.projectId==='project-a')?.state,'unavailable');
 assert.equal(f.writes(),2);
}));
