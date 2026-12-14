// IMG-VIEW-06: real image decoding and actual Chrome pointer events, no write hooks.
import assert from 'node:assert/strict';
export async function verifyImagePresentation({ev,wait,send,report,responses,finished}){
 const q=s=>'document.querySelector('+JSON.stringify(s)+')',read=()=>ev('window.__wsLifecycle()');
 const root='.resource-compare',pane=g=>'.pane[data-group-id='+JSON.stringify(g)+']';
 const click=async s=>ev('(()=>{const b='+q(s)+';if(!b||b.disabled)throw Error("IMG06B control missing");b.focus();b.click()})()');
 const named=async label=>ev('(()=>{const b=Array.from('+q(root)+'.querySelectorAll("button")).find(b=>b.textContent.trim()==='+JSON.stringify(label)+');if(!b||b.disabled)throw Error("IMG06B action missing");b.click()})()');
 const log=(id,details={})=>{const item={id:'IMG06B-'+id,ok:true,...details};report.cases.push(item);console.log(JSON.stringify(item));};
 const count=()=>({opens:report.opens,edits:report.edits.length,saves:report.saves});
 const initial=await read(),writes=count(),before=report.previewReads.length;
 await named('多图对比');
 const names=['compare-wide.png','compare-large.png'];
 for(const name of names)await click(root+' input[aria-label='+JSON.stringify('选择对比 '+name)+']');
 await named('对比 2 张');
 await wait('document.querySelectorAll(".resource-pane-view img").length===2&&Array.from(document.querySelectorAll(".resource-pane-view img")).every(i=>i.complete&&i.naturalWidth>0)','IMG06B two images decoded');
 const groups=await ev('Array.from(document.querySelectorAll(".resource-pane-view img")).map(i=>({name:i.alt,width:i.naturalWidth,height:i.naturalHeight,group:i.closest(".pane").dataset.groupId,blob:i.src}))');
 const [a,b]=names.map(name=>{const g=groups.find(g=>g.name===name);assert.ok(g);return g;});
 assert.deepEqual([a.width,a.height,b.width,b.height],[1600,1200,2400,1600]);
 const req=report.previewReads.slice(before);assert.equal(req.length,2);
 for(const r of req){assert.equal(r.projectId,'project-a');assert.ok(names.includes(r.path));assert.equal(responses.get(r.id),200);assert.ok(finished.has(r.id));}
 const tool=(g,label)=>pane(g.group)+' .ws-image-viewer__tools button[aria-label='+JSON.stringify(label)+']';
 const viewport=g=>q(pane(g.group)+' .ws-image-viewer__viewport');
 const zoom=g=>q(pane(g.group)+' [data-image-zoom]')+'?.dataset.imageZoom';
 const linked=g=>q(tool(g,'联动查看'))+'?.getAttribute("aria-pressed")';
 const panExpr=g=>'(()=>{const v='+viewport(g)+';return {x:v.scrollLeft/Math.max(1,v.scrollWidth-v.clientWidth),y:v.scrollTop/Math.max(1,v.scrollHeight-v.clientHeight),left:v.scrollLeft,top:v.scrollTop,maxX:v.scrollWidth-v.clientWidth,maxY:v.scrollHeight-v.clientHeight}})()';
 const pan=g=>ev(panExpr(g));
 const drag=async g=>{
  const rect=await ev('(()=>{const v='+viewport(g)+',r=v.getBoundingClientRect();return {x:r.left+v.clientWidth/2,y:r.top+v.clientHeight/2,w:v.clientWidth,h:v.clientHeight}})()');
  assert.ok(rect.w>15&&rect.h>15,'viewport has usable area');
  const x=Math.round(rect.x),y=Math.round(rect.y),dx=Math.max(4,Math.min(48,Math.floor(rect.w/5))),dy=Math.max(4,Math.min(38,Math.floor(rect.h/5)));
  assert.equal(await ev('document.elementFromPoint('+x+','+y+')?.closest(".ws-image-viewer__viewport")==='+viewport(g)),true,'real pointer reaches image viewport');
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y});
  await send('Input.dispatchMouseEvent',{type:'mousePressed',x,y,button:'left',buttons:1,clickCount:1});
  await send('Input.dispatchMouseEvent',{type:'mouseMoved',x:x-dx,y:y-dy,button:'left',buttons:1});
  await send('Input.dispatchMouseEvent',{type:'mouseReleased',x:x-dx,y:y-dy,button:'left',buttons:0,clickCount:1});
 };
 assert.equal(await ev(linked(a)),'false');assert.equal(await ev(linked(b)),'false');
 await click(tool(a,'100%'));await wait(zoom(a)+'==="1"','IMG06B actual size');
 assert.equal(await ev(zoom(b)),'fit');
 await click(tool(b,'100%'));await wait(panExpr(a)+'.maxX>100&&'+panExpr(b)+'.maxX>100&&'+panExpr(a)+'.maxY>100&&'+panExpr(b)+'.maxY>100','IMG06B overflowing images');
 const start=await pan(a),independent=await pan(b);
 await drag(a);await wait(panExpr(a)+'.left>'+start.left,'IMG06B independent drag');
 assert.deepEqual(await pan(b),independent);log('01');
 await click(tool(a,'联动查看'));await click(tool(b,'联动查看'));
 await wait(linked(a)+'==="true"&&'+linked(b)+'==="true"','IMG06B both opted in');
 assert.equal(await ev(zoom(a)),'1');assert.equal(await ev(zoom(b)),'1');assert.deepEqual(await pan(b),independent);
 await click(tool(a,'放大'));await wait(zoom(a)+'==="1.25"&&'+zoom(b)+'==="1.25"','IMG06B linked zoom');log('02');
 const beforeDrag=await pan(a);await drag(a);
 await wait(panExpr(a)+'.left>'+beforeDrag.left+'&&Math.abs('+panExpr(a)+'.x-'+panExpr(b)+'.x)<.005&&Math.abs('+panExpr(a)+'.y-'+panExpr(b)+'.y)<.005','IMG06B relative drag synchronized');
 const pa=await pan(a),pb=await pan(b);assert.notEqual(pa.maxX,pb.maxX);assert.notEqual(pa.left,pb.left);log('03',{relativeX:pa.x,relativeY:pa.y});
 await click(tool(b,'联动查看'));await wait(linked(b)+'==="false"','IMG06B unlink');
 const detached=await pan(b);
 await click(tool(a,'放大'));await wait(zoom(a)+'==="1.5625"','IMG06B local zoom after unlink');
 assert.equal(await ev(zoom(b)),'1.25');assert.deepEqual(await pan(b),detached);log('04');
 await click(tool(a,'适应窗口'));await wait(zoom(a)+'==="fit"','IMG06B fit');assert.equal(await ev(zoom(b)),'1.25');
 assert.deepEqual((await read()).tabs,initial.tabs);assert.deepEqual((await read()).viewInstances,initial.viewInstances);
 assert.equal(report.previewReads.length,before+2);
 for(const g of [a,b]){
  await click(pane(g.group)+' button[aria-label='+JSON.stringify('关闭资源视图 '+g.name)+']');
  await wait('fetch('+JSON.stringify(g.blob)+').then(()=>false,()=>true)','IMG06B closed Blob revoked');
 }
 assert.deepEqual(count(),writes);assert.deepEqual((await read()).report.problems,[]);log('05',{implicitSaves:0,binaryDocumentOpens:0});
 console.log('IMG06B independent and linked image presentation PASS');
}
