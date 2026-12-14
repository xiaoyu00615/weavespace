/** Closed semantic icon map; never render plugin-supplied SVG or HTML. */
export function DocumentToolIcon({name}:{name?:string}){
 const path=name==='bold'?'M5 3h5a3 3 0 0 1 0 6H5zm0 6h6a3 3 0 0 1 0 6H5z':name==='italic'?'M8 3h6M4 15h6M11 3 7 15':null;
 return path?<span className="ws-doc-tools__glyph" aria-hidden="true"><svg viewBox="0 0 18 18" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d={path}/></svg></span>:null;
}
