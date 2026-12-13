/** AI-only grant edit contract. No renderer-provided path, root identity or approval. */
export type AiProjectGrantEdit=Readonly<{
 expectedRevision:string;
 projectId:string;
 operation:'grant'|'revoke';
}>;
export type AiProjectGrantRow=Readonly<{
 projectId:string;
 name:string;
 state:'authorized'|'not-authorized'|'unavailable';
 canGrant:boolean;
 canRevoke:boolean;
}>;
export type AiProjectGrantView=Readonly<{revision:string;projects:readonly AiProjectGrantRow[]}>;
export type AiProjectGrantOutcome='committed'|'unchanged'|'conflict'|'invalid'|'denied'|'busy'|'unavailable'|'unknown';
export function parseAiProjectGrantEdit(raw:unknown):AiProjectGrantEdit|null{
 try{
  if(!raw||typeof raw!=='object'||Array.isArray(raw)||![Object.prototype,null].includes(Object.getPrototypeOf(raw))||Reflect.ownKeys(raw).length!==3)return null;
  const values:Record<string,unknown>=Object.create(null);
  for(const key of ['expectedRevision','projectId','operation']){
   const d=Object.getOwnPropertyDescriptor(raw,key);
   if(!d||!d.enumerable||!('value' in d))return null;
   values[key]=d.value;
  }
  const {expectedRevision,projectId,operation}=values;
  if(typeof expectedRevision!=='string'||!/^[a-f0-9]{64}$/.test(expectedRevision)||
     typeof projectId!=='string'||!projectId||projectId.length>128||/[\u0000-\u001f\u007f]/.test(projectId)||
     operation!=='grant'&&operation!=='revoke')return null;
  return Object.freeze({expectedRevision,projectId,operation});
 }catch{return null;}
}
