// FINAL F-03: original design P1–P6, not FIX-02B P05 or FIX-03 M05.
// Only run in the disposable CI checkout; restore exact bytes after every variant.
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
const provider='packages/storage/local-provider.ts', reader='packages/storage/exact-identity-reader.ts', exact='packages/storage/exact-identity.ts';
const suite=n=>'tests/suites/'+readdirSync('tests/suites').filter(f=>f.startsWith(n+'-')&&f.endsWith('.test.ts'))[0];
const out='final-probe-evidence';
mkdirSync(out,{recursive:true});
const unsafe="  if (verified.kind === 'legacy-unsafe') return { kind: 'unprovable', reason: 'legacy-unsafe' };";
const plans=[
{id:'P1-path',file:reader,anchor:'    stats = await lstat(absPath, { bigint: true });',replacement:'    stats = (await lstat(absPath)) as unknown as BigIntStats;',cases:[[suite('140'),'E01-01'],[suite('143'),'A10 ']]},
{id:'P1-handle',file:reader,anchor:'    stats = await handle.stat({ bigint: true });',replacement:'    stats = (await handle.stat()) as unknown as BigIntStats;',cases:[[suite('140'),'E02-01'],[suite('143'),'A09 ']]},
{id:'P2',file:exact,anchor:'    view.ino.toString(10)',replacement:'    String(Number(view.ino))',cases:[[suite('139'),'C01-02'],[suite('139'),'C01-04']]},
{id:'P3',file:exact,anchor:unsafe,replacement:"  if (verified.kind === 'legacy-unsafe') return BigInt(Number(verified.dev)) === current.dev && BigInt(Number(verified.ino)) === current.ino ? { kind: 'match', source: 'legacy' } : { kind: 'mismatch', reason: 'legacy-differs' };",cases:[[suite('139'),'C05-05'],[suite('143'),'A08 ']]},
{id:'P4',file:provider,anchor:'    const read = await readPathIdentity(absPath);\n    if (!read.ok || !sameEntryIdentity(read.identity, reservation)) return;\n    await unlink(absPath);',replacement:'    await unlink(absPath);',cases:[[suite('90'),'R1-01a'],[suite('90'),'R1-01c'],[suite('140'),'E07-01']]},
{id:'P5',file:provider,anchor:"return withIdentity({ status: 'COMMITTED' as const, contentVersion: committedVersion });",replacement:"committedIdentity = (await exactStatsForIdentity(faults, check.absolutePath)).text;\n    return withIdentity({ status: 'COMMITTED' as const, contentVersion: committedVersion });",cases:[['tests/helpers/fix03-b-commit-provenance.ts','F03-B04 ']]},
{id:'P6',file:exact,anchor:'export function matchRecord(record: ParsedIdentity, current: ExactEntryIdentity): RecordMatch {',replacement:"export function matchRecord(record: ParsedIdentity, current: ExactEntryIdentity): RecordMatch {\n  const result = originalMatchRecord(record, current);\n  return result.kind === 'unprovable' ? { kind: 'mismatch', reason: 'legacy-differs' } : result;\n}\nfunction originalMatchRecord(record: ParsedIdentity, current: ExactEntryIdentity): RecordMatch {",cases:[[suite('139'),'C05-05'],[suite('143'),'A11 '],[suite('143'),'A08 '],[suite('143'),'A19 ']]},
];
const sha=b=>createHash('sha256').update(b).digest('hex');
const results=[];
function run(file,prefix,label){
  const pattern='^'+prefix.replace(/[.*+?^$${}()|[\]\\]/g,'\\$&');
  const p=spawnSync(process.execPath,['--test','--test-reporter=tap','--test-timeout=20000','--test-name-pattern='+pattern,file],{encoding:'utf8',timeout:60000,maxBuffer:8*1024*1024,windowsHide:true});
  const log=(p.stdout??'')+(p.stderr??'');
  writeFileSync(out+'/'+label+'.tap',log);
  const rows=[...(p.stdout??'').replace(/\r/g,'').matchAll(/^(ok|not ok) \d+ - (.*)$/gm)].map(m=>({status:m[1],name:m[2]}));
  const row=rows.find(r=>r.name.startsWith(prefix));
  const summary=Object.fromEntries([...(p.stdout??'').replace(/\r/g,'').matchAll(/^# (tests|pass|fail|cancelled|skipped|todo) (\d+)$/gm)].map(m=>[m[1],+m[2]]));
  let verdict='PROBE-ERROR';
  if(!p.error&&!p.signal&&row&&summary.tests===1&&summary.cancelled===0&&summary.skipped===0&&summary.todo===0){
    if(p.status===0&&row.status==='ok'&&summary.fail===0)verdict='GREEN';
    else if(p.status===1&&row.status==='not ok'&&summary.fail===1){
      // Existing tests sometimes enforce invariants by directly reading a file
      // or requiring a successful Provider read, rather than assert.throws().
      // Accept only the exact independently inspected failure sites, never arbitrary errors.
      const normalized=log.replace(/\\/g,'/').replace(/\/+/g,'/');
      const namedPathFailure=label==='P1-path-1-mutant'&&file===suite('143')&&prefix==='A10 '&&
        log.includes("code: 'ERR_TEST_FAILURE'")&&log.includes('Stats 的 dev/ino 不是 bigint；读取时必须带 { bigint: true }')&&
        normalized.includes('Object.identityOf (file:///')===false&&
        normalized.includes('Object.identityOf (file:/')&&normalized.includes('/packages/storage/local-provider.ts:1886:15')&&normalized.includes('/tests/suites/143-fs-identity-cutover-red.test.ts:178:14');
      const missingSites={
        'P4-0-mutant':{prefix:'R1-01a',file:suite('90'),site:'/tests/suites/90-s11ux02c03p2r1-trash-provider-safety.test.ts:131:18',path:'/root/.weavespace/trash/op-r1-prov-0001/payload',operation:'lstat'},
        'P4-1-mutant':{prefix:'R1-01c',file:suite('90'),site:'/tests/suites/90-s11ux02c03p2r1-trash-provider-safety.test.ts:170:18',path:'/root/a.md',operation:'open'},
        'P4-2-mutant':{prefix:'E07-01',file:suite('140'),site:'/tests/suites/140-fs-identity-provider-reader.test.ts:501:18',path:'/root/.weavespace/trash/op-02a-reader-0001/payload',operation:'lstat'},
      };
      const m=missingSites[label];
      const missingForeign=m&&m.file===file&&m.prefix===prefix&&log.includes("code: 'ENOENT'")&&
        normalized.includes('ENOENT: no such file or directory, '+m.operation+" '")&&normalized.includes(m.path+"'")&&normalized.includes(m.site);
      if(log.includes("code: 'ERR_ASSERTION'")){verdict='KILLED';}
      else if(namedPathFailure||missingForeign){verdict='KILLED_EXPECTED_BEHAVIOR';}
    }
  }
  return {file,prefix,exit:p.status,verdict,row,summary};
}
for(const p of plans){
  const bytes=readFileSync(p.file),source=bytes.toString('utf8'),digest=sha(bytes);
  const entry={id:p.id,file:p.file,originalSha256:digest,cases:[],restored:false};
  results.push(entry);
  try{
    assert.equal(source.split(p.anchor).length,2,p.id+' anchor not unique');
    for(let i=0;i<p.cases.length;i++){
      const [file,prefix]=p.cases[i],base=run(file,prefix,p.id+'-'+i+'-baseline');
      if(base.verdict!=='GREEN'){entry.cases.push({base});throw Error('Baseline failed: '+prefix);}
      let mutant;
      try{writeFileSync(p.file,source.replace(p.anchor,p.replacement));mutant=run(file,prefix,p.id+'-'+i+'-mutant');}
      finally{writeFileSync(p.file,bytes);assert.equal(sha(readFileSync(p.file)),digest);}
      entry.cases.push({base,mutant});
    }
    entry.verdict=entry.cases.some(c=>c.mutant?.verdict==='PROBE-ERROR')?'PROBE-ERROR':entry.cases.some(c=>['KILLED','KILLED_EXPECTED_BEHAVIOR'].includes(c.mutant?.verdict))?'KILLED':'SURVIVED';
  }catch(e){entry.verdict='PROBE-ERROR';entry.error=String(e);}
  finally{writeFileSync(p.file,bytes);entry.restored=sha(readFileSync(p.file))===digest;if(!entry.restored)throw Error('Restoration failed');writeFileSync(out+'/results.json',JSON.stringify(results,null,2)+'\n');}
  console.log(JSON.stringify(entry));
}
// Surviving cases must be reviewed, not silently counted as kills. Never classify a syntax or setup error as a kill.
const errors=results.filter(r=>r.verdict==='PROBE-ERROR');
console.log('FINAL ORIGINAL PROBES '+JSON.stringify({variants:results.length,killed:results.filter(r=>r.verdict==='KILLED').length,survived:results.filter(r=>r.verdict==='SURVIVED').length,errors:errors.length}));
if(errors.length)process.exitCode=2;
