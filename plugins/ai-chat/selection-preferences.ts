/** Non-authoritative renderer preferences; never stores credentials or messages. */
export interface SelectionStorage {getItem(key:string):string|null;setItem(key:string,value:string):void}
type Selection={sessionId:string;profileId:string};
type Entry=Selection&{projectId:string;projectDataId:string|null};
const id=(s:unknown):s is string=>typeof s==='string'&&/^[a-zA-Z0-9._-]{1,128}$/.test(s);
const uuid=(s:unknown):s is string=>typeof s==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(s);
const validScope=(s:unknown):s is string=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const key=(scope:string)=>'ws:ai-chat:selection:v1:'+scope;
function validEntry(e:unknown):e is Entry{
 if(!e||typeof e!=='object'||Array.isArray(e)||Object.keys(e).length!==4)return false;
 const x=e as Entry;
 return typeof x.projectId==='string'&&x.projectId.length>0&&x.projectId.length<=128&&
 (x.projectDataId===null||uuid(x.projectDataId))&&(x.sessionId===''||uuid(x.sessionId))&&(x.profileId===''||id(x.profileId));
}
export function createAiSelectionPreferences(storage?:SelectionStorage){
 const read=(scope:string):Entry[]=>{
  if(!storage||!validScope(scope))return [];
  try{
   const raw=storage.getItem(key(scope));if(!raw||raw.length>65536)return [];
   const data:unknown=JSON.parse(raw);if(!Array.isArray(data)||data.length>128||!data.every(validEntry))return [];
   const seen=new Set<string>();
   for(const e of data){const k=JSON.stringify([e.projectId,e.projectDataId]);if(seen.has(k))return [];seen.add(k);}
   return data;
  }catch{return [];}
 };
 return {
  read(scope:string,projectId:string,projectDataId:string|null):Selection|undefined{
   const e=read(scope).find(x=>x.projectId===projectId&&x.projectDataId===projectDataId);
   return e?{sessionId:e.sessionId,profileId:e.profileId}:undefined;
  },
  write(scope:string,projectId:string,projectDataId:string|null,selection:Selection){
   const e={projectId,projectDataId,sessionId:selection.sessionId,profileId:selection.profileId};
   if(!storage||!validScope(scope)||!validEntry(e))return;
   try{const next=read(scope).filter(x=>x.projectId!==projectId||x.projectDataId!==projectDataId);next.push(e);storage.setItem(key(scope),JSON.stringify(next.slice(-128)));}catch{/* preferences cannot grant authority or block chat */}
  }
 };
}
