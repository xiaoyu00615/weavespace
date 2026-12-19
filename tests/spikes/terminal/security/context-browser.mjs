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
  // Use a positive control, real network/security events, and server-side request
  // evidence. A blocked/OOPIF document need not appear in Page.getFrameTree.
  const logs=[], requests=new Map(), failures=[], responses=[];
  shell.on('Log.entryAdded',({entry})=>logs.push({source:entry.source,text:entry.text}));
  shell.on('Network.requestWillBeSent',e=>requests.set(e.requestId,e.request.url));
  shell.on('Network.loadingFailed',e=>failures.push({requestId:e.requestId,errorText:e.errorText,blockedReason:e.blockedReason??null}));
  shell.on('Network.responseReceived',e=>responses.push({url:e.response.url,status:e.response.status,headers:e.response.headers}));
  await shell.send('Log.enable');
  await shell.send('Network.enable');
  const insertFrame=(id,url)=>ev(shell,'new Promise(resolve=>{const f=document.createElement("iframe");f.id='+JSON.stringify(id)+';f.onload=()=>resolve(true);f.src='+JSON.stringify(url)+';document.body.append(f)})');
  await insertFrame('control',fixture.origin+'/frame-control');
  assert.ok(fixture.events.some(e=>e.path==='/frame-control'&&e.dest==='iframe'),'control navigation did not reach server');
  assert.ok(fixture.events.some(e=>e.path==='/frame-control.js'&&e.dest==='script'),'allowed cross-origin frame did not load script');
  assert.equal(await ev(shell,'document.querySelector("#control").contentDocument===null'),true);
  const deniedUrl=fixture.origin+'/?frame-probe=1';
  await insertFrame('attack',deniedUrl);
  // Browser security diagnostics can arrive after iframe onload.
  const isSecurityLog=e=>e.text.includes(fixture.origin)&&/frame-ancestors|X-Frame-Options/i.test(e.text)&&/refused|violat|blocked/i.test(e.text);
  const isBlockedFailure=e=>requests.get(e.requestId)===deniedUrl&&(
    e.errorText==='net::ERR_BLOCKED_BY_RESPONSE'||e.blockedReason==='csp');
  for(let i=0;i<30&&!logs.some(isSecurityLog)&&!failures.some(isBlockedFailure);i++)await sleep(100);
  const securityLogs=logs.filter(isSecurityLog),blockedFailures=failures.filter(isBlockedFailure);
  const framing={positiveControlScriptLoaded:fixture.events.some(e=>e.path==='/frame-control.js'),
    deniedNavigationReachedServer:fixture.events.some(e=>e.path==='/?frame-probe=1'&&e.dest==='iframe'),
    deniedScriptRequested:fixture.events.some(e=>e.path==='/client.js?frame-probe=1'),
    securityLogs,blockedFailures,
    navigationResponses:responses.filter(e=>e.url===deniedUrl).map(e=>({status:e.status,headers:e.headers})),
    frameTree:await shell.send('Page.getFrameTree')};
  await writeFile(join(evidence,'framing-diagnostics.json'),JSON.stringify(framing,null,2));
  assert.ok(framing.deniedNavigationReachedServer,'denied navigation never reached server');
  assert.equal(framing.deniedScriptRequested,false,'protected frame requested executable script');
  assert.ok(securityLogs.length||blockedFailures.length,'no explicit browser framing-denial evidence');
  assert.equal(await ev(shell,'document.querySelector("#attack").contentDocument===null'),true);
  assert.equal(fixture.count(),1);
  record('shell-framing-denied',{blocked:true,positiveControl:true,securityLogs:securityLogs.length,blockedFailures:blockedFailures.length});
  await writeFile(join(evidence,'context-summary.json'),JSON.stringify({browser:version.Browser,cases,events:fixture.events,syntheticWrites:fixture.count()},null,2));
  assert.equal(cases.length,6);
}finally{
  trusted?.close();shell?.close();
  if(browser){try{await Promise.race([browser.send('Browser.close'),sleep(1500)])}catch{}browser.close()}
  if(chrome.exitCode===null)chrome.kill();
  await fixture?.close();
}
