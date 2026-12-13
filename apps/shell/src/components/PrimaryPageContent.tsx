import { Component, type ReactNode } from 'react';
import { renderPrimaryPageSafely, type PrimaryPageContribution } from '../capabilities/primary-pages.ts';
import { WorkbenchPageFrame } from './WorkbenchPageFrame.tsx';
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
 return <WorkbenchPageFrame title={page.title} identity={page.key} primaryKey={page.key}>
  <PageBoundary key={page.key}><PageBody page={page}/></PageBoundary>
 </WorkbenchPageFrame>;
}
