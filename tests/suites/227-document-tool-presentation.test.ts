import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {DocumentToolsCapability,DocumentToolsContext} from '../../packages/contracts/document-tools.ts';
import {projectDocumentTools,partitionDocumentToolbar} from '../../packages/document-tools/presentation.ts';
import {focusedDocumentTools} from '../../apps/shell/src/document-tools/focused-document-tools.ts';
import {INITIAL_STATE,workspaceReducer} from '../../apps/shell/src/state/workspace-reducer.ts';
import type {DocTab} from '../../apps/shell/src/state/types.ts';
const context:DocumentToolsContext={extension:'.md',kind:'text',mode:'editor',writable:true};
const bundle:DocumentToolsCapability={apiVersion:1,extensions:['.md'],commands:[{id:'bold',label:'加粗',kind:'edit',modes:['editor']},{id:'guide',label:'帮助',kind:'help',modes:['editor','preview']}],menus:[{id:'format',label:'格式',order:10,groups:[['bold'],['guide']]}],toolbars:[{id:'format',label:'格式',order:10,placement:'top',commands:['bold','guide']},{id:'side',label:'侧栏',order:0,placement:'left',commands:['bold']},{id:'context',label:'上下文',order:0,placement:'context',commands:['bold']}]};
const contributions=[{owner:'fixture.z',bundle},{owner:'fixture.a',bundle}];
test('DOC03A-01 deterministic owner-local menu, group and command identity',()=>{
 const model=projectDocumentTools(contributions,context);
 assert.deepEqual(model.menus.map(m=>m.key),['fixture.a:format','fixture.z:format']);
 assert.deepEqual(model.top.map(m=>m.key),['fixture.a:format','fixture.z:format']);
 assert.deepEqual(model.menus[0].groups.map(g=>g.map(i=>i.key)),[['fixture.a:bold'],['fixture.a:guide']]);
 assert.equal(model.menus[0].groups[0][0],model.top[0].items[0]);
 assert.equal(model.top[0].items[0].eligible,true);
 assert.ok(Object.isFrozen(model)&&Object.isFrozen(model.menus[0].groups[0]));
});
test('DOC03A-02 read-only/preview/binary disable edits while help remains eligible',()=>{
 for(const c of [{...context,writable:false},{...context,kind:'binary' as const},{...context,mode:'preview' as const}]){
  const m=projectDocumentTools(contributions,c);
  assert.deepEqual(m.top[0].items.map(i=>i.eligible),[false,true]);
 }
 const empty=projectDocumentTools([],context);
 assert.deepEqual(empty.menus,[]);assert.deepEqual(empty.top,[]);
 assert.equal(empty.help?.length,1);assert.equal(empty.help?.[0].owner,'weavespace.core');
});
test('DOC03A-03 overflow retains entire ordered groups and never duplicates commands',()=>{
 const {top}=projectDocumentTools(contributions,context);
 for(const width of [0,40,76,200,263,264,367,368,1000,NaN]){
  const {visible,overflow}=partitionDocumentToolbar(top,width);
  assert.deepEqual([...visible,...overflow],top);
  assert.equal(new Set([...visible,...overflow].map(g=>g.key)).size,2);
  if(width===264)assert.equal(visible.length,1);
  if(width===368)assert.equal(overflow.length,0);
  if(width===0||width===263)assert.equal(visible.length,0);
 }
});
function stateFor(extension='.md'){
 const group=INITIAL_STATE.focusedGroupId;
 const tab:DocTab={docId:'a',projectId:null,path:'a'+extension,title:'a',extension,mode:'demo',sessionId:null,viewId:null,buffer:'a',dirty:false,documentState:'DEMO',baseVersion:null,revision:0,saving:false,lastStatus:null,errorCode:null};
 let s=workspaceReducer(INITIAL_STATE,{type:'OPEN_VIEW_INSTANCE',tab,groupId:group,viewInstanceId:'vi:a',hostViewId:null});
 s=workspaceReducer(s,{type:'SET_GROUP_MODE',groupId:group,mode:'editor'});return s;
}
test('DOC03A-04 focused context excludes Quick File/project preview and nonproject navigation; unknown formats remain read-only',()=>{
 const s=stateFor();assert.equal(focusedDocumentTools(s,true,()=>true),null);
 assert.equal(focusedDocumentTools({...s,navKey:'plugins'},false,()=>true),null);
 const unknown=focusedDocumentTools(s,false,()=>false);
 assert.ok(unknown);assert.equal(unknown.context.kind,'binary');assert.equal(unknown.context.writable,false);
 assert.equal(focusedDocumentTools(INITIAL_STATE,false,()=>true),null);
 const t=focusedDocumentTools(s,false,()=>true);assert.ok(t);assert.equal(t.docId,'a');assert.equal(t.viewInstanceId,'vi:a');assert.equal(t.context.writable,true);
});
test('DOC03A-05 save and preview disable writes, binary never becomes editable',()=>{
 const s=stateFor(),g=s.focusedGroupId;
 const saving=workspaceReducer(s,{type:'TAB_PATCH',docId:'a',patch:{saving:true}});
 assert.equal(focusedDocumentTools(saving,false,()=>true)?.context.writable,false);
 const preview=workspaceReducer(s,{type:'SET_GROUP_MODE',groupId:g,mode:'preview'});
 assert.equal(focusedDocumentTools(preview,false,()=>true)?.context.mode,'preview');
 assert.equal(focusedDocumentTools(preview,false,()=>true)?.context.writable,false);
 const image=focusedDocumentTools(stateFor('.png'),false,()=>false);assert.equal(image?.context.kind,'binary');assert.equal(image?.context.writable,false);
});

test('DOC03A-R2 populated Markdown toolbar partitions exactly at every integer width',async()=>{
 const {markdownTools}=await import('../../plugins/markdown/tools/index.ts');
 const {TOOL_SLOT,TOOL_GAP,GROUP_GAP,OVERFLOW_SLOT}=await import('../../packages/document-tools/presentation.ts');
 const {top}=projectDocumentTools([{owner:'weavespace.markdown',bundle:markdownTools}],context);
 for(let width=0;width<=2400;width++){
  const {visible,overflow}=partitionDocumentToolbar(top,width);
  assert.deepEqual([...visible,...overflow],top);
  const groups=visible.map(g=>g.items.length*TOOL_SLOT+(g.items.length-1)*TOOL_GAP);
  const cost=groups.reduce((a,b)=>a+b,0)+Math.max(0,groups.length-1)*GROUP_GAP+(overflow.length?Math.min(width,OVERFLOW_SLOT)+(groups.length?GROUP_GAP:0):0);
  assert.ok(cost<=width,'partition must fit '+width+'px, got '+cost);
 }
});


test('DOC09A toolbar-only groups become dropdown menus without duplicating commands already in a menu',()=>{
 const partial:DocumentToolsCapability={apiVersion:1,extensions:['.md'],
  commands:[{id:'bold',label:'加粗',kind:'edit',modes:['editor']},{id:'italic',label:'斜体',kind:'edit',modes:['editor']}],
  menus:[{id:'format',label:'格式',order:10,groups:[['bold']]}],
  toolbars:[{id:'quick',label:'快速操作',order:20,placement:'top',commands:['bold','italic']}]};
 const model=projectDocumentTools([{owner:'fixture',bundle:partial}],context);
 assert.deepEqual(model.menus.map(m=>m.key),['fixture:format','fixture:quick:menu']);
 assert.deepEqual(model.menus[1].groups[0].map(i=>i.key),['fixture:italic']);
 assert.equal(model.help?.[0].owner,'weavespace.core');
});
test('DOC09B unknown extension gets help-only projection without becoming editable text',()=>{
 const target=focusedDocumentTools(stateFor('.unknown'),false,()=>false);
 assert.ok(target);assert.equal(target.context.kind,'binary');assert.equal(target.context.writable,false);
 const model=projectDocumentTools([],target.context);
 assert.deepEqual(model.menus,[]);assert.deepEqual(model.top,[]);
 assert.equal(model.help?.length,1);assert.equal(model.help?.[0].owner,'weavespace.core');
 assert.match(model.help?.[0].entry.body??'',/\.unknown/);
});
