import {Component,useId,useLayoutEffect,useRef,type ReactNode,type RefObject} from 'react';
import {renderSettingsSafely,type SettingsEntry} from '../../capabilities/settings-pages.ts';
import './settings-center.css';

function Unavailable(){return <p className="ws-settings__empty" role="alert">此插件的设置页面暂不可用。</p>;}
class SettingsBoundary extends Component<{children:ReactNode},{failed:boolean}>{
 state={failed:false};
 static getDerivedStateFromError(){return {failed:true};}
 render():ReactNode{return this.state.failed?<Unavailable/>:this.props.children;}
}
function Page({entry}:{entry:SettingsEntry}){
 if(entry.status==='empty')return <p className="ws-settings__empty" role="status">暂无设置</p>;
 if(entry.status==='unavailable')return <Unavailable/>;
 const result=renderSettingsSafely(entry);
 return result.ok?result.node as ReactNode:<Unavailable/>;
}
function focusable(root:HTMLElement){
 return [...root.querySelectorAll<HTMLElement>('button, input, select, textarea, a[href], [tabindex], [contenteditable=true]')]
  .filter(n=>n.tabIndex>=0&&!n.matches(':disabled')&&!n.closest('[hidden],[inert]')&&n.getClientRects().length>0&&getComputedStyle(n).visibility!=='hidden');
}
export function SettingsCenter({dialogRef,entries,selected,onSelect,onClose}:{
 dialogRef:RefObject<HTMLDialogElement|null>;
 entries:readonly SettingsEntry[];
 selected:string|null;
 onSelect(key:string):void;
 onClose():void;
}){
 const title=useId(),nav=useId(),content=useRef<HTMLDivElement>(null);
 const previous=useRef(selected);
 useLayoutEffect(()=>{
  if(previous.current===selected)return;
  previous.current=selected;
  if(content.current)content.current.scrollTop=0;
  const d=dialogRef.current;
  if(d?.open&&(!d.contains(document.activeElement)||document.activeElement===d)){
   (d.querySelector<HTMLButtonElement>('[aria-selected=true]')??d.querySelector<HTMLButtonElement>('[data-settings-close]'))?.focus();
  }
 },[selected,dialogRef]);
 const current=entries.find(e=>e.key===selected);
 return <dialog ref={dialogRef} className="ws-settings" aria-modal="true" aria-labelledby={title}
  onClose={onClose}
  onKeyDown={event=>{
   if(event.defaultPrevented||event.nativeEvent.isComposing||event.nativeEvent.keyCode===229||event.ctrlKey||event.altKey||event.metaKey||event.key!=='Tab')return;
   const stops=focusable(event.currentTarget),first=stops[0],last=stops.at(-1);
   if(!first||!last)return;
   if(event.shiftKey&&document.activeElement===first){event.preventDefault();last.focus();}
   else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first.focus();}
  }}>
  <div className="ws-settings__frame">
   <header className="ws-settings__header">
    <h2 id={title}>插件设置</h2>
    <button type="button" className="ws-settings__close" data-settings-close aria-label="关闭插件设置" onClick={()=>dialogRef.current?.close()}>
     <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M4 4l8 8m0-8l-8 8" stroke="currentColor" strokeWidth="1.5" fill="none"/></svg>
    </button>
   </header>
   <div className="ws-settings__layout">
    <nav className="ws-settings__nav" aria-label="插件设置分类">
     <div role="tablist" aria-orientation="vertical" aria-label="右侧插件设置">
      {entries.map((entry,i)=><button type="button" role="tab" key={entry.key} data-settings-key={entry.key}
       id={nav+'-tab-'+entry.key} aria-controls={nav+'-page-'+entry.key}
       aria-selected={entry.key===selected} tabIndex={entry.key===selected?0:-1}
       onClick={()=>onSelect(entry.key)} onKeyDown={event=>{
        if(event.defaultPrevented||event.nativeEvent.isComposing||event.nativeEvent.keyCode===229||event.ctrlKey||event.altKey||event.metaKey||event.shiftKey)return;
        const next=event.key==='ArrowUp'?(i-1+entries.length)%entries.length:event.key==='ArrowDown'?(i+1)%entries.length:event.key==='Home'?0:event.key==='End'?entries.length-1:null;
        if(next===null)return;event.preventDefault();
        const key=entries[next].key;onSelect(key);document.getElementById(nav+'-tab-'+key)?.focus();
       }}>
       <span className="ws-settings__glyph" aria-hidden="true">{Array.from(entry.title)[0]}</span><span>{entry.title}</span>
      </button>)}
     </div>
    </nav>
    <div ref={content} className="ws-settings__content">
     {entries.map(entry=><section key={entry.key} id={nav+'-page-'+entry.key} role="tabpanel"
      aria-labelledby={nav+'-tab-'+entry.key} hidden={entry.key!==selected} tabIndex={entry.key===selected?0:-1}>
      {current?.key===entry.key&&<><h3>{entry.title}</h3><SettingsBoundary key={entry.key}><Page entry={entry}/></SettingsBoundary></>}
     </section>)}
     {!current&&<p className="ws-settings__empty" role="status">暂无可用插件</p>}
    </div>
   </div>
  </div>
 </dialog>;
}
