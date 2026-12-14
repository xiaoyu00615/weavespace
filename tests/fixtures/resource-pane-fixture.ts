import {projectResourceReference} from '../../packages/contracts/resource-view.ts';
import type {PaneWorkspace} from '../../apps/shell/src/resource-views/pane-resource-state.ts';
import type {DocTab} from '../../apps/shell/src/state/types.ts';
import type {ProjectSummary} from '../../apps/shell/src/client/client-api.ts';
import {LAYOUT_TREE_VERSION} from '../../apps/shell/src/state/layout-tree.ts';
export const admit=()=>true;
export function reference(path='a.png',anchor='tree:1'){
 const r=projectResourceReference({workspaceKey:'w',projectId:'p',path,anchor,extension:'.png',providerId:'viewer'});
 if(!r)throw Error('fixture');return r;
}
const tab:DocTab={docId:'d',projectId:'p',path:'notes.md',title:'notes.md',extension:'.md',buffer:'unsaved',dirty:true,mode:'live',sessionId:'s',viewId:'h',baseVersion:'v',revision:1,documentState:'EDITING_DIRTY',saving:false,lastStatus:null,errorCode:null};
export function workspace():PaneWorkspace{
 return {layoutTree:{version:LAYOUT_TREE_VERSION,root:{type:'split',nodeId:'split:1',orientation:'horizontal',ratio:.5,children:[{type:'pane',nodeId:'pane:1',groupId:'left'},{type:'pane',nodeId:'pane:2',groupId:'right'}]}},
 viewGroups:{left:{groupId:'left',viewInstanceIds:['vi:d'],activeViewInstanceId:'vi:d',mode:'editor'},right:{groupId:'right',viewInstanceIds:[],activeViewInstanceId:null,mode:'preview'}},
 viewInstances:{'vi:d':{viewInstanceId:'vi:d',groupId:'left',docId:'d',hostViewId:'h'}},tabs:[{...tab}],projects:[{projectId:'p',status:'READY',name:'Project'} as ProjectSummary],
 focusedGroupId:'left',mode:'live',workspaceMode:'multi',workspaceKey:'w',activeProjectId:'p',navKey:'projects'};
}
