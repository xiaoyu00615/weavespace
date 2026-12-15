import {useId,useLayoutEffect,useMemo,useRef,useState} from 'react';
import type {NavigationPageSource,NavigationPreferenceItem,NavigationRow,NavigationGlyph} from '../navigation/navigation-model.ts';
import {projectNavigationItems,RAIL_GLYPHS} from '../navigation/navigation-model.ts';
import './navigation-settings.css';

type CommitResult={readonly ok:boolean;readonly focusId?:string};
interface Props{
 readonly rows:readonly NavigationRow[];
 readonly defaultRows:readonly NavigationRow[];
 readonly activePages:readonly NavigationPageSource[];
 readonly installedPages:readonly NavigationPageSource[];
 onCommit(items:readonly NavigationPreferenceItem[]):CommitResult;
}
function makeDraft(rows:readonly NavigationRow[]):NavigationPreferenceItem[]{
 return rows.filter(row=>row.configurable).map(row=>({key:row.key,position:row.position,hidden:row.hidden}));
}
function RailIcon({name}:{name:NavigationGlyph}){
 return <svg className="nav__icon ws-navigation-settings__icon" viewBox="0 0 16 16" width="18" height="18" aria-hidden="true" focusable="false">
  <path d={RAIL_GLYPHS[name]} fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round"/>
 </svg>;
}
function focusable(node:HTMLElement|null):node is HTMLElement{
 return !!node&&node.isConnected&&node.getClientRects().length>0&&!node.matches(':disabled')&&!node.closest('[hidden],[inert]')&&getComputedStyle(node).visibility!=='hidden';
}
export function NavigationSettings({rows,defaultRows,activePages,installedPages,onCommit}:Props){
 const id=useId(),titleId=id+'-title';
 const dialog=useRef<HTMLDialogElement>(null),trigger=useRef<HTMLButtonElement>(null);
 const origin=useRef<HTMLElement|null>(null),focusAfterClose=useRef<string|null>(null);
 const [open,setOpen]=useState(false),[draft,setDraft]=useState<NavigationPreferenceItem[]>([]),[error,setError]=useState('');
 const draftRows=useMemo(()=>projectNavigationItems(activePages,installedPages,draft),[activePages,installedPages,draft]);
 const topRows=draftRows.filter(row=>row.position==='top'),bottomRows=draftRows.filter(row=>row.position==='bottom');
 function openDialog(){
  const node=dialog.current;if(!node||node.open)return;
  if(Array.from(document.querySelectorAll('dialog[open],[aria-modal="true"],[role="menu"]')).some(other=>other!==node&&other.getClientRects().length>0&&!other.closest('[hidden],[inert]')))return;
  origin.current=document.activeElement instanceof HTMLElement?document.activeElement:trigger.current;
  setDraft(makeDraft(rows));setError('');
  try{node.showModal();setOpen(true);}catch{origin.current=null;setError('无法打开导航设置。');}
 }
 function closeDialog(){if(dialog.current?.open)dialog.current.close();}
 function restoreFocus(){
  const focusId=focusAfterClose.current;focusAfterClose.current=null;
  const previous=origin.current;origin.current=null;
  requestAnimationFrame(()=>{
   const target=focusId?document.getElementById(focusId):previous;
   if(focusable(target))target.focus({preventScroll:true});
   else if(focusable(trigger.current))trigger.current.focus({preventScroll:true});
  });
 }
 useLayoutEffect(()=>{
  if(open&&dialog.current?.open){
   const first=dialog.current.querySelector<HTMLInputElement>('input:not(:disabled)');
   (first??dialog.current.querySelector<HTMLButtonElement>('button'))?.focus({preventScroll:true});
  }
 },[open]);
 function canMove(key:string,delta:-1|1):boolean{
  const item=draft.find(row=>row.key===key);if(!item)return false;
  const group=draft.filter(row=>row.position===item.position),index=group.findIndex(row=>row.key===key);
  return index+delta>=0&&index+delta<group.length;
 }
 function move(key:string,delta:-1|1){
  setDraft(current=>{
   const item=current.find(row=>row.key===key);if(!item)return current;
   const group=current.filter(row=>row.position===item.position),index=group.findIndex(row=>row.key===key),other=group[index+delta];
   if(!other)return current;
   const a=current.findIndex(row=>row.key===key),b=current.findIndex(row=>row.key===other.key),next=[...current];
   [next[a],next[b]]=[next[b],next[a]];return next;
  });
 }
 function moveGroup(key:string){
  setDraft(current=>{
   const item=current.find(row=>row.key===key);if(!item)return current;
   const position:NavigationPreferenceItem['position']=item.position==='top'?'bottom':'top',rest=current.filter(row=>row.key!==key);
   const moved={...item,position};
   const top=rest.filter(row=>row.position==='top'),bottom=rest.filter(row=>row.position==='bottom');
   if(position==='top')top.push(moved);else bottom.push(moved);
   return [...top,...bottom];
  });
 }
 function toggleVisible(key:string,visible:boolean){
  setDraft(current=>current.map(item=>item.key===key?{...item,hidden:!visible}:item));
 }
 function save(){
  try{
   const result=onCommit(draft);
   if(!result.ok){setError('无法保存导航设置。原有导航配置未改变，请检查本机存储后重试。');return;}
   focusAfterClose.current=result.focusId??null;closeDialog();
  }catch{setError('保存导航设置失败，原有配置保持不变。');}
 }
 function renderRows(group:readonly NavigationRow[]){
  return group.map(row=><div className="ws-navigation-settings__row" key={row.key} data-navigation-setting={row.key} data-navigation-available={row.available?'true':'false'}>
   <div className="ws-navigation-settings__identity">
    {row.glyph?<RailIcon name={row.glyph}/>:<svg className="nav__icon ws-navigation-settings__icon" viewBox="0 0 16 16" width="18" height="18" aria-hidden="true"><path d={row.iconPath??'M3 3H13V13H3Z M3 6H13'} fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round"/></svg>}
    <span className="ws-navigation-settings__name">{row.title}</span>
    {!row.available&&<span className="ws-navigation-settings__status">未启用</span>}
    {row.protected&&<span className="ws-navigation-settings__status">受保护</span>}
    {!row.configurable&&!row.protected&&<span className="ws-navigation-settings__status">默认</span>}
   </div>
   <div className="ws-navigation-settings__actions">
    {row.canHide?<label className="ws-navigation-settings__visibility"><input type="checkbox" checked={!row.hidden} aria-label={'显示'+row.title} data-navigation-visible={row.key} onChange={event=>toggleVisible(row.key,event.currentTarget.checked)}/><span>显示</span></label>:<span className="ws-navigation-settings__locked" aria-label="不可隐藏"><span aria-hidden="true">锁定</span></span>}
    {row.canReorder&&<><button type="button" className="ws-navigation-settings__small" data-navigation-move-up={row.key} disabled={!canMove(row.key,-1)} onClick={()=>move(row.key,-1)} aria-label={'上移'+row.title}>↑</button><button type="button" className="ws-navigation-settings__small" data-navigation-move-down={row.key} disabled={!canMove(row.key,1)} onClick={()=>move(row.key,1)} aria-label={'下移'+row.title}>↓</button></>}
    {row.canMoveGroup&&<button type="button" className="ws-navigation-settings__move-group" data-navigation-move-group={row.key} onClick={()=>moveGroup(row.key)}>{row.position==='top'?'移到底部':'移到顶部'}</button>}
   </div>
  </div>);
 }
 return <>
  <button ref={trigger} type="button" className="nav__item" id="workbench-navigation-settings"
   aria-label="导航设置" aria-haspopup="dialog" aria-expanded={open} title="导航设置" onClick={openDialog}>
   <RailIcon name="settings"/><span className="nav__label" aria-hidden="true">导航设置</span>
  </button>
  <dialog ref={dialog} className="ws-navigation-settings" aria-modal="true" aria-labelledby={titleId}
   onCancel={event=>{event.preventDefault();closeDialog();}}
   onClose={()=>{setOpen(false);setError('');restoreFocus();}}
   onClick={event=>{if(event.target===event.currentTarget)closeDialog();}}>
   <div className="ws-navigation-settings__panel">
    <header className="ws-navigation-settings__header">
     <h2 id={titleId}>导航设置</h2>
     <button type="button" className="ws-navigation-settings__close" aria-label="关闭导航设置" onClick={closeDialog}>×</button>
    </header>
    <div className="ws-navigation-settings__body">
     <section className="ws-navigation-settings__group" aria-label="顶部入口">
      <h3>顶部入口</h3>{renderRows(topRows)}
     </section>
     <section className="ws-navigation-settings__group" aria-label="底部入口">
      <h3>底部入口</h3>{renderRows(bottomRows)}
     </section>
     {error&&<p className="ws-navigation-settings__error" role="alert">{error}</p>}
    </div>
    <footer className="ws-navigation-settings__footer">
     <button type="button" className="ws-navigation-settings__reset" onClick={()=>setDraft(makeDraft(defaultRows))}>恢复默认</button>
     <span className="ws-navigation-settings__spacer"/>
     <button type="button" className="ws-navigation-settings__cancel" onClick={closeDialog}>取消</button>
     <button type="button" className="ws-navigation-settings__save" onClick={save}>完成</button>
    </footer>
   </div>
  </dialog>
 </>;
}
