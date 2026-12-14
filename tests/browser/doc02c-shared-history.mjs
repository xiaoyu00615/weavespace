// DOC02C-4A: real split panes, authoritative lifecycle readback and history.
import assert from 'node:assert/strict';

export async function verifySharedEditorHistory({ev,wait,send,chord,report,responses,finished,initial,expected,normalized}){
 const read=()=>ev('window.__wsLifecycle()');
 const view=(group)=>'Array.from(document.querySelectorAll(".pane")).find(p=>p.dataset.groupId==='+JSON.stringify(group)+')';
 const editor=group=>view(group)+'?.querySelector(".editor__area")';
 const focus=async(group,start,end=start,direction='none')=>{
  await ev('(()=>{const e='+editor(group)+';e.focus();e.setSelectionRange('+start+','+end+','+JSON.stringify(direction)+');})()');
  await wait('window.__wsLifecycle().focusedGroupId==='+JSON.stringify(group),'focused '+group);
 };
 const check=async(id,group,raw,dom,range,operation)=>{
  const start=report.edits.length;
  await operation();
  await wait(editor(group)+'?.value==='+JSON.stringify(dom),id+' editor value');
  for(let i=0;i<100&&!report.edits.slice(start).some(e=>finished.has(e.id));i++)await new Promise(r=>setTimeout(r,100));
  const edits=report.edits.slice(start);
  assert.equal(edits.length,1,id+' exactly one edit request');
  assert.equal(responses.get(edits[0].id),200,id+' HTTP response');
  assert.ok(finished.has(edits[0].id),id+' complete response');
  const response=await send('Network.getResponseBody',{requestId:edits[0].id});
  const body=JSON.parse(response.base64Encoded?Buffer.from(response.body,'base64').toString('utf8'):response.body);
  assert.equal(body.status,'APPLIED',id+' Host semantic acceptance');
  assert.equal(edits[0].buffer,raw,id+' exact authoritative request');
  const caret=await ev('(()=>{const e='+editor(group)+';return [e.selectionStart,e.selectionEnd,e.selectionDirection,document.activeElement===e]})()');
  // The platform can canonicalize 'none' to 'forward' for a collapsed
  // selection. Measure an independent native textarea on the same browser,
  // rather than hardcoding a platform direction or relaxing actual endpoints.
  const nativeDirection=range[0]===range[1]&&range[2]==='none'
   ?await ev("(()=>{const e=document.createElement('textarea');e.value='x';e.setSelectionRange(0,0,'none');return e.selectionDirection})()")
   :range[2];
  const expectedCaret=[range[0],range[1],nativeDirection,true];
  const observation={id,ok:false,group,caret,expectedCaret,requestedDirection:range[2],buffer:raw,hostStatus:body.status};
  report.cases.push(observation);
  console.log(JSON.stringify(observation));
  if(range[0]===range[1]&&range[2]==='none')assert.ok(nativeDirection==='none'||nativeDirection==='forward',id+' platform collapsed direction');
  assert.deepEqual(caret,expectedCaret,id+' invoking pane selection/focus');
  assert.equal(report.saves,0,id+' no implicit save');
  observation.ok=true;
  console.log(JSON.stringify(observation));
 };
 const initialState=await read(),left=initialState.focusedGroupId,doc=initialState.tabs.find(t=>t.buffer===expected);
 assert.ok(doc,'original dirty document');
 await ev('(()=>{const p='+view(left)+';const b=Array.from(p.querySelectorAll("button")).find(b=>b.getAttribute("aria-label")==="向右分屏"&&b.getClientRects().length);if(b){b.click();return true;}const menu=p.querySelector(".pane__tools-trigger");if(!menu)return false;menu.click();return false;})()');
 // Responsive narrow panes may use the overflow menu instead of direct button.
 if(await ev('document.querySelectorAll(".pane").length===1')){
  await wait('!!('+view(left)+'?.querySelector(".pane__tools-popup"))','split overflow menu');
  await ev('Array.from('+view(left)+'.querySelectorAll(".pane__tools-popup button")).find(b=>b.textContent.trim()==="向右分屏").click()');
 }
 await wait('(()=>{const s=window.__wsLifecycle();return document.querySelectorAll(".pane .editor__area").length===2&&Object.values(s.viewInstances).filter(v=>v.docId==='+JSON.stringify(doc.docId)+'&&v.hostViewId!==null).length===2&&!document.querySelector(".pane__binding")})()','two real bound views');
 const split=await read(),right=Object.values(split.viewInstances).find(v=>v.docId===doc.docId&&v.groupId!==left).groupId;
 assert.ok(right&&right!==left);
 const views=Object.values(split.viewInstances).filter(v=>v.docId===doc.docId);
 assert.equal(views.length,2);assert.equal(new Set(views.map(v=>v.hostViewId)).size,2);
 assert.equal(split.tabs.filter(t=>t.docId===doc.docId).length,1);
 assert.equal(split.tabs.find(t=>t.docId===doc.docId).buffer,expected);
 assert.equal(split.tabs.find(t=>t.docId===doc.docId).dirty,true);
 report.cases.push({id:'C02-SPLIT-BOUND',ok:true,groups:[left,right],distinctHostViews:true});
 console.log(JSON.stringify(report.cases.at(-1)));
 await focus(right,0);
 await check('C02-RIGHT-UNDO',right,initial,normalized,[normalized.length,normalized.length,'none'],()=>chord('z',2));
 assert.equal(await ev(editor(left)+'?.value'),normalized);
 await focus(left,0);
 await check('C02-LEFT-REDO',left,expected,normalized+'!',[normalized.length+1,normalized.length+1,'none'],()=>chord('y',2));
 assert.equal(await ev(editor(right)+'?.value'),normalized+'!');
 // Replacement of a noncollapsed backward selection; undo must restore
 // both boundaries, not simply move the caret to the end of the buffer.
 const replacement='ONE'+expected.slice(5),replacementDOM='ONE'+(normalized+'!').slice(5);
 await focus(left,0,5,'backward');
 await check('C04-RANGE-REPLACE',left,replacement,replacementDOM,[3,3,'none'],()=>send('Input.insertText',{text:'ONE'}));
 await focus(right,0);
 await check('C02-RANGE-UNDO',right,expected,normalized+'!',[0,5,'backward'],()=>chord('z',2));
 assert.equal(await ev(editor(left)+'?.value'),normalized+'!');
 // Switch the same pane through preview, then use history in the new
 // textarea instance; the sibling's shared document must remain intact.
 await ev(view(right)+'.querySelector(".pane__mode[aria-pressed=false]").click()');
 await wait('!('+editor(right)+')','preview has no editor');
 assert.equal(await ev(editor(left)+'?.value'),normalized+'!');
 await ev(view(right)+'.querySelector(".pane__mode[aria-pressed=false]").click()');
 await wait(editor(right)+'?.value==='+JSON.stringify(normalized+'!'),'editor restored');
 await focus(right,0);
 await check('C03-PREVIEW-REDO',right,replacement,replacementDOM,[3,3,'none'],()=>chord('y',2));
 // Independent file in the right pane. Left retains README's raw buffer.
 await ev('Array.from(document.querySelectorAll(".tree__name")).find(e=>e.textContent.trim()==="notes.md").closest(".tree__row").click()');
 const notes='# A / notes\n';
 await wait(editor(right)+'?.value==='+JSON.stringify(notes),'notes opened in focused pane');
 const beforeNotes=await read(),note=beforeNotes.tabs.find(t=>t.buffer===notes);
 assert.ok(note&&note.docId!==doc.docId);assert.equal(beforeNotes.tabs.find(t=>t.docId===doc.docId).buffer,replacement);
 await focus(right,notes.length);
 await check('C02-NOTES-EDIT',right,notes+'N',notes+'N',[notes.length+1,notes.length+1,'none'],()=>send('Input.insertText',{text:'N'}));
 await check('C02-NOTES-UNDO',right,notes,notes,[notes.length,notes.length,'none'],()=>chord('z',2));
 assert.equal(await ev(editor(left)+'?.value'),replacementDOM);
 await focus(left,0);
 await check('C02-README-ISOLATED-UNDO',left,expected,normalized+'!',[0,5,'backward'],()=>chord('z',2));
 assert.equal(await ev(editor(right)+'?.value'),notes);
 const final=await read();
 assert.equal(final.tabs.find(t=>t.docId===doc.docId).buffer,expected);
 assert.equal(final.tabs.find(t=>t.docId===note.docId).buffer,notes);
 assert.deepEqual(final.report.problems,[]);
 console.log('DOC02C shared panes PASS');
}
