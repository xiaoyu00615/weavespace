import {useState,type ReactNode} from 'react';
import {useViewer} from '../capabilities/CapabilityContext';
import {renderViewerSafely} from '../capabilities/safe-render';
import {ViewerBoundary} from '../capabilities/ViewerBoundary';
import type {QuickFile} from '../state/quick-file.ts';
import {useQuickFile} from '../state/QuickFileContext';
import './quick-comparison.css';
import {inspectQuickViewer} from './quick-viewer-preflight.ts';

function LocalPane({file,scope}:{file:QuickFile;scope:object}){
 const viewer=useViewer(file.extension);
 const rendered=viewer.ok&&file.bytes&&inspectQuickViewer(viewer.viewer,file)?
  renderViewerSafely(viewer.viewer,{content:'',path:file.name,bytes:file.bytes,presentationScope:scope}):null;
 return <section className="quick-comparison__pane" aria-label={file.name} data-quick-pane={file.id}>
  <header title={file.name}>{file.name} · 只读</header>
  {viewer.ok&&rendered?.ok?<ViewerBoundary key={file.id+':'+viewer.providerId} providerId={viewer.providerId}>{rendered.node as ReactNode}</ViewerBoundary>:
   <p role="alert">图片查看器不可用或预检失败。</p>}
 </section>;
}
export function QuickComparisonView({files}:{files:readonly QuickFile[]}){
 const quick=useQuickFile(),[scope]=useState(()=>Object.freeze({}));
 return <section className="quick-preview quick-comparison" aria-label="独立图片多窗格">
  <header className="quick-preview__header">
   <span className="quick-preview__badge">Quick File · {files.length} 张 · 不属于任何项目</span>
   <button type="button" className="chip chip--tiny" onClick={quick.deactivate}>返回文档</button>
   <button type="button" className="chip chip--tiny" onClick={quick.remove}>关闭对比</button>
  </header>
  <div className="quick-comparison__grid" data-count={files.length}>{files.map(file=><LocalPane key={file.id} file={file} scope={scope}/>)}</div>
  <footer className="quick-preview__footer">仅本机内存 · 刷新后需重新选择 · 不写入项目或布局记录</footer>
 </section>;
}
