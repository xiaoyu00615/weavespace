import type {ReactNode} from 'react';
import {ResourceOpenActions} from '../resource-views/ResourceOpenActions';
import {useProjectPreview} from '../state/ProjectPreviewContext.tsx';
import {useViewer} from '../capabilities/CapabilityContext.tsx';
import {renderViewerSafely} from '../capabilities/safe-render.ts';
import {ViewerBoundary} from '../capabilities/ViewerBoundary.tsx';
export function ProjectPreviewPane(){
  const preview=useProjectPreview();
  const state=preview.state;
  const viewer=useViewer(state?.target.extension??'');
  if(!state)return null;
  const rendered=state.status==='ready'&&state.bytes&&viewer.ok?renderViewerSafely(viewer.viewer,{content:'',path:state.target.path,bytes:state.bytes}):null;
  return <section className="quick-preview project-readonly-preview" aria-label="项目文件只读预览">
    <header className="quick-preview__header">
      <span className="quick-preview__badge">项目文件 · 只读 · 单窗口预览</span>
      <strong className="quick-preview__name" title={state.target.path}>{state.target.path}</strong>
      <ResourceOpenActions target={state.target} ready={state.status==='ready'}/>
      <button className="chip chip--tiny" type="button" aria-label="返回文档" onClick={preview.close}>返回文档</button>
    </header>
    <div className="preview quick-preview__body">
      {state.status==='loading'&&<p role="status">正在读取项目图片…</p>}
      {state.status==='error'&&<p role="alert">{state.message}</p>}
      {!viewer.ok&&<p role="alert">查看器不可用，请重新启用。</p>}
      {rendered&&!rendered.ok&&<p role="alert">{rendered.message}</p>}
      {viewer.ok&&rendered?.ok&&<ViewerBoundary key={state.target.projectId+':'+state.target.anchor+':'+viewer.providerId} providerId={viewer.providerId}>{rendered.node as ReactNode}</ViewerBoundary>}
    </div>
    <footer className="quick-preview__footer">项目内资源 · 仅本机只读查看 · 不建立编辑会话</footer>
  </section>;
}
