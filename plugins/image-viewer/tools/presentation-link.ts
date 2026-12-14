import {validPresentationEvent,type ImagePresentationEvent} from './presentation-model.ts';
type Listener=(event:ImagePresentationEvent)=>void;
/** Plugin-local opt-in bus. No retained events, no automatic catch-up, no host operations. */
export function createImagePresentationLink(){
 const members=new Map<object,Listener>();
 return Object.freeze({
  join(id:object,receive:Listener){
   members.set(id,receive);
   return ()=>{if(members.get(id)===receive)members.delete(id);};
  },
  publish(source:object,event:ImagePresentationEvent){
   if(!members.has(source)||!validPresentationEvent(event))return;
   const safe=event.kind==='zoom'?Object.freeze({...event}):Object.freeze({kind:'pan' as const,pan:Object.freeze({...event.pan})});
   for(const [id,receive] of [...members])if(id!==source&&members.get(id)===receive){try{receive(safe);}catch{/* one receiver cannot block others */}}
  },
 });
}
const scopes=new WeakMap<object,ReturnType<typeof createImagePresentationLink>>();
export function presentationLinkOf(scope:object){
 let link=scopes.get(scope);if(!link){link=createImagePresentationLink();scopes.set(scope,link);}return link;
}
