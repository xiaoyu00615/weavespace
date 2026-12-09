/**
 * REL-FINAL-03A: isolated RED expectations against the actual release manager.
 * Fake build writes inert markers at the production output paths; production
 * verifyRelease is used. No generated marker is executed or loaded.
 */
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync,existsSync,realpathSync,unlinkSync} from 'node:fs';
import {join,dirname} from 'node:path';
import {tmpdir} from 'node:os';
import {createReleaseManager,verifyRelease,outsideInstall} from '../../tools/release/manager.mjs';
import {currentAgentStatus} from '../../apps/server/src/ai-agent-status.ts';

const OUTPUTS=[
 'apps/shell/dist/index.html',
 'apps/shell/node_modules/vite/bin/vite.js',
 'packages/storage/native/windows/build/Release/ai_session_native.node',
 'packages/ai/native/windows/build/Release/ai_credential_vault.node',
];
const marker='fixture-output-v1';
const altered='fixture-output-v2';
function git(cwd,...args){
 return execFileSync('git',args,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe'],windowsHide:true}).trim();
}
function fixture(fn){
 const base=mkdtempSync(join(realpathSync.native(tmpdir()),'ws-r3a-'));
 const root=join(base,'app'),source=join(base,'source'),data=join(base,'data');
 let builds=0,fail=false;
 try{
  mkdirSync(source);mkdirSync(data);writeFileSync(join(data,'sentinel'),'external user data');
  git(source,'init','-b','release/stable');
  git(source,'config','user.name','Isolated release fixture');git(source,'config','user.email','fixture@example.invalid');
  writeFileSync(join(source,'.gitignore'),'node_modules/\ndist/\nbuild/\n');
  git(source,'add','.gitignore');git(source,'commit','-m','fixture ignore rules');
  function commit(body){
   writeFileSync(join(source,'app.txt'),body);git(source,'add','app.txt');git(source,'commit','-m',body);
   return git(source,'rev-parse','HEAD');
  }
  const first=commit('first');
  const manager=createReleaseManager({root,remote:source,verify:verifyRelease,build:cwd=>{
   builds++;
   if(fail)throw Error('fixture build failure');
   for(const path of OUTPUTS){const p=join(cwd,path);mkdirSync(dirname(p),{recursive:true});writeFileSync(p,marker);}
  }});
  manager.init('stable');manager.update(first);
  const f={base,root,source,data,first,manager,commit,get builds(){return builds;},setFail(){fail=true;},
   state:()=>readFileSync(join(root,'state.json')),
   currentPath(){const l=manager.beginLaunch();try{return l.cwd;}finally{l.unlock();}}
  };
  try{fn(f);}finally{assert.equal(readFileSync(join(data,'sentinel'),'utf8'),'external user data');}
 }finally{rmSync(base,{recursive:true,force:true});}
}
function observe(fn){
 try{return {accepted:true,value:fn()};}
 catch(e){return {accepted:false,error:String(e?.message??e)};}
}
function launchProbe(f){
 const l=f.manager.beginLaunch();
 try{return l.sha;}finally{l.unlock();}
}
function refusal(f,fn,label){
 const before=f.state(),builds=f.builds;
 const result=observe(fn);
 console.log(JSON.stringify({case:label,accepted:result.accepted,error:result.error??null}));
 assert.deepEqual(f.state(),before,'operation must not change version pointer');
 assert.equal(f.builds,builds,'verification must not initiate build');
 assert.equal(existsSync(join(f.root,'operation.lock')),false,'operation lock must be released');
 assert.equal(result.accepted,false,label+' must refuse');
}
function mutate(f,path){
 const cwd=f.currentPath(),p=join(cwd,path);
 assert.equal(readFileSync(p,'utf8'),marker);
 writeFileSync(p,altered);
 assert.equal(readFileSync(p,'utf8'),altered);
 assert.equal(marker.length,altered.length,'same-size corruption');
 assert.equal(git(cwd,'status','--porcelain','--untracked-files=all'),'','ignored output is not tracked source');
}
test('F03A-01 RED shell output same-size corruption must refuse launch',()=>fixture(f=>{
 mutate(f,OUTPUTS[0]);refusal(f,()=>launchProbe(f),'F03A-01');
}));
test('F03A-02 RED native output same-size corruption must refuse unchanged update',()=>fixture(f=>{
 mutate(f,OUTPUTS[2]);refusal(f,()=>f.manager.update(f.first),'F03A-02');
}));
test('F03A-03 RED new ignored runtime dependency must refuse launch',()=>fixture(f=>{
 const cwd=f.currentPath(),p=join(cwd,'apps/shell/node_modules/vite/bin/extra-fixture.mjs');
 writeFileSync(p,'// inert fixture marker\n');
 assert.equal(git(cwd,'status','--porcelain','--untracked-files=all'),'');
 assert.equal(existsSync(p),true);
 refusal(f,()=>launchProbe(f),'F03A-03');
}));
test('F03A-04 RED corrupted previous native output must refuse rollback',()=>fixture(f=>{
 const old=f.currentPath(),second=f.commit('second');
 f.manager.update(second);
 const p=join(old,OUTPUTS[3]);writeFileSync(p,altered);
 assert.equal(readFileSync(p,'utf8'),altered);
 assert.equal(git(old,'status','--porcelain','--untracked-files=all'),'');
 // A successful rollback is itself a violation; report that before other checks.
 const before=f.state(),result=observe(()=>f.manager.rollback());
 console.log(JSON.stringify({case:'F03A-04',accepted:result.accepted,error:result.error??null,current:f.manager.status().current}));
 assert.equal(result.accepted,false,'F03A-04 must refuse');
 assert.deepEqual(f.state(),before);
 assert.equal(existsSync(join(f.root,'operation.lock')),false);
}));
test('F03A-05 RED ambient Git URL rewrite must not redirect fixed fixture upstream',()=>fixture(f=>{
 const alternate=join(f.base,'alternate'),config=join(f.base,'gitconfig');
 git(f.base,'clone','--no-hardlinks',f.source,alternate);
 git(alternate,'config','user.name','Alternate fixture');git(alternate,'config','user.email','fixture@example.invalid');
 writeFileSync(join(alternate,'app.txt'),'different upstream');
 git(alternate,'add','app.txt');git(alternate,'commit','-m','alternate fixture');
 const other=git(alternate,'rev-parse','HEAD');
 assert.notEqual(other,f.first);
 // Only a per-test config file and two owned local repositories; no network.
 git(f.base,'config','--file',config,'url.'+alternate+'.insteadOf',f.source);
 const saved=process.env.GIT_CONFIG_GLOBAL;
 try{
  process.env.GIT_CONFIG_GLOBAL=config;
  const raw=git(f.base,'ls-remote','--refs',f.source,'refs/heads/release/stable');
  assert.equal(raw.split(/\s+/)[0],other,'rewrite fixture must be effective');
  const before=f.state(),result=observe(()=>f.manager.check());
  console.log(JSON.stringify({case:'F03A-05',accepted:result.accepted,latest:result.value?.latest??null,error:result.error??null}));
  assert.deepEqual(f.state(),before);
  assert.ok(!result.accepted||result.value.latest===f.first,'F03A-05 must reject or ignore rewrite');
 }finally{
  if(saved===undefined)delete process.env.GIT_CONFIG_GLOBAL;else process.env.GIT_CONFIG_GLOBAL=saved;
 }
}));
test('F03A-C01 CONTROL clean output and unchanged update work',()=>fixture(f=>{
 assert.equal(launchProbe(f),f.first);assert.equal(f.manager.update(f.first).status,'unchanged');
 assert.equal(f.builds,1);
}));
test('F03A-C02 CONTROL missing output refused with pointer preserved',()=>fixture(f=>{
 const p=join(f.currentPath(),OUTPUTS[0]);unlinkSync(p);
 refusal(f,()=>launchProbe(f),'F03A-C02');
}));
test('F03A-C03 CONTROL stale lock retained without automatic takeover',()=>fixture(f=>{
 const lock=join(f.root,'operation.lock'),bytes='{"pid":2147483647}\n',before=f.state();
 writeFileSync(lock,bytes,{flag:'wx'});
 assert.throws(()=>f.manager.beginLaunch(),/EEXIST/);
 assert.throws(()=>f.manager.update(f.first),/EEXIST/);
 assert.throws(()=>f.manager.rollback(),/EEXIST/);
 assert.equal(readFileSync(lock,'utf8'),bytes);assert.deepEqual(f.state(),before);
 unlinkSync(lock);assert.equal(launchProbe(f),f.first);
}));
test('F03A-C04 CONTROL failed build preserves active version and external data',()=>fixture(f=>{
 const before=f.state(),second=f.commit('second');f.setFail();
 assert.throws(()=>f.manager.update(second),/fixture build failure/);
 assert.deepEqual(f.state(),before);assert.equal(launchProbe(f),f.first);
 assert.equal(existsSync(join(f.root,'operation.lock')),false);
 assert.throws(()=>outsideInstall(f.root,f.currentPath()),/separate/);
 assert.equal(outsideInstall(f.root,f.data),f.data);
}));
test('F03A-C05 CONTROL invalid pointer rejected',()=>fixture(f=>{
 const before=f.state(),bad=JSON.parse(before.toString('utf8'));bad.active.slot='../data';
 const path=join(f.root,'state.json');writeFileSync(path,JSON.stringify(bad));
 assert.throws(()=>f.manager.beginLaunch(),/Invalid release state/);
 assert.equal(readFileSync(path,'utf8'),JSON.stringify(bad));
 assert.equal(existsSync(join(f.root,'operation.lock')),false);
 writeFileSync(path,before);assert.equal(launchProbe(f),f.first);
}));
test('F03A-C06 CONTROL Agent execution remains blocked',()=>{
 assert.deepEqual(currentAgentStatus(),{version:1,engine:'dsh',state:'blocked',reason:'isolation-unverified',executionEnabled:false});
});
