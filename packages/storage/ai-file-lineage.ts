/**
 * Pure internal file/session association state machine.
 * No IO, grant, client input, automatic repair or public barrel export.
 * Evidence MUST be acquired by Host/Provider in the admitted operation;
 * neither a matching path nor a matching digest constitutes continuity.
 */
import {parseStoredIdentity} from './exact-identity.ts';
import {validateEntryPath,isReservedPath,sameEntryPath} from './entry-name.ts';
export interface FileEvidence {
  readonly path:string;
  readonly identity:string;
  readonly birthtimeNs:string;
}
export interface FileLineage {
  readonly version:1;
  readonly projectDataId:string;
  readonly lineageId:string;
  readonly sessionId:string;
  readonly rootToken:string;
  readonly revision:number;
  readonly state:'active'|'unresolved'|'detached';
  readonly file:FileEvidence;
}
type Failure = {readonly status:'invalid'|'conflict'|'unavailable'};
type Result = {readonly status:'ready';readonly binding:FileLineage}|Failure;
export type LineageEvent = {
  readonly rootToken:string;
  readonly expectedRevision:number;
  readonly before:FileEvidence;
} & (
  | {readonly kind:'save';readonly status:'committed';readonly committedIdentity:string;readonly after:FileEvidence}
  | {readonly kind:'move';readonly status:'confirmed';readonly targetPath:string;readonly after:FileEvidence}
  | {readonly kind:'detach';readonly status:'confirmed'}
  | {readonly kind:'save'|'move'|'detach';readonly status:'unknown'|'rejected'}
);
const uuid=(v:unknown):v is string=>typeof v==='string'&&v.length===36&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
const fail=(status:Failure['status']):Failure=>Object.freeze({status});
function plain(value:unknown,keys:readonly string[]):Record<string,unknown>|null{
  if(typeof value!=='object'||value===null||Array.isArray(value))return null;
  const proto=Object.getPrototypeOf(value);
  if(proto!==Object.prototype&&proto!==null)return null;
  if(Reflect.ownKeys(value).length!==keys.length)return null;
  const out:Record<string,unknown>=Object.create(null);
  for(const k of keys){
    const d=Object.getOwnPropertyDescriptor(value,k);
    if(!d||!('value' in d)||!d.enumerable)return null;
    out[k]=d.value;
  }
  return out;
}
function time(v:unknown):v is string{
  return typeof v==='string'&&v.length<=20&&/^[1-9][0-9]*$/.test(v)&&BigInt(v)<=9223372036854775807n;
}
function root(v:unknown):v is string{
  if(typeof v!=='string'||v.length>63)return false;
  const p=v.split(':');
  return p.length===3&&parseStoredIdentity('wsid1:'+p[0]+':'+p[1]).kind==='exact'&&time(p[2]);
}
function file(v:unknown):FileEvidence|null{
  const x=plain(v,['path','identity','birthtimeNs']);
  if(!x||typeof x.path!=='string'||!validateEntryPath(x.path).ok||isReservedPath(x.path)||
    typeof x.identity!=='string'||parseStoredIdentity(x.identity).kind!=='exact'||!time(x.birthtimeNs))return null;
  return Object.freeze({path:x.path,identity:x.identity,birthtimeNs:x.birthtimeNs});
}
function binding(v:unknown):FileLineage|null{
  const x=plain(v,['version','projectDataId','lineageId','sessionId','rootToken','revision','state','file']);
  if(!x||x.version!==1||!uuid(x.projectDataId)||!uuid(x.lineageId)||!uuid(x.sessionId)||!root(x.rootToken)||
    typeof x.revision!=='number'||!Number.isSafeInteger(x.revision)||x.revision<0||
    (x.state!=='active'&&x.state!=='unresolved'&&x.state!=='detached'))return null;
  const f=file(x.file);if(!f)return null;
  return Object.freeze({version:1,projectDataId:x.projectDataId,lineageId:x.lineageId,sessionId:x.sessionId,
    rootToken:x.rootToken,revision:x.revision,state:x.state,file:f});
}
function sameFile(a:FileEvidence,b:FileEvidence):boolean{
  return sameEntryPath(a.path,b.path)&&a.identity===b.identity&&a.birthtimeNs===b.birthtimeNs;
}
const ready=(b:FileLineage):Result=>Object.freeze({status:'ready',binding:b});
/** Explicit initial binding; caller supplies fresh IDs and independently confirmed evidence. */
export function createFileLineage(value:unknown):Result{
  try{const b=binding(value);return b&&b.revision===0&&b.state==='active'?ready(b):fail('invalid');}
  catch{return fail('invalid');}
}
/** No history access for detached, unresolved, foreign or externally replaced file. */
export function resolveFileLineage(value:unknown,scope:{projectDataId:string;rootToken:string},observed:unknown):Result{
  try{
    const b=binding(value),f=file(observed);
    if(!b||!f||!scope||!uuid(scope.projectDataId)||!root(scope.rootToken))return fail('invalid');
    return b.state==='active'&&b.projectDataId===scope.projectDataId&&b.rootToken===scope.rootToken&&sameFile(b.file,f)
      ?ready(b):fail('conflict');
  }catch{return fail('invalid');}
}
/** Caller must durably CAS the revision; this result is not a write receipt. */
export function advanceFileLineage(value:unknown,event:LineageEvent):Result{
  try{
    const b=binding(value);if(!b||!event)return fail('invalid');
    if(b.state!=='active'||b.rootToken!==event.rootToken||b.revision!==event.expectedRevision||
       b.revision===Number.MAX_SAFE_INTEGER)return fail('conflict');
    const before=file(event.before);
    if(!before||!sameFile(b.file,before))return fail('conflict');
    if(event.kind!=='save'&&event.kind!=='move'&&event.kind!=='detach')return fail('invalid');
    if(event.status==='rejected')return ready(b);
    const next=(state:FileLineage['state'],f:FileEvidence=b.file)=>ready(Object.freeze({...b,revision:b.revision+1,state,file:f}));
    if(event.status==='unknown')return next('unresolved');
    if(event.kind==='detach'&&event.status==='confirmed')return next('detached');
    if(event.kind==='save'&&event.status==='committed'){
      const after=file(event.after);
      // A confirmed atomic save can replace the inode. The provider's actual
      // committed identity must agree with independently observed destination.
      if(!after||!sameEntryPath(before.path,after.path)||parseStoredIdentity(event.committedIdentity).kind!=='exact'||
        after.identity!==event.committedIdentity)return next('unresolved');
      return next('active',after);
    }
    if(event.kind==='move'&&event.status==='confirmed'){
      const after=file(event.after);
      if(!after||!sameEntryPath(after.path,event.targetPath)||after.identity!==before.identity||
        after.birthtimeNs!==before.birthtimeNs)return next('unresolved');
      return next('active',after);
    }
    return fail('invalid');
  }catch{return fail('invalid');}
}
