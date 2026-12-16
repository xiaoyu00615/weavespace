/** Pure, bounded metadata contract for page-owned feature regions. */
export const PAGE_REGION_CAPABILITY = 'workspace.page-region' as const;

export const PAGE_REGION_LIMITS = Object.freeze({
  perPage: 2,
  sideDock: 32,
  bottomDock: 4,
  placementsPerContribution: 8,
});

export type PageRegionRole = 'side-dock' | 'bottom-dock';
export type PageRegionAllowedCapability =
  | 'workspace.side-panel'
  | 'workspace.bottom-panel';

/** Serializable declaration owned by one active primary page. */
export interface PageRegionDescriptor {
  readonly id: string;
  readonly role: PageRegionRole;
  readonly layout: 'tabs';
  readonly order: number;
  readonly capacity: number;
  readonly allowedCapabilities: readonly PageRegionAllowedCapability[];
}

/** A page-region capability is data only; it never contains render code. */
export interface PageRegionCapability {
  readonly apiVersion: 1;
  readonly pageId: string;
  readonly regions: readonly PageRegionDescriptor[];
}

/** Optional placement requested by an existing side/bottom panel contribution. */
export interface PageRegionPlacement {
  readonly pageKey: string;
  readonly regionId: string;
  readonly order?: number;
}
