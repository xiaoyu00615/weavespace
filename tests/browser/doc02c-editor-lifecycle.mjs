// DOC02C-4B: real close/reopen, explicit save, and the native beforeinput listener.
// Dispatching an InputEvent below exercises the real listener, not OS edit menu delivery.
import assert from 'node:assert/strict';

export async function verifyEditorLifecycle({ev,wait,send,chord,report,responses,finished,expected,normalized}){
 const read=()=>ev('window.__wsLifecycle()');
 const pane=g=>'Array.from(document.querySelectorAll(".pane")).find(p=>p.dataset.groupId==='+JSON.stringify(g)+')';
 const editor=g=>pane(g)+'?.querySelector(".editor__area")';
 const focus=async(g,at)=>{await ev('(()=>{const e='+editor(g)+';e.focus();e.setSelectionRange('+at+','+at+');})()');await wait('window.__wsLifecycle().focusedGroupId==='+JSON.stringify(g),'focused '+g);};
 const open=async(name)=>{await ev('Array.from(document.querySelectorAll(".tree__name")).find(e=>e.textContent.trim()==='+JSON.stringify(name)+').closest(".tree__row").click()');};
 const close=async(g,id)=>{await ev('Array.from('+pane(g)+'.querySelectorAll(".gtab")).find(t=>t.dataset.docId==='+JSON.stringify(id)+').querySelector(".gtab__close").click()');};
 const bound=(g,id)=>'(()=>{const s=window.__wsLifecycle();return Object.values(s.viewInstances).some(v=>v.docId==='+JSON.stringify(id)+'&&v.groupId==='+JSON.stringify(g)+'&&!!v.hostViewId)})()';
 const raw=id=>'window.__wsLifecycle().tabs.find(t=>t.docId==='+JSON.stringify(id)+')?.buffer';
 const log=(id,details={})=>{report.cases.push({id,ok:true,...details});console.log(JSON.stringify(report.cases.at(-1)));};
 const delay=ms=>new Promise(r=>setTimeout(r,ms));
 const edit=async(id,g,doc,text,operation)=>{
  const start=report.edits.length,saves=report.saves;
  await operation();await wait(raw(doc)+'==='+JSON.stringify(text),id+' authoritative buffer');
  await wait(editor(g)+'?.value==='+JSON.stringify(text.replace(/\r\n?/g,'\n')),id+' DOM buffer');
  for(let i=0;i<100&&!report.edits.slice(start).some(e=>finished.has(e.id));i++)await delay(100);
  const edits=report.edits.slice(start);assert.equal(edits.length,1,id+' exactly one edit');
  assert.equal(edits[0].buffer,text);assert.equal(responses.get(edits[0].id),200);assert.ok(finished.has(edits[0].id));
  const res=await send('Network.getResponseBody',{requestId:edits[0].id});
  assert.equal(JSON.parse(res.base64Encoded?Buffer.from(res.body,'base64').toString('utf8'):res.body).status,'APPLIED');
  assert.equal(report.saves,saves,id+' no implicit save');log(id,{group:g,buffer:text});
 };
 const quiet=async(id,doc,text,operation)=>{
  const edits=report.edits.length,saves=report.saves;
  await operation();await delay(350);
  assert.equal(await ev(raw(doc)),text,id+' buffer unchanged');
  assert.equal(report.edits.length,edits,id+' no edit request');
  assert.equal(report.saves,saves,id+' no save request');log(id);
 };
 const state=await read(),left=state.focusedGroupId,doc=state.tabs.find(t=>t.buffer===expected),note=state.tabs.find(t=>t.buffer==='# A / notes\n');
 assert.ok(doc&&note);const sibling=Object.values(state.viewInstances).find(v=>v.docId===doc.docId&&v.groupId!==left);
 assert.ok(sibling?.hostViewId);const right=sibling.groupId;
 await close(right,doc.docId);
 await wait('!window.__wsLifecycle().viewInstances['+JSON.stringify(sibling.viewInstanceId)+']','sibling closed');
 const afterClose=await read();assert.equal(afterClose.tabs.find(t=>t.docId===doc.docId).buffer,expected);
 assert.equal(afterClose.tabs.find(t=>t.docId===doc.docId).dirty,true);
 assert.equal(Object.values(afterClose.viewInstances).filter(v=>v.docId===doc.docId).length,1);
 assert.equal(report.saves,0);log('C03-CLOSE-SIBLING',{retiredView:sibling.hostViewId});
 // The redo retained by the remaining document must still work in a newly bound sibling.
 await focus(right,note.buffer.length);await open('README.md');
 await wait(bound(right,doc.docId),'new sibling bound');
 await wait(editor(right)+'?.value==='+JSON.stringify(normalized+'!'),'sibling reopened');
 const rebound=Object.values((await read()).viewInstances).find(v=>v.docId===doc.docId&&v.groupId===right);
 assert.ok(rebound?.hostViewId&&rebound.hostViewId!==sibling.hostViewId);
 const replacement='ONE'+expected.slice(5);
 await focus(right,0);
 await edit('C03-REBIND-REDO',right,doc.docId,replacement,()=>chord('y',2));
 // Dispatch only a cancelable history gesture: no mock value change, no fake
 // edit acknowledgement. Production listener must consume it and submit once.
 const gesture=async(type,cancelable)=>ev('(()=>{const e='+editor(right)+';const event=new InputEvent("beforeinput",{inputType:'+JSON.stringify(type)+',bubbles:true,cancelable:'+cancelable+'});const accepted=e.dispatchEvent(event);return {prevented:event.defaultPrevented,accepted};})()');
 await edit('C05-BEFOREINPUT-UNDO',right,doc.docId,expected,async()=>assert.deepEqual(await gesture('historyUndo',true),{prevented:true,accepted:false}));
 await quiet('C05-NONCANCELABLE-NO-DOUBLE',doc.docId,expected,async()=>assert.deepEqual(await gesture('historyRedo',false),{prevented:false,accepted:true}));
 // Inject actual textarea mutation through native setter; not OS menu delivery.
 await quiet('DOC08A1-NONCANCELABLE-MUTATION',doc.docId,expected,async()=>{
  assert.deepEqual(await gesture('historyRedo',false),{prevented:false,accepted:true});
  const changed=await ev('(()=>{const e='+editor(right)+';Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(e,"STALE NATIVE HISTORY");const changed=e.value==="STALE NATIVE HISTORY";e.dispatchEvent(new InputEvent("input",{inputType:"historyRedo",bubbles:true,cancelable:false}));return changed;})()');
  assert.equal(changed,true);
  await wait(editor(right)+'?.value==='+JSON.stringify(expected.replace(/\r\n?/g,'\n')),'authoritative DOM restored');
 });
 // Pending beforeinput from a pane cannot survive blur/focus ABA, even
 // when the same document and same bytes are visible after the switch.
 await quiet('DOC08A2-PANE-ABA',doc.docId,expected,async()=>{
  assert.deepEqual(await gesture('insertText',true),{prevented:false,accepted:true});
  await focus(left,0);await focus(right,0);
  const changed=await ev('(()=>{const e='+editor(right)+';Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,"value").set.call(e,"STALE PANE INPUT");const changed=e.value==="STALE PANE INPUT";e.dispatchEvent(new InputEvent("input",{inputType:"insertText",bubbles:true}));return changed;})()');
  assert.equal(changed,true);await wait(editor(right)+'?.value==='+JSON.stringify(expected.replace(/\r\n?/g,'\n')),'rejected stale pane DOM restored');
 });
 await edit('C05-BEFOREINPUT-REDO',right,doc.docId,replacement,async()=>assert.deepEqual(await gesture('historyRedo',true),{prevented:true,accepted:false}));
 // Explicit save of notes whose text was already restored by undo; this allows
 // a genuine full close without discarding user data or simulating Host writes.
 await ev('Array.from('+pane(right)+'.querySelectorAll(".gtab")).find(t=>t.dataset.docId==='+JSON.stringify(note.docId)+').querySelector("[role=tab]").click()');
 await wait(editor(right)+'?.value==='+JSON.stringify(note.buffer),'notes active');
 await wait('window.__wsLifecycle().writeReadiness.ready===true','write gate ready');
 await focus(right,note.buffer.length);
 assert.equal(report.saves,0);await chord('s',2);
 await wait('window.__wsLifecycle().tabs.find(t=>t.docId==='+JSON.stringify(note.docId)+')?.dirty===false','explicit save committed');
 assert.equal(report.saves,1,'one explicit save only');
 log('C07-EXPLICIT-SAVE',{saves:report.saves});
 const old=Object.values((await read()).viewInstances).find(v=>v.docId===note.docId);
 assert.ok(old?.hostViewId);
 await close(right,note.docId);
 await wait('!window.__wsLifecycle().tabs.some(t=>t.docId==='+JSON.stringify(note.docId)+')','last view and record closed');
 await open('notes.md');await wait(bound(right,note.docId),'reopened notes bound');
 await wait(editor(right)+'?.value==='+JSON.stringify(note.buffer),'reopened clean notes');
 const fresh=Object.values((await read()).viewInstances).find(v=>v.docId===note.docId);
 assert.ok(fresh?.hostViewId&&fresh.hostViewId!==old.hostViewId);
 await focus(right,note.buffer.length);
 await quiet('C03-REOPEN-NO-OLD-REDO',note.docId,note.buffer,()=>chord('y',2));
 await edit('C03-REOPEN-NEW-EDIT',right,note.docId,note.buffer+'R',()=>send('Input.insertText',{text:'R'}));
 await edit('C03-REOPEN-NEW-UNDO',right,note.docId,note.buffer,()=>chord('z',2));
 const final=await read();assert.equal(final.tabs.find(t=>t.docId===doc.docId).buffer,replacement);
 assert.deepEqual(final.report.problems,[]);assert.equal(report.saves,1);
 console.log('DOC02C lifecycle PASS');
}
