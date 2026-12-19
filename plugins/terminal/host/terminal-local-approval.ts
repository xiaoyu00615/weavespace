import {isAbsolute} from 'node:path';
import {exactData,opaqueId} from '../../../packages/contracts/terminal.ts';
import {buildNativeConfirmationScript,localizeNativeConfirmation,runNativeConfirmation} from '../../../apps/server/src/windows-native-confirmation.ts';

type Binding=Readonly<{rootIdentity:string;contextId:string;clientKey:string;projectId:string;
  profileId:'cmd'|'windows-powershell-5.1';sessionId:string;generation:number}>;
const MAX_BYTES=16384;
export const TERMINAL_APPROVAL_SCRIPT=localizeNativeConfirmation(buildNativeConfirmationScript({
  title:'WeaveSpace - 终端执行授权',
  message:'仅允许本次会话。终端以当前操作系统用户权限运行，项目目录不是安全沙箱，命令可能访问其他资源。本授权不授予 AI 自动执行权限。',
  approve:'允许本次启动'
}));
function decodeBinding(raw:unknown):Binding|null{
  const x=exactData(raw,['rootIdentity','contextId','clientKey','projectId','profileId','sessionId','generation']);
  if(!x||typeof x.rootIdentity!=='string'||!/^[a-f0-9]{64}$/.test(x.rootIdentity)||
    !opaqueId(x.contextId,256)||!opaqueId(x.clientKey,256)||!opaqueId(x.projectId,128)||
    !opaqueId(x.sessionId,256)||(x.profileId!=='cmd'&&x.profileId!=='windows-powershell-5.1')||
    typeof x.generation!=='number'||!Number.isSafeInteger(x.generation)||x.generation<1)return null;
  return Object.freeze({rootIdentity:x.rootIdentity,contextId:x.contextId,clientKey:x.clientKey,
    projectId:x.projectId,profileId:x.profileId,sessionId:x.sessionId,generation:x.generation});
}
function display(value:string):string{
  // Disambiguate literal backslash-u spellings as well as invisible/control data.
  // Preserve ordinary Windows path separators for readability.
  return value.replace(/\\(?=u[0-9a-fA-F]{4})/g,'\\u005c')
    .replace(/[\u0000-\u001f\u007f-\u009f\u00ad\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g,
      c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0'));
}
/** Trusted local-only confirmation owner. Never an HTTP renderer decision endpoint. */
export function createTerminalLocalApproval(raw:unknown){
  const o=exactData(raw,['resolveDetails','runConfirmation'])??exactData(raw,['resolveDetails']);
  if(!o||typeof o.resolveDetails!=='function'||('runConfirmation' in o&&typeof o.runConfirmation!=='function'))
    throw Error('Invalid terminal local approval options');
  const resolveDetails=o.resolveDetails as (clientKey:string,projectId:string)=>unknown;
  const run=(o.runConfirmation??((script:string,text:string,signal:AbortSignal,maxBytes:number)=>
    runNativeConfirmation(script,text,signal,maxBytes,true))) as
    (script:string,text:string,signal:AbortSignal,maxBytes:number)=>unknown;
  const RELEASED=Object.freeze({status:'released'} as const);
  let sealed=false,active:Promise<void>|undefined,shutdownJob:Promise<typeof RELEASED>|undefined;
  function cwd(b:Binding):string|null{
    const x=exactData(resolveDetails(b.clientKey,b.projectId),['rootIdentity','contextId','canonicalRoot']);
    return x&&x.rootIdentity===b.rootIdentity&&x.contextId===b.contextId&&
      typeof x.canonicalRoot==='string'&&x.canonicalRoot.length<=32767&&
      isAbsolute(x.canonicalRoot)&&!x.canonicalRoot.includes('\0')?x.canonicalRoot:null;
  }
  async function requestApproval(rawBinding:unknown,signal:unknown):Promise<boolean>{
    const b=decodeBinding(rawBinding);
    if(!b||!(signal instanceof AbortSignal)||signal.aborted||active||sealed)return false;
    let done!:()=>void;
    active=new Promise<void>(resolve=>{done=resolve;}); // publish before any trusted callback
    try{
      const root=cwd(b);
      if(!root||signal.aborted||sealed)return false;
      const profile=b.profileId==='cmd'?'CMD':'Windows PowerShell 5.1';
      const text='项目：'+display(b.projectId)+'\n终端类型：'+profile+'\n初始工作目录：'+display(root);
      if(Buffer.byteLength(text,'utf8')>MAX_BYTES)return false;
      const result=await run(TERMINAL_APPROVAL_SCRIPT,text,signal,MAX_BYTES);
      return result===true&&!sealed&&!signal.aborted&&cwd(b)===root&&!signal.aborted&&!sealed;
    }catch{return false;}
    finally{active=undefined;done();} // only actual transport settlement frees the slot
  }
  /** Seal and observe actual completion. The gate owns and aborts the dialog signal. */
  function shutdown():Promise<typeof RELEASED>{
    if(shutdownJob)return shutdownJob;
    sealed=true;
    shutdownJob=(active??Promise.resolve()).then(()=>RELEASED);
    return shutdownJob;
  }
  return Object.freeze({requestApproval,shutdown});
}
