import {createQuickFileController,EMPTY_QUICK_FILE_STATE,type QuickFile,type QuickFileState,type QuickFileSource,type QuickFileController} from '../state/quick-file.ts';
import {loadQuickComparison,type QuickInspect} from './quick-comparison-load.ts';
export type QuickComparisonState=QuickFileState&{readonly comparison?:readonly QuickFile[]};
export interface QuickComparisonController extends QuickFileController{
 getState():QuickComparisonState;
 compare(sources:readonly QuickFileSource[],inspect:QuickInspect):Promise<QuickComparisonState>;
}
export function createQuickComparisonController():QuickComparisonController{
 const single=createQuickFileController(),listeners=new Set<()=>void>();
 let batch:QuickComparisonState|null=null,epoch=0;
 const emit=()=>{for(const listener of listeners)listener();};
 const getState=()=>batch??single.getState();
 const set=(state:QuickComparisonState)=>{batch=state;emit();return state;};
 single.subscribe(()=>{if(!batch)emit();});
 return {
  getState,
  subscribe(listener){listeners.add(listener);return()=>{listeners.delete(listener);};},
  open(sources,options){epoch++;batch=null;return single.open(sources,options);},
  async compare(sources,inspect){
   const token=++epoch;
   set({...EMPTY_QUICK_FILE_STATE,status:'loading',pendingName:'独立图片对比'});
   single.remove();
   const result=await loadQuickComparison(sources,inspect,()=>epoch===token);
   if(epoch!==token)return getState();
   if(!result.ok)return set({...EMPTY_QUICK_FILE_STATE,status:'error',errorCode:'ERR_QUICKFILE_READ_FAILED',errorMessage:result.message});
   return set({...EMPTY_QUICK_FILE_STATE,status:'ready',active:true,file:result.files[0],comparison:result.files});
  },
  activate(){return batch?(batch.status==='ready'&&!batch.active?set({...batch,active:true}):batch):single.activate();},
  deactivate(){
   if(!batch)return single.deactivate();
   if(batch.status==='loading'){epoch++;return set(EMPTY_QUICK_FILE_STATE);}
   return batch.active?set({...batch,active:false}):batch;
  },
  remove(){epoch++;batch=null;return single.remove();},
 };
}
