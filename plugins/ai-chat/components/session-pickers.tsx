
import {useEffect,useRef,useState,type ReactNode} from 'react';
import {ChatActionButton,ChatIcon} from './chat-action.tsx';
import type {AiProfile,AiProject} from '../../../packages/contracts/ai-client.ts';
import type {SessionTitleView} from '../../../packages/contracts/ai-session-title-view.ts';
import {buildSessionNavigation,filterModelNavigation,normalizeSessionTitle} from '../session-navigation.ts';
function Picker({label,value,onChange,disabled,placeholder,children,search,onSearch,note,selectedTitle}:{label:string;value:string;onChange(v:string):void;disabled:boolean;placeholder:string;children:ReactNode;search:string;onSearch(v:string):void;note?:string;selectedTitle?:string}){
 const [open,setOpen]=useState(false),button=useRef<HTMLButtonElement>(null),input=useRef<HTMLInputElement>(null),root=useRef<HTMLDivElement>(null);
 const compact=label!=='模型';
 useEffect(()=>{if(open&&!disabled)input.current?.focus();},[open,disabled]);
 useEffect(()=>{if(disabled){setOpen(false);onSearch('');}},[disabled]);
 const close=()=>{setOpen(false);onSearch('');button.current?.focus();};
 useEffect(()=>{
  if(!open)return;
  const dismiss=(e:PointerEvent)=>{if(e.target instanceof Node&&!root.current?.contains(e.target)){setOpen(false);onSearch('');}};
  document.addEventListener('pointerdown',dismiss,true);
  return()=>document.removeEventListener('pointerdown',dismiss,true);
 },[open,onSearch]);
 return <div ref={root} className={compact?"ws-ai-picker ws-ai-picker--compact":"ws-ai-picker"} data-ai-picker={label} onKeyDown={e=>{if(open&&e.key==='Escape'&&!e.nativeEvent.isComposing&&e.nativeEvent.keyCode!==229){e.stopPropagation();e.preventDefault();close();}}}>
  <div className="ws-ai-picker__row"><label>{compact?<ChatIcon name={label==='项目'?'folder':'message'}/>:<span>{label}</span>}<select aria-label={label} title={selectedTitle} value={value} disabled={disabled} onChange={e=>{onChange(e.target.value);if(open)close();}}><option value="">{placeholder}</option>{children}</select></label>
   <ChatActionButton buttonRef={button} icon="search" label={'搜索'+label} aria-expanded={open} disabled={disabled} onClick={()=>open?close():setOpen(true)}/></div>
  {open&&<div className="ws-ai-picker__search"><input ref={input} aria-label={'搜索'+label} value={search} maxLength={128} placeholder={'搜索'+label+'…'} onChange={e=>onSearch(e.target.value)} onKeyDown={e=>{if(e.key==='Enter'&&!e.nativeEvent.isComposing&&e.nativeEvent.keyCode!==229)e.preventDefault();}}/>{note&&<span role="status">{note}</span>}</div>}
 </div>;
}
export function ProjectPicker({projects,value,disabled,onChange,placeholder}:{projects:readonly AiProject[];value:string;disabled:boolean;onChange(v:string):void;placeholder:string}){
 const [q,setQ]=useState('');const rows=projects.filter(p=>p.projectId===value||q.trim().normalize('NFKC').toLowerCase().split(/\s+/).every(t=>(p.name+' '+p.projectId).normalize('NFKC').toLowerCase().includes(t)));
 return <Picker label="项目" value={value} disabled={disabled} onChange={onChange} placeholder={placeholder} search={q} onSearch={setQ}>{rows.map(p=><option key={p.projectId} value={p.projectId} title={p.name+' · '+p.projectId}>{p.name}{projects.filter(x=>x.name===p.name).length>1?' · '+p.projectId:''}</option>)}</Picker>;
}
export function SessionPicker({ids,titles,recent,value,disabled,onChange,loading}:{ids:readonly string[];titles:readonly SessionTitleView[];recent:readonly string[];value:string;disabled:boolean;onChange(v:string):void;loading:boolean}){
 const [q,setQ]=useState('');
 const names=titles.flatMap(t=>t.status==='ready'&&t.title!==null?[{sessionId:t.sessionId,title:t.title}]:[]);
 const all=buildSessionNavigation(ids,names,recent),matched=buildSessionNavigation(ids,names,recent,q);
 const rows=all.filter(r=>r.sessionId===value||matched.some(m=>m.sessionId===r.sessionId));
 return <Picker label="会话" value={value} disabled={disabled} onChange={onChange} placeholder="选择会话" search={q} onSearch={setQ} note={loading?'正在读取标题，搜索结果尚不完整':q&&matched.length===0?'未找到已确认的匹配项':undefined}>{rows.map(r=><option key={r.sessionId} value={r.sessionId} title={r.label+' · '+r.hint}>{r.label}{all.filter(x=>x.label===r.label).length>1?' · '+r.hint:''}</option>)}</Picker>;
}
export function ModelPicker({profiles,value,disabled,onChange}:{profiles:readonly AiProfile[];value:string;disabled:boolean;onChange(v:string):void}){
 const [q,setQ]=useState('');const all=filterModelNavigation(profiles),matched=filterModelNavigation(profiles,q),rows=all.filter(p=>p.id===value||matched.some(m=>m.id===p.id));
 const full=(p:AiProfile)=>[p.label,p.providerName,p.model,p.id].filter(Boolean).join(' · ');
 const option=(p:AiProfile)=><option key={p.id} value={p.id} label={all.filter(x=>x.label===p.label).length>1?full(p):p.label} title={full(p)}>{full(p)}</option>;
 const selected=all.find(p=>p.id===value);
 return <Picker label="模型" selectedTitle={selected?full(selected):undefined} value={value} disabled={disabled} onChange={onChange} placeholder="选择模型" search={q} onSearch={setQ} note={q&&matched.length===0?'未找到匹配模型':undefined}>{rows.filter(p=>!p.providerId).map(option)}{[...new Map(rows.filter(p=>p.providerId).map(p=>[p.providerId!,p.providerName??p.providerId!])).entries()].map(([id,name])=><optgroup key={id} label={name}>{rows.filter(p=>p.providerId===id).map(option)}</optgroup>)}</Picker>;
}
export function SessionRename({row,disabled,onRename}:{row:SessionTitleView|undefined;disabled:boolean;onRename(title:string):Promise<boolean>}){
 const [open,setOpen]=useState(false),[draft,setDraft]=useState(''),[saving,setSaving]=useState(false),[error,setError]=useState('');
 const trigger=useRef<HTMLButtonElement>(null),field=useRef<HTMLInputElement>(null),admitted=useRef(false);
 useEffect(()=>{if(open)field.current?.focus();},[open]);
 const close=()=>{setOpen(false);setError('');requestAnimationFrame(()=>trigger.current?.focus());};
 const title=normalizeSessionTitle(draft);
 return <div className="ws-ai-rename">
  <ChatActionButton buttonRef={trigger} icon="pencil" label="重命名会话" legacyText="改名" disabled={disabled||row?.status!=='ready'||row.revision>=64} onClick={()=>{setDraft(row?.status==='ready'?row.title??'':'');setError('');setOpen(true);}}/>
  {open&&<form className="ws-ai-rename__form" aria-label="重命名会话" onKeyDown={e=>{if(e.key==='Escape'&&!saving&&!e.nativeEvent.isComposing){e.preventDefault();e.stopPropagation();close();}}} onSubmit={async e=>{e.preventDefault();if(disabled||saving||admitted.current||!title||row?.status!=='ready'||title===row.title)return;admitted.current=true;setSaving(true);setError('');try{if(await onRename(title))close();else setError('保存未确认，请核对标题后再提交。');}catch{setError('保存未确认，请核对标题后再提交。');}finally{admitted.current=false;setSaving(false);}}}>
   <input ref={field} aria-label="会话标题" maxLength={160} value={draft} disabled={saving} onChange={e=>setDraft(e.target.value)}/>
   <button type="submit" disabled={disabled||saving||!title||row?.status!=='ready'||title===row.title}>保存标题</button><button type="button" disabled={saving} onClick={close}>取消</button>
   {error&&<span role="status">{error}</span>}
  </form>}
 </div>;
}
