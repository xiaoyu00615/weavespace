import type {PageRegionCapability,PageRegionPlacement} from './page-regions.ts';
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
