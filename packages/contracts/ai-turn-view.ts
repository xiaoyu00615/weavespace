import {isAiImageMime,AI_IMAGE_INPUT_MAX_COUNT,AI_IMAGE_INPUT_MAX_BYTES,AI_IMAGE_INPUT_TOTAL_BYTES,type AiImageMime} from './ai-image-input.ts';
/** Bounded renderer-safe view. No native handles, digests, paths or credentials. */
export interface AiTurnModel {readonly profileId:string;readonly label:string;readonly wireModel:string}
export interface AiTurnMessage {
 readonly revision:number;readonly role:'user'|'assistant';readonly content:string;readonly chars:number;
 readonly metadataState:'recorded'|'missing'|'invalid'|'unavailable';
 readonly images?:readonly {readonly mimeType:AiImageMime;readonly bytes:number}[];
 readonly at?:string;readonly displayName?:string;readonly model?:AiTurnModel;readonly turnId?:string;
}
import {parseRunMetrics,type RunMetrics} from './ai-run-metrics.ts';
export type AiTurnMetricsState='recorded'|'missing'|'invalid'|'unavailable';
export interface AiConversationTurn {
 readonly turnId:string|null;readonly status:'completed'|'failed'|'cancelled'|'unconfirmed'|'unknown'|'legacy';
 readonly user?:AiTurnMessage;readonly assistant?:AiTurnMessage;readonly metrics?:RunMetrics;readonly metricsState?:AiTurnMetricsState;
}
export interface AiTurnHistory {readonly revision:number;readonly turns:readonly AiConversationTurn[]}
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const states=new Set(['recorded','missing','invalid','unavailable']);
const statuses=new Set(['completed','failed','cancelled','unconfirmed','unknown','legacy']);
const bad=():never=>{throw Error('Invalid conversation turn response');};
function obj(v:unknown):Record<string,unknown>{if(!v||typeof v!=='object'||Array.isArray(v))return bad();return v as Record<string,unknown>;}
function exact(v:Record<string,unknown>,keys:string[]){if(Object.keys(v).length!==keys.length||!keys.every(k=>Object.hasOwn(v,k)))bad();}
function unicode(s:string){for(let i=0;i<s.length;i++){const c=s.charCodeAt(i);if(c>=0xd800&&c<=0xdbff){const n=s.charCodeAt(++i);if(!(n>=0xdc00&&n<=0xdfff))return false;}else if(c>=0xdc00&&c<=0xdfff)return false;}return true;}
const text=(v:unknown,n:number):v is string=>typeof v==='string'&&v.length>0&&v.length<=n*2&&v.trim()===v&&Array.from(v).length<=n&&unicode(v)&&!/[\u0000-\u001f\u007f-\u009f]/.test(v);
const uuid=(v:unknown):v is string=>typeof v==='string'&&UUID.test(v);
const utc=(v:unknown):v is string=>typeof v==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString()===v;
function message(v:unknown,role:'user'|'assistant',revision:number,imageProtocol:boolean):AiTurnMessage{
 const r=obj(v),recorded=r.metadataState==='recorded';
 const hasImages=Object.hasOwn(r,'images');
 if(hasImages&&(!imageProtocol||role!=='user'))return bad();
 exact(r,['revision','role','content','chars','metadataState',...(hasImages?['images']:[]),...(recorded?['at','model','turnId',...(role==='user'?['displayName']:[])]:[])]);
 if(r.role!==role||r.revision!==revision||typeof r.content!=='string'||(!r.content&&!hasImages)||r.content.length>65536||!unicode(r.content)||new TextEncoder().encode(r.content).length>65536||r.chars!==Array.from(r.content).length||typeof r.metadataState!=='string'||!states.has(r.metadataState))return bad();
 let images:AiTurnMessage['images'];
 if(hasImages){
  if(!Array.isArray(r.images)||!r.images.length||r.images.length>AI_IMAGE_INPUT_MAX_COUNT)return bad();
  let total=0;
  images=Object.freeze(r.images.map(value=>{
   const image=obj(value);exact(image,['mimeType','bytes']);
   if(!isAiImageMime(image.mimeType)||typeof image.bytes!=='number'||!Number.isSafeInteger(image.bytes)||image.bytes<1||image.bytes>AI_IMAGE_INPUT_MAX_BYTES)return bad();
   total+=image.bytes;if(total>AI_IMAGE_INPUT_TOTAL_BYTES)return bad();
   return Object.freeze({mimeType:image.mimeType,bytes:image.bytes});
  }));
 }
 const base={revision,role,content:r.content,chars:r.chars as number,metadataState:r.metadataState as AiTurnMessage['metadataState'],...(images?{images}:{})};
 if(!recorded)return Object.freeze(base);
 const m=obj(r.model);exact(m,['profileId','label','wireModel']);
 if(typeof m.profileId!=='string'||!/^[a-zA-Z0-9._-]{1,128}$/.test(m.profileId)||!text(m.label,128)||!text(m.wireModel,256)||!utc(r.at)||!uuid(r.turnId)||role==='user'&&!text(r.displayName,64))return bad();
 return Object.freeze({...base,at:r.at,turnId:r.turnId,model:Object.freeze({profileId:m.profileId,label:m.label,wireModel:m.wireModel}),...(role==='user'?{displayName:r.displayName as string}:{})});
}
export function parseAiTurnHistory(value:unknown,imageProtocol=false):AiTurnHistory{
 const r=obj(value);exact(r,['revision','turns']);
 if(typeof r.revision!=='number'||!Number.isInteger(r.revision)||r.revision<0||r.revision>512||!Array.isArray(r.turns)||r.turns.length>512)return bad();
 let revision=0;const turns:AiConversationTurn[]=[];
 for(const raw of r.turns){
  const t=obj(raw);exact(t,['turnId','status',...(Object.hasOwn(t,'user')?['user']:[]),...(Object.hasOwn(t,'assistant')?['assistant']:[]),...(Object.hasOwn(t,'metrics')?['metrics']:[]),...(Object.hasOwn(t,'metricsState')?['metricsState']:[])]);
  if(!(t.turnId===null||uuid(t.turnId))||typeof t.status!=='string'||!statuses.has(t.status))return bad();
  const user=Object.hasOwn(t,'user')?message(t.user,'user',++revision,imageProtocol):undefined;
  const assistant=Object.hasOwn(t,'assistant')?message(t.assistant,'assistant',++revision,imageProtocol):undefined;
  if(!user&&!assistant||revision>512)return bad();
  if((user?.turnId??assistant?.turnId??null)!==t.turnId)return bad();
  const metrics=Object.hasOwn(t,'metrics')?parseRunMetrics(t.metrics):undefined;if(Object.hasOwn(t,'metrics')&&!metrics)return bad();
  const metricsState=Object.hasOwn(t,'metricsState')?t.metricsState:undefined;
  if(metricsState!==undefined&&(typeof metricsState!=='string'||!states.has(metricsState)))return bad();
  if(metrics&&metricsState!==undefined&&metricsState!=='recorded'||!metrics&&metricsState==='recorded')return bad();
  if(t.status==='completed'){
   if(!user||!assistant||!user.model||!assistant.model||user.turnId!==assistant.turnId||user.model.profileId!==assistant.model.profileId||user.model.label!==assistant.model.label||user.model.wireModel!==assistant.model.wireModel)return bad();
  }else if(user&&assistant)return bad();
  if(['failed','cancelled','unconfirmed'].includes(t.status)&&(!user||user.metadataState!=='recorded'))return bad();
  if(t.status==='legacy'&&(user??assistant)?.metadataState!=='missing')return bad();
  if(metrics&&t.status!=='completed'&&t.status!=='failed'&&t.status!=='cancelled'&&t.status!=='unconfirmed')return bad();
  turns.push(Object.freeze({turnId:t.turnId,status:t.status as AiConversationTurn['status'],...(user?{user}:{}),...(assistant?{assistant}:{}),...(metrics?{metrics}:{}),...(metricsState?{metricsState:metricsState as AiTurnMetricsState}:{})}));
 }
 if(revision!==r.revision)return bad();
 return Object.freeze({revision,turns:Object.freeze(turns)});
}
export function legacyAiTurnHistory(messages:readonly {role:'user'|'assistant';content:string}[]):AiTurnHistory{
 return parseAiTurnHistory({revision:messages.length,turns:messages.map((m,i)=>({turnId:null,status:'legacy',[m.role]:{revision:i+1,role:m.role,content:m.content,chars:Array.from(m.content).length,metadataState:'missing'}}))});
}
