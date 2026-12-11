import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,readdirSync,rmSync,realpathSync,existsSync,symlinkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import * as manager from '../../tools/release/manager.mjs';
const marker='.weavespace-store-kind.json';
function fixture(fn){
 const base=mkdtempSync(join(realpathSync.native(tmpdir()),'ws-kind-'));
 try{return fn(base);}finally{rmSync(base,{recursive:true,force:true});}
}
test('F07-01 initialize an empty store, reject cross-kind and nested store without modifying bytes',()=>fixture(base=>{
 const store=join(base,'store');mkdirSync(store);
 assert.equal(typeof manager.ensureStoreKind,'function');
 manager.ensureStoreKind(store,'development');
 const bytes=readFileSync(join(store,marker));assert.deepEqual(JSON.parse(bytes),{version:1,kind:'development'});
 manager.ensureStoreKind(store,'development');
 assert.throws(()=>manager.ensureStoreKind(store,'release'),/kind|用途/i);
 assert.throws(()=>manager.ensureStoreKind(join(store,'nested'),'development'),/nested|ancestor|kind/i);
 assert.deepEqual(readFileSync(join(store,marker)),bytes);
 assert.deepEqual(readdirSync(store),[marker]);
}));
test('F07-02 unmarked nonempty, locked, damaged and symlinked marker fail closed',()=>fixture(base=>{
 const data=join(base,'data');mkdirSync(data);writeFileSync(join(data,'workspace.json'),'sentinel');
 assert.equal(typeof manager.ensureStoreKind,'function');
 assert.throws(()=>manager.ensureStoreKind(data,'release'),/unmarked/i);
 assert.equal(existsSync(join(data,marker)),false);
 assert.equal(readFileSync(join(data,'workspace.json'),'utf8'),'sentinel');
 const locked=join(base,'locked');mkdirSync(locked);writeFileSync(join(locked,'workspace.lock'),'occupied');
 assert.throws(()=>manager.ensureStoreKind(locked,'development'),/lock|unmarked/i);
 const damaged=join(base,'damaged');mkdirSync(damaged);writeFileSync(join(damaged,marker),'{}');
 assert.throws(()=>manager.ensureStoreKind(damaged,'release'),/kind/i);
 assert.equal(readFileSync(join(damaged,marker),'utf8'),'{}');
 const foreign=join(base,'foreign');mkdirSync(foreign);const linked=join(base,'linked');mkdirSync(linked);
 symlinkSync(foreign,join(linked,marker),process.platform==='win32'?'junction':'dir');
 assert.throws(()=>manager.ensureStoreKind(linked,'release'),/kind|control|regular/i);
 assert.equal(readdirSync(foreign).length,0);
}));
test('F07-03 explicit legacy classification only marks a known unlocked store, never overwrites data or kind',()=>fixture(base=>{
 const store=join(base,'legacy');mkdirSync(store);writeFileSync(join(store,'workspace.json'),'original');
 assert.equal(typeof manager.ensureStoreKind,'function');
 assert.throws(()=>manager.ensureStoreKind(store,'development'),/unmarked/i);
 manager.ensureStoreKind(store,'development',{adoptLegacy:true});
 assert.equal(readFileSync(join(store,'workspace.json'),'utf8'),'original');
 assert.throws(()=>manager.ensureStoreKind(store,'release',{adoptLegacy:true}),/kind/i);
 const arbitrary=join(base,'arbitrary');mkdirSync(arbitrary);writeFileSync(join(arbitrary,'document.md'),'do not claim');
 assert.throws(()=>manager.ensureStoreKind(arbitrary,'release',{adoptLegacy:true}),/workspace|unmarked/i);
 assert.equal(existsSync(join(arbitrary,marker)),false);
}));
