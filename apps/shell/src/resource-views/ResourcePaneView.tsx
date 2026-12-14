import './resource-pane.css';
import type {ReactNode} from 'react';
import {useViewer} from '../capabilities/CapabilityContext';
import {renderViewerSafely} from '../capabilities/safe-render.ts';
import {ViewerBoundary} from '../capabilities/ViewerBoundary';
import {useResourceRead,useResourcePanes} from './ResourcePaneContext';
import type {ResourceReference} from '../../../../packages/contracts/resource-view.ts';

const errors:Record<string,string>={'read-failed':'读取失败，请关闭后重新打开。','invalid-bytes':'无效的资源内容。','invalid-dimensions':'资源尺寸或格式超出支持范围。','encoded-budget':'资源缓存预算不足，请关闭其他图片。','pixel-budget':'解码预算不足，请关闭其他图片。'};
export function ResourcePaneView({id,reference}:{id:string;reference:ResourceReference}){
 const state=useResourceRead(id),viewer=useViewer(reference.extension);
 const {presentationScope}=useResourcePanes();
 const ready=viewer.ok&&viewer.providerId===reference.providerId&&viewer.viewer.acceptsBytes===true;
 const rendered=ready&&state?.status==='ready'&&state.bytes?renderViewerSafely(viewer.viewer,{content:'',path:reference.path,bytes:state.bytes,presentationScope}):null;
 return <div className="resource-pane-view" data-resource-view={id} aria-label="只读资源窗格">
  {!state||!ready?<p role="alert">资源已失效，请关闭后重新打开。</p>:state.status==='error'?<p role="alert">{errors[state.error??'']??'资源不可用'}</p>:state.status!=='ready'?<p role="status">正在读取资源…</p>:null}
  {rendered&&!rendered.ok&&<p role="alert">{rendered.message}</p>}
  {viewer.ok&&rendered?.ok&&<ViewerBoundary key={id+':'+viewer.providerId} providerId={viewer.providerId}>{rendered.node as ReactNode}</ViewerBoundary>}
 </div>;
}
