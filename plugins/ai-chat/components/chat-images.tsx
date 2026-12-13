import {useEffect,useRef,useState} from 'react';
import type {AiImageWire} from '../../../packages/contracts/ai-image-input.ts';
import type {ConversationMessage} from '../conversation-view.ts';
import './chat-images.css';
const src=(p:AiImageWire)=>'data:'+p.mimeType+';base64,'+p.base64;
export function ImagePicker({disabled,onFiles}:{disabled:boolean;onFiles(files:readonly File[]):void}){
 const input=useRef<HTMLInputElement>(null);
 return <><input ref={input} type="file" accept="image/png,image/jpeg,image/webp" multiple hidden disabled={disabled} data-ai-image-input onChange={e=>{const files=Array.from(e.target.files??[]);e.target.value='';if(files.length&&!disabled)onFiles(files);}}/>
 <button type="button" className="ws-ai-image-add" aria-label="添加图片" title={disabled?'当前无法添加图片':'添加图片（PNG、JPEG、WebP）'} disabled={disabled} onClick={()=>input.current?.click()}><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><circle cx="9" cy="9" r="1.5"/><path d="m4 17 5-5 4 4 3-3 5 5"/></svg></button></>;
}
function ImagePreview({image,onClose}:{image:AiImageWire;onClose():void}){
 const dialog=useRef<HTMLDialogElement>(null);
 useEffect(()=>{dialog.current?.showModal();},[]);
 return <dialog ref={dialog} className="ws-ai-image-dialog" onCancel={onClose} onClick={e=>{if(e.target===dialog.current)onClose();}}><button type="button" aria-label="关闭图片预览" onClick={onClose}>关闭 ×</button><img src={src(image)} alt="图片大图"/></dialog>;
}
function ImageStrip({images,onRemove,disabled=false}:{images:readonly AiImageWire[];onRemove?:(index:number)=>void;disabled?:boolean}){
 const [preview,setPreview]=useState<number|null>(null);
 return <><div className="ws-ai-image-strip">{images.map((p,i)=><div key={i} className="ws-ai-image-tile"><button type="button" aria-label={'预览图片 '+(i+1)} onClick={()=>setPreview(i)}><img src={src(p)} alt={'图片 '+(i+1)} decoding="async"/></button>{onRemove&&<button type="button" className="ws-ai-image-remove" disabled={disabled} aria-label={'移除图片 '+(i+1)} onClick={()=>{setPreview(null);onRemove(i);}}>×</button>}</div>)}</div>{preview!==null&&images[preview]&&<ImagePreview image={images[preview]} onClose={()=>setPreview(null)}/>}</>;
}
export function DraftImageStrip({images,disabled,onRemove}:{images:readonly AiImageWire[];disabled:boolean;onRemove(index:number):void}){
 return <div data-ai-draft-images><ImageStrip images={images} onRemove={onRemove} disabled={disabled}/></div>;
}
/** Read committed images only on explicit interaction; never eagerly load whole session. */
export function MessageImages({message,readImages}:{message:ConversationMessage;readImages?:(revision:number)=>Promise<readonly AiImageWire[]>}){
 const [loaded,setLoaded]=useState<readonly AiImageWire[]|null>(null),[status,setStatus]=useState<'idle'|'loading'|'error'>('idle');
 const current=useRef(true);useEffect(()=>{current.current=true;return()=>{current.current=false;};},[]);
 if(message.draftImages)return <ImageStrip images={message.draftImages}/>;
 if(!message.images?.length)return null;
 async function load(){
  if(!readImages||message.revision===undefined||status==='loading')return;
  setStatus('loading');
  try{const images=await readImages(message.revision);if(!current.current)return;
   if(images.length!==message.images?.length||images.some((p,i)=>p.mimeType!==message.images?.[i].mimeType||p.base64.length/4*3-(p.base64.endsWith('==')?2:p.base64.endsWith('=')?1:0)!==message.images?.[i].bytes))throw Error('attachment mismatch');
   setLoaded(images);setStatus('idle');
  }catch{if(current.current)setStatus('error');}
 }
 return <div className="ws-ai-message-images" data-ai-message-images>{loaded?<><ImageStrip images={loaded}/><button type="button" onClick={()=>setLoaded(null)}>收起图片</button></>:<button type="button" disabled={!readImages||status==='loading'} onClick={()=>void load()}>{status==='loading'?'正在读取图片…':status==='error'?'图片未确认 · 重试':`查看图片（${message.images.length} 张）`}</button>}</div>;
}
