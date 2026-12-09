/**
 * Real source preparation and actual production preview on an isolated Windows CI runner.
 * Local Git remote only; no real provider/secret, no user workspace.
 */
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {execFileSync,spawn} from 'node:child_process';
import {mkdtempSync,mkdirSync,rmSync,writeFileSync,readFileSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createReleaseManager} from '../../tools/release/manager.mjs';

const delay=ms=>new Promise(r=>setTimeout(r,ms));
const request=async path=>fetch('http://127.0.0.1:5178'+path,{signal:AbortSignal.timeout(3000)});
test('REL07 real pinned source prepare and production preview against disposable Host',{timeout:900000},async()=>{
 assert.equal(process.platform,'win32');
 const source=resolve('.');
 const head=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();
 assert.equal(head,process.env.GITHUB_SHA);
 // CI-local reference only. The actual GitHub stable branch is untouched.
 execFileSync('git',['update-ref','refs/heads/release/stable',head],{cwd:source});
 const base=mkdtempSync(join(realpathSync.native(tmpdir()),'wr-')),root=join(base,'app'),store=join(base,'store');
 mkdirSync(store);writeFileSync(join(store,'sentinel.txt'),'preserve');
 const manager=createReleaseManager({root,remote:source});
 let child,closed,output='',stderr='';
 try{
  manager.init('stable');assert.equal(manager.check().latest,head);
  assert.equal(manager.update(head).sha,head);
  const prepared=manager.beginLaunch();
  try{assert.match(prepared.cwd,/[/\\][0-9a-f]{16}$/);assert.equal(prepared.sha,head);console.log('Prepared directory length: '+prepared.cwd.length);}
  finally{prepared.unlock();}
  assert.equal(manager.update(head).status,'unchanged');
  const managerUrl=pathToFileURL(join(source,'tools/release/manager.mjs')).href;
  const launcherUrl=pathToFileURL(join(source,'tools/release/launcher.mjs')).href;
  const sourceCode=[
   'import {createReleaseManager} from '+JSON.stringify(managerUrl)+';',
   'import {launch} from '+JSON.stringify(launcherUrl)+';',
   'const options='+JSON.stringify({root,store,remote:source})+';',
   'await launch({manager:createReleaseManager(options),root:options.root,store:options.store});',
  ].join('\n');
  child=spawn(process.execPath,['--input-type=module','-e',sourceCode],{cwd:source,stdio:['ignore','pipe','pipe'],windowsHide:true});
  child.stdout.setEncoding('utf8');child.stdout.on('data',c=>output+=c);
  child.stderr.setEncoding('utf8');child.stderr.on('data',c=>stderr+=c);
  closed=new Promise(res=>child.once('close',res));
  let ready=false;const deadline=Date.now()+45000;
  while(Date.now()<deadline){
   if(output.includes(' READY: http://127.0.0.1:5178/')){ready=true;break;}
   if(child.exitCode!==null||child.signalCode!==null)break;
   await delay(100);
  }
  assert.ok(ready,'Launcher did not confirm startup: '+output+' '+stderr);
  const html=await request('/');assert.equal(html.status,200);assert.match(await html.text(),/<script[^>]+src=/);
  const health=await request('/api/health');assert.equal(health.status,200);
  const h=await health.json();assert.equal(h.status,'APPLIED');assert.equal(h.workspaceMode,'multi');
  const projects=await request('/api/projects');assert.deepEqual((await projects.json()).projects,[]);
  const ai=await request('/api/extensions/ai/availability');assert.deepEqual(await ai.json(),{status:'APPLIED',available:false});
  assert.equal(readFileSync(join(store,'sentinel.txt'),'utf8'),'preserve');
  assert.throws(()=>manager.update(head),/EEXIST/);
  console.log('REL07 real staged build and proxied managed Host health verified at '+head);
 }finally{
  // This disposable test uses an owned process tree; never do this to a user's Host.
  if(child&&child.exitCode===null&&child.signalCode===null){
   execFileSync('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{stdio:'ignore'});
   await Promise.race([closed,delay(8000)]);
  }
  if(child&&child.exitCode===null&&child.signalCode===null)throw Error('Owned CI launcher tree did not exit');
  rmSync(base,{recursive:true,force:true});
 }
});
