import {useEffect,useRef,useState} from 'react';
import {resourceRequestKey,type ResourceReference} from '../../../../packages/contracts/resource-view.ts';
import {useWorkspace} from '../state/WorkspaceContext';
import {useCapabilities} from '../capabilities/CapabilityContext';
import {useProjectPreview} from '../state/ProjectPreviewContext';
import {useQuickFile} from '../state/QuickFileContext';
import {resourcePaneScope} from './pane-resource-state.ts';
import {comparisonCandidates} from './compare-candidates.ts';
import {useResourcePanes} from './ResourcePaneContext';
import './resource-compare.css';

function Picker(){
 const {state}=useWorkspace(),{resolveViewer}=useCapabilities(),resources=useResourcePanes(),preview=useProjectPreview(),quick=useQuickFile();
 const [expanded,setExpanded]=useState(false),[selected,setSelected]=useState<readonly ResourceReference[]>([]),[filter,setFilter]=useState(''),[busy,setBusy]=useState(false),[message,setMessage]=useState('');
 const pending=useRef<AbortController|null>(null);
 useEffect(()=>()=>{pending.current?.abort();pending.current=null;},[]);
 const candidates=expanded?comparisonCandidates(state,ext=>{const v=resolveViewer(ext);return v.ok?v.providerId:null;},resources.admitted):[];
 const valid=selected.every(ref=>candidates.some(c=>resourceRequestKey(c)===resourceRequestKey(ref)));
 const toggle=(ref:ResourceReference)=>setSelected(old=>old.some(r=>resourceRequestKey(r)===resourceRequestKey(ref))?old.filter(r=>resourceRequestKey(r)!==resourceRequestKey(ref)):old.length<4?[...old,ref]:old);
 async function open(){
  if(pending.current||!valid||selected.length<2)return;
  const operation=new AbortController();pending.current=operation;setBusy(true);setMessage('');
  try{
   const result=await resources.compare(selected,operation.signal);
   if(pending.current!==operation)return;
   if(result==='opened'){preview.close();quick.deactivate();setSelected([]);setExpanded(false);}
   else setMessage(result==='cancelled'?'对比已取消，原布局保留。':result==='denied'?'无法建立对比布局，请检查项目授权及窗格上限。':'图片读取或资源预算预检失败，原布局保留。');
  }catch{if(pending.current===operation)setMessage('对比失败，未完成的资源已释放。');}
  finally{if(pending.current===operation){pending.current=null;setBusy(false);}}
 }
 return <section className="resource-compare" aria-label="多图对比选择区">
  <button type="button" className="chip chip--tiny" aria-expanded={expanded} disabled={busy} onClick={()=>{setExpanded(v=>!v);setMessage('');}}>多图对比</button>
  {expanded&&<>
   <p>当前项目已加载图片 · 选 2–4 张 · 保留原窗格</p>
   <input type="search" aria-label="筛选对比图片" value={filter} disabled={busy} onChange={e=>setFilter(e.target.value)}/>
   <div className="resource-compare__list">
    {candidates.filter(ref=>ref.path.toLowerCase().includes(filter.toLowerCase())).map(ref=>{
     const key=resourceRequestKey(ref),index=selected.findIndex(r=>resourceRequestKey(r)===key);
     return <label key={key} title={ref.path}><input type="checkbox" aria-label={'选择对比 '+ref.path} checked={index>=0} disabled={busy||index<0&&selected.length>=4} onChange={()=>toggle(ref)}/><span>{index>=0?(index+1)+'. ':''}{ref.path}</span></label>;
    })}
   </div>
   <div className="resource-compare__actions">
    <button type="button" className="chip chip--tiny" disabled={busy||!selected.length} onClick={()=>setSelected([])}>清空</button>
    <button type="button" className="chip chip--tiny" disabled={busy||selected.length<2||!valid} onClick={()=>void open()}>对比 {selected.length} 张</button>
    {busy&&<button type="button" className="chip chip--tiny" onClick={()=>pending.current?.abort()}>取消</button>}
   </div>
   {busy&&<p role="status">正在预检图片资源…</p>}
   {!valid&&<p role="alert">选择已失效，请清空后重新选择。</p>}
   {message&&<p role="alert">{message}</p>}
  </>}
 </section>;
}
export function ResourceComparisonPicker(){
 const {state}=useWorkspace(),scope=resourcePaneScope(state);
 return scope?<Picker key={scope}/>:null;
}
