import assert from 'node:assert/strict';
import {test} from 'node:test';
import {resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {createShellServer} from '../../../../apps/server/src/server.ts';
import {createProjectRuntime} from '../../../../apps/server/src/project-runtime.ts';
import {createTerminalConsole} from '../../../../plugins/terminal/host/terminal-console.ts';
import {createTerminalExtension} from '../../../../plugins/terminal/host/terminal-extension.ts';

const terminalOrigin='http://127.0.0.1:5196',shellOrigin='http://127.0.0.1:5198';
const actorId='fixture-actor';
const root=resolve('fixture-root-host');
const intent={projectId:'project-a',profileId:'cmd',operationId:'op-http-1'};
const managed={create:deps=>createProjectRuntime({...deps,store:{
  durability:'memory',load:()=>[],async commitAdd(){throw Error('unexpected')},
  async commitRename(){throw Error('unexpected')},async commitRevoke(){throw Error('unexpected')}
},grantSource:'os-dialog',allowEphemeralRevocation:true})};
const runtime={list:()=>[{projectId:'project-a',name:'项目 A',status:'READY'}],
  assertUsable(id){if(id!=='project-a')throw Error('unavailable');return {projectId:id,providerId:'local:project-a',canonicalRoot:root,rootToken:'token-a'};}};
const permission={authorize(input){return {allowed:(input.action==='read'||input.action==='write')&&input.providerId==='local:project-a'};}};
function deferred(){let resolve,reject;const promise=new Promise((a,b)=>{resolve=a;reject=b;});return {promise,resolve,reject};}
async function until(fn,ms=5000,label='condition'){const end=Date.now()+ms;while(Date.now()<end){if(await fn())return;await delay(10);}assert.fail('expected '+label+' not observed');}
function adapterControl(){
  const c={made:[],writes:[],resizes:[],interrupts:[]};
  c.factory=(cfg)=>{const a={cfg,handle:null,context:null,queue:[]};
    a.acquire=async(handle,context)=>{a.handle=handle;a.context=context;c.made.push(a);return {status:'owned',owner:{release:async()=>({status:'released'})}};};
    a.write=(handle,text)=>{c.writes.push(text);return true;};
    a.resize=(handle,cols,rows)=>{c.resizes.push([cols,rows]);return true;};
    a.interrupt=(handle)=>{c.interrupts.push(handle);return true;};
    a.drainOutput=(handle)=>a.queue.shift()??null;return a;};
  return c;
}
async function withHost({terminal=true,control=adapterControl(),runConfirmation=()=>true,availability='ready',settingsStore}={},fn){
  const consoleRef={value:null};
  const guard={activity:()=>consoleRef.value.activity()};
  const host=await createShellServer({port:0,managed,allowedOrigins:[terminalOrigin,shellOrigin],
    ...(terminal?{localExtensionFactories:[{namespace:'terminal',create:()=>{
      const c=createTerminalConsole({actorId,terminalOrigin,runtime,permission,isDisposed:()=>false,
        availability,ptyModuleEntry:resolve('node-pty-fixture.js'),createAdapter:control.factory,
        runConfirmation,pumpIntervalMs:5,...(settingsStore?{settingsStore}:{})});
      consoleRef.value=c;
      return createTerminalExtension({console:c,terminalOrigin});
    }}],terminalGuard:guard}:{})});
  try{await fn({host,control,consoleRef});}
  finally{await host.close().catch(()=>{});}
}
async function tokenOf(host){
  const r=await fetch(host.url+'/api/session-token',{signal:AbortSignal.timeout(3000)});
  return (await r.json()).token;
}
async function rawPost(host,path,body,{token,origin=terminalOrigin,site='same-origin',headers={}}={}){
  return fetch(host.url+path,{method:'POST',headers:{
    'content-type':'application/json',...(token?{'x-ws-token':token}:{}),
    ...(origin!==undefined?{origin}:{}),...(site!==undefined?{'sec-fetch-site':site}:{}),...headers
  },body:JSON.stringify(body),signal:AbortSignal.timeout(5000)});
}
async function call(host,path,body,opts={}){
  const token=opts.token??await tokenOf(host);
  const r=await rawPost(host,path,body,{...opts,token});
  const text=await r.text();
  let json;try{json=JSON.parse(text);}catch{json={raw:text};}
  return {status:r.status,body:json,headers:r.headers};
}
function streamReader(response){
  const events=[];
  const decoder=new TextDecoder();
  const read=(async()=>{
    let buf='';
    for await(const chunk of response.body){
      buf+=decoder.decode(chunk,{stream:true});
      let nl;
      while((nl=buf.indexOf('\n'))>=0){
        const line=buf.slice(0,nl).trim();buf=buf.slice(nl+1);
        if(line)events.push(JSON.parse(line));
      }
    }
    if(buf.trim())events.push(JSON.parse(buf));
  })();
  return {events,read};
}

test('T62-H01 disabled terminal namespace and guard return 404 unavailable',async()=>{
  await withHost({terminal:false},async({host})=>{
    const token=await tokenOf(host);
    const s=await call(host,'/api/extensions/terminal/status',{}, {token});
    assert.equal(s.status,404);
    assert.deepEqual(s.body,{status:'unavailable'});
    const g=await call(host,'/api/terminal/guard',{}, {token});
    assert.equal(g.status,404);assert.deepEqual(g.body,{status:'unavailable'});
  });
});

test('T62-H02 exact Origin, Sec-Fetch-Site, token and action checks reject before any controller action',async()=>{
  await withHost({},async({host,control})=>{
    const token=await tokenOf(host);
    // Server-level cross-origin / missing token rejection.
    assert.equal((await call(host,'/api/extensions/terminal/status',{},{token,origin:shellOrigin})).status,403);
    assert.equal((await call(host,'/api/extensions/terminal/status',{},{token,origin:shellOrigin})).body.errorCode,'ERR_TERMINAL_FORBIDDEN');
    assert.equal((await call(host,'/api/extensions/terminal/status',{},{token:'invalid'})).status,403);
    assert.equal((await call(host,'/api/extensions/terminal/status',{},{token,origin:terminalOrigin,site:''})).status,403);
    assert.equal((await call(host,'/api/extensions/terminal/status',{},{token,origin:terminalOrigin,site:'cross-site'})).status,403);
    const unknown=await call(host,'/api/extensions/terminal/nope',{},{token});
    assert.equal(unknown.status,404);assert.deepEqual(unknown.body,{status:'error',errorCode:'ERR_TERMINAL_NOT_FOUND'});
    const extra=await call(host,'/api/extensions/terminal/create',{...intent,extra:true},{token});
    assert.equal(extra.status,400);assert.deepEqual(extra.body,{status:'error',errorCode:'ERR_TERMINAL_INVALID'});
    const ps7=await call(host,'/api/extensions/terminal/create',{...intent,profileId:'powershell-7'},{token});
    assert.equal(ps7.status,400);assert.deepEqual(ps7.body,{status:'error',errorCode:'ERR_TERMINAL_INVALID'});
    assert.equal(control.made.length,0);
    const ok=await call(host,'/api/extensions/terminal/status',{},{
      token,origin:terminalOrigin,site:'same-origin'
    });
    assert.equal(ok.status,200);assert.equal(ok.body.available,true);
    assert.equal(JSON.stringify(ok.body).includes(token),false);
    assert.equal(JSON.stringify(ok.body).includes(root),false);
    // Direct extension guard: missing/wrong trusted fields never reach console.
    const direct=createTerminalExtension({console:null,terminalOrigin});
    const denied=await direct.handlePost('/api/extensions/terminal/status',{},{
      clientKey:'k',isAuthorized:()=>true,signal:new AbortController().signal,stream(){},origin:'http://127.0.0.1:5999',secFetchSite:'same-origin'
    });
    assert.deepEqual(denied,{httpStatus:403,body:{status:'error',errorCode:'ERR_TERMINAL_FORBIDDEN'}});
    const missingSite=await direct.handlePost('/api/extensions/terminal/status',{},{
      clientKey:'k',isAuthorized:()=>true,signal:new AbortController().signal,stream(){},origin:terminalOrigin
    });
    assert.deepEqual(missingSite,{httpStatus:403,body:{status:'error',errorCode:'ERR_TERMINAL_FORBIDDEN'}});
    const wrongSite=await direct.handlePost('/api/extensions/terminal/status',{},{
      clientKey:'k',isAuthorized:()=>true,signal:new AbortController().signal,stream(){},origin:terminalOrigin,secFetchSite:'cross-site'
    });
    assert.deepEqual(wrongSite,{httpStatus:403,body:{status:'error',errorCode:'ERR_TERMINAL_FORBIDDEN'}});
  });
});

test('T62-H03 full HTTP flow: create, attach NDJSON, write, output, resize, interrupt, close, guard',async()=>{
  const control=adapterControl();
  const approval=deferred();
  await withHost({control,runConfirmation:()=>approval.promise},async({host})=>{
    const token=await tokenOf(host);
    const headers={token,origin:terminalOrigin,site:'same-origin'};
    const status=await call(host,'/api/extensions/terminal/status',{},headers);
    assert.deepEqual(status.body.profiles.map(p=>p.profileId),['cmd','windows-powershell-5.1']);
    const projects=await call(host,'/api/extensions/terminal/projects',{},headers);
    assert.deepEqual(projects.body,{status:'ok',projects:[{projectId:'project-a',displayName:'项目 A'}]});
    const created=await call(host,'/api/extensions/terminal/create',intent,headers);
    assert.equal(created.status,200);assert.equal(created.body.outcome,'pending');
    const id=created.body.session.sessionId,gen=created.body.session.generation;
    const replay=await call(host,'/api/extensions/terminal/create',intent,headers);
    assert.equal(replay.status,200);assert.equal(replay.body.outcome,'replayed');assert.equal(replay.body.session.sessionId,id);
    const busy=await call(host,'/api/extensions/terminal/create',{...intent,operationId:'op-http-2'},headers);
    assert.equal(busy.status,409);assert.equal(busy.body.errorCode,'ERR_TERMINAL_BUSY');
    const guardBusy=await call(host,'/api/terminal/guard',{},headers);
    assert.equal(guardBusy.status,200);
    assert.equal(guardBusy.body.activity.pendingApprovals,1);
    approval.resolve(true);
    await until(()=>control.made.length===1,5000,'native fake running');
    const sessions=await call(host,'/api/extensions/terminal/sessions',{},headers);
    assert.equal(sessions.body.sessions[0].phase,'running');
    assert.equal(sessions.body.sessions[0].projectLabel,'项目 A');
    // Open attach stream.
    const attachRes=await rawPost(host,'/api/extensions/terminal/attach',{sessionId:id,generation:gen},{token});
    assert.equal(attachRes.status,200);
    assert.match(attachRes.headers.get('content-type'),/^application\/x-ndjson/);
    assert.equal(attachRes.headers.get('cache-control'),'no-store');
    const reader=streamReader(attachRes);
    await until(()=>reader.events.length>=2,3000,'attached+buffer');
    assert.equal(reader.events[0].type,'attached');assert.equal(reader.events[0].gap,false);
    assert.equal(reader.events[1].type,'buffer');assert.equal(reader.events[1].text,'');
    const write=await call(host,'/api/extensions/terminal/write',{sessionId:id,generation:gen,text:'echo HTTP\r'},headers);
    assert.deepEqual(write.body,{status:'ok',accepted:true});
    control.made[0].queue.push('HTTP-OUTPUT\r\n');
    await until(()=>reader.events.some(e=>e.type==='output'&&e.text.includes('HTTP-OUTPUT')),3000,'stream output');
    const resize=await call(host,'/api/extensions/terminal/resize',{sessionId:id,generation:gen,cols:101,rows:37},headers);
    assert.deepEqual(resize.body,{status:'ok',accepted:true});
    const interrupt=await call(host,'/api/extensions/terminal/interrupt',{sessionId:id,generation:gen},headers);
    assert.deepEqual(interrupt.body,{status:'ok',accepted:true});
    const closing=call(host,'/api/extensions/terminal/close',{sessionId:id},headers);
    const close=await closing;
    assert.deepEqual(close.body,{status:'ok',cleanup:{status:'released',restartRequired:false}});
    await reader.read;
    assert.equal(reader.events.at(-1).type,'closed');
    assert.equal(reader.events.at(-1).cleanup.status,'released');
    assert.equal(reader.events.some(e=>e.type==='result'),false);
    const after=await call(host,'/api/extensions/terminal/write',{sessionId:id,generation:gen,text:'late'},headers);
    assert.equal(after.status,409);assert.equal(after.body.errorCode,'ERR_TERMINAL_NOT_RUNNING');
    const guard=await call(host,'/api/terminal/guard',{},headers);
    assert.deepEqual(guard.body,{status:'ok',state:'known',activity:{state:'known',pendingApprovals:0,starting:0,running:0,closing:0}});
    assert.equal(JSON.stringify(reader.events).includes(token),false);
  });
});

test('T72-H01 settings endpoints keep origin/token checks and read or save fixed four-field preferences',async()=>{
  const saved=[];
  const settingsStore={async read(){return {defaultProfileId:null,followActiveProject:true,fontSize:13,cursorBlink:false};},
    async save(next){saved.push(next);return true;}};
  await withHost({settingsStore},async({host,control})=>{
    const token=await tokenOf(host);
    const headers={token,origin:terminalOrigin,site:'same-origin'};
    const defaults=await call(host,'/api/extensions/terminal/settings',{},headers);
    assert.equal(defaults.status,200);
    assert.deepEqual(defaults.body,{status:'ok',settings:{defaultProfileId:null,followActiveProject:true,fontSize:13,cursorBlink:false}});
    const next={defaultProfileId:'windows-powershell-5.1',followActiveProject:false,fontSize:16,cursorBlink:true};
    const savedReply=await call(host,'/api/extensions/terminal/settings-save',next,headers);
    assert.equal(savedReply.status,200);
    assert.deepEqual(savedReply.body,{status:'ok',settings:next});
    assert.deepEqual(saved, [next]);
    assert.equal(JSON.stringify(savedReply.body).includes(token),false);
    assert.equal(control.made.length,0,'settings must not create sessions');
    assert.equal(control.writes.length+control.resizes.length+control.interrupts.length,0);

    for(const bad of [{...next,extra:true},{...next,fontSize:11},{...next,fontSize:21},{...next,fontSize:13.5},
      {...next,defaultProfileId:'powershell-7'},{...next,followActiveProject:'true'}]){
      const reply=await call(host,'/api/extensions/terminal/settings-save',bad,headers);
      assert.equal(reply.status,400);
      assert.deepEqual(reply.body,{status:'error',errorCode:'ERR_TERMINAL_INVALID'});
    }
    assert.equal(saved.length,1,'invalid settings must never reach the store');
    for(const badBody of [{extra:true},{settings:{}},null,[],{settings:{defaultProfileId:null}}]){
      assert.equal((await call(host,'/api/extensions/terminal/settings',badBody,headers)).status,400);
    }
    assert.equal((await call(host,'/api/extensions/terminal/settings',{},{token,origin:shellOrigin})).status,403);
    assert.equal((await call(host,'/api/extensions/terminal/settings',{},{token,origin:terminalOrigin,site:'cross-site'})).status,403);
    assert.equal((await call(host,'/api/extensions/terminal/settings',{},{token:'bad-token'})).status,403);
    assert.equal((await call(host,'/api/extensions/terminal/settings-save',next,{token,origin:shellOrigin})).status,403);
    assert.equal((await call(host,'/api/extensions/terminal/settings-save',next,{token,origin:terminalOrigin,site:'cross-site'})).status,403);
    assert.equal((await call(host,'/api/extensions/terminal/settings-save',next,{token:'bad-token'})).status,403);
    assert.equal(saved.length,1);
  });

  await withHost({settingsStore:{async read(){return {defaultProfileId:null,followActiveProject:true,fontSize:13,cursorBlink:false};},async save(){return false;}}},async({host})=>{
    const token=await tokenOf(host);
    const failed=await call(host,'/api/extensions/terminal/settings-save',
      {defaultProfileId:null,followActiveProject:true,fontSize:14,cursorBlink:false},
      {token,origin:terminalOrigin,site:'same-origin'});
    assert.equal(failed.status,503);
    assert.deepEqual(failed.body,{status:'error',errorCode:'ERR_TERMINAL_SETTINGS_SAVE_FAILED'});
  });

  await withHost({availability:'unsupported-platform'},async({host})=>{
    const token=await tokenOf(host);
    const headers={token,origin:terminalOrigin,site:'same-origin'};
    const status=await call(host,'/api/extensions/terminal/status',{},headers);
    assert.equal(status.status,200);assert.equal(status.body.available,false);
    const read=await call(host,'/api/extensions/terminal/settings',{},headers);
    assert.equal(read.status,200);
    assert.deepEqual(read.body,{status:'ok',settings:{defaultProfileId:null,followActiveProject:true,fontSize:13,cursorBlink:false}});
    const save=await call(host,'/api/extensions/terminal/settings-save',
      {defaultProfileId:'cmd',followActiveProject:false,fontSize:12,cursorBlink:true},headers);
    assert.equal(save.status,200);
    assert.equal(save.body.status,'ok');
    const create=await call(host,'/api/extensions/terminal/create',{projectId:'project-a',profileId:'cmd',operationId:'op-unavailable'},headers);
    assert.notEqual(create.status,200,'settings must not make terminal execution available');
  });

  const authGate={allowed:true};
  const direct=createTerminalExtension({console:{
    async settings(){return {httpStatus:200,body:{status:'ok',settings:{defaultProfileId:null,followActiveProject:true,fontSize:13,cursorBlink:false}}};},
    async saveSettings(){authGate.allowed=false;return {httpStatus:200,body:{status:'ok',settings:{defaultProfileId:null,followActiveProject:true,fontSize:13,cursorBlink:false}}};}
  },terminalOrigin});
  const revoked=await direct.handlePost('/api/extensions/terminal/settings-save',
    {defaultProfileId:null,followActiveProject:true,fontSize:13,cursorBlink:false},
    {clientKey:'k',isAuthorized:()=>authGate.allowed,signal:new AbortController().signal,stream(){},origin:terminalOrigin,secFetchSite:'same-origin'});
  assert.equal(revoked.httpStatus,403);
  assert.deepEqual(revoked.body,{status:'error',errorCode:'ERR_TERMINAL_FORBIDDEN'});

  await withHost({},async({host,consoleRef})=>{
    const token=await tokenOf(host);
    const headers={token,origin:terminalOrigin,site:'same-origin'};
    await consoleRef.value.close();
    const sealed=await call(host,'/api/extensions/terminal/settings',{},headers);
    assert.equal(sealed.status,503);
    assert.deepEqual(sealed.body,{status:'error',errorCode:'ERR_TERMINAL_UNAVAILABLE'});
    const sealedSave=await call(host,'/api/extensions/terminal/settings-save',
      {defaultProfileId:null,followActiveProject:true,fontSize:13,cursorBlink:false},headers);
    assert.equal(sealedSave.status,503);
    assert.deepEqual(sealedSave.body,{status:'error',errorCode:'ERR_TERMINAL_UNAVAILABLE'});
  });
});

test('T62-H04 guard body/auth validation and host-close fail-closed',async()=>{
  await withHost({},async({host})=>{
    const token=await tokenOf(host);
    assert.equal((await call(host,'/api/terminal/guard',{extra:1},{token})).status,400);
    assert.equal((await call(host,'/api/terminal/guard',{}, {token,origin:'https://invalid.example'})).status,403);
    assert.equal((await call(host,'/api/terminal/guard',{}, {token,origin:terminalOrigin,site:'cross-site'})).status,403);
    assert.equal((await call(host,'/api/terminal/guard',{}, {token})).status,200);
  });
  let guardFails=true;
  const host=await createShellServer({port:0,managed,allowedOrigins:[terminalOrigin],
    terminalGuard:{activity:()=>{if(guardFails)throw Error('closed');return {state:'known',pendingApprovals:0,starting:0,running:0,closing:0};}}});
  try{
    const token=await tokenOf(host);
    const bad=await call(host,'/api/terminal/guard',{}, {token,origin:terminalOrigin,site:'same-origin'});
    assert.equal(bad.status,503);assert.deepEqual(bad.body,{status:'error',errorCode:'ERR_TERMINAL_UNAVAILABLE'});
    guardFails=false;
    assert.equal((await call(host,'/api/terminal/guard',{}, {token,origin:terminalOrigin,site:'same-origin'})).status,200);
  }finally{await host.close();}
});


test('SEC-ASYNC-01-R01 aborted request never receives a successful post-await result',async()=>{
  const controller=new AbortController();
  const direct=createTerminalExtension({console:{
    async settings(){controller.abort();return {httpStatus:200,body:{status:'ok',settings:{defaultProfileId:null,followActiveProject:true,fontSize:13,cursorBlink:false}}};}
  },terminalOrigin});
  const result=await direct.handlePost('/api/extensions/terminal/settings',{},{
    clientKey:'k',isAuthorized:()=>true,signal:controller.signal,stream(){},
    origin:terminalOrigin,secFetchSite:'same-origin'
  });
  assert.equal(result.httpStatus,403,'an aborted request must not return protected settings');
  assert.deepEqual(result.body,{status:'error',errorCode:'ERR_TERMINAL_FORBIDDEN'});
});


// Deterministic post-await boundary matrix; no timers or native process fixtures.
for (const [action,method,body] of [
  ['settings','settings',{}],
  ['settings-save','saveSettings',{defaultProfileId:null,followActiveProject:true,fontSize:13,cursorBlink:false}],
  ['create','create',intent],
  ['close','closeSession',{sessionId:'fixture-session'}],
  ['attach','attach',{sessionId:'fixture-session',generation:1}]
]) {
  test('SEC-ASYNC-01-R02 '+action+' post-await authorization matrix',async()=>{
    for(const [abort,revoke] of [[false,false],[true,false],[false,true],[true,true]]) {
      const gate=deferred(), entered=deferred(), controller=new AbortController();
      let allowed=true, calls=0;
      const reply={httpStatus:200,body:{status:'ok'}};
      const direct=createTerminalExtension({console:{async [method](){
        calls++;entered.resolve();await gate.promise;return reply;
      }},terminalOrigin});
      const pending=direct.handlePost('/api/extensions/terminal/'+action,body,{
        clientKey:'k',isAuthorized:()=>allowed,signal:controller.signal,stream(){assert.fail('unexpected stream');},
        origin:terminalOrigin,secFetchSite:'same-origin'
      });
      // Race against early return so an invalid fixture fails instead of hanging.
      await Promise.race([entered.promise,pending.then(()=>assert.fail('controller not entered'))]);
      if(revoke)allowed=false;
      if(abort)controller.abort();
      gate.resolve();
      assert.deepEqual(await pending,abort||revoke?
        {httpStatus:403,body:{status:'error',errorCode:'ERR_TERMINAL_FORBIDDEN'}}:reply);
      assert.equal(calls,1);
    }
  });
}

test('SEC-ASYNC-01-R03 attach blocks subsequent events after abort or revocation',async()=>{
  for(const mode of ['abort','revoke','both']){
    const controller=new AbortController(), events=[];
    let allowed=true;
    const direct=createTerminalExtension({console:{async attach(address,emit,signal){
      assert.equal(signal,controller.signal);
      emit({type:'attached'});
      if(mode!=='abort')allowed=false;
      if(mode!=='revoke')controller.abort();
      assert.throws(()=>emit({type:'output',text:'must-not-escape'}),/extension disconnected/);
      return {httpStatus:200,body:null,streamHandled:true};
    }},terminalOrigin});
    const result=await direct.handlePost('/api/extensions/terminal/attach',{sessionId:'fixture-session',generation:1},{
      clientKey:'k',isAuthorized:()=>allowed,signal:controller.signal,stream:event=>events.push(event),
      origin:terminalOrigin,secFetchSite:'same-origin'
    });
    assert.deepEqual(events,[{type:'attached'}]);
    assert.deepEqual(result,{httpStatus:200,body:null,streamHandled:true});
  }
});
