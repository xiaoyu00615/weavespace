/**
 * Internal trusted AI consumer. No file writes, HTTP routes or plugin-supplied
 * identity. Host must provide scoped journal leases and verified observations
 * under the existing admission (including structure capability when applicable).
 */
import {isEntryUnder,sameEntryPath,validateEntryPath,isReservedPath} from '../../../packages/storage/entry-name.ts';
import {resolveFileLineage,type FileEvidence,type FileLineage,type LineageEvent} from '../../../packages/storage/ai-file-lineage.ts';
import {beginLineageMutation,finishLineageMutation,readLineageJournal,type LineageJournalContext} from '../../../packages/storage/ai-lineage-journal.ts';
import {createFileMutationObserver,type FileMutationEvent,type FileMutationReceipt} from './file-mutation-observer.ts';
export interface LineageRef {
 readonly projectId:string;
 readonly projectDataId:string;
 readonly sessionId:string;
 readonly lineageId:string;
 readonly rootToken:string;
}
export interface LineageConsumerDeps {
 /** Complete authoritative registry for the affected source subtree, not a client list. */
 affected(event:FileMutationEvent):Promise<readonly LineageRef[]>;
 /** Reopen an owned pinned directory; no cached raw handles across mutations. */
 withJournal<T>(ref:LineageRef,op:'read'|'write',work:(context:LineageJournalContext)=>T):Promise<T>;
 /** Return null only for confirmed absence; throw on ambiguous/unavailable evidence. */
 observe(ref:LineageRef,path:string):Promise<FileEvidence|null>;
}
type Prepared={ref:LineageRef;binding:FileLineage;ticket:{index:number;intentDigest:string}};
const validPath=(p:string)=>validateEntryPath(p).ok&&!isReservedPath(p);
const sameScope=(r:LineageRef,b:FileLineage)=>r.projectDataId===b.projectDataId&&r.sessionId===b.sessionId&&r.lineageId===b.lineageId&&r.rootToken===b.rootToken;
function checkContext(r:LineageRef,c:LineageJournalContext){
 if(r.projectDataId!==c.projectDataId||r.sessionId!==c.sessionId||r.lineageId!==c.lineageId||r.rootToken!==c.rootToken)throw Error('journal scope mismatch');
}
function sameEvidence(a:FileEvidence,b:FileEvidence|null){
 return !!b&&sameEntryPath(a.path,b.path)&&a.identity===b.identity&&a.birthtimeNs===b.birthtimeNs;
}
function target(event:FileMutationEvent,b:FileLineage):string{
 if(!event.targetPath||!validPath(event.targetPath)||!isEntryUnder(b.file.path,event.path))throw Error('invalid move mapping');
 return sameEntryPath(b.file.path,event.path)?event.targetPath:event.targetPath+b.file.path.slice(event.path.length);
}
export function createAiLineageConsumer(deps:LineageConsumerDeps){
 const observer=createFileMutationObserver({
  async before(event){
   if(!validPath(event.path))throw Error('invalid mutation path');
   const refs=await deps.affected(event);
   if(refs.length>256)throw Error('affected lineage limit');
   const prepared:Prepared[]=[],seen=new Set<string>();
   for(const ref of refs){
    if(ref.projectId!==event.projectId||seen.has(ref.lineageId))throw Error('ambiguous affected scope');
    seen.add(ref.lineageId);
    const current=await deps.withJournal(ref,'read',c=>{checkContext(ref,c);return readLineageJournal(c);});
    if(current.status!=='ready'||!sameScope(ref,current.binding))throw Error('lineage unavailable');
    const binding=current.binding;
    // Registry must include all relevant bindings. Irrelevant records are not
    // mutated, and a detached record must never be silently reactivated.
    if(binding.state!=='active'||!isEntryUnder(binding.file.path,event.path))continue;
    if(event.kind!=='move'&&!sameEntryPath(binding.file.path,event.path))throw Error('unexpected descendant mutation');
    if(event.sourceIdentity&&sameEntryPath(binding.file.path,event.path)&&event.sourceIdentity!==binding.file.identity)throw Error('source identity mismatch');
    const live=await deps.observe(ref,binding.file.path);
    if(!sameEvidence(binding.file,live))throw Error('source evidence changed');
    const p=await deps.withJournal(ref,'write',c=>{
     checkContext(ref,c);return beginLineageMutation(c,event.kind,binding.revision,live!);
    });
    if(p.status!=='prepared')throw Error('intent not confirmed');
    prepared.push({ref,binding,ticket:p.ticket});
   }
   return prepared;
  },
  async after(event,opaque,receipt:FileMutationReceipt){
   const prepared=opaque as Prepared[];
   for(const {ref,binding,ticket} of prepared){
    const base={rootToken:binding.rootToken,expectedRevision:binding.revision,before:binding.file};
    let outcome:LineageEvent={...base,kind:event.kind,status:'unknown'};
    if(receipt.status==='rejected'){
     if(sameEvidence(binding.file,await deps.observe(ref,binding.file.path)))outcome={...base,kind:event.kind,status:'rejected'};
    }else if(receipt.status==='confirmed'){
     if(event.kind==='save'&&receipt.committedIdentity){
      const after=await deps.observe(ref,binding.file.path);
      if(after)outcome={...base,kind:'save',status:'committed',committedIdentity:receipt.committedIdentity,after};
     }else if(event.kind==='move'&&event.targetPath&&receipt.targetPath&&sameEntryPath(event.targetPath,receipt.targetPath)){
      const to=target(event,binding),after=await deps.observe(ref,to);
      if(after)outcome={...base,kind:'move',status:'confirmed',targetPath:to,after};
     }else if(event.kind==='detach'&&await deps.observe(ref,binding.file.path)===null){
      outcome={...base,kind:'detach',status:'confirmed'};
     }
    }
    const result=await deps.withJournal(ref,'write',c=>{checkContext(ref,c);return finishLineageMutation(c,ticket,outcome);});
    if(result.status!=='ready')throw Error('result not confirmed');
   }
  },
 });
 return Object.freeze({
  observer,
  async resolveContext(ref:LineageRef):Promise<{status:'ready';binding:FileLineage}|{status:'unavailable'}>{
   const unavailable={status:'unavailable'} as const;
   try{
    if(!observer.canUseContext())return unavailable;
    const first=await deps.withJournal(ref,'read',c=>{checkContext(ref,c);return readLineageJournal(c);});
    if(first.status!=='ready'||first.binding.state!=='active'||!sameScope(ref,first.binding))return unavailable;
    const evidence=await deps.observe(ref,first.binding.file.path);
    if(!evidence||resolveFileLineage(first.binding,ref,evidence).status!=='ready')return unavailable;
    const last=await deps.withJournal(ref,'read',c=>{checkContext(ref,c);return readLineageJournal(c);});
    if(last.status!=='ready'||JSON.stringify(last.binding)!==JSON.stringify(first.binding)||!observer.canUseContext())return unavailable;
    return {status:'ready',binding:last.binding};
   }catch{return unavailable;}
  },
 });
}
