import assert from 'node:assert/strict';
import {readFileSync,realpathSync} from 'node:fs';
import {join} from 'node:path';

const identity='plugin:weavespace.project-workbench:projects';
const owner='weavespace.project-workbench';
/** Run inside Browser 166's actual dirty Host fixture, not a second runner. */
export async function verifyRetainedWorkbench({ev,wait,click,send,shot,report}){
 const selectors=['.project-workspace','.main','.side','.editor__area','.toolbar__mode','.statusbar'];
 const root=realpathSync.native(process.env.WS_CI_OWNED_TEMP);
 const project=realpathSync.native(join(root,'side166-managed','project-a'));
 assert.equal(project.toLowerCase(),join(root,'side166-managed','project-a').toLowerCase());
 const file=join(project,'fallback.yaml'),bytes=readFileSync(file);
 const count=path=>report.requests.filter(q=>q.path===path).length;
 const before={edit:count('/api/edit'),save:count('/api/save')};
 const changedNodes=()=>ev('globalThis.__p06aNodes.map((n,i)=>n===document.querySelector('+JSON.stringify(selectors)+'[i])?null:'+JSON.stringify(selectors)+'[i]).filter(Boolean)');
 const docksAbsent=()=>ev("!document.querySelector('.project-workspace .ws-side-dock,.project-workspace .ws-dock')");
 const dockFacts=()=>ev("(()=>{const s=document.querySelector('.ws-side-dock'),b=document.querySelector('.ws-dock');return {sideWidth:Math.round(s.getBoundingClientRect().width),sideExpanded:s.querySelector('.ws-side-dock__toggle')?.getAttribute('aria-expanded'),sideSelected:[...s.querySelectorAll('[role=tab][aria-selected=true]')].map(t=>t.getAttribute('aria-label')),bottomExpanded:b.dataset.expanded,bottomHeight:Math.round(b.getBoundingClientRect().height),bottomSelected:[...b.querySelectorAll('[role=tab][aria-selected=true]')].map(t=>t.textContent.trim())}})()");
 const facts=()=>ev("(()=>{const r=document.querySelector('.project-workspace'),e=r.querySelector('.editor__area'),s=document.querySelector('.shell');return {identity:r.dataset.primaryPage,hidden:r.hidden,editor:e?.value,dirty:!!r.querySelector('.statusbar__dirty'),groups:[...r.querySelectorAll('.pane[data-group-id]')].map(p=>p.dataset.groupId),columns:getComputedStyle(s).gridTemplateColumns,mainCount:document.querySelectorAll('.project-workspace .main').length,dockCount:document.querySelectorAll('.project-workspace .ws-side-dock').length,bottomCount:document.querySelectorAll('.project-workspace .ws-dock').length,toolbarCount:document.querySelectorAll('.project-workspace .toolbar__mode').length}})()");
 const saved=await facts();
 const savedDocks=await dockFacts();
 const regionFacts=()=>ev("(()=>{const s=document.querySelector('.ws-side-dock'),b=document.querySelector('.ws-dock');return {side:s.dataset.pageRegion,bottom:b.dataset.pageRegion,tabs:[...s.querySelectorAll('[role=tab]')].map(e=>e.dataset.placementKey),panels:[...s.querySelectorAll('.ws-side-dock__panel')].map(e=>e.dataset.placementKey)}})()");
 const initialRegions=await regionFacts();
 assert.equal(initialRegions.side,'side-dock');assert.equal(initialRegions.bottom,'bottom-dock');
 assert.ok(initialRegions.tabs.includes(JSON.stringify([identity,'side-dock','weavespace.workspace-summary','pane-summary'])));
 assert.deepEqual(initialRegions.tabs,initialRegions.panels);assert.equal(new Set(initialRegions.tabs).size,initialRegions.tabs.length);
 for(const key of initialRegions.tabs){const [page,region,plugin,id]=JSON.parse(key);assert.equal(page,identity);assert.equal(region,'side-dock');assert.ok(plugin&&id);assert.notEqual(plugin,'weavespace.dsh-ai');}
 assert.equal(saved.identity,identity);assert.equal(saved.hidden,false);assert.equal(saved.dirty,true);assert.match(saved.editor,/FALLBACK_DIRTY$/);
 assert.deepEqual([saved.mainCount,saved.dockCount,saved.bottomCount,saved.toolbarCount],[1,1,1,1]);
 assert.equal(await ev('globalThis.__p06aNodes='+JSON.stringify(selectors)+'.map(s=>document.querySelector(s));globalThis.__p06aNodes.every(Boolean)'),true);
 const pref=()=>ev("['ws:preferences:v1:plugins','ws:preferences:v1:plugin-extensions'].map(k=>localStorage.getItem(k))");
 const oldPref=await pref();
 const native=async selector=>{
  const hit=await ev('(()=>{const e=document.querySelector('+JSON.stringify(selector)+');if(!e)return null;e.scrollIntoView({block:"nearest",inline:"nearest"});const r=e.getBoundingClientRect(),x=r.left+r.width/2,y=r.top+r.height/2;return {x,y,hit:e.contains(document.elementFromPoint(x,y)),visible:r.width>0&&r.height>0}})()');
  assert.ok(hit?.hit&&hit.visible,'real pointer target '+selector);
  await send('Input.dispatchMouseEvent',{type:'mousePressed',x:hit.x,y:hit.y,button:'left',buttons:1,clickCount:1});
  await send('Input.dispatchMouseEvent',{type:'mouseReleased',x:hit.x,y:hit.y,button:'left',buttons:0,clickCount:1});
 };
 try{
  for(const nav of ['#workbench-nav-trash','#workbench-nav-diagnostics','[data-primary-nav="plugin:weavespace.profile:profile"]','#workbench-nav-plugins']){
   await native(nav);await wait("document.querySelector('.project-workspace')?.hidden===true&&!!document.querySelector('.workbench-page')");
   assert.deepEqual(await changedNodes(),[],'hidden workbench must keep retained editor, toolbar, sidebar and statusbar DOM');
   // Existing Dock controllers remain mounted, but their views deliberately return null when hidden.
   assert.equal(await docksAbsent(),true,'preserve original hidden Dock view lifecycle');
   if(nav==='#workbench-nav-plugins'){
    await click('[data-plugin-select="'+owner+'"]');
    const toggle='[data-plugin="'+owner+'"]';
    await wait('!!document.querySelector('+JSON.stringify(toggle)+')');
    const protectedFacts=await ev('(()=>{const b=document.querySelector('+JSON.stringify(toggle)+');return {disabled:b.disabled,active:b.dataset.active,text:b.textContent.trim()}})()');
    assert.deepEqual(protectedFacts,{disabled:true,active:'true',text:'受保护'});
    await ev('document.querySelector('+JSON.stringify(toggle)+').click();true');
    assert.deepEqual(await pref(),oldPref,'protected button must not write activation preferences');
    assert.deepEqual(await changedNodes(),[],'registry/catalog revision must not remount retained nodes');
    assert.equal(await docksAbsent(),true);
    await shot('p06a-protected-catalog');
   }
   await native('.workbench-page__back');
   await wait("!document.querySelector('.project-workspace').hidden&&document.querySelector('.editor__area')?.value.endsWith('FALLBACK_DIRTY')");
   assert.deepEqual(await changedNodes(),[],'ordinary navigation must not remount retained workbench nodes');
   assert.deepEqual(await regionFacts(),initialRegions,'exact placement identities survive each real page roundtrip');
   assert.deepEqual(await dockFacts(),savedDocks,'visibility-scoped Dock views restore their original state and dimensions');
   assert.deepEqual(await facts(),saved,'geometry, dirty bytes, groups and single mounts remain unchanged');
   assert.equal(await ev('document.activeElement?.id'),'workbench-nav-projects');
  }
  assert.deepEqual({edit:count('/api/edit'),save:count('/api/save')},before);
  assert.deepEqual(readFileSync(file),bytes);
  report.retainedWorkbench={identity,regions:initialRegions,sameRetainedNodes:true,dockViewsWithdrawnAndRestored:true,dockState:savedDocks,roundtrips:4,editDelta:0,saveDelta:0,diskUnchanged:true,protectedButton:true,layout:saved.columns};
  await shot('p06a-retained-dirty');
 }finally{
  await ev('delete globalThis.__p06aNodes;true');
  if(await ev("document.querySelector('.project-workspace')?.hidden===true"))await click('#workbench-nav-projects');
 }
}
