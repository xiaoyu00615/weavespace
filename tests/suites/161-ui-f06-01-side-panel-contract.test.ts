import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { createPluginRuntime, type PluginRuntime, type CapabilityResolution, type ResolveCapabilityOptions } from '../../packages/plugin-runtime/index.ts';
import type { PluginManifest } from '../../packages/contracts/types.ts';

const native = 'workspace.side-panel';
const legacy = 'workspace.context-panel';
type Input = { readonly visiblePaneCount: number };
type Panel = { owner:string; key:string; id:string; title:string; order:number; apiVersion:1; source:'native'|'legacy'; render(input:Input):unknown };
type RuntimePort = Pick<PluginRuntime,'providersOf'|'resolveCapability'>;
type SideModule = {
  SIDE_PANEL_CAPABILITY:string;
  collectSidePanels(runtime:RuntimePort):readonly Panel[];
  resolveSidePanelKey(panels:readonly Pick<Panel,'key'>[], requested:string|null):string|null;
  renderSidePanelSafely(panel:Pick<Panel,'render'>,input:Input):{ok:true;node:unknown}|{ok:false};
};
async function side():Promise<SideModule>{
  const url=new URL('../../apps/shell/src/capabilities/side-panels.ts',import.meta.url);
  assert.ok(existsSync(url),'UI-F06 expected missing production module: side-panels.ts');
  return import(url.href) as Promise<SideModule>;
}
const manifest=(id:string,provides:string[]=[native]):PluginManifest=>({
  id,provides,version:'0.1.0',apiVersion:'0.1',fileExtensions:[],requires:[],
  requestedPermissions:[],activationEvents:[],entrypoints:{client:'./client.tsx'},
});
const impl=(id='panel',order=0)=>({id,title:id,order,apiVersion:1,render:(_input:Input)=>id});
async function add(r:PluginRuntime,id:string,provides:string[],capabilities:Record<string,unknown>){
  assert.equal(r.register(manifest(id,provides),{capabilities}).ok,true);
  assert.equal((await r.activate(id))?.status,'ACTIVE');
}
const keys=(panels:readonly Panel[])=>panels.map(p=>p.key);

test('S01 exact declared active owner; missing/undeclared/inactive never borrowed',async()=>{
  const r=createPluginRuntime();
  await add(r,'example.good',[native],{[native]:impl()});
  await add(r,'example.missing',[native],{});
  await add(r,'example.undeclared',['file.viewer'],{[native]:impl()});
  assert.equal(r.register(manifest('example.inactive'),{capabilities:{[native]:impl()}}).ok,true);
  // Prove the real generic resolver has fallback, before requiring the new module.
  const fallback=r.resolveCapability(native,{preferPluginId:'example.missing'});
  assert.equal(fallback.ok,true);
  if(fallback.ok)assert.equal(fallback.provider.pluginId,'example.good');
  const d=await side();
  assert.equal(d.SIDE_PANEL_CAPABILITY,native);
  const p=d.collectSidePanels(r);
  assert.deepEqual(keys(p),['example.good:panel']);
  assert.deepEqual(p.map(x=>[x.owner,x.source,x.id,x.title,x.order,x.apiVersion]),[['example.good','native','panel','panel',0,1]]);
  assert.equal((await r.deactivate('example.good')).ok,true);
  assert.deepEqual(d.collectSidePanels(r),[]);
  assert.equal((await r.activate('example.good'))?.status,'ACTIVE');
  assert.deepEqual(keys(d.collectSidePanels(r)),['example.good:panel']);
});

test('S02 six owners with repeated local IDs; deterministic order, no four-panel cap',async()=>{
  const r=createPluginRuntime();
  for(const [id,order] of [['z',5],['d',0],['c',0],['b',0],['a',0],['first',-1]] as const)
    await add(r,'example.'+id,[native],{[native]:impl('same',order)});
  const d=await side();
  const expected=['example.first:same','example.a:same','example.b:same','example.c:same','example.d:same','example.z:same'];
  assert.deepEqual(keys(d.collectSidePanels(r)),expected);
  assert.deepEqual(keys(d.collectSidePanels(r)),expected);
});

test('S03 malformed and throwing providers cannot hide healthy owners',async()=>{
  const r=createPluginRuntime();
  const bad=Object.defineProperty({},'id',{get(){throw Error('private descriptor');}});
  const defs:unknown[]=[null,[],bad,{...impl(),title:' '},{...impl(),title:'x'.repeat(33)},
    impl('BAD'),impl('x'.repeat(49)),{...impl(),order:101},{...impl(),order:0.5},
    {...impl(),order:Infinity},{...impl(),apiVersion:2},{...impl(),render:null}];
  for(const [i,v] of defs.entries())await add(r,'example.bad'+i,[native],{[native]:v});
  await add(r,'example.throws',[native],{[native]:impl()});
  await add(r,'example.healthy',[native],{[native]:{...impl('healthy',-100),title:'  Healthy  '}});
  const port:RuntimePort={
    providersOf:r.providersOf,
    resolveCapability<T=unknown>(cap:string,opts?:ResolveCapabilityOptions):CapabilityResolution<T>{
      if(opts?.preferPluginId==='example.throws')throw Error('private resolver detail');
      return r.resolveCapability<T>(cap,opts);
    },
  };
  const d=await side();
  const result=d.collectSidePanels(port);
  assert.deepEqual(keys(result),['example.healthy:healthy']);
  assert.equal(result[0].title,'Healthy');
});

test('S04 five legacy owners retained; native/legacy dual owner contributes only native',async()=>{
  const r=createPluginRuntime();
  for(let i=0;i<5;i++)await add(r,'example.legacy'+i,[legacy],{[legacy]:impl('summary',i)});
  await add(r,'example.dual',[legacy,native],{[legacy]:impl('old',-100),[native]:impl('new',-1)});
  const d=await side();
  const p=d.collectSidePanels(r);
  assert.deepEqual(keys(p),['example.dual:new',...Array.from({length:5},(_,i)=>'example.legacy'+i+':summary')]);
  assert.deepEqual(p.map(x=>x.source),['native','legacy','legacy','legacy','legacy','legacy']);
  assert.deepEqual(d.renderSidePanelSafely(p[1],{visiblePaneCount:2}),{ok:true,node:'summary'});
});

test('S05 invalid/missing native declaration never silently downgrades or borrows',async()=>{
  const r=createPluginRuntime();
  await add(r,'example.invalid',[native,legacy],{[native]:{...impl(),apiVersion:2},[legacy]:impl('old')});
  await add(r,'example.missing',[native,legacy],{[legacy]:impl('old')});
  await add(r,'example.throwing',[native,legacy],{[native]:Object.defineProperty({},'id',{get(){throw Error('private');}}),[legacy]:impl('old')});
  await add(r,'example.good',[native],{[native]:impl('new')});
  await add(r,'example.old',[legacy],{[legacy]:impl('summary')});
  const d=await side();
  assert.deepEqual(keys(d.collectSidePanels(r)),['example.good:new','example.old:summary']);
});

test('S06 collection never renders; immutable allowlisted input and exact node; errors redacted',async()=>{
  const r=createPluginRuntime();
  let calls=0;
  const marker=Object.freeze({component:'synthetic full view',header:'custom',toolbar:'custom',body:'custom',input:'custom'});
  const offered={visiblePaneCount:2,path:'/private',content:'private',host:'private',sessionId:'private'};
  let seen:unknown;
  await add(r,'example.render',[native],{[native]:{...impl(),render(input:Input){calls++;seen=input;return marker;}}});
  const d=await side();
  const p=d.collectSidePanels(r);
  assert.equal(calls,0);
  assert.equal(p.length,1);
  const ok=d.renderSidePanelSafely(p[0],offered);
  assert.equal(ok.ok,true);
  if(ok.ok)assert.equal(ok.node,marker);
  assert.equal(calls,1);
  assert.deepEqual(seen,{visiblePaneCount:2});
  assert.equal(Object.isFrozen(seen),true);
  assert.deepEqual(d.renderSidePanelSafely({render(){throw Error('private error');}},offered),{ok:false});
});

test('S07 valid selection persists across order changes; missing/null/empty fall back safely',async()=>{
  const d=await side();
  const a={key:'example.a:panel'},b={key:'example.b:panel'};
  assert.equal(d.resolveSidePanelKey([a,b],b.key),b.key);
  assert.equal(d.resolveSidePanelKey([b,a],a.key),a.key);
  assert.equal(d.resolveSidePanelKey([a,b],null),a.key);
  assert.equal(d.resolveSidePanelKey([a,b],'example.missing:panel'),a.key);
  assert.equal(d.resolveSidePanelKey([],a.key),null);
  assert.equal(d.resolveSidePanelKey([],null),null);
});

test('S08 existing major rejects incompatible declaration; supported owner remains eligible',async()=>{
  const r=createPluginRuntime();
  const rejected=r.register(manifest('example.incompatible',[native+'@2']),{capabilities:{[native]:impl()}});
  assert.equal(rejected.ok,false,'existing major must reject @2 before checking new module');
  await add(r,'example.compatible',[native+'@1'],{[native]:impl()});
  assert.deepEqual(r.providersOf(native).map(x=>x.pluginId),['example.compatible']);
  const d=await side();
  assert.deepEqual(keys(d.collectSidePanels(r)),['example.compatible:panel']);
});
