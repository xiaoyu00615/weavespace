// Diagnostic-only. Exact source under test is outside this driver checkout.
import assert from 'node:assert/strict';
import { realpathSync, lstatSync, mkdirSync, mkdtempSync, writeFileSync, readFileSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
const source=resolve(process.argv[2]), sha=process.argv[3];
assert.equal(execFileSync('git',['rev-parse','HEAD'],{cwd:source,encoding:'utf8'}).trim(),sha);
assert.equal(process.platform,'win32');
const { createRootBoundary, resolveInBoundary }=await import(pathToFileURL(join(source,'packages/storage/path-safety.ts')).href);
const base=mkdtempSync(join(realpathSync.native(tmpdir()),'ws-c07-order-'));
const root=join(base,'root'),outside=join(base,'outside');
mkdirSync(root);mkdirSync(outside);
const native=realpathSync.native;
const evidence={sha,node:process.version,platform:process.platform,probe:'deterministic injected interleaving; not a replay of original CI failure',cases:[]};
try {
 const boundary=createRootBoundary(root);
 const ordinary=join(boundary.canonicalRoot,'ordinary.md');
 const sentinel=Buffer.from('ordinary existing bytes');
 let injections=0;
 realpathSync.native=function(path,...args){
   try{return native(path,...args);}
   catch(e){
     // The native read really returned ENOENT; create only the owned ordinary fixture
     // before passing that same exception back into the unmodified production caller.
     if(injections===0 && typeof path==='string' && path===ordinary && e.code==='ENOENT'){
       writeFileSync(ordinary,sentinel,{flag:'wx'});
       injections++;
       evidence.interleaving={realpathError:e.code,lstatAfterExists:lstatSync(ordinary).isFile(),nativeAfter:native(ordinary)};
     }
     throw e;
   }
 };
 let observed;
 try { observed=resolveInBoundary(boundary,'ordinary.md'); }
 finally { realpathSync.native=native; }
 assert.equal(injections,1,'probe must establish real ENOENT -> ordinary creation');
 assert.deepEqual(readFileSync(ordinary),sentinel);
 evidence.cases.push({name:'ordinary appeared between realpath and lstat',observed,bytesUnchanged:true});
 // Ordinary existing and absent cases still resolve; real junction to outside rejects.
 const existing=resolveInBoundary(boundary,'ordinary.md');
 const absent=resolveInBoundary(boundary,'absent.md');
 assert.equal(existing.ok,true);assert.equal(absent.ok,true);
 const link=join(root,'escape');
 symlinkSync(outside,link,'junction');
 const unsafe=resolveInBoundary(boundary,'escape/blocked.md');
 assert.equal(unsafe.ok,false);assert.equal(unsafe.errorCode,'ERR_PATH_OUTSIDE_ROOT');
 evidence.cases.push({name:'ordinary existing',observed:existing},{name:'ordinary absent',observed:absent},{name:'actual outside junction',observed:unsafe});
 evidence.hypothesisReproduced=observed.ok===false&&observed.errorCode==='ERR_PATH_OUTSIDE_ROOT';
 console.log(JSON.stringify(evidence,null,2));
} finally {
 realpathSync.native=native;
 rmSync(base,{recursive:true,force:true});
}
