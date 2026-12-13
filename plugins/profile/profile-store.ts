import type { LocalProfile, LocalProfileStore } from '../../packages/contracts/types.ts';

export interface ProfileStorage { getItem(key:string):string|null; setItem(key:string,value:string):void }
export const PROFILE_STORAGE_KEY='ws:preferences:v1:local-profile';
const empty=():LocalProfile=>({displayName:'',bio:''});
function normalize(value:unknown):LocalProfile|null{
 if(!value||typeof value!=='object'||Array.isArray(value))return null;
 const record=value as Record<string,unknown>;
 if(typeof record.displayName!=='string'||typeof record.bio!=='string')return null;
 const displayName=record.displayName.trim(),bio=record.bio.trim();
 if(Array.from(displayName).length>64||Array.from(bio).length>180||/[\u0000-\u001f\u007f]/.test(displayName)||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(bio))return null;
 return {displayName,bio};
}
export function createProfileStore(storage:ProfileStorage|null):LocalProfileStore{
 function read():LocalProfile{
  try{
   const raw=storage?.getItem(PROFILE_STORAGE_KEY);
   if(!raw||raw.length>4096)return empty();
   const record:unknown=JSON.parse(raw);
   if(!record||typeof record!=='object'||Array.isArray(record))return empty();
   const row=record as Record<string,unknown>;
   if(Object.keys(row).length!==3||row.version!==1)return empty();
   return normalize(row)??empty();
  }catch{return empty();}
 }
 return {
  read,
  effectiveDisplayName(){return read().displayName||'你';},
  save(value){
   const next=normalize(value);
   if(!storage||!next)return false;
   try{storage.setItem(PROFILE_STORAGE_KEY,JSON.stringify({version:1,...next}));return true;}catch{return false;}
  },
 };
}
