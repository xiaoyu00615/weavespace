/** Immutable attempt reservations bound to the owned session, not a cleanup API. */
import {IMAGE_SESSION_MAX_BYTES,IMAGE_TURN_MAX_BYTES} from './ai-image-attachment.ts';
import type {SessionScope} from './ai-session-transaction.ts';
import type {CommittedMessage} from './ai-turn-metadata.ts';
export const IMAGE_BUDGET_RECORD_BYTES=512, IMAGE_BUDGET_MAX_ATTEMPTS=256;
const name=(n:number)=>'attachment-budget-'+String(n).padStart(3,'0')+'.json';
const validDigest=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{64}$/.test(v);
const validBytes=(v:unknown):v is number=>typeof v==='number'&&Number.isSafeInteger(v)&&v>0&&v<=IMAGE_TURN_MAX_BYTES;
function encode(scope:SessionScope,slot:number,digest:string,bytes:number):Buffer{
 return Buffer.from(JSON.stringify({version:1,projectDataId:scope.projectDataId,sessionId:scope.sessionId,slot,digest,bytes}));
}
type Plan={readonly status:'prepared';readonly name:string;readonly bytes:Buffer}|{readonly status:'invalid'|'conflict'|'unavailable'};
/** Fixed slots only. Charge every attempt (even retries) conservatively.
 * Unreserved committed C1 records are charged separately for compatibility. */
export function planImageBudget(scope:SessionScope,rows:readonly CommittedMessage[],digest:string,bytes:number,read:(name:string)=>Buffer|null):Plan{
 if(!validDigest(digest)||!validBytes(bytes))return {status:'invalid'};
 let total=0,count=0,gap=false;
 const reserved=new Map<string,number>();
 try{
  for(let i=1;i<=IMAGE_BUDGET_MAX_ATTEMPTS+1;i++){
   const raw=read(name(i));
   if(raw===null){gap=true;continue;}
   if(gap||i>IMAGE_BUDGET_MAX_ATTEMPTS||!Buffer.isBuffer(raw)||raw.length>IMAGE_BUDGET_RECORD_BYTES)return {status:'conflict'};
   let r;try{r=JSON.parse(raw.toString('utf8'));}catch{return {status:'conflict'};}
   if(!r||!validDigest(r.digest)||!validBytes(r.bytes)||!raw.equals(encode(scope,i,r.digest,r.bytes)))return {status:'conflict'};
   if(reserved.has(r.digest)&&reserved.get(r.digest)!==r.bytes)return {status:'conflict'};
   reserved.set(r.digest,r.bytes);total+=r.bytes;count++;
  }
  for(const row of rows){
   const used=(row.message.images??[]).reduce((n,x)=>n+x.bytes,0);
   if(reserved.has(row.digest)){if(reserved.get(row.digest)!==used)return {status:'conflict'};}
   else total+=used;
  }
  if(reserved.has(digest)&&reserved.get(digest)!==bytes)return {status:'conflict'};
  if(count>=IMAGE_BUDGET_MAX_ATTEMPTS||total+bytes>IMAGE_SESSION_MAX_BYTES)return {status:'invalid'};
  return {status:'prepared',name:name(count+1),bytes:encode(scope,count+1,digest,bytes)};
 }catch{return {status:'unavailable'};}
}
