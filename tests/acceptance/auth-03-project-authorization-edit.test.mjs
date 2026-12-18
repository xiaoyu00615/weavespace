import assert from 'node:assert/strict';
import {test} from 'node:test';
import {existsSync,mkdtempSync,realpathSync,readdirSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {createBootstrapStore} from '../../tools/dev/v01-ai-bootstrap.mjs';
import {createFileProjectStore} from '../../apps/server/src/store/file-store.ts';

const revision='a'.repeat(64),newRevision='b'.repeat(64);
const A={projectId:'fixture-a',rootToken:'1:2:3'},B={projectId:'fixture-b',rootToken:'4:5:6'};
const url=new URL('../../apps/server/src/ai-project-authorization-edit.ts',import.meta.url);
const exists=existsSync(fileURLToPath(url));
const create=exists?(await import(url.href)).createAiProjectAuthorizationEdit:undefined;

test('AUTH03-C01 a real open FileStore prevents the legacy CLI bootstrap writer',()=>{
 const dir=mkdtempSync(join(realpathSync.native(tmpdir()),'ws-auth03-lock-'));
 const receipts=new Map();
 const vault={read:key=>receipts.get(key)??null,write:(key,value)=>{receipts.set(key,value);return true;},remove:key=>receipts.delete(key)};
 let owner;
 try{
  const bootstrap=createBootstrapStore(dir,vault);
  const initial={version:1,projects:[A],catalog:[]};
  bootstrap.save(initial);
  owner=createFileProjectStore({dir});
  assert.ok(existsSync(join(dir,'workspace.lock')));
  const before=readdirSync(dir).sort();
  assert.throws(()=>bootstrap.save({...initial,projects:[B]}),/Close Host/);
  assert.deepEqual(readdirSync(dir).sort(),before);
  assert.deepEqual(JSON.parse(bootstrap.load()),initial);
 }finally{try{owner?.close();}finally{rmSync(dir,{recursive:true,force:true});}}
});

test('AUTH03-R00 the internal transaction boundary exists',()=>{
 assert.equal(typeof create,'function','AUTH-03 internal transaction service has not been implemented');
});

const pending={skip:exists?false:'waiting for the internal service (AUTH03-R00)'};
const grant={expectedRevision:revision,projectId:B.projectId,operation:'grant'};
const revoke={expectedRevision:revision,projectId:A.projectId,operation:'revoke'};

function fixture(){
 const state={mode:'development',owned:true,allowed:true,revision,grants:[A],
  eligible:[{...A,name:'Fixture A'},{...B,name:'Fixture B'}],
  calls:[],approved:true,active:false,reserved:false,receipt:'verified',
  published:0,restricted:0};
 const signal=new AbortController();
 let approvalHook=()=>{},receiptHook=()=>{};
 const service=create({
  enabled:()=>state.mode==='development',
  ownsStore:()=>state.owned,
  readSnapshot:()=>structuredClone({revision:state.revision,grants:state.grants,eligible:state.eligible}),
  approve:async()=>{state.calls.push('approve');await approvalHook();return state.approved;},
  tryReserveProject:()=>{
   if(state.active||state.reserved)return null;
   state.reserved=true;return ()=>{state.reserved=false;};
  },
  withCommit:async work=>{state.calls.push('commit-admission');return work();},
  commit:async(_plan,canCommit)=>{receiptHook();if(!canCommit())return 'not-committed';state.calls.push('receipt-write');return state.receipt;},
  publish:next=>{state.calls.push('publish');state.published++;state.grants=structuredClone(next);},
  restrict:()=>{state.calls.push('restrict');state.restricted++;},
 });
 return {state,signal,onApproval:fn=>{approvalHook=fn;},onReceipt:fn=>{receiptHook=fn;},
  edit:req=>service.edit(req,{signal:signal.signal,isAuthorized:()=>state.allowed})};
}

test('AUTH03-R01 release and unowned Store stop before confirmation',pending,async()=>{
 for(const patch of [{mode:'release'},{owned:false}]){
  const f=fixture();Object.assign(f.state,patch);
  assert.equal(await f.edit(grant),'unavailable');
  assert.deepEqual(f.state.calls,[]);
 }
});

test('AUTH03-R02 rejection or cancellation while waiting commits nothing',pending,async()=>{
 for(const mode of ['reject','cancel']){
  const f=fixture();
  f.onApproval(()=>{if(mode==='reject')f.state.approved=false;else f.signal.abort();});
  assert.equal(await f.edit(grant),'denied');
  assert.deepEqual(f.state.calls,['approve']);
 }
});

test('AUTH03-R03 changed revision during approval does not commit',pending,async()=>{
 const f=fixture();f.onApproval(()=>{f.state.revision=newRevision;});
 assert.equal(await f.edit(grant),'conflict');
 assert.equal(f.state.calls.includes('receipt-write'),false);
});

test('AUTH03-R04 changed project identity or Store ownership after confirmation refuses commit',pending,async()=>{
 for(const condition of ['root','lock','session']){
  const f=fixture();
  f.onApproval(()=>{
   if(condition==='lock')f.state.owned=false;
   else if(condition==='session')f.state.allowed=false;
   else f.state.eligible[1]={...f.state.eligible[1],rootToken:'7:8:9'};
  });
  assert.equal(await f.edit(grant),{root:'conflict',lock:'unavailable',session:'denied'}[condition]);
  assert.equal(f.state.calls.includes('receipt-write'),false);
 }
});

test('AUTH03-R05 uncertain receipt never publishes and restricts effective access',pending,async()=>{
 const f=fixture();f.state.receipt='unknown';
 assert.equal(await f.edit(revoke),'unknown');
 assert.equal(f.state.published,0);
 assert.equal(f.state.restricted,1);
 assert.equal(f.state.reserved,false);
});

test('AUTH03-R06 busy project refuses revocation without changing its grant',pending,async()=>{
 const f=fixture();f.state.active=true;
 assert.equal(await f.edit(revoke),'busy');
 assert.deepEqual(f.state.grants,[A]);
 assert.equal(f.state.calls.includes('receipt-write'),false);
});

test('AUTH03-R07 confirmed receipt precedes publication and reservation is released',pending,async()=>{
 const f=fixture();
 assert.equal(await f.edit(grant),'committed');
 assert.ok(f.state.calls.indexOf('approve')<f.state.calls.indexOf('receipt-write'));
 assert.ok(f.state.calls.indexOf('receipt-write')<f.state.calls.indexOf('publish'));
 assert.deepEqual(f.state.grants,[A,B]);
 assert.equal(f.state.reserved,false);
});


test('AUTH03-R08 adapter rechecks ownership immediately before touching its receipt',pending,async()=>{
 const f=fixture();f.onReceipt(()=>{f.state.owned=false;});
 assert.equal(await f.edit(grant),'unavailable');
 assert.equal(f.state.calls.includes('receipt-write'),false);
 assert.equal(f.state.published,0);
 assert.equal(f.state.reserved,false);
});

test('AUTH03-R09 uncertain result blocks repeating the same operation in this owner',pending,async()=>{
 const f=fixture();f.state.receipt='unknown';
 assert.equal(await f.edit(revoke),'unknown');
 const count=f.state.calls.length;f.state.receipt='verified';
 assert.equal(await f.edit(revoke),'unknown');
 assert.equal(f.state.calls.length,count);
});
