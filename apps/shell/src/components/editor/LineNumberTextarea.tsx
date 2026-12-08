import { useLayoutEffect, useMemo, useRef, useState, type ComponentPropsWithoutRef } from 'react';
import { buildLineNumberModel, logicalLineAt } from './line-number-model';
import { measureLineGutter, type GutterMeasurement } from './measure-line-gutter';
import './editor-line-numbers.css';

type Props=Omit<ComponentPropsWithoutRef<'textarea'>,'value'|'defaultValue'|'wrap'> & {value:string};

/** Presentation only. The textarea stays the sole editable, accessible control. */
export function LineNumberTextarea({value,onChange,onScroll,onSelect,onFocus,onBlur,...props}:Props) {
  const model=useMemo(()=>buildLineNumberModel(value),[value]);
  const area=useRef<HTMLTextAreaElement>(null);
  const mirror=useRef<HTMLDivElement>(null);
  const labels=useRef<HTMLDivElement>(null);
  const [geometry,setGeometry]=useState<GutterMeasurement|null>(null);
  const [current,setCurrent]=useState(1);
  const [focused,setFocused]=useState(false);
  function syncScroll(node:HTMLTextAreaElement) {
    if(labels.current)labels.current.style.transform='translateY('+(-node.scrollTop)+'px)';
  }
  function syncCaret(node:HTMLTextAreaElement) {
    if(model.available)setCurrent(logicalLineAt(node.value,node.selectionStart));
  }
  useLayoutEffect(()=>{
    const node=area.current,measurement=mirror.current;
    if(!model.available||!node||!measurement){setGeometry(null);return;}
    let alive=true;
    const update=()=>{
      if(!alive)return;
      const next=measureLineGutter(node,measurement);
      setGeometry(previous=>{
        if(!next)return previous===null?previous:null;
        if(previous&&previous.lineHeight===next.lineHeight&&previous.tops.length===next.tops.length&&previous.tops.every((top,i)=>top===next.tops[i]))return previous;
        return next;
      });
      syncScroll(node);
      setCurrent(logicalLineAt(node.value,node.selectionStart));
    };
    update();
    const observer=new ResizeObserver(update);
    observer.observe(node);
    document.fonts?.addEventListener('loadingdone',update);
    void document.fonts?.ready.then(update);
    return ()=>{alive=false;observer.disconnect();document.fonts?.removeEventListener('loadingdone',update);};
  },[model]);
  useLayoutEffect(()=>{if(area.current)syncScroll(area.current);},[geometry]);
  const available=model.available&&geometry!==null&&geometry.tops.length===model.lines.length;
  return <div className="ws-line-editor" data-line-numbers={available?'ready':model.available?'measuring':'limited'}>
    {model.available&&<div className="ws-line-editor__gutter" aria-hidden="true" style={{width:'calc('+model.digits+'ch + 18px)'}}>
      <div ref={labels} className="ws-line-editor__labels">
        {available&&geometry.tops.map((top,index)=><span className="ws-line-editor__number" key={index}
          data-line={index+1} data-current={focused&&current===index+1||undefined}
          style={{top,height:geometry.lineHeight,lineHeight:geometry.lineHeight+'px'}}>{index+1}</span>)}
      </div>
    </div>}
    <textarea {...props} ref={area} value={value}
      onChange={event=>{syncCaret(event.currentTarget);onChange?.(event);}}
      onScroll={event=>{syncScroll(event.currentTarget);onScroll?.(event);}}
      onSelect={event=>{syncCaret(event.currentTarget);onSelect?.(event);}}
      onFocus={event=>{setFocused(true);syncCaret(event.currentTarget);onFocus?.(event);}}
      onBlur={event=>{setFocused(false);onBlur?.(event);}} />
    {model.available&&<div ref={mirror} className="ws-line-editor__mirror" aria-hidden="true">
      {model.lines.map((line,index)=><div key={index}>{line||'\u200b'}</div>)}
    </div>}
  </div>;
}
