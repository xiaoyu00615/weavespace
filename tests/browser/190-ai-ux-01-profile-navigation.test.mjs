import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtempSync,readFileSync,existsSync,mkdirSync,writeFileSync,rmSync,openSync,closeSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from 'node:net';
import {once} from 'node:events';

const root=process.cwd(),evidence=process.env.WS_PROFILE_EVIDENCE;
if(process.platform!=='win32'||!evidence||!process.env.GITHUB_SHA)throw Error('isolated Windows CI fixture required');
mkdirSync(evidence,{recursive:true});
const chrome=[process.env.ProgramFiles,process.env['ProgramFiles(x86)']].filter(Boolean).map(p=>join(p,'Google','Chrome','Application','chrome.exe')).find(existsSync);
assert.ok(chrome,'Chrome required');
const temp=mkdtempSync(join(tmpdir(),'ws-aiux01-')),profile=join(temp,'chrome');
const children=[];
const results=[];
const delay=ms=>new Promise(r=>setTimeout(r,ms));
function start(exe,args,cwd,label,env=process.env){
 const out=openSync(join(evidence,label+'.stdout.log'),'a'),err=openSync(join(evidence,label+'.stderr.log'),'a');
 try{const p=spawn(exe,args,{cwd,env,stdio:['ignore',out,err],windowsHide:true});children.push(p);return p;}
 finally{closeSync(out);closeSync(err);}
}
async function until(fn,label){for(let i=0;i<200;i++){try{const value=await fn();if(value)return value;}catch{}await delay(100);}throw Error('Timeout: '+label);}
async function freePort(){const s=createServer();await new Promise((res,rej)=>{s.once('error',rej);s.listen(0,'127.0.0.1',res);});const p=s.address().port;await new Promise(r=>s.close(r));return p;}
async function stop(p){
 if(p.exitCode!==null||p.signalCode!==null)return;
 const done=once(p,'exit');const killer=spawn('taskkill.exe',['/PID',String(p.pid),'/T','/F'],{stdio:'ignore'});
 await once(killer,'exit');await Promise.race([done,delay(5000)]);
 if(p.exitCode===null&&p.signalCode===null)throw Error('Owned process did not stop');
}
async function connect(endpoint){
 const ws=new WebSocket(endpoint),pending=new Map();let seq=0;
 await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('CDP connect timeout')),5000);ws.onopen=()=>{clearTimeout(timer);resolve();};ws.onerror=()=>{clearTimeout(timer);reject(Error('CDP connection failed'));};});
 ws.onmessage=e=>{const m=JSON.parse(e.data),p=pending.get(m.id);if(p){pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(Error(m.error.message)):p.resolve(m.result);}};
 return {ws,send(method,params={}){return new Promise((resolve,reject)=>{const id=++seq,timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout '+method));},5000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params}));});}};
}
const nav='[data-primary-nav="plugin:weavespace.profile:profile"]',page='[data-primary-page="plugin:weavespace.profile:profile"]',name='[data-profile-name]',bio='[data-profile-bio]',save='[data-profile-save]';
const select='[data-plugin-select="weavespace.profile"]',toggle='[data-plugin="weavespace.profile"]';
const managerSelect='[data-plugin-select="weavespace.plugin-manager"]',managerToggle='[data-plugin="weavespace.plugin-manager"]';
const q=s=>'document.querySelector('+JSON.stringify(s)+')';
let browser,cdp,p,url;
async function ev(expression){const r=await p.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.text);return r.result.value;}
const wait=(expr,label=expr)=>until(()=>ev(expr),label);
async function click(sel){
 await wait('!!'+q(sel)+'&&!'+q(sel)+'.disabled');
 // A mounted plugin row can be below the scrollable list viewport. Scroll first,
 // then require the real hit target to be this element or its descendant.
 await ev(q(sel)+'.scrollIntoView({block:"nearest",inline:"nearest",behavior:"instant"})');
 const probe='(()=>{const el='+q(sel)+';if(!el||el.disabled)return null;const r=el.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2;const hit=document.elementFromPoint(x,y);return {x,y,w:r.width,h:r.height,hit:!!hit&&el.contains(hit),target:hit?.tagName??null,targetClass:String(hit?.className??"")}})()';
 let box;
 try{box=await until(async()=>{const b=await ev(probe);return b?.hit&&b.w>0&&b.h>0?b:null;},'visible native click target '+sel);}
 catch(e){console.log(JSON.stringify({event:'click-hit-test-failed',selector:sel,probe:await ev(probe)}));throw e;}
 console.log(JSON.stringify({event:'native-click',selector:sel,...box}));
 await p.send('Input.dispatchMouseEvent',{type:'mousePressed',x:box.x,y:box.y,button:'left',clickCount:1});
 await p.send('Input.dispatchMouseEvent',{type:'mouseReleased',x:box.x,y:box.y,button:'left',clickCount:1});
}
async function fill(sel,value){await click(sel);await p.send('Input.dispatchKeyEvent',{type:'keyDown',key:'a',code:'KeyA',modifiers:2,windowsVirtualKeyCode:65});await p.send('Input.dispatchKeyEvent',{type:'keyUp',key:'a',code:'KeyA',modifiers:2,windowsVirtualKeyCode:65});await p.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Backspace',code:'Backspace',windowsVirtualKeyCode:8});await p.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Backspace',code:'Backspace',windowsVirtualKeyCode:8});if(value)await p.send('Input.insertText',{text:value});assert.equal(await ev(q(sel)+'.value'),value);}
async function screenshot(id){const shot=await p.send('Page.captureScreenshot',{format:'png'});writeFileSync(join(evidence,id+'.png'),Buffer.from(shot.data,'base64'));}
function pass(id,details={}){const row={id,ok:true,...details};results.push(row);console.log(JSON.stringify(row));}
async function launch(label){
 const portFile=join(profile,'DevToolsActivePort');
 if(existsSync(portFile))rmSync(portFile);
 browser=start(chrome,['--headless=new','--no-first-run','--disable-background-networking','--remote-debugging-port=0','--remote-debugging-address=127.0.0.1','--user-data-dir='+profile,'--window-size=1280,900',url],root,label);
 cdp=await until(()=>browser.exitCode===null&&existsSync(portFile)&&Number(readFileSync(portFile,'utf8').split(/\r?\n/)[0]),'Chrome CDP port');
 const target=await until(async()=>{const rows=await (await fetch('http://127.0.0.1:'+cdp+'/json/list',{signal:AbortSignal.timeout(1000)})).json();return rows.find(t=>t.type==='page'&&t.url===url);},'Shell page');
 p=await connect(target.webSocketDebuggerUrl);
 await p.send('Runtime.enable');await p.send('Page.enable');await p.send('Page.bringToFront');
 await wait('!!document.querySelector("#workbench-nav-projects")','Shell navigation');
}
async function closeBrowser(){
 const version=await (await fetch('http://127.0.0.1:'+cdp+'/json/version')).json();
 const b=await connect(version.webSocketDebuggerUrl);
 p.ws.close();
 const exited=once(browser,'exit');
 await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Browser close timeout')),10000);b.ws.onclose=()=>{clearTimeout(timer);resolve();};b.ws.send(JSON.stringify({id:1,method:'Browser.close'}));});
 await Promise.race([exited,delay(10000)]);
 assert.ok(browser.exitCode!==null||browser.signalCode!==null,'Chrome process must exit before restart');
}
async function observeLocalDiagnostics(){
 await click('#workbench-nav-diagnostics');await click('[data-diagnostic-tab=shell]');await click('[data-shell-diagnostic-refresh]');
 await wait('!!document.querySelector("[data-shell-diagnostic-snapshot]")');
 return ev("Array.from(document.querySelectorAll('[data-shell-diagnostic-event]'),e=>({...e.dataset}))");
}
async function openProfile(){await click(nav);await wait('!!'+q(page)+'&&!!'+q(name));assert.equal(await ev('document.querySelector(".project-workspace").hidden'),true);}
async function plugin(){await click('#workbench-nav-plugins');await click(select);await wait('!!'+q(toggle));}
async function verifyProtectedManager(){
 await click('#workbench-nav-plugins');await click(managerSelect);await wait('!!'+q(managerToggle));
 assert.equal(await ev(q(managerToggle)+'.disabled'),true);
 assert.equal(await ev(q(managerToggle)+'.title'),'此页面为受保护页面，不能停用');
 assert.equal(await ev(q(managerToggle)+'.textContent.trim()'),'受保护');
 await screenshot('P07C03-manager-protected');pass('P07C03-manager-protected');
 await click('#workbench-nav-projects');await wait('!document.querySelector(".project-workspace").hidden');
}
async function setActive(value){await plugin();const before=await ev(q(toggle)+'.dataset.active');assert.notEqual(before,String(value));await click(toggle);await wait(q(toggle)+'?.dataset.active==='+JSON.stringify(String(value)));await wait((value?'!!':'!')+q(nav));}
try{
 const port=await freePort(),unusedHostPort=await freePort();url='http://127.0.0.1:'+port+'/';
 const vite=start(process.execPath,['node_modules/vite/bin/vite.js','preview','--host','127.0.0.1','--port',String(port),'--strictPort'],join(root,'apps/shell'),'shell',{...process.env,WS_API_TARGET:'http://127.0.0.1:'+unusedHostPort});
 await until(async()=>vite.exitCode===null&&(await fetch(url,{signal:AbortSignal.timeout(1000)})).ok,'production Shell');
 await launch('chrome-1');
 await wait('!!'+q(nav));
 await verifyProtectedManager();
 // Actual pane focus and geometry in the production Shell (not static CSS fixture).
 await wait('!!document.querySelector(".pane--active .pane__title")');
 const paneFacts=()=>ev("(()=>Array.from(document.querySelectorAll('.pane'),e=>{const r=e.getBoundingClientRect(),c=getComputedStyle(e),h=getComputedStyle(e.querySelector('.pane__header'));return {id:e.dataset.groupId,active:e.classList.contains('pane--active'),current:e.querySelector('.pane__title').getAttribute('aria-current'),w:r.width,h:r.height,x:r.x,y:r.y,outline:c.outlineWidth,outlineStyle:c.outlineStyle,outlineOffset:c.outlineOffset,color:c.outlineColor,shadow:h.boxShadow}}))()");
 const activeFacts=await paneFacts();assert.equal(activeFacts.filter(x=>x.active).length,1);
 const initial=activeFacts.find(x=>x.active);assert.equal(initial.outline,'1px');assert.equal(initial.outlineStyle,'solid');assert.equal(initial.outlineOffset,'-1px');assert.equal(initial.current,'true');assert.match(initial.shadow,/inset/);
 const splitButton='.pane--active [aria-label="向右分屏"]';
 if(!await ev('!!document.querySelector('+JSON.stringify(splitButton)+')&&document.querySelector('+JSON.stringify(splitButton)+').getBoundingClientRect().width>0')){
  await click('.pane--active .pane__tools-trigger');await click('.pane__tools-popup .pane__tool-option:nth-last-child(3)');
 }else await click(splitButton);
 await wait('document.querySelectorAll(".pane").length>'+activeFacts.length);
 const before=await paneFacts();assert.equal(before.filter(x=>x.active).length,1);
 const target=before.find(x=>!x.active);assert.ok(target);
 const selector='.pane[data-group-id='+JSON.stringify(target.id)+'] .pane__title';
 await click(selector);await wait(q(selector)+'?.getAttribute("aria-current")==="true"');
 const after=await paneFacts();assert.equal(after.filter(x=>x.active).length,1);
 assert.deepEqual(after.map(({id,w,h,x,y})=>({id,w,h,x,y})),before.map(({id,w,h,x,y})=>({id,w,h,x,y})));
 // A computed width is not a painted outline when outline-style is none.
 // Preserve geometry and actual visible-state assertions; log every value on RED.
 console.log(JSON.stringify({event:'PANE01-computed-styles',before,after}));
 writeFileSync(join(evidence,'PANE01-styles.json'),JSON.stringify({before,after},null,2));
 for(const x of after){
  if(x.active){assert.equal(x.outline,'1px',JSON.stringify(x));assert.equal(x.outlineStyle,'solid',JSON.stringify(x));assert.equal(x.outlineOffset,'-1px',JSON.stringify(x));assert.equal(x.current,'true');assert.match(x.shadow,/inset/);}
  else{assert.ok(x.outlineStyle==='none'||x.outline==='0px','inactive pane must not paint outline: '+JSON.stringify(x));assert.equal(x.current,null);assert.equal(x.shadow,'none',JSON.stringify(x));}
 }
 await screenshot('PANE01-soft-current');
 await p.send('Emulation.setEmulatedMedia',{features:[{name:'forced-colors',value:'active'}]});
 await wait('(()=>{const c=getComputedStyle(document.querySelector(".pane--active"));return c.outlineWidth==="2px"&&c.outlineStyle==="solid"&&c.outlineOffset==="-2px"})()');
 await p.send('Emulation.setEmulatedMedia',{features:[]});
 await wait('getComputedStyle(document.querySelector(".pane--active")).outlineWidth==="1px"');
 console.log('PANE01 real split, focus transfer, unchanged geometry, forced colors PASS');
 assert.equal(await ev(q(nav)+'.closest("ul").id'),'shell-navigation-bottom-items');
 assert.ok(await ev(q(nav)+'.closest("ul").getBoundingClientRect().top>document.querySelector("#shell-navigation-items").getBoundingClientRect().bottom'));
 await ev('globalThis.__p02Root=document.querySelector(".project-workspace");true');
 await openProfile();
 assert.equal(await ev('globalThis.__p02Root===document.querySelector(".project-workspace")&&globalThis.__p02Root.hidden'),true,'P02-08 project root stays mounted while profile is visible');
 await click('.workbench-page__back');
 await wait('!document.querySelector(".project-workspace").hidden');
 assert.equal(await ev('globalThis.__p02Root===document.querySelector(".project-workspace")'),true);
 assert.equal(await ev('document.activeElement?.id'),'workbench-nav-projects','P02-08 return restores navigation focus');
 console.log('P02-08 production Shell mounted root and native pointer focus PASS');
 await openProfile();assert.equal(await ev(q(name)+'.value'),'');assert.equal(await ev('document.querySelector(".ws-profile__identity h2").textContent'),'你');
 pass('B01',{scope:'actual production Shell, Demo, isolated Chrome'});
 await fill(name,'鱼玖');await fill(bio,'本机测试简介');await click(save);
 await wait('document.querySelector("[data-profile-feedback]")?.dataset.profileFeedback==="saved"');
 assert.equal(await ev('document.querySelector(".ws-profile__identity h2").textContent'),'鱼玖');
 await screenshot('B02-profile-saved');pass('B02');
 await p.send('Page.reload');await wait('!!'+q(nav));
 await wait('document.querySelector("#workbench-nav-projects")?.getAttribute("aria-current")==="page"&&!document.querySelector(".project-workspace").hidden');
 console.log('P02-07 real reload returns to projects PASS');await openProfile();
 assert.equal(await ev(q(name)+'.value'),'鱼玖');assert.equal(await ev(q(bio)+'.value'),'本机测试简介');pass('B03');
 for(const key of ['trash','plugins','diagnostics','projects']){
  await click('#workbench-nav-'+key);
  await wait('document.querySelector("#workbench-nav-'+key+'")?.getAttribute("aria-current")==="page"');
  assert.equal(await ev('document.querySelector(".project-workspace").hidden'),key!=='projects');
 }
 // PAGE-01: actual allocated viewport, not a window-width guess.
 const viewPressed=mode=>q('[data-plugin-view="'+mode+'"]')+'?.getAttribute("aria-pressed")==="true"';
 for(const viewport of [{width:1600,height:900},{width:1024,height:660},{width:800,height:560}]){
  await p.send('Emulation.setDeviceMetricsOverride',{...viewport,deviceScaleFactor:1,mobile:false});
  await click('#workbench-nav-plugins');
  // The prior viewport leaves list selected. Re-entry must preserve it,
  // then explicitly choose cards for the existing geometry gate.
  await wait(viewPressed(viewport.width===1600?'cards':'list'));
  await click('[data-plugin-view=cards]');
  await wait(viewPressed('cards')+'&&!!document.querySelector(".plugin-manager__cards")');
  const frame=()=>ev("(()=>{const p=document.querySelector('.workbench-page'),i=p.querySelector('.workbench-page__inner'),b=p.querySelector('.workbench-page__body'),r=p.getBoundingClientRect(),h=p.querySelector('header').getBoundingClientRect();return {w:r.width,h:r.height,client:p.clientHeight,scroll:p.scrollHeight,inner:i.clientWidth,body:b.getBoundingClientRect().width,bodyHeight:b.clientHeight,headerY:h.y,windowScroll:document.documentElement.scrollHeight-document.documentElement.clientHeight}})()");
  const g=await frame();assert.ok(g.body/g.w>=.91&&g.scroll<=g.client+1&&g.windowScroll<=1&&g.bodyHeight>80,JSON.stringify({viewport,g}));
  const grid=await ev("(()=>{const e=document.querySelector('.plugin-manager__cards'),m=document.querySelector('.plugin-manager');return {client:e.clientHeight,scroll:e.scrollHeight,overflow:getComputedStyle(e).overflowY,managerClient:m.clientHeight,managerScroll:m.scrollHeight,managerOverflow:getComputedStyle(m).overflowY}})()");
  const compact=viewport.height<=700;
  assert.equal(grid.overflow,compact?'visible':'auto',JSON.stringify({viewport,grid}));
  const scroller=compact?'.plugin-manager':'.plugin-manager__cards';
  const scroll=await ev("(()=>{const e=document.querySelector("+JSON.stringify(scroller)+");e.scrollTop=e.scrollHeight;return {top:e.scrollTop,client:e.clientHeight,height:e.scrollHeight}})()");
  assert.ok(scroll.top>0&&Math.abs(scroll.height-scroll.client-scroll.top)<=2,'last catalog item must be reachable inside its own scroll region '+JSON.stringify({viewport,scroll}));
  assert.equal((await frame()).headerY,g.headerY);
  await click('[data-plugin-view=list]');
  await wait(viewPressed('list')+'&&!!document.querySelector(".plugin-manager__detail")');
  const panes=await ev("(()=>{const a=document.querySelector('.plugin-manager__list'),b=document.querySelector('.plugin-manager__detail');return [a,b].map(e=>({h:e.clientHeight,overflow:getComputedStyle(e).overflowY}))})()");
  assert.ok(panes.every(p=>p.h>=96&&p.overflow==='auto'),'list and detail panes must remain independently usable at compact heights '+JSON.stringify({viewport,panes}));
  console.log('PAGE01 viewport PASS',JSON.stringify({viewport,frame:g,grid,panes}));
  await screenshot('PAGE01-'+viewport.width+'-plugins');
  await click('#workbench-nav-trash');await wait('!!document.querySelector(".trash")');assert.ok((await frame()).scroll<=(await frame()).client+1);
  await click('#workbench-nav-diagnostics');await wait('!!document.querySelector("[data-diagnostics-check]")');assert.ok((await frame()).scroll<=(await frame()).client+1);
  await openProfile();assert.ok((await frame()).scroll<=(await frame()).client+1);
  await click('.workbench-page__back');await wait('!document.querySelector(".workbench-page")&&!document.querySelector(".project-workspace").hidden');
 }
 await p.send('Emulation.clearDeviceMetricsOverride');
 await openProfile();
 // Compare actual glyph boxes rather than button centers: the buttons are
 // intentionally different widths. Include core, plugin, brand and toggle.
 const geometry=()=>ev("(()=>{const nav=document.querySelector('.nav'),rect=nav.getBoundingClientRect();const nodes=[...nav.querySelectorAll('.nav__mark,.nav__icon')];return {width:rect.width,icons:nodes.map(e=>{const r=e.getBoundingClientRect();return {id:e.closest('button')?.id||e.closest('button')?.getAttribute('aria-label')?.replace(/展开导航|折叠导航/,'toggle')||'brand',x:r.x,y:r.y,w:r.width,h:r.height}})}})()");
 const same=(a,b)=>{assert.equal(b.icons.length,a.icons.length);for(let i=0;i<a.icons.length;i++){const x=a.icons[i],y=b.icons[i];assert.equal(y.id,x.id);for(const key of ['x','y','w','h'])assert.ok(Math.abs(x[key]-y[key])<=0.5,JSON.stringify({id:x.id,key,expanded:x[key],other:y[key]}));}};
 const expanded=await geometry();assert.ok(expanded.icons.length>=8);
 await screenshot('B04-expanded');
 for(let i=0;i<3;i++){
  await click('.nav__toggle');await wait('!!document.querySelector(".nav--collapsed")');
  const collapsed=await geometry();assert.ok(collapsed.width<expanded.width);same(expanded,collapsed);
  assert.equal(await ev(q(nav)+'.getAttribute("aria-label")'),'个人资料');
  assert.equal(await ev(q(nav)+'.getAttribute("aria-current")'),'page');
  assert.equal(await ev('document.querySelector(".nav__toggle").getAttribute("aria-expanded")'),'false');
  if(i===0)await screenshot('B04-collapsed');
  await click('.nav__toggle');await wait('!document.querySelector(".nav--collapsed")');
  const restored=await geometry();assert.equal(restored.width,expanded.width);same(expanded,restored);
 }
 await screenshot('B04-restored');pass('B04',{scope:'three real toggle cycles, stable brand/core/plugin/toggle glyph rectangles',expanded});
 await plugin();await click('[data-plugin-select="weavespace.image-viewer"]');await wait('!!'+q('[data-plugin="weavespace.image-viewer"]'));
 const img='[data-plugin="weavespace.image-viewer"]';
 assert.equal(await ev(q(img)+'.dataset.active'),'true');await click(img);await wait(q(img)+'?.dataset.active==="false"');
 const old=await ev('localStorage.getItem("ws:preferences:v1:plugins")');assert.ok(old);
 await setActive(false);
 assert.equal(await ev('localStorage.getItem("ws:preferences:v1:plugins")'),old);
 assert.equal(await ev('JSON.parse(localStorage.getItem("ws:preferences:v1:local-profile")).displayName'),'鱼玖');
 const diagBefore=await observeLocalDiagnostics();
 assert.ok(diagBefore.length>0&&diagBefore.every(r=>r.source==='shell'&&r.run===diagBefore[0].run));
 assert.match(diagBefore[0].run,/^run-[0-9a-f-]{36}$/);
 assert.equal(diagBefore[0].shellDiagnosticEvent,'NAVIGATION_CHANGED');assert.equal(diagBefore[0].destination,'diagnostics');
 assert.ok(diagBefore.some(r=>r.shellDiagnosticEvent==='PLUGIN_DEACTIVATED'&&r.pluginId==='weavespace.profile'&&r.result==='INACTIVE'));
 assert.ok(diagBefore.some(r=>r.shellDiagnosticEvent==='PLUGIN_CHANGE_RESULT'&&r.pluginId==='weavespace.profile'&&r.action==='disable'&&r.result==='READY'));
 for(const secret of ['鱼玖','本机测试简介'])assert.equal(JSON.stringify(diagBefore).includes(secret),false);
 writeFileSync(join(evidence,'diag-shell-before.json'),JSON.stringify(diagBefore,null,2));await screenshot('DIAG02B-shell');
 pass('B05');
 await closeBrowser();await launch('chrome-2');await plugin();
 assert.equal(await ev(viewPressed('list')),true,'catalog list preference survives actual Chrome process restart');
 assert.equal(await ev(q(toggle)+'.dataset.active'),'false');assert.equal(await ev('!!'+q(nav)),false);
 assert.equal(await ev('localStorage.getItem("ws:preferences:v1:plugins")'),old);
 await setActive(true);await openProfile();assert.equal(await ev(q(name)+'.value'),'鱼玖');assert.equal(await ev(q(bio)+'.value'),'本机测试简介');pass('B06');
 const diagAfter=await observeLocalDiagnostics();
 assert.ok(diagAfter.length>0&&diagAfter.every(r=>r.source==='shell'&&r.run===diagAfter[0].run&&r.run!==diagBefore[0].run));
 assert.ok(diagAfter.some(r=>r.shellDiagnosticEvent==='PLUGIN_CHANGE_RESULT'&&r.pluginId==='weavespace.profile'&&r.action==='enable'&&r.result==='READY'));
 assert.ok(!diagAfter.some(r=>r.shellDiagnosticEvent==='PLUGIN_CHANGE_RESULT'&&r.pluginId==='weavespace.profile'&&r.action==='disable'));
 writeFileSync(join(evidence,'diag-shell-after.json'),JSON.stringify(diagAfter,null,2));await openProfile();
 console.log('DIAG02B-BROWSER real navigation, toggle, isolated run and privacy PASS');
 await fill(name,'');await click(save);await wait('document.querySelector("[data-profile-feedback]")?.dataset.profileFeedback==="saved"');
 assert.equal(await ev('document.querySelector(".ws-profile__identity h2").textContent'),'你');
 await screenshot('B07-empty-name');await closeBrowser();await launch('chrome-3');await openProfile();
 assert.equal(await ev(q(name)+'.value'),'');assert.equal(await ev('document.querySelector(".ws-profile__identity h2").textContent'),'你');assert.equal(await ev(q(bio)+'.value'),'本机测试简介');
 pass('B07');
 const p03Settings=await ev('!!document.querySelector("#workbench-navigation-settings")');
 assert.equal(p03Settings,true,'P03 settings entry must be present in the production Shell');
 await click('#workbench-navigation-settings');await wait('!!document.querySelector(".ws-navigation-settings[open]")');
 assert.equal(await ev('document.activeElement?.getAttribute("data-navigation-visible")'),'trash','native modal moves focus to first editable control');
 await p.send('Input.dispatchKeyEvent',{type:'keyDown',key:'P',code:'KeyP',modifiers:10,windowsVirtualKeyCode:80});
 await p.send('Input.dispatchKeyEvent',{type:'keyUp',key:'P',code:'KeyP',modifiers:10,windowsVirtualKeyCode:80});
 await delay(100);
 assert.equal(await ev('!!document.querySelector(".ws-command-palette[open]")'),false,'Ctrl+Shift+P must not escape the navigation modal');
 assert.equal(await ev('!!document.querySelector("[data-navigation-setting=projects] [data-navigation-visible]")'),false,'projects cannot be hidden');
 assert.equal(await ev('!!document.querySelector("[data-navigation-setting=projects] [data-navigation-move-group]")'),false,'projects cannot change group');
 assert.equal(await ev('!!document.querySelector("[data-navigation-setting=plugins] [data-navigation-visible]")'),false,'plugin manager cannot be hidden');
 assert.equal(await ev('!!document.querySelector("[data-navigation-setting=plugins] [data-navigation-move-group]")'),false,'plugin manager cannot change group');
 assert.equal(await ev('!!document.querySelector("[data-navigation-setting=plugins] [data-navigation-move-up]")'),true,'plugin manager may reorder within top');
 await click('[data-navigation-visible="trash"]');
 await click('.ws-navigation-settings__cancel');await wait('!document.querySelector(".ws-navigation-settings[open]")');
 assert.equal(await ev('localStorage.getItem("ws:preferences:v1:primary-navigation")'),null,'cancel must not persist draft');
 assert.equal(await ev('document.activeElement?.id'),'workbench-navigation-settings','cancel restores trigger focus');
 await click('#workbench-navigation-settings');await wait('!!document.querySelector(".ws-navigation-settings[open]")');
 assert.equal(await ev('document.querySelector("[data-navigation-visible=trash]").checked'),true,'cancel discards visibility draft');
 for(const viewport of [{width:1600,height:900},{width:1024,height:660},{width:800,height:560},{width:600,height:480}]){
  await p.send('Emulation.setDeviceMetricsOverride',{...viewport,deviceScaleFactor:1,mobile:false});
  const facts=await ev("(()=>{const d=document.querySelector('.ws-navigation-settings'),r=d.getBoundingClientRect(),b=d.querySelector('.ws-navigation-settings__body');return {x:r.x,y:r.y,w:r.width,h:r.height,bodyClient:b.clientHeight,bodyScroll:b.scrollHeight,bodyOverflow:getComputedStyle(b).overflowY}})()");
  assert.ok(facts.w<=viewport.width-20&&facts.h<=viewport.height-20,JSON.stringify({viewport,facts}));
  assert.equal(facts.bodyOverflow,'auto');
  if(viewport.width===600)await screenshot('P03-navigation-settings-600x480');
 }
 await p.send('Emulation.clearDeviceMetricsOverride');
 await click('.ws-navigation-settings__cancel');await wait('!document.querySelector(".ws-navigation-settings[open]")');
 await click('#workbench-navigation-settings');await wait('!!document.querySelector(".ws-navigation-settings[open]")');
 await click('[data-navigation-visible="trash"]');
 await click('[data-navigation-visible="plugin:weavespace.profile:profile"]');
 await click('[data-navigation-move-group="diagnostics"]');
 await screenshot('P03-navigation-settings-draft');
 await click('.ws-navigation-settings__save');
 await wait('!document.querySelector(".ws-navigation-settings[open]")&&document.activeElement?.id==="workbench-nav-projects"');
 assert.equal(await ev('!!document.querySelector("#workbench-nav-trash")'),false,'hidden core page is removed from rail');
 assert.equal(await ev('!!document.querySelector("[data-primary-nav=\\"plugin:weavespace.profile:profile\\"]")'),false,'hidden plugin page is removed from rail');
 assert.equal(await ev('!!document.querySelector("#shell-navigation-items #workbench-nav-diagnostics")'),false,'moved core page leaves top group');
 assert.equal(await ev('!!document.querySelector("#shell-navigation-bottom-items #workbench-nav-diagnostics")'),true,'moved core page enters bottom group');
 const savedNavigation=await ev('localStorage.getItem("ws:preferences:v1:primary-navigation")');assert.ok(savedNavigation);
 await plugin();assert.equal(await ev(q(toggle)+'.dataset.active'),'true','hiding Profile must not deactivate its plugin');
 await closeBrowser();await launch('chrome-4');await plugin();
 assert.equal(await ev('localStorage.getItem("ws:preferences:v1:primary-navigation")'),savedNavigation,'navigation preferences survive real Chrome restart');
 assert.equal(await ev('!!document.querySelector("#workbench-nav-trash")'),false);
 assert.equal(await ev('!!document.querySelector("[data-primary-nav=\\"plugin:weavespace.profile:profile\\"]")'),false);
 assert.equal(await ev('!!document.querySelector("#shell-navigation-bottom-items #workbench-nav-diagnostics")'),true);
 await click('#workbench-navigation-settings');await wait('!!document.querySelector(".ws-navigation-settings[open]")');
 await click('.ws-navigation-settings__reset');await click('.ws-navigation-settings__save');
 await wait('!document.querySelector(".ws-navigation-settings[open]")');
 assert.equal(await ev('!!document.querySelector("#workbench-nav-trash")'),true,'restore defaults reintroduces core pages');
 assert.equal(await ev('!!document.querySelector("[data-primary-nav=\\"plugin:weavespace.profile:profile\\"]")'),true,'restore defaults reintroduces active plugin pages');
 assert.equal(await ev('!!document.querySelector("#shell-navigation-items #workbench-nav-diagnostics")'),true);
 // A hidden core page remains command-accessible; unrelated preference saves must not eject it.
 await click('#workbench-navigation-settings');await wait('!!document.querySelector(".ws-navigation-settings[open]")');
 await click('[data-navigation-visible="trash"]');await click('.ws-navigation-settings__save');
 await wait('!document.querySelector(".ws-navigation-settings[open]")');
 assert.equal(await ev('!!document.querySelector("#workbench-nav-trash")'),false);
 await click('#workbench-command-trigger');await wait('!!document.querySelector(".ws-command-palette[open]")');
 await fill('[aria-label="搜索命令"]','回收区');
 await wait('!!document.querySelector("[data-command-id=\\"navigate.trash\\"]:not(:disabled)")');
 await click('[data-command-id="navigate.trash"]');
 await wait('document.querySelector(".workbench-page h1")?.textContent==="回收区"');
 assert.equal(await ev('!!document.querySelector("#workbench-nav-trash")'),false,'hidden page remains absent from the rail while opened by command');
 await click('#workbench-navigation-settings');await wait('!!document.querySelector(".ws-navigation-settings[open]")');
 await click('[data-navigation-move-group="diagnostics"]');await click('.ws-navigation-settings__save');
 await wait('!document.querySelector(".ws-navigation-settings[open]")');
 assert.equal(await ev('document.querySelector(".workbench-page h1")?.textContent'),'回收区','saving an unrelated preference must not eject an already-hidden command-opened page');
 assert.equal(await ev('!!document.querySelector("#workbench-nav-trash")'),false);
 await click('#workbench-navigation-settings');await wait('!!document.querySelector(".ws-navigation-settings[open]")');
 await click('.ws-navigation-settings__reset');await click('.ws-navigation-settings__save');
 await wait('!document.querySelector(".ws-navigation-settings[open]")');
 assert.equal(await ev('document.querySelector(".workbench-page h1")?.textContent'),'回收区','restoring defaults must not change the current page');
 assert.equal(await ev('!!document.querySelector("#workbench-nav-trash")'),true);
 // A second native modal owns the top layer; the navigation dialog must not stack over it.
 await click('#workbench-command-trigger');await wait('!!document.querySelector(".ws-command-palette[open]")');
 await ev('document.querySelector("#workbench-navigation-settings").dispatchEvent(new MouseEvent("click",{bubbles:true,cancelable:true}));true');
 assert.equal(await ev('!!document.querySelector(".ws-navigation-settings[open]")'),false,'navigation settings must respect the existing modal guard');
 await p.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});await p.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});await wait('!document.querySelector(".ws-command-palette[open]")');
 // A failed storage write keeps the previous preference bytes and the dialog draft intact.
 const beforeFailedWrite=await ev('localStorage.getItem("ws:preferences:v1:primary-navigation")');
 assert.ok(beforeFailedWrite,'default preference snapshot must exist before the failure probe');
 await ev('(()=>{window.__p03OriginalSetItem=Storage.prototype.setItem;Storage.prototype.setItem=function(key,value){if(key==="ws:preferences:v1:primary-navigation")throw new Error("P03 injected storage denial");return window.__p03OriginalSetItem.call(this,key,value)};return true})()');
 try{
  await click('#workbench-navigation-settings');await wait('!!document.querySelector(".ws-navigation-settings[open]")');
  await click('[data-navigation-visible="trash"]');await click('.ws-navigation-settings__save');
  await wait('!!document.querySelector(".ws-navigation-settings__error")');
  assert.equal(await ev('!!document.querySelector(".ws-navigation-settings[open]")'),true,'failed save must keep dialog open for retry');
  assert.equal(await ev('localStorage.getItem("ws:preferences:v1:primary-navigation")'),beforeFailedWrite,'failed save must preserve the previous preference bytes');
  assert.equal(await ev('!!document.querySelector("#workbench-nav-trash")'),true,'failed save must not project an uncommitted draft');
 }finally{
  await ev('if(window.__p03OriginalSetItem){Storage.prototype.setItem=window.__p03OriginalSetItem;delete window.__p03OriginalSetItem;}true');
 }
 await click('.ws-navigation-settings__cancel');await wait('!document.querySelector(".ws-navigation-settings[open]")');
 assert.equal(await ev('localStorage.getItem("ws:preferences:v1:primary-navigation")'),beforeFailedWrite,'cancel after failed write still preserves committed bytes');
 await screenshot('P03-navigation-settings-restored');
 pass('P03',{scope:'native modal focus/cancel, mutual exclusion and shortcut blocking, hidden-page command reachability, protected entries, real mouse visibility/group changes, current-page fallback, active provider preserved, restart persistence, reset defaults, failed storage write, 1600x900/1024x660/800x560/600x480'});

 await closeBrowser();
 assert.deepEqual(results.map(x=>x.id),['P07C03-manager-protected','B01','B02','B03','B04','B05','B06','B07','P03']);
}catch(error){
 try{if(p)await screenshot('failure-state');}catch{/* preserve original failure */}
 throw error;
}finally{
 writeFileSync(join(evidence,'assertions.json'),JSON.stringify({sha:process.env.GITHUB_SHA,scope:'production Shell / Demo / same-origin persistent isolated Chrome profile / CDP',results},null,2));
 p?.ws.close();
 for(const child of children.reverse())await stop(child);
 rmSync(temp,{recursive:true,force:true});
}
