/** Trusted Host config only: endpoint cannot be supplied by chat messages or plugins. */
import {ModelServiceError,type ModelAdapter} from './model-service.ts';
import type {AiProviderProtocolCode} from '../contracts/ai-provider-settings.ts';
/** Safe parser rule identifier, never upstream JSON or field values. */
export class ChatProtocolError extends ModelServiceError {
 readonly protocolCode:AiProviderProtocolCode;
 constructor(protocolCode:AiProviderProtocolCode){super('protocol');this.protocolCode=protocolCode;}
}
const MAX_WIRE=2*1024*1024,MAX_FRAME=128*1024;
export function createChatCompletionsAdapter(endpoint:string,fetcher:typeof fetch=fetch):ModelAdapter{
 let url:URL;
 try{url=new URL(endpoint);}catch{throw new ModelServiceError('configuration');}
 if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash||
    !url.pathname.endsWith('/chat/completions'))throw new ModelServiceError('configuration');
 const fixed=url.href;
 return Object.freeze({
  async *stream(input:Parameters<ModelAdapter['stream']>[0]){
   let response:Response;
   try{
    response=await fetcher(fixed,{
     method:'POST',redirect:'error',signal:input.signal,
     headers:{'Authorization':'Bearer '+input.credential,'Content-Type':'application/json','Accept':'text/event-stream'},
     body:JSON.stringify({model:input.model,messages:input.messages,stream:true,n:1}),
    });
   }catch{throw new ModelServiceError(input.signal.aborted?'cancelled':'network');}
   if(!response.ok||!response.body||!response.headers.get('content-type')?.toLowerCase().startsWith('text/event-stream')){
    try{await response.body?.cancel();}catch{/* never expose remote error body */}
    if(!response.ok)throw new ModelServiceError('provider');
    throw new ChatProtocolError(!response.body?'SSE_NO_BODY':'SSE_CONTENT_TYPE');
   }
   const reader=response.body.getReader();
   const decoder=new TextDecoder('utf-8',{fatal:true});
   let total=0,buffer='',data:string[]=[],frameBytes=0,finished=false,done=false;
   function parseFrame(raw:string):string|null{
    if(raw==='[DONE]'){
     if(!finished)throw new ChatProtocolError('SSE_DONE_BEFORE_STOP');
     done=true;return null;
    }
    if(finished)throw new ChatProtocolError('SSE_FRAME_AFTER_STOP');
    let parsed:unknown;
    try{parsed=JSON.parse(raw);}catch{throw new ChatProtocolError('SSE_INVALID_JSON');}
    if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw new ChatProtocolError('SSE_INVALID_FRAME');
    const frame=parsed as {error?:unknown;choices?:unknown};
    if(frame.error)throw new ChatProtocolError('SSE_REMOTE_ERROR');
    if(!Array.isArray(frame.choices)||frame.choices.length!==1)throw new ChatProtocolError('SSE_CHOICES');
    const choice=frame.choices[0] as {index?:unknown;delta?:unknown;finish_reason?:unknown};
    if(!choice||choice.index!==0||!choice.delta||typeof choice.delta!=='object'||Array.isArray(choice.delta))throw new ChatProtocolError('SSE_DELTA_SHAPE');
    const delta=choice.delta as Record<string,unknown>;
    if(Object.keys(delta).some(k=>k!=='role'&&k!=='content'&&k!=='reasoning_content'&&k!=='reasoning'))throw new ChatProtocolError('SSE_DELTA_FIELDS');
    if(
       (delta.reasoning_content!==undefined&&delta.reasoning_content!==null&&typeof delta.reasoning_content!=='string')||
       (delta.reasoning!==undefined&&delta.reasoning!==null&&typeof delta.reasoning!=='string')||
       (delta.role!==undefined&&delta.role!=='assistant')||
       (delta.content!==undefined&&delta.content!==null&&typeof delta.content!=='string'))throw new ChatProtocolError('SSE_DELTA_VALUE');
    if(choice.finish_reason==='length')throw new ModelServiceError('limit');
    if(choice.finish_reason==='stop')finished=true;
    else if(choice.finish_reason!==null&&choice.finish_reason!==undefined)throw new ChatProtocolError('SSE_FINISH_REASON');
    // Reasoning extensions are bounded by the existing wire/frame caps and discarded.
    // Only visible answer text is emitted; tool calls and unknown delta fields remain rejected.
    return typeof delta.content==='string'?delta.content:null;
   }
   try{
    while(!done){
     if(input.signal.aborted)throw new ModelServiceError('cancelled');
     const part=await reader.read();
     if(part.done){buffer+=decoder.decode();break;}
     total+=part.value.byteLength;
     if(total>MAX_WIRE)throw new ModelServiceError('limit');
     buffer+=decoder.decode(part.value,{stream:true});
     let newline:number;
     while((newline=buffer.indexOf('\n'))>=0){
      let line=buffer.slice(0,newline);buffer=buffer.slice(newline+1);
      if(line.endsWith('\r'))line=line.slice(0,-1);
      if(line===''){
       if(data.length){const text=parseFrame(data.join('\n'));data=[];frameBytes=0;if(text)yield text;if(done)break;}
      }else if(line.startsWith('data:')){
       const value=line.slice(5).replace(/^ /,'');
       frameBytes+=Buffer.byteLength(value)+1;
       if(frameBytes>MAX_FRAME)throw new ModelServiceError('limit');
       data.push(value);
      }else if(!line.startsWith(':')&&!line.startsWith('event:')&&!line.startsWith('id:')&&!line.startsWith('retry:')){
       throw new ChatProtocolError('SSE_INVALID_LINE');
      }
     }
     if(buffer.length>MAX_FRAME)throw new ModelServiceError('limit');
    }
    if(!done)throw new ChatProtocolError('SSE_MISSING_DONE');
   }catch(e){
    if(e instanceof ModelServiceError)throw e;
    if(input.signal.aborted)throw new ModelServiceError('cancelled');
    throw new ChatProtocolError('SSE_STREAM_READ');
   }finally{
    try{await reader.cancel();}catch{/* transport cleanup */}
    reader.releaseLock();
   }
  }
 });
}
