import assert from 'node:assert/strict';
const url=process.env.WS_A11Y_APP_URL,port=Number(process.env.WS_A11Y_CDP_PORT);
const phase=process.env.WS_IMAGE_RESTART_PHASE;
if(url!=='http://127.0.0.1:5178/'||port!==9225||!['true:false','false:true','true:keep'].includes(phase))throw Error('Isolated restart test required');
const [expected,next]=phase.split(':');
const base='http://127.0.0.1:'+port;
const pages=await (await fetch(base+'/json/list')).json();
const page=pages.filter(x=>x.type==='page'&&x.url===url);assert.equal(page.length,1);
const version=await (await fetch(base+'/json/version')).json();
let seq=0;
async function connect(endpoint){
 const ws=new WebSocket(endpoint),pending=new Map();
 await new Promise((res,rej)=>{const timer=setTimeout(()=>rej(Error('CDP connect timeout')),5000);ws.onopen=()=>{clearTimeout(timer);res();};ws.onerror=()=>{clearTimeout(timer);rej(Error('CDP connection failed'));};});
 ws.onmessage=e=>{const m=JSON.parse(e.data),p=pending.get(m.id);if(!p)return;pending.delete(m.id);clearTimeout(p.timer);m.error?p.reject(Error(m.error.message)):p.resolve(m.result);};
 return {ws,send(method,params={}){return new Promise((resolve,reject)=>{const id=++seq,timer=setTimeout(()=>{pending.delete(id);reject(Error('CDP timeout '+method));},5000);pending.set(id,{resolve,reject,timer});ws.send(JSON.stringify({id,method,params}));});}};
}
const p=await connect(page[0].webSocketDebuggerUrl);
async function ev(expression){const result=await p.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(result.exceptionDetails)throw Error(result.exceptionDetails.text);return result.result.value;}
async function wait(expression){for(let i=0;i<100;i++){try{if(await ev(expression))return;}catch{}await new Promise(r=>setTimeout(r,100));}throw Error('Precondition '+expression);}
const id='weavespace.image-viewer',selector='[data-plugin="'+id+'"]',select='[data-plugin-select="'+id+'"]';
await wait("!!document.querySelector('#workbench-nav-plugins')");
await ev("document.querySelector('#workbench-nav-plugins').click()");
await wait("!!document.querySelector("+JSON.stringify(select)+")");
await ev("document.querySelector("+JSON.stringify(select)+").click()");
await wait("document.querySelector("+JSON.stringify(selector)+")?.dataset.active==="+JSON.stringify(expected));
const read=()=>ev("JSON.parse(localStorage.getItem('ws:preferences:v1:plugins')||'{}').overrides?.['weavespace.image-viewer']");
assert.equal(await read(),expected==='true');
if(next!=='keep'){
 await ev("document.querySelector("+JSON.stringify(selector)+").click()");
 await wait("document.querySelector("+JSON.stringify(selector)+")?.dataset.active==="+JSON.stringify(next));
 assert.equal(await read(),next==='true');
}
console.log(JSON.stringify({phase,expected,observed:expected,next,preference:await read(),pass:true}));
p.ws.close();
if(next!=='keep'){
 const b=await connect(version.webSocketDebuggerUrl);
 await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Browser did not close CDP')),10000);b.ws.onclose=()=>{clearTimeout(timer);resolve();};b.ws.send(JSON.stringify({id:++seq,method:'Browser.close'}));});
}
