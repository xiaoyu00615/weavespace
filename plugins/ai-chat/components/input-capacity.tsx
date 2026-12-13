import {useState} from 'react';
import {composerInputCapacity} from '../composer-policy.ts';

/** Informational meter: focus/long hover reveals exact character count and units. */
export function InputCapacity({draft,maxChars,maxBytes}:{draft:string;maxChars:number;maxBytes:number}){
 const [dismissed,setDismissed]=useState(false);
 const {used,fraction:charFraction,near:charNear,over:charOver}=composerInputCapacity(draft,maxChars);
 const bytes=new TextEncoder().encode(draft).length,fraction=Math.min(1,Math.max(charFraction,bytes/maxBytes)),near=charNear||bytes>=Math.ceil(maxBytes*.9),over=charOver||bytes>maxBytes;
 const hint=used.toLocaleString()+' / '+maxChars.toLocaleString()+' 字符（UTF-16） · '+bytes.toLocaleString()+' / '+maxBytes.toLocaleString()+' 字节（UTF-8） · 非 Token';
 return <span className="ws-ai-input-capacity" role="meter" tabIndex={0}
  aria-label="输入字符容量" aria-valuemin={0} aria-valuemax={maxChars} aria-valuenow={Math.min(used,maxChars)} aria-valuetext={hint}
  data-ai-input-bytes={bytes} data-ai-input-byte-limit={maxBytes} data-ai-input-used={used} data-ai-input-limit={maxChars} data-ai-input-near={near} data-ai-input-over={over} data-tooltip-dismissed={dismissed}
  onPointerEnter={()=>setDismissed(false)} onPointerLeave={()=>setDismissed(false)}
  onFocus={()=>setDismissed(false)} onBlur={()=>setDismissed(false)}
  onKeyDown={e=>{if(e.key==='Escape'){setDismissed(true);e.stopPropagation();}}}>
  <svg width="22" height="22" viewBox="0 0 28 28" aria-hidden="true" focusable="false">
   <circle cx="14" cy="14" r="10" fill="none" stroke="currentColor" strokeWidth="2.5" opacity=".22"/>
   <circle cx="14" cy="14" r="10" pathLength="1" fill="none" stroke="currentColor" strokeWidth="2.5" strokeDasharray={fraction+' 1'} strokeLinecap="butt" transform="rotate(-90 14 14)"/>
  </svg>
  <span className="ws-ai-input-capacity__tip" aria-hidden="true">{hint}</span>
 </span>;
}
