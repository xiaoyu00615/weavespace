import {normalizeSessionTitle} from './ai-session-title.ts';
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
const digest=(v:unknown):v is string=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const exact=(v:unknown,keys:string[]):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
export type SessionTitleView={readonly sessionId:string;readonly status:'unconfirmed'}|{readonly sessionId:string;readonly status:'ready';readonly revision:number;readonly head:string|null;readonly title:string|null};
export interface SessionTitleEdit {readonly expectedRevision:number;readonly expectedHead:string|null;readonly mutationId:string;readonly title:string}
export type SessionTitleEditResult={readonly status:'committed'|'duplicate';readonly revision:number;readonly head:string;readonly title:string}|{readonly status:'conflict'|'unknown'|'unavailable'|'invalid'|'limit'|'busy'};
const rev=(v:unknown):v is number=>typeof v==='number'&&Number.isInteger(v)&&v>=0&&v<=64&&!Object.is(v,-0);
const title=(v:unknown):v is string=>typeof v==='string'&&normalizeSessionTitle(v)===v;
export function parseTitlePage(value:unknown,dataId:string,ids:readonly string[]):readonly SessionTitleView[]|null{
 if(!uuid(dataId)||ids.length<1||ids.length>8||!ids.every(uuid)||new Set(ids).size!==ids.length||!exact(value,['status','projectDataId','titles'])||value.status!=='ready'||value.projectDataId!==dataId||!Array.isArray(value.titles)||value.titles.length!==ids.length)return null;
 const rows:SessionTitleView[]=[];
 for(let i=0;i<ids.length;i++){
  const r=value.titles[i],sessionId=ids[i];
  if(exact(r,['sessionId','status'])&&r.sessionId===sessionId&&r.status==='unconfirmed'){rows.push({sessionId,status:'unconfirmed'});continue;}
  if(!exact(r,['sessionId','status','revision','head','title'])||r.sessionId!==sessionId||r.status!=='ready'||!rev(r.revision)||!(r.revision===0?r.head===null&&r.title===null:digest(r.head)&&title(r.title)))return null;
  rows.push({sessionId,status:'ready',revision:r.revision,head:r.head as string|null,title:r.title as string|null});
 }
 return Object.freeze(rows.map(r=>Object.freeze(r)));
}
export function parseTitleEdit(value:unknown,edit:SessionTitleEdit):SessionTitleEditResult|null{
 if(exact(value,['status','revision','head','title'])&&(value.status==='committed'||value.status==='duplicate')&&rev(value.revision)&&value.revision===edit.expectedRevision+1&&digest(value.head)&&title(value.title)&&value.title===edit.title)return {status:value.status,revision:value.revision,head:value.head,title:value.title};
 if(exact(value,['status'])&&(value.status==='conflict'||value.status==='unknown'||value.status==='unavailable'||value.status==='invalid'||value.status==='limit'||value.status==='busy'))return {status:value.status};
 return null;
}
