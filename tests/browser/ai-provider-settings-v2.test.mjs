import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtempSync,readFileSync,existsSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer} from 'node:net';
import {once} from 'node:events';
const root=process.cwd(),evidence=process.env.WS_CFG04_EVIDENCE;
if(process.platform!=='win32'||!evidence)throw Error('isolated Windows CI fixture required');
mkdirSync(evidence,{recursive:true});
const chrome=[process.env.ProgramFiles,process.env['ProgramFiles(x86)']].filter(Boolean).map(p=>join(p,'Google','Chrome','Application','chrome.exe')).find(existsSync);
assert.ok(chrome,'Chrome required');
const temp=mkdtempSync(join(tmpdir(),'ws-cfg04-'));
const children=[];
function start(exe,args,cwd){const p=spawn(exe,args,{cwd,stdio:'ignore',windowsHide:true});children.push(p);return p;}
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn){for(let i=0;i<150;i++){try{const value=await fn();if(value)return value;}catch{}await delay(100);}throw Error('fixture precondition timed out');}
async function freePort(){const s=createServer();await new Promise(r=>s.listen(0,'127.0.0.1',r));const p=s.address().port;await new Promise(r=>s.close(r));return p;}
let ws;const pending=new Map();let seq=0;
function send(method,params={}){return new Promise((resolve,reject)=>{const id=++seq,timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout '+method));},5000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params}));});}
async function ev(expression){const r=await send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(r.exceptionDetails)throw Error(r.exceptionDetails.text);return r.result.value;}
async function click(sel){assert.equal(await ev('(()=>{const x=document.querySelector('+JSON.stringify(sel)+');if(!x||x.disabled)return false;x.click();return true})()'),true,sel);}
async function clickText(text){assert.equal(await ev('(()=>{const x=[...document.querySelectorAll("button")].find(b=>b.textContent.includes('+JSON.stringify(text)+')&&!b.disabled);if(!x)return false;x.click();return true})()'),true,text);}
async function fill(sel,value){await ev('document.querySelector('+JSON.stringify(sel)+').focus()');await send('Input.insertText',{text:value});assert.equal(await ev('document.querySelector('+JSON.stringify(sel)+').value'),value);}
const wait=expr=>until(()=>ev(expr));
try{
 const port=await freePort(),url='http://127.0.0.1:'+port+'/test-fixtures/provider-settings.html';
 const vite=start(process.execPath,['node_modules/vite/bin/vite.js','--host','127.0.0.1','--port',String(port),'--strictPort'],join(root,'apps/shell'));
 await until(async()=>vite.exitCode===null&&(await fetch(url,{signal:AbortSignal.timeout(1000)})).ok);
 const browser=start(chrome,['--headless=new','--no-first-run','--disable-background-networking','--remote-debugging-port=0','--remote-debugging-address=127.0.0.1','--user-data-dir='+temp,'--window-size=1280,900',url],root);
 const cdp=await until(()=>browser.exitCode===null&&existsSync(join(temp,'DevToolsActivePort'))&&Number(readFileSync(join(temp,'DevToolsActivePort'),'utf8').split(/\r?\n/)[0]));
 const page=await until(async()=>{const list=await (await fetch('http://127.0.0.1:'+cdp+'/json/list')).json();return list.find(t=>t.type==='page'&&t.url===url);});
 ws=new WebSocket(page.webSocketDebuggerUrl);await new Promise((resolve,reject)=>{ws.onopen=resolve;ws.onerror=reject;});
 ws.onmessage=e=>{const m=JSON.parse(e.data),p=pending.get(m.id);if(p){pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(Error(m.error.message)):p.resolve(m.result);}};
 await send('Runtime.enable');await send('Page.enable');await send('Page.bringToFront');
 await wait('document.querySelector("[data-provider-load-state]")?.dataset.providerLoadState==="error"');
 await clickText('添加服务商');
 await fill('[data-provider-field=name]','Fixture Provider');
 await fill('[data-provider-field=url]','https://example.test/v1');
 await fill('[data-provider-field=key]','fixture-only-key');
 await clickText('添加模型');
 await fill('[data-model-field=id]','wire-a');await fill('[data-model-field=label]','Model A');
 assert.equal(await ev('document.querySelector("[data-model-field=supports-images]").checked'),false);
 await click('[data-model-field=supports-images]');
 await clickText('添加模型');
 await fill('[data-provider-model]:last-child [data-model-field=id]','wire-b');await fill('[data-provider-model]:last-child [data-model-field=label]','Model B');
 assert.equal(await ev('document.querySelectorAll("[data-model-field=supports-images]")[1].checked'),false);
 assert.equal(await ev('document.querySelector("[data-provider-save]").disabled'),true);
 console.log('CFG04-B01 offline/no-project all fields editable, save blocked: PASS');
 await click('#host-online');await clickText('重新读取');await wait('document.querySelector("[data-provider-load-state]")?.dataset.providerLoadState==="ready"');
 await wait('!document.querySelector("[data-provider-save]").disabled');
 await click('#hold-probe');await click('[data-model-test]');
 await wait('document.querySelector("[data-provider-phase]")?.dataset.providerPhase==="approval"');
 assert.equal(await ev('document.querySelector("[data-provider-save]").disabled'),true);
 assert.ok((await ev('document.querySelector("[data-provider-phase]").textContent')).includes('Alt+Tab'));
 await click('[data-provider-cancel]');
 await wait('!document.querySelector("[data-provider-phase]") && !document.querySelector("[data-provider-save]").disabled');
 assert.equal(await ev('document.querySelector("[data-model-result]").dataset.modelResult'),'error');
 assert.equal(await ev('document.querySelector("[data-provider-field=key]").value'),'fixture-only-key');
 await click('#hold-probe');
 console.log('FEEDBACK-B01 held approval is visible, cancel unlocks controls, draft retained: PASS');
 await click('[data-provider-discover]');await wait('document.querySelector("[data-provider-probe-notice]")?.textContent.includes("模型列表获取成功")');
 assert.equal(await ev('Array.from(document.querySelectorAll("[aria-label=\\\"可添加模型\\\"] button")).find(b=>b.textContent.includes("wire-a")).disabled'),true);
 await clickText('wire-c');await wait('document.querySelectorAll("[data-provider-model]").length===3');
 assert.deepEqual(await ev('Array.from(document.querySelectorAll("[data-model-field=supports-images]")).map(x=>x.checked)'),[true,false,false]);
 assert.equal(await ev('document.querySelectorAll("[data-provider-model]").length'),3);
 await click('[data-model-test]');await wait('document.querySelector("[data-provider-probe-notice]")?.textContent.includes("连接测试通过")');
 assert.equal(await ev('document.querySelector("[data-provider-field=key]").value'),'fixture-only-key');
 console.log('CFG05-B01 discovery and per-model test before save preserve draft: PASS');
 await click('[data-provider-save]');await wait('document.querySelector("[data-provider-notice]")?.textContent.includes("当前草稿保留")');
 assert.equal(await ev('document.querySelector("[data-provider-field=key]").value'),'fixture-only-key');
 assert.equal(await ev('document.querySelectorAll("[data-provider-model]").length'),3);
 console.log('CFG04-B02 failed save preserves form and transient key: PASS');
 await click('#hold-save');await click('[data-provider-save]');
 await wait('document.querySelector("[data-provider-phase]")?.dataset.providerPhase==="approval"');
 assert.ok((await ev('document.querySelector("[data-provider-save]").textContent')).includes('保存处理中'));
 await click('[data-provider-cancel]');
 await wait('document.querySelector("[data-provider-load-state]")?.dataset.providerLoadState==="conflict" && !document.querySelector("[data-provider-phase]")');
 assert.equal(await ev('document.querySelector("[data-provider-save]").disabled'),true);
 assert.equal(await ev('document.querySelector("[data-provider-field=key]").value'),'fixture-only-key');
 await click('#hold-save');await clickText('重新读取');
 await wait('document.querySelector("[data-provider-load-state]")?.dataset.providerLoadState==="ready" && !document.querySelector("[data-provider-save]").disabled');
 console.log('FEEDBACK-B02 cancelled save is unknown until explicit reread, no auto retry: PASS');
 await click('#save-ok');await click('[data-provider-save]');await wait('document.querySelector("[data-provider-notice]")?.textContent.includes("已保存")');
 assert.equal(await ev('document.querySelector("[data-provider-field=key]").value'),'');
 assert.ok((await ev('document.querySelector("[data-provider-field=key]").placeholder')).includes('已配置'));
 console.log('CFG04-B03 confirmed save clears plaintext and retains shared credential status: PASS');
 await clickText('添加服务商');await fill('[data-provider-field=name]','Second');await fill('[data-provider-field=url]','https://other.test/v1');await fill('[data-provider-field=key]','fixture-second-key');
 await click('#toggle');await click('#toggle');await wait('document.querySelector("[data-provider-load-state]")?.dataset.providerLoadState==="ready"');
 await clickText('Second');
 assert.equal(await ev('document.querySelector("[data-provider-field=name]").value'),'Second');
 assert.equal(await ev('document.querySelector("[data-provider-field=key]").value'),'');
 console.log('CFG04-B04 remount preserves nonsecret draft, clears unsaved key: PASS');
 const shot=await send('Page.captureScreenshot',{format:'png'});writeFileSync(join(evidence,'provider-settings.png'),Buffer.from(shot.data,'base64'));
 await click('#toggle');await click('#toggle');
 await wait('document.querySelector("[data-provider-load-state]")?.dataset.providerLoadState==="ready" && document.querySelectorAll("[data-provider-model]").length===3');
 assert.deepEqual(await ev('Array.from(document.querySelectorAll("[data-model-field=supports-images]")).map(x=>x.checked)'),[true,false,false]);
 console.log('AI-IMAGE-01A per-model capability toggle, discovered-model default and saved-state restoration PASS');
 await send('Page.navigate',{url:url+'?chat'});
 await wait('document.querySelector(".ws-ai-composer__model select")?.options.length===3 && !document.querySelector(".ws-ai-composer__model select").disabled');
 assert.deepEqual(await ev('Array.from(document.querySelector(".ws-ai-composer__model select").querySelectorAll("optgroup")).map(e=>e.label)'),['Provider One','Provider Two']);
 await ev('(()=>{const s=document.querySelector(".ws-ai-composer__model select");s.value="model-b";s.dispatchEvent(new Event("change",{bubbles:true}));})()');
 await wait('document.querySelector(".ws-ai-composer__model select").value==="model-b"');
 await send('Page.reload');
 await wait('document.querySelector(".ws-ai-composer__model select")?.value==="model-b" && !document.querySelector(".ws-ai-composer__model select").disabled');
 await click('#remove-model');
 await wait('document.querySelector(".ws-ai-composer__model select")?.value==="" && document.querySelector(".ws-ai-composer__model select").options.length===2');
 assert.equal(await ev('document.querySelector(".ws-ai-chat__composer button[type=submit]").disabled'),true);
 console.log('CFG07-B01 grouped model list, reload restoration and removed model fail-closed: PASS');
 const chatShot=await send('Page.captureScreenshot',{format:'png'});writeFileSync(join(evidence,'model-selection.png'),Buffer.from(chatShot.data,'base64'));
}finally{
 ws?.close();
 for(const p of children.reverse()){
  if(p.exitCode===null){const done=once(p,'exit');const killer=spawn('taskkill.exe',['/PID',String(p.pid),'/T','/F'],{stdio:'ignore'});await once(killer,'exit');await Promise.race([done,delay(5000)]);}
 }
 rmSync(temp,{recursive:true,force:true});
}
