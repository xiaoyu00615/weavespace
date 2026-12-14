import type {DocumentToolsCapability} from '../../../packages/contracts/document-tools.ts';
import {projectDocumentHelp} from '../../../packages/document-tools/help.ts';
import {BINARY_PREVIEW_EXTENSIONS} from '../../../packages/contracts/readonly-preview.ts';
export type ImageZoom=number|null;
export type ImageSize={width:number;height:number};
export function stepImageZoom(zoom:ImageZoom,direction:-1|1):number{
 const current=typeof zoom==='number'&&Number.isFinite(zoom)&&zoom>0?zoom:1;
 return Math.min(8,Math.max(.125,current*(direction===1?1.25:1/1.25)));
}
export const imageZoomLabel=(zoom:ImageZoom)=>zoom===null?'适应窗口':Math.round(zoom*100)+'%';
export const imageViewCommands=Object.freeze([{id:'fit',label:'适应窗口'},{id:'actual',label:'100%'},{id:'out',label:'缩小'},{id:'in',label:'放大'}] as const);
export type ImageViewCommand=(typeof imageViewCommands)[number]['id'];
export function applyImageViewCommand(zoom:ImageZoom,command:ImageViewCommand):ImageZoom{
 switch(command){case 'fit':return null;case 'actual':return 1;case 'out':return stepImageZoom(zoom,-1);case 'in':return stepImageZoom(zoom,1);}
}
export const imageHelpBundle:DocumentToolsCapability={
 apiVersion:1,extensions:BINARY_PREVIEW_EXTENSIONS,commands:[],
 help:[
 {id:'fit',title:'适应窗口',body:'按可用视口缩放显示图片，保持宽高比例。不裁切、不改变文件像素。',example:'查看 → 适应窗口'},
 {id:'actual',title:'原始大小（100%）',body:'按解码后的原始像素尺寸显示。超出视口时在图片区域内部滚动。',example:'查看 → 100%'},
 {id:'zoom',title:'缩放',body:'放大或缩小只影响显示；比例范围约 12.5% 至 800%。切换文件后恢复适应窗口。',example:'100% → 125% → 156%'},
 {id:'info',title:'图片信息',body:'查看解码像素宽高、MIME 格式、原始文件字节数。图片未解码时不猜测宽高。'},
 {id:'formats',title:'支持格式与只读规则',body:'支持 PNG、JPEG（JPG）和 WebP，单个文件最大 16 MiB，格式签名必须与扩展名匹配。不支持 SVG，不上传、不保存、不修改图片内容。'},
 ]
};
export const imageHelpItems=projectDocumentHelp([{owner:'weavespace.image-viewer',bundle:imageHelpBundle}],{extension:'.png',kind:'binary',mode:'preview',writable:false});
