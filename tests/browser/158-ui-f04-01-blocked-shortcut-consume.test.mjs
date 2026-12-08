// E4 regression: a matching application shortcut must be consumed even when a modal blocks its action.
// Real Chrome CDP key delivery. This is not a physical keyboard or Managed-mode authorization test.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

const url=process.env.WS_A11Y_APP_URL;
const port=Number(process.env.WS_A11Y_CDP_PORT);
const dir=process.env.WS_A11Y_EVIDENCE;
if(!url||new URL(url).hostname!=='127.0.0.1'||!Number.isInteger(port)||!dir)throw Error('Explicit isolated browser environment required');
mkdirSync(dir,{recursive:true});
const report={scope:'real Shell Demo / Chrome CDP; not physical hardware or Managed',head:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),cases:[],events:[]};
const delay=ms=>new Promise(r=>setTimeout(r,ms));
const get=async path=>{const r=await fetch('http://127.0.0.1:'+port+path,{signal:AbortSignal.timeout(5000)});if(!r.ok)throw Error('CDP HTTP '+r.status);return r.json();};
let ws,seq=0;const pending=new Map();
const send=(method,params={})=>new Promise((resolve,reject)=>{const id=++seq;const timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout '+method));},5000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params}));});
async function ev(expression){const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.text);return r.result.value;}
async function key(){const p={key:'P',code:'KeyP',windowsVirtualKeyCode:80,nativeVirtualKeyCode:80,modifiers:10};await send('Input.dispatchKeyEvent',{...p,type:'rawKeyDown'});await send('Input.dispatchKeyEvent',{...p,type:'keyUp'});await delay(120);}
function record(id,ok,details){report.cases.push({id,ok,...details});console.log(id,ok?'PASS':'FAIL');}
let exit=2;
try{
 const targets=(await get('/json/list')).filter(t=>t.type==='page'&&t.url===url);
 if(targets.length!==1)throw Error('Expected one exact Shell page, got '+targets.length);
 report.browser=(await get('/json/version')).Browser;
 ws=new WebSocket(targets[0].webSocketDebuggerUrl);
 await new Promise((resolve,reject)=>{const t=setTimeout(()=>reject(Error('CDP connect timeout')),5000);ws.onopen=()=>{clearTimeout(t);resolve();};ws.onerror=()=>{clearTimeout(t);reject(Error('CDP connect error'));};});
 ws.onmessage=e=>{const m=JSON.parse(e.data),p=pending.get(m.id);if(p){pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(Error(m.error.message)):p.resolve(m.result);}};
 await send('Page.enable');await send('Runtime.enable');await send('Page.bringToFront');await send('Page.navigate',{url});
 let mounted=false;for(let i=0;i<80;i++){try{mounted=await ev("!!document.getElementById('workbench-command-trigger')")}catch{}if(mounted)break;await delay(100);}
 if(!mounted)throw Error('Command trigger did not mount');
 const prepared=await ev("(()=>{const palette=document.querySelector('dialog.ws-command-palette');if(!palette)return {ok:false,reason:'palette dialog missing'};if(palette.open)palette.close();document.getElementById('ws-e4-blocker')?.remove();window.__wsE4Events=[];window.addEventListener('keydown',event=>{if(event.key?.toLowerCase()==='p'&&event.ctrlKey&&event.shiftKey)window.__wsE4Events.push({defaultPrevented:event.defaultPrevented,repeat:event.repeat,isComposing:event.isComposing,keyCode:event.keyCode,target:event.target?.tagName});});const blocker=document.createElement('dialog');blocker.id='ws-e4-blocker';blocker.setAttribute('aria-modal','true');blocker.innerHTML='<p>Isolated E4 modal blocker</p><button id=\"ws-e4-blocker-focus\">Keep focus here</button>';document.body.append(blocker);blocker.showModal();document.getElementById('ws-e4-blocker-focus').focus();return {ok:blocker.open&&blocker.contains(document.activeElement),focus:document.activeElement?.id,paletteOpen:palette.open};})()");
 assert.equal(prepared.ok,true,'Could not establish a visible native modal blocker');
 await key();
 const blocked=await ev("(()=>{const p=document.querySelector('dialog.ws-command-palette');const b=document.getElementById('ws-e4-blocker');return {paletteOpen:!!p?.open,blockerOpen:!!b?.open,focus:document.activeElement?.id||document.activeElement?.tagName,event:window.__wsE4Events.at(-1)||null,eventCount:window.__wsE4Events.length};})()");
 const targetsAfterBlocked=(await get('/json/list')).map(t=>({type:t.type,url:t.url}));
 const blockedOk=blocked.paletteOpen===false&&blocked.blockerOpen===true&&blocked.event?.defaultPrevented===true&&blocked.focus==='ws-e4-blocker-focus';
 record('E4-BLOCKED-SHORTCUT-CONSUMED',blockedOk,{before:prepared,after:blocked,targetsAfter:targetsAfterBlocked});
 report.events.push({id:'blocked-modal',snapshot:blocked});
 const closed=await ev("(()=>{const b=document.getElementById('ws-e4-blocker');if(b?.open)b.close();b?.remove();return true;})()");
 await delay(100);
 await key();
 const normal=await ev("(()=>{const p=document.querySelector('dialog.ws-command-palette');return {paletteOpen:!!p?.open,event:window.__wsE4Events.at(-1)||null,eventCount:window.__wsE4Events.length};})()");
 const normalOk=normal.paletteOpen===true&&normal.event?.defaultPrevented===true&&normal.eventCount===2;
 record('E4-NORMAL-SHORTCUT-STILL-OPENS',normalOk,{blockerClosed:closed,after:normal});
 report.events.push({id:'normal-open',snapshot:normal});
 const screenshot=await send('Page.captureScreenshot',{format:'png'});
 writeFileSync(resolve(dir,'browser158-final.png'),Buffer.from(screenshot.data,'base64'));
 await ev("(()=>{const p=document.querySelector('dialog.ws-command-palette');if(p?.open)p.close();document.getElementById('ws-e4-blocker')?.remove();return true;})()");
 exit=report.cases.every(x=>x.ok)?0:1;
}catch(e){report.fatal=String(e);console.error(report.fatal);}
finally{
 report.exit=exit;writeFileSync(resolve(dir,'browser158-shortcut-consume.json'),JSON.stringify(report,null,2)+'\n');
 console.log(JSON.stringify(report));for(const p of pending.values())clearTimeout(p.timer);ws?.close();
}
process.exit(exit);
