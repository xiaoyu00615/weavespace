import assert from 'node:assert/strict';
import {test} from 'node:test';
import {INITIAL_STATE} from '../../apps/shell/src/state/workspace-reducer.ts';
import type {WorkspaceState,DocTab,ResourceNodeState} from '../../apps/shell/src/state/types.ts';
import type {TreeLevelState} from '../../apps/shell/src/components/tree-model.ts';
import {relatedRasterPath} from '../../packages/contracts/related-resource.ts';
import {createRelatedResourceReader,projectRelatedResourceReader,resolveRelatedResource,type RelatedResourcePort} from '../../apps/shell/src/state/related-resource-reader.ts';
const key='a'.repeat(64),anchor='b'.repeat(32),path='docs/images/a.png',docId='doc',vi='vi:fixture',group=INITIAL_STATE.focusedGroupId;
const identity={docId,viewInstanceId:vi,providerId:'fixture.markdown'};
function fixture(){
 const tab:DocTab={docId,projectId:'a',path:'docs/readme.md',title:'readme.md',extension:'.md',buffer:'![a](./images/a.png)',dirty:false,mode:'live',sessionId:'session',viewId:'view',baseVersion:null,revision:0,documentState:'CLEAN',saving:false,lastStatus:null,errorCode:null};
 const node:ResourceNodeState={id:'image',kind:'file',name:'a.png',path,extension:'.png',anchor};
 const level:TreeLevelState={dir:'docs/images',entries:[node],nextCursor:null,total:1,status:'ready',errorCode:null,loadingMore:false,snapshot:'snapshot',hiddenCount:0,anchors:{[path]:anchor}};
 const baseline:WorkspaceState={...INITIAL_STATE,mode:'live',workspaceMode:'multi',workspaceKey:key,activeProjectId:'a',projects:[{projectId:'a',name:'A',status:'READY'},{projectId:'b',name:'B',status:'READY'}],tabs:[tab],docLifecycle:{[docId]:1},viewInstances:{[vi]:{viewInstanceId:vi,docId,groupId:group,hostViewId:'view'}},viewGroups:{...INITIAL_STATE.viewGroups,[group]:{groupId:group,viewInstanceIds:[vi],activeViewInstanceId:vi,mode:'preview'}},treeByProject:{a:{'docs/images':level},b:{'docs/images':level}}};
 let state=baseline,provider:string|null=identity.providerId,binary=true;
 const listeners=new Set<()=>void>(),pending:{target:Parameters<RelatedResourcePort['read']>[0];signal:AbortSignal;allowed:()=>boolean;resolve:(bytes:Uint8Array)=>void}[]=[];
 const notify=()=>{for(const fn of listeners)fn();};
 const port:RelatedResourcePort={getState:()=>state,subscribe:fn=>{listeners.add(fn);return()=>{listeners.delete(fn);};},providerFor:()=>provider,binaryAllowed:()=>binary,read:(target,signal,allowed)=>new Promise(resolve=>pending.push({target,signal,allowed,resolve}))};
 return {baseline,tab,node,level,port,pending,listeners,set:(next:WorkspaceState)=>{state=next;notify();},provider:(next:string|null)=>{provider=next;notify();},binary:(next:boolean)=>{binary=next;notify();}};
}
test('DOC05C2A-01 exact descendant path, no alias, traversal, reserved or scheme',()=>{
 assert.equal(relatedRasterPath('docs/readme.md','./images/a.png'),path);
 assert.equal(relatedRasterPath('readme.md','a.PNG'),'a.PNG');
 for(const raw of ['../a.png','/a.png','a/../b.png','C:/a.png','a%2fb.png','https://x/a.png','.weavespace/a.png','a(b).png'])assert.equal(relatedRasterPath('docs/readme.md',raw),null,raw);
 for(const source of ['../readme.md','/readme.md','C:/readme.md','.weavespace/readme.md'])assert.equal(relatedRasterPath(source,'a.png'),null,source);
});
test('DOC05C2A-02 exact tree node and anchor, no hidden/link/ambiguous or unavailable fallback',()=>{
 const f=fixture(),resolve=(s:WorkspaceState)=>resolveRelatedResource(s,'a',f.tab.path,'./images/a.png');
 assert.deepEqual(resolve(f.baseline),{projectId:'a',workspaceKey:key,path,extension:'.png',anchor});
 for(const level of [{...f.level,status:'loading' as const},{...f.level,anchors:{}},{...f.level,entries:[{...f.node,kind:'link' as const}]},{...f.level,entries:[{...f.node,hidden:true}]},{...f.level,entries:[{...f.node,anchor:'c'.repeat(32)}]},{...f.level,entries:[f.node,f.node]}])assert.equal(resolve({...f.baseline,treeByProject:{a:{'docs/images':level}}}),null);
 assert.equal(resolve({...f.baseline,treeByProject:{b:f.baseline.treeByProject.b}}),null);
});
test('DOC05C2A-03 explicit read only, one active resource, ready bytes and disposal',async()=>{
 const f=fixture(),r=createRelatedResourceReader(f.port,identity);
 assert.equal(f.pending.length,0);
 assert.equal(await r.open('https://x/a.png'),false);assert.equal(f.pending.length,0);
 const first=r.open('./images/a.png'),second=r.open('./images/a.png');
 assert.equal(f.pending[0].signal.aborted,true);assert.equal(f.pending[0].allowed(),false);
 f.pending[0].resolve(new Uint8Array([1]));assert.equal(await first,false);
 f.pending[1].resolve(new Uint8Array([2]));assert.equal(await second,true);
 assert.deepEqual(r.getState()?.bytes,new Uint8Array([2]));
 r.dispose();assert.equal(r.getState(),null);assert.equal(f.listeners.size,0);assert.equal(await r.open('./images/a.png'),false);
});
test('DOC05C2A-04 workspace/view/source/provider ABA permanently revokes old reader',async()=>{
 for(const change of ['workspace','project','mode','nav','source','lifecycle','view','provider'] as const){
  const f=fixture(),r=createRelatedResourceReader(f.port,identity),pending=r.open('./images/a.png');
  const s=f.baseline;
  switch(change){
   case 'workspace':f.set({...s,workspaceKey:'c'.repeat(64)});break;
   case 'project':f.set({...s,activeProjectId:'b'});break;
   case 'mode':f.set({...s,mode:'demo'});break;
   case 'nav':f.set({...s,navKey:'plugins'});break;
   case 'source':f.set({...s,tabs:[{...f.tab,buffer:'changed'}]});break;
   case 'lifecycle':f.set({...s,docLifecycle:{[docId]:2}});break;
   case 'view':f.set({...s,viewGroups:{...s.viewGroups,[group]:{...s.viewGroups[group],mode:'editor'}}});break;
   case 'provider':f.provider(null);break;
  }
  assert.equal(f.pending[0].signal.aborted,true,change);f.set(s);f.provider(identity.providerId);
  f.pending[0].resolve(new Uint8Array([9]));assert.equal(await pending,false,change);assert.equal(r.getState(),null);
  assert.equal(await r.open('./images/a.png'),false,change);assert.equal(f.pending.length,1);r.dispose();
 }
});
test('DOC05C2A-05 tree identity change or binary plugin disable clears in-flight and ready bytes',async()=>{
 const f=fixture(),r=createRelatedResourceReader(f.port,identity),first=r.open('./images/a.png');
 f.set({...f.baseline,treeByProject:{}});assert.equal(f.pending[0].signal.aborted,true);
 f.pending[0].resolve(new Uint8Array([1]));assert.equal(await first,false);
 f.set(f.baseline);const next=r.open('./images/a.png');f.pending[1].resolve(new Uint8Array([2]));assert.equal(await next,true);
 f.binary(false);assert.equal(r.getState(),null);assert.equal(await r.open('./images/a.png'),false);r.dispose();
});
test('DOC05C2A-06 no initial view admission means no read',async()=>{
 for(const reason of ['demo','no-session','no-view','inactive-project'] as const){
  const f=fixture(),s=f.baseline;
  f.set(reason==='demo'?{...s,mode:'demo'}:reason==='no-session'?{...s,tabs:[{...f.tab,sessionId:null}]}:reason==='no-view'?{...s,viewInstances:{}}:{...s,activeProjectId:'b'});
  const r=createRelatedResourceReader(f.port,identity);assert.equal(await r.open('./images/a.png'),false);assert.equal(f.pending.length,0);r.dispose();
 }
});

test('DOC05C2B-01 projected read state is stable and never exposes target, anchor or token',async()=>{
 const f=fixture(),reader=createRelatedResourceReader(f.port,identity),view=projectRelatedResourceReader(reader);
 assert.equal(view.getState(),null);
 const promise=view.open('./images/a.png'),loading=view.getState();
 assert.deepEqual(loading,{reference:'./images/a.png',status:'loading'});
 assert.equal(view.getState(),loading);
 f.pending[0].resolve(new Uint8Array([1,2]));assert.equal(await promise,true);
 const ready=view.getState();assert.deepEqual(ready,{reference:'./images/a.png',status:'ready',bytes:new Uint8Array([1,2])});
 assert.equal(view.getState(),ready);assert.ok(Object.isFrozen(ready));
 reader.dispose();assert.equal(view.getState(),null);
});
test('DOC05C2B-02 viewer render port admission and shared raster signature checks',async()=>{
 const {renderViewerSafely}=await import('../../apps/shell/src/capabilities/safe-render.ts');
 const {imageMimeOf}=await import('../../packages/contracts/raster-mime.ts');
 const f=fixture(),reader=createRelatedResourceReader(f.port,identity),relatedResources=projectRelatedResourceReader(reader),input={content:'a',path:'a.md',relatedResources};
 assert.deepEqual(renderViewerSafely({render:x=>x},input),{ok:true,node:{content:'a',path:'a.md'}});
 assert.deepEqual(renderViewerSafely({acceptsRelatedResources:true,render:x=>x},input),{ok:true,node:input});
 assert.equal(imageMimeOf('a.png',new Uint8Array([137,80,78,71,13,10,26,10])),'image/png');
 assert.equal(imageMimeOf('a.png',new Uint8Array([60,104,116,109,108])),null);
 assert.equal(imageMimeOf('a.svg',new Uint8Array([137,80,78,71,13,10,26,10])),null);
 reader.dispose();
});

test('DOC08A4-01 Windows superscript device aliases are denied in source and reference',()=>{
 for(const name of ['COM¹.png','lpt².jpg','Com³.webp','LPT¹/ok.png']){
  assert.equal(relatedRasterPath('docs/readme.md',name),null,name);
 }
 assert.equal(relatedRasterPath('docs/COM¹/readme.md','a.png'),null);
});
test('DOC08A4-02 ready projected bytes disappear on plugin disable; reactivation requires explicit read',async()=>{
 const f=fixture(),reader=createRelatedResourceReader(f.port,identity),view=projectRelatedResourceReader(reader);
 let p=view.open('./images/a.png');f.pending[0].resolve(new Uint8Array([1]));assert.equal(await p,true);assert.equal(view.getState()?.status,'ready');
 f.binary(false);assert.equal(view.getState(),null);assert.equal(await view.open('./images/a.png'),false);
 f.binary(true);assert.equal(view.getState(),null);assert.equal(f.pending.length,1);
 p=view.open('./images/a.png');f.pending[1].resolve(new Uint8Array([2]));assert.equal(await p,true);assert.deepEqual(view.getState()?.bytes,new Uint8Array([2]));
 view.close();assert.equal(view.getState(),null);reader.dispose();assert.equal(f.listeners.size,0);
});
