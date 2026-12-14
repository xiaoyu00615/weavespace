import { BINARY_PREVIEW_MAX_BYTES } from '../../../../packages/contracts/readonly-preview.ts';
export interface ProjectPreviewTarget {
  projectId: string;
  workspaceKey: string;
  path: string;
  anchor: string;
  extension: string;
}
export type ProjectPreviewState = null | {target:ProjectPreviewTarget;status:'loading'|'ready'|'error';bytes?:Uint8Array;message?:string};
type ReadPreview=(target:ProjectPreviewTarget,signal:AbortSignal,allowed:()=>boolean)=>Promise<Uint8Array>;
export function createProjectPreviewController(read:ReadPreview,admitted:(target:ProjectPreviewTarget)=>boolean) {
  let state:ProjectPreviewState=null;
  let request:AbortController|null=null;
  const listeners=new Set<()=>void>();
  const publish=(next:ProjectPreviewState)=>{state=next;for(const listener of listeners)listener();};
  const close=()=>{request?.abort();request=null;if(state)publish(null);};
  return {
    getState:()=>state,
    subscribe(listener:()=>void){listeners.add(listener);return()=>{listeners.delete(listener);};},
    close,
    invalidate(){if(state&&!admitted(state.target))close();},
    async open(input:ProjectPreviewTarget){
      close();
      const target={...input};
      if(!admitted(target))return;
      const operation=new AbortController();
      request=operation;
      const allowed=()=>request===operation&&!operation.signal.aborted&&admitted(target);
      publish({target,status:'loading'});
      try{
        const bytes=await read(target,operation.signal,allowed);
        if(!allowed()){if(request===operation)close();return;}
        if(!bytes.byteLength||bytes.byteLength>BINARY_PREVIEW_MAX_BYTES)throw Error('无效的预览内容');
        publish({target,status:'ready',bytes});
      }catch(err){
        if(!allowed()){if(request===operation)close();return;}
        publish({target,status:'error',message:err instanceof Error?err.message:'图片读取失败'});
      }finally{
        if(request===operation)request=null;
      }
    },
  };
}
export async function fetchProjectPreview(target:ProjectPreviewTarget,signal:AbortSignal,allowed:()=>boolean,maxBytes=BINARY_PREVIEW_MAX_BYTES):Promise<Uint8Array>{
  if(!allowed()||!Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>BINARY_PREVIEW_MAX_BYTES)throw Error('读取已取消');
  const bounded=AbortSignal.any([signal,AbortSignal.timeout(15000)]);
  const tokenRes=await fetch('/api/session-token',{credentials:'same-origin',signal:bounded,cache:'no-store'});
  if(!tokenRes.ok)throw Error('无法获取本机读取凭据');
  const raw:unknown=await tokenRes.json();
  const token=typeof raw==='object'&&raw!==null&&'token' in raw?raw.token:undefined;
  if(typeof token!=='string'||!token||!allowed())throw Error('读取已取消');
  const {projectId,path,anchor,workspaceKey}=target;
  const response=await fetch('/api/readonly-preview',{method:'POST',credentials:'same-origin',signal:bounded,cache:'no-store',
    headers:{'content-type':'application/json','x-ws-token':token},body:JSON.stringify({projectId,path,anchor,workspaceKey})});
  if(!response.ok){
    await response.body?.cancel().catch(()=>undefined);
    const code=response.status;
    throw Error(code===413?'图片超过 16 MiB 预览上限':code===409?'文件已变化，请刷新项目树':code===403?'图片读取未获授权':'无法读取项目图片（'+code+'）');
  }
  if(response.headers.get('content-type')!=='application/octet-stream'||!response.body){await response.body?.cancel().catch(()=>undefined);throw Error('Host 返回无效的预览内容');}
  const length=Number(response.headers.get('content-length'));
  if(!allowed()||!Number.isSafeInteger(length)||length<1||length>maxBytes){await response.body.cancel().catch(()=>undefined);throw Error('无效的预览大小');}
  const reader=response.body.getReader();
  const bytes=new Uint8Array(length);let offset=0;
  try{
    while(true){
      if(!allowed())throw Error('读取已取消');
      const chunk=await reader.read();if(!allowed())throw Error('读取已取消');if(chunk.done)break;
      if(offset+chunk.value.length>length)throw Error('预览内容超过声明大小');
      bytes.set(chunk.value,offset);offset+=chunk.value.length;
    }
    if(offset!==length||!allowed())throw Error('预览读取未完成');
    return bytes;
  }finally{await reader.cancel().catch(()=>undefined);reader.releaseLock();}
}
