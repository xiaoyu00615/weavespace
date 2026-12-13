
import {useEffect,useLayoutEffect,useRef,useState,type FormEvent,type KeyboardEvent,type ReactNode} from 'react';
import type {AiImageWire} from '../../../packages/contracts/ai-image-input.ts';
import {DraftImageStrip,ImagePicker} from './chat-images.tsx';
import {canSubmitComposer,composerKeyIntent,measureComposerHeight} from '../composer-policy.ts';
interface Props {
 draft:string;inputDisabled:boolean;sendDisabled:boolean;busy:boolean;historyUnconfirmed:boolean;
 modelPicker?:ReactNode;
 images?:readonly AiImageWire[];imagesAllowed?:boolean;imageNotice?:string;
 onImages?(files:readonly File[]):void;onRemoveImage?(index:number):void;
 onDraft(value:string):void;onSend():void;onStop():void;
}
export function ChatComposer({draft,inputDisabled,sendDisabled,busy,historyUnconfirmed,modelPicker,onDraft,onSend,onStop,images=[],imagesAllowed=false,imageNotice,onImages,onRemoveImage}:Props){
 const area=useRef<HTMLTextAreaElement>(null),form=useRef<HTMLFormElement>(null);
 const composing=useRef(false),candidateEnter=useRef(false);
 const [composition,setComposition]=useState(false),[stopping,setStopping]=useState(false);
 const stopRequested=useRef(false);
 const canSend=canSubmitComposer({draft,inputDisabled,sendDisabled,busy,composing:composition,imageCount:images.length,imagesAllowed});
 const measure=()=>{
  const e=area.current;if(!e)return;
  const top=e.scrollTop;
  e.style.height='auto';e.style.overflowY='hidden';
  const css=getComputedStyle(e);
  const border=(parseFloat(css.borderTopWidth)||0)+(parseFloat(css.borderBottomWidth)||0);
  const size=measureComposerHeight(e.scrollHeight,border);
  e.style.height=size.height+'px';e.style.overflowY=size.overflow?'auto':'hidden';
  e.scrollTop=top;
 };
 useLayoutEffect(measure,[draft]);
 useEffect(()=>{
  const e=area.current;if(!e)return;
  let width=e.getBoundingClientRect().width;
  const observer=new ResizeObserver(()=>{const next=e.getBoundingClientRect().width;if(next!==width){width=next;measure();}});
  observer.observe(e);return()=>observer.disconnect();
 },[]);
 useEffect(()=>{if(!busy){stopRequested.current=false;setStopping(false);}},[busy]);
 function submit(e:FormEvent<HTMLFormElement>){
  e.preventDefault();
  if(!canSubmitComposer({draft,inputDisabled,sendDisabled,busy,composing:composing.current||candidateEnter.current,imageCount:images.length,imagesAllowed}))return;
  onSend();
 }
 function keyDown(e:KeyboardEvent<HTMLTextAreaElement>){
  const native=e.nativeEvent;
  if(e.key==='Enter'&&(composing.current||native.isComposing||native.keyCode===229)){candidateEnter.current=true;return;}
  if(e.key==='Enter'&&candidateEnter.current)return;
  const intent=composerKeyIntent({key:e.key,shiftKey:e.shiftKey,ctrlKey:e.ctrlKey,altKey:e.altKey,metaKey:e.metaKey,repeat:e.repeat,isComposing:native.isComposing,keyCode:native.keyCode,defaultPrevented:e.defaultPrevented},composing.current);
  if(intent==='native')return;
  e.preventDefault();
  if(intent==='send')form.current?.requestSubmit();
 }
 return <form ref={form} className="ws-ai-chat__composer" onSubmit={submit} data-ai-composer-state={busy?(stopping?'stopping':'generating'):historyUnconfirmed?'history-unconfirmed':canSend?'ready':'idle'}>
  <div className="ws-ai-composer__surface" onDragOver={e=>{if(e.dataTransfer.types.includes('Files')){e.preventDefault();e.dataTransfer.dropEffect=imagesAllowed&&!inputDisabled?'copy':'none';}}}
   onDrop={e=>{if(e.dataTransfer.files.length){e.preventDefault();if(imagesAllowed&&!inputDisabled)onImages?.(Array.from(e.dataTransfer.files));}}}>
   {!!images.length&&<DraftImageStrip images={images} disabled={inputDisabled} onRemove={i=>onRemoveImage?.(i)}/>}
   {imageNotice&&<div className="ws-ai-image-notice" role="status">{imageNotice}</div>}
   <textarea ref={area} aria-label="输入消息" value={draft} onChange={e=>onDraft(e.target.value)} disabled={inputDisabled} rows={1} maxLength={16384} placeholder="输入消息…"
    onPaste={e=>{const files=Array.from(e.clipboardData.files);if(files.length){e.preventDefault();if(imagesAllowed&&!inputDisabled)onImages?.(files);}}} onKeyDown={keyDown} onKeyUp={e=>{if(e.key==='Enter'||e.nativeEvent.keyCode===229)candidateEnter.current=false;}}
    onCompositionStart={()=>{composing.current=true;candidateEnter.current=false;setComposition(true);}}
    onCompositionEnd={()=>{composing.current=false;setComposition(false);}}
    onBlur={()=>{composing.current=false;candidateEnter.current=false;setComposition(false);}}/>
   {modelPicker&&<div className="ws-ai-composer__model">{modelPicker}</div>}
   <div className="ws-ai-composer__toolbar">
    {onImages&&<ImagePicker disabled={!imagesAllowed||inputDisabled||images.length>=4} onFiles={onImages}/>}
    <span className="ws-ai-composer__hint">{busy?(stopping?'正在停止，核对历史…':'正在生成…'):historyUnconfirmed?'历史未确认 · 暂停发送':<><kbd>Enter</kbd> 发送 <span aria-hidden="true">·</span> <kbd>Shift+Enter</kbd> 换行</>}</span>
    {busy?<button type="button" className="ws-ai-composer__send" aria-label="停止生成" title="停止生成" disabled={stopping} onClick={()=>{if(stopRequested.current)return;stopRequested.current=true;setStopping(true);onStop();}}><svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/></svg><span>{stopping?'正在停止':'停止生成'}</span></button>:
    <button type="submit" className="ws-ai-composer__send" aria-label="发送" title="发送（Enter / Ctrl+Enter）" disabled={!canSend}><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 20V4M5 11L12 4L19 11"/></svg><span>发送</span></button>}
   </div>
  </div>
  <div className="ws-ai-composer__footer">项目内保存 · {imagesAllowed?'图片与文本对话':'文本对话'} <span>{draft.length}/16384</span></div>
 </form>;
}
