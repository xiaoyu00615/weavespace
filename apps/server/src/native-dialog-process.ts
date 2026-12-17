/** One process-owned lease for trusted native modal transports.
 * Decision and actual child/stdio closure are deliberately independent.
 * Never call with a renderer-provided executable, script or options.
 */
import {execFile,type ChildProcess,type ExecFileOptionsWithStringEncoding} from 'node:child_process';

type Result=Readonly<{error:unknown;stdout:string}>;
type NativeDialog=Readonly<{result:Promise<Result>;closed:Promise<void>}>;
let active:object|undefined;

/** null means occupied. A caller cannot obtain or release the private lease. */
export function startNativeDialog(file:string,args:readonly string[],options:ExecFileOptionsWithStringEncoding,stdinBase64?:string):NativeDialog|null{
 if(active!==undefined)return null;
 const lease={};active=lease;
 let decide!:(value:Result)=>void,settleClose!:()=>void;
 const result=new Promise<Result>(resolve=>{decide=resolve;});
 const closed=new Promise<void>(resolve=>{settleClose=resolve;});
 let decided=false,closeSeen=false;
 const complete=(error:unknown,stdout:unknown)=>{
  if(decided)return;
  decided=true;decide(Object.freeze({error,stdout:typeof stdout==='string'?stdout:''}));
 };
 const release=()=>{
  if(closeSeen)return;
  closeSeen=true;
  if(active===lease)active=undefined;
  settleClose();
 };
 let child:ChildProcess;
 try{
  // Trusted Node execFile throws synchronously before returning a ChildProcess;
  // asynchronous spawn errors still return a child and require its close.
  child=execFile(file,[...args],options,(error,stdout)=>complete(error,stdout));
 }catch(error){
  complete(error??Error('Native dialog launch failed'),'');
  release();
  return Object.freeze({result,closed});
 }
 try{
  child.once('close',()=>{
   // Node's own execFile close listener normally supplies the callback first.
   // A close with no decision must never be interpreted as approval.
   complete(Error('Native dialog closed without decision'),'');
   release();
  });
  if(stdinBase64!==undefined){
   child.stdin?.on('error',()=>{});
   child.stdin?.end(stdinBase64);
  }
 }catch(error){
  // Already acquired: never infer cleanup from setup failure. If observing
  // close itself fails, keep the lease and the close promise unresolved.
  complete(error??Error('Native dialog transport failed'),'');
 }
 return Object.freeze({result,closed});
}
