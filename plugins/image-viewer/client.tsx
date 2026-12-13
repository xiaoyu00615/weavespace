import { useEffect, useState } from 'react';
import type { PluginModule } from '../../packages/plugin-runtime/index.ts';
import type { ViewerCapability, ViewerRenderInput } from '../../packages/contracts/types.ts';
import { BINARY_PREVIEW_EXTENSIONS } from '../../packages/contracts/readonly-preview.ts';
import { imageMimeOf } from './format.ts';
import './viewer.css';

function ImageView({input}: {input: ViewerRenderInput}) {
  const bytes=input.bytes;
  const mime=bytes?imageMimeOf(input.path,bytes):null;
  const [url,setUrl]=useState<string|null>(null);
  const [size,setSize]=useState<{width:number;height:number}|null>(null);
  const [error,setError]=useState(false);
  const [zoom,setZoom]=useState<number|null>(null);
  useEffect(()=>{
    setUrl(null);setSize(null);setError(false);setZoom(null);
    if(!bytes||!mime)return;
    const objectUrl=URL.createObjectURL(new Blob([Uint8Array.from(bytes).buffer],{type:mime}));
    setUrl(objectUrl);
    return ()=>URL.revokeObjectURL(objectUrl);
  },[bytes,mime]);
  if(!mime)return <div role="alert" className="preview__error">图片格式与扩展名不符，或文件超过预览上限。</div>;
  return <div className="ws-image-viewer">
    <div className="ws-image-viewer__tools" role="group" aria-label="图片缩放">
      <button type="button" aria-pressed={zoom===null} onClick={()=>setZoom(null)}>适应窗口</button>
      <button type="button" aria-pressed={zoom===1} onClick={()=>setZoom(1)}>100%</button>
      <button type="button" aria-label="缩小" disabled={!size} onClick={()=>setZoom(v=>Math.max(.125,(v??1)/1.25))}>−</button>
      <button type="button" aria-label="放大" disabled={!size} onClick={()=>setZoom(v=>Math.min(8,(v??1)*1.25))}>+</button>
      <span>{size?size.width+' × '+size.height+' · ':''}{zoom===null?'适应窗口':Math.round(zoom*100)+'%'}</span>
    </div>
    <div className="ws-image-viewer__viewport">
      {error?<p role="alert">图片解码失败，原文件未改变。</p>:url?<img src={url} alt={input.path} draggable={false}
        onLoad={e=>setSize({width:e.currentTarget.naturalWidth,height:e.currentTarget.naturalHeight})}
        onError={()=>setError(true)}
        style={zoom===null?{maxWidth:'100%',maxHeight:'100%',objectFit:'contain'}:{width:size?size.width*zoom:undefined,maxWidth:'none',maxHeight:'none'}}/>:<p role="status">正在读取图片…</p>}
    </div>
    <small>只读 · {mime} · {bytes?.byteLength??0} B</small>
  </div>;
}
export function createImageViewerClientModule():PluginModule {
  const viewer:ViewerCapability={apiVersion:'1',extensions:BINARY_PREVIEW_EXTENSIONS,acceptsBytes:true,render:input=><ImageView input={input}/>};
  return {capabilities:{'file.viewer':viewer}};
}
