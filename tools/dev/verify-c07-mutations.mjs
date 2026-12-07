// Isolated CI driver: never commit mutants; run real Provider tests in separate Node processes.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync, execFileSync } from 'node:child_process';
import { join } from 'node:path';
const path='packages/storage/path-safety.ts';
const original=readFileSync(path);
const code=original.toString('utf8');
const ev=process.env.C07_EVIDENCE;
assert.ok(ev);
const tests=['tests/diagnostics/c07-create-race.test.mjs','tests/diagnostics/c07-create-recheck-safety.test.mjs'];
const anchor="  const fresh = resolveInBoundary(boundary, requestedPath);";
const offset=code.indexOf('export function resolveCreateTargetInBoundary(');
assert.ok(offset>=0);
const before=code.slice(0,offset),tail=code.slice(offset);
assert.equal(tail.split(anchor).length,2);
const mutations=[
 {id:'M1-disable-recovery',line:anchor+'\n  return first;',kill:/^not ok \d+ - C07-R[123] /m},
 {id:'M2-reopen-write-path',line:anchor+'\n  return fresh;',kill:/^not ok \d+ - C07-S1 /m},
 {id:'M3-skip-reverification',line:"  return { ok: false, errorCode: 'ERR_ENTRY_EXISTS', detail: 'mutant bypasses recheck' };\n"+anchor,kill:/^not ok \d+ - C07-S[123] /m}
];
const rows=[];
function run(id){
 const p=spawnSync(process.execPath,['--test','--test-reporter=tap',...tests],{encoding:'utf8',timeout:120000});
 const raw=(p.stdout||'')+(p.stderr||'');
 writeFileSync(join(ev,id+'.tap'),raw);
 assert.equal(p.error,undefined);
 assert.equal(p.signal,null);
 assert.match(raw,/^# tests 12\r?$/m);
 assert.match(raw,/^# cancelled 0\r?$/m);
 assert.match(raw,/^# skipped 0\r?$/m);
 assert.match(raw,/^# todo 0\r?$/m);
 return {exit:p.status,raw};
}
try {
 const base=run('baseline');assert.equal(base.exit,0);assert.match(base.raw,/^# pass 12\r?$/m);
 for(const m of mutations){
  try{
   const altered=before+tail.replace(anchor,m.line);assert.notEqual(altered,code);
   writeFileSync(path,altered);
   const result=run(m.id);
   assert.equal(result.exit,1,'mutation must fail a test, not crash');
   assert.match(result.raw,m.kill,'expected relevant assertion must kill mutant');
   const failed=result.raw.split(/\r?\n/).filter(x=>/^not ok \d+ - C07-/.test(x));
   rows.push({id:m.id,exit:result.exit,killed:true,failed});
  }finally{writeFileSync(path,original);}
 }
}finally{writeFileSync(path,original);writeFileSync(join(ev,'mutation-results.json'),JSON.stringify(rows,null,2)+'\n');}
assert.deepEqual(readFileSync(path),original);
assert.equal(execFileSync('git',['diff','--name-only','HEAD','--'],{encoding:'utf8'}).trim(),'');
assert.equal(rows.length,3);
console.log(JSON.stringify({status:'PASS',mutants:rows}));
