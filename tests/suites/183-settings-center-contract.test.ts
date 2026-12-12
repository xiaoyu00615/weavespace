import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createPluginRuntime,type PluginRuntime} from '../../packages/plugin-runtime/index.ts';
import type {PluginManifest} from '../../packages/contracts/types.ts';
import {collectSidePanels} from '../../apps/shell/src/capabilities/side-panels.ts';
import {collectSettingsPages,resolveSettingsKey,renderSettingsSafely,SETTINGS_PAGE_CAPABILITY as settings} from '../../apps/shell/src/capabilities/settings-pages.ts';
const side='workspace.side-panel';
const manifest=(id:string,provides:string[]):PluginManifest=>({id,provides,version:'0.1.0',apiVersion:'0.1',fileExtensions:[],requires:[],requestedPermissions:[],activationEvents:[],entrypoints:{client:'./client.tsx'}});
async function add(r:PluginRuntime,id:string,order:number,contribution?:unknown,declare=contribution!==undefined){
 const capabilities:Record<string,unknown>={[side]:{id:'panel',title:id,order,apiVersion:1,render:()=>null}};
 if(contribution!==undefined)capabilities[settings]=contribution;
 assert.equal(r.register(manifest(id,declare?[side,settings]:[side]),{capabilities}).ok,true);
 assert.equal((await r.activate(id))?.status,'ACTIVE');
}
test('SET01 exact Dock order and identity with empty slots, even beyond four panels',async()=>{
 const r=createPluginRuntime();let calls=0;
 const view={apiVersion:1,panelId:'panel',render:()=>{calls++;return 'settings';}};
 await add(r,'example.z',5,view);await add(r,'example.b',0);await add(r,'example.a',0,view);
 await add(r,'example.c',0);await add(r,'example.d',0);await add(r,'example.first',-1);
 const panels=collectSidePanels(r),entries=collectSettingsPages(r,panels);
 assert.equal(entries.length,6);
 assert.deepEqual(entries.map(e=>[e.key,e.owner,e.title,e.order]),panels.map(p=>[p.key,p.owner,p.title,p.order]));
 assert.deepEqual(entries.map(e=>e.status),['empty','ready','empty','empty','empty','ready']);
 assert.equal(calls,0);assert.ok(Object.isFrozen(entries));assert.ok(entries.every(Object.isFrozen));
 assert.deepEqual(renderSettingsSafely(entries[1]),{ok:true,node:'settings'});assert.equal(calls,1);
 const reversed=[...panels].reverse();assert.deepEqual(collectSettingsPages(r,reversed).map(e=>e.key),reversed.map(p=>p.key),'no independent sort');
});
test('SET02 declared missing or malformed settings never borrow from another owner; undeclared remains empty',async()=>{
 const r=createPluginRuntime();const valid={apiVersion:1,panelId:'panel',render:()=> 'owner only'};
 await add(r,'example.good',0,valid);
 await add(r,'example.missing',1,undefined,true);
 await add(r,'example.wrong',2,{...valid,panelId:'other'});
 await add(r,'example.bad',3,{...valid,apiVersion:2});
 await add(r,'example.undeclared',4,valid,false);
 await add(r,'example.throw',5,{get apiVersion(){throw Error('private data');}});
 const fallback=r.resolveCapability(settings,{preferPluginId:'example.missing'});
 assert.equal(fallback.ok,true);if(fallback.ok)assert.equal(fallback.provider.pluginId,'example.good');
 const e=collectSettingsPages(r,collectSidePanels(r));
 assert.deepEqual(e.map(p=>p.status),['ready','unavailable','unavailable','unavailable','empty','unavailable']);
 assert.deepEqual(renderSettingsSafely(e[1]),{ok:false});
});
test('SET03 lifecycle projection and stable selected key; no new slot for a settings-only provider',async()=>{
 const r=createPluginRuntime();await add(r,'example.a',0);await add(r,'example.b',1,{apiVersion:1,panelId:'panel',render(){throw Error('private');}});
 assert.equal(r.register(manifest('example.settings-only',[settings]),{capabilities:{[settings]:{apiVersion:1,panelId:'panel',render:()=>null}}}).ok,true);
 await r.activate('example.settings-only');
 const get=()=>collectSettingsPages(r,collectSidePanels(r));
 assert.deepEqual(get().map(e=>e.key),['example.a:panel','example.b:panel']);
 assert.equal(resolveSettingsKey(get(),'example.b:panel'),'example.b:panel');
 assert.deepEqual(renderSettingsSafely(get()[1]),{ok:false});
 assert.equal((await r.deactivate('example.a')).ok,true);
 assert.equal(resolveSettingsKey(get(),'example.b:panel'),'example.b:panel');
 assert.equal((await r.deactivate('example.b')).ok,true);
 assert.equal(resolveSettingsKey(get(),'example.b:panel'),null);
 assert.equal((await r.activate('example.a'))?.status,'ACTIVE');
 assert.equal(resolveSettingsKey(get(),'example.b:panel'),'example.a:panel');
});
