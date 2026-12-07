import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdtempSync, mkdirSync, readFileSync, realpathSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const OLD = '5123e6840452917abfe82e6fdc700f5ab5e0519f';
const NEW = '1a6542800cf2900fa0f32b42b3e156c47523f1db';
const [oldArg, newArg, platformControl] = process.argv.slice(2);
assert.ok(oldArg && newArg, 'Usage: node final-f02-rehearsal.mjs OLD_CHECKOUT NEW_CHECKOUT [--portable-control]');
assert.ok(process.platform === 'win32' || platformControl === '--portable-control', 'Windows NTFS required for formal F-02 evidence');
const old = realpathSync(oldArg), candidate = realpathSync(newArg);
assert.notEqual(old, candidate);
for (const [dir, expected] of [[old, OLD], [candidate, NEW]]) {
  const git = (...args) => execFileSync('git', ['-C', dir, ...args], {encoding:'utf8'}).trim();
  assert.equal(git('rev-parse', 'HEAD'), expected);
  assert.equal(git('status', '--porcelain', '--untracked-files=no'), '');
}
const base = mkdtempSync(join(realpathSync(tmpdir()), 'ws-f02-rehearsal-'));
const projectId = 'f02-rehearsal-project';
const opId = 'f02-rehearsal-trash';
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
const safeLegacy = (value,p) => {
  assert.match(value,/^\d+:\d+$/);
  const [d,i] = value.split(':');
  const disk = facts(p);
  return [d,i].every(x=>Number.isSafeInteger(Number(x))) && d === disk.dev && i === disk.ino;
};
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
  const project={projectId,name:'F-02 disposable',rootDir,canonicalRoot:realpathSync(rootDir),rootToken:rootTokenOf(rootDir),grantedAt:'2026-12-01T00:00:00.000Z',grantSource:'os-dialog'};
  writeFileSync(join(storeDir,'workspace.json'),serializeConfig({version:5,commitSeq:0,issuedIds:[projectId],revoked:[],projects:[project],metadata:[],hidden:[],trash:[]}));
}
try {
  log('environment',{platform:process.platform,version:process.version,old:OLD,candidate:NEW,owned});
  await seedEmpty(old,root,store);
  assert.equal(facts(root).dev,owned.dev);
  const names=['hidden.md','metadata.md','trash.md'];
  for(const n of names) writeFileSync(join(root,n),'f02: '+n+'\n');
  const initialHash=hash(raw(join(root,'trash.md'))), initialFacts=facts(join(root,'trash.md'));
  await host(old,store,async call=>{
    ok(await call('/api/workspace/hide',{path:names[0]}));
    ok(await call('/api/metadata/set',{path:names[1],alias:'old edition',tags:['legacy']}));
    assert.equal(ok(await call('/api/trash/entry',{path:names[2],opId})).entry.state,'stored');
  });
  assert.equal(existsSync(join(root,'trash.md')),false);
  assert.deepEqual(facts(payload),initialFacts);
  const legacyRaw=raw(workspace);
  const before=JSON.parse(legacyRaw);
  if (process.env.WS_F02_EVIDENCE) writeFileSync(join(process.env.WS_F02_EVIDENCE,'legacy-workspace.json'), legacyRaw, {flag:'wx'});
  const [h,m,t] = [before.hidden[0],before.metadata[0],before.trash[0]];
  assert.equal(h.path,names[0]); assert.equal(m.path,names[1]); assert.equal(t.originalPath,names[2]);
  const marker=raw(markerFile), manifest=raw(manifestFile);
  const hiddenSafe=safeLegacy(h.identity,join(root,names[0]));
  const metadataSafe=safeLegacy(m.identity,join(root,names[1]));
  const gates = {
    record:safeLegacy(t.identity,payload),
    owner:safeLegacy(JSON.parse(marker).identity,internals),
    manifest:safeLegacy(JSON.parse(manifest).identity,payload),
  };
  const recoverable=Object.values(gates).every(Boolean);
  log('legacy-written-by-old-host',{workspaceSha256:hash(legacyRaw),rev:before.commitSeq,root:facts(root),rawIdentities:[h.identity,m.identity,t.identity],hiddenSafe,metadataSafe,gates,markerSha256:hash(marker),manifestSha256:hash(manifest),payloadSha256:hash(raw(payload))});
  const rootIdentity=facts(root);
  await host(candidate,store,async call=>{
    assert.deepEqual(facts(root),rootIdentity);
    const hidden=ok(await call('/api/workspace/hidden'+query)).entries.find(x=>x.path===names[0]);
    const meta=ok(await call('/api/metadata'+query)).entries.find(x=>x.path===names[1]);
    const parked=ok(await call('/api/trash'+query)).entries.find(x=>x.opId===opId);
    assert.equal(hidden?.state,hiddenSafe?'active':'unverified');
    assert.equal(meta?.state,metadataSafe?'active':'unverified');
    assert.equal(meta.alias,'old edition');
    assert.equal(parked?.path,names[2]);
    const afterList=readJson(workspace);
    assert.deepEqual(afterList.hidden,before.hidden);
    assert.deepEqual(afterList.metadata,before.metadata);
    assert.equal(afterList.trash.find(x=>x.opId===opId)?.identity,t.identity);
    assert.deepEqual(raw(markerFile),marker);
    assert.deepEqual(raw(manifestFile),manifest);
    assert.equal(hash(raw(payload)),initialHash);
    const res=await call('/api/trash/restore',{opId});
    if (recoverable) {
      assert.equal(ok(res).entry.state,'restored');
      assert.deepEqual(facts(join(root,names[2])),initialFacts);
      assert.equal(hash(raw(join(root,names[2]))),initialHash);
    } else {
      assert.ok(res.status>=400&&res.status<500,'legacy unprovable restore must be rejected');
      assert.equal(existsSync(join(root,names[2])),false);
      assert.deepEqual(facts(payload),initialFacts);
      assert.equal(hash(raw(payload)),initialHash);
      assert.deepEqual(raw(markerFile),marker);
      assert.deepEqual(raw(manifestFile),manifest);
    }
    assert.equal(readJson(workspace).trash.find(x=>x.opId===opId)?.identity,t.identity);
  });
  const cleanRoot=join(base,'clean-project'),cleanStore=join(base,'clean-store');
  await seedEmpty(candidate,cleanRoot,cleanStore);
  writeFileSync(join(cleanRoot,'control.md'),'normal new runtime control\n');
  const cleanFacts=facts(join(cleanRoot,'control.md'));
  await host(candidate,cleanStore,async call=>{
    assert.equal(ok(await call('/api/trash/entry',{path:'control.md',opId})).entry.state,'stored');
    assert.equal(ok(await call('/api/trash/restore',{opId})).entry.state,'restored');
  });
  assert.deepEqual(facts(join(cleanRoot,'control.md')),cleanFacts);
  log('result',{scope:process.platform==='win32'?'old-runtime-generated NTFS only':'portable-control only',recoverable,historicalUserWorkspace:false});
} catch(error) {
  log('first-error',{message:error.message,stack:error.stack});
  throw error;
} finally {
  assert.deepEqual(facts(base),owned,'refuse cleanup if disposable root identity changed');
  assert.equal(realpathSync(base),base);
  for (const dir of readdirSync(base)) assert.equal(lstatSync(join(base,dir)).isSymbolicLink(),false);
  rmSync(base,{recursive:true,force:false});
}
