/**
 * Host-only candidate. Verify existing shared owner or exclusively create a fresh one.
 * No generic path input, implicit grant, adoption, migration or cleanup.
 * Persistent receipts prove continuity, never confer permission.
 */
import {randomUUID} from 'node:crypto';
import {matchRecord,parseStoredIdentity} from '../../../packages/storage/exact-identity.ts';
import {facts,record,type OwnedSessionBinding,type OwnedSessionHostDeps,type OwnedSessionNativePort} from './ai-owned-session.ts';

interface InitPort extends OwnedSessionNativePort {
  createDirectory(parent:unknown,name:string):unknown;
}
export interface ProvisionDeps extends Omit<OwnedSessionHostDeps,'native'|'resolveBinding'> {
  readonly native:InitPort;
  /** Explicit trusted Host admission, not a client-supplied boolean. */
  readonly allow:(projectId:string,sessionId:string,op:'initialize'|'resolve')=>boolean;
}
type Request =
 | {readonly kind:'initialize';readonly sessionId:string;readonly expectedProjectDataId:string|null}
 | {readonly kind:'resolve';readonly sessionId:string;readonly expectedProjectDataId:string};
export type ProvisionResult =
 | {readonly status:'ready';readonly binding:OwnedSessionBinding}
 | {readonly status:'invalid'|'unavailable'|'conflict'|'unknown'};
const uuid=(v:unknown):v is string=>typeof v==='string'&&v.length===36&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
const failure=(status:'invalid'|'unavailable'|'conflict'|'unknown'):ProvisionResult=>({status});
const bytes=(v:object)=>Buffer.from(JSON.stringify(v),'utf8');
const code=(e:unknown)=>(e as {code?:string}|null)?.code;

export async function provisionOwnedSession(deps:ProvisionDeps,projectId:string,req:Request):Promise<ProvisionResult>{
  if(typeof projectId!=='string'||!projectId||!req||!uuid(req.sessionId)||
    (req.kind!=='resolve'&&req.kind!=='initialize')||
    !(uuid(req.expectedProjectDataId)||(req.kind==='initialize'&&req.expectedProjectDataId===null)))return failure('invalid');
  const {kind,sessionId,expectedProjectDataId}=req;
  const writing=kind==='initialize';
  try{
    if(deps.allow(projectId,sessionId,kind)!==true)return failure('unavailable');
    return await deps.runtime.withDiskOp<ProvisionResult>(projectId,()=>{
      const handle=deps.runtime.assertUsable(projectId);
      const permit=()=>{
        try{
          const current=deps.runtime.assertUsable(projectId);
          return current===handle&&deps.allow(projectId,sessionId,kind)===true&&
            deps.permission.authorize({actorId:deps.actorId,action:'read',resourcePath:'',providerId:handle.providerId}).allowed===true&&
            (!writing||deps.permission.authorize({actorId:deps.actorId,action:'write',resourcePath:'',providerId:handle.providerId}).allowed===true);
        }catch{return false;}
      };
      if(!permit())return failure('unavailable');
      const port=deps.native,pins:unknown[]=[];
      let attempted=false,closeFailed=false;
      let result:ProvisionResult=failure('unavailable');
      const hold=(h:unknown)=>{pins.push(h);return h;};
      const checks:Array<()=>boolean>=[permit];
      const ensure=()=>{if(!checks.every(fn=>fn()))throw new Error('authority or continuity changed');};
      const pin=(h:unknown)=>{
        hold(h);const f=facts(port,h);
        checks.push(()=>facts(port,h).token===f.token);return f;
      };
      const read=(h:unknown,n:string)=>{
        const b=port.readFile(h,n,4096);
        checks.push(()=>port.readFile(h,n,4096).equals(b));return b;
      };
      const create=(h:unknown,n:string)=>{
        ensure();attempted=true;
        return port.createDirectory(h,n);
      };
      const publish=(h:unknown,n:string,b:Buffer)=>{
        ensure();attempted=true;
        const stage=port.createFile(h,'stage-'+randomUUID()+'.tmp',b);
        let publicationAttempted=false;
        try{
          ensure();publicationAttempted=true;
          if(port.publishNoReplace(h,stage,n)!==true)throw new Error('unconfirmed marker publication');
        }finally{
          try{if(!publicationAttempted)port.discardStagedFile(stage);}
          finally{if(port.close(stage)!==true)throw new Error('stage close failed');}
        }
        const actual=read(h,n);
        if(!actual.equals(b))throw new Error('marker confirmation mismatch');
      };
      try{
        const root=port.openDirectory(handle.canonicalRoot),rf=pin(root);
        if(rf.token!==handle.rootToken)throw new Error('root mismatch');
        let owner:unknown,createdOwner=false;
        try{owner=port.openChildDirectory(root,'.weavespace');}
        catch(e){
          // Only an explicitly admitted first initialization may establish an
          // absent owner. EEXIST from the exclusive create is NOT adoption.
          if(code(e)!=='ENOENT'||!writing||expectedProjectDataId!==null)throw e;
          owner=create(root,'.weavespace');createdOwner=true;
        }
        const of=pin(owner);
        if(createdOwner){
          // No trash subtree is needed for conversation storage. Use the
          // existing shared owner contract without overwriting any entry.
          publish(owner,'.ws-internal',bytes({magic:'weavespace-internal-trash-v1',identity:of.encoded,createdAt:new Date().toISOString()}));
          publish(owner,'.gitignore',Buffer.from('*\n'));
        }
        const marker=record(read(owner,'.ws-internal'),['magic','identity','createdAt']);
        if(marker.magic!=='weavespace-internal-trash-v1'||typeof marker.createdAt!=='string'||
          new Date(marker.createdAt).toISOString()!==marker.createdAt||
          matchRecord(parseStoredIdentity(marker.identity),of.id).kind!=='match')throw new Error('owner mismatch');
        if(!read(owner,'.gitignore').equals(Buffer.from('*\n')))throw new Error('unsafe ignore');
        ensure();
        const fresh=writing&&expectedProjectDataId===null;
        const projectDataId=fresh?randomUUID():expectedProjectDataId!;
        const ai=fresh?create(owner,'ai'):port.openChildDirectory(owner,'ai'),af=pin(ai);
        const aiReceipt={magic:'weavespace-ai-owner-v1',version:1,ownerIdentity:of.encoded,namespaceIdentity:af.encoded,rootToken:rf.token,projectDataId};
        if(fresh)publish(ai,'.ws-ai-owner',bytes(aiReceipt));
        else{
          const old=record(read(ai,'.ws-ai-owner'),Object.keys(aiReceipt));
          if(!Object.entries(aiReceipt).every(([k,v])=>old[k]===v))throw new Error('AI owner receipt mismatch');
        }
        const sessions=fresh?create(ai,'sessions'):port.openChildDirectory(ai,'sessions'),sf=pin(sessions);
        const sessionsReceipt={magic:'weavespace-ai-sessions-v1',version:1,rootToken:rf.token,projectDataId,namespaceToken:af.token,sessionsToken:sf.token};
        if(fresh)publish(ai,'.ws-ai-sessions',bytes(sessionsReceipt));
        else{
          const old=record(read(ai,'.ws-ai-sessions'),Object.keys(sessionsReceipt));
          if(!Object.entries(sessionsReceipt).every(([k,v])=>old[k]===v))throw new Error('sessions receipt mismatch');
        }
        const session=writing?create(sessions,sessionId):port.openChildDirectory(sessions,sessionId),tf=pin(session);
        const binding:OwnedSessionBinding=Object.freeze({projectId,rootToken:rf.token,projectDataId,sessionId,ownerToken:of.token,namespaceToken:af.token,sessionsToken:sf.token,sessionToken:tf.token});
        // Runtime projectId is intentionally not durable; current runtime grant
        // binds the verified project root before a binding can be returned.
        const sessionReceipt={magic:'weavespace-ai-session-v1',version:1,rootToken:rf.token,projectDataId,sessionId,ownerToken:of.token,namespaceToken:af.token,sessionsToken:sf.token,sessionToken:tf.token};
        if(writing)publish(session,'.ws-ai-session',bytes(sessionReceipt));
        else{
          const old=record(read(session,'.ws-ai-session'),Object.keys(sessionReceipt));
          if(!Object.entries(sessionReceipt).every(([k,v])=>old[k]===v))throw new Error('session receipt mismatch');
        }
        ensure();result={status:'ready',binding};
      }catch(e){
        // Never clean up by path or adopt partial initialization.
        // EEXIST before any successful create is still conservatively unknown
        // because the native call may have created an earlier component.
        result=failure(attempted?'unknown':code(e)==='EEXIST'?'conflict':'unavailable');
      }finally{
        for(const h of pins.reverse()){try{if(port.close(h)!==true)closeFailed=true;}catch{closeFailed=true;}}
      }
      if(closeFailed||!permit())return failure(attempted?'unknown':'unavailable');
      return result;
    });
  }catch{return failure('unavailable');}
}
