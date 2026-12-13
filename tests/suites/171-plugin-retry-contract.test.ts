import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {createPluginRuntime} from '../../packages/plugin-runtime/index.ts';
import {validateManifest} from '../../packages/plugin-runtime/manifest.ts';
import type {PluginManifest} from '../../packages/contracts/types.ts';

const base=JSON.parse(readFileSync(new URL('../../plugins/markdown/manifest.json',import.meta.url),'utf8')) as PluginManifest;
const manifest=(id:string,patch:Partial<PluginManifest>={}):PluginManifest=>({...base,id,requires:[],...patch});
for(const [kind,patch,code] of [
 ['api',{apiVersion:'999'},'ERR_PLUGIN_INCOMPATIBLE'],
 ['capability',{provides:['file.viewer@999']},'ERR_CAPABILITY_INCOMPATIBLE'],
] as const){
 test('F04-01 permanent incompatibility '+kind+' never activates or publishes ACTIVE',async()=>{
  const rt=createPluginRuntime();let activations=0;const events:string[]=[];
  const m=manifest('probe.incompatible',{...patch, ...('provides' in patch?{provides:[...patch.provides]}:{})} as Partial<PluginManifest>);
  rt.subscribeLifecycle(e=>events.push(e.status));
  const reg=rt.register(m,{activate:()=>{activations++;},capabilities:{'file.viewer':{}}});
  assert.equal(reg.ok,false);assert.equal(reg.errorCode,code);
  for(let i=0;i<2;i++){
   const r=await rt.activate(m.id);assert.equal(r?.status,'BLOCKED_DEPENDENCY');assert.equal(r?.lastErrorCode,code);
   assert.ok(r?.lastErrorMessage);assert.ok(r?.lastErrorAt);
  }
  assert.equal(activations,0);assert.deepEqual(events,['BLOCKED_DEPENDENCY']);
  assert.deepEqual(rt.providersOf('file.viewer'),[]);assert.equal(rt.resolveCapability('file.viewer').ok,false);
 });
}
test('F04-02 missing dependency remains retryable and successful retry clears all stale diagnostic fields',async()=>{
 const rt=createPluginRuntime();let activations=0;
 const m=manifest('probe.consumer',{requires:['probe.provider']});
 assert.equal(rt.register(m,{activate:()=>{activations++;},capabilities:{'file.viewer':{}}}).ok,true);
 const blocked=await rt.activate(m.id);
 assert.equal(blocked?.status,'BLOCKED_DEPENDENCY');assert.equal(blocked?.lastErrorCode,'ERR_PLUGIN_DEPENDENCY_MISSING');assert.ok(blocked?.lastErrorAt);assert.ok(blocked?.lastErrorMessage);assert.equal(activations,0);
 assert.equal(rt.register(manifest('probe.provider'),{}).ok,true);
 assert.equal((await rt.activate('probe.provider'))?.status,'ACTIVE');
 const r=await rt.activate(m.id);assert.equal(r?.status,'ACTIVE');assert.equal(activations,1);
 assert.equal(r.lastErrorCode,undefined);assert.equal(r.lastErrorAt,undefined);assert.equal(r.lastErrorMessage,undefined);
 assert.equal(rt.resolveCapability('file.viewer',{preferPluginId:m.id}).ok,true);
});
test('F04-03 quarantine recovery retains real failure until successful retry',async()=>{
 const rt=createPluginRuntime();let attempts=0;const m=manifest('probe.crash');
 assert.equal(rt.register(m,{activate:()=>{if(++attempts===1)throw Error('first failure');}}).ok,true);
 const first=await rt.activate(m.id);assert.equal(first?.status,'QUARANTINED');assert.equal(first?.lastErrorMessage,'first failure');assert.ok(first?.lastErrorAt);
 const next=await rt.activate(m.id);assert.equal(next?.status,'ACTIVE');assert.equal(attempts,2);
 assert.equal(next.lastErrorCode,undefined);assert.equal(next.lastErrorMessage,undefined);assert.equal(next.lastErrorAt,undefined);
});
test('F04-04 metadata schema and runtime agree on optional strings, whitespace and Unicode code-point limits',()=>{
 const schema=JSON.parse(readFileSync(new URL('../../contracts/schemas/plugin-manifest.schema.json',import.meta.url),'utf8'));
 for(const [field,max] of [['displayName',64],['description',180]] as const){
  const rule=schema.properties[field];assert.equal(rule.minLength,1);assert.equal(rule.maxLength,max);
  assert.ok(!schema.required.includes(field));
  assert.equal(validateManifest({...base,[field]:undefined}).some(v=>v.field===field),false);
  assert.equal(typeof rule.pattern,'string','schema must reject whitespace-only strings');
  const pattern=new RegExp(rule.pattern,'u');
  for(const [value,valid] of [['',false],[' \t\n',false],['\u00a0\u3000\ufeff',false],['中文',true],['😀'.repeat(max),true],['😀'.repeat(max+1),false],[' x ',true]] as const){
   const schemaValid=[...value].length>=rule.minLength&&[...value].length<=rule.maxLength&&pattern.test(value);
   assert.equal(schemaValid,valid,field+' schema '+JSON.stringify(value));
   assert.equal(!validateManifest({...base,[field]:value}).some(v=>v.field===field),valid,field+' runtime');
  }
 }
});
