import {createContext,useContext,useLayoutEffect,useState,useSyncExternalStore,useRef,type ReactNode} from 'react';
import type {RelatedResourceSnapshot,RelatedResourceViewPort} from '../../packages/contracts/related-resource.ts';
import {imageMimeOf} from '../../packages/contracts/raster-mime.ts';
import type {Inline} from './blocks.ts';
import './related-image.css';
const empty=()=>null,noop=()=>()=>{};
interface ImageState{port?:RelatedResourceViewPort;snapshot:RelatedResourceSnapshot|null;url:string|null;invalid:boolean}
const Context=createContext<ImageState>({snapshot:null,url:null,invalid:false});
/** One owned Blob URL per preview, never constructed from a Markdown URL. */
export function RelatedImageScope({port,children}:{port?:RelatedResourceViewPort;children:ReactNode}){
 const snapshot=useSyncExternalStore(port?.subscribe??noop,port?.getState??empty,empty);
 const [loaded,setLoaded]=useState<{snapshot:RelatedResourceSnapshot;port:RelatedResourceViewPort;url:string}|null>(null);
 const mime=snapshot?.status==='ready'&&snapshot.bytes?imageMimeOf(snapshot.reference,snapshot.bytes):null;
 useLayoutEffect(()=>{
  setLoaded(null);
  if(!port||!snapshot?.bytes||!mime)return;
  const url=URL.createObjectURL(new Blob([Uint8Array.from(snapshot.bytes).buffer],{type:mime}));
  setLoaded({snapshot,port,url});
  return()=>URL.revokeObjectURL(url);
 },[port,snapshot,mime]);
 const url=loaded&&loaded.port===port&&loaded.snapshot===snapshot?loaded.url:null;
 return <Context.Provider value={{port,snapshot,url,invalid:snapshot?.status==='ready'&&!mime}}>{children}</Context.Provider>;
}
export function RelatedImage({node}:{node:Extract<Inline,{kind:'image'}>}){
 const {port,snapshot,url,invalid}=useContext(Context);
 const active=snapshot?.reference===node.reference&&node.reference!==null;
 const [failure,setFailure]=useState(false),[decodeFailed,setDecodeFailed]=useState(false);
 const generation=useRef(0);
 // A URL change is an outcome of loading, not a new source identity.
 useLayoutEffect(()=>{generation.current++;setFailure(false);return()=>{generation.current++;};},[port,node.reference]);
 useLayoutEffect(()=>{setDecodeFailed(false);},[url]);
 const load=async()=>{
  if(!port||!node.reference)return;
  const ticket=++generation.current;setFailure(false);
  const ok=await port.open(node.reference);
  if(ticket===generation.current&&!ok)setFailure(true);
 };
 return <span className="markdown-image-reference" data-image-reference={node.reference===null?'blocked':'local'} title={node.value}>
  {active&&url&&!decodeFailed?<img src={url} alt={node.alt} draggable={false} onError={()=>setDecodeFailed(true)}/>:<span>{node.alt||'图片'} · {node.reference===null?'不支持的图片引用':active&&snapshot?.status==='loading'?'正在读取':active&&(invalid||decodeFailed)?'图片格式或解码失败':failure||active&&snapshot?.status==='error'?'图片不可读取，请确认文件树及权限':'项目图片引用（尚未读取）'}</span>}
  {node.reference!==null&&port&&<button type="button" disabled={active&&snapshot?.status==='loading'} onClick={active&&snapshot?.status==='ready'?()=>port.close():()=>void load()}>{active&&snapshot?.status==='ready'?'释放图片':'加载图片'}</button>}
 </span>;
}
