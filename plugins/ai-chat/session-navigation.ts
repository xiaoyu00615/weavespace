import type {AiProfile} from '../../packages/contracts/ai-client.ts';
import {normalizeSessionTitle} from '../../packages/contracts/ai-session-title.ts';
export {normalizeSessionTitle};
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const ID=/^[a-zA-Z0-9._-]{1,128}$/;
const uuid=(v:unknown):v is string=>typeof v==='string'&&UUID.test(v);
const id=(v:unknown):v is string=>typeof v==='string'&&ID.test(v);
function exactIds(ids:readonly string[],limit:number,valid:(v:unknown)=>boolean):boolean{
 return Array.isArray(ids)&&ids.length<=limit&&Array.from(ids).every(valid)&&new Set(ids).size===ids.length;
}
const fold=(s:string)=>s.normalize('NFKC').toLowerCase();
function terms(query:string):readonly string[]|null{
 return typeof query==='string'&&query.length<=256&&Array.from(query).length<=128?fold(query).trim().split(/\s+/u).filter(Boolean):null;
}
function matches(q:readonly string[],fields:readonly string[]):boolean{
 const haystack=fold(fields.join(' '));return q.every(t=>haystack.includes(t));
}
export interface SessionNavigationRow {readonly sessionId:string;readonly label:string;readonly hint:string;readonly recent:boolean}
export function recentSessionIds(current:readonly string[],sessionId:string,allowed:readonly string[]):readonly string[]{
 if(!exactIds(allowed,256,uuid)||!Array.isArray(current)||current.length>256)return [];
 const set=new Set(allowed);
 return Object.freeze([...new Set([sessionId,...current].filter(v=>set.has(v)))].slice(0,32));
}
export function buildSessionNavigation(ids:readonly string[],titles:readonly {sessionId:string;title:string}[],recent:readonly string[],query=''):readonly SessionNavigationRow[]{
 const q=terms(query);if(!q||!exactIds(ids,256,uuid)||!Array.isArray(titles)||titles.length>256)return [];
 const allowed=new Set(ids),names=new Map<string,string>(),seen=new Set<string>();
 for(const t of titles){
  if(!t||!allowed.has(t.sessionId))continue;
  if(seen.has(t.sessionId)){names.delete(t.sessionId);continue;}
  seen.add(t.sessionId);
  const title=normalizeSessionTitle(t.title);if(title!==null&&title===t.title)names.set(t.sessionId,title);
 }
 const order=recentSessionIds(recent,'',ids),recentSet=new Set(order);
 return Object.freeze([...order,...ids.filter(x=>!recentSet.has(x))].map(sessionId=>Object.freeze({sessionId,label:names.get(sessionId)??'会话 · '+sessionId.slice(0,8),hint:sessionId,recent:recentSet.has(sessionId)})).filter(r=>matches(q,[r.label,r.hint])));
}
export function filterModelNavigation(profiles:readonly AiProfile[],query=''):readonly AiProfile[]{
 const q=terms(query);if(!q||!Array.isArray(profiles)||profiles.length>32)return [];
 const rows=Array.from(profiles);
 if(!rows.every(p=>p&&id(p.id)&&typeof p.label==='string'&&p.label.length<=256&&typeof p.model==='string'&&p.model.length<=512&&
  (p.providerId===undefined||id(p.providerId))&&(p.providerName===undefined||typeof p.providerName==='string'&&p.providerName.length<=256))||
  new Set(rows.map(p=>p.id)).size!==rows.length)return [];
 return Object.freeze(rows.filter(p=>matches(q,[p.label,p.model,p.providerName??'',p.providerId??'',p.id])).map(p=>Object.freeze({id:p.id,label:p.label,model:p.model,...(p.providerId===undefined?{}:{providerId:p.providerId}),...(p.providerName===undefined?{}:{providerName:p.providerName})})));
}
export function selectSessionModel(saved:string|undefined,available:readonly string[],defaultId?:string):string{
 if(!exactIds(available,32,id))return '';
 if(saved!==undefined)return available.includes(saved)?saved:'';
 return defaultId!==undefined&&available.includes(defaultId)?defaultId:available[0]??'';
}
