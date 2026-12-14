// Actual bundled Markdown contribution, no fixture plugin or write hook.
import assert from 'node:assert/strict';
export async function verifyDocumentTools({ev,wait,send,chord,report,responses,finished}){
 const state=await ev('window.__wsLifecycle()'),group=state.focusedGroupId,notes='# A / notes\n',note=state.tabs.find(t=>t.buffer===notes);
 assert.ok(note);
 const editor='Array.from(document.querySelectorAll(".pane")).find(p=>p.dataset.groupId==='+JSON.stringify(group)+')?.querySelector(".editor__area")';
 const focus=async()=>{await ev('(()=>{const e='+editor+';e.focus();e.setSelectionRange(6,11,"backward");})()');};
 const log=(id,details={})=>{report.cases.push({id,ok:true,...details});console.log(JSON.stringify(report.cases.at(-1)));};
 const click=async(selector)=>{await ev('(()=>{const b=document.querySelector('+JSON.stringify(selector)+');if(!b||b.disabled)throw Error("button not available");b.focus();b.click();})()');};
 const edit=async(id,raw,range,operation)=>{
  const start=report.edits.length,saves=report.saves;
  await operation();
  await wait(editor+'?.value==='+JSON.stringify(raw),id+' editor text');
  for(let i=0;i<100&&!report.edits.slice(start).some(e=>finished.has(e.id));i++)await new Promise(r=>setTimeout(r,100));
  const requests=report.edits.slice(start);
  assert.equal(requests.length,1,id+' exactly one request');assert.equal(requests[0].buffer,raw);assert.equal(responses.get(requests[0].id),200);assert.ok(finished.has(requests[0].id));
  const result=await send('Network.getResponseBody',{requestId:requests[0].id});
  assert.equal(JSON.parse(result.base64Encoded?Buffer.from(result.body,'base64').toString('utf8'):result.body).status,'APPLIED');
  assert.deepEqual(await ev('(()=>{const e='+editor+';return [e.selectionStart,e.selectionEnd,e.selectionDirection,document.activeElement===e]})()'),[...range,true],id+' selection and focus');
  assert.equal(report.saves,saves,id+' no save');
  log(id,{buffer:raw,range});
 };
 await wait('document.querySelectorAll(".ws-doc-tools").length===1&&!!document.querySelector(".ws-doc-tools__slot[aria-label=加粗]:enabled")','one visible Markdown toolbar');
 assert.ok(await ev('(()=>{const m=document.querySelector(".main"),c=document.querySelector(".ws-dock-workspace");return m.getBoundingClientRect().bottom>=c.getBoundingClientRect().bottom-1&&c.getBoundingClientRect().height>100})()'),'editor stays within main viewport');
 await focus();
 await click('.ws-doc-tools__menus [data-doc-menu="weavespace.markdown:format"]');
 await edit('DOC03B2-MENU-BOLD','# A / **notes**\n',[8,13,'backward'],()=>click('.ws-doc-tools__panel button[aria-label="加粗"]'));
 await edit('DOC03B2-FORMAT-UNDO',notes,[6,11,'backward'],()=>chord('z',2));
 await edit('DOC03B2-KEY-ITALIC','# A / *notes*\n',[7,12,'backward'],()=>chord('i',2));
 await edit('DOC03B2-KEY-TOGGLE',notes,[6,11,'backward'],()=>chord('i',2));
 await edit('DOC03B2-TOOLBAR-BOLD','# A / **notes**\n',[8,13,'backward'],()=>click('.ws-doc-tools__slot[aria-label="加粗"]'));
 await edit('DOC03B2-TOOLBAR-TOGGLE',notes,[6,11,'backward'],()=>click('.ws-doc-tools__slot[aria-label="加粗"]'));
 await click('.ws-doc-tools__collapse');await wait('!document.querySelector(".ws-doc-tools__bar")','collapsed toolbar');
 await click('.ws-doc-tools__collapse');await wait('!!document.querySelector(".ws-doc-tools__slot[aria-label=加粗]")','expanded toolbar');
 log('DOC03B2-COLLAPSE');
 await click('.ws-doc-tools__menus [data-doc-menu="weavespace.markdown:format"]');
 await send('Input.dispatchKeyEvent',{type:'rawKeyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
 await send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
 await wait('!document.querySelector(".ws-doc-tools__panel")','Escape closes menu');
 assert.equal(await ev('document.activeElement?.getAttribute("data-doc-menu")'),'weavespace.markdown:format');log('DOC03B2-ESCAPE');
 console.log('DOC03B2 actual Markdown tools PASS');
}
