import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {parseStartup,StartupArgsError} from '../../../../apps/server/src/startup-args.ts';
import {createTerminalHostStartup} from '../../../../apps/server/src/terminal-startup.ts';

const origin='http://127.0.0.1:5196';
function codeOf(argv){
  try{parseStartup(argv);return 'NO_ERROR';}
  catch(e){assert.ok(e instanceof StartupArgsError);return e.code;}
}

test('T62-S01 managed --terminal and --terminal-origin must be paired and exact',()=>{
  const ok=parseStartup(['--workspace-store','store','5197','--terminal','--terminal-origin',origin]);
  assert.equal(ok.mode,'managed');assert.equal(ok.storeDir,'store');assert.equal(ok.port,5197);
  assert.deepEqual(ok.terminal,{origin});
  assert.deepEqual(parseStartup(['--terminal','--terminal-origin','http://127.0.0.1:5296','--workspace-store','store']).terminal,{origin:'http://127.0.0.1:5296'});
  assert.equal(Object.hasOwn(parseStartup(['--workspace-store','store']),'terminal'),false);
  for(const argv of [
    ['--workspace-store','store','--terminal'],
    ['--workspace-store','store','--terminal-origin',origin],
    ['--workspace-store','store','--terminal','--terminal'],
    ['--workspace-store','store','--terminal-origin',origin,'--terminal-origin',origin],
    ['--workspace-store','store','--terminal','--terminal-origin'],
    ['--workspace-store','store','--terminal','--terminal-origin','--terminal'],
    ['--workspace-store','store','--terminal','--terminal-origin','https://127.0.0.1:5196'],
    ['--workspace-store','store','--terminal','--terminal-origin','http://localhost:5196'],
    ['--workspace-store','store','--terminal','--terminal-origin','http://127.0.0.1:5196/'],
    ['--workspace-store','store','--terminal','--terminal-origin','http://127.0.0.1:80'],
    ['--workspace-store','store','--terminal','--terminal-origin','http://127.0.0.1:5196?x=1'],
    ['--workspace-store','store','5196','--terminal','--terminal-origin',origin],
    ['--workspace','ws.json','--terminal','--terminal-origin',origin],
    ['D:/root','--terminal','--terminal-origin',origin]
  ]) assert.equal(codeOf(argv),'ERR_STARTUP_INVALID_TERMINAL',argv.join(' '));
});

test('T62-S02 startup availability maps unsupported platform/build and missing native/pty',()=>{
  const dir=mkdtempSync(join(tmpdir(),'ws-t62-startup-'));
  const stub=join(dir,'launcher.cjs');
  writeFileSync(stub,'module.exports={supported:true,createJob(){return {}},launch(){return {}},measureCommandLine(){return 1}};\n');
  const ptyFile=join(dir,'pty.cjs');writeFileSync(ptyFile,'module.exports={};\n');
  try{
    const base={terminalOrigin:origin,platform:'win32',arch:'x64',osRelease:'10.0.26200',launcherEntry:stub,ptyModuleEntry:ptyFile};
    assert.equal(createTerminalHostStartup({...base,platform:'linux'}).availability,'unsupported-platform');
    assert.equal(createTerminalHostStartup({...base,arch:'arm64'}).availability,'unsupported-platform');
    assert.equal(createTerminalHostStartup({...base,osRelease:'10.0.22000'}).availability,'unsupported-build');
    assert.equal(createTerminalHostStartup({...base,launcherEntry:join(dir,'missing.node')}).availability,'native-launcher-missing');
    assert.equal(createTerminalHostStartup({...base,ptyModuleEntry:null}).availability,'native-launcher-missing');
    const ready=createTerminalHostStartup(base);
    assert.equal(ready.availability,'ready');
    assert.equal(ready.factory.namespace,'terminal');
    assert.throws(()=>ready.guard.activity(),/unavailable|not ready/i);
    assert.throws(()=>createTerminalHostStartup({...base,terminalOrigin:'http://localhost:5196'}));
  }finally{rmSync(dir,{recursive:true,force:true});}
});

test('T62-S03 terminal factory composes console from trusted deps and guard counts only',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'ws-t62-startup-'));
  const stub=join(dir,'launcher.cjs');
  writeFileSync(stub,'module.exports={supported:true,createJob(){return {}},launch(){return {}},measureCommandLine(){return 1}};\n');
  const ptyFile=join(dir,'pty.cjs');writeFileSync(ptyFile,'module.exports={};\n');
  const root=resolve('fixture-startup-root');
  const runtime={list:()=>[{projectId:'project-a',name:'项目 A',status:'READY'}],
    assertUsable(id){if(id!=='project-a')throw Error('unexpected');return {projectId:id,providerId:'local:project-a',canonicalRoot:root,rootToken:'token-a'};}};
  const permission={authorize(input){return {allowed:input.action==='read'||input.action==='write'};}};
  const startup=createTerminalHostStartup({terminalOrigin:origin,platform:'win32',arch:'x64',osRelease:'10.0.26200',launcherEntry:stub,ptyModuleEntry:ptyFile});
  const ext=startup.factory.create({actorId:'fixture-actor',runtime,permission,isDisposed:()=>false});
  try{
    assert.equal(typeof ext.handlePost,'function');
    const request={clientKey:'ignored',isAuthorized:()=>true,signal:new AbortController().signal,stream(){},origin,secFetchSite:'same-origin'};
    const status=await ext.handlePost('/api/extensions/terminal/status',{},request);
    assert.equal(status.httpStatus,200);
    assert.equal(status.body.available,true);
    assert.deepEqual(status.body.profiles.map(p=>p.profileId),['cmd','windows-powershell-5.1']);
    assert.deepEqual(startup.guard.activity(),{state:'known',pendingApprovals:0,starting:0,running:0,closing:0});
    const projects=await ext.handlePost('/api/extensions/terminal/projects',{},request);
    assert.deepEqual(projects.body.projects,[{projectId:'project-a',displayName:'项目 A'}]);
  }finally{await ext.close?.();await startup.guard.close?.();rmSync(dir,{recursive:true,force:true});}
});
