/**
 * Publisher-side admission only. Never writes Git refs, tags, releases, or app data.
 * A trusted publisher supplies a separately obtained owner/reviewer approval record.
 * JSON is not authentication; local publisher/approval provenance is a trust boundary.
 */
import {readFileSync,lstatSync} from 'node:fs';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';

export const REPOSITORY='xiaoyu00615/weavespace';
const REPO_ID=1452817832;
const SHA=/^[0-9a-f]{40}$/;
const BRANCH=/^wip\/rel-final-[a-z0-9][a-z0-9-]{0,100}$/;
const API='https://api.github.com/repos/'+REPOSITORY;
const FINAL_BRANCH=/^wip\/rel-final-04d-[a-z0-9][a-z0-9-]*$/;
const POLICIES=Object.freeze({
 full:Object.freeze({id:446626014,path:'.github/workflows/v01-ai-chat-release-r1.yml',jobs:Object.freeze([
  'windows-ai','p0-regression','shell-build','managed-browser','workbench-contracts',
  'Workbench Chrome / palette-dock-156-158','Workbench Chrome / side-dock-162',
  'Workbench Chrome / side-review-163','Workbench Chrome / side-followup-164',
  'Workbench Chrome / plugin-lifecycle-165','Workbench Chrome / managed-layout-166'
 ])}),
 updater:Object.freeze({id:446850499,path:'.github/workflows/rel-01-updater.yml',jobs:Object.freeze(['windows-release','windows-real-prepare'])}),
 security:Object.freeze({id:447149133,path:'.github/workflows/rel-final-03a-security-red.yml',jobs:Object.freeze(['windows-security-red','windows-publisher-gate'])})
});
function requireThat(ok,message){if(!ok)throw Error(message);}
function exact(o,keys){return !!o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k));}
const id=x=>Number.isSafeInteger(x)&&x>0;
const validSha=x=>typeof x==='string'&&SHA.test(x);
function sameRepo(r){return r?.id===REPO_ID&&r?.full_name===REPOSITORY;}
function validateEvidence(a){
 requireThat(exact(a,['version','repository','candidateSha','candidateBranch','target','runs']),'Invalid evidence request');
 requireThat(a.version===1&&a.repository===REPOSITORY&&validSha(a.candidateSha)&&typeof a.candidateBranch==='string'&&BRANCH.test(a.candidateBranch),'Invalid candidate identity');
 requireThat(a.target==='release/stable'||a.target==='wip/v01-ai-chat-release-r1','Invalid release target');
 requireThat(exact(a.runs,Object.keys(POLICIES))&&Object.values(a.runs).every(id)&&new Set(Object.values(a.runs)).size===3,'Invalid required run IDs');
 return a;
}
function validateRequest(a){
 requireThat(exact(a,['version','repository','candidateSha','candidateBranch','target','runs','review','ownerApproval']),'Invalid approval record');
 const {review,ownerApproval,...evidence}=a;
 validateEvidence(evidence);
 for(const [kind,record] of [['review',review],['ownerApproval',ownerApproval]]){
  requireThat(exact(record,['sha','decision','reference'])&&record.sha===a.candidateSha&&record.decision==='approved'&&typeof record.reference==='string'&&record.reference.trim().length>0&&record.reference.length<=512,'Missing or mismatched '+kind);
 }
 // References are provenance supplied by the trusted publisher, not proof of identity.
 return a;
}
export function githubReader({token,fetcher=fetch}={}){
 return async path=>{
  // No caller-provided hosts, arbitrary URLs or redirects.
  requireThat(typeof path==='string'&&/^\/(?:actions\/runs\/[1-9]\d*(?:\/attempts\/1\/jobs\?per_page=100)?|git\/ref\/heads\/wip\/rel-final-[a-z0-9-]+|compare\/[0-9a-f]{40}\.\.\.[0-9a-f]{40}|git\/ref\/heads\/(?:release\/stable|wip\/v01-ai-chat-release-r1))$/.test(path),'Invalid GitHub evidence path');
  const headers={'Accept':'application/vnd.github+json','X-GitHub-Api-Version':'2022-11-28','User-Agent':'WeaveSpace-publisher-gate'};
  if(token)headers.Authorization='Bearer '+token;
  const r=await fetcher(API+path,{method:'GET',headers,redirect:'error',signal:AbortSignal.timeout(15000)});
  if(!r.ok)throw Error('GitHub evidence unavailable (HTTP '+r.status+')');
  return r.json();
 };
}
function verifyRun(run,a,key){
 const policy=POLICIES[key];
 requireThat(run?.id===a.runs[key]&&run.workflow_id===policy.id&&run.path===policy.path,'Wrong workflow/run: '+key);
 requireThat(sameRepo(run.repository)&&sameRepo(run.head_repository),'Wrong repository: '+key);
 requireThat(run.head_sha===a.candidateSha&&run.head_branch===a.candidateBranch&&run.event==='push','Wrong run identity: '+key);
 requireThat(run.run_attempt===1&&run.status==='completed'&&run.conclusion==='success','Run not first-attempt success: '+key);
}
function verifyJobs(page,a,key,requireExecutionEvidence,requireFinalEvidence){
 const expected=POLICIES[key].jobs;
 requireThat(Array.isArray(page?.jobs)&&page.total_count===expected.length&&page.jobs.length===expected.length,'Incomplete job set: '+key);
 const names=new Set(),ids=new Set();
 for(const j of page.jobs){
  requireThat(expected.includes(j.name)&&!names.has(j.name)&&id(j.id)&&!ids.has(j.id),'Unexpected or duplicate job: '+key);
  requireThat(j.run_id===a.runs[key]&&j.run_attempt===1&&j.head_sha===a.candidateSha&&j.status==='completed'&&j.conclusion==='success','Job not fixed-SHA success: '+j.name);
  requireThat(Array.isArray(j.steps)&&j.steps.length>0&&j.steps.every(s=>s.status==='completed'&&(s.conclusion==='success'||s.conclusion==='skipped')),'Job steps incomplete: '+j.name);
  // Required job conclusions cannot be replaced by skip/neutral. Required test
  // steps are checked explicitly in addition to reviewed workflow definitions.
  const requiredSteps={
   'windows-release':['Release manager syntax and Git fixture tests'],
   'windows-real-prepare':['Actual pinned application prepare and production launch'],
   'windows-security-red':['Verify fixed SHA and run independent security controls','Run frozen RED expectations and preserve actual exit'],
   'windows-publisher-gate':['Run publisher gate contracts'],
   'p0-regression':['Full P0 regression suite'],
   'windows-ai':['AI storage, model and conversation contracts'],
   'managed-browser':['Managed Chrome AI chat acceptance (synthetic provider fixture)'],
   'workbench-contracts':['Run frozen C07 Provider contract and additional safety controls'],
   'shell-build':['Run npm run build:shell'],
  };
  const mandatory=[...(requiredSteps[j.name]??['Run unchanged workbench browser acceptance'])];
  if((requireExecutionEvidence||requireFinalEvidence)&&j.name==='windows-publisher-gate')mandatory.push('Run isolated publisher execution contracts','Verify real GitHub evidence without approval');
  if(requireFinalEvidence&&j.name==='windows-security-red')mandatory.push('Run real Windows ACL denial contracts');
  if(requireFinalEvidence&&j.name==='Workbench Chrome / managed-layout-166')mandatory.push('Run real browser unsaved marker recovery');
  for(const name of mandatory){
   const matches=j.steps.filter(s=>s.name===name);
   requireThat(matches.length===1&&matches[0].status==='completed'&&matches[0].conclusion==='success','Required step not successful: '+name);
  }
  names.add(j.name);ids.add(j.id);
 }
}
async function getHead(read,branch){
 const v=await read('/git/ref/heads/'+branch);
 requireThat(v?.ref==='refs/heads/'+branch&&v.object?.type==='commit'&&validSha(v.object.sha),'Invalid ref evidence');
 return v.object.sha;
}
// Evidence alone is not approval. This path never creates an admission.
export async function verifyPromotionEvidence(evidence,{read=githubReader(),requireExecutionEvidence=false,requireFinalEvidence=false}={}){
 const a=validateEvidence(structuredClone(evidence));
 // A final-candidate branch cannot opt out of its mandatory evidence.
 const finalPolicy=requireFinalEvidence||FINAL_BRANCH.test(a.candidateBranch);
 // Snapshot exact branch and target head. A future writer must re-run this
 // immediately before any ref write, then use expected-old non-force update.
 requireThat(await getHead(read,a.candidateBranch)===a.candidateSha,'Candidate branch moved');
 // Preview always exists at this stage. Stable initial creation is deliberately
 // not authorized by this gate; explicit first-release procedure is separate.
 const targetHead=await getHead(read,a.target);
 const comparison=await read('/compare/'+targetHead+'...'+a.candidateSha);
 requireThat(comparison?.base_commit?.sha===targetHead&&comparison?.merge_base_commit?.sha===targetHead&&comparison.behind_by===0&&['ahead','identical'].includes(comparison.status),'Non-fast-forward promotion refused');
 for(const key of Object.keys(POLICIES)){
  const run=await read('/actions/runs/'+a.runs[key]);
  verifyRun(run,a,key);
  verifyJobs(await read('/actions/runs/'+a.runs[key]+'/attempts/1/jobs?per_page=100'),a,key,requireExecutionEvidence,finalPolicy);
 }
 requireThat(await getHead(read,a.candidateBranch)===a.candidateSha,'Candidate branch moved during verification');
 requireThat(await getHead(read,a.target)===targetHead,'Target moved during verification');
 return Object.freeze({status:'EVIDENCE_VERIFIED_NOT_APPROVAL',repository:REPOSITORY,sha:a.candidateSha,branch:a.candidateBranch,target:a.target,expectedTargetHead:targetHead,runs:Object.freeze({...a.runs}),writesPerformed:0});
}
export async function authorizePromotion(approval,{read=githubReader(),requireExecutionEvidence=false}={}){
 const a=validateRequest(structuredClone(approval));
 requireThat(FINAL_BRANCH.test(a.candidateBranch),'Final candidate branch required; publication HOLD');
 const {review,ownerApproval,...evidence}=a;
 const verified=await verifyPromotionEvidence(evidence,{read,requireExecutionEvidence,requireFinalEvidence:true});
 return Object.freeze({...verified,status:'ADMITTED_FOR_REVIEWED_PROMOTION'});
}
async function main(){
 const args=process.argv.slice(2);
 requireThat(args.length===2&&args[0]==='--approval','Usage: node publisher-gate.mjs --approval <trusted local record.json>');
 const file=resolve(args[1]),s=lstatSync(file);
 requireThat(s.isFile()&&!s.isSymbolicLink()&&s.size<=65536,'Invalid approval file');
 const result=await authorizePromotion(JSON.parse(readFileSync(file,'utf8')),{read:githubReader({token:process.env.WS_PUBLISHER_READ_TOKEN})});
 console.log(JSON.stringify(result,null,2));
}
if(process.argv[1]&&import.meta.url===pathToFileURL(resolve(process.argv[1])).href){
 try{await main();}catch(e){console.error('Release admission refused: '+(e?.message??'unknown error'));process.exitCode=1;}
}
