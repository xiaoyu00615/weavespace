// Actual Chrome + real disposable Host after Browser158. No reload, save or picker.
import assert from 'node:assert/strict';
import {writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {execFileSync} from 'node:child_process';
const url=process.env.WS_A11Y_APP_URL,port=Number(process.env.WS_A11Y_CDP_PORT),dir=process.env.WS_A11Y_EVIDENCE;
if(!url||new URL(url).hostname!=='127.0.0.1'||!Number.isInteger(port)||!dir||process.env.WS_DOCK158_LIVE!=='1')throw Error('Explicit owned live fixture required');
const report={scope:'actual Shell / owned legacy Host / CDP text input and geometry; not physical or Managed',head:execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim(),cases:[],snapshots:[],requests:[],responses:[]};
let ws,seq=0,exit=2;const pending=new Map(),delay=ms=>new Promise(r=>setTimeout(r,ms));
const http=async path=>{const r=await fetch('http://127.0.0.1:'+port+path,{signal:AbortSignal.timeout(5000)});if(!r.ok)throw Error('CDP HTTP '+r.status);return r.json()};
function send(method,params={}){return new Promise((resolve,reject)=>{const id=++seq,timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout '+method));},5000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params}));});}
async function ev(expression){const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;}
async function wait(expr){for(let i=0;i<60;i++){if(await ev(expr))return;await delay(100);}throw Error('Precondition timeout: '+expr);}
async function snap(label){
 const s=await ev("(()=>{const q=s=>document.querySelector(s),e=q('.editor__area'),g=q('.ws-line-editor__gutter'),m=q('.ws-line-editor__mirror'),l=q('.ws-line-editor__labels'),rect=x=>x?.getBoundingClientRect();if(!e)return {missing:true};return {value:e.value,dirty:!!q('.statusbar__dirty'),ready:q('.ws-line-editor')?.dataset.lineNumbers,gutter:!!g,ariaHidden:g?.getAttribute('aria-hidden')??null,tabIndex:g?.tabIndex??null,wrap:e.wrap,selection:e.selectionStart,scroll:e.scrollTop,clientHeight:e.clientHeight,scrollHeight:e.scrollHeight,width:e.clientWidth,lineHeight:parseFloat(getComputedStyle(e).lineHeight),paddingTop:parseFloat(getComputedStyle(e).paddingTop),mirrorHeight:m?rect(m).height:null,areaTop:rect(e).top,gutterTop:g?rect(g).top:null,labelsTransform:l?.style.transform??'',disabled:e.disabled,numbers:g?[...g.querySelectorAll('[data-line]')].map(x=>({n:Number(x.dataset.line),top:parseFloat(x.style.top),y:rect(x).top,current:x.dataset.current==='true'})):[]};})()");
 report.snapshots.push({label,...s});return s;
}
async function shot(name){const r=await send('Page.captureScreenshot',{format:'png'});writeFileSync(join(dir,'browser160-'+name+'.png'),Buffer.from(r.data,'base64'));}
async function test(id,fn){try{await fn();report.cases.push({id,ok:true});console.log(id,'PASS');}catch(e){report.cases.push({id,ok:false,error:String(e)});console.error(id,'FAIL',String(e));}}
const sample='头部第一行\tABC\n'+('中文 wrapped text '.repeat(75))+'\n\n尾行\n'+Array.from({length:40},(_,i)=>'line '+(i+1)).join('\n')+'\n';
try{
 const targets=(await http('/json/list')).filter(t=>t.type==='page'&&t.url===url);if(targets.length!==1)throw Error('Expected unique exact page target');
 report.browser=(await http('/json/version')).Browser;ws=new WebSocket(targets[0].webSocketDebuggerUrl);
 await new Promise((res,rej)=>{const t=setTimeout(()=>rej(Error('CDP connect timeout')),5000);ws.onopen=()=>{clearTimeout(t);res()};ws.onerror=()=>{clearTimeout(t);rej(Error('CDP error'))}});
 ws.onmessage=e=>{const m=JSON.parse(e.data),p=pending.get(m.id);if(p){pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(Error(m.error.message)):p.resolve(m.result)}
 if(m.method==='Network.requestWillBeSent'){const q=m.params.request,path=new URL(q.url).pathname;if(path.startsWith('/api/'))report.requests.push({id:m.params.requestId,method:q.method,path});}
 if(m.method==='Network.responseReceived'){const q=m.params.response,path=new URL(q.url).pathname;if(path.startsWith('/api/'))report.responses.push({id:m.params.requestId,path,status:q.status});}};
 await send('Runtime.enable');await send('Page.enable');await send('Network.enable');await send('Page.bringToFront');
 await wait("!!document.querySelector('.editor__area') && !!document.querySelector('.statusbar__dirty')");
 await test('L01-native-input-and-initial-gutter',async()=>{await wait("document.querySelector('.ws-line-editor')?.dataset.lineNumbers==='ready'");const s=await snap('initial');assert.match(s.value,/DOCK_VALIDATION_DIRTY/);assert.equal(s.ariaHidden,'true');assert.equal(s.tabIndex,-1);assert.equal(s.wrap,'soft');assert.equal(s.numbers.length,s.value.split('\n').length);assert.deepEqual(s.numbers.map(x=>x.n),Array.from({length:s.numbers.length},(_,i)=>i+1));assert.ok(Math.abs(s.numbers[0].top-s.paddingTop)<=1);});
 await test('L02-wrap-blank-trailing-and-exact-input',async()=>{await send('Emulation.setDeviceMetricsOverride',{width:1200,height:900,deviceScaleFactor:1,mobile:false});await ev("(()=>{const e=document.querySelector('.editor__area');e.focus();e.setSelectionRange(0,e.value.length)})()");await send('Input.insertText',{text:sample});await wait("document.querySelector('.editor__area')?.value==="+JSON.stringify(sample)+" && document.querySelector('.ws-line-editor')?.dataset.lineNumbers==='ready'");const s=await snap('wrapped');assert.equal(s.value,sample);assert.equal(s.numbers.length,sample.split('\n').length);assert.ok(s.numbers[2].top-s.numbers[1].top>s.lineHeight*2);assert.ok(Math.abs(s.numbers[3].top-s.numbers[2].top-s.lineHeight)<1);assert.ok(Math.abs(Math.max(s.clientHeight,s.mirrorHeight)-s.scrollHeight)<=2);assert.equal(s.dirty,true);await shot('wrapped');});
 await test('L03-scroll-and-caret',async()=>{await ev("document.querySelector('.editor__area').focus()");await send('Input.dispatchKeyEvent',{type:'rawKeyDown',key:'Home',code:'Home',windowsVirtualKeyCode:36,nativeVirtualKeyCode:36,modifiers:2});await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Home',code:'Home',windowsVirtualKeyCode:36,nativeVirtualKeyCode:36,modifiers:2});await wait("Array.from(document.querySelectorAll('[data-line]')).some(x=>x.dataset.line==='1'&&x.dataset.current==='true')");await ev("document.querySelector('.editor__area').scrollTop=0");await wait("document.querySelector('.ws-line-editor__labels').style.transform==='translateY(0px)'");const top=await snap('top');assert.equal(top.scroll,0);assert.equal(top.numbers[0].current,true);await ev("document.querySelector('.editor__area').scrollTop=240");await wait("document.querySelector('.ws-line-editor__labels').style.transform==='translateY('+(-document.querySelector('.editor__area').scrollTop)+'px)' && document.querySelector('.editor__area').scrollTop>0");const s=await snap('scroll');assert.ok(Math.abs(s.numbers[0].y-(s.gutterTop+s.numbers[0].top-s.scroll))<=1);assert.equal(s.value,sample);await shot('scroll');}); await test('L04-resize-and-dirty-preservation',async()=>{await ev("document.querySelector('.editor__area').scrollTop=0");const before=await snap('wide-before');await send('Emulation.setDeviceMetricsOverride',{width:700,height:820,deviceScaleFactor:1,mobile:false});await wait("(()=>{const e=document.querySelector('.editor__area'),m=document.querySelector('.ws-line-editor__mirror'),w=document.querySelector('.ws-line-editor');return w?.dataset.lineNumbers==='ready'&&e.clientWidth<"+before.width+"&&!!m&&Math.abs(m.getBoundingClientRect().height-e.scrollHeight)<=2})()");const s=await snap('narrow');assert.equal(s.value,sample);assert.equal(s.dirty,true);assert.equal(s.numbers.length,before.numbers.length);assert.ok(s.numbers[2].top-s.numbers[1].top>before.numbers[2].top-before.numbers[1].top);assert.ok(Math.abs(s.mirrorHeight-s.scrollHeight)<=2);await shot('narrow');}); await test('L05-no-save-and-live-edit-response',async()=>{for(let i=0;i<60&&!report.responses.some(q=>q.path==='/api/edit'&&q.status===200);i++)await delay(100);assert.ok(report.responses.some(q=>q.path==='/api/edit'&&q.status===200));assert.equal(report.requests.filter(q=>q.path==='/api/save').length,0);assert.equal((await snap('final')).value,sample);});
 await test('L07-measurement-rejection-keeps-editor-width-stable',async()=>{
  await wait("document.querySelector('.ws-line-editor')?.dataset.lineNumbers==='ready'");
  const before=await snap('before-invalid-geometry');
  const measured=await ev(`(async()=>{const e=document.querySelector('.editor__area'),m=document.querySelector('.ws-line-editor__mirror'),w=document.querySelector('.ws-line-editor');const frames=[];const sample=()=>({width:e.clientWidth,outer:e.getBoundingClientRect().width,state:w.dataset.lineNumbers,count:w.querySelectorAll('[data-line]').length,scroll:e.scrollTop});const baseline=sample();m.style.minHeight='100000px';try{document.fonts.dispatchEvent(new Event('loadingdone'));for(let i=0;i<20;i++){await new Promise(requestAnimationFrame);frames.push(sample());}return {baseline,frames};}finally{m.style.removeProperty('min-height');document.fonts.dispatchEvent(new Event('loadingdone'));}})()`);
  report.snapshots.push({label:'forced-invalid-geometry',...measured});
  assert.ok(measured.frames.every(f=>f.width===measured.baseline.width&&Math.abs(f.outer-measured.baseline.outer)<1),'measurement failure must not expand the textarea');
  // The first rAF callback may sample before React commits the font-event update.
  // Width is required to be stable from frame 1; invalid labels must disappear
  // by frame 2 and must not return while the injected mismatch persists.
  const hiddenAt=measured.frames.findIndex(f=>f.state==='measuring'&&f.count===0);
  assert.ok(hiddenAt>=0&&hiddenAt<=1,'invalid labels must clear within two animation frames');
  assert.ok(measured.frames.slice(hiddenAt).every(f=>f.state==='measuring'&&f.count===0),'invalid geometry must not re-expose stale numbers');
  await wait("document.querySelector('.ws-line-editor')?.dataset.lineNumbers==='ready'");
  const after=await snap('recovered-geometry');assert.equal(after.width,before.width);assert.equal(after.value,before.value);assert.equal(after.dirty,before.dirty);assert.equal(after.numbers.length,before.numbers.length);
 });
 await test('L08-mixed-markdown-bottom-scroll-remains-stable',async()=>{
  const mixed=Array.from({length:94},(_,i)=>i%9===0?'':i%7===0?'### 使用技巧：中文与 English mixed text':i%5===0?'\u0060\u0060\u0060markdown':i%3===0?'  - Keep the shoulders/neck area. '.repeat(4):'针对 Seedance 5.5 的图片提示词：保持自然换行，**测试正文稳定性**。').join('\n');
  await ev("(()=>{const e=document.querySelector('.editor__area');e.focus();e.setSelectionRange(0,e.value.length)})()");
  await send('Input.insertText',{text:mixed});await wait("document.querySelector('.editor__area')?.value==="+JSON.stringify(mixed));
  for(const width of [1200,850,700]){
   await send('Emulation.setDeviceMetricsOverride',{width,height:820,deviceScaleFactor:1,mobile:false});
   await wait("innerWidth==="+width);
   const s=await ev(`(async()=>{const e=document.querySelector('.editor__area'),w=document.querySelector('.ws-line-editor');for(let i=0;i<3;i++)await new Promise(requestAnimationFrame);e.scrollTop=e.scrollHeight;const frames=[];for(let i=0;i<30;i++){await new Promise(requestAnimationFrame);frames.push({width:e.clientWidth,scroll:e.scrollTop,state:w.dataset.lineNumbers,count:w.querySelectorAll('[data-line]').length});}const m=w.querySelector('.ws-line-editor__mirror');return {frames,value:e.value,scrollHeight:e.scrollHeight,clientHeight:e.clientHeight,mirrorHeight:m.getBoundingClientRect().height,lineHeight:getComputedStyle(e).lineHeight};})()`);
   report.snapshots.push({label:'mixed-markdown-'+width,...s});
   assert.equal(s.value,mixed);assert.ok(s.scrollHeight>s.clientHeight);assert.ok(s.frames[0].scroll>0);
   assert.ok(s.frames.every(f=>f.width===s.frames[0].width&&f.scroll===s.frames[0].scroll&&f.state===s.frames[0].state&&f.count===s.frames[0].count),'idle scrolled markdown must not oscillate');
   assert.ok(s.frames.every(f=>f.state==='ready'&&f.count===94),'normal 94-line Markdown must display every logical line number at every tested width');
   assert.ok(Math.abs(Math.max(s.clientHeight,s.mirrorHeight)-s.scrollHeight)<=2,'mirror and native textarea height must agree; do not loosen the geometry guard');
  }
  // Exercise the public inherited typography token while the pane stays mounted.
  // Do not manually trigger the observer or font events: live style changes must
  // cause real geometry remeasurement, and ordinary Markdown may not hide labels.
  for(const width of [1200,850,700]){
   await send('Emulation.setDeviceMetricsOverride',{width,height:820,deviceScaleFactor:1,mobile:false});
   await wait("innerWidth==="+width);
   for(const size of [11,13,15.5,18,21]){
    const expected=Math.ceil(size*1.8);
    await ev("document.querySelector('.ws-line-editor').style.setProperty('--ws-editor-font-size',"+JSON.stringify(size+'px')+")");
    await wait(`(()=>{const w=document.querySelector('.ws-line-editor'),e=w.querySelector('.editor__area'),m=w.querySelector('.ws-line-editor__mirror'),n=w.querySelector('[data-line]');return w.dataset.lineNumbers==='ready'&&w.querySelectorAll('[data-line]').length===94&&parseFloat(getComputedStyle(e).fontSize)===${size}&&parseFloat(getComputedStyle(e).lineHeight)===${expected}&&parseFloat(getComputedStyle(m).fontSize)===${size}&&parseFloat(getComputedStyle(m).lineHeight)===${expected}&&parseFloat(n.style.height)===${expected}})()`);
    const s=await ev(`(async()=>{const w=document.querySelector('.ws-line-editor'),e=w.querySelector('.editor__area'),m=w.querySelector('.ws-line-editor__mirror');e.scrollTop=e.scrollHeight;const frames=[];for(let i=0;i<30;i++){await new Promise(requestAnimationFrame);const labels=w.querySelector('.ws-line-editor__labels');frames.push({width:e.clientWidth,scroll:e.scrollTop,state:w.dataset.lineNumbers,count:w.querySelectorAll('[data-line]').length,transform:labels?.style.transform});}return {frames,value:e.value,lineHeight:parseFloat(getComputedStyle(e).lineHeight),fontSize:parseFloat(getComputedStyle(e).fontSize),gutterFont:parseFloat(getComputedStyle(w.querySelector('.ws-line-editor__gutter')).fontSize),mirrorHeight:m.getBoundingClientRect().height,scrollHeight:e.scrollHeight,clientHeight:e.clientHeight};})()`);
    report.snapshots.push({label:'live-font-'+width+'-'+size,...s});
    assert.equal(s.value,mixed);assert.equal(s.fontSize,size);assert.equal(s.lineHeight,expected);assert.ok(Math.abs(s.gutterFont-size*0.92)<0.1);
    assert.ok(Math.abs(Math.max(s.clientHeight,s.mirrorHeight)-s.scrollHeight)<=2,'live font change retains accurate geometry');
    assert.ok(s.frames.every(f=>f.state==='ready'&&f.count===94&&f.width===s.frames[0].width&&f.scroll===s.frames[0].scroll&&f.transform==='translateY('+(-f.scroll)+'px)'),'all line numbers remain visible, stable and scroll-synchronized');
   }
  }
  await ev("document.querySelector('.ws-line-editor').style.removeProperty('--ws-editor-font-size')");
  await wait("document.querySelector('.ws-line-editor')?.dataset.lineNumbers==='ready'&&parseFloat(getComputedStyle(document.querySelector('.editor__area')).fontSize)===13&&parseFloat(getComputedStyle(document.querySelector('.ws-line-editor__mirror')).fontSize)===13");
  assert.equal(report.requests.filter(q=>q.path==='/api/save').length,0);
 });
 await test('L06-oversized-document-hides-gutter-but-remains-editable',async()=>{const large='\n'.repeat(10000);await ev("(()=>{const e=document.querySelector('.editor__area'),set=Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set;e.focus();set.call(e,"+JSON.stringify(large)+");e.dispatchEvent(new Event('input',{bubbles:true}));return true})()");await wait("document.querySelector('.editor__area')?.value.length===10000&&document.querySelector('.ws-line-editor')?.dataset.lineNumbers==='limited'");await send('Input.insertText',{text:'X'});await wait("document.querySelector('.editor__area')?.value.length===10001&&document.querySelector('.ws-line-editor')?.dataset.lineNumbers==='limited'");const s=await snap('oversized');assert.equal(s.ready,'limited');assert.equal(s.gutter,false);assert.equal(s.mirrorHeight,null);assert.equal(s.disabled,false);assert.equal(s.value.length,10001);assert.equal(s.dirty,true);assert.equal(report.requests.filter(q=>q.path==='/api/save').length,0);});
 exit=report.cases.length===8&&report.cases.every(x=>x.ok)?0:1;
}catch(e){report.fatal=String(e);console.error(report.fatal);}
finally{report.exit=exit;writeFileSync(join(dir,'browser160-lines.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({cases:report.cases,exit}));for(const p of pending.values())clearTimeout(p.timer);ws?.close();}
process.exit(exit);
