/** Pure, renderer-safe catalog metadata contract. No credentials or network access. */
export interface AiCatalogProfile {
 readonly id:string;
 readonly label:string;
 readonly model:string;
 readonly endpoint:string;
}
export type EndpointFormat='base'|'full';
export function normalizeAiEndpoint(raw:string,format:EndpointFormat='full'):string {
 if(typeof raw!=='string'||raw.length>2048||/[\u0000-\u0020\u007f\\]/.test(raw))throw Error('Invalid HTTPS endpoint');
 if(!/^https:\/\/[^/?#]+/i.test(raw)||/^https:\/\/[^/?#]*@/i.test(raw))throw Error('Invalid HTTPS endpoint');
 let u:URL;
 try{u=new URL(raw);}catch{throw Error('Invalid HTTPS endpoint');}
 if(u.protocol!=='https:'||u.username||u.password||u.search||u.hash||raw.includes('?')||raw.includes('#'))throw Error('Invalid HTTPS endpoint');
 if(format==='base'){
  const path=u.pathname.replace(/\/+$/,'');
  u.pathname=path.endsWith('/chat/completions')?path:path+'/chat/completions';
 }else if(format!=='full')throw Error('Invalid endpoint format');
 if(!u.pathname.endsWith('/chat/completions')||u.href.length>2048)throw Error('Invalid Chat Completions endpoint');
 return u.href;
}
/** Startup permits zero profiles; export builder may impose a nonempty requirement. */
export function parseAiCatalog(raw:unknown):readonly AiCatalogProfile[]{
 if(!Array.isArray(raw)||raw.length>32)throw Error('Invalid model catalog');
 const seen=new Set<string>();
 return Object.freeze(raw.map(v=>{
  if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).length!==4||
     !['id','label','model','endpoint'].every(k=>Object.hasOwn(v,k)))throw Error('Invalid model profile');
  const p=v as AiCatalogProfile;
  if(typeof p.id!=='string'||!/^[a-zA-Z0-9._-]{1,128}$/.test(p.id)||seen.has(p.id)||
     typeof p.label!=='string'||!p.label.trim()||p.label.length>128||
     typeof p.model!=='string'||!p.model.trim()||p.model.length>256||
     typeof p.endpoint!=='string')throw Error('Invalid model profile');
  seen.add(p.id);
  return Object.freeze({id:p.id,label:p.label,model:p.model,endpoint:normalizeAiEndpoint(p.endpoint)});
 }));
}
