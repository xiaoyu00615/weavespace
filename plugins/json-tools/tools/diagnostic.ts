import {scanJson,type JsonIssue} from './syntax.ts';
const MESSAGES:Record<JsonIssue['code'],string>={
 'expected-value':'需要 JSON 值','expected-key':'需要双引号对象键','expected-colon':'需要冒号',
 'expected-separator':'需要逗号或结束括号','invalid-string':'字符串或转义无效','trailing-content':'根值后存在多余内容',
 'depth-limit':'超过 64 层嵌套限制','size-limit':'超过 1 Mi UTF-16 单元处理限制',
};
export function inspectJson(source:string){
 const parsed=scanJson(source);
 if(parsed.ok)return {status:'valid' as const,message:'JSON 语法正确'};
 const issue=parsed.issue;
 return {status:issue.code==='depth-limit'||issue.code==='size-limit'?'limited' as const:'invalid' as const,message:MESSAGES[issue.code],issue};
}
