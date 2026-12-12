import type {AiConversation} from '../../packages/contracts/ai-client.ts';
import type {AiCatalogProfile,EndpointFormat} from '../../packages/contracts/ai-model-catalog.ts';

export type CatalogForm={id:string;label:string;model:string;address:string;format:EndpointFormat};
export type CatalogDraft={catalog:readonly AiCatalogProfile[];form:CatalogForm;dirty:boolean;staged:boolean;initialized?:boolean};
export const blankCatalogForm=():CatalogForm=>({id:'',label:'',model:'',address:'',format:'base'});
const emptyCatalog=():CatalogDraft=>({catalog:[],form:blankCatalogForm(),dirty:false,staged:false,initialized:false});
/** A draft represents a complete replacement; an unread empty list is not an empty catalog. */
export const catalogCanStage=(d:CatalogDraft)=>d.initialized===true&&d.dirty&&!d.form.id&&!d.form.label&&!d.form.model&&!d.form.address;
export const hasCatalogDraft=(d:CatalogDraft)=>d.dirty||Boolean(d.form.id||d.form.label||d.form.model||d.form.address);
const conversationKey=(r:AiConversation)=>JSON.stringify([r.projectId,r.projectDataId,r.sessionId]);

/** One instance per plugin registration, never persisted, never contains credentials. */
export function createAiWorkState(onGuardChange:(blocked:boolean)=>void=()=>{}){
 const messages=new Map<string,string>();
 const catalogs=new Map<string,CatalogDraft>();
 const listeners=new Set<()=>void>();
 let revision=0;
 let operation:object|null=null;
 const hasDrafts=()=>messages.size>0||[...catalogs.values()].some(hasCatalogDraft);
 const canDeactivate=()=>operation===null&&!hasDrafts();
 function changed(){
  revision++;
  onGuardChange(!canDeactivate());
  for(const listener of [...listeners])listener();
 }
 return {
  revision:()=>revision,
  subscribe(listener:()=>void){listeners.add(listener);return()=>{listeners.delete(listener);};},
  hasDrafts,canDeactivate,
  isBusy:()=>operation!==null,
  begin(){
   if(operation)return null;
   const ticket={};operation=ticket;changed();
   return()=>{if(operation===ticket){operation=null;changed();}};
  },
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
  catalog(projectId:string){return catalogs.get(projectId)??emptyCatalog();},
  setCatalog(projectId:string,value:CatalogDraft){catalogs.set(projectId,value);changed();},
  discardDrafts(){
   if(operation)return false;
   messages.clear();catalogs.clear();changed();return true;
  },
  resetClean(){
   if(!canDeactivate())return false;
   catalogs.clear();changed();return true;
  }
 };
}
export type AiWorkState=ReturnType<typeof createAiWorkState>;
