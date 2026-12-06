/** FIX-03-B independent mutation probes. Only ephemeral CI checkout, exact restore. */
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
const path='packages/storage/local-provider.ts';
const original=readFileSync(path), source=original.toString('utf8');
const sha=b=>createHash('sha256').update(b).digest('hex');
const suite='tests/suites/148-fs-identity-fix03-transaction-red.test.ts';
const plans=[
  {id:'M01-exclusive-create',file:suite,pattern:'^F03-B01 exclusive creation preserves existing candidate \\(retry\\)$',name:'F03-B01 exclusive creation preserves existing candidate (retry)',anchor:"handle = await open(candidate, 'wx');",replacement:"handle = await open(candidate, 'w');",assertion:'occupied name must never be truncated or removed'},
  {id:'M02-publication-ownership',file:suite,pattern:'^F03-A02 ',name:'F03-A02 actual foreign temp replacement must not commit or overwrite target',anchor:"if (!(await tmpFileStillOwned(tempPath, tempIdentity))) throw saveIo('Save temp ownership lost');",replacement:"// mutation: bypass publication ownership check",assertion:'original document must not be overwritten by foreign temp'},
  {id:'M03-cleanup-ownership',file:suite,pattern:'^F03-A03 ',name:'F03-A03 actual foreign temp replacement followed by failure must not delete foreign file',anchor:'if (await tmpFileStillOwned(tempPath, tempIdentity)) {',replacement:'if (true) {',assertion:'foreign object must not be moved or deleted'},
  {id:'M04-commit-provenance',file:'tests/helpers/fix03-b-commit-provenance.ts',pattern:'^F03-B04 ',name:'F03-B04 committed identity remains the actual published object after target replacement',anchor:"return withIdentity({ status: 'COMMITTED' as const, contentVersion: committedVersion });",replacement:"committedIdentity = (await exactStatsForIdentity(faults, check.absolutePath)).text;\\n    return withIdentity({ status: 'COMMITTED' as const, contentVersion: committedVersion });",assertion:'commit evidence must name published object, not replacement'},
  {id:'M05-target-version-cas',file:suite,pattern:'^F03-E01 ',name:'F03-E01 stale target replacement after initial version read must conflict and preserve external object',anchor:'if (finalVersion !== currentVersion) {',replacement:'if (false) {',assertion:'external replacement must remain intact'},
];
function run(plan,label){
  const r=spawnSync(process.execPath,['--test','--test-reporter=tap','--test-timeout=20000','--test-name-pattern='+plan.pattern,plan.file],{encoding:'utf8',timeout:45000,maxBuffer:8*1024*1024,windowsHide:true});
  console.log(plan.id+' '+label+' native status='+r.status+' signal='+r.signal);
  process.stdout.write(r.stdout??'');process.stderr.write(r.stderr??'');
  if(r.error||r.signal||r.status===null)throw Error(plan.id+' child execution failed');
  return r;
}
function hasResult(out,prefix,name){return out.split(/\r?\n/).some(line=>line.startsWith(prefix+' ')&&line.endsWith(' - '+name));}
try {
  for(const p of plans){
    if(source.split(p.anchor).length!==2)throw Error(p.id+' unique anchor mismatch');
    const base=run(p,'BASELINE');
    if(base.status!==0||!hasResult(base.stdout,'ok',p.name)||!/^# fail 0$/m.test(base.stdout.replace(/\r/g,'')))throw Error(p.id+' baseline not green');
    try {
      writeFileSync(path,source.replace(p.anchor,p.replacement));
      const changed=run(p,'MUTANT');
      if(changed.status!==1||!hasResult(changed.stdout,'not ok',p.name)||!changed.stdout.includes('ERR_ASSERTION')||!changed.stdout.includes(p.assertion))throw Error(p.id+' SURVIVED or PROBE-ERROR');
      console.log('FIX03_MUTATION '+p.id+' KILLED by '+p.assertion);
    }finally{
      writeFileSync(path,original);
      if(sha(readFileSync(path))!==sha(original))throw Error(p.id+' restore mismatch');
      console.log('FIX03_RESTORED '+p.id+' '+sha(original));
    }
  }
}finally{
  writeFileSync(path,original);
  if(sha(readFileSync(path))!==sha(original))throw Error('final restore mismatch');
}
console.log('FIX03_MUTATION_SUMMARY 5/5 KILLED; original bytes restored');
