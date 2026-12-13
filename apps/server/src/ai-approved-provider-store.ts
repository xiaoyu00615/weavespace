/** Host-only V2 store. Requires the existing exclusive Host store ownership.
 * No renderer authority; caller must authorize exact catalog/credential operation.
 * Immutable generations are prepared before committing a single trusted vault receipt.
 */
import {createHash,randomUUID} from 'node:crypto';
import {resolve,join} from 'node:path';
import {realpathSync,lstatSync,openSync,readSync,writeFileSync,fsyncSync,closeSync,fstatSync} from 'node:fs';
import {parseAiProviderCatalogV2,planLegacyAiProviderCatalog,type AiProviderCatalogV2} from '../../../packages/contracts/ai-provider-catalog.ts';
import {parseAiCatalog,normalizeAiEndpoint} from '../../../packages/contracts/ai-model-catalog.ts';
import {providerCredentialTarget} from '../../../packages/ai/provider-model-config.ts';
import type {CredentialVault} from '../../../packages/ai/global-model-config.ts';
import {createApprovedCatalogStore} from './ai-approved-catalog.ts';
const MAX=65536;
const digest=(v:Buffer|string)=>createHash('sha256').update(v).digest('hex');
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
const secretOK=(v:unknown):v is string=>typeof v==='string'&&/^[\x21-\x7e]{1,2560}$/.test(v);
const fail=()=>Error('Approved provider catalog unavailable');
type Binding={readonly providerId:string;readonly generation:string};
type Envelope={readonly catalog:AiProviderCatalogV2;readonly bindings:readonly Binding[]};
type Snapshot=Envelope&{readonly revision:string};
export type ProviderKeyEdit={readonly providerId:string;readonly operation:'clear'}|{readonly providerId:string;readonly operation:'set';readonly secret:string};
export type ProviderSaveResult={readonly status:'ready';readonly revision:string}|{readonly status:'conflict'|'denied'|'invalid'|'unavailable'|'unknown'};
export function createApprovedProviderStore(storeDir:string,vault:CredentialVault){
 const root=realpathSync.native(resolve(storeDir));
 const rootStat=lstatSync(root,{bigint:true});
 if(!rootStat.isDirectory()||rootStat.isSymbolicLink())throw fail();
 const scope=process.platform==='win32'?root.toLowerCase():root;
 const receiptTarget=digest(JSON.stringify(['weavespace-approved-provider-v2',scope]));
 const path=(id:string)=>join(root,'ai-approved-provider-'+id+'.json');
 const target=(base:string,generation:string)=>digest(JSON.stringify(['weavespace-provider-key-generation-v2',base,generation]));
 function unchanged(){
  const s=lstatSync(root,{bigint:true});
  if(realpathSync.native(resolve(storeDir))!==root||!s.isDirectory()||s.isSymbolicLink()||s.dev!==rootStat.dev||s.ino!==rootStat.ino)throw fail();
 }
 function read(id:string){
  unchanged();
  const file=path(id),stat=lstatSync(file,{bigint:true});
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size>BigInt(MAX)||realpathSync.native(file)!==file)throw fail();
  const fd=openSync(file,'r');
  try{
   const opened=fstatSync(fd,{bigint:true});
   if(!opened.isFile()||opened.dev!==stat.dev||opened.ino!==stat.ino)throw fail();
   const buf=Buffer.alloc(MAX+1);let n=0;
   while(n<buf.length){const k=readSync(fd,buf,n,buf.length-n,null);if(!k)break;n+=k;}
   if(n>MAX)throw fail();
   return buf.subarray(0,n);
  }finally{closeSync(fd);}
 }
 function parseEnvelope(raw:unknown):Envelope{
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length!==2||!Object.hasOwn(raw,'catalog')||!Object.hasOwn(raw,'bindings'))throw fail();
  const obj=raw as {catalog:unknown;bindings:unknown};
  const catalog=parseAiProviderCatalogV2(obj.catalog);
  if(!Array.isArray(obj.bindings)||obj.bindings.length>catalog.providers.length)throw fail();
  const seen=new Set<string>();
  const bindings=obj.bindings.map(b=>{
   if(!b||typeof b!=='object'||Array.isArray(b)||Object.keys(b).length!==2||!Object.hasOwn(b,'providerId')||!Object.hasOwn(b,'generation')||
    typeof b.providerId!=='string'||!uuid(b.generation)||seen.has(b.providerId)||!catalog.providers.some(p=>p.id===b.providerId))throw fail();
   seen.add(b.providerId);return Object.freeze({providerId:b.providerId,generation:b.generation});
  });
  return Object.freeze({catalog,bindings:Object.freeze(bindings)});
 }
 function load():Snapshot|null{
  unchanged();
  const receipt=vault.read(receiptTarget);
  if(receipt===null)return null;
  if(typeof receipt!=='string'||receipt.length>256)throw fail();
  const parts=receipt.split(':');
  if(parts.length!==3||parts[0]!=='v2'||!uuid(parts[1])||!/^[a-f0-9]{64}$/.test(parts[2]))throw fail();
  const bytes=read(parts[1]);
  if(digest(bytes)!==parts[2])throw fail();
  const envelope=parseEnvelope(JSON.parse(bytes.toString('utf8')));
  return Object.freeze({...envelope,revision:receipt});
 }
 let busy=false;
 function save(raw:unknown,edits:readonly ProviderKeyEdit[],expectedRevision:string|null,permit:()=>boolean):ProviderSaveResult{
  const allowed=()=>{try{return permit()===true;}catch{return false;}};
  if(!allowed())return {status:'denied'};
  if(busy)return {status:'conflict'};
  busy=true;
  let attempted=false,receipt:string|undefined;
  try{
   let catalog:AiProviderCatalogV2;
   const changes=new Map<string,ProviderKeyEdit>();
   try{
    catalog=parseAiProviderCatalogV2(raw);
    if(!Array.isArray(edits)||edits.length>catalog.providers.length)return {status:'invalid'};
    for(const e of edits){
     if(!e||typeof e!=='object'||!catalog.providers.some(p=>p.id===e.providerId)||changes.has(e.providerId))return {status:'invalid'};
     if(e.operation==='set'){
      if(Object.keys(e).length!==3||!secretOK(e.secret))return {status:'invalid'};
     }else if(e.operation!=='clear'||Object.keys(e).length!==2)return {status:'invalid'};
     changes.set(e.providerId,e);
    }
   }catch{return {status:'invalid'};}
   const previous=load();
   if((previous?.revision??null)!==expectedRevision)return {status:'conflict'};
   const generation=randomUUID(),bindings:Binding[]=[];
   const writes:{target:string;secret:string}[]=[];
   for(const p of catalog.providers){
    const base=providerCredentialTarget(scope,p),edit=changes.get(p.id);
    if(edit?.operation==='set'){
     const key=target(base,generation);
     if(vault.read(key)!==null)throw fail();
     writes.push({target:key,secret:edit.secret});bindings.push({providerId:p.id,generation});
    }else if(!edit){
     const prior=previous?.catalog.providers.find(q=>q.id===p.id);
     const binding=previous?.bindings.find(b=>b.providerId===p.id);
     if(prior&&binding&&providerCredentialTarget(scope,prior)===base)bindings.push(binding);
    }
   }
   const envelope=parseEnvelope({catalog,bindings});
   const bytes=Buffer.from(JSON.stringify(envelope,null,2)+'\n','utf8');
   if(bytes.length>MAX)return {status:'invalid'};
   if(!allowed())return {status:'denied'};
   for(const w of writes){
    if(!allowed())return {status:'denied'};
    if(!vault.write(w.target,w.secret)||vault.read(w.target)!==w.secret)throw fail();
   }
   unchanged();
   const fd=openSync(path(generation),'wx',0o600);
   try{writeFileSync(fd,bytes);fsyncSync(fd);}finally{closeSync(fd);}
   if(!read(generation).equals(bytes))throw fail();
   if(!allowed())return {status:'denied'};
   if((load()?.revision??null)!==expectedRevision)return {status:'conflict'};
   receipt='v2:'+generation+':'+digest(bytes);
   attempted=true;
   // Vault may report false after writing. Only authenticated readback decides.
   try{vault.write(receiptTarget,receipt);}catch{/* resolve below */}
   const confirmed=load();
   if(confirmed?.revision===receipt)return {status:'ready',revision:receipt};
   if((confirmed?.revision??null)===expectedRevision)return {status:'unavailable'};
   return {status:'unknown'};
  }catch{return {status:attempted?'unknown':'unavailable'};}
  finally{busy=false;}
 }
 /** Trusted read-only snapshot adapter; no raw key returned to renderer. */
 function snapshot(){
  const s=load();
  if(!s)return null;
  const targets=new Map<string,string>();
  for(const p of s.catalog.providers){
   const binding=s.bindings.find(b=>b.providerId===p.id);
   if(binding){const base=providerCredentialTarget(scope,p);targets.set(base,target(base,binding.generation));}
  }
  const snapshotVault:CredentialVault=Object.freeze({
   read(base:string){unchanged();const key=targets.get(base);if(!key)return null;const value=vault.read(key);if(value!==null&&!secretOK(value))throw fail();return value;},
   write(){return false;},remove(){return false;}
  });
  return Object.freeze({catalog:s.catalog,revision:s.revision,storeScope:scope,vault:snapshotVault});
 }
 /** Only migrate an authenticated V1 receipt; preserve old keys and stable model IDs.
  * Caller must explicitly authorize migration; no fallback to unverified startup JSON.
  */
 function migrateLegacy(permit:()=>boolean):ProviderSaveResult{
  const allowed=()=>{try{return permit()===true;}catch{return false;}};
  if(!allowed())return {status:'denied'};
  try{
   if(load()!==null)return {status:'conflict'};
   const old=createApprovedCatalogStore(root,vault);
   if(old.inspect().state!=='verified')return {status:'unavailable'};
   const profiles=parseAiCatalog(old.load(null));
   const catalog=planLegacyAiProviderCatalog(profiles);
   const edits:ProviderKeyEdit[]=[];
   for(const p of profiles){
    if(!allowed())return {status:'denied'};
    const oldTarget=digest(JSON.stringify(['weavespace-ai-v1',p.id,p.endpoint]));
    const value=vault.read(oldTarget);
    if(value!==null){
     if(!secretOK(value))return {status:'unavailable'};
     const next=catalog.providers.find(q=>q.id===p.id);
     if(!next||normalizeAiEndpoint(next.baseUrl,'base')!==p.endpoint)return {status:'unavailable'};
     edits.push({providerId:p.id,operation:'set',secret:value});
    }
   }
   return save(catalog,edits,null,allowed);
  }catch{return {status:'unavailable'};}
 }
 return Object.freeze({snapshot,save,migrateLegacy,
  inspect(){try{const s=load();return s?{state:'verified' as const,providerCount:s.catalog.providers.length,modelCount:s.catalog.providers.reduce((n,p)=>n+p.models.length,0)}:{state:'absent' as const};}catch{return {state:'unavailable' as const};}}
 });
}
