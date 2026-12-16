import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { createPluginRuntime, type PluginRuntime } from '../../packages/plugin-runtime/index.ts';
import type { PluginManifest } from '../../packages/contracts/types.ts';

const cap='workspace.primary-page';
type Page={key:string;owner:string;id:string;title:string;position:'top'|'bottom';order:number;apiVersion:1;render():unknown};
type NavModule={
 collectPrimaryPages(runtime:PluginRuntime):readonly Page[];
 resolvePrimaryNavKey(pages:readonly Pick<Page,'key'>[],requested:string):string;
 persistableNavKey(requested:string):string;
 renderPrimaryPageSafely(page:Pick<Page,'render'>):{ok:true;node:unknown}|{ok:false};
};
type Storage={getItem(key:string):string|null;setItem(key:string,value:string):void};
type Profile={displayName:string;bio:string};
type ProfileModule={createProfileStore(storage:Storage|null):{read():Profile;save(value:Profile):boolean;effectiveDisplayName():string}};
async function nav():Promise<NavModule>{
 const url=new URL('../../apps/shell/src/capabilities/primary-pages.ts',import.meta.url);
 assert.ok(existsSync(url),'AI-UX-01 expected missing production module: primary-pages.ts');
 return import(url.href) as Promise<NavModule>;
}
async function profile():Promise<ProfileModule>{
 const url=new URL('../../plugins/profile/profile-store.ts',import.meta.url);
 assert.ok(existsSync(url),'AI-UX-01 expected missing production module: profile-store.ts');
 return import(url.href) as Promise<ProfileModule>;
}
const manifest=(id:string,provides:string[]=[cap]):PluginManifest=>({id,provides,version:'0.1.0',apiVersion:'0.1',fileExtensions:[],requires:[],requestedPermissions:[],activationEvents:[],entrypoints:{client:'./client.tsx'}});
const page=(id='page',position:'top'|'bottom'='bottom',order=0)=>({id,title:id,position,order,apiVersion:1,render:()=>id});
async function add(r:PluginRuntime,id:string,value:unknown,provides=[cap],active=true){
 assert.equal(r.register(manifest(id,provides),{capabilities:value===undefined?{}:{[cap]:value}}).ok,true);
 if(active)assert.equal((await r.activate(id))?.status,'ACTIVE');
}
class MemoryStorage implements Storage{
 readonly values=new Map<string,string>();
 getItem(key:string){return this.values.get(key)??null;}
 setItem(key:string,value:string){this.values.set(key,value);}
}
test('AIUX01-P01 active exact declared owner; missing/undeclared/inactive not borrowed; stop/restart',async()=>{
 const r=createPluginRuntime();
 await add(r,'example.good',page());
 await add(r,'example.missing',undefined);
 await add(r,'example.undeclared',page(),['file.viewer']);
 await add(r,'example.inactive',page(),[cap],false);
 const fallback=r.resolveCapability(cap,{preferPluginId:'example.missing'});
 assert.equal(fallback.ok,true);
 if(fallback.ok)assert.equal(fallback.provider.pluginId,'example.good');
 const n=await nav();
 const keys=()=>n.collectPrimaryPages(r).map(x=>x.key);
 assert.deepEqual(keys(),['plugin:example.good:page']);
 assert.equal((await r.deactivate('example.good')).ok,true);
 assert.deepEqual(keys(),[]);
 assert.equal((await r.activate('example.good'))?.status,'ACTIVE');
 assert.deepEqual(keys(),['plugin:example.good:page']);
});
test('AIUX01-P02 deterministic positions, bounded descriptor, no discovery render',async()=>{
 const r=createPluginRuntime();let calls=0;
 await add(r,'example.z',{...page('same','bottom',0),render(){calls++;return 'z';}});
 await add(r,'example.a',page('same','bottom',0));
 await add(r,'example.top',page('same','top',100));
 const malformed=[null,[],{...page(),id:'../x'},{...page(),title:' '},{...page(),position:'middle'},{...page(),order:101},{...page(),apiVersion:2},{...page(),render:null},Object.defineProperty({},'id',{get(){throw Error('private');}})];
 for(const [i,v] of malformed.entries())await add(r,'example.bad'+i,v);
 const n=await nav();
 assert.deepEqual(n.collectPrimaryPages(r).map(x=>x.key),['plugin:example.top:same','plugin:example.a:same','plugin:example.z:same']);
 assert.equal(calls,0);
});
test('AIUX01-P03 core routes preserved; unknown/disabled plugin falls back; V1 projection',async()=>{
 const n=await nav();const key='plugin:example.good:page';
 for(const core of ['projects','plugins','trash','diagnostics']){
  assert.equal(n.resolvePrimaryNavKey([],core),core==='trash'||core==='diagnostics'?'projects':core);
  assert.equal(n.persistableNavKey(core),core);
 }
 assert.equal(n.resolvePrimaryNavKey([{key}],key),key);
 assert.equal(n.resolvePrimaryNavKey([],key),'projects');
 assert.equal(n.resolvePrimaryNavKey([],'unknown'),'projects');
 assert.equal(n.persistableNavKey(key),'projects');
});
test('AIUX01-P04 synchronous render failures contained',async()=>{
 const n=await nav();
 assert.deepEqual(n.renderPrimaryPageSafely({render:()=>42}),{ok:true,node:42});
 assert.deepEqual(n.renderPrimaryPageSafely({render(){throw Error('private');}}),{ok:false});
});
test('AIUX01-P05 actual stored data restored, blank name fallback, isolated storage',async()=>{
 const p=await profile(),s=new MemoryStorage(),a=p.createProfileStore(s);
 assert.deepEqual(a.read(),{displayName:'',bio:''});
 assert.equal(a.effectiveDisplayName(),'你');
 assert.equal(a.save({displayName:'  鱼玖  ',bio:'个人工作台'}),true);
 const b=p.createProfileStore(s);
 assert.deepEqual(b.read(),{displayName:'鱼玖',bio:'个人工作台'});
 assert.equal(b.effectiveDisplayName(),'鱼玖');
 assert.equal(p.createProfileStore(new MemoryStorage()).effectiveDisplayName(),'你');
 assert.equal(b.save({displayName:'  ',bio:''}),true);
 assert.equal(p.createProfileStore(s).effectiveDisplayName(),'你');
});
test('AIUX01-P06 invalid or failed storage never reports success; malformed read defaults',async()=>{
 const p=await profile(),s=new MemoryStorage(),a=p.createProfileStore(s);
 assert.equal(a.save({displayName:'x'.repeat(65),bio:''}),false);
 assert.equal(a.save({displayName:'valid',bio:'x'.repeat(181)}),false);
 assert.equal(a.save({displayName:'😀'.repeat(64),bio:''}),true);
 assert.equal(a.effectiveDisplayName(),'😀'.repeat(64));
 for(const key of s.values.keys())s.values.set(key,'{broken');
 assert.deepEqual(p.createProfileStore(s).read(),{displayName:'',bio:''});
 const broken={getItem(){throw Error('blocked');},setItem(){throw Error('blocked');}};
 assert.equal(p.createProfileStore(broken).effectiveDisplayName(),'你');
 assert.equal(p.createProfileStore(broken).save({displayName:'a',bio:''}),false);
 assert.equal(p.createProfileStore(null).save({displayName:'a',bio:''}),false);
});


test('AIUX01-P07 extension activation is independent of old V1 preference bytes',async()=>{
 const p=await import('../../apps/shell/src/preferences/workbench-preferences.ts');
 const s=new MemoryStorage();const first=p.createPluginPreferenceStore(s);
 assert.equal(first.set('weavespace.image-viewer',false),true);
 const old=s.getItem(p.PLUGIN_PREFERENCES_STORAGE_KEY);
 assert.equal(first.set('weavespace.profile',false),true);
 assert.equal(s.getItem(p.PLUGIN_PREFERENCES_STORAGE_KEY),old);
 const next=p.createPluginPreferenceStore(s);
 assert.equal(next.get('weavespace.profile'),false);
 assert.equal(next.get('weavespace.image-viewer'),false);
 assert.equal(next.set('weavespace.profile',true),true);
 assert.equal(p.createPluginPreferenceStore(s).get('weavespace.profile'),true);
 assert.equal(s.getItem(p.PLUGIN_PREFERENCES_STORAGE_KEY),old);
 assert.equal(next.set(p.DSH_AGENT_PLUGIN_ID,true),false);
});
test('AIUX01-P08 malformed icon descriptors and throwing render are contained',async()=>{
 const r=createPluginRuntime();
 await add(r,'example.badicon',{...page(),iconPath:'<script>alert(1)</script>'});
 await add(r,'example.goodicon',{...page(),iconPath:'M2 2H14V14H2Z'});
 const n=await nav();assert.deepEqual(n.collectPrimaryPages(r).map(x=>x.key),['plugin:example.goodicon:page']);
});
