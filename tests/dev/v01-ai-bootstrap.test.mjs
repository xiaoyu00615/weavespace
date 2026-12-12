import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,mkdirSync,rmSync,readdirSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createBootstrapStore,selectProjects,validateBootstrap} from '../../tools/dev/v01-ai-bootstrap.mjs';
import {parseDevArgs} from '../../tools/dev/v01-config.mjs';
const config={version:1,projects:[{projectId:'a',rootToken:'1:2:3'}],catalog:[]};
function fixture(fn){
 const base=mkdtempSync(join(tmpdir(),'ws-ai-bootstrap-'));const store=join(base,'store'),other=join(base,'other'),repo=join(base,'repo');
 for(const p of [store,other,repo])mkdirSync(p);
 const data=new Map();let fail=false;
 const vault={read:k=>data.get(k)??null,write:(k,v)=>{if(fail)return false;data.set(k,v);return true;},remove:k=>data.delete(k)};
 try{return fn({store,other,repo,vault,data,fail(){fail=true;}});}finally{rmSync(base,{recursive:true,force:true});}
}
test('BOOT01 requires explicit eligible selection; never selects all implicitly',()=>{
 const list=[{projectId:'a'},{projectId:'b'},{projectId:'c'}];
 assert.deepEqual(selectProjects('3, 1',list),['c','a']);
 for(const input of ['','all','0','4','1,1','1,','-1','1.2'])assert.throws(()=>selectProjects(input,list));
 assert.throws(()=>validateBootstrap({...config,catalog:[{}]}));
 assert.deepEqual(selectProjects('NONE',list),[]);
 assert.deepEqual(selectProjects('NONE',[]),[]);
 assert.throws(()=>selectProjects('0',[]));
 assert.deepEqual(validateBootstrap({...config,projects:[]}),{...config,projects:[]});
 assert.throws(()=>validateBootstrap({...config,projects:[...config.projects,...config.projects]}));
 assert.throws(()=>validateBootstrap({...config,apiKey:'synthetic'}));
});
test('BOOT02 core startup is opt-out; explicit AI mode reuses same external store',()=>fixture(f=>{
 const core=parseDevArgs(['all','--store',f.store],f.repo);
 const ai=parseDevArgs(['ai','--store',f.store],f.repo);
 assert.equal(core.bootstrap,false);assert.equal(ai.bootstrap,true);
 assert.equal(ai.mode,'all');assert.equal(ai.store,core.store);
 assert.equal(parseDevArgs(['ai-host','--store',f.store],f.repo).mode,'host');
 assert.equal(parseDevArgs(['ai-init','--store',f.store],f.repo).mode,'ai-init');
 assert.throws(()=>parseDevArgs(['ai','--store',f.store,'--ai-config',join(f.other,'file.json')],f.repo));
}));
test('BOOT03 repeatable receipt-authenticated config, separate store and explicit replacement',()=>fixture(f=>{
 const s=createBootstrapStore(f.store,f.vault);
 assert.equal(s.exists(),false);assert.throws(()=>s.load());
 s.save(config);
 assert.equal(s.exists(),true);assert.deepEqual(JSON.parse(s.load()),config);
 assert.deepEqual(JSON.parse(createBootstrapStore(f.store,f.vault).load()),config);
 assert.throws(()=>createBootstrapStore(f.other,f.vault).load());
 const replacement={...config,projects:[{projectId:'b',rootToken:'4:5:6'}]};
 s.save(replacement);assert.deepEqual(JSON.parse(s.load()),replacement);
 assert.equal(readdirSync(f.store).length,2);
}));
test('CFG07-BOOT08 explicit empty authorization survives reopening without implicit project grants',()=>fixture(f=>{
 const s=createBootstrapStore(f.store,f.vault);
 const zero={...config,projects:selectProjects('NONE',[{projectId:'a'}])};
 s.save(zero);
 assert.deepEqual(JSON.parse(createBootstrapStore(f.store,f.vault).load()),zero);
 assert.equal(zero.projects.length,0);
 s.save(config);
 assert.deepEqual(JSON.parse(s.load()).projects,config.projects);
 s.save(zero);
 assert.deepEqual(JSON.parse(s.load()).projects,[]);
}));
test('BOOT04 live Host lock blocks write; rejected receipt commit preserves old config',()=>fixture(f=>{
 const s=createBootstrapStore(f.store,f.vault);s.save(config);
 const lock=join(f.store,'workspace.lock');writeFileSync(lock,'owned lock');
 assert.throws(()=>s.save(config),/Close Host/);assert.equal(readdirSync(f.store).length,2);
 rmSync(lock);f.fail();
 assert.throws(()=>s.save({...config,projects:[{projectId:'b',rootToken:'4:5:6'}]}));
 assert.deepEqual(JSON.parse(s.load()),config);
}));
test('BOOT05 modified authorization cannot be loaded',()=>fixture(f=>{
 const s=createBootstrapStore(f.store,f.vault);s.save(config);
 const file=join(f.store,readdirSync(f.store)[0]);
 writeFileSync(file,JSON.stringify({...config,projects:[{projectId:'foreign',rootToken:'4:5:6'}]}));
 assert.throws(()=>s.load());
 rmSync(file);assert.throws(()=>s.load());
}));

test('F07-04 release and development AI bootstrap receipts never substitute for each other',()=>fixture(f=>{
 const dev=createBootstrapStore(f.store,f.vault);
 const formal=createBootstrapStore(f.store,f.vault,{kind:'release'});
 dev.save(config);assert.equal(formal.exists(),false);assert.throws(()=>formal.load());
 const releaseConfig={...config,projects:[{projectId:'release-only',rootToken:'4:5:6'}]};
 formal.save(releaseConfig);
 assert.deepEqual(JSON.parse(dev.load()),config);
 assert.deepEqual(JSON.parse(formal.load()),releaseConfig);
 assert.equal(f.data.size,2);
 assert.ok(readdirSync(f.store).some(x=>x.startsWith('ai-release-bootstrap-')));
 assert.ok(readdirSync(f.store).some(x=>x.startsWith('ai-dev-bootstrap-')));
 assert.throws(()=>createBootstrapStore(f.store,f.vault,{kind:'unknown'}));
}));
