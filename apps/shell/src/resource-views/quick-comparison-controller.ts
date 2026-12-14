import {createQuickFileController,EMPTY_QUICK_FILE_STATE,type QuickFile,type QuickFileState,type QuickFileController} from '../state/quick-file.ts';
import {loadQuickComparison,type QuickInspect} from './quick-comparison-load.ts';
import {bindQuickRead,createQuickReadScheduler,type QuickReadSource} from './quick-read-scheduler.ts';
export type QuickComparisonState=QuickFileState&{readonly comparison?:readonly QuickFile[]};
export interface QuickComparisonController extends QuickFileController{
 getState():QuickComparisonState;
 compare(sources:readonly QuickReadSource[],inspect:QuickInspect):Promise<QuickComparisonState>;
}
export function createQuickComparisonController():QuickComparisonController{
 const single=createQuickFileController(),listeners=new Set<()=>void>(),scheduler=createQuickReadScheduler();
 let batch:QuickComparisonState|null=null,epoch=0,pendingSingle=false;
 const emit=()=>{for(const listener of listeners)listener();};
 const getState=()=>batch??single.getState();
 const set=(state:QuickComparisonState)=>{batch=state;emit();return state;};
 const begin=(name:string|null,isSingle:boolean)=>{
  const token=++epoch;pendingSingle=isSingle;
  set({...EMPTY_QUICK_FILE_STATE,status:'loading',pendingName:name});
  single.remove();return token;
 };
 single.subscribe(()=>{if(!batch)emit();});
 return {
  getState,
  subscribe(listener){listeners.add(listener);return()=>{listeners.delete(listener);};},
  async open(sources,options){
   const token=begin(sources.length===1?sources[0].name:null,true);
   await scheduler.schedule(async signal=>{
    if(epoch!==token||signal.aborted)return;
    pendingSingle=false;batch=null;await single.open(bindQuickRead(sources,signal),options);
   });
   return getState();
  },
  async compare(sources,inspect){
   const token=begin('独立图片对比',false);
   await scheduler.schedule(async signal=>{
    if(epoch!==token||signal.aborted)return;
    const result=await loadQuickComparison(bindQuickRead(sources,signal),inspect,()=>epoch===token&&!signal.aborted);
    if(epoch!==token||signal.aborted)return;
    if(!result.ok){set({...EMPTY_QUICK_FILE_STATE,status:'error',errorCode:'ERR_QUICKFILE_READ_FAILED',errorMessage:result.message});return;}
    set({...EMPTY_QUICK_FILE_STATE,status:'ready',active:true,file:result.files[0],comparison:result.files});
   });
   return getState();
  },
  activate(){return batch?(batch.status==='ready'&&!batch.active?set({...batch,active:true}):batch):single.activate();},
  deactivate(){
   if(!batch)return single.deactivate();
   if(batch.status==='loading'&&!pendingSingle){epoch++;scheduler.cancel();return set(EMPTY_QUICK_FILE_STATE);}
   return batch.active?set({...batch,active:false}):batch;
  },
  remove(){epoch++;pendingSingle=false;batch=null;const state=single.remove();scheduler.cancel();return state;},
 };
}
