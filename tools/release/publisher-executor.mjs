/**
 * Publisher orchestration only. No production write transport or CLI is supplied.
 * The trusted writer must atomically verify both refs and update only the target
 * with an expected-old compare-and-swap after a fast-forward check.
 * The caller owns approval provenance; never reuse a CI fixture as approval.
 */
import {authorizePromotion,REPOSITORY,githubReader} from './publisher-gate.mjs';
const exact=(o,keys)=>!!o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k));
const sha=x=>typeof x==='string'&&/^[0-9a-f]{40}$/.test(x);
export async function executeReviewedPromotion(approval,executionApproval,{read=githubReader(),compareAndSwap}={}){
 const a=structuredClone(approval),e=structuredClone(executionApproval);
 // No reusable boolean or self-issued gate result; explicit execution approval
 // binds repository, candidate, target and old target SHA separately.
 if(!exact(e,['repository','candidateSha','candidateBranch','target','expectedTargetHead','decision','reference'])||
    e.repository!==REPOSITORY||e.candidateSha!==a?.candidateSha||e.candidateBranch!==a?.candidateBranch||
    e.target!==a?.target||!sha(e.expectedTargetHead)||e.decision!=='approved'||
    typeof e.reference!=='string'||!e.reference.trim()||e.reference.length>512)
  throw Error('Missing or mismatched execution approval');
 if(typeof compareAndSwap!=='function')throw Error('No trusted atomic writer configured; publication HOLD');
 const admitted=await authorizePromotion(a,{read,requireExecutionEvidence:true});
 if(admitted.expectedTargetHead!==e.expectedTargetHead)throw Error('Execution approval target head changed');
 const request=Object.freeze({repository:REPOSITORY,candidateRef:'refs/heads/'+admitted.branch,targetRef:'refs/heads/'+admitted.target,
  expectedCandidateSha:admitted.sha,expectedTargetSha:admitted.expectedTargetHead,newSha:admitted.sha,force:false});
 // No retry: a thrown or ambiguous writer result may mean the write occurred.
 let result;
 try{result=await compareAndSwap(request);}
 catch(e){throw Error('Writer outcome unknown; reconcile refs before retry: '+(e?.message??'unknown'));}
 if(result?.status==='rejected')throw Error('Atomic ref transaction rejected');
 if(result?.status!=='committed'||result.sha!==admitted.sha)throw Error('Writer outcome unknown; reconcile refs before retry');
 let actual;
 try{actual=await read('/git/ref/heads/'+admitted.target);}
 catch{throw Error('Write reported committed; readback unavailable, reconcile before retry');}
 if(actual?.ref!==request.targetRef||actual.object?.type!=='commit'||actual.object.sha!==admitted.sha)
  throw Error('Write reported committed; readback mismatch, reconcile before retry');
 return Object.freeze({status:'PROMOTION_VERIFIED',repository:REPOSITORY,sha:admitted.sha,target:admitted.target});
}
