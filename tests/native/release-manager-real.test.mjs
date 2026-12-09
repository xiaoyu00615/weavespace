/**
 * Real two-version build and production preview on an isolated Windows CI runner.
 * Local Git refs and a local-only HTML change; no actual publication.
 * Each disposable Host uses a separate store because cleanup is forced in CI.
 * Normal user shutdown and reopening the same store remain separate gates.
 */
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {execFileSync,spawn} from 'node:child_process';
import {mkdtempSync,mkdirSync,rmSync,writeFileSync,readFileSync,realpathSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createReleaseManager} from '../../tools/release/manager.mjs';

const delay=ms=>new Promise(r=>setTimeout(r,ms));
const request=async path=>fetch('http://127.0.0.1:5178'+path,{signal:AbortSignal.timeout(3000)});
const git=(cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();

test('REL07 real pinned source prepare and production preview; REL10 actual update and rollback',{timeout:900000},async t=>{
 assert.equal(process.platform,'win32');
 const source=resolve('.'),head=git(source,'rev-parse','HEAD');
 assert.equal(head,process.env.GITHUB_SHA);
 git(source,'update-ref','refs/heads/release/stable',head);
 const base=mkdtempSync(join(realpathSync.native(tmpdir()),'wr-')),root=join(base,'app');
 const fixture=join(base,'edit');
 const manager=createReleaseManager({root,remote:source});
 const managerUrl=pathToFileURL(join(source,'tools/release/manager.mjs')).href;
 const launcherUrl=pathToFileURL(join(source,'tools/release/launcher.mjs')).href;
 const snapshots=[];
 function checkStores(){
  for(const {store,snapshot} of snapshots){
   assert.equal(readFileSync(join(store,'sentinel.txt'),'utf8'),'preserve');
   if(snapshot!==null)assert.deepEqual(readFileSync(join(store,'workspace.json')),snapshot);
  }
 }
 async function probe(sha,name,marker){
  const store=join(base,name);mkdirSync(store);writeFileSync(join(store,'sentinel.txt'),'preserve');
  const code=[
   'import {createReleaseManager} from '+JSON.stringify(managerUrl)+';',
   'import {launch} from '+JSON.stringify(launcherUrl)+';',
   'const options='+JSON.stringify({root,store,remote:source})+';',
   'await launch({manager:createReleaseManager(options),root:options.root,store:options.store});',
  ].join('\n');
  const child=spawn(process.execPath,['--input-type=module','-e',code],{cwd:source,stdio:['ignore','pipe','pipe'],windowsHide:true});
  let output='',stderr='',spawnError;
  child.stdout.setEncoding('utf8');child.stdout.on('data',c=>output+=c);
  child.stderr.setEncoding('utf8');child.stderr.on('data',c=>stderr+=c);
  child.on('error',e=>{spawnError=e;});
  const closed=new Promise(res=>child.once('close',res));
  try{
   let ready=false;const deadline=Date.now()+45000;
   while(Date.now()<deadline){
    if(spawnError)throw spawnError;
    if(output.includes('WeaveSpace '+sha+' READY: http://127.0.0.1:5178/')){ready=true;break;}
    if(child.exitCode!==null||child.signalCode!==null)break;
    await delay(100);
   }
   assert.ok(ready,'Launcher did not confirm startup: '+output+' '+stderr);
   const html=await request('/');assert.equal(html.status,200);const markup=await html.text();
   assert.match(markup,/<script[^>]+src=/);
   assert.equal(markup.includes('REL10-CI-NEW-VERSION'),marker);
   const health=await request('/api/health');assert.equal(health.status,200);
   const h=await health.json();assert.equal(h.status,'APPLIED');assert.equal(h.workspaceMode,'multi');
   const projects=await request('/api/projects');assert.deepEqual((await projects.json()).projects,[]);
   const ai=await request('/api/extensions/ai/availability');assert.deepEqual(await ai.json(),{status:'APPLIED',available:false});
   assert.throws(()=>manager.update(sha),/EEXIST/);
   console.log('Production preview verified: '+name+' '+sha+' marker='+marker);
  }finally{
   // Forced cleanup is confined to this disposable CI child tree.
   if(child.exitCode===null&&child.signalCode===null&&child.pid){
    execFileSync('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{stdio:'ignore'});
    await Promise.race([closed,delay(8000)]);
   }
   if(child.exitCode===null&&child.signalCode===null&&child.pid)throw Error('Owned CI launcher tree did not exit');
  }
  const lock=join(root,'operation.lock');
  // Only the test-owned installation lock may be removed, after the process tree exits.
  if(existsSync(lock))rmSync(lock);
  const config=join(store,'workspace.json');
  snapshots.push({store,snapshot:existsSync(config)?readFileSync(config):null});
  checkStores();
 }
 try{
  manager.init('stable');assert.equal(manager.check().latest,head);
  assert.equal(manager.update(head).sha,head);
  let prepared=manager.beginLaunch(),oldPath=prepared.cwd;
  try{assert.match(oldPath,/[/\\][0-9a-f]{16}$/);assert.equal(prepared.sha,head);console.log('Prepared directory length: '+oldPath.length);}
  finally{prepared.unlock();}
  assert.equal(manager.update(head).status,'unchanged');
  await probe(head,'store-a',false);
  console.log('REL07 real staged build and proxied managed Host health verified at '+head);
  await t.test('REL10 real successor build, active version switch and previous version rollback',async()=>{
   git(source,'worktree','add','--detach',fixture,head);
   const html=join(fixture,'apps/shell/index.html');
   const original=readFileSync(html,'utf8');assert.ok(original.includes('</title>'));
   writeFileSync(html,original.replace('</title>',' REL10-CI-NEW-VERSION</title>'));
   git(fixture,'add','apps/shell/index.html');
   git(fixture,'-c','user.name=Release CI','-c','user.email=release-ci@example.invalid','commit','-m','CI-only version marker');
   const next=git(fixture,'rev-parse','HEAD');
   assert.equal(git(fixture,'rev-parse','HEAD^'),head);
   git(source,'update-ref','refs/heads/release/stable',next,head);
   assert.equal(manager.check().latest,next);assert.equal(manager.check().updateAvailable,true);
   assert.equal(manager.update(next).sha,next);
   assert.deepEqual(manager.status(),{channel:'stable',current:next,previous:head});
   assert.ok(!readFileSync(join(oldPath,'apps/shell/dist/index.html'),'utf8').includes('REL10-CI-NEW-VERSION'));
   prepared=manager.beginLaunch();
   try{assert.notEqual(prepared.cwd,oldPath);assert.equal(prepared.sha,next);}
   finally{prepared.unlock();}
   checkStores();
   await probe(next,'store-b',true);
   assert.equal(manager.rollback().sha,head);
   assert.deepEqual(manager.status(),{channel:'stable',current:head,previous:next});
   checkStores();
   await probe(head,'store-c',false);
   checkStores();
   console.log('REL10 actual two-version build, activation, rollback, and external-store preservation verified');
  });
 }finally{
  if(existsSync(fixture))git(source,'worktree','remove','--force',fixture);
  rmSync(base,{recursive:true,force:true});
 }
});
