import { useEffect, useRef } from 'react';
interface Props { dockId:string;width:number;min:number;max:number;onChange(width:number):void;onReset():void;onResizing(value:boolean):void; }
export function SideDockResize({dockId,width,min,max,onChange,onReset,onResizing}:Props){
  const drag=useRef<{id:number;x:number;width:number}|null>(null);
  useEffect(()=>()=>{drag.current=null;onResizing(false);},[onResizing]);
  function stop(id:number){if(drag.current?.id!==id)return;drag.current=null;onResizing(false);}
  return <div className="ws-side-dock__resize" role="separator" tabIndex={0}
    aria-label="调整右侧面板宽度" aria-orientation="vertical" aria-controls={dockId}
    aria-valuemin={min} aria-valuemax={max} aria-valuenow={width} aria-valuetext={width+' 像素'}
    title="拖动调整右侧面板宽度 · 双击恢复默认"
    onPointerDown={e=>{if(!e.isPrimary||e.button!==0||drag.current)return;e.preventDefault();e.currentTarget.focus({preventScroll:true});e.currentTarget.setPointerCapture(e.pointerId);drag.current={id:e.pointerId,x:e.clientX,width};onResizing(true);}}
    onPointerMove={e=>{const d=drag.current;if(d?.id===e.pointerId)onChange(d.width+d.x-e.clientX);}}
    onPointerUp={e=>stop(e.pointerId)} onPointerCancel={e=>stop(e.pointerId)} onLostPointerCapture={e=>stop(e.pointerId)}
    onDoubleClick={onReset}
    onKeyDown={e=>{if(e.defaultPrevented||e.ctrlKey||e.altKey||e.metaKey||e.nativeEvent.isComposing||e.nativeEvent.keyCode===229)return;
      const step=e.shiftKey?40:10;const next=e.key==='ArrowLeft'?width+step:e.key==='ArrowRight'?width-step:e.key==='Home'?min:e.key==='End'?max:null;
      if(next===null)return;e.preventDefault();onChange(next);}}/>;
}
