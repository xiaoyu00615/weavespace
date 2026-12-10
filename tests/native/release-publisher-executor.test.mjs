import assert from 'node:assert/strict';
import {test} from 'node:test';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,rmSync,realpathSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {REPOSITORY,verifyPromotionEvidence} from '../../tools/release/publisher-gate.mjs';
import {executeReviewedPromotion} from '../../tools/release/publisher-executor.mjs';
const branch='wip/rel-final-04d-fixture',target='wip/v01-ai-chat-release-r1';
const repo={id:1452817832,full_name:REPOSITORY};
const workflows=[
 ['full',101,446626014,'.github/workflows/v01-ai-chat-release-r1.yml',[
  ['windows-ai','AI storage, model and conversation contracts'],['p0-regression','Full P0 regression suite'],['shell-build','Run npm run build:shell'],
  ['managed-browser','Managed Chrome AI chat acceptance (synthetic provider fixture)'],['workbench-contracts','Run frozen C07 Provider contract and additional safety controls'],
  ...['palette-dock-156-158','side-dock-162','side-review-163','side-followup-164','plugin-lifecycle-165','managed-layout-166'].map(n=>['Workbench Chrome / '+n,'Run unchanged workbench browser acceptance',...(n==='managed-layout-166'?['Run real browser unsaved marker recovery']:[])])
 ]],
 ['updater',102,446850499,'.github/workflows/rel-01-updater.yml',[['windows-release','Release manager syntax and Git fixture tests'],['windows-real-prepare','Actual pinned application prepare and production launch']]],
 ['security',103,447149133,'.github/workflows/rel-final-03a-security-red.yml',[['windows-security-red','Verify fixed SHA and run independent security controls','Run frozen RED expectations and preserve actual exit','Run real Windows ACL denial contracts'],['windows-publisher-gate','Run publisher gate contracts','Run isolated publisher execution contracts','Verify real GitHub evidence without approval']]]
];
async function fixture(fn){
 const dir=mkdtempSync(join(realpathSync.native(tmpdir()),'ws-pg04-'));
 try{
  const env={...process.env};
  for(const k of Object.keys(env))if(k.toUpperCase().startsWith('GIT_'))delete env[k];
  Object.assign(env,{GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',GIT_AUTHOR_NAME:'Fixture',GIT_AUTHOR_EMAIL:'fixture@example.invalid',GIT_COMMITTER_NAME:'Fixture',GIT_COMMITTER_EMAIL:'fixture@example.invalid'});
  const git=(args,input)=>execFileSync('git',args,{cwd:dir,env,input,encoding:'utf8',stdio:['pipe','pipe','pipe'],windowsHide:true}).trim();
  git(['init','--bare']);
  const tree=git(['mktree'],'');
  const commit=(message,parent)=>git(['commit-tree',tree,...(parent?['-p',parent]:[]),'-m',message]);
  const old=commit('old'),sha=commit('candidate',old),rival=commit('rival',old);
  const ref=n=>'refs/heads/'+n,head=n=>git(['rev-parse',ref(n)]);
  git(['update-ref',ref(branch),sha]);git(['update-ref',ref(target),old]);
  const evidence={version:1,repository:REPOSITORY,candidateSha:sha,candidateBranch:branch,target,runs:{full:101,updater:102,security:103}};
  const approval={...structuredClone(evidence),review:{sha,decision:'approved',reference:'synthetic review fixture'},ownerApproval:{sha,decision:'approved',reference:'synthetic owner fixture'}};
  const execution={repository:REPOSITORY,candidateSha:sha,candidateBranch:branch,target,expectedTargetHead:old,decision:'approved',reference:'synthetic execution fixture'};
  const map=new Map();
  for(const [,run,workflow,path,jobs] of workflows){
   map.set('/actions/runs/'+run,{id:run,workflow_id:workflow,path,repository:repo,head_repository:repo,head_sha:sha,head_branch:branch,event:'push',run_attempt:1,status:'completed',conclusion:'success'});
   map.set('/actions/runs/'+run+'/attempts/1/jobs?per_page=100',{total_count:jobs.length,jobs:jobs.map(([name,...steps],i)=>({id:run*100+i+1,name,run_id:run,run_attempt:1,head_sha:sha,status:'completed',conclusion:'success',steps:steps.map(name=>({name,status:'completed',conclusion:'success'}))}))});
  }
  const read=async path=>{
   if(path.startsWith('/git/ref/heads/')){const n=path.slice('/git/ref/heads/'.length);return {ref:ref(n),object:{type:'commit',sha:head(n)}};}
   if(path.startsWith('/compare/')){const [base,next]=path.slice('/compare/'.length).split('...');const merge=git(['merge-base',base,next]);return {base_commit:{sha:base},merge_base_commit:{sha:merge},behind_by:merge===base?0:1,status:merge===base?'ahead':'diverged'};}
   if(!map.has(path))throw Error('fixture evidence absent');
   return structuredClone(map.get(path));
  };
  let writes=0;
  const cas=async r=>{
   writes++;
   assert.equal(r.repository,REPOSITORY);assert.equal(r.candidateRef,ref(branch));assert.equal(r.targetRef,ref(target));assert.equal(r.force,false);
   try{git(['merge-base','--is-ancestor',r.expectedTargetSha,r.newSha]);
    git(['update-ref','--stdin'],'start\nverify '+r.candidateRef+' '+r.expectedCandidateSha+'\nupdate '+r.targetRef+' '+r.newSha+' '+r.expectedTargetSha+'\nprepare\ncommit\n');
   }catch{return {status:'rejected'};}
   return {status:'committed',sha:r.newSha};
  };
  await fn({old,sha,rival,approval,execution,evidence,map,read,cas,head,move:(n,s)=>git(['update-ref',ref(n),s]),writes:()=>writes});
 }finally{rmSync(dir,{recursive:true,force:true});}
}
const run=(f,options={})=>executeReviewedPromotion(f.approval,f.execution,{read:f.read,compareAndSwap:f.cas,...options});
test('PE01 real local atomic ref transaction, exact reviewed SHA and readback',()=>fixture(async f=>{
 const result=await run(f);assert.equal(result.status,'PROMOTION_VERIFIED');assert.equal(f.head(target),f.sha);assert.equal(f.head(branch),f.sha);assert.equal(f.writes(),1);
}));
test('PE02 no configured writer is HOLD',()=>fixture(async f=>{
 await assert.rejects(run(f,{compareAndSwap:undefined}),/publication HOLD/);assert.equal(f.head(target),f.old);assert.equal(f.writes(),0);
}));
test('PE03 missing explicit execution approval',()=>fixture(async f=>{
 await assert.rejects(executeReviewedPromotion(f.approval,null,{read:f.read,compareAndSwap:f.cas}),/execution approval/);assert.equal(f.writes(),0);
}));
test('PE04 target approval cannot be reused across channels',()=>fixture(async f=>{
 f.execution.target='release/stable';await assert.rejects(run(f),/execution approval/);assert.equal(f.writes(),0);
}));
test('PE05 stale execution old SHA rejected before writer',()=>fixture(async f=>{
 f.execution.expectedTargetHead=f.rival;await assert.rejects(run(f),/target head changed/);assert.equal(f.head(target),f.old);assert.equal(f.writes(),0);
}));
test('PE06 target race after admission is atomically rejected',()=>fixture(async f=>{
 await assert.rejects(run(f,{compareAndSwap:async r=>{f.move(target,f.rival);return f.cas(r);}}),/transaction rejected/);
 assert.equal(f.head(target),f.rival);assert.equal(f.head(branch),f.sha);assert.equal(f.writes(),1);
}));
test('PE07 candidate race after admission atomically rejected',()=>fixture(async f=>{
 await assert.rejects(run(f,{compareAndSwap:async r=>{f.move(branch,f.rival);return f.cas(r);}}),/transaction rejected/);
 assert.equal(f.head(target),f.old);assert.equal(f.head(branch),f.rival);
}));
test('PE08 missing new execution CI step refuses without write',()=>fixture(async f=>{
 const p=f.map.get('/actions/runs/103/attempts/1/jobs?per_page=100');p.jobs[1].steps.pop();
 await assert.rejects(run(f),/Required step not successful/);assert.equal(f.writes(),0);
}));
test('PE09 writer throws: no retry, outcome unknown',()=>fixture(async f=>{
 let calls=0;await assert.rejects(run(f,{compareAndSwap:async()=>{calls++;throw Error('fixture transport lost');}}),/outcome unknown/);assert.equal(calls,1);assert.equal(f.head(target),f.old);
}));
test('PE10 committed but lost readback is not reported success or retried',()=>fixture(async f=>{
 let done=false;const read=async p=>{if(done&&p==='/git/ref/heads/'+target)throw Error('fixture read lost');return f.read(p);};
 await assert.rejects(run(f,{read,compareAndSwap:async r=>{const v=await f.cas(r);done=true;return v;}}),/readback unavailable/);
 assert.equal(f.head(target),f.sha);assert.equal(f.writes(),1);
}));
test('PE11 evidence-only result cannot execute and writes nothing',()=>fixture(async f=>{
 const v=await verifyPromotionEvidence(f.evidence,{read:f.read,requireExecutionEvidence:true});
 assert.equal(v.status,'EVIDENCE_VERIFIED_NOT_APPROVAL');assert.equal(v.writesPerformed,0);assert.equal(f.head(target),f.old);
 await assert.rejects(executeReviewedPromotion(v,f.execution,{read:f.read,compareAndSwap:f.cas}),/execution approval/);assert.equal(f.writes(),0);
}));
test('PE12 failed required workflow refuses before writer',()=>fixture(async f=>{
 f.map.get('/actions/runs/101').conclusion='failure';await assert.rejects(run(f),/not first-attempt success/);assert.equal(f.writes(),0);
}));

test('PE13 missing ACL evidence prevents atomic writer invocation',()=>fixture(async f=>{
 const j=f.map.get('/actions/runs/103/attempts/1/jobs?per_page=100').jobs.find(j=>j.name==='windows-security-red');
 j.steps=j.steps.filter(s=>s.name!=='Run real Windows ACL denial contracts');
 await assert.rejects(run(f),/Required step not successful: Run real Windows ACL/);
 assert.equal(f.writes(),0);assert.equal(f.head(target),f.old);
}));
test('PE14 skipped recovery browser evidence prevents atomic writer invocation',()=>fixture(async f=>{
 const j=f.map.get('/actions/runs/101/attempts/1/jobs?per_page=100').jobs.find(j=>j.name==='Workbench Chrome / managed-layout-166');
 j.steps.find(s=>s.name==='Run real browser unsaved marker recovery').conclusion='skipped';
 await assert.rejects(run(f),/Required step not successful: Run real browser/);
 assert.equal(f.writes(),0);assert.equal(f.head(target),f.old);
}));
