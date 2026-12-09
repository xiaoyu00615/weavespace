import assert from 'node:assert/strict';
import {test} from 'node:test';
import {mkdtempSync,mkdirSync,rmSync,writeFileSync,readFileSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {serializeConfig} from '../../apps/server/src/store/config.ts';
import {CONFIG_FILE,LOCK_FILE} from '../../apps/server/src/store/io.ts';
import {buildAiHostConfig,inspectAiProjects,writeAiHostConfig} from '../../tools/build-ai-host-config.mjs';
import {readAiStartup} from '../../apps/server/src/ai-startup.ts';
const catalog=[{id:'primary',label:'Primary',model:'test-model',endpoint:'https://provider.example/v1/chat/completions'}];
function fixture(fn){
 const store=mkdtempSync(join(tmpdir(),'ws-ai-config-builder-'));
 try{
  const a=join(store,'project-a'),b=join(store,'project-b'),c=join(store,'project-c');
  mkdirSync(a);mkdirSync(b);mkdirSync(c);
  const state={version:5,commitSeq:0,issuedIds:['project-a','project-b','project-c'],revoked:[],
   projects:[
    {projectId:'project-a',name:'A',rootDir:a,rootToken:'1:2:3',grantSource:'os-dialog'},
    {projectId:'project-b',name:'B',rootDir:b,rootToken:'4:5:6',grantSource:'unspecified'},
    {projectId:'project-c',name:'C',rootDir:c,grantSource:'os-dialog'},
   ],hidden:[],trash:[],metadata:[]};
  writeFileSync(join(store,CONFIG_FILE),serializeConfig(state),'utf8');fn(store);
 }finally{rmSync(store,{recursive:true,force:true});}
}
test('CFG01 project inspection exposes only eligible IDs and never paths or root tokens',()=>fixture(store=>{
 const result=inspectAiProjects(store);
 assert.deepEqual(result.eligible,[{projectId:'project-a',name:'A'}]);
 assert.deepEqual(result.skipped.map(x=>({projectId:x.projectId,reason:x.reason})),[
  {projectId:'project-b',reason:'grant-source-not-os-dialog'},
  {projectId:'project-c',reason:'exact-root-token-unavailable'},
 ]);
 assert.equal(JSON.stringify(result).includes('1:2:3'),false);
 assert.equal(JSON.stringify(result).includes('rootDir'),false);
}));
test('CFG02 explicit project selection creates a minimal Host allowlist',()=>fixture(store=>{
 const result=buildAiHostConfig({storeDir:store,projectIds:['project-a'],catalog});
 assert.deepEqual(result,{version:1,projects:[{projectId:'project-a',rootToken:'1:2:3'}],catalog});
 assert.equal(JSON.stringify(result).includes('rootDir'),false);
}));
test('CFG03 --all is explicit and includes only OS-dialog projects with exact root identity',()=>fixture(store=>{
 const result=buildAiHostConfig({storeDir:store,all:true,catalog});
 assert.deepEqual(result.projects,[{projectId:'project-a',rootToken:'1:2:3'}]);
}));
test('CFG04 implicit all, untrusted project, missing root identity and duplicate IDs are rejected',()=>fixture(store=>{
 assert.throws(()=>buildAiHostConfig({storeDir:store,catalog}),/显式/);
 assert.throws(()=>buildAiHostConfig({storeDir:store,projectIds:['project-b'],catalog}),/本机目录选择器/);
 assert.throws(()=>buildAiHostConfig({storeDir:store,projectIds:['project-c'],catalog}),/精确根身份/);
 assert.throws(()=>buildAiHostConfig({storeDir:store,projectIds:['project-a','project-a'],catalog}),/重复/);
 assert.throws(()=>buildAiHostConfig({storeDir:store,projectIds:['project-a'],all:true,catalog}),/不能同时/);
}));
test('CFG05 corrupt workspace config or live Host lock fails closed',()=>fixture(store=>{
 const raw=readFileSync(join(store,CONFIG_FILE),'utf8');
 writeFileSync(join(store,CONFIG_FILE),raw.replace('"checksum":','"checksum":"bad","oldChecksum":'));
 assert.throws(()=>inspectAiProjects(store),/校验失败/);
 writeFileSync(join(store,CONFIG_FILE),raw);
 writeFileSync(join(store,LOCK_FILE),JSON.stringify({pid:process.pid}));
 assert.throws(()=>inspectAiProjects(store),/关闭 Host/);
}));
test('CFG06 generated config is accepted by trusted Host startup and contains no credentials',()=>fixture(store=>{
 const config=buildAiHostConfig({storeDir:store,projectIds:['project-a'],catalog});
 const native={listNames(){return [];},openDirectory(){return {}; }};
 const vault={read(){return null;},write(){return true;},remove(){return true;}};
 const create=readAiStartup(JSON.stringify(config),'win32',path=>path.includes('ai_session_native.node')?native:vault);
 assert.equal(typeof create,'function');
 const extension=create({actorId:'host',runtime:{assertUsable(){throw Error('not invoked');},withDiskOp:async(_id,work)=>work()},
  permission:{authorize(){return {allowed:false};}},isDisposed:()=>false});
 assert.equal(typeof extension.handlePost,'function');
 assert.equal(JSON.stringify(config).includes('apiKey'),false);
}));
test('CFG07 output is written to the store, refuses overwrite by default, and overwrites only explicitly',()=>fixture(store=>{
 const config=buildAiHostConfig({storeDir:store,projectIds:['project-a'],catalog});
 const output=writeAiHostConfig({storeDir:store,config});
 assert.equal(output,join(store,'ai-host-config.json'));
 assert.equal(existsSync(output),true);
 assert.throws(()=>writeAiHostConfig({storeDir:store,config}),/显式传入/);
 writeAiHostConfig({storeDir:store,config,overwrite:true});
 assert.deepEqual(JSON.parse(readFileSync(output,'utf8')),config);
}));
