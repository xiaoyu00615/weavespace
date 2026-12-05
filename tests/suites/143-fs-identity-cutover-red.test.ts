/** FIX-02B-A: RED-first. Physical files are real; identity collision is injected, not claimed NTFS allocation. */
import assert from 'node:assert/strict';
import { existsSync, lstatSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createLocalProvider, type StorageFaultHooks, rootTokenOf } from '../../packages/storage/index.ts';
import { encodeExactIdentity, type ExactEntryIdentity } from '../../packages/storage/exact-identity.ts';
import { legacyIdentityText } from '../../packages/storage/exact-identity-reader.ts';
import { classifyHiddenRecord } from '../../apps/server/src/hidden.ts';
import { decideHiddenRefresh } from '../../apps/server/src/hidden-refresh.ts';
import { classifyMetadataRecord, markMetadata } from '../../apps/server/src/metadata.ts';
import { reconcileTrash } from '../../apps/server/src/trash.ts';
import { createFileProjectStore, CONFIG_FILE } from '../../apps/server/src/store/index.ts';
import { parseConfig, serializeConfig, type ConfigMetadataEntry, type ConfigHiddenEntry } from '../../apps/server/src/store/config.ts';
import { createShellServer } from '../../apps/server/src/server.ts';
import { createFakePicker } from '../../apps/server/src/folder-picker/fake-picker.ts';

const A = { dev: 42n, ino: 9007199254740992n };
const B = { dev: 42n, ino: 9007199254740993n };
const S = { dev: 42n, ino: 12345n };
const T = { dev: 42n, ino: 12346n };
const OWNER = { dev: 42n, ino: 1000n };
const raw = legacyIdentityText(A);
const stamp = '2026-12-05T00:00:00.000Z';
const op = 'op-red-0001';
const key = (i: ExactEntryIdentity) => `${i.dev}:${i.ino}`;
const actual = (p: string) => { const s = lstatSync(p, { bigint: true }); return { dev: s.dev, ino: s.ino }; };
const snapshot = (p: string) => existsSync(p) ? { id: key(actual(p)), bytes: readFileSync(p).toString('hex') } : null;
const marker = (root: string) => join(root, '.weavespace', '.ws-internal');
const payload = (root: string) => join(root, '.weavespace', 'trash', op, 'payload');
const manifest = (root: string) => join(root, '.weavespace', 'trash', op, 'manifest.json');
function evidence(label: string, row: unknown) { console.log('IDENTITY_EVIDENCE '+JSON.stringify({label,row})); }
function collision() {
  assert.notEqual(key(A),key(B));
  assert.equal(legacyIdentityText(A),legacyIdentityText(B));
  evidence('constructed-pair',{a:key(A),b:key(B),legacy:raw});
}
async function fixture(fn: (h: { root: string; outside: string; provider: ReturnType<typeof createLocalProvider>; map(p: string, id: ExactEntryIdentity): void; faults: StorageFaultHooks }) => Promise<void>) {
  const base = await mkdtemp(join(tmpdir(),'ws-02b-red-'));
  try {
    const root = join(base,'root'), outside = join(base,'outside');
    await mkdir(root); await mkdir(outside);
    await writeFile(join(root,'a.md'),'AAAA');
    await writeFile(join(root,'b.md'),'BBBB');
    await mkdir(join(root,'d1')); await mkdir(join(root,'d2'));
    // Owner mapped safe on BOTH legacy and new implementations, except A06 which deliberately overrides it.
    await mkdir(join(root,'.weavespace'));
    const map = new Map<string,ExactEntryIdentity>();
    const bind = (p:string,id:ExactEntryIdentity) => {
      const observed=key(actual(p));
      map.set(observed,id);
      evidence('bind',{path:p,actual:observed,injected:key(id)});
    };
    bind(join(root,'.weavespace'),OWNER);
    const faults: StorageFaultHooks = { identityReadForTest(p,id) {
      const projected = map.get(key(id)) ?? id;
      if (projected !== id) evidence('read',{path:p,actual:key(id),injected:key(projected)});
      return projected;
    }};
    const provider = createLocalProvider({rootDir:root,faults});
    await fn({root,outside,provider,map:bind,faults});
  } finally { await rm(base,{recursive:true,force:true}); }
}
function checkRejected(label:string, result: {status:string}, expectedCode:string, before:unknown, after:unknown) {
  evidence(label,{result,before,after});
  assert.equal(result.status,'REJECTED',label+' must reject wrong object');
  assert.equal((result as {errorCode?:string}).errorCode,expectedCode);
  assert.deepEqual(after,before,label+' physical state unchanged');
}
test('A00 positive real trash and restore with usable owner and object', async()=>{
  await fixture(async h=>{
    const p=join(h.root,'a.md'); h.map(p,S);
    const before=snapshot(p);
    const id=await h.provider.identityOf!( 'a.md'); assert.ok(id);
    const moved=await h.provider.trashEntry!(op,'a.md',id); evidence('A00-trash',moved);
    assert.equal(moved.status,'MOVED'); assert.deepEqual(snapshot(payload(h.root)),before);
    const restored=await h.provider.restoreEntry!(op,'a.md',id,4); evidence('A00-restore',restored);
    assert.equal(restored.status,'MOVED'); assert.deepEqual(snapshot(p),before);
    assert.equal(existsSync(payload(h.root)),false);
  });
});
test('A01 public trash rejects another simultaneous object with colliding Number identity',async()=>{
  collision(); await fixture(async h=>{
    const a=join(h.root,'a.md'),b=join(h.root,'b.md'); h.map(a,A);h.map(b,B);
    assert.notEqual(key(actual(a)),key(actual(b)));
    const expected=await h.provider.identityOf!('a.md');assert.ok(expected);
    const before={a:snapshot(a),b:snapshot(b),payload:null,marker:false};
    const result=await h.provider.trashEntry!(op,'b.md',expected);
    checkRejected('A01',result,'ERR_ENTRY_SOURCE_CHANGED',before,{a:snapshot(a),b:snapshot(b),payload:snapshot(payload(h.root)),marker:existsSync(marker(h.root))});
  });
});
test('A02 public move rejects another simultaneous object with colliding Number identity',async()=>{
  collision(); await fixture(async h=>{
    const a=join(h.root,'a.md'),b=join(h.root,'b.md'),out=join(h.root,'moved.md'); h.map(a,A);h.map(b,B);
    assert.notEqual(key(actual(a)),key(actual(b)));
    const expected=await h.provider.identityOf!('a.md');assert.ok(expected);
    const before={a:snapshot(a),b:snapshot(b),out:null};
    const result=await h.provider.moveEntry!('b.md','','moved.md',expected);
    checkRejected('A02',result,'ERR_ENTRY_SOURCE_CHANGED',before,{a:snapshot(a),b:snapshot(b),out:snapshot(out)});
  });
});
test('A03 move rejects a different target directory with colliding Number identity',async()=>{
  collision(); await fixture(async h=>{
    const a=join(h.root,'a.md'),d1=join(h.root,'d1'),d2=join(h.root,'d2');h.map(a,S);h.map(d1,A);h.map(d2,B);
    assert.notEqual(key(actual(d1)),key(actual(d2)));
    const id=await h.provider.identityOf!('a.md'),target=await h.provider.identityOf!('d1');assert.ok(id);assert.ok(target);
    const before={source:snapshot(a),out:null};
    const result=await h.provider.moveEntry!('a.md','d2','moved.md',id,target);
    checkRejected('A03',result,'ERR_ENTRY_TARGET_CHANGED',before,{source:snapshot(a),out:snapshot(join(d2,'moved.md'))});
  });
});
test('A04 move last source check rejects real replacement with colliding Number identity',async()=>{
  collision(); await fixture(async h=>{
    const a=join(h.root,'a.md'),b=join(h.root,'b.md'),park=join(h.outside,'original'),out=join(h.root,'moved.md');
    h.map(a,A);h.map(b,B); const old=snapshot(a),replacement=snapshot(b); const id=await h.provider.identityOf!('a.md');assert.ok(id);
    let entered=0;
    h.faults.beforeMoveRename=()=>{entered++;renameSync(a,park);renameSync(b,a);};
    const result=await h.provider.moveEntry!('a.md','','moved.md',id);
    assert.equal(entered,1);
    checkRejected('A04',result,'ERR_ENTRY_SOURCE_CHANGED',{a:replacement,park:old,out:null},{a:snapshot(a),park:snapshot(park),out:snapshot(out)});
  });
});
test('A05 restore rejects actual replacement payload with same legacy Number text',async()=>{
  collision(); await fixture(async h=>{
    const a=join(h.root,'a.md'),b=join(h.root,'b.md'),p=payload(h.root),park=join(h.outside,'old-payload');
    h.map(a,A);h.map(b,B); const id=await h.provider.identityOf!('a.md');assert.ok(id);
    assert.equal((await h.provider.trashEntry!(op,'a.md',id)).status,'MOVED','setup real trash');
    renameSync(p,park);renameSync(b,p);
    const before={p:snapshot(p),park:snapshot(park),a:null,marker:snapshot(marker(h.root)),manifest:snapshot(manifest(h.root))};
    const result=await h.provider.restoreEntry!(op,'a.md',id,4);
    checkRejected('A05',result,'ERR_TRASH_STATE_CONFLICT',before,{p:snapshot(p),park:snapshot(park),a:snapshot(a),marker:snapshot(marker(h.root)),manifest:snapshot(manifest(h.root))});
  });
});
test('A06 unsafe legacy owner collision cannot authorize new trash',async()=>{
  collision(); await fixture(async h=>{
    const a=join(h.root,'a.md');h.map(a,S);h.map(join(h.root,'.weavespace'),B);
    await writeFile(marker(h.root),JSON.stringify({magic:'weavespace-internal-trash-v1',identity:raw,createdAt:stamp}));
    const id=await h.provider.identityOf!('a.md');assert.ok(id);
    const before={a:snapshot(a),marker:snapshot(marker(h.root)),payload:null};
    const result=await h.provider.trashEntry!(op,'a.md',id);
    checkRejected('A06',result,'ERR_TRASH_UNAVAILABLE',before,{a:snapshot(a),marker:snapshot(marker(h.root)),payload:snapshot(payload(h.root))});
  });
});
test('A07 restore rejects mismatching owner despite valid payload and manifest',async()=>{
  await fixture(async h=>{
    const a=join(h.root,'a.md');h.map(a,S);const id=await h.provider.identityOf!('a.md');assert.ok(id);
    assert.equal((await h.provider.trashEntry!(op,'a.md',id)).status,'MOVED');
    const old=JSON.parse(await readFile(marker(h.root),'utf8'));await writeFile(marker(h.root),JSON.stringify({...old,identity:'42:999'}));
    const before={p:snapshot(payload(h.root)),a:null,marker:snapshot(marker(h.root)),manifest:snapshot(manifest(h.root))};
    const result=await h.provider.restoreEntry!(op,'a.md',id,4);
    checkRejected('A07',result,'ERR_TRASH_UNAVAILABLE',before,{p:snapshot(payload(h.root)),a:snapshot(a),marker:snapshot(marker(h.root)),manifest:snapshot(manifest(h.root))});
  });
});
test('A08 equal unsafe historical record and manifest cannot authorize restore',async()=>{
  collision();await fixture(async h=>{
    const a=join(h.root,'a.md');h.map(a,A); const id=await h.provider.identityOf!('a.md');assert.ok(id);
    assert.equal((await h.provider.trashEntry!(op,'a.md',id)).status,'MOVED');
    const old=JSON.parse(await readFile(manifest(h.root),'utf8'));await writeFile(manifest(h.root),JSON.stringify({...old,identity:raw}));
    const before={p:snapshot(payload(h.root)),a:null,manifest:snapshot(manifest(h.root)),marker:snapshot(marker(h.root))};
    const result=await h.provider.restoreEntry!(op,'a.md',raw,4);
    checkRejected('A08',result,'ERR_TRASH_STATE_CONFLICT',before,{p:snapshot(payload(h.root)),a:snapshot(a),manifest:snapshot(manifest(h.root)),marker:snapshot(marker(h.root))});
  });
});
test('A09 save commits independently verified exact identity',async()=>{
  await fixture(async h=>{
    // Unmapped real file. Direct bigint lstat is independent of Provider.
    const saved=await h.provider.writeConditional('new.md','new',null);assert.equal(saved.status,'COMMITTED');
    const expected=encodeExactIdentity(actual(join(h.root,'new.md')));
    evidence('A09',{saved,expected});
    assert.equal((saved as {identity?:string}).identity,expected);
  });
});
test('A10 identityOf and entryFacts produce exact identity from actual bigint Stats',async()=>{
  await fixture(async h=>{
    const expected=encodeExactIdentity(actual(join(h.root,'a.md')));
    const id=await h.provider.identityOf!('a.md'),facts=await h.provider.entryFacts!('a.md');
    evidence('A10',{expected,id,facts});
    assert.equal(id,expected);assert.equal(facts.identity,expected);assert.equal(facts.size,4);assert.equal(facts.kind,'file');
  });
});
const meta=(identity:string,path='a.md',alias='history'):ConfigMetadataEntry=>({projectId:'proj',rootToken:'root-1',path,identity,alias,tags:['old'],updatedAt:stamp});
const hidden=(identity:string):ConfigHiddenEntry=>({projectId:'proj',rootToken:'root-1',path:'a.md',identity,hiddenAt:stamp});
const probe=(identity:string)=>({identityOf:async()=>identity});
test('A11 unsafe same text cannot prove hidden active',async()=>{
  assert.equal(await classifyHiddenRecord(hidden(raw),probe(raw)),'unverified');
});
test('A12 unsafe same text cannot bind metadata or mint anchor',async()=>{
  const record=meta(raw);
  const state=await classifyMetadataRecord(record,probe(raw),'root-1');
  const marked=await markMetadata([{name:'a.md'}],{level:'',projectId:'proj',rootToken:'root-1',records:[record],probe:probe(raw)});
  evidence('A12',{state,marked});
  assert.equal(state,'unverified');assert.equal(marked.entries[0]?.meta,undefined);assert.equal(marked.entries[0]?.anchor,undefined);
});
async function storeFixture(records:readonly ConfigMetadataEntry[],fn:(s:ReturnType<typeof createFileProjectStore>,dir:string)=>Promise<void>){
  const dir=await mkdtemp(join(tmpdir(),'ws-02b-store-'));
  try{
    const s=createFileProjectStore({dir});
    try{await s.commitAdd({projectId:'proj',name:'proj',rootDir:'C:/tmp/proj',canonicalRoot:'C:/tmp/proj',rootToken:'root-1',opId:'op-seed-0001'});}finally{s.close();}
    const path=join(dir,CONFIG_FILE),parsed=parseConfig(await readFile(path,'utf8'));assert.ok(parsed);
    await writeFile(path,serializeConfig({...parsed.state,metadata:records}));
    const store=createFileProjectStore({dir});
    try{assert.equal(store.loadState().integrity,'OK');assert.equal(store.metadataOf('proj').length,records.length);await fn(store,dir);}finally{store.close();}
  }finally{await rm(dir,{recursive:true,force:true});}
}
test('A13 unique legacy-safe metadata edit preserves raw key and existing fields',async()=>{
  await storeFixture([meta(key(S))],async s=>{
    await s.commitMetadata({projectId:'proj',rootToken:'root-1',path:'a.md',identity:encodeExactIdentity(S),color:'blue'});
    const rows=s.metadataOf('proj');evidence('A13',rows);
    assert.equal(rows.length,1);assert.equal(rows[0]?.identity,key(S));assert.equal(rows[0]?.alias,'history');assert.deepEqual(rows[0]?.tags,['old']);assert.equal(rows[0]?.color,'blue');
  });
});
test('A14 ambiguous safe/exact metadata candidates must not choose first or display either',async()=>{
  const rows=[meta(key(S)),meta(encodeExactIdentity(S),'a.md','another')];
  const result=await markMetadata([{name:'a.md'}],{level:'',projectId:'proj',rootToken:'root-1',records:rows,probe:probe(encodeExactIdentity(S))});
  evidence('A14',result);assert.equal(result.entries[0]?.meta,undefined);
});
test('A15 explicit stale clear preserves safe matching and unsafe records, removes proven mismatch',async()=>{
  await storeFixture([meta(key(S)),meta(raw),meta(key(T))],async(s,dir)=>{
    const result=await s.commitMetadataClearStale({projectId:'proj',rootToken:'root-1',path:'a.md',currentIdentity:encodeExactIdentity(S)});
    const rows=s.metadataOf('proj');evidence('A15',{result,rows});
    assert.equal(result.removed,1);assert.deepEqual(rows.map(x=>x.identity).sort(),[key(S),raw].sort());
    assert.ok(parseConfig(await readFile(join(dir,CONFIG_FILE),'utf8')));
  });
});
test('A17 relocate raw-key collision retains source and destination history',async()=>{
  await storeFixture([meta(key(S),'a.md','source'),meta(key(S),'b.md','target')],async(s,dir)=>{
    const before=s.metadataOf('proj');
    const result=await s.commitMetadataRelocate({projectId:'proj',rootToken:'root-1',moves:[{from:'a.md',to:'b.md',identity:key(S)}]});
    const after=s.metadataOf('proj');evidence('A17',{result,before,after});
    assert.equal(result.moved,0);assert.deepEqual(after,before);assert.ok(parseConfig(await readFile(join(dir,CONFIG_FILE),'utf8')));
  });
});
test('A18 save rebind logical collision preserves both raw records',async()=>{
  await storeFixture([meta(key(T)),meta(key(S))],async s=>{
    const before=s.metadataOf('proj');
    const result=await s.commitMetadataUpdateIdentity({projectId:'proj',rootToken:'root-1',path:'a.md',expectIdentity:key(T),identity:encodeExactIdentity(S)});
    evidence('A18',{result,before,after:s.metadataOf('proj')});
    assert.equal(result.outcome,'skipped-conflict');assert.deepEqual(s.metadataOf('proj'),before);
  });
});
test('A19 unsafe nonterminal trash cannot promote or claim missing',()=>{
  const record={opId:op,projectId:'proj',rootToken:'root-1',originalPath:'a.md',entryKind:'file' as const,identity:raw,size:4,deletedAt:stamp,state:'pending' as const};
  const missing={state:'missing' as const};
  const same=reconcileTrash(record,{source:missing,target:missing,payload:{state:'present',identity:raw}});
  const absent=reconcileTrash(record,{source:missing,target:missing,payload:missing});
  evidence('A19',{same,absent});
  assert.deepEqual([same.state,absent.state],['conflicted','conflicted']);
});
test('A21 safe historical pre-save match permits refresh only to actual exact committed identity',()=>{
  const result=decideHiddenRefresh({record:hidden(key(S)),rootToken:'root-1',providerSupportsIdentity:true,preIdentity:encodeExactIdentity(S),savedIdentity:encodeExactIdentity(T),postIdentity:encodeExactIdentity(T)});
  evidence('A21',result);assert.deepEqual(result,{action:'update',identity:encodeExactIdentity(T)});
});
test('P05 internal reservation exact comparison rejects foreign zero-byte object (normal baseline green)',async()=>{
  collision();await fixture(async h=>{
    const source=join(h.root,'a.md'),target=join(h.root,'moved.md'),foreign=join(h.outside,'foreign');
    h.map(source,S);await writeFile(foreign,'');h.map(foreign,B);
    const original=snapshot(source),external=snapshot(foreign);
    const old=h.faults.identityReadForTest!;
    let reservation:string|undefined;
    h.faults.identityReadForTest=(p,id)=>{
      if(p===target && reservation===undefined){reservation=key(id);assert.notEqual(reservation,external?.id);}
      if(p===target && key(id)===reservation){evidence('P05-reservation',{actual:key(id),injected:key(A)});return A;}
      return old(p,id);
    };
    let calls=0;
    h.faults.afterMoveReserve=()=>{calls++;renameSync(foreign,target);};
    const id=await h.provider.identityOf!('a.md');assert.ok(id);
    const result=await h.provider.moveEntry!('a.md','','moved.md',id);
    assert.equal(calls,1);assert.ok(reservation);
    checkRejected('P05',result,'ERR_ENTRY_EXISTS',{source:original,target:external},{source:snapshot(source),target:snapshot(target)});
  });
});

/** Actual managed Host and persisted V5 state; only the constructor test hooks
 * model absent capability or identity projection. No HTTP result substitution. */
async function hostFixture(records:(token:string)=>readonly ConfigMetadataEntry[], faults:StorageFaultHooks,
  fn:(h:{root:string;outside:string;post(path:string,body:unknown):Promise<{status:number;body:any}>;get(path:string):Promise<{status:number;body:any}>;config():Promise<string>})=>Promise<void>){
  const base=await mkdtemp(join(tmpdir(),'ws-02b-host-red-'));
  try{
    const root=join(base,'root'),outside=join(base,'outside'),dir=join(base,'store');
    await mkdir(root);await mkdir(outside);await mkdir(dir);
    await writeFile(join(root,'a.md'),'AAAA');await writeFile(join(root,'b.md'),'BBBB');
    const token=rootTokenOf(root);
    await writeFile(join(dir,CONFIG_FILE),serializeConfig({version:5,commitSeq:0,issuedIds:['proj'],revoked:[],
      projects:[{projectId:'proj',name:'proj',rootDir:root,canonicalRoot:root,rootToken:token,grantedAt:stamp,grantSource:'os-dialog'}],
      hidden:[],trash:[],metadata:records(token)}));
    const server=await createShellServer({port:0,managedStore:{dir,picker:createFakePicker([])},managedProviderFaults:faults});
    try{
      const auth=await fetch(server.url+'/api/session-token',{signal:AbortSignal.timeout(5000)});
      assert.equal(auth.status,200);const {token:session}=await auth.json() as {token:string};assert.ok(session);
      async function request(path:string,body?:unknown){
        const response=await fetch(server.url+path,{method:body===undefined?'GET':'POST',
          headers:{'x-ws-token':session,origin:server.url,'content-type':'application/json'},
          ...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(5000)});
        return {status:response.status,body:await response.json()};
      }
      await fn({root,outside,post:request,get:request,config:()=>readFile(join(dir,CONFIG_FILE),'utf8')});
    } finally { await server.close(); }
  } finally { await rm(base,{recursive:true,force:true}); }
}
test('A16 real Host unsupported identity must not delete metadata as missing',async()=>{
  await hostFixture(token=>[{...meta(key(S)),rootToken:token}],{identityUnsupportedForTest:true},async h=>{
    const tree=await h.get('/api/tree?projectId=proj');assert.equal(tree.status,200);assert.equal(tree.body.identitySupport,'unsupported');
    const before=await h.config();assert.equal(parseConfig(before)?.state.metadata.length,1);
    const result=await h.post('/api/metadata/clear',{projectId:'proj',path:'a.md',scope:'stale'});
    const after=await h.config();evidence('A16',{result,before:parseConfig(before)?.state.metadata,after:parseConfig(after)?.state.metadata});
    assert.equal(result.status,501);assert.equal(result.body.errorCode,'ERR_COMMAND_UNSUPPORTED');assert.equal(after,before);
  });
});
test('A22 real Host structure anchor rejects physical replacement with colliding legacy identity',async()=>{
  collision();
  const mapping=new Map<string,ExactEntryIdentity>();
  await hostFixture(()=>[],{identityReadForTest(_p,id){return mapping.get(key(id))??id;}},async h=>{
    const a=join(h.root,'a.md'),b=join(h.root,'b.md'),park=join(h.outside,'old'),out=join(h.root,'moved.md');
    assert.notEqual(key(actual(a)),key(actual(b)));mapping.set(key(actual(a)),A);mapping.set(key(actual(b)),B);
    const tree=await h.get('/api/tree?projectId=proj');assert.equal(tree.status,200);const anchor=tree.body.anchors['a.md'];assert.match(anchor,/^[0-9a-f]{32}$/);
    renameSync(a,park);renameSync(b,a);
    const before={a:snapshot(a),park:snapshot(park),out:null};
    const result=await h.post('/api/files/rename',{projectId:'proj',sourcePath:'a.md',name:'moved.md',sourceAnchor:anchor});
    const after={a:snapshot(a),park:snapshot(park),out:snapshot(out)};
    evidence('A22',{result,before,after});assert.equal(result.status,409);assert.equal(result.body.errorCode,'ERR_ENTRY_SOURCE_CHANGED');assert.deepEqual(after,before);
  });
});
test('A23 positive actual Host structure move with current anchor preserves physical object',async()=>{
  await hostFixture(()=>[],{},async h=>{
    const a=join(h.root,'a.md'),out=join(h.root,'moved.md'),before=snapshot(a);
    const tree=await h.get('/api/tree?projectId=proj');assert.equal(tree.status,200);const anchor=tree.body.anchors['a.md'];assert.match(anchor,/^[0-9a-f]{32}$/);
    const result=await h.post('/api/files/rename',{projectId:'proj',sourcePath:'a.md',name:'moved.md',sourceAnchor:anchor});
    evidence('A23',{result,before,after:snapshot(out)});assert.equal(result.status,200);assert.equal(result.body.status,'APPLIED');assert.deepEqual(snapshot(out),before);assert.equal(existsSync(a),false);
  });
});
test('A24 positive safe legacy owner and manifest restore without rewriting raw bytes',async()=>{
  await fixture(async h=>{
    const a=join(h.root,'a.md');h.map(a,S);const original=snapshot(a);
    const id=await h.provider.identityOf!('a.md');assert.ok(id);assert.equal((await h.provider.trashEntry!(op,'a.md',id)).status,'MOVED');
    const owner=JSON.parse(await readFile(marker(h.root),'utf8')),m=JSON.parse(await readFile(manifest(h.root),'utf8'));
    await writeFile(marker(h.root),JSON.stringify({...owner,identity:key(OWNER)}));await writeFile(manifest(h.root),JSON.stringify({...m,identity:key(S)}));
    const before={owner:snapshot(marker(h.root)),manifest:snapshot(manifest(h.root))};
    const result=await h.provider.restoreEntry!(op,'a.md',key(S),4);
    evidence('A24',{result,before,after:{owner:snapshot(marker(h.root)),manifest:snapshot(manifest(h.root)),a:snapshot(a)}});
    assert.equal(result.status,'MOVED');assert.deepEqual(snapshot(a),original);assert.deepEqual(snapshot(marker(h.root)),before.owner);assert.deepEqual(snapshot(manifest(h.root)),before.manifest);
  });
});
