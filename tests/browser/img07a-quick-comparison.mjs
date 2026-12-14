// IMG07A: browser File input, outside both managed project roots. No Host data injection.
import assert from 'node:assert/strict';
import {join} from 'node:path';
export async function verifyQuickComparison({ev,wait,send,report,chord}){
 const dir=process.env.WS_DOC02C_TEMP;assert.ok(dir);
 const files=['quick-outside-a.png','quick-outside-b.jpg','quick-outside-c.webp','quick-outside-d.png'];
 const invalid='quick-outside-invalid.png';
 const q=s=>'document.querySelector('+JSON.stringify(s)+')';
 const read=()=>ev('window.__wsLifecycle()');
 const count=()=>({opens:report.opens,edits:report.edits.length,saves:report.saves,reads:report.previewReads.length,external:report.externalImages});
 const click=async s=>ev('(()=>{const b='+q(s)+';if(!b||b.disabled)throw Error("IMG07AB control missing");b.focus();b.click()})()');
 const named=async label=>ev('(()=>{const b=Array.from(document.querySelectorAll(".quick-comparison header button,.quick__actions button")).find(b=>b.textContent.trim()==='+JSON.stringify(label)+');if(!b)throw Error("IMG07AB missing action");b.click()})()');
 const log=(id,details={})=>{const item={id:'IMG07AB-'+id,ok:true,...details};report.cases.push(item);console.log(JSON.stringify(item));};
 const select=async(selector,names)=>{
  const {root}=await send('DOM.getDocument',{depth:0});
  const {nodeId}=await send('DOM.querySelector',{nodeId:root.nodeId,selector});
  assert.ok(nodeId,'actual file input exists');
  await send('DOM.setFileInputFiles',{nodeId,files:names.map(name=>join(dir,'quick-only',name))});
 };
 const images=()=>ev('Array.from(document.querySelectorAll(".quick-comparison__pane img")).map(i=>({name:i.alt,url:i.src,width:i.naturalWidth}))');
 const revoked=async url=>wait('fetch('+JSON.stringify(url)+').then(()=>false,()=>true)','IMG07AB local Blob revoked');
 const initial=await read(),before=count();
 const single='input[aria-label="选择 Quick File"]',multi='input[aria-label="选择独立对比图片"]';
 for(const n of [2,3,4]){
  await select(multi,files.slice(0,n));
  await wait('document.querySelectorAll(".quick-comparison__pane img").length==='+n+'&&Array.from(document.querySelectorAll(".quick-comparison__pane img")).every(i=>i.complete&&i.naturalWidth>0)','IMG07AB local decoded '+n);
  const shown=await images();assert.equal(shown.length,n);
  assert.deepEqual(shown.map(i=>i.name),files.slice(0,n));assert.ok(shown.every(i=>i.url.startsWith('blob:')));
  assert.equal(await ev(q('.quick-comparison__grid')+'.dataset.count'),String(n));
  assert.deepEqual(count(),before);
  assert.equal(await ev('!!document.querySelector(".toolbar__save,.ws-doc-tools")'),false);
  await chord('s',2);assert.deepEqual(count(),before);
  const now=await read();assert.deepEqual(now.tree,initial.tree);assert.deepEqual(now.tabs,initial.tabs);assert.deepEqual(now.viewInstances,initial.viewInstances);
  if(n===2){
   await named('返回文档');await wait('!document.querySelector(".quick-comparison")&&!!document.querySelector(".pane")','IMG07AB return');
   for(const i of shown)await revoked(i.url);
   await named('查看');await wait('document.querySelectorAll(".quick-comparison__pane img").length===2&&Array.from(document.querySelectorAll(".quick-comparison__pane img")).every(i=>i.complete&&i.naturalWidth>0)','IMG07AB retained local files');
   assert.deepEqual((await images()).map(i=>i.name),files.slice(0,2));log('02',{returned:true});
  }
  const closing=await images();await named('关闭对比');
  await wait('!document.querySelector(".quick-comparison")&&!!document.querySelector(".pane")','IMG07AB close');
  for(const i of closing)await revoked(i.url);
  assert.deepEqual((await read()).tree,initial.tree);assert.deepEqual(count(),before);log('01-'+n,{images:n,hostReads:0});
 }
 await select(multi,[files[0],invalid]);await wait('!!document.querySelector(".quick__error")&&!document.querySelector(".quick-comparison")','IMG07AB invalid rollback');
 assert.deepEqual(count(),before);log('03',{rollback:true});
 await select(single,[files[0]]);
 await wait('!!document.querySelector(".quick-preview:not(.quick-comparison) img")&&document.querySelector(".quick-preview img").naturalWidth>0','IMG07AB single unchanged');
 const local=await ev(q('.quick-preview img')+'.src');
 await ev('Array.from(document.querySelectorAll(".quick-preview header button")).find(b=>b.textContent.trim()==="关闭").click()');
 await revoked(local);log('04',{single:true});
 const leaked=await ev('Object.keys(localStorage).some(k=>k.includes("quick-outside-")||String(localStorage.getItem(k)).includes("quick-outside-"))');
 assert.equal(leaked,false);assert.deepEqual(count(),before);
 const end=await read();assert.deepEqual(end.tree,initial.tree);assert.deepEqual(end.tabs,initial.tabs);assert.deepEqual(end.viewInstances,initial.viewInstances);assert.deepEqual(end.report.problems,[]);
 log('05',{projectAssociation:0,hostReads:0,implicitSaves:0,persistedLocalNames:0});
 console.log('IMG07AB isolated local comparison PASS');
 // IMG08B: use genuine File objects from CDP's native input and genuine FileReader.
 // In one microtask supersede the first batch twice, before file-read events can settle.
 const probe=async()=>ev(`(()=>{const p=window.__wsImg08b;return p&&{starts:p.starts,events:p.events,active:p.readers.filter(r=>r.readyState===FileReader.LOADING).length,peak:p.peak,aborts:p.aborts,error:p.error};})()`);
 await ev(`(()=>{
  const input=document.querySelector(${JSON.stringify(multi)}),one=document.querySelector(${JSON.stringify(single)});
  if(!input||!one||window.__wsImg08b)throw Error('IMG08B probe precondition');
  const proto=FileReader.prototype,original=proto.readAsArrayBuffer;
  const p={starts:[],events:[],readers:[],active:0,peak:0,aborts:0,error:false,files:[],original,input,capture:null};
  p.capture=e=>{p.files=Array.from(e.target.files);};
  input.addEventListener('change',p.capture,{capture:true,once:true});
  window.__wsImg08b=p;
  const replace=(el,files)=>{const dt=new DataTransfer();for(const f of files)dt.items.add(f);el.files=dt.files;el.dispatchEvent(new Event('change',{bubbles:true}));};
  const activeReads=()=>p.readers.filter(reader=>reader.readyState===FileReader.LOADING).length;
  proto.readAsArrayBuffer=function(file){
   p.starts.push(file.name);p.readers.push(this);
   this.addEventListener('load',()=>{p.active=activeReads();p.events.push({event:'load',name:file.name,active:p.active,readyState:this.readyState});},{once:true});
   this.addEventListener('abort',()=>{p.aborts++;p.active=activeReads();p.events.push({event:'abort',name:file.name,active:p.active,readyState:this.readyState});},{once:true});
   this.addEventListener('error',()=>{p.active=activeReads();p.events.push({event:'error',name:file.name,active:p.active,readyState:this.readyState});},{once:true});
   this.addEventListener('loadend',()=>{p.active=activeReads();p.events.push({event:'loadend',name:file.name,active:p.active,readyState:this.readyState});},{once:true});
   const result=original.call(this,file);
   p.active=activeReads();p.peak=Math.max(p.peak,p.active);p.events.push({event:'start',name:file.name,active:p.active,readyState:this.readyState});
   if(p.starts.length===1)queueMicrotask(()=>{try{
    if(p.files.length!==4||p.active!==1)throw Error('IMG08B actual read not pending');
    replace(one,[p.files[1]]);replace(input,p.files.slice(2));
   }catch{p.error=true;}});
   return result;
  };
 })()`);
 try{
  await select(multi,files);
  await wait('window.__wsImg08b?.error||('+JSON.stringify(files.slice(2))+'.every(n=>Array.from(document.querySelectorAll(".quick-comparison__pane img")).some(i=>i.alt===n&&i.complete&&i.naturalWidth>0))&&document.querySelectorAll(".quick-comparison__pane img").length===2)','IMG08B latest selection decoded');
  const evidence=await probe();
  console.log('IMG08B-QUICK-01 raw evidence',JSON.stringify(evidence));
  assert.equal(evidence.error,false);assert.deepEqual(evidence.starts,[files[0],...files.slice(2)]);
  assert.equal(evidence.peak,1,JSON.stringify(evidence.events));assert.equal(evidence.active,0);assert.equal(evidence.aborts,1);
  const last=await images();assert.deepEqual(last.map(i=>i.name),files.slice(2));
  await named('关闭对比');for(const image of last)await revoked(image.url);
  assert.deepEqual(count(),before);
  const final=await read();assert.deepEqual(final.tree,initial.tree);assert.deepEqual(final.tabs,initial.tabs);assert.deepEqual(final.viewInstances,initial.viewInstances);
  const item={id:'IMG08B-QUICK-01',ok:true,actualReads:evidence.starts.length,peak:evidence.peak,aborts:evidence.aborts,hostReads:0};
  report.cases.push(item);console.log(JSON.stringify(item));
 }finally{
  await ev(`(()=>{const p=window.__wsImg08b;if(p){FileReader.prototype.readAsArrayBuffer=p.original;p.input.removeEventListener('change',p.capture,true);delete window.__wsImg08b;}})()`);
 }
}
