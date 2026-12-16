import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync,readFileSync } from 'node:fs';
import { createSideDockLayoutStore,type SideDockScope,type SideDockLayout } from '../../apps/shell/src/layout/side-dock-persistence.ts';
import { createSyncStore } from '../../apps/shell/src/state/sync-store.ts';
import { INITIAL_STATE,workspaceReducer } from '../../apps/shell/src/state/workspace-reducer.ts';
import type { WorkspaceAction } from '../../apps/shell/src/state/types.ts';
type Snapshot={readonly selectedKey:string|null;readonly preferredWidth:number};
type Controller={
 snapshot():Snapshot;
 subscribe(fn:()=>void):()=>void;
 refresh():void;
 observeCommit(action:WorkspaceAction):void;
 select(key:string|null,explicit:boolean,origin:Snapshot):void;
 resize(width:number,origin:Snapshot):void;
};
const A='a'.repeat(64),B='b'.repeat(64),prefix='ws:side-dock:v1:';
const key='weavespace.workspace-summary:pane-summary',other='review.second:panel';
const rec=(workspaceKey:string,selectedKey:string|null,preferredWidth:number,collapsed:boolean)=>JSON.stringify({version:1,workspaceKey,selectedKey,preferredWidth,collapsed});
async function harness(){
 const url=new URL('../../apps/shell/src/layout/side-dock-controller.ts',import.meta.url);
 assert.ok(existsSync(url),'UI-F06-03B missing side dock integration controller');
 const m=await import(url.href) as {createSideDockController(port:{
  store:ReturnType<typeof createSideDockLayoutStore>;identity():string;collapsed():boolean;restoreCollapsed(value:boolean):void;
 }):Controller};
 let identity='demo:0',scope:SideDockScope|null=null;
 const map=new Map<string,string>(),writes:string[]=[];
 const store=createSideDockLayoutStore({scope:()=>scope,legacyCollapsed:()=>undefined,storage:{getItem:k=>map.get(k)??null,setItem(k,v){writes.push(k);map.set(k,v);}}});
 const ws=createSyncStore(workspaceReducer,INITIAL_STATE);
 const controller=m.createSideDockController({store,identity:()=>identity,collapsed:()=>ws.getState().auxCollapsed,
  restoreCollapsed(value){ws.dispatch({type:'RESTORE_SIDE_DOCK_COLLAPSED',collapsed:value} as WorkspaceAction);}});
 const unsubscribe=ws.subscribe((_prev,_now,action)=>controller.observeCommit(action));
 return {controller,ws,map,writes,unsubscribe,scope:(next:SideDockScope|null,id:string)=>{scope=next;identity=id;},refresh:()=>controller.refresh()};
}
test('I01 actual reducer hydrate from verified layout without storage write',async()=>{
 const h=await harness();h.map.set(prefix+A,rec(A,key,510,false));h.scope({workspaceKey:A,epoch:1,identityRevision:1},'A:1');h.refresh();
 assert.equal(h.ws.getState().auxCollapsed,false);assert.equal(h.controller.snapshot().selectedKey,key);assert.equal(h.controller.snapshot().preferredWidth,510);assert.deepEqual(h.writes,[]);
});
test('I02 toolbar/palette/rail shared toggle action persists collapse, no reentrant dispatch',async()=>{
 const h=await harness();h.scope({workspaceKey:A,epoch:1,identityRevision:1},'A:1');h.refresh();
 h.ws.dispatch({type:'TOGGLE_AUX'});assert.equal(h.ws.getState().auxCollapsed,false);
 assert.equal(h.map.get(prefix+A),rec(A,null,300,false));
 h.ws.dispatch({type:'TOGGLE_AUX'});assert.equal(h.map.get(prefix+A),rec(A,null,300,true));
});
test('I03 explicit selection and width persist but fallback only changes memory',async()=>{
 const h=await harness();h.scope({workspaceKey:A,epoch:1,identityRevision:1},'A:1');h.refresh();
 h.controller.select(key,true,h.controller.snapshot());h.controller.resize(560,h.controller.snapshot());
 assert.equal(h.map.get(prefix+A),rec(A,key,560,true));const before=h.writes.length;
 h.controller.select(other,false,h.controller.snapshot());assert.equal(h.controller.snapshot().selectedKey,other);
 assert.equal(h.writes.length,before);h.refresh();assert.equal(h.controller.snapshot().selectedKey,other);
});
test('I04 old rendered callbacks rejected after same key ABA and distinct workspace',async()=>{
 const h=await harness();h.scope({workspaceKey:A,epoch:1,identityRevision:1},'A:1');h.refresh();const old=h.controller.snapshot();
 h.scope({workspaceKey:B,epoch:2,identityRevision:2},'B:2');h.refresh();const b=h.controller.snapshot();
 h.controller.resize(600,old);assert.deepEqual(h.writes,[]);
 h.scope({workspaceKey:A,epoch:3,identityRevision:3},'A:3');h.refresh();
 h.controller.select(key,true,old);h.controller.resize(600,b);
 assert.deepEqual(h.writes,[]);assert.equal(h.controller.snapshot().preferredWidth,300);
});
test('I05 unverified action remains memory-only and is not replayed into admitted scope',async()=>{
 const h=await harness();h.scope(null,'A:1');h.refresh();
 h.controller.resize(640,h.controller.snapshot());h.ws.dispatch({type:'TOGGLE_AUX'});
 assert.equal(h.controller.snapshot().preferredWidth,640);assert.deepEqual(h.writes,[]);
 h.map.set(prefix+A,rec(A,key,420,true));h.scope({workspaceKey:A,epoch:1,identityRevision:1},'A:1');h.refresh();
 assert.equal(h.controller.snapshot().preferredWidth,640,'late hydration must not override explicit current-identity action');
 assert.equal(h.ws.getState().auxCollapsed,false);assert.deepEqual(h.writes,[]);
 h.controller.resize(650,h.controller.snapshot());assert.equal(h.map.get(prefix+A),rec(A,null,650,false));
});
test('I06 storage/identity hold never writes prior workspace; new admitted scope hydrates',async()=>{
 const h=await harness();h.map.set(prefix+A,rec(A,key,520,false));h.scope({workspaceKey:A,epoch:1,identityRevision:1},'A:1');h.refresh();
 const old=h.controller.snapshot();h.scope(null,'B:2');h.ws.dispatch({type:'SET_WORKSPACE_KEY',workspaceKey:B});
 h.controller.resize(700,old);assert.deepEqual(h.writes,[]);
 h.map.set(prefix+B,rec(B,other,390,true));h.scope({workspaceKey:B,epoch:2,identityRevision:2},'B:2');h.refresh();
 assert.equal(h.controller.snapshot().selectedKey,other);assert.equal(h.ws.getState().auxCollapsed,true);
 assert.equal(h.map.get(prefix+A),rec(A,key,520,false));assert.deepEqual(h.writes,[]);
});
test('I07 source wiring uses verified authority and one collapse action, not render key',()=>{
 const read=(p:string)=>readFileSync(new URL('../../'+p,import.meta.url),'utf8');
 const a=read('apps/shell/src/state/DocumentActionsContext.tsx'),s=read('apps/shell/src/layout/ShellLayout.tsx'),d=read('apps/shell/src/components/side-dock/SideDock.tsx');
 assert.match(a,/createSideDockController/);assert.match(a,/createSideDockLayoutStore/);assert.match(a,/verifiedForWrite\(\)/);assert.match(a,/gate\.allowsWrite\(\)/);
 const layout=read('apps/shell/src/layout/use-project-workbench-layout.ts'),page=read('apps/shell/src/layout/ProjectWorkbenchPage.tsx');
 assert.match(a,/sideDock.*\.observeCommit/s);assert.match(s,/useProjectWorkbenchLayout\(/);assert.match(layout,/useSideDockLayout\(/);assert.match(page,/useProjectWorkbenchLayoutContext\(/);assert.match(d,/TOGGLE_AUX/);
 assert.match(read('apps/shell/src/state/workspace-reducer.ts'),/case 'RESTORE_SIDE_DOCK_COLLAPSED'/);
 assert.doesNotMatch(s+layout+page,/localStorage/);assert.doesNotMatch(d,/localStorage/);
});

test('I08 transient fallback never overwrites preferred owner through resize and collapse',async()=>{
 const h=await harness();
 h.map.set(prefix+A,rec(A,key,520,false));
 h.scope({workspaceKey:A,epoch:1,identityRevision:1},'A:1');h.refresh();
 h.controller.select(other,false,h.controller.snapshot());
 assert.equal(h.controller.snapshot().selectedKey,other);
 h.controller.resize(530,h.controller.snapshot());
 assert.equal(h.map.get(prefix+A),rec(A,key,530,false));
 h.ws.dispatch({type:'TOGGLE_AUX'});
 assert.equal(h.map.get(prefix+A),rec(A,key,530,true));
 h.controller.select(other,true,h.controller.snapshot());
 assert.equal(h.map.get(prefix+A),rec(A,other,530,true));
});
