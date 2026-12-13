/** Host-only Windows history port. No fallback, renderer input, or AI addon. */
import {createRequire} from 'node:module';
import {resolve} from 'node:path';
import type {DiagnosticHistoryPort} from '../../../packages/observability/diagnostic-history-store.ts';
interface NativePort{
 openHistory(root:string,receipt:string):unknown;
 list(h:unknown):string[];
 read(h:unknown,name:string):{identity:string;bytes:Buffer};
 publish(h:unknown,id:string,bytes:Buffer):true;
 removeVerified(h:unknown,name:string,identity:string,bytes:Buffer):true;
 close(h:unknown):true;
}
const requireNative=createRequire(import.meta.url);
export function openOwnedDiagnosticHistory(root:string,receipt:string):DiagnosticHistoryPort|undefined{
 if(process.platform!=='win32')return undefined;
 try{
  const native=requireNative('../../../packages/observability/native/windows/build/Release/diagnostic_history_native.node') as NativePort;
  const h=native.openHistory(resolve(root),receipt);
  let closed=false;
  function active(){if(closed)throw Error('History port closed');}
  return Object.freeze({
   list(){active();return native.list(h);},
   read(name:string){active();return native.read(h,name);},
   publish(id:string,bytes:Buffer){active();if(native.publish(h,id,bytes)!==true)throw Error('History publication unconfirmed');},
   removeVerified(name:string,identity:string,bytes:Buffer){active();if(native.removeVerified(h,name,identity,bytes)!==true)throw Error('History removal unconfirmed');},
   close(){if(!closed){closed=true;native.close(h);}}
  });
 }catch{return undefined;}
}
