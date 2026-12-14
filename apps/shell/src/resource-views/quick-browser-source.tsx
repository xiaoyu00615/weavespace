import type {QuickReadSource} from './quick-read-scheduler.ts';

/** No native path is exposed. Cancellation is settled only after FileReader loadend. */
export function sourceOfQuickBrowserFile(file:File):QuickReadSource{
 return {name:file.name,size:file.size,read:()=>file.arrayBuffer(),
  readWithSignal:signal=>new Promise<ArrayBuffer>((resolve,reject)=>{
   if(signal.aborted){reject(Error('Quick File read cancelled'));return;}
   const reader=new FileReader();
   let result:ArrayBuffer|null=null,failure:unknown=null;
   const abort=()=>{if(reader.readyState===FileReader.LOADING)reader.abort();};
   const cleanup=()=>signal.removeEventListener('abort',abort);
   reader.onload=()=>{if(reader.result instanceof ArrayBuffer)result=reader.result;else failure=Error('Quick File read failed');};
   reader.onerror=()=>{failure=reader.error??Error('Quick File read failed');};
   reader.onabort=()=>{failure=Error('Quick File read cancelled');};
   // FileReader dispatches abort/error/load before loadend. Keep the shared
   // scheduler slot until loadend so the next selection cannot overlap teardown.
   reader.onloadend=()=>{
    cleanup();
    if(signal.aborted||failure!==null||result===null)reject(failure??Error('Quick File read cancelled or failed'));
    else resolve(result);
   };
   signal.addEventListener('abort',abort,{once:true});
   try{reader.readAsArrayBuffer(file);}catch(error){cleanup();reject(error);}
  }),
 };
}
