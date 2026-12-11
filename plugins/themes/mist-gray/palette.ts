import type { WorkbenchThemeCapability } from '../../../packages/contracts/types.ts';

/** A restrained demonstration palette, opt-in only. No layout or editor-paper changes. */
export const MIST_GRAY_TOKENS:WorkbenchThemeCapability['tokens']=Object.freeze({
  chrome:'#f5f5f5',
  emptySurface:'#f6f6f6',
  emptyIconSurface:'#eeeeee',
  controlHover:'#eeeeee',
  paneControlHover:'#eeeeee',
  paneActiveBadge:'#e6e6e6',
});
