import { Component, type ReactNode } from 'react';
import { findActiveCorePage, renderPrimaryPageSafely, type PrimaryPageContribution } from '../capabilities/primary-pages.ts';
import { WorkbenchPageFrame } from './WorkbenchPageFrame.tsx';
function Failure(){return <p role="alert">此插件页面无法显示，可在插件页重新启用。</p>;}
class PageBoundary extends Component<{children:ReactNode;fallback?:ReactNode;onFailure?():void},{failed:boolean}>{
 state={failed:false};
 static getDerivedStateFromError(){return {failed:true};}
 componentDidCatch(){this.props.onFailure?.();}
 render(){return this.state.failed?(this.props.fallback??<Failure/>):this.props.children;}
}
function PageBody({page,throwOnFailure=false}:{page:PrimaryPageContribution;throwOnFailure?:boolean}){
 const result=renderPrimaryPageSafely(page);
 if(!result.ok&&throwOnFailure)throw Error('Primary page render failed');
 return result.ok?result.node as ReactNode:<Failure/>;
}
export function PrimaryPageContent({page}:{page:PrimaryPageContribution}){
 const diagnostics=!!findActiveCorePage([page],'diagnostics');
 const trash=!!findActiveCorePage([page],'trash');
 return <WorkbenchPageFrame title={page.title} identity={page.key} primaryKey={page.key}
  kind={diagnostics?'diagnostics':trash?'trash':'standard'} description={diagnostics?'查看工作台当前状态，按需检查本机 Host 连接，不扫描或修改文件。':trash?'查看当前项目的回收记录，并将可以恢复的项目放回原位置。':undefined}>
  <PageBoundary key={page.key}><PageBody page={page}/></PageBoundary>
 </WorkbenchPageFrame>;
}
/** Workbench uses the same boundary without the independent-page grid frame. */
export function RetainedPrimaryPageContent({page,fallback,onFailure}:{page:PrimaryPageContribution;fallback:ReactNode;onFailure():void}){
 return <PageBoundary fallback={fallback} onFailure={onFailure}><PageBody page={page} throwOnFailure/></PageBoundary>;
}
