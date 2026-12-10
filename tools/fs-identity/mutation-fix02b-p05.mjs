// Independent P05: ephemeral CI checkout via temporary source edit, bounded child, always restore bytes.
import { readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
const path='packages/storage/local-provider.ts';
const original=readFileSync(path), digest=b=>createHash('sha256').update(b).digest('hex');
const src=original.toString('utf8'), anchor='const sameEntryIdentity = sameExactIdentity;';
if(src.split(anchor).length!==2)throw Error('P05 anchor mismatch');
const args=['--test','--test-timeout=15000','--test-name-pattern=^P05 ','tests/suites/143-fs-identity-cutover-red.test.ts'];
function run(label){
 const r=spawnSync(process.execPath,args,{encoding:'utf8',timeout:30000,maxBuffer:8*1024*1024,windowsHide:true});
 console.log(label+' native status='+r.status+' signal='+r.signal);console.log(r.stdout);console.log(r.stderr);
 if(r.error||r.signal||r.status===null)throw Error(label+' execution failed');
 return r;
}
try {
 const normal=run('P05-BASELINE');
 if(normal.status!==0||!/^ok \d+ - P05 /m.test(normal.stdout))throw Error('P05 baseline not green');
 const changed="import { legacyIdentityText } from './exact-identity-reader.ts';\n"+src.replace(anchor,"const sameEntryIdentity = (left: EntryIdentity | null, right: EntryIdentity | null): boolean => left !== null && right !== null && legacyIdentityText(left) === legacyIdentityText(right);");
 writeFileSync(path,changed);
 const mutant=run('P05-MUTANT');
 if(mutant.status!==1||!/^not ok \d+ - P05 /m.test(mutant.stdout)||!mutant.stdout.includes('P05 must reject wrong object')||!mutant.stdout.includes('MOVED'))throw Error('P05 SURVIVED or PROBE-ERROR');
 console.log('P05 KILLED: actual provider outcome MOVED, expected REJECTED');
} finally {
 writeFileSync(path,original);
 if(digest(readFileSync(path))!==digest(original))throw Error('P05 restore mismatch');
 console.log('P05 RESTORED SHA256 '+digest(original));
}
