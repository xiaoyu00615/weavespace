// IMG-VIEW-04: public UI only, existing managed project and genuine image resources.
import assert from 'node:assert/strict';
export async function verifyPanePresentation({ev,wait,report}){
 const read=()=>ev('window.__wsLifecycle()'),q=s=>'document.querySelector('+JSON.stringify(s)+')';
 const pane=g=>'.pane[data-group-id='+JSON.stringify(g)+']';
 const count=()=>({opens:report.opens,edits:report.edits.length,saves:report.saves});
 const log=(id,details={})=>{const item={id:'IMG04B-'+id,ok:true,...details};report.cases.push(item);console.log(JSON.stringify(item));};
 const click=async s=>ev('(()=>{const b='+q(s)+';if(!b||b.disabled)throw Error("IMG04B missing control");b.focus();b.click()})()');
 const action=async(g,label)=>{
  const direct=pane(g)+' .pane__layout button[aria-label='+JSON.stringify(label)+']';
  if(await ev('!!('+q(direct)+'?.getClientRects().length)'))await click(direct);
  else{
   await click(pane(g)+' .pane__tools-trigger');
   await wait('!!'+q(pane(g)+' .pane__tools-popup'),'IMG04B tools popup');
   await ev('(()=>{const b=Array.from('+q(pane(g)+' .pane__tools-popup')+'.querySelectorAll("button")).find(b=>b.textContent.trim()==='+JSON.stringify(label)+');if(!b)throw Error("IMG04B popup action absent");b.click()})()');
  }
 };
 const focus=async g=>{await click(pane(g)+' .pane__title');await wait('window.__wsLifecycle().focusedGroupId==='+JSON.stringify(g),'IMG04B focus');};
 const tree=async(name,width)=>{
  const row='Array.from(document.querySelectorAll(".tree__name")).find(e=>e.textContent.trim()==='+JSON.stringify(name)+')';
  await wait('!!('+row+')','IMG04B file '+name);await ev(row+'.closest(".tree__row").click()');
  await wait('(()=>{const i=document.querySelector(".project-readonly-preview img");return i?.complete&&i.naturalWidth==='+width+'&&i.alt==='+JSON.stringify(name)+'})()','IMG04B decoded quick preview');
 };
 const initial=await read(),origin=initial.focusedGroupId,initialPanes=await ev('document.querySelectorAll(".pane").length'),writes=count();
 await focus(origin);await tree('fixture.png',1);
 const quickBlob=await ev(q('.project-readonly-preview img')+'.src');
 await click('.project-readonly-preview button[aria-label="返回文档"]');
 await wait('!document.querySelector(".project-readonly-preview")&&document.querySelectorAll(".pane").length==='+initialPanes,'IMG04B standalone return');
 await wait('fetch('+JSON.stringify(quickBlob)+').then(()=>false,()=>true)','IMG04B standalone Blob released');
 assert.deepEqual((await read()).tree,initial.tree);assert.deepEqual(count(),writes);log('01',{panes:initialPanes});
 const open=async(name,width,label,n)=>{
  await focus(origin);await tree(name,width);
  const before=report.previewReads.length;
  const action='Array.from(document.querySelectorAll(".project-readonly-preview header button")).find(b=>b.textContent.trim()==='+JSON.stringify(label)+')';
  await ev('(()=>{const b='+action+';if(!b||b.disabled)throw Error("IMG04B directional action missing");b.click()})()');
  await wait('!document.querySelector(".project-readonly-preview")&&document.querySelectorAll(".pane").length==='+n,'IMG04B directional split');
  const state=await read(),g=state.focusedGroupId;assert.notEqual(g,origin);
  await wait('(()=>{const i='+q(pane(g)+' .resource-pane-view img')+';return i?.complete&&i.naturalWidth==='+width+'&&i.alt==='+JSON.stringify(name)+'})()','IMG04B directional decode');
  assert.equal(state.groups[g].viewInstanceIds.length,0,'no fake or pending document clone');
  assert.equal(report.previewReads.length,before+1,'one new resource read after quick preview');
  assert.deepEqual(count(),writes);return g;
 };
 const right=await open('fixture.png',1,'向右打开',initialPanes+1);
 const down=await open('fixture.jpg',2,'向下打开',initialPanes+2);assert.notEqual(right,down);
 const layout=await read();
 function containing(node,id){return node.type==='pane'?node.groupId===id:node.children.some(n=>containing(n,id));}
 function parent(node,id){if(node.type==='pane')return null;return node.children.some(n=>n.type==='pane'&&n.groupId===id)?node:node.children.map(n=>parent(n,id)).find(Boolean)??null;}
 assert.equal(parent(layout.tree.root,right)?.orientation,'horizontal');
 assert.equal(parent(layout.tree.root,down)?.orientation,'vertical');
 assert.ok(containing(layout.tree.root,origin));assert.deepEqual(layout.viewInstances,initial.viewInstances);assert.deepEqual(layout.tabs,initial.tabs);log('02',{right,down});
 const image=g=>q(pane(g)+' .resource-pane-view img');
 await focus(down);await click(pane(down)+' .ws-image-viewer__tools button[aria-label="放大"]');
 const zoom=g=>ev(q(pane(g)+' [data-image-zoom]')+'?.dataset.imageZoom');
 assert.equal(await zoom(down),'1.25');assert.equal(await zoom(right),'fit');
 const blobs=[await ev(image(right)+'.src'),await ev(image(down)+'.src')],reads=report.previewReads.length;
 const visible=()=>ev('Array.from(document.querySelectorAll(".pane")).filter(p=>p.getClientRects().length&&p.clientWidth>0&&p.clientHeight>0).map(p=>p.dataset.groupId)');
 await action(down,'临时最大化');await wait('document.querySelectorAll(".ws-split[data-presentation=maximized]").length>0&&Array.from(document.querySelectorAll(".pane")).filter(p=>p.getClientRects().length&&p.clientWidth>0&&p.clientHeight>0).length===1','IMG04B maximized');
 assert.deepEqual(await visible(),[down]);assert.equal(await ev('document.querySelectorAll(".pane").length'),initialPanes+2,'all panes remain mounted');
 assert.deepEqual((await read()).tree,layout.tree);assert.deepEqual(await ev('['+image(right)+'.src,'+image(down)+'.src]'),blobs);assert.equal(await zoom(down),'1.25');log('03');
 await action(down,'恢复多窗口');await wait('!document.querySelector(".ws-split[data-presentation=maximized]")&&Array.from(document.querySelectorAll(".pane")).filter(p=>p.getClientRects().length&&p.clientWidth>0&&p.clientHeight>0).length==='+ (initialPanes+2),'IMG04B restored');
 assert.deepEqual((await read()).tree,layout.tree);assert.deepEqual(await ev('['+image(right)+'.src,'+image(down)+'.src]'),blobs);
 assert.equal(await zoom(down),'1.25');assert.equal(await zoom(right),'fit');assert.equal(report.previewReads.length,reads);
 assert.deepEqual((await read()).tabs,initial.tabs);assert.deepEqual((await read()).viewInstances,initial.viewInstances);assert.deepEqual(count(),writes);log('04');
 for(const [g,name,url] of [[right,'fixture.png',blobs[0]],[down,'fixture.jpg',blobs[1]]]){
  await click(pane(g)+' button[aria-label='+JSON.stringify('关闭资源视图 '+name)+']');
  await wait('fetch('+JSON.stringify(url)+').then(()=>false,()=>true)','IMG04B close Blob');
 }
 assert.deepEqual(count(),writes);assert.deepEqual((await read()).report.problems,[]);log('05',{implicitSaves:0,binaryDocumentOpens:0});
 console.log('IMG04B directional open and pane presentation PASS');
}
