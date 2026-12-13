import {useEffect,useId,useRef,type ReactNode} from 'react';
import {useWorkspace} from '../state/WorkspaceContext';
/** Shared viewport frame for core and contributed pages; content owns its scrolling. */
export function WorkbenchPageFrame({title,description,identity,kind='standard',primaryKey,children}:{title:string;description?:string;identity:string;kind?:'standard'|'plugins'|'trash'|'diagnostics';primaryKey?:string;children:ReactNode}){
 const {dispatch}=useWorkspace(),id=useId(),heading=useRef<HTMLHeadingElement>(null);
 useEffect(()=>{heading.current?.focus({preventScroll:true});},[identity]);
 return <main className="workbench-page" aria-labelledby={id} data-primary-page={primaryKey} data-page-kind={kind}>
  <div className="workbench-page__inner">
   <header className="workbench-page__header">
    <div><h1 id={id} ref={heading} tabIndex={-1}>{title}</h1>{description&&<p>{description}</p>}</div>
    <button type="button" className="workbench-page__back" title="返回项目" aria-label="返回项目" onClick={()=>{document.getElementById('workbench-nav-projects')?.focus();dispatch({type:'SET_NAV_KEY',key:'projects'});}}>
     <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false"><path d="m7 3-5 5 5 5M2 8h12" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round"/></svg><span>返回项目</span>
    </button>
   </header>
   <div className="workbench-page__body">{children}</div>
  </div>
 </main>;
}
