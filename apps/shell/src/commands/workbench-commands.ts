import type { CommandAction, CommandId, CommandScope, PaletteKey, WorkbenchCommand } from './command-types.ts';

type Descriptor = {
  readonly id: CommandId;
  readonly aliases: readonly string[];
  readonly label: (scope: CommandScope) => string;
  readonly unavailable: (scope: CommandScope) => string | undefined;
  readonly action: CommandAction;
};
const currentPage = (key: CommandScope['navKey']) => (scope: CommandScope) =>
  scope.navKey === key ? '已在当前页面' : undefined;
const projectsOnly = (scope: CommandScope) => scope.navKey !== 'projects' ? '仅在项目工作台可用' : scope.projectWorkbenchAvailable===false?'项目工作台暂不可用':undefined;
const catalog: readonly Descriptor[] = [
  {id:'navigate.projects',label:()=> '打开项目',aliases:['projects','project','项目'],unavailable:currentPage('projects'),action:{type:'SET_NAV_KEY',key:'projects'}},
  {id:'navigate.trash',label:()=> '打开回收区',aliases:['trash','recycle','回收区'],unavailable:s=>s.trashAvailable===true?currentPage('trash')(s):'回收区页面未启用',action:{type:'SET_NAV_KEY',key:'trash'}},
  {id:'navigate.plugins',label:()=> '打开插件管理',aliases:['plugins','extensions','插件'],unavailable:currentPage('plugins'),action:{type:'SET_NAV_KEY',key:'plugins'}},
  {id:'navigate.diagnostics',label:()=> '打开诊断',aliases:['diagnostics','status','诊断'],unavailable:s=>s.diagnosticsAvailable===true?currentPage('diagnostics')(s):'诊断页面未启用',action:{type:'SET_NAV_KEY',key:'diagnostics'}},
  {id:'layout.navigation',label:s=>s.navCollapsed?'展开导航栏':'折叠导航栏',aliases:['toggle navigation','nav','导航栏'],unavailable:()=>undefined,action:{type:'TOGGLE_NAV'}},
  {id:'layout.project-sidebar',label:s=>s.treeCollapsed?'展开项目区':'折叠项目区',aliases:['project sidebar','tree','项目区'],unavailable:projectsOnly,action:{type:'TOGGLE_TREE'}},
  {id:'layout.context-panel',label:s=>s.auxCollapsed?'展开辅助面板':'折叠辅助面板',aliases:['context panel','auxiliary','辅助面板'],unavailable:projectsOnly,action:{type:'TOGGLE_AUX'}},
];
export function listWorkbenchCommands(scope: CommandScope): WorkbenchCommand[] {
  return catalog.map(d=>{
    const reason=d.unavailable(scope);
    return {id:d.id,label:d.label(scope),aliases:[...d.aliases],enabled:reason===undefined,...(reason?{reason}:{})};
  });
}
export function searchWorkbenchCommands(rows: readonly WorkbenchCommand[], query: string): WorkbenchCommand[] {
  const terms=query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return rows.filter(row=>{
    const text=[row.id,row.label,...row.aliases].join(' ').toLowerCase();
    return terms.every(term=>text.includes(term));
  });
}
export function resolveWorkbenchAction(scope: CommandScope,id: string): CommandAction | null {
  const d=catalog.find(row=>row.id===id);
  return !d||d.unavailable(scope)!==undefined?null:{...d.action};
}
export function nextCommandId(rows: readonly WorkbenchCommand[],current: string|null,delta: 1|-1): CommandId|null {
  const enabled=rows.filter(row=>row.enabled);
  if(!enabled.length)return null;
  const index=enabled.findIndex(row=>row.id===current);
  return enabled[index<0?(delta===1?0:enabled.length-1):(index+delta+enabled.length)%enabled.length].id;
}
export function acceptsPaletteShortcut(event: PaletteKey, blocked: boolean): boolean {
  return !blocked&&!event.defaultPrevented&&!event.repeat&&!event.isComposing&&event.keyCode!==229
    &&!event.altKey&&event.shiftKey&&event.ctrlKey!==event.metaKey&&event.key.toLowerCase()==='p';
}

/** Consume a reserved shortcut even when a competing modal prevents opening the palette. */
export function consumePaletteShortcut(
  event: PaletteKey & { preventDefault(): void },
  paletteOpen: boolean,
  blocked: boolean,
  open: () => void,
): boolean {
  if (!acceptsPaletteShortcut(event, false)) return false;
  event.preventDefault();
  if (!paletteOpen && !blocked) open();
  return true;
}
