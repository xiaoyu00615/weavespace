import {createSessionPreferences} from './session-preferences.ts';
import {createAiSelectionPreferences,type SelectionStorage} from './selection-preferences.ts';
import type {AiProviderCatalogV2} from '../../packages/contracts/ai-provider-catalog.ts';
import {AI_IMAGE_INPUT_MAX_COUNT,AI_IMAGE_INPUT_MAX_BYTES,AI_IMAGE_INPUT_TOTAL_BYTES,type AiImageWire} from '../../packages/contracts/ai-image-input.ts';
import type {AiConversation} from '../../packages/contracts/ai-client.ts';
import type {AiCatalogProfile,EndpointFormat} from '../../packages/contracts/ai-model-catalog.ts';

export type ProviderDraft={catalog:AiProviderCatalogV2;dirty:boolean;initialized:boolean;revision:string|null};
const emptyProviderDraft=():ProviderDraft=>({catalog:{version:2,providers:[]},dirty:false,initialized:false,revision:null});
export type CatalogForm={id:string;label:string;model:string;address:string;format:EndpointFormat};
export type CatalogDraft={catalog:readonly AiCatalogProfile[];form:CatalogForm;dirty:boolean;staged:boolean;initialized?:boolean;baselineRevision?:string};
export const blankCatalogForm=():CatalogForm=>({id:'',label:'',model:'',address:'',format:'base'});
const emptyCatalog=():CatalogDraft=>({catalog:[],form:blankCatalogForm(),dirty:false,staged:false,initialized:false});
/** A draft represents a complete replacement; an unread empty list is not an empty catalog. */
export const catalogCanStage=(d:CatalogDraft)=>d.initialized===true&&d.dirty&&!d.form.id&&!d.form.label&&!d.form.model&&!d.form.address;
export const hasCatalogDraft=(d:CatalogDraft)=>d.dirty||Boolean(d.form.id||d.form.label||d.form.model||d.form.address);
const conversationKey=(r:AiConversation)=>JSON.stringify([r.projectId,r.projectDataId,r.sessionId]);

/** Drafts remain in memory; only nonsecret scoped selection hints may be persisted. */
export function createAiWorkState(onGuardChange:(blocked:boolean)=>void=()=>{},storage?:SelectionStorage){
 const preferences=createAiSelectionPreferences(storage);
 const sessionPreferences=createSessionPreferences(storage);
 const messages=new Map<string,string>();
 const images=new Map<string,readonly AiImageWire[]>();
 const emptyImages:readonly AiImageWire[]=Object.freeze([]);
 const bytes=(parts:readonly AiImageWire[])=>parts.reduce((n,p)=>n+p.base64.length/4*3-(p.base64.endsWith('==')?2:p.base64.endsWith('=')?1:0),0);
 const catalogs=new Map<string,CatalogDraft>();
 let providerDraft=emptyProviderDraft();
 let transientKeyDraft=false;
 // Renderer-only selection hints, never credentials or message contents.
 const selections=new Map<string,{sessionId:string;profileId:string}>();
 const listeners=new Set<()=>void>();
 let revision=0;
 let modelRevision=0;
 let catalogReset=0;
 let chatProject='';
 let operation:object|null=null;
 const hasDrafts=()=>messages.size>0||images.size>0||[...catalogs.values()].some(hasCatalogDraft)||providerDraft.dirty||transientKeyDraft;
 const canDeactivate=()=>operation===null&&!hasDrafts();
 function changed(){
  revision++;
  onGuardChange(!canDeactivate());
  for(const listener of [...listeners])listener();
 }
 return {
  sessionPreferences,
  revision:()=>revision,
  modelRevision:()=>modelRevision,
  notifyModelsChanged(){modelRevision++;changed();},
  catalogResetRevision:()=>catalogReset,
  preferredChatProject:()=>chatProject,
  rememberChatProject(project:string){chatProject=project;},
  subscribe(listener:()=>void){listeners.add(listener);return()=>{listeners.delete(listener);};},
  hasDrafts,canDeactivate,
  isBusy:()=>operation!==null,
  begin(){
   if(operation)return null;
   const ticket={};operation=ticket;changed();
   return()=>{if(operation===ticket){operation=null;changed();}};
  },
  imageDraft(ref:AiConversation){return images.get(conversationKey(ref))??emptyImages;},
  setImageDraft(ref:AiConversation,parts:readonly AiImageWire[]){
   const key=conversationKey(ref),size=bytes(parts);
   if(parts.length>AI_IMAGE_INPUT_MAX_COUNT||parts.some(p=>bytes([p])<1||bytes([p])>AI_IMAGE_INPUT_MAX_BYTES)||size>AI_IMAGE_INPUT_TOTAL_BYTES||size+[...images].filter(([k])=>k!==key).reduce((n,[,v])=>n+bytes(v),0)>32*1024*1024)return false;
   if(parts.length)images.set(key,Object.freeze(parts.map(p=>Object.freeze({...p}))));else images.delete(key);
   changed();return true;
  },
  commitImages(ref:AiConversation,original:readonly AiImageWire[]){const key=conversationKey(ref);if(images.get(key)===original){images.delete(key);changed();}},
  message(ref:AiConversation){return messages.get(conversationKey(ref))??'';},
  setMessage(ref:AiConversation,value:string){
   const key=conversationKey(ref);
   if(value)messages.set(key,value);else messages.delete(key);
   changed();
  },
  commitMessage(ref:AiConversation,original:string){
   const key=conversationKey(ref);
   if(messages.get(key)===original){messages.delete(key);changed();}
  },
  selection(projectId:string,projectDataId:string|null,sessionIds:readonly string[],profileIds:readonly string[],scope?:string){
   const saved=selections.get(JSON.stringify([scope??null,projectId,projectDataId]))??(scope?preferences.read(scope,projectId,projectDataId):undefined);
   return {sessionId:saved&&sessionIds.includes(saved.sessionId)?saved.sessionId:sessionIds[0]??'',
    profileId:saved?(profileIds.includes(saved.profileId)?saved.profileId:''):profileIds[0]??''};
  },
  rememberSelection(projectId:string,projectDataId:string|null,sessionId:string,profileId:string,scope?:string){
   if(!projectId||(!projectDataId&&!scope))return;
   const key=JSON.stringify([scope??null,projectId,projectDataId]);
   if(scope)preferences.write(scope,projectId,projectDataId,{sessionId,profileId});
   selections.delete(key);selections.set(key,{sessionId,profileId});
   if(selections.size>128)selections.delete(selections.keys().next().value!);
  },
  providerDraft:()=>providerDraft,
  setProviderDraft(value:ProviderDraft){providerDraft=value;changed();},
  setTransientKeyDraft(value:boolean){if(value!==transientKeyDraft){transientKeyDraft=value;changed();}},
  catalog(projectId:string){return catalogs.get(projectId)??emptyCatalog();},
  setCatalog(projectId:string,value:CatalogDraft){catalogs.set(projectId,value);changed();},
  discardDrafts(){
   if(operation)return false;
   messages.clear();images.clear();catalogs.clear();providerDraft=emptyProviderDraft();transientKeyDraft=false;catalogReset++;changed();return true;
  },
  resetClean(){
   if(!canDeactivate())return false;
   catalogs.clear();providerDraft=emptyProviderDraft();transientKeyDraft=false;catalogReset++;chatProject='';changed();return true;
  }
 };
}
export type AiWorkState=ReturnType<typeof createAiWorkState>;
