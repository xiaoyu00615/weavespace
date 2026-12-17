import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createPluginRuntime,type PluginRuntime} from '../../packages/plugin-runtime/index.ts';
import type {PluginManifest} from '../../packages/contracts/types.ts';
import * as nav from '../../apps/shell/src/capabilities/primary-pages.ts';
import {INITIAL_STATE,workspaceReducer} from '../../apps/shell/src/state/workspace-reducer.ts';
import {serializeWorkspace,encodeSnapshot,decodeSnapshot} from '../../apps/shell/src/state/workspace-persistence.ts';

const cap=nav.PRIMARY_PAGE_CAPABILITY;
const manifest=(id:string):PluginManifest=>({id,version:'0.1.0',apiVersion:'0.1',fileExtensions:[],provides:[cap],requires:[],requestedPermissions:[],activationEvents:[],entrypoints:{client:'./client.tsx'}});
const descriptor=(id='page',position:'top'|'bottom'='bottom',order=0)=>({id,title:id,position,order,apiVersion:1 as const});
const page=(id='page',position:'top'|'bottom'='bottom',order=0)=>({...descriptor(id,position,order),render:()=>id});
type Entry={readonly owner:string;readonly descriptor:ReturnType<typeof descriptor>};
type Port=Pick<PluginRuntime,'providersOf'|'resolveCapability'>;
type Projected=ReturnType<typeof nav.collectPrimaryPages>[number]&{readonly navKey:string};
type Installed={readonly owner:string;readonly key:string;readonly navKey:string;readonly id:string;readonly title:string;readonly position:string;readonly order:number;readonly apiVersion:1};
type CandidateApi={
 collectPrimaryPages(runtime:Port, trusted?:readonly Entry[]):readonly Projected[];
 collectInstalledPrimaryPages(runtime:PluginRuntime, trusted:readonly Entry[]):readonly Installed[];
};
// The planned extension is intentionally called through a typed test seam until
// implemented; no missing module import or typecheck failure substitutes for RED.
const candidate=nav as unknown as CandidateApi;
async function add(r:PluginRuntime,owner:string,value:unknown,active=true){
 assert.equal(r.register(manifest(owner),{capabilities:value===undefined?{}:{[cap]:value}}).ok,true);
 if(active)assert.equal((await r.activate(owner))?.status,'ACTIVE');
}
function trusted(owner:string,id='page'):Entry{return {owner,descriptor:descriptor(id)};}

test('P02-01 legacy V1 providers stay discoverable; discovery never renders',async()=>{
 const r=createPluginRuntime();let renders=0;
 await add(r,'example.v1',{...page(),render(){renders++;return 'v1';}});
 const rows=nav.collectPrimaryPages(r);
 assert.deepEqual(rows.map(p=>p.key),['plugin:example.v1:page']);
 assert.equal(renders,0);assert.deepEqual(nav.renderPrimaryPageSafely(rows[0]),{ok:true,node:'v1'});
 assert.equal(renders,1);
});

test('P02-02a exact owner; missing capability cannot borrow another active implementation',async()=>{
 const r=createPluginRuntime();
 await add(r,'example.good',page());await add(r,'example.missing',undefined);await add(r,'example.off',page(),false);
 assert.deepEqual(nav.collectPrimaryPages(r).map(p=>p.owner),['example.good']);
});
test('P02-02b malformed runtime owner cannot create an unresolvable page',async()=>{
 const r=createPluginRuntime();await add(r,'example.good',page());
 const good=r.providersOf(cap)[0],bad={...good,pluginId:'invalid:owner'};
 const port:Port={providersOf:()=>[bad,good],resolveCapability<T>(_name:string,options?:{preferPluginId?:string}){
  return {ok:true,capability:cap,provider:options?.preferPluginId===bad.pluginId?bad:good,value:page() as T};
 }};
 assert.deepEqual(nav.collectPrimaryPages(port).map(p=>p.key),['plugin:example.good:page']);
});
test('P02-02c trusted descriptor and actual capability must agree',async()=>{
 const r=createPluginRuntime();await add(r,'example.mismatch',{...page(),title:'different'});await add(r,'example.good',page());
 assert.deepEqual(candidate.collectPrimaryPages(r,[trusted('example.mismatch'),trusted('example.good')]).map(p=>p.owner),['example.good']);
});
test('P02-03a duplicate owner/key rejected as a group, unrelated provider survives',async()=>{
 const r=createPluginRuntime();await add(r,'example.duplicate',page());await add(r,'example.good',page());
 const records=r.providersOf(cap);
 const port:Port={providersOf:()=>[records[0],records[0],records[1]],resolveCapability:r.resolveCapability};
 assert.deepEqual(nav.collectPrimaryPages(port).map(p=>p.owner),['example.good']);
});
test('P02-03b invalid additional descriptor fields do not become executable metadata',async()=>{
 const r=createPluginRuntime();
 const invalid=[{alias:'projects'},{layout:'<script>'},{retention:'forever'},{regionIds:['same','same']},{unknownMetadata:true}];
 for(const [i,extra] of invalid.entries())await add(r,'example.bad'+i,{...page(),...extra});
 await add(r,'example.good',page());
 assert.deepEqual(nav.collectPrimaryPages(r).map(p=>p.owner),['example.good']);
});
test('P02-03c installed descriptor is nonexecuting and does not activate its owner',async()=>{
 const r=createPluginRuntime();let calls=0;
 await add(r,'example.off',{...page(),render(){calls++;return 0;}},false);
 const before=r.status('example.off')?.status;
 assert.equal(typeof candidate.collectInstalledPrimaryPages,'function','installed descriptor projection is not implemented');
 const rows=candidate.collectInstalledPrimaryPages(r,[trusted('example.off')]);
 assert.deepEqual(rows.map(p=>[p.owner,p.key,p.title]),[['example.off','plugin:example.off:page','page']]);
 assert.equal('render' in rows[0],false);assert.equal(calls,0);
 assert.equal(r.status('example.off')?.status,before);assert.deepEqual(nav.collectPrimaryPages(r),[]);
 assert.ok(Object.isFrozen(rows)&&Object.isFrozen(rows[0]));
});
test('P02-03d duplicate trusted descriptors and unregistered owners cannot appear installed',async()=>{
 const r=createPluginRuntime();await add(r,'example.duplicate',page(),false);await add(r,'example.good',page(),false);
 assert.equal(typeof candidate.collectInstalledPrimaryPages,'function');
 const rows=candidate.collectInstalledPrimaryPages(r,[trusted('example.duplicate'),trusted('example.duplicate'),trusted('example.missing'),trusted('example.good')]);
 assert.deepEqual(rows.map(p=>p.owner),['example.good']);
});
test('P02-04a canonical identity and trusted compatibility aliases remain distinct',async()=>{
 const r=createPluginRuntime();
 const aliases=[['projects','weavespace.project-workbench'],['plugins','weavespace.plugin-manager'],['trash','weavespace.trash-page'],['diagnostics','weavespace.diagnostics-page']] as const;
 for(const [id,owner] of aliases)await add(r,owner,page(id));
 await add(r,'example.ordinary',page('projects'));
 const untrusted=candidate.collectPrimaryPages(r);
 for(const [id,owner] of aliases){
  const row=untrusted.find(p=>p.owner===owner);assert.ok(row);assert.equal(row.key,'plugin:'+owner+':'+id);
  assert.equal(row.navKey,row.key,'reserved owner string alone cannot grant a core alias');
 }
 const rows=candidate.collectPrimaryPages(r,aliases.map(([id,owner])=>trusted(owner,id)));
 for(const [id,owner] of aliases){
  const row=rows.find(p=>p.owner===owner);assert.ok(row);assert.equal(row.key,'plugin:'+owner+':'+id);assert.equal(row.navKey,id);
  assert.equal(nav.resolvePrimaryNavKey([],id),id==='trash'||id==='diagnostics'?'projects':id);
  assert.equal(nav.resolvePrimaryNavKey(rows,id),id);
  assert.equal(nav.resolvePrimaryNavKey(rows,row.key),id,'trusted canonical route resolves to its stable core identity');
 }
 const ordinary=rows.find(p=>p.owner==='example.ordinary');assert.ok(ordinary);assert.equal(ordinary.navKey,'plugin:example.ordinary:projects');
 assert.equal(nav.resolvePrimaryNavKey([{key:ordinary.key,navKey:'projects'}],ordinary.key),ordinary.key,'unrelated identity cannot claim core alias');
 assert.equal(nav.resolvePrimaryNavKey([ordinary,ordinary],ordinary.key),'projects','duplicate routes fail closed');
});
test('P02-04b deterministic ordering and core routes without synthetic business contributions',async()=>{
 const r=createPluginRuntime();await add(r,'example.z',page('page','bottom',0));await add(r,'example.a',page('page','bottom',0));await add(r,'example.top',page('page','top',100));
 assert.deepEqual(nav.collectPrimaryPages(r).map(p=>p.owner),['example.top','example.a','example.z']);
 for(const key of ['projects','plugins','trash','diagnostics'])assert.equal(nav.resolvePrimaryNavKey([],key),key==='trash'||key==='diagnostics'?'projects':key);
 assert.deepEqual(nav.collectPrimaryPages(createPluginRuntime()),[]);
});
test('P02-05 busy/dirty stop refuses, clean stop withdraws route without rewriting workspace state',async()=>{
 let dirty=true;const r=createPluginRuntime({hasDirtyState:()=>dirty});await add(r,'example.page',page());
 const key='plugin:example.page:page';
 const state=workspaceReducer(INITIAL_STATE,{type:'SET_NAV_KEY',key});
 assert.equal((await r.deactivate('example.page')).ok,false);
 assert.equal(nav.resolvePrimaryNavKey(nav.collectPrimaryPages(r),state.navKey),key);
 dirty=false;assert.equal((await r.deactivate('example.page')).ok,true);
 const fallback=nav.resolvePrimaryNavKey(nav.collectPrimaryPages(r),state.navKey);assert.equal(fallback,'projects');
 const restored=workspaceReducer(state,{type:'SET_NAV_KEY',key:fallback});
 assert.strictEqual(restored.tabs,state.tabs);assert.strictEqual(restored.layoutTree,state.layoutTree);
 assert.strictEqual(restored.viewGroups,state.viewGroups);assert.strictEqual(restored.viewInstances,state.viewInstances);
 assert.equal(r.status('example.page')?.status,'INACTIVE');
});
test('P02-06 throwing render is local and another page still renders',async()=>{
 const r=createPluginRuntime();await add(r,'example.bad',{...page(),render(){throw Error('fixture');}});await add(r,'example.good',page());
 const rows=nav.collectPrimaryPages(r);
 assert.deepEqual(nav.renderPrimaryPageSafely(rows.find(p=>p.owner==='example.bad')!),{ok:false});
 assert.deepEqual(nav.renderPrimaryPageSafely(rows.find(p=>p.owner==='example.good')!),{ok:true,node:'page'});
});
test('P02-07 V1 four nav keys roundtrip; plugin page projects to identical V1 bytes',()=>{
 const workspaceKey='a'.repeat(16)+'0123456789abcdef';
 const state={...INITIAL_STATE,mode:'live' as const,workspaceMode:'multi' as const,workspaceKey};
 const options={workspaceKey,now:()=>new Date('2026-12-15T00:00:00Z')};
 const snapshot=(key:typeof state.navKey)=>{
  const result=serializeWorkspace(workspaceReducer(state,{type:'SET_NAV_KEY',key}),options);
  assert.ok(result);return result;
 };
 for(const key of ['projects','plugins','trash','diagnostics'] as const){
  const raw=encodeSnapshot(snapshot(key));assert.equal(decodeSnapshot(raw)?.ui.navKey,key);
 }
 assert.equal(encodeSnapshot(snapshot('plugin:example.page:page')),encodeSnapshot(snapshot('projects')));
 const invalid={...snapshot('projects'),ui:{...snapshot('projects').ui,navKey:'plugin:example.page:page'}};
 assert.equal(decodeSnapshot(JSON.stringify(invalid)),null);
});

test('P02-02d descriptor accessors are rejected without invoking them; invalid trusted metadata does not downgrade',async()=>{
 const r=createPluginRuntime();let reads=0;
 const value=Object.defineProperty(page(),'title',{get(){reads++;return 'page';},enumerable:true});
 await add(r,'example.accessor',value);await add(r,'example.good',page());
 assert.deepEqual(nav.collectPrimaryPages(r).map(p=>p.owner),['example.good']);assert.equal(reads,0);
 const invalid={owner:'example.good',descriptor:{...descriptor(),title:''}};
 assert.deepEqual(candidate.collectPrimaryPages(r,[invalid]),[]);
});

// P07 changes one reserved route only: the protected manager alias remains a Core recovery destination.
test('P05B-compat / P07 protected manager canonical route remains recoverable; V1 persistence is unchanged',()=>{
 const plugins='plugin:weavespace.plugin-manager:plugins' as const;
 assert.equal(nav.resolvePrimaryNavKey([],plugins),'plugins','missing manager must retain its Core recovery route');
 assert.equal(nav.resolvePrimaryNavKey([{key:plugins,navKey:plugins}],plugins),'plugins','untrusted page identity must not redirect away from recovery');
 assert.equal(nav.resolvePrimaryNavKey([{key:plugins,navKey:'plugins'}],plugins),'plugins');
 assert.equal(nav.resolvePrimaryNavKey([{key:plugins,navKey:'plugins'},{key:plugins,navKey:'plugins'}],plugins),'plugins','ambiguous manager identity still goes to Core recovery');
 assert.equal(nav.resolvePrimaryNavKey([],'plugin:weavespace.diagnostics-page:diagnostics'),'projects');
 assert.equal(nav.resolvePrimaryNavKey([],'plugin:weavespace.trash-page:trash'),'projects');
 for(const alias of ['projects','plugins','trash','diagnostics'] as const)assert.equal(nav.persistableNavKey(alias),alias);
 for(const key of [plugins,'plugin:weavespace.diagnostics-page:diagnostics','plugin:weavespace.trash-page:trash'])assert.equal(nav.persistableNavKey(key),'projects');
});
