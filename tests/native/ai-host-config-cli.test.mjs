import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtempSync,mkdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {test} from 'node:test';
import {serializeConfig} from '../../apps/server/src/store/config.ts';
import {parseAiStartupConfig} from '../../apps/server/src/ai-startup.ts';

test('AI Host setup CLI lists projects without paths and safely merges non-secret profiles',()=>{
 const root=mkdtempSync(join(tmpdir(),'ws-ai-config-cli-'));
 try{
  const store=join(root,'store');mkdirSync(store);
  const projectRoot=join(root,'project-a');
  const workspace=serializeConfig({
   version:5,commitSeq:0,issuedIds:['project-a'],revoked:[],
   projects:[{projectId:'project-a',name:'Project A',rootDir:projectRoot,canonicalRoot:projectRoot,
    rootToken:'1:2:3',grantedAt:'2026-12-09T00:00:00.000Z',grantSource:'os-dialog'}],
   hidden:[],trash:[],metadata:[],
  });
  writeFileSync(join(store,'workspace.json'),workspace,'utf8');
  const script=resolve('tools/configure-ai-host.mjs');
  const run=(args:string[])=>spawnSync(process.execPath,[script,...args],{encoding:'utf8',windowsHide:true});
  const list=run(['--store',store,'--list-projects']);
  assert.equal(list.status,0,list.stderr);
  assert.match(list.stdout,/project-a/);
  assert.match(list.stdout,/Project A/);
  assert.equal(list.stdout.includes(projectRoot),false);
  assert.equal(list.stdout.includes('1:2:3'),false);
  const first=run(['--store',store,'--project','project-a','--profile-id','deepseek','--label','DeepSeek',
   '--model','deepseek-chat','--endpoint','https://api.deepseek.com/v1/chat/completions']);
  assert.equal(first.status,0,first.stderr);
  let raw=readFileSync(join(store,'ai-host.json'),'utf8');
  let config=parseAiStartupConfig(raw);
  assert.equal(config.projects.length,1);
  assert.equal(config.catalog.length,1);
  assert.equal(config.catalog[0].id,'deepseek');
  assert.equal(raw.includes('apiKey'),false);
  assert.equal(raw.includes('secret'),false);
  const second=run(['--store',store,'--project','project-a','--profile-id','openai','--label','OpenAI',
   '--model','gpt-test','--endpoint','https://api.openai.com/v1/chat/completions']);
  assert.equal(second.status,0,second.stderr);
  raw=readFileSync(join(store,'ai-host.json'),'utf8');
  config=parseAiStartupConfig(raw);
  assert.equal(config.projects.length,1);
  assert.deepEqual(config.catalog.map(p=>p.id),['deepseek','openai']);
  const before=raw;
  const changed=run(['--store',store,'--project','project-a','--profile-id','deepseek','--label','DeepSeek',
   '--model','new-model','--endpoint','https://other.example/v1/chat/completions']);
  assert.notEqual(changed.status,0);
  assert.equal(readFileSync(join(store,'ai-host.json'),'utf8'),before);
  const insecure=run(['--store',store,'--project','project-a','--profile-id','unsafe','--label','Unsafe',
   '--model','m','--endpoint','http://example.com/v1/chat/completions']);
  assert.notEqual(insecure.status,0);
  assert.equal(readFileSync(join(store,'ai-host.json'),'utf8'),before);
 }finally{
  rmSync(root,{recursive:true,force:true});
 }
});
