export const MAX_GUTTER_LINES=10000;
export const MAX_GUTTER_UNITS=1000000;
export interface LineNumberModel {
  readonly lines:readonly string[];
  readonly digits:number;
  readonly available:boolean;
}
/** Visual-only normalization; never use this value as an edit or save payload. */
export function buildLineNumberModel(value:string):LineNumberModel {
  if(value.length>MAX_GUTTER_UNITS)return {lines:[],digits:1,available:false};
  const lines=value.split(/\r\n|\r|\n/);
  if(lines.length>MAX_GUTTER_LINES)return {lines:[],digits:1,available:false};
  return {lines,digits:String(lines.length).length,available:true};
}
export function logicalLineAt(value:string,offset:number):number {
  const end=Math.max(0,Math.min(value.length,Math.trunc(offset)||0));
  return value.slice(0,end).split(/\r\n|\r|\n/).length;
}
