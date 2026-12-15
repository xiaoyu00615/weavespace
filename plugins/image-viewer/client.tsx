import { useLayoutEffect, useState } from 'react';
import {ImageTools} from './tools/ImageTools.tsx';
import {useImagePresentation} from './tools/useImagePresentation.tsx';
import type { PluginModule } from '../../packages/plugin-runtime/index.ts';
import type { ViewerCapability, ViewerRenderInput } from '../../packages/contracts/types.ts';
import { BINARY_PREVIEW_EXTENSIONS } from '../../packages/contracts/readonly-preview.ts';
import { imageMimeOf } from './format.ts';
import {rasterDimensions} from './raster-dimensions.ts';
import {imageHelpBundle} from './tools/model.ts';
import './viewer.css';

function ImageView({input}: {input: ViewerRenderInput}) {
  const bytes=input.bytes;
  const mime=bytes?imageMimeOf(input.path,bytes):null;
  const [url,setUrl]=useState<string|null>(null);
  const [size,setSize]=useState<{width:number;height:number}|null>(null);
  const [error,setError]=useState(false);
  const view=useImagePresentation(input.presentationScope,bytes,!!size&&!error);
  const zoom=view.zoom;
  useLayoutEffect(()=>{
    setUrl(null);setSize(null);setError(false);
    if(!bytes||!mime)return;
    const objectUrl=URL.createObjectURL(new Blob([Uint8Array.from(bytes).buffer],{type:mime}));
    setUrl(objectUrl);
    return ()=>URL.revokeObjectURL(objectUrl);
  },[bytes,mime]);
  if(!mime)return <div role="alert" className="preview__error">图片格式与扩展名不符，或文件超过预览上限。</div>;
  return <div className="ws-image-viewer">
    <ImageTools zoom={zoom} size={size} mime={mime} bytes={bytes?.byteLength??0} onZoom={view.changeZoom} link={input.presentationScope?{enabled:view.linked,toggle:view.toggleLink}:undefined}/>
    <div className="ws-image-viewer__viewport" ref={view.viewport} tabIndex={0} aria-label="图片查看区域，可拖动或方向键平移" onPointerDown={view.pointerDown} onPointerMove={view.pointerMove} onPointerUp={view.pointerEnd} onPointerCancel={view.pointerEnd} onLostPointerCapture={view.pointerEnd} onKeyDown={view.keyDown}>
      {error?<p role="alert">图片解码失败，原文件未改变。</p>:url?<img src={url} alt={input.path} draggable={false}
        onLoad={e=>setSize({width:e.currentTarget.naturalWidth,height:e.currentTarget.naturalHeight})}
        onError={()=>setError(true)}
        style={zoom===null?{maxWidth:'100%',maxHeight:'100%',objectFit:'contain'}:{width:size?size.width*zoom:undefined,maxWidth:'none',maxHeight:'none'}}/>:<p role="status">正在读取图片…</p>}
    </div>
    <small>只读 · {mime} · {bytes?.byteLength??0} B</small>
  </div>;
}
export function createImageViewerClientModule():PluginModule {
  const viewer:ViewerCapability={apiVersion:'1',extensions:BINARY_PREVIEW_EXTENSIONS,acceptsBytes:true,acceptsPresentationScope:true,inspectBytes:rasterDimensions,render:input=><ImageView input={input}/>};
  return {capabilities:{'file.viewer':viewer,'document.tools':imageHelpBundle}};
}
