import { Component, useEffect, useId, useRef, type ReactNode } from 'react';
import { renderPrimaryPageSafely, type PrimaryPageContribution } from '../capabilities/primary-pages.ts';
import { useWorkspace } from '../state/WorkspaceContext';
function Failure(){return <p role="alert">此插件页面无法显示，可在插件页重新启用。</p>;}
class PageBoundary extends Component<{children:ReactNode},{failed:boolean}>{
 state={failed:false};
 static getDerivedStateFromError(){return {failed:true};}
 render(){return this.state.failed?<Failure/>:this.props.children;}
}
function PageBody({page}:{page:PrimaryPageContribution}){
 const result=renderPrimaryPageSafely(page);
 return result.ok?result.node as ReactNode:<Failure/>;
}
export function PrimaryPageContent({page}:{page:PrimaryPageContribution}){
 const {dispatch}=useWorkspace();const titleId=useId(),heading=useRef<HTMLHeadingElement>(null);
 useEffect(()=>{heading.current?.focus({preventScroll:true});},[page.key]);
 return <main className="workbench-page" aria-labelledby={titleId} data-primary-page={page.key}>
  <div className="workbench-page__inner">
   <header className="workbench-page__header"><h1 id={titleId} tabIndex={-1} ref={heading}>{page.title}</h1><button type="button" className="chip" onClick={()=>{document.getElementById('workbench-nav-projects')?.focus();dispatch({type:'SET_NAV_KEY',key:'projects'});}}>返回项目</button></header>
   <PageBoundary key={page.key}><PageBody page={page}/></PageBoundary>
  </div>
 </main>;
}
