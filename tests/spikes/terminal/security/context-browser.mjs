import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {createContextFixture} from './context-fixture.mjs';

const evidence=process.env.SPIKE_EVIDENCE;
assert.ok(evidence&&process.env.SPIKE_CHROME);
const profile=join(process.env.RUNNER_TEMP||evidence,'terminal-context-'+process.pid);
await mkdir(profile,{recursive:false});
const chrome=spawn(process.env.SPIKE_CHROME,[
  '--headless=new','--no-first-run','--no-default-browser-check',
  '--remote-debugging-address=127.0.0.1','--remote-debugging-port=0',
  '--user-data-dir='+profile,'about:blank'
],{stdio:['ignore','ignore','ignore'],windowsHide:true});
const cases=[];
let fixture,trusted,shell,browser;
const record=(name,details={})=>{cases.push({name,ok:true,...details});console.log('CONTEXT PASS',name)};
try{
  let port;
  for(let i=0;i<100;i++){
    try{port=(await readFile(join(profile,'DevToolsActivePort'),'utf8')).split(/\r?\n/)[0];if(/^\d+$/.test(port))break}catch{}
    if(chrome.exitCode!==null)throw Error('Chrome exited');
    await sleep(100);
  }
  assert.match(port||'',/^\d+$/);
  process.env.CDP_PORT=port;
  // Reuse the repository's existing CDP helper; do not add browser automation packages.
  const {connect,newTab,ev,waitFor}=await import('../../../../docs/evidence/ux-02c-05-tree-interactions/cdp.mjs');
  const version=await (await fetch('http://127.0.0.1:'+port+'/json/version')).json();
  browser=await connect(version.webSocketDebuggerUrl);
  fixture=await createContextFixture();
  trusted=(await newTab(fixture.origin+'/')).tab;
  shell=(await newTab(fixture.shellOrigin+'/')).tab;
  await waitFor(trusted,'window.fixtureReady===true');
  await waitFor(shell,'document.querySelector("#shell")');
  const tok=await ev(trusted,'fetch("/bootstrap").then(r=>r.json()).then(r=>r.token)');
  assert.equal(tok,fixture.token);
  assert.equal(await ev(trusted,'window.opener===null'),true);
  record('trusted-context-bootstrap');
  const call=(path,body,token=tok)=>ev(trusted,'callFixture('+JSON.stringify(path)+','+JSON.stringify(body)+','+JSON.stringify(token)+')');
  assert.equal((await call('/create',{project:'fixture-project'})).status,403);
  fixture.approve('fixture-project',-1);
  assert.equal((await call('/create',{project:'fixture-project'})).status,403);
  record('missing-and-expired-approval-denied');
  fixture.approve('fixture-project');
  assert.equal((await call('/create',{project:'other-project'})).status,403);
  const created=await call('/create',{project:'fixture-project'});
  assert.equal(created.status,200);
  const cap=created.data.capability;
  assert.equal((await call('/create',{project:'fixture-project'})).status,403);
  record('project-binding-and-one-time-approval');
  assert.equal((await call('/write',{project:'fixture-project',capability:'wrong',bytes:'fixture-byte'})).status,403);
  assert.equal((await call('/write',{project:'other-project',capability:cap,bytes:'fixture-byte'})).status,403);
  assert.equal((await call('/write',{project:'fixture-project',capability:cap,bytes:'fixture-byte'},'wrong')).status,403);
  assert.equal((await call('/write',{project:'fixture-project',capability:cap,bytes:'fixture-byte'})).data.writes,1);
  record('capability-client-project-binding');
  const origin=JSON.stringify(fixture.origin);
  assert.equal(await ev(shell,'fetch('+origin+'+"/bootstrap").then(()=>false,()=>true)'),true);
  // Deliberately leak test credentials to the attacking fixture to verify server-side origin rejection.
  const attackBody=JSON.stringify({project:'fixture-project',capability:cap,bytes:'fixture-byte'});
  const attack='fetch('+origin+'+"/write",{method:"POST",headers:{"Content-Type":"application/json","x-fixture-token":'+JSON.stringify(tok)+'},body:'+JSON.stringify(attackBody)+'}).then(()=>false,()=>true)';
  assert.equal(await ev(shell,attack),true);
  await ev(shell,'fetch('+origin+'+"/write",{method:"POST",mode:"no-cors",body:'+JSON.stringify(attackBody)+'}).then(()=>true,()=>false)');
  assert.equal(fixture.count(),1);
  assert.ok(fixture.events.some(e=>e.path==='/write'&&e.origin===fixture.shellOrigin&&e.accepted===false));
  record('shell-origin-rejected-even-with-test-credentials');
  // Real browser framing attempt. CSP frame-ancestors and X-Frame-Options deny it.
  await ev(shell,'new Promise(resolve=>{const f=document.createElement("iframe");f.id="attack";f.onload=()=>resolve(true);f.src='+origin+'+"/";document.body.append(f)})');
  assert.equal(await ev(shell,'document.querySelector("#attack").contentDocument===null'),true);
  const tree=await shell.send('Page.getFrameTree');
  const child=tree.frameTree.childFrames?.[0]?.frame;
  assert.ok(child,'framing attempt missing CDP child frame');
  assert.ok(child.unreachableUrl?.startsWith(fixture.origin)||child.url.startsWith('chrome-error:'),'frame was not blocked: '+JSON.stringify(child));
  assert.equal(fixture.count(),1);
  record('shell-framing-denied',{blocked:true});
  await writeFile(join(evidence,'context-summary.json'),JSON.stringify({browser:version.Browser,cases,events:fixture.events,syntheticWrites:fixture.count()},null,2));
  assert.equal(cases.length,6);
}finally{
  trusted?.close();shell?.close();
  if(browser){try{await Promise.race([browser.send('Browser.close'),sleep(1500)])}catch{}browser.close()}
  if(chrome.exitCode===null)chrome.kill();
  await fixture?.close();
}
