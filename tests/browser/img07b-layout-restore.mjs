// IMG07B: real persisted metadata, actual refresh, renewed Host reads; test-only corrupt-record negatives.
import assert from 'node:assert/strict';
import {join} from 'node:path';
export async function verifyResourceLayoutRestore({ev,wait,send,report,responses,finished,reloadLayout}){
 const q=s=>'document.querySelector('+JSON.stringify(s)+')',read=()=>ev('window.__wsLifecycle()');
 const button=async(root,label)=>ev('(()=>{const b=Array.from('+q(root)+'.querySelectorAll("button")).find(b=>b.textContent.trim()==='+JSON.stringify(label)+');if(!b||b.disabled)throw Error("IMG07BB action unavailable");b.click()})()');
 const action=label=>button('.resource-layout-actions',label);
 const log=(id,details={})=>{const item={id:'IMG07BB-'+id,ok:true,...details};report.cases.push(item);console.log(JSON.stringify(item));};
 const count=()=>({opens:report.opens,edits:report.edits.length,saves:report.saves,reads:report.previewReads.length});
 const shape=n=>n.type==='pane'?{type:'pane'}:{type:'split',orientation:n.orientation,ratio:n.ratio,children:n.children.map(shape)};
 const initial=await read(),key='ws:resource-layout:v1:'+initial.workspaceKey+':project-a';
 await wait('window.__wsLifecycle().writeReadiness.ready===true','IMG07BB existing recovery settled');
 await button('.resource-compare[aria-label="多图对比选择区"]','多图对比');
 for(const name of ['fixture.png','fixture.jpg']){
  const input=q('input[aria-label='+JSON.stringify('选择对比 '+name)+']');
  await wait('!!'+input,'IMG07BB candidate available');await ev(input+'.click()');
 }
 await button('.resource-compare[aria-label="多图对比选择区"]','对比 2 张');
 const decoded='document.querySelectorAll(".resource-pane-view img").length===2&&Array.from(document.querySelectorAll(".resource-pane-view img")).every(i=>i.complete&&i.naturalWidth>0)';
 await wait(decoded,'IMG07BB source images');
 const prior=await read();
 const images=()=>ev('Array.from(document.querySelectorAll(".resource-pane-view img")).map(i=>({name:i.alt,url:i.src,group:i.closest(".pane").dataset.groupId}))');
 const oldImages=await images();
 await action('保存图片布局');
 await wait('!!localStorage.getItem('+JSON.stringify(key)+')','IMG07BB explicit record');
 const raw=await ev('localStorage.getItem('+JSON.stringify(key)+')'),record=JSON.parse(raw);
 assert.deepEqual(Object.keys(record).sort(),['focus','projectId','shape','version','views','workspaceKey']);
 assert.deepEqual(record.shape,shape(prior.tree.root));
 assert.deepEqual(record.views.map(v=>v.path),['fixture.png','fixture.jpg']);
 for(const v of record.views)assert.deepEqual(Object.keys(v).sort(),['path','selected','slot']);
 assert.ok(!/blob:|anchor|providerId|sessionId|hostViewId|quick-outside-|token|bytes/.test(raw));log('01',{metadataOnly:true});
 // Retain an actual local selection at reload; it must not reopen.
 const {root}=await send('DOM.getDocument',{depth:0});
 const {nodeId}=await send('DOM.querySelector',{nodeId:root.nodeId,selector:'input[aria-label="选择独立对比图片"]'});assert.ok(nodeId);
 await send('DOM.setFileInputFiles',{nodeId,files:['quick-outside-a.png','quick-outside-b.jpg'].map(n=>join(process.env.WS_DOC02C_TEMP,'quick-only',n))});
 await wait('document.querySelectorAll(".quick-comparison__pane img").length===2','IMG07BB local selection');
 const origin=await ev('performance.timeOrigin'),beforeReload=count();
 await reloadLayout(initial.workspaceKey,origin,()=>wait('performance.timeOrigin!=='+origin+'&&window.__wsLifecycle?.()?.workspaceKey==='+JSON.stringify(initial.workspaceKey)+'&&window.__wsLifecycle?.()?.writeReadiness.ready===true','IMG07BB fresh live workspace settled'));
 await wait('!!document.querySelector(".resource-layout-actions")&&Array.from(document.querySelectorAll(".tree__name")).some(e=>e.textContent.trim()==="fixture.png")','IMG07BB current tree loaded');
 assert.equal(await ev('!!document.querySelector(".quick-comparison,.quick__file,.resource-pane-view,[data-resource-tab]")'),false);
 assert.equal(report.previewReads.length,beforeReload.reads);assert.equal(report.saves,beforeReload.saves);
 assert.equal(await ev('localStorage.getItem('+JSON.stringify(key)+')'),raw);log('02',{noAutomaticLocalOrProjectRead:true});
 const afterBoot=await read(),beforeRestore=count();
 await action('恢复图片布局');
 await wait(decoded,'IMG07BB renewed image reads');
 const restored=await read(),newImages=await images(),requests=report.previewReads.slice(beforeRestore.reads);
 assert.deepEqual(shape(restored.tree.root),record.shape);
 assert.deepEqual(restored.tabs,afterBoot.tabs);assert.deepEqual(restored.viewInstances,afterBoot.viewInstances);
 assert.equal(requests.length,2);
 for(const r of requests){assert.equal(r.projectId,'project-a');assert.ok(record.views.some(v=>v.path===r.path));assert.equal(responses.get(r.id),200);assert.ok(finished.has(r.id));}
 for(const i of newImages)assert.ok(oldImages.every(old=>old.url!==i.url));
 assert.deepEqual({...count(),reads:beforeRestore.reads},beforeRestore);log('03',{renewedHostReads:2});
 for(const i of newImages){
  await ev(q('.pane[data-group-id='+JSON.stringify(i.group)+'] button[aria-label='+JSON.stringify('关闭资源视图 '+i.name)+']')+'.click()');
  await wait('fetch('+JSON.stringify(i.url)+').then(()=>false,()=>true)','IMG07BB restored Blob released');
 }
 const negative=await read(),noRequests=count();
 for(const bad of [{...record,views:[{...record.views[0],path:'../escape.png'}]}, {...record,views:[{...record.views[0],path:'not-in-current-tree.png'}]}, {...record,projectId:'project-b'}]){
  await ev('localStorage.setItem('+JSON.stringify(key)+','+JSON.stringify(JSON.stringify(bad))+')');
  await action('恢复图片布局');
  await wait('Array.from(document.querySelectorAll(".resource-layout-actions [role=status]")).some(e=>e.textContent.includes("未恢复")||e.textContent.includes("没有可用"))','IMG07BB fail closed');
  assert.deepEqual((await read()).tree,negative.tree);assert.deepEqual(count(),noRequests);
  assert.equal(await ev('!!document.querySelector("[data-resource-tab]")'),false);
 }
 await ev('localStorage.setItem('+JSON.stringify(key)+','+JSON.stringify(raw)+')');
 assert.deepEqual((await read()).tabs,negative.tabs);assert.deepEqual((await read()).report.problems,[]);log('04',{corruptMissingCrossProjectDenied:3});
 log('05',{implicitSaves:0,localFileRestores:0});console.log('IMG07BB explicit project layout restore PASS');
}
