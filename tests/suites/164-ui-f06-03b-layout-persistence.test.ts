import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync } from 'node:fs';
type Scope={workspaceKey:string;epoch:number;identityRevision:number};
type Layout={selectedKey:string|null;preferredWidth:number;collapsed:boolean};
type Ticket={readonly scope:Scope;readonly layout:Layout};
type Outcome='written'|'unchanged'|'stale'|'invalid'|'unavailable';
type Store={refresh():Ticket|null;commit(ticket:Ticket,layout:Layout):Outcome};
type Port={storage:{getItem(k:string):string|null;setItem(k:string,v:string):void}|null;scope():Scope|null;legacyCollapsed(key:string):boolean|undefined};
const A='a'.repeat(64),B='b'.repeat(64),prefix='ws:side-dock:v1:';
const defaultLayout:Layout={selectedKey:null,preferredWidth:300,collapsed:true};
const chosen:Layout={selectedKey:'weavespace.workspace-summary:pane-summary',preferredWidth:520,collapsed:false};
const record=(key:string,layout:Layout)=>JSON.stringify({version:1,workspaceKey:key,...layout});
async function moduleOf():Promise<{createSideDockLayoutStore(port:Port):Store}>{
 const url=new URL('../../apps/shell/src/layout/side-dock-persistence.ts',import.meta.url);
 assert.ok(existsSync(url),'UI-F06-03B missing side dock persistence module');
 return import(url.href);
}
async function harness(){
 const {createSideDockLayoutStore}=await moduleOf();
 let scope:Scope|null={workspaceKey:A,epoch:1,identityRevision:1};
 const map=new Map<string,string>();const reads:string[]=[],writes:string[]=[],legacyReads:string[]=[];
 let legacy:boolean|undefined,readError=false,writeError=false;
 const storage={getItem(k:string){reads.push(k);if(readError)throw Error('storage denied');return map.get(k)??null;},setItem(k:string,v:string){writes.push(k);if(writeError)throw Error('quota');map.set(k,v);}};
 const port:Port={storage,scope:()=>scope,legacyCollapsed:key=>{legacyReads.push(key);return legacy;}};
 const create=()=>createSideDockLayoutStore(port);
 return {map,reads,writes,legacyReads,create,store:create(),scope:(s:Scope|null)=>{scope=s;},legacy:(v:boolean|undefined)=>{legacy=v;},readError:(v:boolean)=>{readError=v;},writeError:(v:boolean)=>{writeError=v;}};
}
test('P01 strict namespaced record hydrates exact workspace and never writes on hydrate',async()=>{
 const h=await harness();h.map.set(prefix+A,record(A,chosen));h.map.set('ws:workspace:v1:record:'+A,'opaque V1');
 const t=h.store.refresh()!;assert.deepEqual(t.layout,chosen);assert.ok(Object.isFrozen(t));assert.ok(Object.isFrozen(t.layout));
 assert.deepEqual(h.reads,[prefix+A]);assert.deepEqual(h.writes,[]);assert.deepEqual(h.legacyReads,[]);
 assert.equal(h.store.refresh(),t);assert.equal(h.store.commit(t,chosen),'unchanged');assert.equal(h.writes.length,0);
});
test('P02 missing record seeds only exact validated legacy collapse, not old business enum',async()=>{
 const h=await harness();h.legacy(false);
 const t=h.store.refresh()!;assert.deepEqual(t.layout,{...defaultLayout,collapsed:false});
 assert.deepEqual(h.legacyReads,[A]);assert.equal(h.writes.length,0);
 assert.equal(h.store.commit(t,chosen),'written');assert.equal(h.map.get(prefix+A),record(A,chosen));
 assert.deepEqual(h.create().refresh()!.layout,chosen);
 assert.equal(h.store.commit(t,defaultLayout),'stale','successful commit rotates ticket');
});
test('P03 null or malformed authority performs no read/write; observed loss revokes old ticket',async()=>{
 const h=await harness();h.scope(null);assert.equal(h.store.refresh(),null);
 assert.deepEqual(h.reads,[]);assert.deepEqual(h.legacyReads,[]);
 h.scope({workspaceKey:'../unsafe',epoch:1,identityRevision:1});assert.equal(h.store.refresh(),null);
 h.scope({workspaceKey:A,epoch:1,identityRevision:1});const t=h.store.refresh()!;
 h.scope(null);assert.equal(h.store.commit(t,chosen),'stale');assert.equal(h.writes.length,0);
 h.scope({workspaceKey:A,epoch:1,identityRevision:1});const newT=h.store.refresh()!;
 assert.notEqual(t,newT);assert.equal(h.store.commit(t,chosen),'stale');
});
test('P04 same-key epoch/revision ABA and cross-workspace tickets never write',async()=>{
 const h=await harness();h.map.set(prefix+B,record(B,chosen));const old=h.store.refresh()!;
 h.scope({workspaceKey:B,epoch:2,identityRevision:2});
 assert.equal(h.store.commit(old,chosen),'stale');const b=h.store.refresh()!;assert.deepEqual(b.layout,chosen);
 h.scope({workspaceKey:A,epoch:3,identityRevision:3});const again=h.store.refresh()!;
 assert.equal(h.store.commit(old,chosen),'stale');assert.equal(h.store.commit(b,defaultLayout),'stale');
 h.scope({workspaceKey:A,epoch:3,identityRevision:4});assert.equal(h.store.commit(again,chosen),'stale');
 assert.equal(h.writes.length,0);assert.equal(h.map.get(prefix+B),record(B,chosen));
});
test('P05 malformed, foreign and future records are preserved without fallback or overwrite',async()=>{
 for(const raw of ['{',record(B,chosen),JSON.stringify({version:2,workspaceKey:A,...chosen}),JSON.stringify({version:1,workspaceKey:A,...chosen,path:'private'}),record(A,{...chosen,preferredWidth:721}),record(A,{...chosen,selectedKey:'../bad'}),record(A,{...chosen,collapsed:'false' as unknown as boolean})]){
  const h=await harness();h.map.set(prefix+A,raw);assert.equal(h.store.refresh(),null);assert.equal(h.map.get(prefix+A),raw);
  assert.deepEqual(h.writes,[]);assert.deepEqual(h.legacyReads,[]);
 }
});
test('P06 invalid patches and forged tickets cannot touch storage',async()=>{
 const h=await harness();const t=h.store.refresh()!;
 assert.equal(h.store.commit({...t},chosen),'stale');
 for(const layout of [{...chosen,preferredWidth:159},{...chosen,preferredWidth:300.5},{...chosen,selectedKey:'unqualified'},{...chosen,extra:'secret'}, {...chosen,collapsed:1}]){
  assert.equal(h.store.commit(t,layout as Layout),'invalid');
 }
 assert.equal(h.writes.length,0);
});
test('P07 storage failure is honest and cannot clobber document records',async()=>{
 const h=await harness();h.map.set('ws:workspace:v1:last','old-pointer');
 h.map.set('ws:workspace:v1:unsaved:'+A,'unsaved-bytes');
 h.readError(true);assert.equal(h.store.refresh(),null);h.readError(false);
 const t=h.store.refresh()!;h.writeError(true);assert.equal(h.store.commit(t,chosen),'unavailable');
 assert.equal(h.map.has(prefix+A),false);assert.equal(h.map.get('ws:workspace:v1:last'),'old-pointer');
 assert.equal(h.map.get('ws:workspace:v1:unsaved:'+A),'unsaved-bytes');assert.ok(h.writes.every(k=>k===prefix+A));
});
test('P08 unavailable storage and stale scope during read cannot produce a ticket',async()=>{
 const {createSideDockLayoutStore}=await moduleOf();
 assert.equal(createSideDockLayoutStore({storage:null,scope:()=>({workspaceKey:A,epoch:1,identityRevision:1}),legacyCollapsed:()=>false}).refresh(),null);
 let scope:Scope|null={workspaceKey:A,epoch:1,identityRevision:1};
 const store=createSideDockLayoutStore({scope:()=>scope,legacyCollapsed:()=>true,storage:{getItem(){scope={workspaceKey:B,epoch:2,identityRevision:2};return record(A,chosen);},setItem(){assert.fail('unexpected write');}}});
 assert.equal(store.refresh(),null);
});
