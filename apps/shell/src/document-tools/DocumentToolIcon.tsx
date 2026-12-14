/** Closed semantic icon map; never render plugin-supplied SVG or HTML. */
export function DocumentToolIcon({name}:{name?:string}){
 const headingLevel=/^heading-([1-6])$/.exec(name??'')?.[1];
 if(headingLevel)return <span className="ws-doc-tools__glyph" aria-hidden="true"><svg viewBox="0 0 18 18" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5"><path d="M2 3v12M9 3v12M2 9h7"/><text x="11" y="15" fill="currentColor" stroke="none" fontSize="8">{headingLevel}</text></svg></span>;
 const path=name==='bold'?'M5 3h5a3 3 0 0 1 0 6H5zm0 6h6a3 3 0 0 1 0 6H5z':name==='italic'?'M8 3h6M4 15h6M11 3 7 15':name==='quote'?'M3 5h5v5H3zM10 5h5v5h-5zM5 10l-2 4M12 10l-2 4':name==='list'?'M6 4h10M6 9h10M6 14h10M2 4h.1M2 9h.1M2 14h.1':name==='list-ordered'?'M7 4h9M7 9h9M7 14h9M2 2v4M1 8h2l-2 3h3M1 13h3l-2 2h2':null;
 return path?<span className="ws-doc-tools__glyph" aria-hidden="true"><svg viewBox="0 0 18 18" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d={path}/></svg></span>:null;
}
