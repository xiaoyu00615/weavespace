import { Component, type ReactNode } from 'react';
import { findActiveCorePage, renderPrimaryPageSafely, type PrimaryPageContribution } from '../capabilities/primary-pages.ts';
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
 const diagnostics=!!findActiveCorePage([page],'diagnostics');
 const trash=!!findActiveCorePage([page],'trash');
 return <WorkbenchPageFrame title={page.title} identity={page.key} primaryKey={page.key}
  kind={diagnostics?'diagnostics':trash?'trash':'standard'} description={diagnostics?'查看工作台当前状态，按需检查本机 Host 连接，不扫描或修改文件。':trash?'查看当前项目的回收记录，并将可以恢复的项目放回原位置。':undefined}>
  <PageBoundary key={page.key}><PageBody page={page}/></PageBoundary>
 </WorkbenchPageFrame>;
}
