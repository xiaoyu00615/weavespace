/** Match the native textarea's usable content width and typography. */
const PROPERTIES=[
  'font-family','font-size','font-weight','font-style','font-stretch','font-variant',
  'line-height','letter-spacing','word-spacing','tab-size','text-indent','text-transform',
  'text-align','direction','writing-mode','white-space','overflow-wrap','word-break',
  'padding-top','padding-right','padding-bottom','padding-left',
] as const;
export interface GutterMeasurement { readonly tops:readonly number[]; readonly lineHeight:number; }
export function measureLineGutter(area:HTMLTextAreaElement,mirror:HTMLDivElement):GutterMeasurement|null {
  if(!area.clientWidth||!area.clientHeight)return null;
  const style=getComputedStyle(area);
  const lineHeight=Number.parseFloat(style.lineHeight);
  if(!Number.isFinite(lineHeight)||lineHeight<=0||style.writingMode!=='horizontal-tb')return null;
  for(const name of PROPERTIES)mirror.style.setProperty(name,style.getPropertyValue(name));
  mirror.style.width=area.clientWidth+'px';
  // Textarea line wrapping has break-word semantics even on long unbroken strings.
  mirror.style.whiteSpace='pre-wrap';
  mirror.style.overflowWrap=style.overflowWrap==='normal'?'break-word':style.overflowWrap;
  const origin=mirror.getBoundingClientRect().top;
  const tops=Array.from(mirror.children,child=>child.getBoundingClientRect().top-origin);
  const height=mirror.getBoundingClientRect().height;
  // Reject geometrically inconsistent measurements instead of showing misleading labels.
  if(Math.abs(Math.max(area.clientHeight,height)-area.scrollHeight)>2)return null;
  if(tops.some((y,i)=>!Number.isFinite(y)||(i>0&&y<=tops[i-1])))return null;
  return {tops,lineHeight};
}
