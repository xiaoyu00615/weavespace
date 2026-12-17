import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { test } from 'node:test';
import { WORKBENCH_PANEL_IDENTITIES } from '../../packages/contracts/project-workbench-regions.ts';
const root=new URL('../../',import.meta.url);
const read=(path:string)=>readFileSync(new URL(path,root),'utf8');
const exists=(path:string)=>existsSync(new URL(path,root));
const host='apps/shell/src/components/side-dock/';
type GeometryInput={shellWidth:number;navWidth:number;leftPreferred:number;rightPreferred:number;leftCollapsed:boolean;rightCollapsed:boolean;projectVisible:boolean;priority?:'left'|'right'};
type Geometry={nav:number;left:number;editor:number;right:number;leftMin:number;leftMax:number;rightMin:number;rightMax:number};
async function geometry():Promise<{computeSideDockGeometry(input:GeometryInput):Geometry}>{
  const url=new URL('apps/shell/src/layout/side-dock-size.ts',root);
  assert.ok(existsSync(url),'UI-F06 cutover missing joint geometry module');
  return import(url.href);
}
const normal:GeometryInput={shellWidth:1280,navWidth:120,leftPreferred:260,rightPreferred:300,leftCollapsed:false,rightCollapsed:false,projectVisible:true};
function budget(g:Geometry,w:number){
  for(const n of [g.nav,g.left,g.editor,g.right,g.leftMin,g.leftMax,g.rightMin,g.rightMax])assert.ok(Number.isFinite(n)&&n>=0);
  assert.equal(g.nav+g.left+g.editor+g.right,w);
  assert.ok(g.leftMin<=g.left&&g.left<=g.leftMax);
  assert.ok(g.rightMin<=g.right&&g.right<=g.rightMax);
  if(w>=700)assert.ok(g.editor>=280);
  if(w>0)assert.ok(g.editor>0);
}
test('C01 generic SideDock is the actual Shell mount; old business host removed',()=>{
  assert.ok(exists(host+'SideDock.tsx'),'UI-F06 cutover missing SideDock.tsx');
  const page=read('apps/shell/src/layout/ProjectWorkbenchPage.tsx');
  assert.match(page,/<SideDock\b/);
  assert.doesNotMatch(read('apps/shell/src/layout/ShellLayout.tsx'),/<SideDock\b/);
  assert.doesNotMatch(read('apps/shell/src/layout/ShellLayout.tsx')+page,/\bAuxPanel\b/);
  assert.equal(exists('apps/shell/src/components/AuxPanel.tsx'),false);
  assert.match(read('apps/shell/src/capabilities/registry.ts'),/collectSidePanels/);
  assert.match(read('apps/shell/src/capabilities/CapabilityContext.tsx'),/useSidePanels/);
  assert.match(read(host+'SideDock.tsx'),/useSidePanels/);
});
test('C02 no fixed business tabs or concrete plugin imports in the generic host',()=>{
  assert.ok(exists(host+'SideDock.tsx'),'UI-F06 cutover missing SideDock.tsx');
  const paths=readdirSync(new URL(host,root)).filter(p=>/\.(tsx?|css)$/.test(p));
  assert.ok(paths.length>=3);
  for(const p of paths){
    const s=read(host+p);
    assert.doesNotMatch(s,/(?:from\s*['"][^'"]*\/plugins\/|weavespace\.workspace-summary|['"](?:ai|tasks|diagnostics|ai-chat|dsh-ai)['"]|AI 辅助|任务与进度|窗格概览|PLACEHOLDER)/);
  }
  assert.doesNotMatch(read(host+'SideDock.tsx'),/SET_AUX_TAB|\.auxTab\b/);
  assert.match(read(host+'SideDock.tsx'),/resolveSidePanelKey/);
});
test('C03 migrated summary owns its view; no mandatory native title in Shell',()=>{
  const m=JSON.parse(read('plugins/workspace-summary/manifest.json'));
  assert.equal(m.id,'weavespace.workspace-summary');
  assert.deepEqual(m.provides,['workspace.side-panel']);
  assert.deepEqual(m.requestedPermissions,[]);
  assert.deepEqual(m.fileExtensions,[]);
  const client=read('plugins/workspace-summary/client.tsx');
  assert.equal(WORKBENCH_PANEL_IDENTITIES.workspaceSummary.pluginId,m.id);
  assert.equal(WORKBENCH_PANEL_IDENTITIES.workspaceSummary.contributionLocalId,'pane-summary');
  assert.equal(WORKBENCH_PANEL_IDENTITIES.workspaceSummary.capability,'workspace.side-panel');
  assert.ok(client.includes('id:WORKBENCH_PANEL_IDENTITIES.workspaceSummary.contributionLocalId'),'client must use the canonical summary identity');
  assert.match(client,/workspace\.side-panel/);
  assert.ok(exists('plugins/workspace-summary/panels/summary-panel.tsx'));
  assert.ok(exists('plugins/workspace-summary/panels/summary-panel.css'));
  const body=read(host+'SidePanelContent.tsx');
  assert.match(body,/SidePanelBoundary/);
  assert.match(body,/renderSidePanelSafely/);
  assert.match(body,/ContextPanelContent/);
  assert.doesNotMatch(body,/<h2\b/);
});
test('C04 default desktop, collapsed widths and independent pages have a single budget',async()=>{
  const d=await geometry();
  const g=d.computeSideDockGeometry(normal);
  budget(g,1280);assert.equal(g.left,260);assert.equal(g.right,300);
  const c=d.computeSideDockGeometry({...normal,leftCollapsed:true,rightCollapsed:true});
  budget(c,1280);assert.equal(c.left,36);assert.equal(c.right,36);
  const page=d.computeSideDockGeometry({...normal,projectVisible:false});
  budget(page,1280);assert.equal(page.left,0);assert.equal(page.right,0);assert.equal(page.editor,1160);
});
test('C05 joint clamp across narrow viewport and extreme preferences',async()=>{
  const d=await geometry();
  for(const w of [240,400,700,1180,1280,1920]){
    for(const priority of ['left','right'] as const){
      for(const leftCollapsed of [false,true])for(const rightCollapsed of [false,true]){
        const x={...normal,shellWidth:w,leftPreferred:2000,rightPreferred:2000,leftCollapsed,rightCollapsed,priority};
        const g=d.computeSideDockGeometry(x);budget(g,w);
        if(!leftCollapsed)assert.ok(g.left<=560);
        if(!rightCollapsed)assert.ok(g.right<=720);
      }
    }
  }
  const narrow=d.computeSideDockGeometry({...normal,shellWidth:700});
  assert.ok(narrow.right>36,'narrow expanded panel must retain space');
});
test('C06 priorities preserve editor reserve and preferred widths on re-expansion',async()=>{
  const d=await geometry();
  const x={...normal,shellWidth:900,leftPreferred:560,rightPreferred:720};
  const l=d.computeSideDockGeometry({...x,priority:'left'});
  const r=d.computeSideDockGeometry({...x,priority:'right'});
  budget(l,900);budget(r,900);
  assert.ok(l.left>r.left);assert.ok(r.right>l.right);
  const large=d.computeSideDockGeometry({...x,shellWidth:2000});
  budget(large,2000);assert.equal(large.left,560);assert.equal(large.right,720);
  assert.equal(x.leftPreferred,560);assert.equal(x.rightPreferred,720);
});
test('C07 no conflicting fixed narrow grid; resize is generic and keyboard-accessible',()=>{
  assert.ok(exists(host+'SideDockResize.tsx'),'UI-F06 cutover missing resize module');
  const css=read('apps/shell/src/styles/shell.css')+read(host+'side-dock.css');
  assert.doesNotMatch(css,/grid-template-columns\s*:[^;{}]*!important/);
  const resize=read(host+'SideDockResize.tsx');
  for(const token of ['separator','aria-valuemin','aria-valuemax','aria-valuenow','onPointerCancel','onLostPointerCapture','onDoubleClick','ArrowLeft','ArrowRight'])assert.ok(resize.includes(token),token);
  assert.match(read('apps/shell/src/layout/ShellLayout.tsx'),/useProjectWorkbenchLayout\(/);
  assert.match(read('apps/shell/src/layout/use-project-workbench-layout.ts'),/computeSideDockGeometry\(/);
});
test('C08 old reducer, command and V1 compatibility remain byte-stable in this increment',()=>{
  const r=read('apps/shell/src/state/workspace-reducer.ts');
  const p=read('apps/shell/src/state/workspace-persistence.ts');
  assert.match(r,/case 'TOGGLE_AUX'/);assert.match(r,/case 'SET_AUX_TAB'/);
  assert.match(p,/const AUX_TABS: readonly AuxTab\[\] = \['ai', 'tasks', 'diagnostics'\]/);
  assert.match(p,/isLegacySnapshotWritable/);
  assert.match(read('apps/shell/src/commands/workbench-commands.ts'),/layout\.context-panel/);
  assert.match(read('apps/shell/src/components/DocumentToolbar.tsx'),/TOGGLE_AUX/);
});


test('C09 disabled selected owner falls back and re-enable does not steal the current selection',()=>{
  const source=read(host+'SideDock.tsx');
  assert.match(source,/if\(ready && requested!==selected\)/);
  assert.match(source,/selection\.select\(selected,false\)/);
  assert.match(source,/setLocalRequested\(selected\)/);
});
