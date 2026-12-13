import {useEffect,useId,useRef,useState,type ButtonHTMLAttributes,type Ref,type ReactNode} from 'react';
import {createPortal} from 'react-dom';

/** Plugin-local trusted SVG vocabulary; no raw HTML or adapter-supplied markup. */
export type ChatActionIcon='settings'|'plus'|'pencil'|'search'|'send'|'stop'|'copy'|'paperclip'|'arrow-down'|'check'|'close'|'sliders'|'more'|'folder'|'message';
export function ChatIcon({name}:{name:ChatActionIcon}){
 const paths:Record<ChatActionIcon,ReactNode>={
  settings:<><circle cx="12" cy="12" r="3"/><path d="m10 3-.6 2.4-2 .9L5 5l-2 3.5 1.8 1.8v2.4L3 14.5 5 18l2.4-1.3 2 .9L10 20h4l.6-2.4 2-.9L19 18l2-3.5-1.8-1.8v-2.4L21 8.5 19 5l-2.4 1.3-2-.9L14 3Z"/></>,
  plus:<path d="M12 5v14M5 12h14"/>,
  pencil:<><path d="m14.5 5.5 4 4M4 20l4.8-1 11-11a2.8 2.8 0 0 0-4-4l-11 11L4 20Z"/></>,
  search:<><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 5 5"/></>,
  send:<path d="M12 20V4m-7 7 7-7 7 7"/>,
  stop:<rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor" stroke="none"/>,
  copy:<><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/></>,
  paperclip:<path d="m8 13 6-6a3 3 0 0 1 4 4l-8 8a5 5 0 0 1-7-7l9-9m-5 12 7-7"/>,
  'arrow-down':<path d="M12 4v16m-7-7 7 7 7-7"/>,
  check:<path d="m5 12 4 4L19 6"/>,close:<path d="m6 6 12 12M18 6 6 18"/>,
  sliders:<><path d="M4 7h16M4 12h16M4 17h16"/><path d="M8 4v6m8-1v6M10 14v6" strokeWidth="2.4"/></>,
  more:<><circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/></>,
  folder:<path d="M3 7V5h7l2 3h9v12H3Z"/>,
  message:<path d="M4 4h16v12H9l-5 4Z"/>,
 };
 return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false">{paths[name]}</svg>;
}
export const CHAT_TOOLTIP_DELAY_MS=700;
type ActionProps=Omit<ButtonHTMLAttributes<HTMLButtonElement>,'children'|'aria-label'|'title'|'onPointerEnter'|'onPointerLeave'|'onFocus'|'onBlur'|'onKeyDown'|'onPointerDown'> & {
 icon:ChatActionIcon;label:string;hint?:string;buttonRef?:Ref<HTMLButtonElement>;
 /** Keep the historical DOM text for existing automation/accessible fallback; visually hidden. */
 legacyText?:string;
};
type Tip={x:number;y:number;below:boolean};
export function ChatActionButton({icon,label,hint,buttonRef,legacyText,className,type='button',...props}:ActionProps){
 const id=useId(),timer=useRef<number|undefined>(undefined);
 const [tip,setTip]=useState<Tip|null>(null);
 const cancel=()=>{if(timer.current!==undefined){window.clearTimeout(timer.current);timer.current=undefined;}};
 const hide=()=>{cancel();setTip(null);};
 function show(e:HTMLButtonElement){
  if(!e.isConnected)return;
  const r=e.getBoundingClientRect(),half=Math.min(120,(innerWidth-16)/2);
  setTip({x:Math.max(8+half,Math.min(innerWidth-8-half,r.left+r.width/2)),y:r.top<42?r.bottom+6:r.top-6,below:r.top<42});
 }
 function schedule(e:HTMLButtonElement){cancel();timer.current=window.setTimeout(()=>{timer.current=undefined;show(e);},CHAT_TOOLTIP_DELAY_MS);}
 useEffect(()=>()=>{if(timer.current!==undefined)window.clearTimeout(timer.current);},[]);
 useEffect(()=>{
  if(!tip)return;
  const dismiss=()=>hide();
  const escape=(e:KeyboardEvent)=>{if(e.key==='Escape')hide();};
  window.addEventListener('resize',dismiss);window.addEventListener('scroll',dismiss,true);
  window.addEventListener('blur',dismiss);window.addEventListener('keydown',escape);
  return()=>{window.removeEventListener('resize',dismiss);window.removeEventListener('scroll',dismiss,true);window.removeEventListener('blur',dismiss);window.removeEventListener('keydown',escape);};
 },[tip]);
 return <><button {...props} ref={e=>{if(typeof buttonRef==='function')buttonRef(e);else if(buttonRef)buttonRef.current=e;}} type={type} className={['ws-ai-icon-button',className].filter(Boolean).join(' ')} aria-label={label} aria-describedby={tip?id:undefined}
  onPointerEnter={e=>{if(e.pointerType==='mouse'||e.pointerType==='pen')schedule(e.currentTarget);}}
  onPointerLeave={hide} onPointerDown={hide}
  onFocus={e=>{if(e.currentTarget.matches(':focus-visible'))show(e.currentTarget);}} onBlur={hide}>
  <ChatIcon name={icon}/><span className="ws-ai-action-text">{legacyText??label}</span>
 </button>{tip&&createPortal(<div id={id} role="tooltip" className="ws-ai-action-tooltip" style={{left:tip.x,top:tip.y,transform:tip.below?'translate(-50%,0)':'translate(-50%,-100%)'}}>{hint??label}</div>,document.body)}</>;
}
