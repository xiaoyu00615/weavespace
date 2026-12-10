/**
 * AI-F02-PRE: non-creating, bounded structural observation of the project internal owner.
 * NOT a grant, durable lineage proof, or protection against arbitrary concurrent same-user IO.
 * No session data, write API, or client/agent access. Use only a previously established Host root.
 */
import { open } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { TextDecoder } from 'node:util';
import { assertRootContinuity, type RootBoundary } from './path-safety.ts';
import { encodeExactIdentity, matchRecord, parseStoredIdentity, type ExactEntryIdentity } from './exact-identity.ts';
import { readPathIdentity, readHandleIdentity, sameExactIdentity, type IdentityReadResult } from './exact-identity-reader.ts';

const MAX_MARKER_BYTES = 4096;
const OWNER_MAGIC = 'weavespace-internal-trash-v1';
const AI_MAGIC = 'weavespace-ai-owner-v1';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
type Positive =
  | { readonly status:'absent' }
  | { readonly status:'parent-ready'; readonly ownerIdentity:string }
  | { readonly status:'owned'; readonly ownerIdentity:string; readonly namespaceIdentity:string; readonly projectDataId:string };
export type AiOwnerProbeResult = Positive | { readonly status:'unsafe'|'unavailable' };
export interface AiOwnerProbeOptions {
  readonly boundary: RootBoundary;
  readonly rootToken: string;
  /** Test-only deterministic observations; never accepted from external requests. */
  readonly faults?: {
    afterMarkerRead?: () => void | Promise<void>;
    beforeResult?: () => void | Promise<void>;
    onReadChunk?: (bytes:number) => void;
  };
}
type Good = Extract<IdentityReadResult,{ok:true}>;
type Directory = { path:string; identity:ExactEntryIdentity; birthtimeNs:bigint };
type FileEvidence = { identity:ExactEntryIdentity; birthtimeNs:bigint; raw:string; bytes:Buffer };
type Observation = { result:Positive; owner?:Directory; ai?:Directory; marker?:FileEvidence; ignore?:FileEvidence; receipt?:FileEvidence };
class ProbeFailure extends Error {
  readonly status:'unsafe'|'unavailable';
  constructor(status:'unsafe'|'unavailable'){super(status);this.status=status;}
}
const unsafe = ():never => {throw new ProbeFailure('unsafe');};
const unavailable = ():never => {throw new ProbeFailure('unavailable');};
function samePath(a:string,b:string):boolean{
  return process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;
}
function checkResolution(path:string):void{
  if(!samePath(realpathSync.native(path),path))unsafe();
}
function checkRoot(options:AiOwnerProbeOptions):void{
  try{
    if(!options.boundary.verified || typeof options.rootToken!=='string' || options.rootToken.length===0)unavailable();
    assertRootContinuity(options.boundary,options.rootToken);
    checkResolution(options.boundary.canonicalRoot);
  }catch{unavailable();}
}
function readFailure(r:Exclude<IdentityReadResult,{ok:true}>):never{
  if(r.reason==='permission'||r.reason==='io')return unavailable();
  return unsafe();
}
async function directory(path:string,missingAllowed:boolean):Promise<Directory|null>{
  const r=await readPathIdentity(path);
  if(!r.ok){
    if(missingAllowed&&r.code==='ENOENT')return null;
    return readFailure(r);
  }
  if(!r.stats.isDirectory()||r.stats.isSymbolicLink())unsafe();
  checkResolution(path);
  return {path,identity:r.identity,birthtimeNs:r.stats.birthtimeNs};
}
async function checkDir(d:Directory):Promise<void>{
  const now=await directory(d.path,false);
  if(!now||!sameExactIdentity(d.identity,now.identity)||d.birthtimeNs!==now.birthtimeNs)unsafe();
}
async function checkChain(options:AiOwnerProbeOptions,owner?:Directory,ai?:Directory):Promise<void>{
  checkRoot(options);
  if(owner)await checkDir(owner);
  if(ai)await checkDir(ai);
}
function checkFile(r:IdentityReadResult):Good{
  if(!r.ok)return readFailure(r);
  if(!r.stats.isFile()||r.stats.isSymbolicLink()||r.stats.nlink!==1n||r.stats.size<0n||r.stats.size>BigInt(MAX_MARKER_BYTES))return unsafe();
  return r;
}
function sameFile(a:Good,b:Good):boolean{
  return sameExactIdentity(a.identity,b.identity)&&a.stats.birthtimeNs===b.stats.birthtimeNs&&
    a.stats.size===b.stats.size&&a.stats.mtimeNs===b.stats.mtimeNs&&a.stats.ctimeNs===b.stats.ctimeNs;
}
async function readMarker(options:AiOwnerProbeOptions,owner:Directory,ai:Directory|undefined,name:string):Promise<FileEvidence>{
  await checkChain(options,owner,ai);
  const path=join((ai??owner).path,name);
  const before=checkFile(await readPathIdentity(path));
  checkResolution(path);
  await checkChain(options,owner,ai);
  const handle=await open(path,'r');
  try{
    const first=checkFile(await readHandleIdentity(handle));
    if(!sameFile(before,first))unsafe();
    await checkChain(options,owner,ai);
    // Allocate one extra byte to detect concurrent growth; never read unboundedly.
    const buffer=Buffer.alloc(MAX_MARKER_BYTES+1);
    let used=0;
    while(used<buffer.length){
      const {bytesRead}=await handle.read(buffer,used,buffer.length-used,used);
      if(bytesRead===0)break;
      used+=bytesRead;options.faults?.onReadChunk?.(bytesRead);
    }
    if(used>MAX_MARKER_BYTES||BigInt(used)!==first.stats.size)unsafe();
    const after=checkFile(await readHandleIdentity(handle));
    if(!sameFile(first,after))unsafe();
    await checkChain(options,owner,ai);
    const named=checkFile(await readPathIdentity(path));
    checkResolution(path);
    if(!sameFile(first,named))unsafe();
    const bytes=Buffer.from(buffer.subarray(0,used));
    let raw:string;
    try{raw=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);}catch{return unsafe();}
    return {identity:first.identity,birthtimeNs:first.stats.birthtimeNs,raw,bytes};
  }finally{await handle.close();}
}
function record(raw:string,keys:readonly string[]):Record<string,unknown>{
  let parsed:unknown;
  try{parsed=JSON.parse(raw);}catch{return unsafe();}
  if(typeof parsed!=='object'||parsed===null||Array.isArray(parsed))return unsafe();
  const row=parsed as Record<string,unknown>;
  if(Object.keys(row).length!==keys.length||!keys.every(k=>Object.prototype.hasOwnProperty.call(row,k)))return unsafe();
  return row;
}
function validTime(value:unknown):boolean{
  if(typeof value!=='string')return false;
  try{return new Date(value).toISOString()===value;}catch{return false;}
}
async function observe(options:AiOwnerProbeOptions,first:boolean):Promise<Observation>{
  checkRoot(options);
  const owner=await directory(join(options.boundary.canonicalRoot,'.weavespace'),true);
  if(!owner){checkRoot(options);return {result:{status:'absent'}};}
  const marker=await readMarker(options,owner,undefined,'.ws-internal');
  const row=record(marker.raw,['magic','identity','createdAt']);
  if(row.magic!==OWNER_MAGIC||!validTime(row.createdAt)||matchRecord(parseStoredIdentity(row.identity),owner.identity).kind!=='match')unsafe();
  if(first)await options.faults?.afterMarkerRead?.();
  await checkChain(options,owner);
  const ignore=await readMarker(options,owner,undefined,'.gitignore');
  if(!ignore.bytes.equals(Buffer.from('*\n','utf8')))unsafe();
  const ownerIdentity=encodeExactIdentity(owner.identity);
  const ai=await directory(join(owner.path,'ai'),true);
  if(!ai){await checkChain(options,owner);return {result:{status:'parent-ready',ownerIdentity},owner,marker,ignore};}
  const receipt=await readMarker(options,owner,ai,'.ws-ai-owner');
  const r=record(receipt.raw,['magic','version','ownerIdentity','namespaceIdentity','rootToken','projectDataId']);
  const namespaceIdentity=encodeExactIdentity(ai.identity);
  const projectDataId=r.projectDataId;
  if(r.magic!==AI_MAGIC||r.version!==1||r.ownerIdentity!==ownerIdentity||r.namespaceIdentity!==namespaceIdentity||
    r.rootToken!==options.rootToken||typeof projectDataId!=='string'||!UUID.test(projectDataId))return unsafe();
  await checkChain(options,owner,ai);
  return {result:{status:'owned',ownerIdentity,namespaceIdentity,projectDataId},owner,ai,marker,ignore,receipt};
}
function sameDir(a:Directory|undefined,b:Directory|undefined):boolean{
  return a&&b?sameExactIdentity(a.identity,b.identity)&&a.birthtimeNs===b.birthtimeNs:!a&&!b;
}
function sameEvidence(a:FileEvidence|undefined,b:FileEvidence|undefined):boolean{
  return a&&b?sameExactIdentity(a.identity,b.identity)&&a.birthtimeNs===b.birthtimeNs&&a.bytes.equals(b.bytes):!a&&!b;
}
export async function probeAiOwner(options:AiOwnerProbeOptions):Promise<AiOwnerProbeResult>{
  try{
    const before=await observe(options,true);
    await options.faults?.beforeResult?.();
    // Repeat bounded observations, never reuse an old marker or trust a path cache.
    const after=await observe(options,false);
    if(JSON.stringify(before.result)!==JSON.stringify(after.result)||!sameDir(before.owner,after.owner)||
      !sameDir(before.ai,after.ai)||!sameEvidence(before.marker,after.marker)||
      !sameEvidence(before.ignore,after.ignore)||!sameEvidence(before.receipt,after.receipt))unsafe();
    await checkChain(options,after.owner,after.ai);
    return Object.freeze(after.result);
  }catch(err){
    if(err instanceof ProbeFailure)return Object.freeze({status:err.status});
    // Missing formerly observed files, aliases, malformed entries: no adoption.
    const code=(err as NodeJS.ErrnoException|undefined)?.code;
    return Object.freeze({status:code==='ENOENT'||code==='ENOTDIR'?'unsafe':'unavailable'});
  }
}
