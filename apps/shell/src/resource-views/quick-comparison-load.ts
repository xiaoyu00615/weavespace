import {isBinaryPreviewExtension} from '../../../../packages/contracts/readonly-preview.ts';
import {checkQuickFileInput,loadQuickFile,type QuickFile,type QuickFileSource} from '../state/quick-file.ts';
import {measuredPixels,RESOURCE_VIEW_LIMITS,type RasterSize} from './resource-budget.ts';

export const QUICK_COMPARE_LIMITS=Object.freeze({...RESOURCE_VIEW_LIMITS,views:4,concurrent:1,encodedBytes:32*1024*1024,totalPixels:48_000_000});
export type QuickInspect=(file:QuickFile)=>RasterSize|null;
export type QuickComparisonResult={ok:true;files:readonly QuickFile[]}|{ok:false;message:string};
const failure=(message:string):QuickComparisonResult=>({ok:false,message});
/** Explicit local selections only. No project identity, URL, storage, or Host port. */
export async function loadQuickComparison(sources:readonly QuickFileSource[],inspect:QuickInspect,current:()=>boolean):Promise<QuickComparisonResult>{
 if(sources.length<2||sources.length>4)return failure('请选择 2–4 张图片');
 let declared=0;
 for(const source of sources){
  const check=checkQuickFileInput(source);
  if(!check.ok)return failure(check.message);
  if(!isBinaryPreviewExtension(check.extension)||source.size<1)return failure('对比仅支持有效的 PNG、JPEG、WebP 图片');
  declared+=source.size;
  if(declared>QUICK_COMPARE_LIMITS.encodedBytes)return failure('独立图片合计超过 32 MiB');
 }
 const files:QuickFile[]=[];let bytes=0,pixels=0;
 try{
  for(const source of sources){
   if(!current())return failure('选择已取消');
   const loaded=await loadQuickFile(source);
   if(!current())return failure('选择已取消');
   if(!loaded.ok)return failure(loaded.message);
   const file=loaded.file;
   if(!file.bytes||file.bytes.byteLength!==source.size)return failure('文件大小不一致');
   bytes+=file.bytes.byteLength;
   const count=measuredPixels(inspect(file),QUICK_COMPARE_LIMITS);
   if(count===null)return failure('图片格式、查看器或尺寸预检失败');
   pixels+=count;
   if(bytes>QUICK_COMPARE_LIMITS.encodedBytes||pixels>QUICK_COMPARE_LIMITS.totalPixels)return failure('独立图片资源预算不足');
   files.push(file);
  }
  if(!current()||files.some(file=>measuredPixels(inspect(file),QUICK_COMPARE_LIMITS)===null))return failure('选择或查看器已失效');
  return {ok:true,files:Object.freeze(files)};
 }catch{return failure('图片读取或预检失败');}
}
