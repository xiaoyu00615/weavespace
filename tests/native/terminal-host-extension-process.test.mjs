import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtemp, mkdir, realpath, rm, readFile} from 'node:fs/promises';
import {realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {createShellServer} from '../../apps/server/src/server.ts';
import {createProjectRuntime} from '../../apps/server/src/project-runtime.ts';
import {inspectProjectRoot} from '../../packages/project-registry/index.ts';
import {createTerminalHostStartup} from '../../apps/server/src/terminal-startup.ts';

const terminalOrigin='http://127.0.0.1:5196';
async function until(fn,ms=15000,label='condition'){
  const end=Date.now()+ms;
  while(Date.now()<end){if(await fn())return;await delay(25);}
  assert.fail('expected '+label+' not observed');
}
async function tokenOf(host){
  const r=await fetch(host.url+'/api/session-token',{signal:AbortSignal.timeout(3000)});
  assert.equal(r.status,200);
  return (await r.json()).token;
}
async function call(host,path,body,token){
  const r=await fetch(host.url+path,{method:'POST',headers:{
    'content-type':'application/json','x-ws-token':token,origin:terminalOrigin,'sec-fetch-site':'same-origin'
  },body:JSON.stringify(body),signal:AbortSignal.timeout(10000)});
  const text=await r.text();
  let parsed;try{parsed=JSON.parse(text);}catch{parsed={raw:text};}
  return {status:r.status,body:parsed};
}
function streamReader(response){
  const events=[];const decoder=new TextDecoder();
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

test('T62-P01 real Windows Host HTTP terminal create, CMD I/O, attach stream, close release',{timeout:90000,skip:process.platform!=='win32'},async()=>{
  assert.equal(process.arch,'x64');
  const base=await mkdtemp(join(realpathSync.native(tmpdir()),'ws-t62-process-'));
  const root=join(base,'project');
  await mkdir(root);
  try{
    const inspected=inspectProjectRoot(root);
    assert.equal(inspected.status,'READY');
    const projectId='project-a';
    const record={projectId,name:'真实终端项目',rootDir:root,canonicalRoot:inspected.canonicalRoot,
      rootToken:inspected.rootToken,grantedAt:new Date().toISOString(),grantSource:'os-dialog'};
    const store={durability:'memory',load:()=>[record],
      async commitAdd(){throw Error('unexpected')},async commitRename(){throw Error('unexpected')},async commitRevoke(){throw Error('unexpected')}};
    const startup=createTerminalHostStartup({
      terminalOrigin, runConfirmation:()=>true, pumpIntervalMs:10
    });
    assert.equal(startup.availability,'ready','native launcher and root node-pty must be built/installed');
    const host=await createShellServer({
      port:0,
      managed:{create:deps=>createProjectRuntime({...deps,store,grantSource:'os-dialog',allowEphemeralRevocation:true})},
      localExtensionFactories:[startup.factory],
      terminalGuard:startup.guard,
      allowedOrigins:[terminalOrigin]
    });
    let token;
    try{
      token=await tokenOf(host);
      const status=await call(host,'/api/extensions/terminal/status',{},token);
      assert.equal(status.status,200);assert.equal(status.body.available,true);
      const projects=await call(host,'/api/extensions/terminal/projects',{},token);
      assert.deepEqual(projects.body.projects,[{projectId,displayName:'真实终端项目'}]);
      const marker='WS-T62-'+randomUUID().slice(0,8).toUpperCase();
      const created=await call(host,'/api/extensions/terminal/create',{projectId,profileId:'cmd',operationId:'op-real-'+randomUUID()},token);
      assert.equal(created.status,200,JSON.stringify(created.body));
      const id=created.body.session.sessionId,gen=created.body.session.generation;
      await until(async()=>{
        const s=await call(host,'/api/extensions/terminal/sessions',{},token);
        return s.body.sessions?.find(x=>x.sessionId===id)?.phase==='running';
      },30000,'real CMD session running');
      const attachRes=await fetch(host.url+'/api/extensions/terminal/attach',{method:'POST',headers:{
        'content-type':'application/json','x-ws-token':token,origin:terminalOrigin,'sec-fetch-site':'same-origin'
      },body:JSON.stringify({sessionId:id,generation:gen}),signal:AbortSignal.timeout(60000)});
      assert.equal(attachRes.status,200);
      const reader=streamReader(attachRes);
      await until(()=>reader.events.length>=2,5000,'attached frames');
      assert.equal(reader.events[0].type,'attached');
      const write=await call(host,'/api/extensions/terminal/write',{sessionId:id,generation:gen,text:'echo '+marker+'\r'},token);
      assert.deepEqual(write.body,{status:'ok',accepted:true});
      await until(()=>reader.events.some(e=>e.type==='output'&&e.text.includes(marker)),15000,'CMD marker output');
      const resize=await call(host,'/api/extensions/terminal/resize',{sessionId:id,generation:gen,cols:101,rows:37},token);
      assert.deepEqual(resize.body,{status:'ok',accepted:true});
      const guardRunning=await call(host,'/api/terminal/guard',{},token);
      assert.equal(guardRunning.status,200);assert.equal(guardRunning.body.activity.running,1);
      const closed=await call(host,'/api/extensions/terminal/close',{sessionId:id},token);
      assert.deepEqual(closed.body,{status:'ok',cleanup:{status:'released',restartRequired:false}});
      await reader.read;
      assert.equal(reader.events.at(-1).type,'closed');
      assert.equal(reader.events.at(-1).cleanup.status,'released');
      const late=await call(host,'/api/extensions/terminal/write',{sessionId:id,generation:gen,text:'late\r'},token);
      assert.equal(late.status,409);assert.equal(late.body.errorCode,'ERR_TERMINAL_NOT_RUNNING');
      const guardIdle=await call(host,'/api/terminal/guard',{},token);
      assert.deepEqual(guardIdle.body,{status:'ok',state:'known',activity:{state:'known',pendingApprovals:0,starting:0,running:0,closing:0}});
    }finally{
      await host.close();
    }
  }finally{
    await rm(base,{recursive:true,force:true,maxRetries:10,retryDelay:200});
  }
});

test('T72-P01 real Host persists settings in fixed file across restart and rejects bad requests',{timeout:90000,skip:process.platform!=='win32'},async()=>{
  assert.equal(process.arch,'x64');
  const base=await mkdtemp(join(realpathSync.native(tmpdir()),'ws-t72-process-'));
  const root=join(base,'project');
  const storeDir=join(base,'store');
  await mkdir(root);await mkdir(storeDir);
  const defaults={defaultProfileId:null,followActiveProject:true,fontSize:13,cursorBlink:false};
  const next={defaultProfileId:'windows-powershell-5.1',followActiveProject:false,fontSize:16,cursorBlink:true};
  const inspected=inspectProjectRoot(root);
  assert.equal(inspected.status,'READY');
  const projectId='project-a';
  const records=[{projectId,name:'真实终端项目',rootDir:root,canonicalRoot:inspected.canonicalRoot,
    rootToken:inspected.rootToken,grantedAt:new Date().toISOString(),grantSource:'os-dialog'}];
  const store={durability:'memory',load:()=>records.map(item=>({...item})),
    async commitAdd(){throw Error('unexpected')},async commitRename(){throw Error('unexpected')},async commitRevoke(){throw Error('unexpected')}};
  const startHost=async()=>{
    const startup=createTerminalHostStartup({terminalOrigin,storeDir,runConfirmation:()=>true,pumpIntervalMs:10});
    assert.equal(startup.availability,'ready','native launcher and root node-pty must be built/installed');
    const host=await createShellServer({port:0,
      managed:{create:deps=>createProjectRuntime({...deps,store,grantSource:'os-dialog',allowEphemeralRevocation:true})},
      localExtensionFactories:[startup.factory],terminalGuard:startup.guard,allowedOrigins:[terminalOrigin]});
    return host;
  };
  let host=await startHost();
  try{
    let token=await tokenOf(host);
    const initial=await call(host,'/api/extensions/terminal/settings',{},token);
    assert.equal(initial.status,200,JSON.stringify(initial.body));
    assert.deepEqual(initial.body,{status:'ok',settings:defaults});
    const saved=await call(host,'/api/extensions/terminal/settings-save',next,token);
    assert.equal(saved.status,200,JSON.stringify(saved.body));
    assert.deepEqual(saved.body,{status:'ok',settings:next});
    const file=join(storeDir,'terminal-preferences-v1.json');
    const raw=await readFile(file,'utf8');
    assert.ok(Buffer.byteLength(raw,'utf8')<=512);
    const parsed=JSON.parse(raw);
    assert.deepEqual(parsed,{version:1,...next});
    assert.deepEqual(Object.keys(parsed),['version','defaultProfileId','followActiveProject','fontSize','cursorBlink']);
    assert.deepEqual((await call(host,'/api/extensions/terminal/sessions',{},token)).body,{status:'ok',sessions:[]});
    const guard=await call(host,'/api/terminal/guard',{},token);
    assert.equal(guard.body.activity.running,0);
    const invalid=await call(host,'/api/extensions/terminal/settings-save',{...next,extra:true},token);
    assert.equal(invalid.status,400);assert.deepEqual(invalid.body,{status:'error',errorCode:'ERR_TERMINAL_INVALID'});
    const invalidRange=await call(host,'/api/extensions/terminal/settings-save',{...next,fontSize:21},token);
    assert.equal(invalidRange.status,400);
    assert.equal((await readFile(file,'utf8')),raw,'invalid saves must not change the file');
    const unauthorized=await fetch(host.url+'/api/extensions/terminal/settings',{method:'POST',headers:{
      'content-type':'application/json',origin:terminalOrigin,'sec-fetch-site':'same-origin'
    },body:'{}',signal:AbortSignal.timeout(5000)});
    assert.equal(unauthorized.status,403);
    await host.close();
    host=await startHost();
    token=await tokenOf(host);
    const reread=await call(host,'/api/extensions/terminal/settings',{},token);
    assert.equal(reread.status,200,JSON.stringify(reread.body));
    assert.deepEqual(reread.body,{status:'ok',settings:next},'Host restart with same storeDir must keep saved settings');
  }finally{
    await host.close().catch(()=>{});
    await rm(base,{recursive:true,force:true,maxRetries:10,retryDelay:200});
  }
});
