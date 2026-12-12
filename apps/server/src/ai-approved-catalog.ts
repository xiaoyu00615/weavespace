/** Host-only, receipt-authenticated catalog persistence. Never stores keys in files. */
import {createHash,randomUUID} from 'node:crypto';
import {join,resolve} from 'node:path';
import {realpathSync,lstatSync,openSync,readSync,writeFileSync,fsyncSync,closeSync} from 'node:fs';
import {parseAiCatalog,type AiCatalogProfile} from '../../../packages/contracts/ai-model-catalog.ts';
import type {CredentialVault} from '../../../packages/ai/global-model-config.ts';
const MAX=65536;
const digest=(bytes:Buffer|string)=>createHash('sha256').update(bytes).digest('hex');
const fail=()=>Error('Approved AI catalog unavailable');
export type ApprovedCatalogInspection = {readonly state:'absent'|'unavailable'} | {readonly state:'verified';readonly count:number};
export interface ApprovedCatalogStore {
 load(fallback:unknown):readonly AiCatalogProfile[];
 /** Read-only, redacted observation; never expose receipt, catalog bytes, or credential targets. */
 inspect():ApprovedCatalogInspection;
 save(catalog:unknown):void;
}
export function createApprovedCatalogStore(storeDir:string,vault:CredentialVault):ApprovedCatalogStore{
 const root=realpathSync.native(resolve(storeDir));
 if(!lstatSync(root).isDirectory())throw fail();
 // Separate namespace from every provider credential target.
 const target=digest(JSON.stringify(['weavespace-approved-catalog-v1',process.platform==='win32'?root.toLowerCase():root]));
 const unchanged=()=>{if(realpathSync.native(resolve(storeDir))!==root||!lstatSync(root).isDirectory())throw fail();};
 function readReceipt(){
  const raw=vault.read(target);
  if(raw===null)return null;
  if(typeof raw!=='string'||raw.length>256)throw fail();
  const match=/^v1:([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}):([0-9a-f]{64})$/.exec(raw);
  if(!match)throw fail();
  return {id:match[1],hash:match[2]};
 }
 function path(id:string){return join(root,'ai-approved-catalog-'+id+'.json');}
 function read(id:string):Buffer{
  unchanged();
  const file=path(id),stat=lstatSync(file);
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size>MAX||realpathSync.native(file)!==file)throw fail();
  const fd=openSync(file,'r');
  try{
   const bytes=Buffer.alloc(MAX+1);let total=0;
   while(total<bytes.length){const n=readSync(fd,bytes,total,bytes.length-total,null);if(n===0)break;total+=n;}
   if(total>MAX)throw fail();
   return bytes.subarray(0,total);
  }finally{closeSync(fd);}
 }
 function readApproved():readonly AiCatalogProfile[]|null{
  unchanged();
  const receipt=readReceipt();
  if(!receipt)return null;
  const bytes=read(receipt.id);
  if(digest(bytes)!==receipt.hash)throw fail();
  return parseAiCatalog(JSON.parse(bytes.toString('utf8')));
 }
 return Object.freeze({
  load(fallback:unknown){return readApproved()??parseAiCatalog(fallback);},
  inspect():ApprovedCatalogInspection{
   try{
    const verified=readApproved();
    return verified===null?{state:'absent'}:{state:'verified',count:verified.length};
   }catch{return {state:'unavailable'};}
  },
  save(raw:unknown){
   unchanged();
   const catalog=parseAiCatalog(raw);
   const bytes=Buffer.from(JSON.stringify(catalog,null,2)+'\n','utf8');
   if(bytes.length>MAX)throw fail();
   const id=randomUUID(),file=path(id);
   // An immutable new file is committed before updating the vault pointer.
   // Never replace or delete a user-controlled existing path; an uncommitted
   // file is not trusted at startup, even if it has a valid catalog shape.
   const fd=openSync(file,'wx',0o600);
   try{writeFileSync(fd,bytes);fsyncSync(fd);}finally{closeSync(fd);}
   if(!read(id).equals(bytes))throw fail();
   unchanged();
   const receipt='v1:'+id+':'+digest(bytes);
   if(!vault.write(target,receipt)||vault.read(target)!==receipt)throw fail();
   const confirmed=readApproved();
   if(confirmed===null||JSON.stringify(confirmed)!==JSON.stringify(catalog))throw fail();
  }
 });
}
