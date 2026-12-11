// Real Shell + owned legacy Host after Browser158; no reload, no native picker, no save.
import assert from 'node:assert/strict';
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
const url=process.env.WS_A11Y_APP_URL,port=Number(process.env.WS_A11Y_CDP_PORT),dir=process.env.WS_A11Y_EVIDENCE;
if(!url||new URL(url).hostname!=='127.0.0.1'||!Number.isInteger(port)||!dir||process.env.WS_DOCK158_LIVE!=='1')throw Error('Owned live fixture and CDP required');
const report={scope:'actual Shell / owned legacy Host / CDP observation and DOM UI controls',head:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),cases:[],snapshots:[],requests:[]};
let ws,seq=0,exit=2;const pending=new Map(),delay=ms=>new Promise(r=>setTimeout(r,ms));
const http=async path=>{const r=await fetch('http://127.0.0.1:'+port+path,{signal:AbortSignal.timeout(5000)});if(!r.ok)throw Error('CDP HTTP '+r.status);return r.json()};
function send(method,params={}){return new Promise((resolve,reject)=>{const id=++seq,timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout '+method));},5000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params}));});}
async function ev(expression){const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;}
async function wait(expr){for(let i=0;i<60;i++){if(await ev(expr))return;await delay(100);}throw Error('Precondition timeout: '+expr);}
async function click(sel){assert.equal(await ev('(()=>{const x=document.querySelector('+JSON.stringify(sel)+');if(!x||!x.getClientRects().length)return false;x.click();return true})()'),true,sel);}
const key='weavespace.theme-mist-gray:mist-gray';
const props=['--ws-workbench-chrome','--ws-workbench-empty-surface','--ws-workbench-empty-icon-surface','--ws-workbench-control-hover','--ws-workbench-pane-control-hover','--ws-workbench-pane-active-badge'];
async function snapshot(label){
 const expr=`(()=>{const q=s=>document.querySelector(s),shell=q('.shell'),keys=${JSON.stringify(props)},computed=e=>Object.fromEntries(keys.map(k=>[k,getComputedStyle(e).getPropertyValue(k).trim()]));return {computed:computed(shell),root:computed(document.documentElement),inline:Object.fromEntries(keys.map(k=>[k,shell.style.getPropertyValue(k)])),background:getComputedStyle(q('.main')).backgroundColor,editor:q('.editor__area')?.value??null,dirty:!!q('.statusbar__dirty'),groups:[...document.querySelectorAll('.pane[data-group-id]')].map(x=>x.getAttribute('data-group-id')),select:q('#ws-theme-select')?.value??null,optionValues:[...document.querySelectorAll('#ws-theme-select option')].map(x=>x.value),dock:!!q('.dock-status-panel')};})()`;
 const s=await ev(expr);report.snapshots.push({label,...s});return s;
}
async function choose(value){
 const ok=await ev('(()=>{const x=document.querySelector("#ws-theme-select");if(!x||x.disabled||![...x.options].some(o=>o.value==='+JSON.stringify(value)+'))return false;x.value='+JSON.stringify(value)+';x.dispatchEvent(new Event("change",{bubbles:true}));return true})()');assert.equal(ok,true,'explicit theme selection');await delay(120);
}
async function nav(which){await click('#workbench-nav-'+which);await wait('document.querySelector("#workbench-nav-'+which+'")?.getAttribute("aria-current")==="page"');}
async function shot(name){const r=await send('Page.captureScreenshot',{format:'png'});writeFileSync(join(dir,'browser159-'+name+'.png'),Buffer.from(r.data,'base64'));}
async function test(id,fn){try{await fn();report.cases.push({id,ok:true});console.log(id,'PASS');}catch(e){report.cases.push({id,ok:false,error:String(e)});console.error(id,'FAIL',String(e));}}
try{
 const targets=(await http('/json/list')).filter(t=>t.type==='page'&&t.url===url);if(targets.length!==1)throw Error('Expected exact unique page target');
 report.browser=(await http('/json/version')).Browser;ws=new WebSocket(targets[0].webSocketDebuggerUrl);
 await new Promise((res,rej)=>{const t=setTimeout(()=>rej(Error('CDP connect timeout')),5000);ws.onopen=()=>{clearTimeout(t);res()};ws.onerror=()=>{clearTimeout(t);rej(Error('CDP error'))}});
 ws.onmessage=e=>{const m=JSON.parse(e.data),p=pending.get(m.id);if(p){pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(Error(m.error.message)):p.resolve(m.result)}
 if(m.method==='Network.requestWillBeSent'){const q=m.params.request,path=new URL(q.url).pathname;if(path.startsWith('/api/'))report.requests.push({method:q.method,path});}};
 await send('Runtime.enable');await send('Page.enable');await send('Network.enable');await send('Page.bringToFront');
 await wait("!!document.querySelector('.editor__area') && !!document.querySelector('.statusbar__dirty')");
 const before=await snapshot('neutral-before');
 const preserve=s=>{assert.equal(s.editor,before.editor);assert.equal(s.dirty,true);assert.deepEqual(s.groups,before.groups);assert.deepEqual(s.root,before.root);assert.equal(s.dock,before.dock);};
 const neutral=s=>{assert.deepEqual(s.computed,s.root);assert.ok(Object.values(s.inline).every(x=>x===''));assert.equal(s.background,'rgb(255, 255, 255)');};
 await test('T01-active-plugin-does-not-auto-apply',async()=>{assert.match(before.editor,/DOCK_VALIDATION_DIRTY/);neutral(before);await nav('plugins');await wait("!!document.querySelector('#ws-theme-select option[value=\""+key+"\"]')");await click('[data-plugin-select="weavespace.theme-mist-gray"]');await wait("!!document.querySelector('[data-plugin=\"weavespace.theme-mist-gray\"]')");const s=await snapshot('initial-selector');assert.equal(s.select,'');assert.ok(s.optionValues.includes(key));assert.equal(await ev("document.querySelector('[data-plugin=\"weavespace.theme-mist-gray\"]').dataset.active"),'true');});
 await test('T02-explicit-selection-scoped-to-shell',async()=>{await choose(key);await nav('projects');const s=await snapshot('selected');assert.equal(s.inline[props[0]],'#f5f5f5');assert.equal(s.background,'rgb(245, 245, 245)');assert.equal(s.root[props[0]],before.root[props[0]]);preserve(s);await shot('selected');});
 await test('T03-explicit-neutral-restores-baseline',async()=>{await nav('plugins');await choose('');await nav('projects');const s=await snapshot('restored');neutral(s);preserve(s);await shot('neutral');});
 await test('T04-disable-falls-back-and-reenable-does-not-select',async()=>{await nav('plugins');await choose(key);await click('[data-plugin-select="weavespace.theme-mist-gray"]');await wait("!!document.querySelector('[data-plugin=\"weavespace.theme-mist-gray\"]')");await click('[data-plugin="weavespace.theme-mist-gray"]');await wait("document.querySelector('[data-plugin=\"weavespace.theme-mist-gray\"]').dataset.active==='false' && document.querySelector('#ws-theme-select').value===''");const off=await snapshot('disabled');assert.ok(!off.optionValues.includes(key));await nav('projects');const s=await snapshot('disabled-project');neutral(s);preserve(s);await nav('plugins');await click('[data-plugin-select="weavespace.theme-mist-gray"]');await wait("!!document.querySelector('[data-plugin=\"weavespace.theme-mist-gray\"]')");await click('[data-plugin="weavespace.theme-mist-gray"]');await wait("document.querySelector('[data-plugin=\"weavespace.theme-mist-gray\"]').dataset.active==='true'");const on=await snapshot('reenabled');assert.equal(on.select,'');assert.ok(on.optionValues.includes(key));await nav('projects');neutral(await snapshot('reenabled-project'));preserve(await snapshot('final'));});
 await test('T05-no-save-or-edit-requests',async()=>{assert.equal(report.requests.filter(q=>q.path==='/api/save'||q.path==='/api/edit').length,0);});
 exit=report.cases.length===5&&report.cases.every(x=>x.ok)?0:1;
}catch(e){report.fatal=String(e);console.error(report.fatal);}
finally{report.exit=exit;writeFileSync(join(dir,'browser159-theme.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({cases:report.cases,exit}));for(const p of pending.values())clearTimeout(p.timer);ws?.close();}
process.exit(exit);
