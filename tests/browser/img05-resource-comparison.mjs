// IMG-VIEW-05: real project images, actual read-only Host requests, public UI only.
import assert from 'node:assert/strict';
export async function verifyResourceComparison({ev,wait,report,responses,finished}){
 const read=()=>ev('window.__wsLifecycle()'),q=s=>'document.querySelector('+JSON.stringify(s)+')';
 const root='.resource-compare',pane=g=>'.pane[data-group-id='+JSON.stringify(g)+']';
 const click=async s=>ev('(()=>{const b='+q(s)+';if(!b||b.disabled)throw Error("IMG05B control unavailable");b.focus();b.click()})()');
 const named=async label=>ev('(()=>{const b=Array.from('+q(root)+'.querySelectorAll("button")).find(b=>b.textContent.trim()==='+JSON.stringify(label)+');if(!b||b.disabled)throw Error("IMG05B action unavailable");b.click()})()');
 const log=(id,details={})=>{const item={id:'IMG05B-'+id,ok:true,...details};report.cases.push(item);console.log(JSON.stringify(item));};
 const count=()=>({opens:report.opens,edits:report.edits.length,saves:report.saves});
 const initial=await read(),origin=initial.focusedGroupId,initialCount=await ev('document.querySelectorAll(".pane").length'),writes=count();
 const names=['fixture.png','fixture.jpg','fixture.webp','fixture-copy.png'],widths=[1,2,2,1];
 async function select(selection){
  await click(pane(origin)+' .pane__title');
  await wait('window.__wsLifecycle().focusedGroupId==='+JSON.stringify(origin),'IMG05B origin focused');
  await named('多图对比');
  for(const name of selection){
   const input=root+' input[aria-label='+JSON.stringify('选择对比 '+name)+']';
   await wait('!!'+q(input),'IMG05B loaded candidate '+name);await click(input);
   assert.equal(await ev(q(input)+'.checked'),true);
  }
 }
 async function collapse(g){
  const direct=pane(g)+' .pane__layout button[aria-label="收起窗格"]';
  if(await ev('!!'+q(direct)+'?.getClientRects().length'))await click(direct);
  else{
   await click(pane(g)+' .pane__tools-trigger');
   await wait('!!'+q(pane(g)+' .pane__tools-popup'),'IMG05B tools');
   await ev('(()=>{const b=Array.from('+q(pane(g)+' .pane__tools-popup')+'.querySelectorAll("button")).find(b=>b.textContent.trim()==="收起窗格");if(!b)throw Error("IMG05B collapse missing");b.click()})()');
  }
  await wait('!'+q(pane(g)),'IMG05B comparison pane collapsed');
 }
 const parent=(node,g)=>node.type==='pane'?null:node.children.some(c=>c.type==='pane'&&c.groupId===g)?node:node.children.map(c=>parent(c,g)).find(Boolean)??null;
 for(const n of [2,3,4]){
  await select(names.slice(0,n));
  const before=report.previewReads.length;
  await named('对比 '+n+' 张');
  await wait('document.querySelectorAll(".resource-pane-view img").length==='+n+'&&Array.from(document.querySelectorAll(".resource-pane-view img")).every(i=>i.complete&&i.naturalWidth>0)','IMG05B decoded comparison '+n);
  const result=await read();
  const groups=await ev('Array.from(document.querySelectorAll(".resource-pane-view img")).map(i=>({name:i.alt,width:i.naturalWidth,group:i.closest(".pane").dataset.groupId,blob:i.src}))');
  const ordered=names.slice(0,n).map((name,i)=>{const item=groups.find(g=>g.name===name);assert.ok(item);assert.equal(item.width,widths[i]);assert.ok(item.blob.startsWith('blob:'));return item;});
  assert.equal(await ev('document.querySelectorAll(".pane").length'),initialCount+n);
  assert.deepEqual(result.tabs,initial.tabs);assert.deepEqual(result.viewInstances,initial.viewInstances);
  for(const g of ordered)assert.equal(result.groups[g.group].viewInstanceIds.length,0);
  if(n===2){assert.equal(parent(result.tree.root,ordered[0].group)?.orientation,'horizontal');assert.equal(parent(result.tree.root,ordered[0].group)?.nodeId,parent(result.tree.root,ordered[1].group)?.nodeId);}
  if(n===3){assert.equal(parent(result.tree.root,ordered[1].group)?.orientation,'vertical');assert.equal(parent(result.tree.root,ordered[1].group)?.nodeId,parent(result.tree.root,ordered[2].group)?.nodeId);}
  if(n===4){assert.equal(parent(result.tree.root,ordered[0].group)?.orientation,'vertical');assert.equal(parent(result.tree.root,ordered[1].group)?.orientation,'vertical');assert.equal(parent(result.tree.root,ordered[0].group)?.nodeId,parent(result.tree.root,ordered[2].group)?.nodeId);assert.equal(parent(result.tree.root,ordered[1].group)?.nodeId,parent(result.tree.root,ordered[3].group)?.nodeId);}
  const req=report.previewReads.slice(before);assert.equal(req.length,n,'one real read per resource, no standalone preview');
  for(const r of req){assert.equal(r.projectId,'project-a');assert.ok(names.slice(0,n).includes(r.path));assert.equal(responses.get(r.id),200);assert.ok(finished.has(r.id));}
  assert.deepEqual(count(),writes);log('0'+(n-1),{images:n,reads:req.length});
  for(const g of ordered){
   await click(pane(g.group)+' button[aria-label='+JSON.stringify('关闭资源视图 '+g.name)+']');
   await wait('fetch('+JSON.stringify(g.blob)+').then(()=>false,()=>true)','IMG05B Blob released');await collapse(g.group);
  }
  await wait('document.querySelectorAll(".pane").length==='+initialCount,'IMG05B original panes restored');
  assert.deepEqual((await read()).tree,initial.tree);assert.deepEqual(count(),writes);
 }
 await select(['fixture.png','invalid.png']);const before=report.previewReads.length;
 await named('对比 2 张');
 await wait('Array.from(document.querySelectorAll(".resource-compare [role=alert]")).some(p=>p.textContent.includes("预检失败"))','IMG05B invalid file failure');
 assert.ok(report.previewReads.slice(before).some(r=>r.path==='invalid.png'),'actual invalid resource was read');
 assert.deepEqual((await read()).tree,initial.tree);assert.equal(await ev('document.querySelectorAll("[data-resource-tab]").length'),0);
 assert.deepEqual((await read()).tabs,initial.tabs);assert.deepEqual(count(),writes);log('04',{rollback:true});
 await named('清空');await named('多图对比');
 assert.deepEqual((await read()).report.problems,[]);log('05',{implicitSaves:0,binaryDocumentOpens:0});
 console.log('IMG05B comparison layouts and preflight rollback PASS');
}
