import assert from 'node:assert/strict';
import {test} from 'node:test';
import type {PreferenceStorage} from '../../apps/shell/src/preferences/workbench-preferences.ts';

type Position='top'|'bottom';
type Preference={readonly key:string;readonly position:Position;readonly hidden:boolean};
type Page={readonly owner:string;readonly key:string;readonly navKey:string;readonly id:string;readonly title:string;readonly position:Position;readonly order:number;readonly iconPath?:string};
type Row=Page&{readonly kind:'core'|'plugin';readonly available:boolean;readonly hidden:boolean;readonly visible:boolean;readonly configurable:boolean;readonly protected:boolean;readonly canHide:boolean;readonly canMoveGroup:boolean;readonly canReorder:boolean};
type NavigationModelApi={projectNavigationItems(active:readonly Page[],installed:readonly Page[],preferences?:readonly Preference[]):readonly Row[]};
type NavigationPreferenceApi={readNavigationPreferences(storage:PreferenceStorage|null):readonly Preference[];writeNavigationPreferences(storage:PreferenceStorage|null,items:readonly Preference[],allowedKeys:readonly string[]):boolean};
const modelPath='../../apps/shell/src/navigation/navigation-model.ts';
const preferencesPath='../../apps/shell/src/preferences/navigation-preferences.ts';
async function model():Promise<NavigationModelApi>{
 const loaded=await import(modelPath).catch(()=>null);
 assert.ok(loaded,'P03 navigation-model.ts is not implemented yet');
 const api=loaded as unknown as NavigationModelApi;
 assert.equal(typeof api.projectNavigationItems,'function','P03 projection API is missing');
 return api;
}
async function preferenceApi():Promise<NavigationPreferenceApi>{
 const loaded=await import(preferencesPath).catch(()=>null);
 assert.ok(loaded,'P03 navigation-preferences.ts is not implemented yet');
 const api=loaded as unknown as NavigationPreferenceApi;
 assert.equal(typeof api.readNavigationPreferences,'function');
 assert.equal(typeof api.writeNavigationPreferences,'function');
 return api;
}
function page(owner:string,id:string,title:string,position:Position='top',order=0,navKey?:string):Page{
 const key='plugin:'+owner+':'+id;
 return {owner,key,navKey:navKey??key,id,title,position,order};
}
class MemoryStorage implements PreferenceStorage{
 readonly values=new Map<string,string>();
 getItem(key:string){return this.values.get(key)??null;}
 setItem(key:string,value:string){this.values.set(key,value);}
}
const KEY='ws:preferences:v1:primary-navigation';
const profile=page('weavespace.profile','profile','个人资料','bottom',0);
const diagnostics=page('weavespace.diagnostics-page','diagnostics','诊断','top',3,'diagnostics');

test('P03-01 default projection preserves legacy core order and stable navigation identities',async()=>{
 const api=await model();
 const rows=api.projectNavigationItems([],[],[]);
 assert.deepEqual(rows.map(r=>[r.key,r.navKey,r.title,r.position]),[
  ['projects','projects','项目','top'],
  ['trash','trash','回收区','top'],
  ['plugins','plugins','插件','top'],
  ['diagnostics','diagnostics','诊断','top'],
 ]);
 assert.ok(rows.every(r=>r.kind==='core'&&!r.hidden));
 assert.ok(rows.filter(r=>r.key!=='diagnostics'&&r.key!=='trash').every(r=>r.available&&r.visible));
 assert.equal(rows.find(r=>r.key==='diagnostics')?.available,false);
 assert.equal(rows.find(r=>r.key==='diagnostics')?.visible,false);
 assert.ok(api.projectNavigationItems([diagnostics],[diagnostics]).filter(r=>r.key!=='trash').every(r=>r.available&&r.visible));
 assert.equal(rows.find(r=>r.key==='projects')?.protected,true);
 assert.equal(rows.find(r=>r.key==='plugins')?.protected,true);
});

test('P03-02 active trusted, active legacy and installed inactive pages remain distinct',async()=>{
 const api=await model();
 const legacy=page('example.legacy','notes','旧版页面','top',3);
 const inactive=page('example.inactive','reports','停用页面','bottom',2);
 const trashAlias=page('weavespace.trash-page','trash','回收区别名','top',1,'trash');
 const rows=api.projectNavigationItems([profile,legacy,trashAlias],[profile,inactive,trashAlias]);
 const activeProfile=rows.find(r=>r.key===profile.key);
 const activeLegacy=rows.find(r=>r.key===legacy.key);
 const stopped=rows.find(r=>r.key===inactive.key);
 assert.ok(activeProfile);assert.equal(activeProfile.available,true);assert.equal(activeProfile.configurable,true);
 assert.ok(activeLegacy);assert.equal(activeLegacy.available,true);assert.equal(activeLegacy.configurable,false);
 assert.ok(stopped);assert.equal(stopped.available,false);assert.equal(stopped.visible,false);assert.equal(stopped.configurable,true);
 assert.ok(rows.every(r=>!Object.hasOwn(r,'render')),'projection must never expose executable render functions');
 assert.equal(rows.filter(r=>r.key==='trash').length,1,'core alias and legacy core row must not duplicate');
});

test('P03-03 trusted preferences reorder, hide and move pages while project stays pinned',async()=>{
 const api=await model();
 const prefs:Preference[]=[
  {key:'plugins',position:'top',hidden:false},
  {key:'diagnostics',position:'top',hidden:false},
  {key:profile.key,position:'top',hidden:false},
  {key:'trash',position:'bottom',hidden:true},
 ];
 const rows=api.projectNavigationItems([profile,diagnostics],[profile,diagnostics],prefs);
 assert.deepEqual(rows.filter(r=>r.position==='top'&&r.visible).map(r=>r.key),[
  'projects','plugins','diagnostics',profile.key,
 ]);
 const trash=rows.find(r=>r.key==='trash');
 assert.ok(trash);assert.equal(trash.position,'bottom');assert.equal(trash.hidden,true);assert.equal(trash.visible,false);
 assert.equal(rows.find(r=>r.key==='projects')?.position,'top');
 assert.equal(rows.find(r=>r.key==='plugins')?.position,'top');
});

test('P03-04 duplicate, unknown and protected preference entries fail closed',async()=>{
 const api=await model();
 const prefs:Preference[]=[
  {key:'projects',position:'bottom',hidden:true},
  {key:'plugins',position:'bottom',hidden:true},
  {key:'plugin:example.unknown:page',position:'top',hidden:true},
  {key:profile.key,position:'top',hidden:true},
  {key:profile.key,position:'bottom',hidden:false},
 ];
 const rows=api.projectNavigationItems([profile],[profile],prefs);
 const projects=rows.find(r=>r.key==='projects'),plugins=rows.find(r=>r.key==='plugins'),profileRow=rows.find(r=>r.key===profile.key);
 assert.ok(projects&&plugins&&profileRow);
 assert.equal(projects.position,'top');assert.equal(projects.hidden,false);assert.equal(projects.visible,true);
 assert.equal(plugins.position,'top');assert.equal(plugins.hidden,false);assert.equal(plugins.visible,true);
 assert.equal(profileRow.position,'bottom');assert.equal(profileRow.hidden,false);assert.equal(profileRow.visible,true);
 assert.equal(rows.some(r=>r.key==='plugin:example.unknown:page'),false);
});

test('P03-05 hiding a rail entry does not deactivate its active provider',async()=>{
 const api=await model();
 const rows=api.projectNavigationItems([profile],[profile],[{key:profile.key,position:'bottom',hidden:true}]);
 const row=rows.find(r=>r.key===profile.key);
 assert.ok(row);assert.equal(row.available,true);assert.equal(row.hidden,true);assert.equal(row.visible,false);
 assert.equal(row.navKey,profile.key,'hidden page retains its canonical route for commands and business links');
});

test('P03-06 preference codec roundtrips one bounded key without touching other preferences',async()=>{
 const api=await preferenceApi(),storage=new MemoryStorage();
 storage.setItem('ws:preferences:v1:plugins','{"version":1,"overrides":{"weavespace.markdown":false}}');
 const items:Preference[]=[
  {key:'plugins',position:'top',hidden:false},
  {key:'trash',position:'bottom',hidden:true},
  {key:profile.key,position:'top',hidden:false},
 ];
 const allowed=['plugins','trash',profile.key];
 assert.equal(api.writeNavigationPreferences(storage,items,allowed),true);
 assert.deepEqual(api.readNavigationPreferences(storage),items);
 assert.equal(storage.getItem('ws:preferences:v1:plugins'),'{"version":1,"overrides":{"weavespace.markdown":false}}');
 assert.deepEqual(JSON.parse(storage.getItem(KEY)!),{version:1,items});
});

test('P03-07 malformed, duplicate, oversized, unknown and protected preferences fail closed',async()=>{
 const api=await preferenceApi(),storage=new MemoryStorage();
 const valid:Preference={key:'trash',position:'top',hidden:false};
 const duplicate=[valid,valid],allowed=['trash','plugins',profile.key];
 for(const raw of [
  '{',
  'x'.repeat(8193),
  JSON.stringify({version:2,items:[valid]}),
  JSON.stringify({version:1,items:[{...valid,extra:true}]}),
  JSON.stringify({version:1,items:[valid,valid]}),
  JSON.stringify({version:1,items:[{key:'projects',position:'bottom',hidden:true}]}),
  JSON.stringify({version:1,items:[{key:'plugins',position:'bottom',hidden:true}]}),
  JSON.stringify({version:1,items:Array.from({length:33},(_,i)=>({key:'plugin:example.p'+i+':page',position:'top',hidden:false}))}),
 ]){storage.setItem(KEY,raw);assert.deepEqual(api.readNavigationPreferences(storage),[]);}
 assert.equal(api.writeNavigationPreferences(storage,duplicate,allowed),false);
 assert.equal(api.writeNavigationPreferences(storage,[{key:'projects',position:'top',hidden:false}],allowed),false);
 assert.equal(api.writeNavigationPreferences(storage,[{key:'plugins',position:'bottom',hidden:true}],allowed),false);
 assert.equal(api.writeNavigationPreferences(storage,[{key:'plugin:example.unknown:page',position:'top',hidden:false}],allowed),false);
});

test('P03-08 stale uninstalled keys are safely read but cannot be re-persisted',async()=>{
 const api=await preferenceApi(),storage=new MemoryStorage();
 const stale:Preference={key:'plugin:example.removed:page',position:'top',hidden:true};
 storage.setItem(KEY,JSON.stringify({version:1,items:[stale]}));
 assert.deepEqual(api.readNavigationPreferences(storage),[stale]);
 assert.equal(api.writeNavigationPreferences(storage,[stale],['trash','diagnostics']),false);
});

test('P03-09 unavailable preference storage never throws or claims a write',async()=>{
 const api=await preferenceApi();
 const broken:PreferenceStorage={getItem(){throw Error('blocked');},setItem(){throw Error('blocked');}};
 assert.deepEqual(api.readNavigationPreferences(broken),[]);
 assert.equal(api.writeNavigationPreferences(broken,[{key:'trash',position:'top',hidden:false}],['trash']),false);
 assert.equal(api.writeNavigationPreferences(null,[],[]),false);
});
