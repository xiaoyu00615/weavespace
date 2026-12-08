/**
 * Generic internal Host extension seam. No plugin identity, file content,
 * credentials, provider capability or absolute path is passed to observers.
 * An installed trusted consumer MUST gate its file-derived context on
 * canUseContext(), and obtain its own scoped evidence before using it.
 * Observer failure never changes the original file operation result.
 */
export interface FileMutationEvent {
  readonly projectId:string;
  readonly kind:'save'|'move'|'detach';
  readonly path:string;
  readonly targetPath?:string;
  readonly sourceIdentity?:string;
}
export type FileMutationReceipt =
 | {readonly status:'confirmed';readonly committedIdentity?:string;readonly targetPath?:string}
 | {readonly status:'rejected'|'unknown'};
export interface FileMutationSink {
  /** Persist any required intent before returning. Throw on an uncertain intent. */
  before(event:FileMutationEvent):Promise<unknown>|unknown;
  /** Persist the outcome, with independent destination evidence if applicable. */
  after(event:FileMutationEvent,ticket:unknown,receipt:FileMutationReceipt):Promise<void>|void;
}
export interface FileMutationObserver {
  canUseContext():boolean;
  run<T>(event:FileMutationEvent,work:()=>Promise<T>,classify:(result:T)=>FileMutationReceipt):Promise<T>;
}
export function createFileMutationObserver(sink:FileMutationSink):FileMutationObserver{
  let healthy=true,active=0;
  return Object.freeze({
    canUseContext:()=>healthy&&active===0,
    async run<T>(event:FileMutationEvent,work:()=>Promise<T>,classify:(result:T)=>FileMutationReceipt):Promise<T>{
      active++;
      const stable=Object.freeze({...event});
      let ticket:unknown,prepared=false;
      try{
        if(healthy){
          try{ticket=await sink.before(stable);prepared=true;}
          catch{healthy=false;}
        }
        let result:T;
        try{result=await work();}
        catch(error){
          if(prepared){try{await sink.after(stable,ticket,{status:'unknown'});}catch{healthy=false;}}
          throw error;
        }
        if(prepared){
          try{await sink.after(stable,ticket,Object.freeze(classify(result)));}
          catch{healthy=false;}
        }
        return result;
      }finally{active--;}
    }
  });
}
export function observeFileMutation<T>(observer:FileMutationObserver|undefined,event:FileMutationEvent,work:()=>Promise<T>,classify:(result:T)=>FileMutationReceipt):Promise<T>{
  return observer?observer.run(event,work,classify):work();
}
