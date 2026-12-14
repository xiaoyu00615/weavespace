import type {QuickFileSource} from '../state/quick-file.ts';

/** Real browser sources can cancel; older/test sources must settle before reuse. */
export type QuickReadSource=QuickFileSource&{readWithSignal?:(signal:AbortSignal)=>Promise<ArrayBuffer>};
export function bindQuickRead(sources:readonly QuickReadSource[],signal:AbortSignal):QuickFileSource[]{
 return sources.map(source=>({...source,read:()=>{
  if(signal.aborted)return Promise.reject(Error('Quick File read cancelled'));
  return source.readWithSignal?source.readWithSignal(signal):source.read();
 }}));
}
interface Task{run:(signal:AbortSignal)=>Promise<void>;resolve:()=>void;reject:(error:unknown)=>void}
/** One active selection (including its retained partial batch), one latest queued selection.
 * Abort is a request, never a reservation release. Superseded queued work never reads. */
export function createQuickReadScheduler(){
 let active:AbortController|null=null,queued:Task|null=null;
 function discardQueued(){const old=queued;queued=null;old?.resolve();}
 function drain(){
  if(active||!queued)return;
  const task=queued,token=new AbortController();queued=null;active=token;
  void (async()=>{
   try{await task.run(token.signal);task.resolve();}
   catch(error){task.reject(error);}
   finally{active=null;drain();}
  })();
 }
 return {
  schedule(run:Task['run']):Promise<void>{
   discardQueued();
   return new Promise<void>((resolve,reject)=>{
    queued={run,resolve,reject};active?.abort();drain();
   });
  },
  cancel(){discardQueued();active?.abort();},
 };
}
