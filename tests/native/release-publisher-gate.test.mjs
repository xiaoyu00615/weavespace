import assert from 'node:assert/strict';
import {test} from 'node:test';
import {authorizePromotion,verifyPromotionEvidence,githubReader,REPOSITORY} from '../../tools/release/publisher-gate.mjs';
const sha='a'.repeat(40),old='b'.repeat(40),branch='wip/rel-final-04d-fixture',target='wip/v01-ai-chat-release-r1';
const repository={id:1452817832,full_name:REPOSITORY};
const workflows={
 full:[101,446626014,'.github/workflows/v01-ai-chat-release-r1.yml',[
  ['windows-ai','AI storage, model and conversation contracts'],['p0-regression','Full P0 regression suite'],['shell-build','Run npm run build:shell'],
  ['managed-browser','Managed Chrome AI chat acceptance (synthetic provider fixture)'],['workbench-contracts','Run frozen C07 Provider contract and additional safety controls'],
  ...['palette-dock-156-158','side-dock-162','side-review-163','side-followup-164','plugin-lifecycle-165','managed-layout-166'].map(n=>['Workbench Chrome / '+n,'Run unchanged workbench browser acceptance',...(n==='managed-layout-166'?['Run real browser unsaved marker recovery']:[])])
 ]],
 updater:[102,446850499,'.github/workflows/rel-01-updater.yml',[['windows-release','Release manager syntax and Git fixture tests'],['windows-real-prepare','Actual pinned application prepare and production launch']]],
 security:[103,447149133,'.github/workflows/rel-final-03a-security-red.yml',[['windows-security-red','Verify fixed SHA and run independent security controls','Run frozen RED expectations and preserve actual exit','Run real Windows ACL denial contracts'],['windows-publisher-gate','Run publisher gate contracts','Run isolated publisher execution contracts','Verify real GitHub evidence without approval']]]
};
function fixture(){
 const approval={version:1,repository:REPOSITORY,candidateSha:sha,candidateBranch:branch,target,runs:{full:101,updater:102,security:103},review:{sha,decision:'approved',reference:'synthetic independent review'},ownerApproval:{sha,decision:'approved',reference:'synthetic owner approval'}};
 const map=new Map();
 const ref=(name,value)=>({ref:'refs/heads/'+name,object:{type:'commit',sha:value}});
 map.set('/git/ref/heads/'+branch,ref(branch,sha));map.set('/git/ref/heads/'+target,ref(target,old));
 map.set('/compare/'+old+'...'+sha,{base_commit:{sha:old},merge_base_commit:{sha:old},behind_by:0,status:'ahead'});
 for(const [run,workflow,path,jobs] of Object.values(workflows)){
  map.set('/actions/runs/'+run,{id:run,workflow_id:workflow,path,repository:{...repository},head_repository:{...repository},head_sha:sha,head_branch:branch,event:'push',run_attempt:1,status:'completed',conclusion:'success'});
  map.set('/actions/runs/'+run+'/attempts/1/jobs?per_page=100',{total_count:jobs.length,jobs:jobs.map(([name,...steps],i)=>({id:run*100+i+1,name,run_id:run,run_attempt:1,head_sha:sha,status:'completed',conclusion:'success',steps:steps.map(name=>({name,status:'completed',conclusion:'success'}))}))});
 }
 const calls=[];
 const read=async path=>{calls.push(path);if(!map.has(path))throw Error('fixture missing evidence');return structuredClone(map.get(path));};
 return {approval,map,read,calls,run:id=>map.get('/actions/runs/'+id),jobs:id=>map.get('/actions/runs/'+id+'/attempts/1/jobs?per_page=100')};
}
test('PG01 clean exact candidate and complete first-attempt evidence admitted without writes',async()=>{
 const f=fixture(),r=await authorizePromotion(f.approval,{read:f.read});
 assert.equal(r.status,'ADMITTED_FOR_REVIEWED_PROMOTION');assert.equal(r.sha,sha);assert.equal(r.expectedTargetHead,old);assert.equal(r.writesPerformed,0);
 assert.equal(f.calls.filter(p=>p==='/git/ref/heads/'+branch).length,2);
});
const cases=[
 ['PG02 missing owner approval',f=>delete f.approval.ownerApproval,/Invalid approval record/],
 ['PG03 review for other SHA',f=>f.approval.review.sha=old,/mismatched review/],
 ['PG04 explicit owner denial',f=>f.approval.ownerApproval.decision='denied',/ownerApproval/],
 ['PG05 wrong workflow',f=>f.run(101).workflow_id=99,/Wrong workflow/],
 ['PG06 wrong run SHA',f=>f.run(102).head_sha=old,/Wrong run identity/],
 ['PG07 failed run',f=>f.run(103).conclusion='failure',/not first-attempt success/],
 ['PG08 pending run',f=>f.run(101).status='in_progress',/not first-attempt success/],
 ['PG09 rerun cannot erase first failure',f=>f.run(101).run_attempt=2,/not first-attempt success/],
 ['PG10 fork evidence',f=>f.run(101).head_repository.id=9,/Wrong repository/],
 ['PG11 missing required job',f=>f.jobs(101).jobs.pop(),/Incomplete job set/],
 ['PG12 duplicate job',f=>f.jobs(101).jobs[1].name=f.jobs(101).jobs[0].name,/duplicate job/],
 ['PG13 skipped required job',f=>f.jobs(102).jobs[0].conclusion='skipped',/Job not fixed-SHA success/],
 ['PG14 skipped required test step',f=>f.jobs(102).jobs[0].steps[0].conclusion='skipped',/Required step not successful/],
 ['PG15 wrong job SHA',f=>f.jobs(103).jobs[0].head_sha=old,/Job not fixed-SHA success/],
 ['PG16 stale candidate ref',f=>f.map.get('/git/ref/heads/'+branch).object.sha=old,/Candidate branch moved/],
 ['PG17 non-fast-forward',f=>f.map.get('/compare/'+old+'...'+sha).behind_by=1,/Non-fast-forward/],
 ['PG18 no evidence available',f=>f.map.delete('/actions/runs/101'),/missing evidence/],
 ['PG19 no self-declared arbitrary target',f=>f.approval.target='main',/Invalid release target/],
 ['PG20 missing stable ref refused, no implicit first publication',f=>f.approval.target='release/stable',/missing evidence/],
 ['PG21 wrong event',f=>f.run(103).event='pull_request',/Wrong run identity/],
 ['PG22 duplicate run IDs',f=>f.approval.runs.security=101,/Invalid required run IDs/],
];
for(const [name,mutate,error] of cases)test(name,async()=>{const f=fixture();mutate(f);await assert.rejects(authorizePromotion(f.approval,{read:f.read}),error);});
test('PG23 target moves during evidence checks',async()=>{
 const f=fixture();let count=0;
 const read=async p=>{if(p==='/git/ref/heads/'+target&&++count===2)f.map.get(p).object.sha=sha;return f.read(p);};
 await assert.rejects(authorizePromotion(f.approval,{read}),/Target moved during verification/);
});
test('PG24 fixed HTTPS GET and no redirects; arbitrary path rejected',async()=>{
 let calls=0;
 const read=githubReader({token:'synthetic-read-token',fetcher:async(url,opts)=>{
  calls++;assert.equal(url,'https://api.github.com/repos/'+REPOSITORY+'/actions/runs/101');assert.equal(opts.method,'GET');assert.equal(opts.redirect,'error');assert.equal(opts.headers.Authorization,'Bearer synthetic-read-token');
  return {ok:true,json:async()=>({id:101})};
 }});
 assert.deepEqual(await read('/actions/runs/101'),{id:101});
 await assert.rejects(read('https://example.invalid'),/Invalid GitHub evidence path/);assert.equal(calls,1);
});
test('PG25 HTTP failure is fail closed',async()=>{
 const read=githubReader({fetcher:async()=>({ok:false,status:403})});
 await assert.rejects(read('/actions/runs/101'),/HTTP 403/);
});

const finalStep=(f,run,job,name)=>f.jobs(run).jobs.find(j=>j.name===job).steps.find(s=>s.name===name);
const acl='Run real Windows ACL denial contracts',browser='Run real browser unsaved marker recovery';
test('PG26 final candidate missing ACL step refuses even if job is green',async()=>{
 const f=fixture();const j=f.jobs(103).jobs.find(j=>j.name==='windows-security-red');
 j.steps=j.steps.filter(s=>s.name!==acl);
 await assert.rejects(authorizePromotion(f.approval,{read:f.read}),/Required step not successful: Run real Windows ACL/);
});
test('PG27 skipped real browser step refuses even if job is green',async()=>{
 const f=fixture();finalStep(f,101,'Workbench Chrome / managed-layout-166',browser).conclusion='skipped';
 await assert.rejects(authorizePromotion(f.approval,{read:f.read}),/Required step not successful: Run real browser/);
});
test('PG28 duplicate successful required step cannot conceal skipped duplicate',async()=>{
 const f=fixture();const j=f.jobs(101).jobs.find(j=>j.name==='Workbench Chrome / managed-layout-166');
 j.steps.push({...finalStep(f,101,j.name,browser),conclusion:'skipped'});
 await assert.rejects(authorizePromotion(f.approval,{read:f.read}),/Required step not successful: Run real browser/);
});
test('PG29 final read-only evidence cannot opt out via false options',async()=>{
 const f=fixture();const {review,ownerApproval,...e}=f.approval;
 finalStep(f,103,'windows-security-red',acl).conclusion='skipped';
 await assert.rejects(verifyPromotionEvidence(e,{read:f.read,requireExecutionEvidence:false,requireFinalEvidence:false}),/Required step not successful: Run real Windows ACL/);
});
test('PG30 old candidate cannot obtain final authorization even with approved fixture',async()=>{
 const f=fixture();f.approval.candidateBranch='wip/rel-final-04c-r3-browser-recovery';
 await assert.rejects(authorizePromotion(f.approval,{read:f.read}),/Final candidate branch required/);
 assert.equal(f.calls.length,0);
});
test('PG31 final evidence-only path never returns approval',async()=>{
 const f=fixture();const {review,ownerApproval,...e}=f.approval;
 const r=await verifyPromotionEvidence(e,{read:f.read});
 assert.equal(r.status,'EVIDENCE_VERIFIED_NOT_APPROVAL');assert.equal(r.writesPerformed,0);
});
test('PG32 final admission requires executor and live evidence even without opt-in',async()=>{
 const f=fixture();finalStep(f,103,'windows-publisher-gate','Run isolated publisher execution contracts').conclusion='skipped';
 await assert.rejects(authorizePromotion(f.approval,{read:f.read,requireExecutionEvidence:false}),/Required step not successful: Run isolated publisher/);
});

test('PG33 missing real browser marker-recovery step refuses final admission',async()=>{
 const f=fixture();const j=f.jobs(101).jobs.find(j=>j.name==='Workbench Chrome / managed-layout-166');
 j.steps=j.steps.filter(s=>s.name!==browser);
 await assert.rejects(authorizePromotion(f.approval,{read:f.read}),/Required step not successful: Run real browser/);
});
