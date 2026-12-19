import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createServer} from 'node:net';
import {createShellServer} from '../../../../apps/server/src/server.ts';
import {createProjectRuntime} from '../../../../apps/server/src/project-runtime.ts';

const managed={create:deps=>createProjectRuntime({...deps,store:{
  durability:'memory',load:()=>[],async commitAdd(){throw Error('unexpected add')},
  async commitRename(){throw Error('unexpected rename')},async commitRevoke(){throw Error('unexpected revoke')}
},grantSource:'os-dialog',allowEphemeralRevocation:true})};
const path=(owner,action='probe')=>'/api/extensions/'+owner+'/'+action;
const reply=owner=>({httpStatus:200,body:{status:'ready',owner}});
async function withHost(options,fn){
  const host=await createShellServer({port:0,managed,...options});
  try{await fn(host);}finally{await host.close();}
}
async function availability(host){
  const res=await fetch(host.url+'/api/extensions/ai/availability',{signal:AbortSignal.timeout(3000)});
  assert.equal(res.status,200);return (await res.json()).available;
}
async function post(host,p,overrides={}){
  const token=(await (await fetch(host.url+'/api/session-token',{signal:AbortSignal.timeout(3000)})).json()).token;
  const res=await fetch(host.url+p,{method:'POST',headers:{'content-type':'application/json','x-ws-token':token,origin:host.url,...overrides},body:'{}',signal:AbortSignal.timeout(3000)});
  return {status:res.status,body:await res.json()};
}
function descriptor(namespace,create){return {namespace,create};}
const noSideEffects=()=>({async handlePost(){return reply('fixture')}});
test('T02BB-P01 original absent extension availability and HTTP contract',async()=>{
  await withHost({},async h=>{
    assert.equal(await availability(h),false);
    assert.equal((await post(h,path('ai'))).status,501);
  });
});
test('T02BB-P02 original legacy factory is called once and keeps token/Origin gate',async()=>{
  let factories=0,calls=0;
  await withHost({createLocalExtension:()=>{factories++;return {async handlePost(p,b,r){
    calls++;assert.equal(r.isAuthorized(),true);return p===path('ai')?reply('ai'):null;
  }}}},async h=>{
    assert.equal(await availability(h),true);
    assert.deepEqual(await post(h,path('ai')),{status:200,body:{status:'ready',owner:'ai'}});
    assert.equal((await post(h,path('ai'),{origin:'https://invalid.example'})).status,403);
    assert.equal((await post(h,path('ai'),{'x-ws-token':'invalid'})).status,403);
    assert.equal((await post(h,path('other'))).status,404);
    assert.equal(factories,1);assert.equal(calls,2);
  });
});
test('T02BB-R01 named factories route exactly once and never fall back',async()=>{
  const calls=[];
  const factories=['ai','fixture'].map(namespace=>descriptor(namespace,()=>({
    async handlePost(p){calls.push([namespace,p]);return p===path(namespace,'missing')?null:reply(namespace);}
  })));
  await withHost({localExtensionFactories:factories},async h=>{
    assert.equal(await availability(h),true);
    assert.deepEqual(await post(h,path('ai')),{status:200,body:{status:'ready',owner:'ai'}});
    assert.deepEqual(await post(h,path('fixture')),{status:200,body:{status:'ready',owner:'fixture'}});
    assert.equal((await post(h,path('fixture','missing'))).status,404);
    assert.equal((await post(h,path('fixture-extra'))).status,404);
    assert.equal((await post(h,path('fixture'),{'x-ws-token':'invalid'})).status,403);
    assert.deepEqual(calls,[['ai',path('ai')],['fixture',path('fixture')],['fixture',path('fixture','missing')]]);
  });
});
test('T02BB-R02 one failed factory does not affect another or advertise AI',async()=>{
  let attempts=0;
  await withHost({localExtensionFactories:[
    descriptor('ai',()=>{attempts++;throw Error('synthetic failure')}),
    descriptor('fixture',()=>{attempts++;return noSideEffects()})
  ]},async h=>{
    assert.equal(await availability(h),false);
    assert.equal((await post(h,path('ai'))).status,501);
    assert.equal((await post(h,path('fixture'))).status,200);
    assert.equal(attempts,2);
  });
});
test('T02BB-R03 ambiguous configuration fails before any factory is invoked',async()=>{
  let calls=0;const create=()=>{calls++;return noSideEffects()};
  for(const options of [
    {localExtensionFactories:[descriptor('fixture',create),descriptor('fixture',create)]},
    {localExtensionFactories:[descriptor('fixture/extra',create)]},
    {createLocalExtension:create,localExtensionFactories:[descriptor('fixture',create)]}
  ]){
    let host;
    try{await assert.rejects(async()=>{host=await createShellServer({port:0,managed,...options})});}
    finally{await host?.close();}
  }
  assert.equal(calls,0);
});
test('T02BB-R04 concurrent and repeated Host close invokes legacy close once after admission closes',async()=>{
  let calls=0,disposedAtClose;
  const host=await createShellServer({port:0,managed,createLocalExtension:deps=>({
    ...noSideEffects(),async close(){calls++;disposedAtClose=deps.isDisposed();}
  })});
  await Promise.all([host.close(),host.close()]);await host.close();
  assert.equal(calls,1);assert.equal(disposedAtClose,true);
});
test('T02BB-R05 listen collision closes acquired extension and preserves startup error',async()=>{
  const blocker=createServer();
  await new Promise((resolve,reject)=>{blocker.once('error',reject);blocker.listen(0,'127.0.0.1',resolve)});
  let calls=0,disposedAtClose;
  try{
    await assert.rejects(createShellServer({port:blocker.address().port,managed,createLocalExtension:deps=>({
      ...noSideEffects(),async close(){calls++;disposedAtClose=deps.isDisposed();}
    })}),{code:'EADDRINUSE'});
    assert.equal(calls,1);assert.equal(disposedAtClose,true);
  }finally{await new Promise(resolve=>blocker.close(resolve));}
});
test('T02BB-R06 named shutdown attempts every owner even after a close error and reports failure',async()=>{
  const calls=[];
  const host=await createShellServer({port:0,managed,localExtensionFactories:[
    descriptor('ai',deps=>({...noSideEffects(),async close(){calls.push(['ai',deps.isDisposed()]);throw Error('synthetic close failure')}})),
    descriptor('fixture',deps=>({...noSideEffects(),async close(){calls.push(['fixture',deps.isDisposed()])}}))
  ]});
  const results=await Promise.allSettled([host.close(),host.close()]);
  assert.deepEqual(results.map(x=>x.status),['rejected','rejected']);
  assert.deepEqual(calls.sort(),[['ai',true],['fixture',true]]);
  await assert.rejects(host.close());
  assert.equal(calls.length,2);
});

test('T02BB-V01 closing Host revokes in-flight authorization before owner cleanup',async()=>{
  let entered,request,release,authorizedAtClose;
  const ready=new Promise(resolve=>{entered=resolve});
  const pending=new Promise(resolve=>{release=resolve});
  const host=await createShellServer({port:0,managed,localExtensionFactories:[descriptor('fixture',()=>({
    async handlePost(p,b,r){request=r;entered();await pending;return reply('fixture')},
    async close(){authorizedAtClose=request?.isAuthorized();release();}
  }))]});
  const response=post(host,path('fixture')).catch(()=>null);
  try{
    await Promise.race([ready,new Promise((_,reject)=>{const timer=setTimeout(()=>reject(Error('request did not enter')),4000);timer.unref()})]);
    assert.equal(request.isAuthorized(),true);
    await host.close();
    assert.equal(authorizedAtClose,false);
    assert.equal(request.isAuthorized(),false);
    await response;
  }finally{release();await host.close();}
});
test('T02BB-V02 fixture-only availability and throwing handler never cross owners',async()=>{
  let calls=0;
  await withHost({localExtensionFactories:[
    descriptor('fixture',()=>({async handlePost(){calls++;throw Error('synthetic handler failure')}})),
    descriptor('other',()=>({async handlePost(){throw Error('wrong owner')}}))
  ]},async h=>{
    assert.equal(await availability(h),false);
    assert.equal((await post(h,path('ai'))).status,404);
    const failed=await post(h,path('fixture'));
    assert.equal(failed.status,500);
    assert.doesNotMatch(JSON.stringify(failed.body),/synthetic handler failure/);
    assert.equal(calls,1);
  });
});
test('T02BB-V03 invalid definitions rejected before managed resource construction',async()=>{
  let resources=0;
  const unusable={create(){resources++;throw Error('must not construct')}};
  for(const definitions of [null,[descriptor('AI',noSideEffects)],[descriptor('fixture',null)],[null],Array.from({length:33},(_,i)=>descriptor('fixture-'+i,noSideEffects))]){
    await assert.rejects(createShellServer({port:0,managed:unusable,localExtensionFactories:definitions}),/Invalid local extension configuration/);
  }
  assert.equal(resources,0);
});
