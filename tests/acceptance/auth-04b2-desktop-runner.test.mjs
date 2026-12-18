import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {test} from 'node:test';
import {evidenceRow,preflightRef} from './fixtures/auth-04b2-desktop-runner.mjs';

const sha='a'.repeat(40),notSha='b'.repeat(40);
const perf={caseId:'reject',operation:'grant',decision:'declined',result:'denied',receiptChanged:false,commitWrites:0,grantExists:false};
const child=(row=perf)=>({status:0,signal:null,stdout:JSON.stringify(row)});

test('AUTH04B2 runner requires a clean checkout at the full expected SHA',()=>{
 assert.equal(preflightRef(sha,sha,''),'ready');
 assert.equal(preflightRef(sha,notSha,''),'sha-mismatch');
 assert.equal(preflightRef('aaaaaaa','aaaaaaa',''),'sha-mismatch');
 assert.equal(preflightRef(sha,sha,'?? untracked.txt'),'dirty-checkout');
});

test('AUTH04B2 runner distinguishes fixture success from an operator observation',()=>{
 assert.equal(evidenceRow('reject',child(),false).status,'not-observed');
 assert.deepEqual(evidenceRow('reject',child(),true),{...perf,status:'operator-observed'});
});

test('AUTH04B2 runner rejects a wrong case, an unintended write, or extra fields',()=>{
 for(const row of [{...perf,caseId:'close'},{...perf,receiptChanged:true},{...perf,privateField:'not stored'}])
  assert.deepEqual(evidenceRow('reject',child(row),true),{caseId:'reject',status:'invalid-result'});
});

test('AUTH04B2 runner preserves failure without including child output in evidence',()=>{
 assert.deepEqual(evidenceRow('reject',{...child(),status:1,stderr:'not stored'},true),
  {caseId:'reject',status:'fixture-failed'});
 assert.deepEqual(evidenceRow('reject',{...child(),stdout:'malformed'},true),
  {caseId:'reject',status:'invalid-result'});
});

test('AUTH04B2 runner refuses a CI/no-TTY launch without starting the desktop fixture',()=>{
 const runner=fileURLToPath(new URL('./fixtures/auth-04b2-desktop-runner.mjs',import.meta.url));
 const invocation=spawnSync(process.execPath,['--experimental-strip-types',runner,'--desktop-evaluation',sha],{
  encoding:'utf8',env:{...process.env,CI:'true'},timeout:5000,
 });
 assert.equal(invocation.status,2);
 assert.match(invocation.stderr,/Windows x64/);
 assert.equal(invocation.stdout,'');
});
