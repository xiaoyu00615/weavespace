// C03 hypothesis: strict in-dialog Tab cycling, distinct from browser chrome focus.
// Actual Shell + CDP keyboard delivery. No DOM-synthetic fallback. No production modifications.
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
const url = process.env.WS_A11Y_APP_URL;
const port = Number(process.env.WS_A11Y_CDP_PORT);
const dir = process.env.WS_A11Y_EVIDENCE;
if (!url || new URL(url).hostname !== '127.0.0.1' || !Number.isInteger(port) || !dir) throw Error('Explicit isolated test environment required');
mkdirSync(dir, { recursive: true });
const data = { scope: 'actual Shell Demo / CDP, not hardware or Managed', head: execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(), cases: [], events: [] };
let ws;
const pending = new Map();
let seq = 0;
// Bounded diagnostic observations, not application data or raw exception messages.
const startup={exceptions:0,failedLoads:0,scriptFailures:0,firstProbeErrors:0};
const delay = ms => new Promise(r => setTimeout(r,ms));
const get = async path => {
 const res = await fetch('http://127.0.0.1:'+port+path,{signal:AbortSignal.timeout(5000)});
 if (!res.ok) throw Error('CDP HTTP '+res.status);
 return res.json();
};
function send(method,params={}) {
 return new Promise((resolve,reject)=>{
  const id=++seq;
  const timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout: '+method));},5000);
  pending.set(id,{resolve,reject,timer});
  ws.send(JSON.stringify({id,method,params}));
 });
}
async function ev(expression) {
 const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
 if(r.exceptionDetails) throw Error(r.exceptionDetails.text);
 return r.result.value;
}
const snapshot=()=>ev("(()=>{const d=document.querySelector('dialog.ws-command-palette'),a=document.activeElement;return {open:!!d?.open,focus:document.hasFocus(),visibility:document.visibilityState,inside:!!d?.contains(a),active:a===d?.querySelector('input')?'search':a===d?.querySelector('header button')?'close':a?.id||a?.tagName,selected:d?.querySelector('input')?.getAttribute('aria-activedescendant'),pageTitle:document.title}})()");
async function key(key,shift=false) {
 const code=key==='Tab'?9:27;
 const params={key,code:key,windowsVirtualKeyCode:code,nativeVirtualKeyCode:code,modifiers:shift?8:0};
 await send('Input.dispatchKeyEvent',{...params,type:'rawKeyDown'});
 await send('Input.dispatchKeyEvent',{...params,type:'keyUp'});
 await delay(100);
}
async function open() {
 await ev("(()=>{const d=document.querySelector('dialog.ws-command-palette');if(d?.open)d.close()})()");
 await delay(120);
 await send('Page.bringToFront');
 const origin=await ev("(()=>{const t=document.getElementById('workbench-command-trigger');t.focus();return document.activeElement===t})()");
 if(!origin)throw Error('Unable to establish explicit trigger focus before open');
 await ev("document.getElementById('workbench-command-trigger').click()");
 await delay(120);
 const s=await snapshot();
 if(!s.open||!s.focus||s.visibility!=='visible'||s.active!=='search') throw Error('Opening precondition failed: '+JSON.stringify(s));
 return s;
}
async function step(label,expected,shift=false){
 const before=await snapshot();
 await key('Tab',shift);
 const after=await snapshot();
 data.events.push({label,key:shift?'Shift+Tab':'Tab',expected,before,after});
 return after.open&&after.focus&&after.inside&&after.active===expected;
}
async function run(id,fn){
 try{const ok=await fn();data.cases.push({id,ok});console.log(id,ok?'PASS':'FAIL');}
 catch(e){data.cases.push({id,ok:false,harnessError:String(e)});console.error(id,'HARNESS_ERROR',String(e));}
}
let exit=2;
try {
 const targets=(await get('/json/list')).filter(t=>t.type==='page'&&t.url===url);
 if(targets.length!==1)throw Error('Expected one exact page target, got '+targets.length);
 data.browser=(await get('/json/version')).Browser;
 ws=new WebSocket(targets[0].webSocketDebuggerUrl);
 await new Promise((resolve,reject)=>{const t=setTimeout(()=>reject(Error('CDP connect timeout')),5000);ws.onopen=()=>{clearTimeout(t);resolve()};ws.onerror=()=>{clearTimeout(t);reject(Error('CDP connect error'))}});
 ws.onmessage=event=>{const msg=JSON.parse(event.data);if(msg.method==='Runtime.exceptionThrown')startup.exceptions++;if(msg.method==='Network.loadingFailed'&&!msg.params?.canceled){startup.failedLoads++;if(msg.params?.type==='Script')startup.scriptFailures++;}const p=pending.get(msg.id);if(p){pending.delete(msg.id);clearTimeout(p.timer);msg.error?p.reject(Error(msg.error.message)):p.resolve(msg.result)}};
 await send('Page.enable');await send('Runtime.enable');await send('Network.enable');
 await send('Page.bringToFront');
 const beforeOrigin=await ev('performance.timeOrigin');
 const navigation=await send('Page.navigate',{url});
 if(navigation.errorText)throw Error('Shell navigation failed');
 const deadline=Date.now()+30000;
 let mounted=false;
 while(Date.now()<deadline){try{const probe=await ev("(()=>{const t=document.getElementById('workbench-command-trigger');return {origin:performance.timeOrigin,ready:document.readyState,exactUrl:location.href==="+JSON.stringify(url)+",mounted:!!t&&t.isConnected&&t.getClientRects().length>0,rootChildren:document.getElementById('root')?.childElementCount??0}})()");data.startup={...startup,...probe,fresh:probe.origin!==beforeOrigin};mounted=data.startup.fresh&&probe.exactUrl&&probe.ready==='complete'&&probe.mounted;}catch{startup.firstProbeErrors++;}if(mounted)break;await delay(150);}
 if(!mounted){data.startup={...data.startup,...startup};throw Error('Shell trigger did not mount in fresh document');}
 console.log('F00 fresh Shell ready',JSON.stringify(data.startup));
 await run('F01-forward-boundary',async()=>{await open();return await step('search -> close','close');});
 await run('F02-reverse-boundary',async()=>{await open();const a=await step('search -> close (reverse)','close',true);const b=await step('close -> search (reverse wrap)','search',true);return a&&b;});
 await run('F03-repeat-cycle',async()=>{await open();let ok=true;for(const expected of ['close','search','close','search']){const one=await step('forward cycle',expected);ok=ok&&one;}return ok;});
 await run('F04-escape-restore',async()=>{await open();await key('Escape');const after=await snapshot();data.events.push({label:'Escape',after});return !after.open&&after.active==='workbench-command-trigger'&&after.focus;});
 // Real CDP chord delivery; observer runs after the production window listener.
 await ev("window.__f05Keys=[];window.addEventListener('keydown',e=>{if(e.key.toLowerCase()==='p')window.__f05Keys.push({trusted:e.isTrusted,prevented:e.defaultPrevented,ctrl:e.ctrlKey,shift:e.shiftKey,alt:e.altKey})})");
 async function chord(modifiers=10){
  const params={key:'P',code:'KeyP',windowsVirtualKeyCode:80,nativeVirtualKeyCode:80,modifiers};
  await ev("window.__f05Keys.length=0");
  await send('Input.dispatchKeyEvent',{...params,type:'rawKeyDown'});
  await send('Input.dispatchKeyEvent',{...params,type:'keyUp'});
  const events=await ev('window.__f05Keys');
  if(events.length!==1||!events[0].trusted)throw Error('CDP keydown evidence missing: '+JSON.stringify(events));
  return events[0];
 }
 await run('F05-reserved-chord-blocked-by-modal',async()=>{
  // Isolated test-only competing native dialog; no synthetic KeyboardEvent.
  await ev("(()=>{const d=document.createElement('dialog');d.id='f05-competing-modal';d.setAttribute('aria-label','F05 fixture');const b=document.createElement('button');b.textContent='fixture';d.append(b);document.body.append(d);d.showModal();b.focus()})()");
  try{
   const event=await chord(),after=await snapshot();
   const competing=await ev("document.getElementById('f05-competing-modal').open");
   data.events.push({label:'blocked reserved chord',event,after,competing});
   return event.prevented&&event.ctrl&&event.shift&&!after.open&&competing;
  }finally{await ev("(()=>{const d=document.getElementById('f05-competing-modal');d.close();d.remove()})()");}
 });
 await run('F06-reserved-chord-opens-once-and-consumes-when-open',async()=>{
  await ev("document.getElementById('workbench-command-trigger').focus()");
  const first=await chord(),opened=await snapshot();
  const second=await chord(),after=await snapshot();
  data.events.push({label:'unblocked and already open',first,opened,second,after});
  await key('Escape');
  return first.prevented&&opened.open&&second.prevented&&after.open&&after.inside;
 });
 await run('F07-conflicting-modifiers-not-consumed',async()=>{
  const event=await chord(11),after=await snapshot();
  data.events.push({label:'conflicting Alt',event,after});
  return event.alt&&!event.prevented&&!after.open;
 });
 const screenshot=await send('Page.captureScreenshot',{format:'png'});
 writeFileSync(join(dir,'browser157-final.png'),Buffer.from(screenshot.data,'base64'));
 exit=data.cases.some(x=>x.harnessError)?2:data.cases.every(x=>x.ok)?0:1;
} catch(e){data.fatal=String(e);console.error(data.fatal);}
finally{
 data.exit=exit;
 writeFileSync(join(dir,'browser157-focus.json'),JSON.stringify(data,null,2)+'\n');
 console.log(JSON.stringify(data));
 for(const p of pending.values())clearTimeout(p.timer);
 ws?.close();
}
process.exit(exit);
