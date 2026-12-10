/** PRE only: actual filesystem, read-only structural evidence, NOT authorization. */
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {existsSync,lstatSync,readFileSync,readdirSync,readlinkSync,realpathSync} from 'node:fs';
import {mkdir,mkdtemp,rm,writeFile,rename,link,symlink,copyFile,truncate} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createLocalProvider} from '../../packages/storage/index.ts';
import {createRootBoundary,rootTokenOf,type RootBoundary} from '../../packages/storage/path-safety.ts';
import {encodeExactIdentity,parseStoredIdentity,matchRecord} from '../../packages/storage/exact-identity.ts';

type Status='absent'|'parent-ready'|'owned'|'unsafe'|'unavailable';
type ProbeResult={readonly status:Status;readonly ownerIdentity?:string;readonly namespaceIdentity?:string;readonly projectDataId?:string};
type ProbeOptions={boundary:RootBoundary;rootToken:string;faults?:{afterMarkerRead?:()=>void|Promise<void>;beforeResult?:()=>void|Promise<void>;onReadChunk?:(bytes:number)=>void}};
const ID='12345678-1234-4123-8123-123456789abc';
const stamp='2026-12-08T00:00:00.000Z';
const exact=(p:string)=>{const s=lstatSync(p,{bigint:true});return encodeExactIdentity({dev:s.dev,ino:s.ino});};
const marker=(identity:string)=>JSON.stringify({magic:'weavespace-internal-trash-v1',identity,createdAt:stamp})+'\n';
const aiMarker=(owner:string,ai:string,rootToken:string)=>JSON.stringify({magic:'weavespace-ai-owner-v1',version:1,ownerIdentity:owner,namespaceIdentity:ai,rootToken,projectDataId:ID})+'\n';
async function loadProbe(){
 const url=new URL('../../packages/storage/ai-owner-probe.ts',import.meta.url);
 assert.ok(existsSync(url),'AI-F02-PRE missing read-only owner probe');
 return (await import(url.href) as {probeAiOwner(options:ProbeOptions):Promise<ProbeResult>}).probeAiOwner;
}
function snapshot(p:string):unknown{
 const s=lstatSync(p,{bigint:true});
 const id=encodeExactIdentity({dev:s.dev,ino:s.ino});
 if(s.isSymbolicLink())return {id,link:readlinkSync(p)};
 if(s.isDirectory())return {id,children:readdirSync(p).sort().map(n=>[n,snapshot(join(p,n))])};
 if(s.isFile())return {id,size:String(s.size),links:String(s.nlink),bytes:readFileSync(p).toString('base64')};
 return {id,other:true};
}
async function fixture(fn:(h:{base:string;root:string;outside:string;owner:string;ai:string;markerPath:string;ignore:string;aiMarkerPath:string;options:ProbeOptions;probe:Awaited<ReturnType<typeof loadProbe>>;parent():Promise<void>;owned():Promise<void>;unchanged(expected:Status):Promise<ProbeResult>})=>Promise<void>){
 const probe=await loadProbe();
 const base=await mkdtemp(join(tmpdir(),'ws-ai-owner-'));
 try{
  const root=join(base,'root'),outside=join(base,'outside'),owner=join(root,'.weavespace'),ai=join(owner,'ai');
  const markerPath=join(owner,'.ws-internal'),ignore=join(owner,'.gitignore'),aiMarkerPath=join(ai,'.ws-ai-owner');
  await mkdir(root);await mkdir(outside);await writeFile(join(root,'a.md'),'USER BYTES\n');await writeFile(join(outside,'sentinel'),'OUTSIDE BYTES\n');
  const options:ProbeOptions={boundary:createRootBoundary(root),rootToken:rootTokenOf(root)};
  const parent=async()=>{await mkdir(owner);await writeFile(markerPath,marker(exact(owner)));await writeFile(ignore,'*\n');};
  const owned=async()=>{await parent();await mkdir(ai);await writeFile(aiMarkerPath,aiMarker(exact(owner),exact(ai),options.rootToken));};
  await fn({base,root,outside,owner,ai,markerPath,ignore,aiMarkerPath,options,probe,parent,owned,
   async unchanged(expected){const before=snapshot(base);const out=await probe(options);assert.equal(out.status,expected);assert.deepEqual(snapshot(base),before,'probe must preserve every fixture byte and identity');return out;}});
 }finally{await rm(base,{recursive:true,force:true});}
}
test('O01 absent internal root is a read-only observation, never initialization',async()=>fixture(async h=>{
 assert.deepEqual(await h.unchanged('absent'),{status:'absent'});assert.equal(existsSync(h.owner),false);
}));
test('O02 existing real trash-owned parent is admissible evidence without touching trash',async()=>fixture(async h=>{
 const provider=createLocalProvider({rootDir:h.root});const id=await provider.identityOf!('a.md');assert.ok(id);
 assert.equal((await provider.trashEntry!('op-ai-owner-0001','a.md',id)).status,'MOVED');
 const out=await h.unchanged('parent-ready');assert.equal(out.ownerIdentity,exact(h.owner));assert.equal(existsSync(h.ai),false);
}));
test('O03 empty, foreign, and crash-shaped markerless directories never adopted',async()=>fixture(async h=>{
 await mkdir(h.owner);await h.unchanged('unsafe');await writeFile(h.ignore,'*\n');await writeFile(join(h.owner,'.ws-tmp-123.12345678'),'partial');await h.unchanged('unsafe');
 await writeFile(join(h.owner,'user.txt'),'PRIVATE');await h.unchanged('unsafe');
}));
test('O04 malformed/mismatching/unknown historical marker and invalid ignore preserve bytes',async()=>fixture(async h=>{
 await h.parent();
 for(const bad of ['{',marker('0:0'),marker('wsid2:1:2'),marker('1:9007199254740993'),marker(exact(h.outside)),JSON.stringify({magic:'foreign',identity:exact(h.owner),createdAt:stamp})]){
  await writeFile(h.markerPath,bad);await h.unchanged('unsafe');
 }
 await writeFile(h.markerPath,marker(exact(h.owner)));await writeFile(h.ignore,'!ai/\n');await h.unchanged('unsafe');
 await rm(h.ignore);await h.unchanged('unsafe');
}));
test('O05 historical exact raw pair is admitted only if existing classifier proves match',async()=>fixture(async h=>{
 await h.parent();const s=lstatSync(h.owner,{bigint:true}),raw=s.dev+':'+s.ino;
 await writeFile(h.markerPath,marker(raw));
 const expected=matchRecord(parseStoredIdentity(raw),{dev:s.dev,ino:s.ino}).kind==='match'?'parent-ready':'unsafe';
 console.log('AI_OWNER_LEGACY '+JSON.stringify({kind:parseStoredIdentity(raw).kind,expected}));
 await h.unchanged(expected);
}));
test('O06 actual junction at reserved root is rejected without reading or touching its target',async()=>fixture(async h=>{
 await mkdir(join(h.outside,'foreign'));await writeFile(join(h.outside,'foreign','.ws-internal'),marker(exact(join(h.outside,'foreign'))));await writeFile(join(h.outside,'foreign','.gitignore'),'*\n');
 await symlink(join(h.outside,'foreign'),h.owner,process.platform==='win32'?'junction':'dir');
 assert.equal(realpathSync.native(h.owner),realpathSync.native(join(h.outside,'foreign')));
 let bytes=0;h.options.faults={onReadChunk:n=>{bytes+=n;}};await h.unchanged('unsafe');assert.equal(bytes,0);
}));
test('O07 marker and ignore hardlinks are rejected before content reads',async()=>fixture(async h=>{
 await h.parent();const external=join(h.outside,'marker');await copyFile(h.markerPath,external);await rm(h.markerPath);await link(external,h.markerPath);assert.ok(lstatSync(h.markerPath).nlink>1);
 let bytes=0;h.options.faults={onReadChunk:n=>{bytes+=n;}};await h.unchanged('unsafe');assert.equal(bytes,0);
 await rm(h.markerPath);await writeFile(h.markerPath,marker(exact(h.owner)));await rm(h.ignore);const git=join(h.outside,'ignore');await writeFile(git,'*\n');await link(git,h.ignore);assert.ok(lstatSync(h.ignore).nlink>1);await h.unchanged('unsafe');
}));
test('O08 AI namespace cannot be adopted by name; exact independent receipt permits owned evidence only',async()=>fixture(async h=>{
 await h.parent();await mkdir(h.ai);await h.unchanged('unsafe');await writeFile(join(h.ai,'foreign.json'),'USER');await h.unchanged('unsafe');
 await rm(join(h.ai,'foreign.json'));await writeFile(h.aiMarkerPath,aiMarker(exact(h.owner),exact(h.ai),h.options.rootToken));
 const out=await h.unchanged('owned');assert.equal(out.ownerIdentity,exact(h.owner));assert.equal(out.namespaceIdentity,exact(h.ai));assert.equal(out.projectDataId,ID);
}));
test('O09 AI receipt root or namespace mismatch, malformed/unknown schema, copied bytes reject',async()=>fixture(async h=>{
 await h.owned();const good=readFileSync(h.aiMarkerPath,'utf8');
 for(const bad of [aiMarker(exact(h.owner),exact(h.outside),h.options.rootToken),aiMarker(exact(h.owner),exact(h.ai),'foreign-root'),JSON.stringify({...JSON.parse(good),version:2}),JSON.stringify({...JSON.parse(good),extra:'secret'}),'{']){
  await writeFile(h.aiMarkerPath,bad);await h.unchanged('unsafe');
 }
 await writeFile(h.aiMarkerPath,good);await rename(h.ai,join(h.base,'parked-ai'));await mkdir(h.ai);await copyFile(join(h.base,'parked-ai','.ws-ai-owner'),h.aiMarkerPath);await h.unchanged('unsafe');
}));
test('O10 AI directory junction and AI receipt hardlink are refused',async()=>fixture(async h=>{
 await h.parent();const d=join(h.outside,'ai');await mkdir(d);await writeFile(join(d,'.ws-ai-owner'),aiMarker(exact(h.owner),exact(d),h.options.rootToken));
 await symlink(d,h.ai,process.platform==='win32'?'junction':'dir');await h.unchanged('unsafe');
 await rm(h.ai);await mkdir(h.ai);const p=join(h.outside,'receipt');await writeFile(p,aiMarker(exact(h.owner),exact(h.ai),h.options.rootToken));await link(p,h.aiMarkerPath);await h.unchanged('unsafe');
}));
test('O11 oversized marker is refused with bounded actual read count',async()=>fixture(async h=>{
 await h.parent();await truncate(h.markerPath,1024*1024);let bytes=0;h.options.faults={onReadChunk:n=>{bytes+=n;}};await h.unchanged('unsafe');assert.ok(bytes<=4097,'bounded marker probe, not full read');
}));
test('O12 root changed before probe is unavailable, never absent/adopted',async()=>fixture(async h=>{
 await h.owned();await rename(h.root,join(h.base,'parked-root'));await mkdir(h.root);await h.unchanged('unavailable');
}));
test('O13 deterministic parent replacement after marker read must not return owned evidence',async()=>fixture(async h=>{
 await h.owned();let fired=0;
 h.options.faults={afterMarkerRead:async()=>{fired++;await rename(h.owner,join(h.base,'parked-owner'));await mkdir(h.owner);await writeFile(join(h.owner,'foreign'),'DO NOT TOUCH');}};
 const out=await h.probe(h.options);assert.equal(fired,1);assert.equal(out.status,'unsafe');assert.equal(readFileSync(join(h.owner,'foreign'),'utf8'),'DO NOT TOUCH');assert.equal(existsSync(join(h.owner,'ai')),false);assert.equal(readFileSync(join(h.base,'parked-owner','.gitignore'),'utf8'),'*\n');
}));
test('O14 deterministic receipt/ignore alteration before return invalidates positive observation',async()=>fixture(async h=>{
 await h.owned();let fired=0;h.options.faults={beforeResult:async()=>{fired++;await writeFile(h.ignore,'!ai/\n');}};
 const out=await h.probe(h.options);assert.equal(fired,1);assert.equal(out.status,'unsafe');assert.equal(readFileSync(h.ignore,'utf8'),'!ai/\n');
}));
test('O15 ordinary file APIs still reject reserved root paths, nested user folder remains ordinary',async()=>{
 const base=await mkdtemp(join(tmpdir(),'ws-ai-reserved-'));
 try{await mkdir(join(base,'docs','.weavespace'),{recursive:true});await writeFile(join(base,'docs','.weavespace','note.md'),'NESTED USER');const provider=createLocalProvider({rootDir:base});assert.equal((await provider.read('docs/.weavespace/note.md')).content,'NESTED USER');const created=await provider.createEntry!('', '.weavespace','directory');assert.equal(created.status,'REJECTED');assert.equal(created.errorCode,'ERR_PATH_RESERVED');assert.equal(existsSync(join(base,'.weavespace')),false);}
 finally{await rm(base,{recursive:true,force:true});}
});
