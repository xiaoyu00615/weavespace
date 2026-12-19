import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {createRequire} from 'node:module';
import {createShellServer} from '../../apps/server/src/server.ts';
import {readAiStartup} from '../../apps/server/src/ai-startup.ts';
import {serializeConfig} from '../../apps/server/src/store/config.ts';
import {createBootstrapStore} from '../../tools/dev/v01-ai-bootstrap.mjs';
import {rootTokenOf} from '../../packages/storage/path-safety.ts';

const native=createRequire(import.meta.url)(resolve('packages/storage/native/windows/build/Release/ai_session_native.node'));
const api='/api/extensions/ai/';

function deferred(){
 let resolveFn=()=>{};
 const promise=new Promise(r=>{resolveFn=r;});
 return {promise,resolve:resolveFn};
}

async function fixture(run,options={}){
 const base=mkdtempSync(join(realpathSync.native(tmpdir()),'ws-auth03-wiring-'));
 let server;
 try{
  const store=join(base,'store');mkdirSync(store);
  if(options.kind!=='none'){
   writeFileSync(join(store,'.weavespace-store-kind.json'),JSON.stringify({version:1,kind:options.kind??'development'})+'\n');
  }
  const roots=['a','b'].map(key=>{
   const rootDir=join(base,key);mkdirSync(rootDir);
   return {projectId:'project-'+key,name:key.toUpperCase(),rootDir,canonicalRoot:realpathSync.native(rootDir),rootToken:rootTokenOf(rootDir)};
  });
  writeFileSync(join(store,'workspace.json'),serializeConfig({
   version:5,commitSeq:0,issuedIds:roots.map(r=>r.projectId),revoked:[],hidden:[],trash:[],metadata:[],
   projects:roots.map(r=>({...r,grantedAt:'2026-12-18T00:00:00.000Z',grantSource:'os-dialog'})),
  }));
  const grants=(options.grantIds??['project-a']).map(id=>{
   const root=roots.find(r=>r.projectId===id);
   return {projectId:root.projectId,rootToken:root.rootToken};
  });
  const receipts=new Map();
  let failWrites=false;
  const vault={read:key=>receipts.get(key)??null,write:(key,value)=>{if(failWrites)return false;receipts.set(key,value);return true;},remove:key=>receipts.delete(key)};
  const bootstrap=createBootstrapStore(store,vault);
  if(!options.missingReceipt)bootstrap.save({version:1,projects:grants,catalog:[]});
  const approvals=[];
  let approveImpl=options.approve??(async()=>true);
  const compose=readAiStartup(
   JSON.stringify({version:1,projects:grants,catalog:[]}),'win32',
   path=>path.includes('ai_session_native.node')?native:vault,
   store,true,'strict',undefined,undefined,options.enable!==false,
   (details,signal)=>{approvals.push(details);return approveImpl(details,signal);},
  );
  let readBarrier;
  const barrier=()=>{
   const entered=deferred(),release=deferred();
   return {entered:entered.promise,release(){release.resolve();},async hold(){entered.resolve();await release.promise;}};
  };
  let token;
  async function start(){
   server=await createShellServer({
    port:0,
    managedStore:{dir:store,...(options.enable===false?{}:{enableOwnedReadAuthority:true})},
    createLocalExtension:deps=>{
     const wrapped={...deps,runtime:{...deps.runtime,withDiskOp:async(id,op)=>{
      const next=id==='project-a'?readBarrier:undefined;
      if(next){readBarrier=undefined;await next.hold();}
      return op();
     }}};
     const extension=compose(wrapped);
     assert.ok(extension,'expected AI extension');
     return extension;
    },
   });
   token=(await (await fetch(server.url+'/api/session-token')).json()).token;
   assert.equal(typeof token,'string');
  }
  await start();
  const post=async(action,body={})=>{
   const r=await fetch(server.url+api+action,{method:'POST',
    headers:{'content-type':'application/json',origin:server.url,'x-ws-token':token},
    body:JSON.stringify(body),signal:AbortSignal.timeout(8000)});
   return {status:r.status,body:await r.json()};
  };
  const manage=()=>post('project-authorization-manage');
  const read=()=>post('project-authorization-read');
  const edit=body=>post('project-authorization-edit',body);
  const list=(projectId='project-a')=>post('list',{projectId});
  const saved=()=>JSON.parse(bootstrap.load()).projects;
  const revision=async()=>{
   const current=await manage();
   assert.equal(current.status,200);
   assert.match(current.body.revision,/^[a-f0-9]{64}$/);
   return current.body.revision;
  };
  const raw=async(action,{headers={},body={}}={})=>{
   const r=await fetch(server.url+api+action,{method:'POST',headers:{'content-type':'application/json',...headers},
    body:JSON.stringify(body),signal:AbortSignal.timeout(8000)});
   return {status:r.status,body:await r.json().catch(()=>null)};
  };
  await run({
   roots,store,vault,bootstrap,post,manage,read,edit,list,saved,revision,approvals,barrier,raw,
   url:()=>server.url,currentToken:()=>token,
   holdRead(){readBarrier=barrier();return readBarrier;},
   setApprove(fn){approveImpl=fn;},
   failWrites(){failWrites=true;},
   async stop(){await server.close();server=undefined;},
   async startFresh(){await start();},
   async restart(){await server.close();server=undefined;await start();},
  });
 }finally{
  try{if(server)await server.close();}finally{rmSync(base,{recursive:true,force:true});}
 }
}

test('AUTH03-W01 disabled flag keeps authorization read-only without touching the receipt',()=>fixture(async f=>{
 assert.deepEqual(await f.manage(),{status:501,body:{status:'unavailable'}});
 assert.equal((await f.edit({expectedRevision:'a'.repeat(64),projectId:'project-b',operation:'grant'})).status,501);
 assert.deepEqual(f.saved().map(g=>g.projectId),['project-a']);
 assert.equal((await f.list('project-a')).status,200);
 assert.equal(f.approvals.length,0);
},{enable:false}));

test('AUTH03-W01B release or unmarked Stores keep the read-only baseline',()=>fixture(async f=>{
 assert.deepEqual(await f.manage(),{status:501,body:{status:'unavailable'}});
 assert.equal((await f.edit({expectedRevision:'a'.repeat(64),projectId:'project-b',operation:'grant'})).status,501);
 assert.deepEqual(f.saved().map(g=>g.projectId),['project-a']);
 assert.equal((await f.list('project-a')).status,200);
}, {kind:'release'}));

test('AUTH03-W01C unmarked Store never gains owned-read authority',()=>fixture(async f=>{
 assert.deepEqual(await f.manage(),{status:501,body:{status:'unavailable'}});
 assert.equal((await f.edit({expectedRevision:'a'.repeat(64),projectId:'project-b',operation:'grant'})).status,501);
 assert.equal((await f.list('project-a')).status,200);
}, {kind:'none'}));

test('AUTH03-W02 management view uses the locked receipt grants as its first baseline',()=>fixture(async f=>{
 const view=await f.manage();
 assert.equal(view.status,200);
 assert.match(view.body.revision,/^[a-f0-9]{64}$/);
 assert.deepEqual(view.body.projects,[
  {projectId:'project-a',name:'A',state:'authorized',canGrant:false,canRevoke:true},
  {projectId:'project-b',name:'B',state:'not-authorized',canGrant:true,canRevoke:false},
 ]);
 assert.deepEqual((await f.read()).body,{status:'ready',projects:[
  {projectId:'project-a',name:'A',state:'authorized'},
  {projectId:'project-b',name:'B',state:'not-authorized'},
 ]});
 assert.deepEqual((await f.post('projects')).body,{status:'ready',projectIds:['project-a']});
}));

test('AUTH03-W03 invalid, stale, unchanged or unapproved edits never write the receipt',()=>fixture(async f=>{
 const rev=await f.revision();
 assert.deepEqual(await f.edit({expectedRevision:rev,projectId:'project-b',operation:'grant',extra:1}),{status:400,body:{status:'invalid'}});
 assert.deepEqual(await f.edit({expectedRevision:'b'.repeat(64),projectId:'project-b',operation:'grant'}),{status:409,body:{status:'conflict'}});
 assert.deepEqual(await f.edit({expectedRevision:rev,projectId:'project-a',operation:'grant'}),{status:200,body:{status:'unchanged'}});
 assert.equal(f.approvals.length,0,'invalid, stale and unchanged requests must not open a dialog');
 assert.deepEqual(await f.edit({expectedRevision:rev,projectId:'project-missing',operation:'grant'}),{status:403,body:{status:'denied'}});
 assert.equal(f.approvals.length,0,'ineligible projects are denied before approval');
 f.setApprove(async()=>false);
 assert.deepEqual(await f.edit({expectedRevision:rev,projectId:'project-b',operation:'grant'}),{status:403,body:{status:'denied'}});
 assert.equal(f.approvals.length,1);
 assert.deepEqual(f.approvals[0],{operation:'grant',name:'B',rootDir:f.roots[1].canonicalRoot});
 assert.deepEqual(f.saved().map(g=>g.projectId),['project-a']);
}));

test('AUTH03-W04 approved grant and revoke commit to the receipt and survive Host restart',()=>fixture(async f=>{
 const rev=await f.revision();
 assert.deepEqual(await f.edit({expectedRevision:rev,projectId:'project-b',operation:'grant'}),{status:200,body:{status:'committed'}});
 assert.deepEqual(f.approvals[0],{operation:'grant',name:'B',rootDir:f.roots[1].canonicalRoot});
 assert.deepEqual(f.saved().map(g=>g.projectId),['project-a','project-b']);
 assert.equal((await f.list('project-b')).status,200);
 const granted=await f.manage();
 assert.deepEqual(granted.body.projects.map(r=>[r.projectId,r.state,r.canGrant,r.canRevoke]),[
  ['project-a','authorized',false,true],
  ['project-b','authorized',false,true],
 ]);
 assert.notEqual(granted.body.revision,rev);
 await f.restart();
 assert.deepEqual((await f.manage()).body.projects.map(r=>[r.projectId,r.state]),[['project-a','authorized'],['project-b','authorized']]);
 assert.equal((await f.list('project-b')).status,200);

 const rev2=await f.revision();
 assert.deepEqual(await f.edit({expectedRevision:rev2,projectId:'project-a',operation:'revoke'}),{status:200,body:{status:'committed'}});
 assert.deepEqual(f.approvals.at(-1),{operation:'revoke',name:'A',rootDir:f.roots[0].canonicalRoot});
 assert.deepEqual(f.saved().map(g=>g.projectId),['project-b']);
 assert.equal((await f.list('project-a')).status,403);
 assert.deepEqual((await f.post('projects')).body,{status:'ready',projectIds:['project-b']});
 assert.deepEqual((await f.manage()).body.projects.map(r=>[r.projectId,r.state,r.canGrant,r.canRevoke]),[
  ['project-a','not-authorized',true,false],
  ['project-b','authorized',false,true],
 ]);
}));

test('AUTH03-W05 revoke is busy while a request runs and blocks new requests during approval',()=>fixture(async f=>{
 assert.deepEqual(await f.edit({expectedRevision:await f.revision(),projectId:'project-b',operation:'grant'}),{status:200,body:{status:'committed'}});
 assert.equal(f.approvals.length,1);
 assert.equal((await f.list('project-b')).status,200);
 const held=f.holdRead();
 const running=f.list('project-a');
 await held.entered;
 try{
  const rev=await f.revision();
  assert.deepEqual(await f.edit({expectedRevision:rev,projectId:'project-a',operation:'revoke'}),{status:409,body:{status:'busy'}});
  assert.equal(f.approvals.length,1,'a busy revoke must not open a native approval');
 }finally{held.release();}
 assert.equal((await running).status,200);

 const rev=await f.revision();
 const gate=deferred();
 const entered=deferred();
 f.setApprove(()=>{entered.resolve();return gate.promise;});
 const pending=f.edit({expectedRevision:rev,projectId:'project-a',operation:'revoke'});
 await entered.promise;
 assert.equal((await f.list('project-a')).status,403,'new same-project requests are refused during the revoke window');
 assert.equal((await f.list('project-b')).status,200);
 assert.deepEqual((await f.post('projects')).body,{status:'ready',projectIds:['project-b']});
 gate.resolve(true);
 assert.deepEqual(await pending,{status:200,body:{status:'committed'}});
 assert.deepEqual(f.saved().map(g=>g.projectId),['project-b']);
 assert.equal((await f.list('project-a')).status,403);
}));

test('AUTH03-W06 an unverified receipt restricts the project and is not retried',()=>fixture(async f=>{
 assert.deepEqual(await f.edit({expectedRevision:await f.revision(),projectId:'project-b',operation:'grant'}),{status:200,body:{status:'committed'}});
 const rev=await f.revision();
 f.failWrites();
 assert.deepEqual(await f.edit({expectedRevision:rev,projectId:'project-a',operation:'revoke'}),{status:503,body:{status:'unknown'}});
 assert.equal(f.approvals.length,2);
 assert.deepEqual(f.saved().map(g=>g.projectId),['project-a','project-b']);
 assert.equal((await f.list('project-a')).status,403);
 assert.equal((await f.list('project-b')).status,200);
 assert.deepEqual((await f.manage()).body.projects.map(r=>[r.projectId,r.state,r.canGrant,r.canRevoke]),[
  ['project-a','unavailable',false,false],
  ['project-b','authorized',false,true],
 ]);
 assert.deepEqual(await f.edit({expectedRevision:rev,projectId:'project-a',operation:'revoke'}),{status:503,body:{status:'unknown'}});
 assert.equal(f.approvals.length,2,'an unresolved receipt must not trigger another approval');
}));

test('AUTH03-W07 an unreadable or missing receipt denies AI admission and never writes',()=>fixture(async f=>{
 assert.deepEqual(await f.manage(),{status:501,body:{status:'unavailable'}});
 assert.equal((await f.edit({expectedRevision:'a'.repeat(64),projectId:'project-b',operation:'grant'})).status,501);
 assert.equal((await f.list('project-a')).status,403);
 assert.deepEqual((await f.post('projects')).body,{status:'ready',projectIds:[]});
 assert.deepEqual((await f.read()).body,{status:'ready',projects:[
  {projectId:'project-a',name:'A',state:'unavailable'},
  {projectId:'project-b',name:'B',state:'unavailable'},
 ]});
 assert.equal(f.approvals.length,0);
}, {missingReceipt:true}));


test('AUTH03-W08 old bootstrap CLI cannot write under the live Host lock and interoperates after close',()=>fixture(async f=>{
 const rev=await f.revision();
 assert.deepEqual(await f.edit({expectedRevision:rev,projectId:'project-b',operation:'grant'}),{status:200,body:{status:'committed'}});
 const cli=createBootstrapStore(f.store,f.vault);
 assert.throws(()=>cli.save({version:1,projects:[{projectId:'project-a',rootToken:f.roots[0].rootToken}],catalog:[]}),/Close Host/);
 assert.deepEqual(f.saved().map(g=>g.projectId),['project-a','project-b']);
 await f.stop();
 const loaded=JSON.parse(createBootstrapStore(f.store,f.vault).load());
 assert.deepEqual(loaded.projects.map(g=>g.projectId),['project-a','project-b']);
 createBootstrapStore(f.store,f.vault).save({version:1,projects:[{projectId:'project-a',rootToken:f.roots[0].rootToken}],catalog:[]});
 await f.startFresh();
 assert.deepEqual((await f.manage()).body.projects.map(r=>[r.projectId,r.state,r.canGrant,r.canRevoke]),[
  ['project-a','authorized',false,true],
  ['project-b','not-authorized',true,false],
 ]);
 assert.equal((await f.list('project-b')).status,403);
 assert.equal((await f.list('project-a')).status,200);
 assert.equal((await f.post('projects')).body.projectIds.join(','),'project-a');
}));

test('AUTH03-W09 unauthenticated, wrong-origin and legacy calls cannot grant or bypass admission',()=>fixture(async f=>{
 const rev=await f.revision();
 for(const [action,body] of [
  ['project-authorization-edit',{expectedRevision:rev,projectId:'project-b',operation:'grant'}],
  ['project-authorization-manage',{}],
 ]){
  assert.equal((await f.raw(action,{headers:{origin:f.url()},body})).status,403,'missing token '+action);
  assert.equal((await f.raw(action,{headers:{origin:'http://127.0.0.1:9','x-ws-token':f.currentToken()},body})).status,403,'wrong origin '+action);
 }
 assert.equal(f.approvals.length,0);
 assert.deepEqual(f.saved().map(g=>g.projectId),['project-a']);
 assert.equal((await f.raw('project-authorization-read',{headers:{origin:f.url(),'x-ws-token':f.currentToken()},body:{operation:'grant'}})).status,400);
 const read=await f.read();
 assert.equal(read.status,200);
 assert.deepEqual(Object.keys(read.body).sort(),['projects','status']);
 for(const row of read.body.projects)assert.deepEqual(Object.keys(row).sort(),['name','projectId','state']);
 assert.equal((await f.list('project-b')).status,403);
 assert.deepEqual((await f.post('projects')).body,{status:'ready',projectIds:['project-a']});
}));
