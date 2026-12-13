import assert from 'node:assert/strict';
import {test} from 'node:test';
import {execFileSync,spawn} from 'node:child_process';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,existsSync,realpathSync,unlinkSync,copyFileSync} from 'node:fs';
import {join,basename} from 'node:path';
import {tmpdir} from 'node:os';
import {createReleaseManager,outsideInstall,assertStagePath,ensureStoreKind} from '../../tools/release/manager.mjs';

function fixture(fn){
 const base=mkdtempSync(join(realpathSync.native(tmpdir()),'ws-release-'));
 const source=join(base,'source'),root=join(base,'install'),data=join(base,'workspace');
 mkdirSync(source);mkdirSync(data);writeFileSync(join(data,'sentinel'),'do not touch');
 function git(...args){return execFileSync('git',args,{cwd:source,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();}
 git('init','-b','release/stable');git('config','user.email','test@example.invalid');git('config','user.name','Release test');
 // The fake builder's artifact is intentionally ignored, like real dist/node_modules/native outputs.
 writeFileSync(join(source,'.gitignore'),'artifact.txt\n');git('add','.gitignore');git('commit','-m','ignore generated fixture artifact');
 function commit(body){writeFileSync(join(source,'app.txt'),body);git('add','app.txt');git('commit','-m',body);return git('rev-parse','HEAD');}
 const first=commit('first');let builds=0,fail=false;
 const manager=createReleaseManager({root,remote:source,build:cwd=>{builds++;if(fail)throw Error('build failed');writeFileSync(join(cwd,'artifact.txt'),'ready');},verify:cwd=>{if(!existsSync(join(cwd,'artifact.txt')))throw Error('Missing release output');}});
 try{fn({root,data,source,git,commit,first,manager,get builds(){return builds;},fail(){fail=true;},recover(){fail=false;}});}
 finally{assert.equal(readFileSync(join(data,'sentinel'),'utf8'),'do not touch');rmSync(base,{recursive:true,force:true});}
}

test('REL01 first install, unchanged check, incremental update and rollback',()=>fixture(f=>{
 f.manager.init('stable');
 assert.deepEqual(f.manager.check(),{channel:'stable',current:null,previous:null,latest:f.first,updateAvailable:true});
 assert.equal(f.manager.update(f.first).status,'updated');
 assert.equal(f.manager.update(f.first).status,'unchanged');assert.equal(f.builds,1);
 let launch=f.manager.beginLaunch(),old=launch.cwd;
 assert.match(basename(old),/^[0-9a-f]{16}$/);assert.equal(launch.sha,f.first);launch.unlock();
 const second=f.commit('second');
 assert.equal(f.manager.update(second).status,'updated');
 assert.equal(readFileSync(join(old,'app.txt'),'utf8'),'first');
 launch=f.manager.beginLaunch();assert.equal(readFileSync(join(launch.cwd,'app.txt'),'utf8'),'second');launch.unlock();
 assert.equal(f.manager.rollback().sha,f.first);
 assert.equal(f.manager.status().current,f.first);
 assert.equal(f.manager.rollback().sha,second);
}));
test('REL02 build failure leaves previous active and can be retried',()=>fixture(f=>{
 f.manager.init('stable');f.manager.update(f.first);
 const second=f.commit('second');f.fail();
 assert.throws(()=>f.manager.update(second),/build failed/);
 assert.equal(f.manager.status().current,f.first);
 assert.equal(existsSync(join(f.root,'operation.lock')),false);
 f.recover();assert.equal(f.manager.update(second).sha,second);
}));
test('REL03 exact approved current channel head required; no implicit downgrade',()=>fixture(f=>{
 f.manager.init('stable');assert.throws(()=>f.manager.update('HEAD'),/SHA/);
 f.manager.update(f.first);
 const second=f.commit('second');
 assert.throws(()=>f.manager.update(f.first),/head changed/);
 f.manager.update(second);
 f.git('reset','--hard',f.first);
 assert.throws(()=>f.manager.update(f.first),/Non-fast-forward/);
 assert.equal(f.manager.status().current,second);
}));
test('REL04 lock prevents update during launch; data remains outside install',()=>fixture(f=>{
 f.manager.init('stable');f.manager.update(f.first);
 const launch=f.manager.beginLaunch();
 try{
  assert.throws(()=>f.manager.update(f.first),/EEXIST/);
  assert.throws(()=>f.manager.rollback(),/EEXIST/);
  assert.throws(()=>outsideInstall(f.root,launch.cwd),/separate/);
  assert.throws(()=>outsideInstall(f.root,join(f.root,'..')),/separate/);
  assert.equal(outsideInstall(f.root,f.data),f.data);
 }finally{launch.unlock();}
 assert.equal(f.manager.update(f.first).status,'unchanged');
}));
test('REL05 reject nonempty install, changed staged source, invalid pointer and foreign upstream',()=>fixture(f=>{
 const wrong=createReleaseManager({root:f.data,remote:f.source,build:()=>{}});
 assert.throws(()=>wrong.init('stable'),/empty/);
 f.manager.init('stable');f.manager.update(f.first);
 const launch=f.manager.beginLaunch();writeFileSync(join(launch.cwd,'app.txt'),'local edits');launch.unlock();
 assert.throws(()=>f.manager.beginLaunch(),/source has changed/);
 assert.throws(()=>f.manager.update(f.first),/source has changed/);
 const foreign=createReleaseManager({root:f.root,remote:f.data,build:()=>{}});
 assert.throws(()=>foreign.status(),/upstream/);
 writeFileSync(join(f.root,'state.json'),JSON.stringify({version:1,channel:'stable',active:{sha:f.first,slot:'../workspace'},previous:null}));
 assert.throws(()=>f.manager.status(),/Invalid release state/);
}));
test('REL06 preview never follows stable branch',()=>fixture(f=>{
 f.git('branch','wip/v01-ai-chat-release-r1',f.first);
 f.commit('stable-only');
 f.manager.init('preview');
 assert.equal(f.manager.check().latest,f.first);
 assert.equal(f.manager.update(f.first).sha,f.first);
 assert.equal(f.manager.status().channel,'preview');
}));

 test('REL08 stage path budget rejects deep Windows installs before build',()=>{
  assert.doesNotThrow(()=>assertStagePath(join(tmpdir(),'ws'),'linux'));
  assert.throws(()=>assertStagePath(join(tmpdir(),'x'.repeat(120),'versions','0000000000000000'),'win32'),/path too long/);
 });

test('REL09 missing prepared output refuses launch and rollback without moving pointer',()=>fixture(f=>{
 f.manager.init('stable');f.manager.update(f.first);
 let launched=f.manager.beginLaunch();const old=launched.cwd;launched.unlock();
 const second=f.commit('second');f.manager.update(second);
 unlinkSync(join(old,'artifact.txt'));
 assert.throws(()=>f.manager.rollback(),/Missing release output/);
 assert.equal(f.manager.status().current,second);
 launched=f.manager.beginLaunch();unlinkSync(join(launched.cwd,'artifact.txt'));launched.unlock();
 assert.throws(()=>f.manager.beginLaunch(),/Missing release output/);
 assert.throws(()=>f.manager.update(second),/Missing release output/);
 assert.equal(f.manager.status().current,second);
 assert.equal(existsSync(join(f.root,'operation.lock')),false);
}));

test('REL12 untracked source injection refuses launch and update',()=>fixture(f=>{
 f.manager.init('stable');f.manager.update(f.first);
 const active=f.manager.beginLaunch(),injected=join(active.cwd,'injected-runtime.mjs');
 writeFileSync(injected,'export const injected = true;');
 active.unlock();
 assert.throws(()=>f.manager.beginLaunch(),/source has changed/);
 assert.throws(()=>f.manager.update(f.first),/source has changed/);
 unlinkSync(injected);
 const recovered=f.manager.beginLaunch();
 try{assert.equal(recovered.sha,f.first);}
 finally{recovered.unlock();}
}));

test('REL14 Windows double-click command opens the configured menu and exits cleanly',{timeout:20000},async()=>{
 assert.equal(process.platform,'win32');
 const base=mkdtempSync(join(realpathSync.native(tmpdir()),'ws-desktop-'));
 const root=join(base,'app'),store=join(base,'workspace'),control=join(base,'control');
 mkdirSync(store);mkdirSync(control);
 const manager=createReleaseManager({root});
 manager.init('preview');
 for(const file of ['desktop.mjs','manager.mjs','launcher.mjs','host-entry.mjs','WeaveSpace.cmd']){
  copyFileSync(join(process.cwd(),'tools/release',file),join(control,file));
 }
 writeFileSync(join(control,'local-install.json'),JSON.stringify({root,store},null,2)+'\n');
 const child=spawn('cmd.exe',['/d','/c',join(control,'WeaveSpace.cmd')],{stdio:['pipe','pipe','pipe'],windowsHide:true});
 let output='',errors='';
 child.stdout.setEncoding('utf8');child.stdout.on('data',v=>output+=v);
 child.stderr.setEncoding('utf8');child.stderr.on('data',v=>errors+=v);
 try{
  child.stdin.end('0\n');
  const code=await new Promise(resolve=>child.once('close',resolve));
  assert.equal(code,0,errors);
  assert.match(output,/WeaveSpace \| preview/);
  assert.match(output,/1\. Start current version/);
  assert.match(output,/0\. Exit/);
 }finally{
  if(child.exitCode===null&&child.signalCode===null)child.kill();
  rmSync(base,{recursive:true,force:true});
 }
});

test('F07-06 release launch refuses development Store before acquiring launch lock',async()=>{
 const base=mkdtempSync(join(realpathSync.native(tmpdir()),'ws-release-refusal-'));
 try{
  const root=join(base,'install'),store=join(base,'store');mkdirSync(root);mkdirSync(store);ensureStoreKind(store,'development');
  const {launch,initializeReleaseAi}=await import('../../tools/release/launcher.mjs');
  const manager={beginLaunch:()=>assert.fail('foreign Store must be refused before acquiring release lock')};
  await assert.rejects(launch({manager,root,store}),/Store kind mismatch/);
  await assert.rejects(initializeReleaseAi({manager,root,store}),/Store kind mismatch/);
  assert.equal(existsSync(join(store,'workspace.lock')),false);
 }finally{rmSync(base,{recursive:true,force:true});}
});
