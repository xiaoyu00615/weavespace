// Read-only integration against the already completed 03B-2 candidate.
// No approval object and no execution transport. This is historical evidence,
// not a substitute for the new candidate's own CI or explicit owner approval.
import assert from 'node:assert/strict';
import {verifyPromotionEvidence,githubReader,REPOSITORY} from './publisher-gate.mjs';
const evidence={version:1,repository:REPOSITORY,candidateSha:'57f302ab4784637ece69514f31a7c2f80c6d6169',candidateBranch:'wip/rel-final-03b2-publisher-gate',target:'wip/v01-ai-chat-release-r1',runs:{full:48346202365,updater:48346202396,security:48346202384}};
const read=githubReader({token:process.env.WS_PUBLISHER_READ_TOKEN});
const calls=[];
const result=await verifyPromotionEvidence(evidence,{read:async path=>{calls.push(path);return read(path);}});
assert.equal(result.status,'EVIDENCE_VERIFIED_NOT_APPROVAL');
assert.equal(result.sha,evidence.candidateSha);
assert.equal(result.expectedTargetHead,'53cfce25861681935fa19cc44c21fa96f1da9ad0');
assert.equal(result.writesPerformed,0);
assert.equal(calls.length,11);
console.log(JSON.stringify({result,readRequests:calls,mode:'LIVE_READ_ONLY_HISTORICAL_EVIDENCE'},null,2));

// Also prove the strengthened policy against the already-completed R3-FIX.
const finalEvidence={version:1,repository:REPOSITORY,candidateSha:'6b0bc305dc3d1cf4067c47dc8ddd0b750f02c590',candidateBranch:'wip/rel-final-04c-r3-browser-recovery',target:'wip/v01-ai-chat-release-r1',runs:{full:48441864531,updater:48441864562,security:48441864556}};
const finalCalls=[];
const finalResult=await verifyPromotionEvidence(finalEvidence,{requireFinalEvidence:true,read:async path=>{finalCalls.push(path);return read(path);}});
assert.equal(finalResult.status,'EVIDENCE_VERIFIED_NOT_APPROVAL');
assert.equal(finalResult.sha,finalEvidence.candidateSha);
assert.equal(finalResult.expectedTargetHead,'53cfce25861681935fa19cc44c21fa96f1da9ad0');
assert.equal(finalResult.writesPerformed,0);
assert.equal(finalCalls.length,11);
console.log(JSON.stringify({result:finalResult,readRequests:finalCalls,mode:'LIVE_READ_ONLY_FINAL_POLICY_PARENT_EVIDENCE'},null,2));
