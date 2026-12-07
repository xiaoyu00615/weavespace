import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, renameSync, existsSync, lstatSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const OLD = '5123e6840452917abfe82e6fdc700f5ab5e0519f';
const NEW = '1a6542800cf2900fa0f32b42b3e156c47523f1db';
const [oldArg, newArg, platformControl] = process.argv.slice(2);
assert.ok(oldArg && newArg, 'Usage: node final-f05-rehearsal.mjs OLD_CHECKOUT NEW_CHECKOUT [--portable-control]');
assert.ok(process.platform === 'win32' || platformControl === '--portable-control', 'Windows NTFS required for formal F-05 evidence');
const old = realpathSync(oldArg), candidate = realpathSync(newArg);
assert.notEqual(old, candidate);
for (const [dir, expected] of [[old, OLD], [candidate, NEW]]) {
  const git = (...args) => execFileSync('git', ['-C', dir, ...args], {encoding:'utf8'}).trim();
  assert.equal(git('rev-parse', 'HEAD'), expected);
  assert.equal(git('status', '--porcelain', '--untracked-files=no'), '');
}
const base = mkdtempSync(join(realpathSync(tmpdir()), 'ws-f05-rehearsal-'));
const projectId = 'f05-rehearsal-project';
const opId = 'f05-rehearsal-trash';
const root = join(base,'project'), store = join(base,'store');
const readJson = p => JSON.parse(readFileSync(p, 'utf8'));
const raw = p => readFileSync(p);
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const log = (phase, details = {}) => console.log(JSON.stringify({phase,...details}));
const facts = p => {
  const s=lstatSync(p,{bigint:true});
  assert.equal(s.isSymbolicLink(),false);
  return {dev:String(s.dev),ino:String(s.ino),born:String(s.birthtimeNs)};
};
const owned = facts(base);
const imp = (dir,p) => import(pathToFileURL(resolve(dir,p)).href);
async function host(dir, storeDir, run) {
  const [{createShellServer},{createFakePicker}] = await Promise.all([
    imp(dir,'apps/server/src/server.ts'), imp(dir,'apps/server/src/folder-picker/fake-picker.ts'),
  ]);
  const s = await createShellServer({port:0,managedStore:{dir:storeDir,picker:createFakePicker([])}});
  try {
    const token = (await (await fetch(s.url+'/api/session-token',{signal:AbortSignal.timeout(10000)})).json()).token;
    assert.ok(token);
    await run(async (route, body) => {
      const res=await fetch(s.url+route,{method:body===undefined?'GET':'POST',headers:{'x-ws-token':token,'content-type':'application/json',origin:s.url},body:body===undefined?undefined:JSON.stringify({projectId,...body}),signal:AbortSignal.timeout(10000)});
      const data=await res.json();
      log('api',{route,status:res.status,data});
      return {status:res.status,data};
    });
  } finally {await s.close();}
}
const ok = ({status,data}) => {assert.equal(status,200,JSON.stringify(data));assert.equal(data.status,'APPLIED');return data;};
const query = '?projectId='+projectId;
const workspace = join(store,'workspace.json');
const internals = join(root,'.weavespace');
const markerFile = join(internals,'.ws-internal');
const opDir = join(internals,'trash',opId);
const manifestFile = join(opDir,'manifest.json'), payload = join(opDir,'payload');
async function seedEmpty(dir, rootDir, storeDir) {
  mkdirSync(rootDir); mkdirSync(storeDir);
  const [{serializeConfig},{rootTokenOf}] = await Promise.all([
    imp(dir,'apps/server/src/store/config.ts'),imp(dir,'packages/storage/index.ts')
  ]);
  const project={projectId,name:'F-05 disposable',rootDir,canonicalRoot:realpathSync(rootDir),rootToken:rootTokenOf(rootDir),grantedAt:'2026-12-01T00:00:00.000Z',grantSource:'os-dialog'};
  writeFileSync(join(storeDir,'workspace.json'),serializeConfig({version:5,commitSeq:0,issuedIds:[projectId],revoked:[],projects:[project],metadata:[],hidden:[],trash:[]}));
}
function inventory(p, prefix='') {
  const out={};
  for (const name of readdirSync(p).sort()) {
    const child=join(p,name), key=prefix+name;
    const stat=lstatSync(child);
    assert.equal(stat.isSymbolicLink(),false,'no links in rehearsal backup');
    if (stat.isDirectory()) Object.assign(out,{[key+'/']:'directory'},inventory(child,key+'/'));
    else {assert.ok(stat.isFile());out[key]=hash(raw(child));}
  }
  return out;
}
function snapshot(p) {
  return {tree:inventory(p), identity:facts(p)};
}
const record=(p)=>readJson(join(p,'workspace.json')).trash.find(x=>x.opId===opId);
const backup=join(base,'store-backup'), observation=join(base,'old-observation-store');
const observed=join(base,'quarantined-observation-store');
const projectArchive=join(base,'project-archive-bytes-only');
const evidence=(name,value)=>{
  log(name,value);
  if (process.env.WS_F05_EVIDENCE) writeFileSync(join(process.env.WS_F05_EVIDENCE,name+'.json'),JSON.stringify(value,null,2)+'\n',{flag:'wx'});
};
try {
  evidence('environment-facts',{platform:process.platform,node:process.version,old:OLD,candidate:NEW,owned});
  await seedEmpty(candidate,root,store);
  assert.equal(facts(root).dev,owned.dev);
  const original=join(root,'rollback.md');
  writeFileSync(original,'recoverable data from modern host\n');
  writeFileSync(join(root,'untouched.md'),'negative control\n');
  const originalFacts=facts(original), originalHash=hash(raw(original));
  await host(candidate,store,async call=>{
    const res=ok(await call('/api/trash/entry',{path:'rollback.md',opId}));
    assert.equal(res.entry.state,'stored');
    assert.equal(ok(await call('/api/trash'+query)).entries[0].canRestore,true);
  });
  const exactRecord=record(store);
  assert.match(exactRecord.identity,/^wsid1:\d+:\d+$/);
  assert.equal(existsSync(original),false);
  assert.deepEqual(facts(payload),originalFacts);
  const parkedFiles=snapshot(root), parkedStore=snapshot(store);
  assert.equal(hash(raw(payload)),originalHash);
  assert.ok(parkedFiles.tree['.weavespace/.ws-internal']);
  assert.ok(parkedFiles.tree['.weavespace/trash/'+opId+'/manifest.json']);
  assert.ok(parkedStore.tree['workspace.json']);
  // Hosts are stopped. This byte archive is evidence only; copied objects do
  // not inherit physical identity and the copied project is never authorized.
  cpSync(root,projectArchive,{recursive:true,errorOnExist:true,force:false});
  assert.deepEqual(inventory(projectArchive),parkedFiles.tree);
  cpSync(store,backup,{recursive:true,errorOnExist:true,force:false});
  assert.deepEqual(inventory(backup),parkedStore.tree);
  cpSync(backup,observation,{recursive:true,errorOnExist:true,force:false});
  assert.deepEqual(inventory(observation),parkedStore.tree);
  evidence('backup-inventory',{store:parkedStore.tree,project:parkedFiles.tree,projectIdentity:parkedFiles.identity,payload:originalFacts,record:exactRecord});
  // The old Host only sees the copied store and a disposable root. A list may
  // reconcile its own store state; no old restore/write endpoint is invoked.
  await host(old,observation,async call=>{
    const legacy=ok(await call('/api/trash'+query)).entries.find(x=>x.opId===opId);
    assert.equal(legacy?.state,'conflicted');
    assert.equal(legacy.canRestore,false);
  });
  assert.deepEqual(snapshot(root),parkedFiles);
  assert.deepEqual(snapshot(store),parkedStore);
  assert.deepEqual(inventory(backup),parkedStore.tree);
  const legacyRecord=record(observation);
  assert.equal(legacyRecord?.state,'conflicted');
  assert.equal(legacyRecord.identity,exactRecord.identity);
  evidence('downgrade-observation',{record:legacyRecord,store:inventory(observation),liveStoreUntouched:true,projectUntouched:true,onlyListCalled:true});
  // Recover the observation store from verified backup with all Hosts stopped.
  // Quarantine the changed store rather than erasing it.
  renameSync(observation,observed);
  cpSync(backup,observation,{recursive:true,errorOnExist:true,force:false});
  assert.deepEqual(inventory(observation),parkedStore.tree);
  assert.deepEqual(record(observation),exactRecord);
  assert.deepEqual(snapshot(root),parkedFiles);
  assert.deepEqual(facts(payload),originalFacts);
  evidence('restored-inventory',{store:inventory(observation),byteIdentical:true,projectAndPayloadUnchanged:true});
  await host(candidate,observation,async call=>{
    const list=ok(await call('/api/trash'+query)).entries.find(x=>x.opId===opId);
    assert.equal(list?.state,'stored');
    assert.equal(list.canRestore,true);
    assert.equal(ok(await call('/api/trash/restore',{opId})).entry.state,'restored');
  });
  assert.deepEqual(facts(original),originalFacts);
  assert.equal(hash(raw(original)),originalHash);
  assert.equal(existsSync(payload),false);
  assert.equal(hash(raw(join(root,'untouched.md'))),parkedFiles.tree['untouched.md']);
  assert.equal(hash(raw(markerFile)),parkedFiles.tree['.weavespace/.ws-internal']);
  assert.equal(record(observation)?.state,'restored');
  assert.equal(record(observation)?.identity,exactRecord.identity);
  assert.deepEqual(inventory(backup),parkedStore.tree);
  assert.equal(record(observed)?.state,'conflicted');
  evidence('result',{scope:process.platform==='win32'?'isolated NTFS only':'portable-control only',directDowngradeSafe:false,backupRecovery:true,restoredPayloadSha256:originalHash,historicalUserWorkspace:false});
} catch(error) {
  log('first-error',{message:error.message,stack:error.stack});
  throw error;
} finally {
  assert.deepEqual(facts(base),owned,'refuse cleanup if disposable root identity changed');
  assert.equal(realpathSync(base),base);
  inventory(base);
  rmSync(base,{recursive:true,force:false});
}
