/** FIX-03-C: real HTTP, Document, LocalProvider and persisted Store integration. */
import assert from 'node:assert/strict';
import { lstatSync, readFileSync, readdirSync, renameSync, realpathSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { test } from 'node:test';
import { createShellServer } from '../../apps/server/src/server.ts';
import { createFakePicker } from '../../apps/server/src/folder-picker/fake-picker.ts';
import { serializeConfig, parseConfig } from '../../apps/server/src/store/config.ts';
import { rootTokenOf, contentVersionOf, type StorageFaultHooks } from '../../packages/storage/index.ts';
import { encodeExactIdentity } from '../../packages/storage/exact-identity.ts';
const projectId='proj', stamp='2026-12-06T00:00:00.000Z';
const old='original body\n', next='edited draft\n', external='external object\n';
const id=(p:string)=>{const s=lstatSync(p,{bigint:true});return encodeExactIdentity({dev:s.dev,ino:s.ino});};
function snap(p:string){try{return {identity:id(p),bytes:readFileSync(p).toString('hex')}}catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return null;throw e;}}
const log=(label:string,data:unknown)=>console.log('FIX03_C '+JSON.stringify({label,data}));
type Mode='normal'|'precommit-replacement'|'unknown-after-commit'|'postcommit-replacement'|'trash';
async function scenario(mode:Mode){
  const base=await mkdtemp(join(realpathSync.native(tmpdir()),'ws-fix03-c-'));
  const root=join(base,'root'),storeDir=join(base,'store'),target=join(root,'a.md'),foreign=join(base,'foreign'),parked=join(base,'parked');
  let server:Awaited<ReturnType<typeof createShellServer>>|undefined;
  try{
    await mkdir(root);await mkdir(storeDir);await writeFile(target,old);await writeFile(foreign,external);
    const tokenRoot=rootTokenOf(root),original=snap(target),foreignBefore=snap(foreign);
    assert.ok(original&&foreignBefore);assert.notEqual(original.identity,foreignBefore.identity);
    const configPath=join(storeDir,'workspace.json');
    await writeFile(configPath,serializeConfig({version:5,commitSeq:0,issuedIds:[projectId],revoked:[],
      projects:[{projectId,name:'project',rootDir:root,canonicalRoot:root,rootToken:tokenRoot,grantedAt:stamp,grantSource:'os-dialog'}],
      hidden:[],trash:[],metadata:[]}));
    let hits=0,temp='';
    const faults:StorageFaultHooks={
      atCheckpoint(checkpoint){
        if(mode!=='precommit-replacement'||checkpoint!=='C3')return;
        hits++;const names=readdirSync(root).filter(n=>n.startsWith('.ws-tmp-'));assert.equal(names.length,1);
        temp=join(root,names[0]);renameSync(temp,parked);renameSync(foreign,temp);
      },
      afterCommit(){
        if(mode==='unknown-after-commit'){hits++;throw Error('intentional lost confirmation');}
        if(mode==='postcommit-replacement'){hits++;renameSync(target,parked);renameSync(foreign,target);}
      },
      afterMoveReserve(){
        if(mode==='trash'){hits++;renameSync(target,parked);renameSync(foreign,target);}
      },
    };
    server=await createShellServer({port:0,managedStore:{dir:storeDir,picker:createFakePicker([])},managedProviderFaults:faults});
    const url=server.url;
    const auth=await fetch(url+'/api/session-token',{signal:AbortSignal.timeout(5000)});assert.equal(auth.status,200);
    const {token}=await auth.json() as {token:string};assert.ok(token);
    async function request(path:string,body?:unknown){
      const res=await fetch(url+path,{method:body===undefined?'GET':'POST',headers:{'x-ws-token':token,origin:url,'content-type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(10000)});
      return {status:res.status,body:await res.json() as any};
    }
    async function state(){const p=parseConfig(await readFile(configPath,'utf8'));assert.ok(p);return p.state;}
    if(mode==='trash'){
      const opId='op-fix03-c-residue',req={projectId,path:'a.md',opId};
      const result=await request('/api/trash/entry',req);
      const dir=join(root,'.weavespace','trash',opId),manifest=join(dir,'manifest.json'),payload=join(dir,'payload');
      const row=(await state()).trash.find(x=>x.opId===opId);
      const first={target:snap(target),parked:snap(parked),manifest:snap(manifest),payload:snap(payload)};
      const replay=await request('/api/trash/entry',req);
      const lookup=await request('/api/trash/op?projectId=proj&opId='+opId);
      log('C05-trash',{hits,result,row,first,replay,lookup});
      assert.equal(hits,1);assert.equal(result.status,409);assert.equal(result.body.errorCode,'ERR_ENTRY_SOURCE_CHANGED');
      assert.equal(row?.state,'aborted');assert.equal(row?.identity,original.identity);
      assert.deepEqual(first.target,foreignBefore);assert.deepEqual(first.parked,original);assert.equal(first.payload,null);assert.ok(first.manifest);
      assert.equal(JSON.parse(Buffer.from(first.manifest.bytes,'hex').toString('utf8')).identity,original.identity);
      assert.equal(replay.status,409);assert.equal(replay.body.replayed,true);
      assert.match(replay.body.entry.note,/可能有保留的事务残留/);assert.doesNotMatch(replay.body.entry.note,/文件仍在原位置/);
      assert.equal(lookup.body.outcome,'aborted');assert.deepEqual(snap(manifest),first.manifest);assert.deepEqual(snap(target),foreignBefore);
      return;
    }
    const hidden=await request('/api/workspace/hide',{projectId,path:'a.md'});assert.equal(hidden.status,200);
    const metadata=await request('/api/metadata/set',{projectId,path:'a.md',alias:'kept alias',tags:['kept']});assert.equal(metadata.status,200);
    const before=await state();assert.equal(before.hidden.length,1);assert.equal(before.metadata.length,1);
    assert.equal(before.hidden[0].identity,original.identity);assert.equal(before.metadata[0].identity,original.identity);
    const opened=await request('/api/open',{projectId,path:'a.md'});assert.equal(opened.status,200);
    const {sessionId,viewId,baseVersion}=opened.body.document;assert.equal(baseVersion,contentVersionOf(old));
    const edited=await request('/api/edit',{sessionId,viewId,buffer:next,expectedVersion:baseVersion});assert.equal(edited.status,200);
    const saved=await request('/api/save',{sessionId,viewId,expectedVersion:edited.body.document.baseVersion});
    const after=await state(),doc=saved.body.document,actual={target:snap(target),parked:snap(parked),temp:temp?snap(temp):null};
    const hiddenView=await request('/api/workspace/hidden?projectId=proj'),metadataView=await request('/api/metadata?projectId=proj');
    log(mode,{hits,saved,before:{hidden:before.hidden,metadata:before.metadata,commitSeq:before.commitSeq},after:{hidden:after.hidden,metadata:after.metadata,commitSeq:after.commitSeq},actual,hiddenView,metadataView});
    assert.equal(doc.content,next);
    if(mode==='normal'){
      assert.equal(hits,0);assert.equal(saved.status,200);assert.equal(saved.body.status,'COMMITTED');assert.equal(doc.dirty,false);assert.equal(doc.documentState,'CLEAN');
      assert.equal(doc.baseVersion,contentVersionOf(next));assert.equal(actual.target?.bytes,Buffer.from(next).toString('hex'));assert.notEqual(actual.target?.identity,original.identity);
      assert.equal(saved.body.hiddenRefresh,'refreshed');assert.equal(after.hidden[0].identity,actual.target?.identity);assert.equal(after.metadata[0].identity,actual.target?.identity);
      assert.equal(after.metadata[0].alias,'kept alias');assert.deepEqual(after.metadata[0].tags,['kept']);assert.equal(hiddenView.body.entries[0].state,'active');assert.equal(metadataView.body.entries[0].state,'active');
    }else{
      assert.equal(hits,1);assert.deepEqual(after.hidden,before.hidden);assert.deepEqual(after.metadata,before.metadata);assert.equal(after.commitSeq,before.commitSeq);
      if(mode==='precommit-replacement'){
        assert.equal(saved.status,422);assert.equal(saved.body.status,'FAILED');assert.equal(saved.body.errorCode,'ERR_STORAGE_IO');
        assert.equal(doc.dirty,true);assert.equal(doc.documentState,'FAILED');assert.equal(doc.baseVersion,baseVersion);assert.equal(saved.body.hiddenRefresh,'none');
        assert.deepEqual(actual.target,original);assert.deepEqual(actual.temp,foreignBefore);assert.equal(actual.parked?.bytes,Buffer.from(next).toString('hex'));
        assert.equal(hiddenView.body.entries[0].state,'active');assert.equal(metadataView.body.entries[0].state,'active');
      }else if(mode==='unknown-after-commit'){
        assert.equal(saved.status,202);assert.equal(saved.body.status,'UNKNOWN');assert.equal(doc.dirty,true);assert.equal(doc.documentState,'OUTCOME_UNKNOWN');assert.equal(doc.baseVersion,baseVersion);
        assert.equal(actual.target?.bytes,Buffer.from(next).toString('hex'));assert.notEqual(actual.target?.identity,original.identity);assert.equal(saved.body.hiddenRefresh,'none');
        assert.equal(hiddenView.body.entries[0].state,'rebound');assert.equal(metadataView.body.entries[0].state,'rebound');
      }else{
        assert.equal(saved.status,200);assert.equal(saved.body.status,'COMMITTED');assert.equal(doc.dirty,false);assert.equal(doc.baseVersion,contentVersionOf(next));
        assert.deepEqual(actual.target,foreignBefore);assert.equal(actual.parked?.bytes,Buffer.from(next).toString('hex'));
        assert.equal(saved.body.hiddenRefresh,'skipped');assert.equal(saved.body.hiddenRefreshReason,'post-mismatch');
        assert.equal(hiddenView.body.entries[0].state,'rebound');assert.equal(metadataView.body.entries[0].state,'rebound');
      }
    }
  }finally{try{await server?.close()}finally{await rm(base,{recursive:true,force:true})}}
}
test('F03-C01 committed save refreshes both exact identity records',()=>scenario('normal'));
test('F03-C02 rejected temp replacement keeps draft and both records',()=>scenario('precommit-replacement'));
test('F03-C03 lost postcommit confirmation keeps dirty and never rebinds records',()=>scenario('unknown-after-commit'));
test('F03-C04 postcommit external replacement never rebinds records to foreign object',()=>scenario('postcommit-replacement'));
test('F03-C05 rejected trash residue is retained and replay note is truthful',()=>scenario('trash'));
