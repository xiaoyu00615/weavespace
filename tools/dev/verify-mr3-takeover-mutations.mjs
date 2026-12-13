// Test-only negative controls. Never run against a user's installed application.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('../../',import.meta.url));
const source=fileURLToPath(new URL('../../apps/shell/src/state/add-project.ts',import.meta.url));
const original=readFileSync(source);
const suite='tests/suites/136-dr01-verified-projects-wiring.test.ts';
const start='export function createResyncRunner';
const cases=[
 {id:'MR3M01-key',pattern:'MR3T05-key',from:"if (takeover && key !== origin.workspaceKey)",to:"if (false && takeover && key !== origin.workspaceKey)"},
 {id:'MR3M02-skipped-root',pattern:'MR3T05-root independent refusal: skipped-inflight',from:"(takeover && loadResult !== 'applied') ||",to:"false ||"},
 {id:'MR3M03-failed-root',pattern:'MR3T05-root independent refusal: failed',from:"if (failedRoots.length > 0) {",to:"if (false && failedRoots.length > 0) {"},
 {id:'MR3M04-cached-root',pattern:'MR3T06 takeover',from:"const targets = takeover",to:"const targets = false && takeover"},
];
function run(pattern){
 const r=spawnSync(process.execPath,['--experimental-strip-types','--test','--test-name-pattern='+pattern,suite],{cwd:root,encoding:'utf8',timeout:60000,maxBuffer:8*1024*1024});
 if(r.error)throw r.error;
 if(r.signal)throw Error('test process terminated: '+r.signal);
 return {status:r.status,text:r.stdout+'\n'+r.stderr};
}
try{
 for(const m of cases){
  const baseline=run(m.pattern);
  assert.equal(baseline.status,0,m.id+' positive control failed');
  assert.ok(baseline.text.split('\n').some(line=>/^ok \d+ - /.test(line)&&line.includes(m.pattern)),m.id+' positive case not executed');
  const raw=original.toString('utf8'),idx=raw.indexOf(start);
  assert.ok(idx>=0);
  const prefix=raw.slice(0,idx),body=raw.slice(idx);
  assert.equal(body.split(m.from).length,2,m.id+' mutation marker not unique');
  try{
   writeFileSync(source,prefix+body.replace(m.from,m.to),'utf8');
   const result=run(m.pattern);
   console.log(result.text);
   assert.equal(result.status,1,m.id+' expected assertion failure');
   assert.ok(result.text.split('\n').some(line=>/^not ok \d+ - /.test(line)&&line.includes(m.pattern)),m.id+' targeted case did not fail');
   assert.match(result.text,/ERR_ASSERTION/,m.id+' not a behavioral assertion failure');
   console.log(m.id+' MUTANT_KILLED');
  }finally{writeFileSync(source,original);}
 }
}finally{
 writeFileSync(source,original);
 assert.ok(readFileSync(source).equals(original),'original bytes must be restored');
}
