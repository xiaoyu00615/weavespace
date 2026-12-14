import {useRef} from 'react';
import {BINARY_PREVIEW_EXTENSIONS} from '../../../../packages/contracts/readonly-preview.ts';
import {useQuickFile} from '../state/QuickFileContext';
export function QuickComparisonPicker(){
 const input=useRef<HTMLInputElement>(null),quick=useQuickFile();
 return <>
  <button type="button" className="chip" onClick={()=>input.current?.click()}>独立图片对比</button>
  <input ref={input} type="file" multiple accept={BINARY_PREVIEW_EXTENSIONS.join(',')} className="quick__comparison-input" aria-label="选择独立对比图片" onChange={e=>{
   const files=Array.from(e.currentTarget.files??[]);e.currentTarget.value='';
   if(files.length)void quick.compareFiles(files);
  }}/>
 </>;
}
