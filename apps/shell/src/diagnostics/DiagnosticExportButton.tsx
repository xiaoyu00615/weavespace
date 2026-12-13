import {useEffect,useRef,useState} from 'react';
import {buildDiagnosticExport,type ExportSnapshot} from './diagnostic-export.ts';
/** Export is a user-initiated browser download. No Host path or save API. */
export function DiagnosticExportButton({count,read,knownPluginIds}:{count:number;read:()=>ExportSnapshot|null;knownPluginIds:ReadonlySet<string>}){
 const [message,setMessage]=useState('');
 const urls=useRef(new Map<string,ReturnType<typeof setTimeout>>());
 useEffect(()=>()=>{for(const [url,timer] of urls.current){clearTimeout(timer);URL.revokeObjectURL(url);}urls.current.clear();},[]);
 useEffect(()=>{setMessage('');},[count]);
 function download(){
  setMessage('');
  let url:string|undefined,link:HTMLAnchorElement|undefined;
  try{
   const snapshot=read(),file=snapshot&&buildDiagnosticExport(snapshot,knownPluginIds);
   if(!file){setMessage('当前记录无法安全导出，请重新读取。');return;}
   url=URL.createObjectURL(new Blob([file.json],{type:'application/json;charset=utf-8'}));
   link=document.createElement('a');link.href=url;link.download=file.filename;link.hidden=true;
   document.body.append(link);link.click();
   const owned=url;urls.current.set(owned,setTimeout(()=>{URL.revokeObjectURL(owned);urls.current.delete(owned);},30000));
   url=undefined;
   setMessage('已发起 '+file.count+' 条脱敏记录的下载，请在浏览器中确认。');
  }catch{setMessage('无法发起下载，请检查浏览器下载设置。');}
  finally{link?.remove();if(url)URL.revokeObjectURL(url);}
 }
 return <div className="diag-export"><button className="chip" type="button" data-diagnostic-export disabled={count<1} onClick={download} title="仅导出当前已读取的筛选结果，不读取其他日志">导出当前 {count} 条 JSON</button>{message&&<span role="status" data-diagnostic-export-status>{message}</span>}</div>;
}
