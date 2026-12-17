import type {PageRegionAllowedCapability,PageRegionCapability,PageRegionPlacement} from './page-regions.ts';
import {PAGE_REGION_LIMITS} from './page-regions.ts';

/** Stable workbench targets; no runtime, render or plugin dependencies. */
export const WORKBENCH_PAGE_KEY='plugin:weavespace.project-workbench:projects';
export const WORKBENCH_SIDE_REGION='side-dock';
export const WORKBENCH_BOTTOM_REGION='bottom-dock';
export const WORKBENCH_SIDE_PLACEMENTS:readonly PageRegionPlacement[]=Object.freeze([Object.freeze({pageKey:WORKBENCH_PAGE_KEY,regionId:WORKBENCH_SIDE_REGION})]);
export const WORKBENCH_BOTTOM_PLACEMENTS:readonly PageRegionPlacement[]=Object.freeze([Object.freeze({pageKey:WORKBENCH_PAGE_KEY,regionId:WORKBENCH_BOTTOM_REGION})]);
export const WORKBENCH_REGIONS:PageRegionCapability=Object.freeze({
 apiVersion:1,pageId:'projects',
 regions:Object.freeze([
  Object.freeze({id:WORKBENCH_SIDE_REGION,role:'side-dock' as const,layout:'tabs' as const,order:0,capacity:PAGE_REGION_LIMITS.sideDock,allowedCapabilities:Object.freeze(['workspace.side-panel' as const])}),
  Object.freeze({id:WORKBENCH_BOTTOM_REGION,role:'bottom-dock' as const,layout:'tabs' as const,order:10,capacity:PAGE_REGION_LIMITS.bottomDock,allowedCapabilities:Object.freeze(['workspace.bottom-panel' as const])}),
 ]),
});

/** Stable identities shared by built-in panel implementations and the catalog. */
export const WORKBENCH_PANEL_IDENTITIES=Object.freeze({
 workspaceSummary:Object.freeze({pluginId:'weavespace.workspace-summary',contributionLocalId:'pane-summary',capability:'workspace.side-panel' as const}),
 aiChat:Object.freeze({pluginId:'weavespace.ai-chat',contributionLocalId:'ai-chat',capability:'workspace.side-panel' as const}),
 dockStatus:Object.freeze({pluginId:'weavespace.dock-status',contributionLocalId:'workspace-status',capability:'workspace.bottom-panel' as const}),
 terminal:Object.freeze({pluginId:'weavespace.terminal',contributionLocalId:'terminal',capability:'workspace.bottom-panel' as const}),
});
export interface WorkbenchCatalogPlacementDeclaration extends PageRegionPlacement {
 readonly pluginId:string;
 readonly contributionLocalId:string;
 readonly capability:PageRegionAllowedCapability;
 readonly apiVersion:1;
}
/** Static, trusted declarations remain visible while a local plugin is inactive. */
export const WORKBENCH_CATALOG_PLACEMENTS:readonly WorkbenchCatalogPlacementDeclaration[]=Object.freeze([
 Object.freeze({...WORKBENCH_PANEL_IDENTITIES.workspaceSummary,apiVersion:1 as const,...WORKBENCH_SIDE_PLACEMENTS[0]}),
 Object.freeze({...WORKBENCH_PANEL_IDENTITIES.aiChat,apiVersion:1 as const,...WORKBENCH_SIDE_PLACEMENTS[0]}),
 Object.freeze({...WORKBENCH_PANEL_IDENTITIES.dockStatus,apiVersion:1 as const,...WORKBENCH_BOTTOM_PLACEMENTS[0]}),
 Object.freeze({...WORKBENCH_PANEL_IDENTITIES.terminal,apiVersion:1 as const,...WORKBENCH_BOTTOM_PLACEMENTS[0]}),
]);
