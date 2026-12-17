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
/** One independent-page host for plugin contributions and protected Core fallback routes. */
export function PrimaryPageContent({page,fallback,kind,title,description}:{page?:PrimaryPageContribution;fallback?:ReactNode;kind?:'plugins';title?:string;description?:string}){
 const diagnostics=page?!!findActiveCorePage([page],'diagnostics'):false;
 const trash=page?!!findActiveCorePage([page],'trash'):false;
 const resolvedKind=kind??(diagnostics?'diagnostics':trash?'trash':'standard');
 const content=!page
  ?(fallback??<Failure/>)
  :<PageBoundary key={page.key} fallback={fallback}><PageBody page={page} throwOnFailure/></PageBoundary>;
 return <WorkbenchPageFrame title={page?.title??title??'页面'} identity={page?.key??'core:'+resolvedKind} primaryKey={page?.key}
  kind={resolvedKind} description={description??(diagnostics?'查看工作台当前状态，按需检查本机 Host 连接，不扫描或修改文件。':trash?'查看当前项目的回收记录，并将可以恢复的项目放回原位置。':undefined)}>
  {content}
 </WorkbenchPageFrame>;
}
/** Workbench uses the same boundary without the independent-page grid frame. */
export function RetainedPrimaryPageContent({page,fallback,onFailure}:{page:PrimaryPageContribution;fallback:ReactNode;onFailure():void}){
 return <PageBoundary fallback={fallback} onFailure={onFailure}><PageBody page={page} throwOnFailure/></PageBoundary>;
}
