import {useRef,useState,type KeyboardEvent} from 'react';
import {DocumentHelpPanel} from '../../../packages/document-tools/ui/DocumentHelpPanel.tsx';
import {imageViewCommands,imageZoomLabel,applyImageViewCommand,imageHelpItems,type ImageZoom,type ImageSize,type ImageViewCommand} from './model.ts';
type Panel='view'|'info'|'help';
export function ImageTools({zoom,size,mime,bytes,onZoom,link}:{zoom:ImageZoom;size:ImageSize|null;mime:string;bytes:number;onZoom:(zoom:ImageZoom)=>void;link?:{enabled:boolean;toggle:()=>void}}){
 const [panel,setPanel]=useState<Panel|null>(null),root=useRef<HTMLDivElement>(null);
 const close=()=>{const trigger=root.current?.querySelector<HTMLButtonElement>('[data-image-menu="'+panel+'"]');setPanel(null);trigger?.focus();};
 const escape=(e:KeyboardEvent<HTMLDivElement>)=>{if(e.key==='Escape'&&panel){e.preventDefault();close();}};
 const apply=(id:ImageViewCommand)=>{onZoom(applyImageViewCommand(zoom,id));if(panel==='view')close();};
 const control=(c:typeof imageViewCommands[number],slot:boolean)=><button key={c.id} type="button" aria-label={c.label}
  aria-pressed={c.id==='fit'?zoom===null:c.id==='actual'?zoom===1:undefined}
  disabled={!size&&(c.id==='in'||c.id==='out')} onClick={()=>apply(c.id)}>{slot&&c.id==='in'?'+':slot&&c.id==='out'?'−':c.label}</button>;
 return <div ref={root} className="ws-image-viewer__chrome" onKeyDown={escape}>
  <div className="ws-image-viewer__menus" role="group" aria-label="图片菜单">
   {([['view','查看'],['info','图片信息'],['help','帮助']] as const).map(([id,label])=><button key={id} data-image-menu={id} type="button" aria-expanded={panel===id} onClick={()=>setPanel(p=>p===id?null:id)}>{label}</button>)}
  </div>
  {panel==='view'&&<div className="ws-image-viewer__menu-panel" role="group" aria-label="查看图片">{imageViewCommands.map(c=>control(c,false))}</div>}
  {panel==='info'&&<section className="ws-image-viewer__info" aria-label="图片信息">
   <dl><dt>像素尺寸</dt><dd>{size?size.width+' × '+size.height:'尚未解码'}</dd><dt>格式</dt><dd>{mime}</dd><dt>文件大小</dt><dd>{bytes} B</dd><dt>访问方式</dt><dd>只读</dd></dl>
   <button type="button" onClick={close}>关闭</button>
  </section>}
  {panel==='help'&&<DocumentHelpPanel items={imageHelpItems} onClose={close} referenceOnly/>}
  <div className="ws-image-viewer__tools" role="group" aria-label="图片缩放">
   {imageViewCommands.map(c=>control(c,true))}
   {link&&<button type="button" aria-label="联动查看" aria-pressed={link.enabled} disabled={!size} onClick={link.toggle} title="与其他已开启联动的图片同步缩放及拖动平移">联动</button>}
   <span data-image-zoom={zoom===null?'fit':String(zoom)}>{size?size.width+' × '+size.height+' · ':''}{imageZoomLabel(zoom)}</span>
  </div>
 </div>;
}
