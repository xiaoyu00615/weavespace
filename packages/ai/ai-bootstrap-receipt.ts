/** Shared local bootstrap codec. Callers own admission; this is not an API or lock owner. */
import {createHash,randomUUID} from 'node:crypto';
import {openSync,closeSync,readSync,writeFileSync,fsyncSync,lstatSync,realpathSync} from 'node:fs';
import {join,resolve} from 'node:path';
const MAX=65536;
const hash=(bytes:string|Buffer)=>createHash('sha256').update(bytes).digest('hex');
const invalid=()=>Error('AI bootstrap receipt or configuration unavailable; use explicit AI initialization while Host is closed');

export interface AiBootstrapConfig {
 readonly version:1;
 readonly projects:readonly Readonly<{projectId:string;rootToken:string}>[];
 readonly catalog:readonly [];
}
export interface AiBootstrapVault {read(key:string):string|null;write(key:string,value:string):boolean}

export function validateBootstrap(raw:unknown):AiBootstrapConfig{
 if(!raw||typeof raw!=='object'||Array.isArray(raw)||Object.keys(raw).length!==3)throw invalid();
 const q=raw as Record<string,unknown>;
 if(q.version!==1||!Array.isArray(q.projects)||q.projects.length>128||!Array.isArray(q.catalog)||q.catalog.length!==0)throw invalid();
 const seen=new Set<string>();
 for(const p of q.projects){
  if(!p||typeof p!=='object'||Array.isArray(p)||Object.keys(p).length!==2||typeof p.projectId!=='string'||!p.projectId||p.projectId.length>128||seen.has(p.projectId)||typeof p.rootToken!=='string'||!/^\d+:\d+:\d+$/.test(p.rootToken))throw invalid();
  seen.add(p.projectId);
 }
 return raw as AiBootstrapConfig;
}

/** Stage writes an immutable file only. Publishing its receipt is a separate commit point. */
export function createAiBootstrapReceiptCodec(store:string,vault:AiBootstrapVault,kind:'development'|'release'='development'){
 if(kind!=='development'&&kind!=='release')throw invalid();
 const namespace=kind==='release'?'weavespace-release-ai-bootstrap-v1':'weavespace-dev-ai-bootstrap-v1';
 const root=realpathSync.native(resolve(store));
 if(!lstatSync(root).isDirectory())throw invalid();
 const target=hash(JSON.stringify([namespace,process.platform==='win32'?root.toLowerCase():root]));
 const checkRoot=()=>{if(realpathSync.native(resolve(store))!==root||!lstatSync(root).isDirectory())throw invalid();};
 function receipt(){
  const raw=vault.read(target);
  if(raw===null)return null;
  if(typeof raw!=='string'||raw.length>256)throw invalid();
  const m=/^v1:([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}):([0-9a-f]{64})$/.exec(raw);
  if(!m)throw invalid();
  return {raw,id:m[1],digest:m[2]};
 }
 const path=(id:string)=>join(root,(kind==='release'?'ai-release-bootstrap-':'ai-dev-bootstrap-')+id+'.json');
 function read(id:string){
  checkRoot();
  const file=path(id),s=lstatSync(file);
  if(!s.isFile()||s.isSymbolicLink()||s.size>MAX||realpathSync.native(file)!==file)throw invalid();
  const fd=openSync(file,'r');
  try{
   const buf=Buffer.alloc(MAX+1);let size=0;
   while(size<buf.length){const n=readSync(fd,buf,size,buf.length-size,null);if(!n)break;size+=n;}
   if(size>MAX)throw invalid();
   return buf.subarray(0,size);
  }finally{closeSync(fd);}
 }
 return {
  exists(){return receipt()!==null;},
  load(){
   const r=receipt();if(!r)throw invalid();
   const bytes=read(r.id);if(hash(bytes)!==r.digest)throw invalid();
   const raw=bytes.toString('utf8');
   try{return {raw,config:validateBootstrap(JSON.parse(raw)),revision:hash(r.raw)};}catch{throw invalid();}
  },
  stage(raw:unknown){
   checkRoot();
   const bytes=Buffer.from(JSON.stringify(validateBootstrap(raw),null,2)+'\n','utf8');
   if(bytes.length>MAX)throw invalid();
   const id=randomUUID(),fd=openSync(path(id),'wx',0o600);
   try{writeFileSync(fd,bytes);fsyncSync(fd);}finally{closeSync(fd);}
   if(!read(id).equals(bytes))throw invalid();
   const value='v1:'+id+':'+hash(bytes),revision=hash(value);
   return {revision,publish(){
    checkRoot();
    if(!vault.write(target,value)||vault.read(target)!==value)throw invalid();
   }};
  }
 };
}
