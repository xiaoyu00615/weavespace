/** Internal, read-only discovery. No adoption, directory creation or global fallback. */
import {facts,record,type OwnedSessionNativePort,type OwnedSessionHostDeps} from './ai-owned-session.ts';
import {matchRecord,parseStoredIdentity} from '../../../packages/storage/exact-identity.ts';
export interface IndexNativePort extends OwnedSessionNativePort {listNames(parent:unknown):string[]}
export interface SessionIndexDeps extends Omit<OwnedSessionHostDeps,'native'|'resolveBinding'>{
 readonly native:IndexNativePort;
 readonly allowProject:(projectId:string)=>boolean;
}
export type SessionIndexResult=
 | {readonly status:'ready';readonly projectDataId:string|null;readonly sessionIds:readonly string[]}
 | {readonly status:'unavailable'|'conflict'};
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
const absent=(e:unknown)=>(e as {code?:string}|null)?.code==='ENOENT';
const unavailable={status:'unavailable'} as const;
export async function discoverProjectSessions(deps:SessionIndexDeps,projectId:string):Promise<SessionIndexResult>{
 try{
  if(typeof projectId!=='string'||!projectId||!deps.allowProject(projectId))return unavailable;
  return await deps.runtime.withDiskOp<SessionIndexResult>(projectId,()=>{
   const h=deps.runtime.assertUsable(projectId),p=deps.native,pins:unknown[]=[];
   const checks:Array<()=>boolean>=[];
   const allowed=()=>{try{return deps.allowProject(projectId)===true&&deps.runtime.assertUsable(projectId)===h&&
    deps.permission.authorize({actorId:deps.actorId,action:'read',resourcePath:'',providerId:h.providerId}).allowed===true;}catch{return false;}};
   const ensure=()=>{if(!allowed()||!checks.every(fn=>fn()))throw Error('index authority changed');};
   const pin=(v:unknown)=>{pins.push(v);const f=facts(p,v);checks.push(()=>facts(p,v).token===f.token);return f;};
   const read=(v:unknown,n:string)=>{const b=p.readFile(v,n,4096);checks.push(()=>p.readFile(v,n,4096).equals(b));return b;};
   const exact=(b:Buffer,expected:Record<string,unknown>)=>{
    const value=record(b,Object.keys(expected));
    if(!Object.entries(expected).every(([k,v])=>value[k]===v))throw Error('index receipt mismatch');
   };
   const optional=(v:unknown,n:string)=>{try{return p.openChildDirectory(v,n);}catch(e){if(absent(e))return null;throw e;}};
   const empty=():SessionIndexResult=>({status:'ready',projectDataId:null,sessionIds:[]});
   let result:SessionIndexResult=unavailable,closeFailed=false;
   try{
    ensure();const root=p.openDirectory(h.canonicalRoot),rf=pin(root);
    if(rf.token!==h.rootToken)throw Error('root mismatch');
    const owner=optional(root,'.weavespace');
    if(owner===null){ensure();result=empty();}
    else{
     const of=pin(owner),marker=record(read(owner,'.ws-internal'),['magic','identity','createdAt']);
     if(marker.magic!=='weavespace-internal-trash-v1'||typeof marker.createdAt!=='string'||
       new Date(marker.createdAt).toISOString()!==marker.createdAt||
       matchRecord(parseStoredIdentity(marker.identity),of.id).kind!=='match'||!read(owner,'.gitignore').equals(Buffer.from('*\n')))throw Error('owner mismatch');
     ensure();const ai=optional(owner,'ai');
     if(ai===null){ensure();result=empty();}
     else{
      const af=pin(ai),receipt=record(read(ai,'.ws-ai-owner'),['magic','version','ownerIdentity','namespaceIdentity','rootToken','projectDataId']);
      const id=receipt.projectDataId;
      if(!uuid(id)||receipt.magic!=='weavespace-ai-owner-v1'||receipt.version!==1||
       receipt.ownerIdentity!==of.encoded||receipt.namespaceIdentity!==af.encoded||receipt.rootToken!==rf.token)throw Error('AI owner mismatch');
      const sessions=p.openChildDirectory(ai,'sessions'),sf=pin(sessions);
      exact(read(ai,'.ws-ai-sessions'),{magic:'weavespace-ai-sessions-v1',version:1,rootToken:rf.token,projectDataId:id,namespaceToken:af.token,sessionsToken:sf.token});
      const list=()=>{const names=p.listNames(sessions);if(!Array.isArray(names)||names.length>256||!names.every(uuid)||new Set(names).size!==names.length)throw Error('unsafe session namespace');return [...names].sort();};
      const ids=list();ensure();
      for(const sessionId of ids){
       // Hold each directory until the final enumeration and receipt check.
       const session=p.openChildDirectory(sessions,sessionId),tf=pin(session);
       exact(read(session,'.ws-ai-session'),{magic:'weavespace-ai-session-v1',version:1,rootToken:rf.token,projectDataId:id,sessionId,ownerToken:of.token,namespaceToken:af.token,sessionsToken:sf.token,sessionToken:tf.token});
      }
      ensure();if(JSON.stringify(list())!==JSON.stringify(ids))throw Error('session index changed');
      ensure();result={status:'ready',projectDataId:id,sessionIds:Object.freeze(ids)};
     }
    }
   }catch{result=unavailable;}
   finally{for(const v of pins.reverse()){try{if(p.close(v)!==true)closeFailed=true;}catch{closeFailed=true;}}}
   return closeFailed||!allowed()?unavailable:result;
  });
 }catch{return unavailable;}
}
