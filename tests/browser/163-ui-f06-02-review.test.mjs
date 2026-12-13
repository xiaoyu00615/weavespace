// Actual Shell Demo + isolated real legacy Host fixture and Chrome CDP. No save or native picker.
import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
const url=process.env.WS_A11Y_APP_URL,port=Number(process.env.WS_A11Y_CDP_PORT),dir=process.env.WS_A11Y_EVIDENCE;
if(!url||new URL(url).hostname!=='127.0.0.1'||!Number.isInteger(port)||!dir)throw Error('Explicit isolated environment required');
mkdirSync(dir,{recursive:true});
const report={scope:'actual SideDock, CapabilityProvider and WorkspaceProvider with test-only registered plugins; no Host or hardware',head:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),cases:[],snapshots:[],requests:[],responses:[]};
let ws,seq=0,exit=2;
const pending=new Map();
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const http=async path=>{const r=await fetch('http://127.0.0.1:'+port+path,{signal:AbortSignal.timeout(5000)});if(!r.ok)throw Error('CDP HTTP '+r.status);return r.json()};
function send(method,params={}){
 return new Promise((resolve,reject)=>{const id=++seq;const timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout '+method));},5000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params}));});
}
async function ev(expression){const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;}
async function wait(expr){for(let i=0;i<60;i++){try{if(await ev(expr))return;}catch{}await delay(100);}throw Error('Precondition timed out: '+expr);}
async function click(sel){const ok=await ev('(()=>{const x=document.querySelector('+JSON.stringify(sel)+');if(!x||!x.getClientRects().length)return false;x.click();return true})()');assert.equal(ok,true,'visible click target '+sel);}
async function shot(name){const r=await send('Page.captureScreenshot',{format:'png'});writeFileSync(join(dir,'side-review-'+name+'.png'),Buffer.from(r.data,'base64'));}
async function test(id,fn){try{await fn();report.cases.push({id,ok:true});console.log(id,'PASS');}catch(e){report.cases.push({id,ok:false,error:String(e)});console.error(id,'FAIL',String(e));}}
const tab=name=>'.ws-side-dock [role=tab][aria-label="'+name+'"]';
const selected=()=>ev("document.querySelector('.ws-side-dock [role=tab][aria-selected=true]')?.getAttribute('aria-label')??null");
const count=()=>ev("document.querySelectorAll('.ws-side-dock [role=tab]').length");
const view=name=>"[data-fixture-view='"+name+"']";
const waitView=name=>wait("!!document.querySelector("+JSON.stringify(view(name))+")");
const focus=sel=>ev("document.querySelector("+JSON.stringify(sel)+").focus()");
const focused=()=>ev("document.activeElement?.getAttribute('aria-label')");
async function key(k,code){
 await send('Input.dispatchKeyEvent',{type:'keyDown',key:k,code:k,windowsVirtualKeyCode:code});
 await send('Input.dispatchKeyEvent',{type:'keyUp',key:k,code:k,windowsVirtualKeyCode:code});
}
async function counts(){await click('#counts');return JSON.parse(await ev("document.querySelector('#counts').textContent"));}
try{
 const targets=(await http('/json/list')).filter(t=>t.type==='page'&&t.url===url);
 if(targets.length!==1)throw Error('Expected exact unique page target');
 report.browser=(await http('/json/version')).Browser;
 ws=new WebSocket(targets[0].webSocketDebuggerUrl);
 await new Promise((res,rej)=>{const t=setTimeout(()=>rej(Error('CDP connect timeout')),5000);ws.onopen=()=>{clearTimeout(t);res()};ws.onerror=()=>{clearTimeout(t);rej(Error('CDP error'))}});
 ws.onmessage=e=>{const m=JSON.parse(e.data),p=pending.get(m.id);if(p){pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(Error(m.error.message)):p.resolve(m.result)}};
 await send('Runtime.enable');await send('Page.enable');await send('Page.bringToFront');await send('Page.navigate',{url});
 await wait("document.querySelector('[data-review-status]')?.dataset.reviewStatus==='ready'");
 await test('R01-six-real-contributions-and-unique-aria',async()=>{
   assert.equal(await count(),6);
   await click('.ws-side-dock__toggle');
   await click(tab('Alpha'));await waitView('alpha');
   assert.equal(await selected(),'Alpha');
   assert.equal(await ev("document.querySelectorAll('[data-fixture-view]').length"),1);
   const headings=await ev("(()=>{const h=[...document.querySelectorAll('.ws-side-dock h2')];return {all:h.length,visible:h.filter(x=>x.getClientRects().length>0).length,hiddenSettings:h.filter(x=>!x.getClientRects().length&&x.closest('dialog.ws-settings')).length}})()");
   assert.deepEqual(headings,{all:2,visible:1,hiddenSettings:1},'only the active plugin heading is visible');
   assert.equal(await ev("(()=>{const ts=[...document.querySelectorAll('.ws-side-dock [role=tab]')];return new Set(ts.map(t=>t.id)).size===6&&new Set(ts.map(t=>t.getAttribute('aria-controls'))).size===6&&ts.every(t=>document.getElementById(t.getAttribute('aria-controls'))?.getAttribute('aria-labelledby')===t.id)})()"),true);
   await shot('six');
 });
 await test('R02-keyboard-switch-one-live-view',async()=>{
   await focus(tab('Alpha'));await key('ArrowDown',40);await waitView('beta');
   assert.equal(await selected(),'Beta');assert.equal(await focused(),'Beta');
   let n=await counts();assert.equal(n.alpha,0);assert.equal(n.beta,1);
   await focus(tab('Beta'));await key('ArrowDown',40);await waitView('legacy');
   assert.equal(await selected(),'Legacy');assert.equal(await focused(),'Legacy');
   const headings=await ev("(()=>{const h=[...document.querySelectorAll('.ws-side-dock h2')];return {all:h.length,visible:h.filter(x=>x.getClientRects().length>0).length,hiddenSettings:h.filter(x=>!x.getClientRects().length&&x.closest('dialog.ws-settings')).length}})()");
   assert.deepEqual(headings,{all:3,visible:2,hiddenSettings:1},'legacy host title plus own content; closed settings title remains hidden');
   await focus(tab('Legacy'));await key('Home',36);await waitView('alpha');
   assert.equal(await selected(),'Alpha');
 });
 await test('R03-sync-error-local-and-recovery',async()=>{
   await click(tab('Sync'));await wait("!!document.querySelector('.ws-side-dock [role=alert]')");
   assert.equal(await ev("document.querySelector('.ws-side-dock').textContent.includes('fixture private sync exception')"),false);
   await click('#counter');assert.equal(await ev("document.querySelector('#counter').textContent"),'1');
   await click(tab('Alpha'));await waitView('alpha');
   assert.equal(await ev("!!document.querySelector('.ws-side-dock [role=alert]')"),false);
 });
 await test('R04-deep-react-error-local-and-recovery',async()=>{
   await click(tab('Deep'));await wait("!!document.querySelector('.ws-side-dock [role=alert]')");
   assert.equal(await ev("document.querySelector('.ws-side-dock').textContent.includes('fixture private deep exception')"),false);
   await click('#counter');assert.equal(await ev("document.querySelector('#counter').textContent"),'2');
   await shot('deep-error');await click(tab('Beta'));await waitView('beta');
   assert.equal(await ev("!!document.querySelector('.ws-side-dock [role=alert]')"),false);
 });
 await test('R05-disable-selected-fallback-focus-and-reenable-no-steal',async()=>{
   await click(tab('Beta'));await waitView('beta');await focus('[aria-label="beta input"]');
   await click('#toggle-beta');await wait("!document.querySelector("+JSON.stringify(tab('Beta'))+")");
   await waitView('alpha');assert.equal(await selected(),'Alpha');assert.equal(await focused(),'Alpha');
   await focus('#outside');await click('#toggle-beta');await wait("!!document.querySelector("+JSON.stringify(tab('Beta'))+")");
   assert.equal(await selected(),'Alpha');assert.equal(await focused(),'Outside editor');
 });
 await test('R06-hide-collapse-do-not-deactivate-or-mount-hidden-business',async()=>{
   await click(tab('Beta'));await waitView('beta');
   await click('#hide');await wait("!document.querySelector('.ws-side-dock')");
   assert.equal((await counts()).beta,0);
   await click('#show');await waitView('beta');assert.equal(await selected(),'Beta');assert.equal(await count(),6);
   await click('.ws-side-dock__toggle');await wait("!document.querySelector('[data-fixture-view]')");
   assert.equal((await counts()).beta,0);
   await click('.ws-side-dock__toggle');await waitView('beta');assert.equal(await selected(),'Beta');
 });
 await test('R07-zero-owners-no-phantom-and-recovery',async()=>{
   for(const id of ['alpha','beta','legacy','sync','deep'])await click('#toggle-'+id);
   await click('#summary-off');await wait("document.querySelectorAll('.ws-side-dock [role=tab]').length===0");
   assert.equal(await selected(),null);assert.equal(await ev("!!document.querySelector('.ws-side-dock__empty')"),true);
   await click('#toggle-alpha');await waitView('alpha');assert.equal(await count(),1);assert.equal(await selected(),'Alpha');
 });
 exit=report.cases.length===7&&report.cases.every(x=>x.ok)?0:1;
}catch(e){report.fatal=String(e);console.error(report.fatal);}
finally{report.exit=exit;writeFileSync(join(dir,'side-review.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({cases:report.cases,exit}));for(const p of pending.values())clearTimeout(p.timer);ws?.close();}
process.exit(exit);
