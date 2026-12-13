import type {SelectionStorage} from './selection-preferences.ts';
import {recentSessionIds} from './session-navigation.ts';
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
const scopeOk=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const modelOk=(v:unknown):v is string=>typeof v==='string'&&(v===''||/^[a-zA-Z0-9._-]{1,128}$/.test(v));
type Entry={projectId:string;projectDataId:string;sessionId:string;model?:string;visited:boolean};
const valid=(v:unknown):v is Entry=>{
 if(!v||typeof v!=='object'||Array.isArray(v))return false;
 const r=v as Entry;
 return Object.keys(r).every(k=>['projectId','projectDataId','sessionId','model','visited'].includes(k))&&typeof r.projectId==='string'&&r.projectId.length>0&&r.projectId.length<=128&&uuid(r.projectDataId)&&uuid(r.sessionId)&&typeof r.visited==='boolean'&&(r.model===undefined||modelOk(r.model));
};
export function createSessionPreferences(storage?:SelectionStorage){
 const cache=new Map<string,Entry[]>();
 const read=(scope:string|undefined)=>{
  const k=scopeOk(scope)?scope:'memory';
  if(cache.has(k))return cache.get(k)!;
  let rows:Entry[]=[];
  try{if(scopeOk(scope)&&storage){const raw=storage.getItem('ws:ai-chat:session:v2:'+scope);if(raw&&raw.length<=131072){const parsed=JSON.parse(raw);if(Array.isArray(parsed)&&parsed.length<=256&&parsed.every(valid)&&new Set(parsed.map(r=>JSON.stringify([r.projectId,r.projectDataId,r.sessionId]))).size===parsed.length)rows=parsed;}}}catch{}
  cache.set(k,rows);if(cache.size>8)cache.delete(cache.keys().next().value!);return rows;
 };
 const write=(scope:string|undefined,p:string,d:string,s:string,patch:{model?:string;visit?:true})=>{
  const rows=read(scope),same=(r:Entry)=>r.projectId===p&&r.projectDataId===d&&r.sessionId===s;
  const previous=rows.find(same),next:Entry={projectId:p,projectDataId:d,sessionId:s,visited:patch.visit===true||previous?.visited===true,...(previous?.model!==undefined?{model:previous.model}:{}),...(patch.model!==undefined?{model:patch.model}:{})};
  if(!valid(next))return;
  const updated=rows.filter(r=>!same(r));
  // Model changes do not change visit order.
  if(patch.visit||!previous)updated.push(next);else updated.splice(rows.indexOf(previous),0,next);
  const result=updated.slice(-256);
  cache.set(scopeOk(scope)?scope:'memory',result);
  try{if(scopeOk(scope))storage?.setItem('ws:ai-chat:session:v2:'+scope,JSON.stringify(result));}catch{}
 };
 return {
  model(scope:string|undefined,p:string,d:string,s:string){return read(scope).find(r=>r.projectId===p&&r.projectDataId===d&&r.sessionId===s)?.model;},
  setModel(scope:string|undefined,p:string,d:string,s:string,model:string){if(modelOk(model))write(scope,p,d,s,{model});},
  visit(scope:string|undefined,p:string,d:string,s:string,allowed:readonly string[]){if(allowed.includes(s))write(scope,p,d,s,{visit:true});},
  recent(scope:string|undefined,p:string,d:string,allowed:readonly string[]){return recentSessionIds(read(scope).filter(r=>r.projectId===p&&r.projectDataId===d&&r.visited).map(r=>r.sessionId).reverse(),'',allowed);}
 };
}
