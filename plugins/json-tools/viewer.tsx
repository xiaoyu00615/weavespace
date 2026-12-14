import type {ViewerCapability} from '../../packages/contracts/types.ts';
import {inspectJson} from './tools/diagnostic.ts';
import './viewer.css';
export function JsonView({source}:{source:string}){
 const result=inspectJson(source);
 return <section className="ws-json-view" aria-label="JSON 预览">
  <div className="ws-json-view__status" role="status" data-json-status={result.status}>
   <strong>{result.status==='valid'?'语法正确':result.status==='limited'?'超出检查限制':'语法错误'}</strong>
   {'issue' in result&&result.issue&&<span>第 {result.issue.line} 行，第 {result.issue.column} 列：{result.message}</span>}
  </div>
  <p className="ws-json-view__hint">当前源码检查 · 不修改文档，不代表业务配置有效</p>
  <pre>{source}</pre>
 </section>;
}
export function createJsonViewer():ViewerCapability{
 return {apiVersion:'1',extensions:['.json'],render:({content})=><JsonView source={content}/>};
}
