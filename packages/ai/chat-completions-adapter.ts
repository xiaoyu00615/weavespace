/** Trusted Host config only: endpoint cannot be supplied by chat messages or plugins. */
import {ModelServiceError,type ModelAdapter,type ModelMessage} from './model-service.ts';
import {ChatProtocolError} from './adapters/chat-protocol-error.ts';
import {openAiChatRequestParameters} from './model-request-parameters.ts';
import {resolveChatFrameAdapter,type ChatAdapterResolver} from './adapters/registry.ts';
export {ChatProtocolError} from './adapters/chat-protocol-error.ts';
const MAX_WIRE=2*1024*1024,MAX_FRAME=128*1024;
function wireMessages(messages:readonly ModelMessage[]):readonly unknown[]{
 return messages.map(message=>typeof message.content==='string'
  ? {role:message.role,content:message.content}
  : {role:message.role,content:message.content.map(part=>part.type==='text'
    ? {type:'text',text:part.text}
    : {type:'image_url',image_url:{url:'data:'+part.mimeType+';base64,'+Buffer.from(part.data).toString('base64'),detail:'auto'}})});
}
export function createChatCompletionsAdapter(endpoint:string,fetcher:typeof fetch=fetch,resolve:ChatAdapterResolver=resolveChatFrameAdapter):ModelAdapter{
 let url:URL;
 try{url=new URL(endpoint);}catch{throw new ModelServiceError('configuration');}
 if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash||
    !url.pathname.endsWith('/chat/completions'))throw new ModelServiceError('configuration');
 const fixed=url.href;
 return Object.freeze({
  async *stream(input:Parameters<ModelAdapter['stream']>[0]){
   const parser=resolve(url,input.model).createParser();
   let options:ReturnType<typeof openAiChatRequestParameters>;
   try{options=openAiChatRequestParameters(input.parameters);}catch{throw new ModelServiceError('configuration');}
   let response:Response;
   try{
    response=await fetcher(fixed,{
     method:'POST',redirect:'error',signal:input.signal,
     headers:{'Authorization':'Bearer '+input.credential,'Content-Type':'application/json','Accept':'text/event-stream'},
     body:JSON.stringify({model:input.model,messages:wireMessages(input.messages),stream:true,n:1,...options}),
    });
   }catch{throw new ModelServiceError(input.signal.aborted?'cancelled':'network');}
   if(!response.ok||!response.body||!response.headers.get('content-type')?.toLowerCase().startsWith('text/event-stream')){
    try{await response.body?.cancel();}catch{/* never expose remote error body */}
    if(!response.ok)throw new ModelServiceError('provider');
    throw new ChatProtocolError(!response.body?'SSE_NO_BODY':'SSE_CONTENT_TYPE');
   }
   const reader=response.body.getReader();
   const decoder=new TextDecoder('utf-8',{fatal:true});
   let total=0,buffer='',data:string[]=[],frameBytes=0;
   try{
    while(!parser.isDone()){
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
       if(data.length){const text=parser.parseFrame(data.join('\n'));data=[];frameBytes=0;if(text)yield text;if(parser.isDone())break;}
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
    if(!parser.isDone())throw new ChatProtocolError('SSE_MISSING_DONE');
    const usage=parser.usage();
    if(usage&&!input.signal.aborted)input.reportUsage?.(usage);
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
