import type {QuickReadSource} from './quick-read-scheduler.ts';

/** No native path is exposed. FileReader abort settles before the shared slot is released. */
export function sourceOfQuickBrowserFile(file:File):QuickReadSource{
 return {name:file.name,size:file.size,read:()=>file.arrayBuffer(),
  readWithSignal:signal=>new Promise<ArrayBuffer>((resolve,reject)=>{
   if(signal.aborted){reject(Error('Quick File read cancelled'));return;}
   const reader=new FileReader();
   const abort=()=>reader.abort();
   const cleanup=()=>signal.removeEventListener('abort',abort);
   const failed=()=>{cleanup();reject(Error('Quick File read cancelled or failed'));};
   reader.onload=()=>{cleanup();if(signal.aborted||!(reader.result instanceof ArrayBuffer))failed();else resolve(reader.result);};
   reader.onerror=failed;reader.onabort=failed;
   signal.addEventListener('abort',abort,{once:true});
   try{reader.readAsArrayBuffer(file);}catch(error){cleanup();reject(error);}
  }),
 };
}
