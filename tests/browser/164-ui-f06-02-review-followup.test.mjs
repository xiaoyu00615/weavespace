// Actual Shell Demo + isolated real legacy Host fixture and Chrome CDP. No save or native picker.
import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
const url=process.env.WS_A11Y_APP_URL,port=Number(process.env.WS_A11Y_CDP_PORT),dir=process.env.WS_A11Y_EVIDENCE;
if(!url||new URL(url).hostname!=='127.0.0.1'||!Number.isInteger(port)||!dir)throw Error('Explicit isolated environment required');
mkdirSync(dir,{recursive:true});
const report={scope:'actual SideDock multi-provider fixture then actual Shell Demo / Chrome CDP; no Host or hardware',head:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),cases:[],snapshots:[],requests:[],responses:[]};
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
async function shot(name){const r=await send('Page.captureScreenshot',{format:'png'});writeFileSync(join(dir,'side-followup-'+name+'.png'),Buffer.from(r.data,'base64'));}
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
 await test('F01-consecutive-selected-owner-removal-restores-focus',async()=>{
   await click('.ws-side-dock__toggle');
   await click(tab('Beta'));await waitView('beta');
   await focus('[aria-label="beta input"]');
   await click('#toggle-beta');await waitView('alpha');
   assert.equal(await selected(),'Alpha');
   assert.equal(await focused(),'Alpha','first removal restores fallback tab');
   // No intervening focus(), click on fallback tab, or outside focus change.
   await click('#toggle-alpha');await waitView('legacy');
   assert.equal(await selected(),'Legacy');
   assert.equal(await focused(),'Legacy','second removal must retain fallback focus ownership');
 });
 await test('F02-outside-focus-is-not-stolen',async()=>{
   await click('#toggle-beta');await wait("!!document.querySelector("+JSON.stringify(tab('Beta'))+")");
   assert.equal(await selected(),'Legacy');
   await focus('#outside');
   await click('#toggle-legacy');await waitView('beta');
   assert.equal(await selected(),'Beta');assert.equal(await focused(),'Outside editor');
 });
 // Actual App, not a substitute resize component. Reload with the same isolated Chrome profile.
 await send('Page.navigate',{url:new URL('/',url).href});
 await wait("!!document.querySelector('.shell') && !!document.querySelector('.side__resize')");
 async function leftStart(){
   const r=await ev("(()=>{const e=document.querySelector('.side__resize');const r=e.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()");
   await send('Input.dispatchMouseEvent',{type:'mousePressed',x:r.x,y:r.y,button:'left',buttons:1,clickCount:1});
   await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:r.x+15,y:r.y,button:'left',buttons:1});
   await wait("document.querySelector('.shell')?.dataset.resizingProject==='true'");
   return r;
 }
 async function release(r){await send('Input.dispatchMouseEvent',{type:'mouseReleased',x:r.x+15,y:r.y,button:'left',buttons:0,clickCount:1});}
 async function freshDrag(){
   const before=await ev("document.querySelector('.side').getBoundingClientRect().width");
   const r=await leftStart();await release(r);
   await wait("!document.querySelector('.shell')?.hasAttribute('data-resizing-project')");
   const after=await ev("document.querySelector('.side').getBoundingClientRect().width");
   assert.ok(after>before,'fresh pointer drag still changes width');
 }
 await test('F03-navigation-interrupts-left-drag',async()=>{
   const r=await leftStart();
   let flag;
   try{
     await click('#workbench-nav-plugins');
     await wait("!document.querySelector('.side__resize') && !!document.querySelector('.workbench-page')");
     flag=await ev("document.querySelector('.shell').hasAttribute('data-resizing-project')");
     await shot('navigation-during-drag');
   }finally{await release(r);await click('#workbench-nav-projects');await wait("!!document.querySelector('.side__resize')");}
   assert.equal(flag,false,'removed separator must clear active drag before pointer release');
   await freshDrag();
 });
 await test('F04-collapse-interrupts-left-drag',async()=>{
   // Independent page reload resets any stale prior drag after an expected RED.
   await send('Page.navigate',{url:new URL('/',url).href});
   await wait("!!document.querySelector('.side__resize')");
   const r=await leftStart();let flag;
   try{
     const ok=await ev("(()=>{const e=document.querySelector('.tree button[title*=\"折叠\"],.tree button[aria-label*=\"折叠\"],.tree button[title*=\"收起\"],.tree button[aria-label*=\"收起\"]');if(!e)return false;e.click();return true})()");
     assert.equal(ok,true,'visible project collapse control exists');
     await wait("!document.querySelector('.side__resize')");
     flag=await ev("document.querySelector('.shell').hasAttribute('data-resizing-project')");
   }finally{await release(r);}
   assert.equal(flag,false,'collapsed separator must clear active drag before pointer release');
 });
 exit=report.cases.length===4&&report.cases.every(x=>x.ok)?0:1;
}catch(e){report.fatal=String(e);console.error(report.fatal);}
finally{report.exit=exit;writeFileSync(join(dir,'side-followup.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({cases:report.cases,exit}));for(const p of pending.values())clearTimeout(p.timer);ws?.close();}
process.exit(exit);
