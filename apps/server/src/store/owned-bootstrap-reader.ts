/** Internal, opt-in proof for a synchronous read against the Store's existing lock.
 * Does not create, repair, release, or replace the lock. Not a write capability.
 */
import {closeSync,fstatSync,lstatSync,openSync,readSync,realpathSync} from 'node:fs';
import {buildRootToken} from '../../../../packages/storage/path-safety.ts';

const MAX_LOCK_BYTES=4096;
type Root=Readonly<{canonicalDir:string;identity:string}>;
export type OwnedStoreRead=Readonly<{status:'ready';value:string}|{status:'unavailable'}>;
export type ReadWithOwnedStore=(read:(canonicalDir:string)=>string)=>OwnedStoreRead;
const unavailable={status:'unavailable'} as const;

export function captureOwnedReadRoot(dir:string):Root|undefined{
 try{
  const st=lstatSync(dir,{bigint:true});
  if(!st.isDirectory()||st.isSymbolicLink())return;
  return {canonicalDir:realpathSync.native(dir),identity:buildRootToken(st)};
 }catch{return undefined;}
}

function lockStamp(path:string):string|undefined{
 const st=lstatSync(path,{bigint:true});
 if(!st.isFile()||st.isSymbolicLink()||st.ino===0n||st.size>BigInt(MAX_LOCK_BYTES))return;
 return `${st.dev}:${st.ino}:${st.birthtimeNs}`;
}
function matchesLock(path:string,stamp:string,payload:string):boolean{
 if(lockStamp(path)!==stamp)return false;
 const fd=openSync(path,'r');
 try{
  const st=fstatSync(fd,{bigint:true});
  if(!st.isFile()||`${st.dev}:${st.ino}:${st.birthtimeNs}`!==stamp)return false;
  const buffer=Buffer.alloc(MAX_LOCK_BYTES+1);
  let bytes=0;
  while(bytes<buffer.length){
   const count=readSync(fd,buffer,bytes,buffer.length-bytes,null);
   if(!count)break;
   bytes+=count;
  }
  return bytes<=MAX_LOCK_BYTES&&buffer.subarray(0,bytes).toString('utf8')===payload&&lockStamp(path)===stamp;
 }finally{closeSync(fd);}
}

export function bindOwnedBootstrapReader(
 dir:string,lock:string,payload:string,original:Root|undefined,isOpen:()=>boolean,
):ReadWithOwnedStore{
 let stamp:string|undefined;
 try{if(original)stamp=lockStamp(lock);}catch{/* refuse that capability */}
 const owned=()=>{
  if(!isOpen()||!original||!stamp)return false;
  const now=captureOwnedReadRoot(dir);
  return now?.canonicalDir===original.canonicalDir&&now?.identity===original.identity&&matchesLock(lock,stamp,payload);
 };
 return read=>{
  try{
   if(!original||!owned())return unavailable;
   const value=read(original.canonicalDir);
   return typeof value==='string'&&owned()?{status:'ready',value}:unavailable;
  }catch{return unavailable;}
 };
}
