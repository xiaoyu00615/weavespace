/**
 * Internal Host-only candidate for already provisioned project sessions.
 * No HTTP route, plugin export, directory initialization or implicit grant.
 * The trusted binding resolver must be supplied by the future lineage service.
 */
import { TextDecoder } from 'node:util';
import type { ProjectRuntime } from './project-runtime.ts';
import type { PermissionService } from '../../../packages/permission/index.ts';
import { encodeExactIdentity, matchRecord, parseStoredIdentity } from '../../../packages/storage/exact-identity.ts';
import { readStoredSession, appendStoredSession, readStoredTurns, appendStoredTurnMessage, writeStoredTurnTerminal, readStoredSessionTitle, renameStoredSessionTitle, writeStoredRunMetrics, type RunMetricsWrite, type StoredSessionTitle, type SessionTitleRename, type SessionNativePort, type SessionStoreAppend, type StoredTurns, type TerminalWrite, appendStoredImageTurn, readStoredTurnImages, type StoredTurnImages } from '../../../packages/storage/ai-session-store.ts';
import type { SessionAppendRequest, SessionRecovery } from '../../../packages/storage/ai-session-transaction.ts';

interface NativeInfo {
  isDirectory:boolean;
  isReparsePoint:boolean;
  volumeSerial:string;
  fileIndex:string;
  birthtimeNs:string;
}
export interface OwnedSessionNativePort extends SessionNativePort {
  openDirectory(path:string):unknown;
  openChildDirectory(parent:unknown,name:string):unknown;
  getInfo(handle:unknown):NativeInfo;
}
/** Trusted Host-issued binding, never request-body data. */
export interface OwnedSessionBinding {
  readonly projectId:string;
  readonly rootToken:string;
  readonly projectDataId:string;
  readonly sessionId:string;
  readonly ownerToken:string;
  readonly namespaceToken:string;
  readonly sessionsToken:string;
  readonly sessionToken:string;
}
export interface OwnedSessionHostDeps {
  readonly runtime:Pick<ProjectRuntime,'withDiskOp'|'assertUsable'>;
  readonly permission:Pick<PermissionService,'authorize'>;
  readonly actorId:string;
  readonly native:OwnedSessionNativePort;
  /** Separate explicit AI-session grant + current lineage resolution. */
  readonly resolveBinding:(projectId:string,sessionId:string,op:'read'|'append')=>OwnedSessionBinding|null;
}
type Operation = {readonly kind:'read'}|{readonly kind:'append';readonly request:SessionAppendRequest};
import type {RunMetrics} from '../../../packages/contracts/ai-run-metrics.ts';
import type { MessageMetadata, TerminalMetadata } from '../../../packages/storage/ai-turn-metadata.ts';
import type {ImageInput} from '../../../packages/storage/ai-image-attachment.ts';
export type ImageSessionOperation={readonly kind:'read';readonly imageRevision:number}|{readonly kind:'append';readonly request:SessionAppendRequest;readonly metadata:MessageMetadata;readonly images:readonly ImageInput[]};
export type ExtendedSessionOperation =
 | {readonly kind:'read';readonly turns:true}
 | {readonly kind:'append';readonly request:SessionAppendRequest;readonly metadata:MessageMetadata}
 | {readonly kind:'append';readonly userDigest:string;readonly terminal:TerminalMetadata}
 | {readonly kind:'append';readonly userDigest:string;readonly turnId:string;readonly runId:string;readonly assistantDigest:string|null;readonly metrics:RunMetrics};
type Outcome = SessionRecovery|SessionStoreAppend;
import type {TitleRenameRequest} from '../../../packages/storage/ai-session-title.ts';
export type TitleSessionOperation={readonly kind:'read';readonly title:true}|{readonly kind:'append';readonly rename:TitleRenameRequest};
type ExtendedOutcome=Outcome|StoredTurns|TerminalWrite|RunMetricsWrite|StoredSessionTitle|SessionTitleRename|StoredTurnImages;
const uuid=(v:unknown):v is string=>typeof v==='string'&&v.length===36&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
const denied=()=>({status:'unavailable'} as const);
const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
export function facts(port:OwnedSessionNativePort,h:unknown){
  const info=port.getInfo(h);
  if(!info.isDirectory||info.isReparsePoint)throw new Error('unsafe directory');
  for(const value of [info.volumeSerial,info.fileIndex,info.birthtimeNs]){
    if(typeof value!=='string'||value.length>20||!/^[1-9][0-9]*$/.test(value))throw new Error('unsafe native identity');
  }
  const id={dev:BigInt(info.volumeSerial),ino:BigInt(info.fileIndex)};
  return {id,encoded:encodeExactIdentity(id),token:info.volumeSerial+':'+info.fileIndex+':'+info.birthtimeNs};
}
export function record(bytes:Buffer,keys:string[]):Record<string,unknown>{
  if(!Buffer.isBuffer(bytes)||bytes.length===0||bytes.length>4096)throw new Error('unsafe marker size');
  const value:unknown=JSON.parse(decoder.decode(bytes));
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==keys.length||
     !keys.every(k=>Object.hasOwn(value,k)))throw new Error('unsafe marker shape');
  return value as Record<string,unknown>;
}
function sameBinding(a:OwnedSessionBinding,b:OwnedSessionBinding|null):boolean{
  return !!b&&a.projectId===b.projectId&&a.rootToken===b.rootToken&&a.projectDataId===b.projectDataId&&
    a.sessionId===b.sessionId&&a.ownerToken===b.ownerToken&&a.namespaceToken===b.namespaceToken&&
    a.sessionsToken===b.sessionsToken&&a.sessionToken===b.sessionToken;
}
export async function runOwnedSession(deps:OwnedSessionHostDeps,projectId:string,sessionId:string,op:Operation):Promise<Outcome>{
 return await runOwnedSessionOperation(deps,projectId,sessionId,op) as Outcome;
}
export async function runOwnedSessionWithTurns(deps:OwnedSessionHostDeps,projectId:string,sessionId:string,op:ExtendedSessionOperation):Promise<StoredTurns|SessionStoreAppend|TerminalWrite|RunMetricsWrite>{
 return await runOwnedSessionOperation(deps,projectId,sessionId,op) as StoredTurns|SessionStoreAppend|TerminalWrite;
}
export async function runOwnedSessionWithTitle(deps:OwnedSessionHostDeps,projectId:string,sessionId:string,op:TitleSessionOperation):Promise<StoredSessionTitle|SessionTitleRename>{
 return await runOwnedSessionOperation(deps,projectId,sessionId,op) as StoredSessionTitle|SessionTitleRename;
}
export async function runOwnedSessionImages(deps:OwnedSessionHostDeps,projectId:string,sessionId:string,op:ImageSessionOperation):Promise<StoredTurnImages|SessionStoreAppend>{
 return await runOwnedSessionOperation(deps,projectId,sessionId,op) as StoredTurnImages|SessionStoreAppend;
}
async function runOwnedSessionOperation(deps:OwnedSessionHostDeps,projectId:string,sessionId:string,op:Operation|ExtendedSessionOperation|TitleSessionOperation|ImageSessionOperation):Promise<ExtendedOutcome>{
  if(typeof projectId!=='string'||!projectId||!uuid(sessionId)||!op||(op.kind!=='read'&&op.kind!=='append'))return {status:'invalid'};
  try{
    // Denied sessions do not even enter disk admission.
    const initial=deps.resolveBinding(projectId,sessionId,op.kind);
    if(!initial||initial.projectId!==projectId||initial.sessionId!==sessionId||!uuid(initial.projectDataId))return denied();
    const binding=Object.freeze({...initial});
    return await deps.runtime.withDiskOp<ExtendedOutcome>(projectId,()=>{
      const handle=deps.runtime.assertUsable(projectId);
      const authorized=()=>{
        try{
          const current=deps.runtime.assertUsable(projectId);
          return current===handle&&current.rootToken===binding.rootToken&&
            deps.permission.authorize({actorId:deps.actorId,action:'read',resourcePath:'',providerId:current.providerId}).allowed===true&&
            (op.kind==='read'||deps.permission.authorize({actorId:deps.actorId,action:'write',resourcePath:'',providerId:current.providerId}).allowed===true)&&
            sameBinding(binding,deps.resolveBinding(projectId,sessionId,op.kind));
        }catch{return false;}
      };
      if(!authorized())return denied();
      const port=deps.native;
      const pins:unknown[]=[];
      let result:ExtendedOutcome=denied(),operationStarted=false,closeFailed=false;
      try{
        const root=port.openDirectory(handle.canonicalRoot);pins.push(root);
        if(facts(port,root).token!==binding.rootToken)throw new Error('root identity changed');
        const owner=port.openChildDirectory(root,'.weavespace');pins.push(owner);
        const ownerFacts=facts(port,owner);
        if(ownerFacts.token!==binding.ownerToken)throw new Error('owner changed');
        const markerBytes=port.readFile(owner,'.ws-internal',4096);
        const marker=record(markerBytes,['magic','identity','createdAt']);
        if(marker.magic!=='weavespace-internal-trash-v1'||typeof marker.createdAt!=='string'||
           new Date(marker.createdAt).toISOString()!==marker.createdAt||
           matchRecord(parseStoredIdentity(marker.identity),ownerFacts.id).kind!=='match')throw new Error('owner marker mismatch');
        const ignoreBytes=port.readFile(owner,'.gitignore',4096);
        if(!ignoreBytes.equals(Buffer.from('*\n')))throw new Error('unsafe ignore');
        const ai=port.openChildDirectory(owner,'ai');pins.push(ai);
        const aiFacts=facts(port,ai);
        if(aiFacts.token!==binding.namespaceToken)throw new Error('namespace changed');
        const receiptBytes=port.readFile(ai,'.ws-ai-owner',4096);
        const receipt=record(receiptBytes,['magic','version','ownerIdentity','namespaceIdentity','rootToken','projectDataId']);
        if(receipt.magic!=='weavespace-ai-owner-v1'||receipt.version!==1||receipt.ownerIdentity!==ownerFacts.encoded||
           receipt.namespaceIdentity!==aiFacts.encoded||receipt.rootToken!==binding.rootToken||
           receipt.projectDataId!==binding.projectDataId)throw new Error('namespace receipt mismatch');
        const sessions=port.openChildDirectory(ai,'sessions');pins.push(sessions);
        const session=port.openChildDirectory(sessions,sessionId);pins.push(session);
        if(facts(port,sessions).token!==binding.sessionsToken||facts(port,session).token!==binding.sessionToken)throw new Error('session directory changed');
        const sessionsBytes=port.readFile(ai,'.ws-ai-sessions',4096);
        const sessionBytes=port.readFile(session,'.ws-ai-session',4096);
        const expectedSessions={magic:'weavespace-ai-sessions-v1',version:1,rootToken:binding.rootToken,projectDataId:binding.projectDataId,namespaceToken:binding.namespaceToken,sessionsToken:binding.sessionsToken};
        const expectedSession={magic:'weavespace-ai-session-v1',version:1,rootToken:binding.rootToken,projectDataId:binding.projectDataId,sessionId,ownerToken:binding.ownerToken,namespaceToken:binding.namespaceToken,sessionsToken:binding.sessionsToken,sessionToken:binding.sessionToken};
        for(const [raw,expected] of [[sessionsBytes,expectedSessions],[sessionBytes,expectedSession]] as const){
          const observed=record(raw,Object.keys(expected));
          if(!Object.entries(expected).every(([k,v])=>observed[k]===v))throw Error('session receipt mismatch');
        }
        const guard=()=>{
          try{return authorized()&&facts(port,root).token===binding.rootToken&&facts(port,owner).token===binding.ownerToken&&
            facts(port,ai).token===binding.namespaceToken&&facts(port,sessions).token===binding.sessionsToken&&
            facts(port,session).token===binding.sessionToken&&
            port.readFile(owner,'.ws-internal',4096).equals(markerBytes)&&port.readFile(owner,'.gitignore',4096).equals(ignoreBytes)&&
            port.readFile(ai,'.ws-ai-owner',4096).equals(receiptBytes)&&
            port.readFile(ai,'.ws-ai-sessions',4096).equals(sessionsBytes)&&port.readFile(session,'.ws-ai-session',4096).equals(sessionBytes);}
          catch{return false;}
        };
        const context={port,parent:session,scope:{projectDataId:binding.projectDataId,sessionId},authorized:guard};
        if(!guard())return denied();
        operationStarted=true;
        result=op.kind==='read'?('imageRevision' in op?readStoredTurnImages(context,op.imageRevision):'title' in op?readStoredSessionTitle(context):'turns' in op?readStoredTurns(context):readStoredSession(context)):
          'rename' in op?renameStoredSessionTitle(context,op.rename):
          'terminal' in op?writeStoredTurnTerminal(context,op.userDigest,op.terminal):
          'metrics' in op?writeStoredRunMetrics(context,op.userDigest,op.turnId,op.runId,op.assistantDigest,op.metrics):
          'images' in op?appendStoredImageTurn(context,op.request,op.metadata,op.images):'metadata' in op?appendStoredTurnMessage(context,op.request,op.metadata):appendStoredSession(context,op.request);
        if(!guard())result=op.kind==='append'&&(result.status==='committed'||result.status==='unknown')?{status:'unknown'}:denied();
      }catch{
        result=operationStarted&&op.kind==='append'?{status:'unknown'}:denied();
      }finally{
        for(const h of pins.reverse()){try{if(port.close(h)!==true)closeFailed=true;}catch{closeFailed=true;}}
      }
      if(closeFailed)return op.kind==='append'&&operationStarted?{status:'unknown'}:denied();
      if(!authorized())return op.kind==='append'&&(result.status==='committed'||result.status==='unknown')?{status:'unknown'}:denied();
      return result;
    });
  }catch{return denied();}
}
