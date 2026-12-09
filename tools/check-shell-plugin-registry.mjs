#!/usr/bin/env node
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {validateManifest,createPluginRuntime} from '../packages/plugin-runtime/index.ts';

const names=['markdown','plaintext','workspace-summary','dock-status','ai-chat','dsh-ai'];
const runtime=createPluginRuntime();
const inventory=[];
for(const name of names){
 const manifest=JSON.parse(readFileSync(new URL('../plugins/'+name+'/manifest.json',import.meta.url),'utf8'));
 const violations=validateManifest(manifest);
 assert.deepEqual(violations,[],name+' manifest must be accepted');
 assert.equal(manifest.id,'weavespace.'+name);
 const result=runtime.register(manifest);
 assert.equal(result.ok,true,name+' registration must succeed');
 inventory.push({id:manifest.id,status:result.record?.status});
}
assert.equal(runtime.list().length,names.length);
const valid=JSON.parse(readFileSync(new URL('../plugins/markdown/manifest.json',import.meta.url),'utf8'));
for(const version of ['0.1.0','1.2.3-rc.1']){
 assert.deepEqual(validateManifest({...valid,version}),[]);
}
for(const version of ['0x1x0','0.1','0.1.0.4','0'+String.fromCharCode(92)+'a1'+String.fromCharCode(92)+'b0']){
 assert.ok(validateManifest({...valid,version}).some(v=>v.field==='version'),version+' must be rejected');
}
for(const extension of ['.md','.PNG','.a_b-1']){
 assert.deepEqual(validateManifest({...valid,fileExtensions:[extension]}),[]);
}
for(const extension of ['md','xmd','..md',String.fromCharCode(92)+'xmd']){
 assert.ok(validateManifest({...valid,fileExtensions:[extension]}).some(v=>v.field==='fileExtensions'),extension+' must be rejected');
}
console.log(JSON.stringify({inventory},null,2));
console.log('BUILTIN_MANIFEST_REGISTRATION: PASS (browser composition is verified separately)');
