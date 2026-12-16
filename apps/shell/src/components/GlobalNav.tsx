import {useMemo,useState} from 'react';
import {useTrash} from '../state/TrashContext.tsx';
import {useWorkspace} from '../state/WorkspaceContext';
import {useCapabilities,usePrimaryPages} from '../capabilities/CapabilityContext';
import {getBrowserPreferenceStorage} from '../preferences/workbench-preferences.ts';
import {readNavigationPreferences,writeNavigationPreferences} from '../preferences/navigation-preferences.ts';
import {projectNavigationItems,RAIL_GLYPHS,type NavigationGlyph,type NavigationPreferenceItem,type NavigationRow} from '../navigation/navigation-model.ts';
import {NavigationSettings} from './NavigationSettings.tsx';

function RailIcon({name}:{name:NavigationGlyph}){
 return <svg className="nav__icon" viewBox="0 0 16 16" width="18" height="18" aria-hidden="true" focusable="false">
  <path d={RAIL_GLYPHS[name]} fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round"/>
 </svg>;
}

/** 左侧导航只渲染统一投影；路由、启停与业务状态仍归现有宿主所有。 */
export function GlobalNav({onOpenCommands}:{onOpenCommands:()=>void}){
 const {state,dispatch}=useWorkspace();
 const {badge}=useTrash();
 const {registry,revision,ready}=useCapabilities();
 const activePages=usePrimaryPages();
 const installedPages=useMemo(()=>ready?registry.installedPrimaryPages():[],[registry,revision,ready]);
 const storage=useMemo(()=>getBrowserPreferenceStorage(),[]);
 const [preferences,setPreferences]=useState<readonly NavigationPreferenceItem[]>(()=>readNavigationPreferences(getBrowserPreferenceStorage()));
 const rows=useMemo(()=>projectNavigationItems(activePages,installedPages,preferences),[activePages,installedPages,preferences]);
 const defaultRows=useMemo(()=>projectNavigationItems(activePages,installedPages,[]),[activePages,installedPages]);
 const collapsed=state.navCollapsed;
 const commitNavigation=(next:readonly NavigationPreferenceItem[])=>{
  const allowed=defaultRows.filter(row=>row.configurable).map(row=>row.key);
  if(!writeNavigationPreferences(storage,next,allowed))return {ok:false};
  setPreferences(next);
  const projected=projectNavigationItems(activePages,installedPages,next);
  const previous=rows.find(row=>row.navKey===state.navKey);
  const current=projected.find(row=>row.navKey===state.navKey);
  if(previous?.available&&previous.visible&&current?.available&&!current.visible){
   dispatch({type:'SET_NAV_KEY',key:'projects'});
   return {ok:true,focusId:'workbench-nav-projects'};
  }
  return {ok:true};
 };
 function renderItem(item:NavigationRow){
  const active=state.navKey===item.navKey;
  const count=item.key==='trash'&&badge!==null&&badge>0?badge:null;
  const label=count===null?item.title:item.title+'，'+count+' 条回收记录';
  return <li key={item.key}>
   <button type="button"
    id={item.kind==='core'?'workbench-nav-'+item.key:undefined}
    data-primary-nav={item.kind==='plugin'?item.key:undefined}
    className={active?'nav__item nav__item--active':'nav__item'}
    aria-current={active?'page':undefined}
    aria-label={label}
    aria-description={item.hint}
    title={count===null?item.title:item.title+'（'+count+'）'}
    onClick={()=>dispatch({type:'SET_NAV_KEY',key:item.navKey})}>
    {item.glyph?<RailIcon name={item.glyph}/>:<svg className="nav__icon" viewBox="0 0 16 16" width="18" height="18" aria-hidden="true" focusable="false"><path d={item.iconPath??'M3 3H13V13H3Z M3 6H13'} fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round"/></svg>}
    <span className="nav__label" aria-hidden="true">{item.title}</span>
    {count!==null&&<span className="nav__count" aria-hidden="true">{count>99?'99+':count}</span>}
   </button>
  </li>;
 }
 return <nav className={collapsed?'nav nav--collapsed':'nav'} aria-label="全局导航">
  <div className="nav__brand" title="织界 WeaveSpace">
   <span className="nav__mark" aria-hidden="true">
    <svg viewBox="0 0 20 20" width="20" height="20" focusable="false"><path d="M4 6h12M4 14h12M6 4v4m0 3v5M10 4v2m0 3v7m4-12v4m0 3v5M4 10h3m5 0h4" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round"/></svg>
   </span>
   <span className="nav__brand-name">织界</span>
  </div>
  <ul className="nav__list" id="shell-navigation-items">
   {rows.filter(row=>row.position==='top'&&row.visible).map(renderItem)}
  </ul>
  <button type="button" className="nav__item" id="workbench-command-trigger"
   aria-label="命令面板" aria-haspopup="dialog" title="命令面板 · Ctrl/⌘+Shift+P" onClick={onOpenCommands}>
   <RailIcon name="commands"/><span className="nav__label" aria-hidden="true">命令面板</span>
  </button>
  <NavigationSettings rows={rows} defaultRows={defaultRows} activePages={activePages} installedPages={installedPages} onCommit={commitNavigation}/>
  <button type="button" className="nav__toggle nav__item" onClick={()=>dispatch({type:'TOGGLE_NAV'})}
   aria-expanded={!collapsed} aria-controls="shell-navigation-items shell-navigation-bottom-items"
   aria-label={collapsed?'展开导航':'折叠导航'} title={collapsed?'展开导航':'折叠导航'}>
   <RailIcon name={collapsed?'expand':'collapse'}/><span className="nav__label" aria-hidden="true">收起导航</span>
  </button>
  <ul className="nav__list nav__list--bottom" id="shell-navigation-bottom-items">
   {rows.filter(row=>row.position==='bottom'&&row.visible).map(renderItem)}
  </ul>
 </nav>;
}
