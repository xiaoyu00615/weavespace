/** Read-only preflight; does not acquire ownership or open a log. Future writer
 * must hold the real managed Store lock and prove target ownership at each IO. */
import {lstatSync,realpathSync} from 'node:fs';
import {resolve,join} from 'node:path';
export const DIAGNOSTIC_DIRECTORY='diagnostics-v1';
export type DiagnosticPersistencePreflight='empty-target'|'requires-owner-verification'|'blocked';
function samePath(a:string,b:string):boolean{return process.platform==='win32'?a.toLowerCase()===b.toLowerCase():a===b;}
function statDirectory(path:string){
 const s=lstatSync(path,{bigint:true});
 if(!s.isDirectory()||s.isSymbolicLink()||s.ino===0n||!samePath(realpathSync.native(path),path))throw Error('unsafe diagnostic directory');
 return s;
}
export function inspectDiagnosticPersistenceRoot(trustedStoreDir:string):DiagnosticPersistencePreflight{
 try{
  const root=resolve(trustedStoreDir),initial=statDirectory(root),target=join(root,DIAGNOSTIC_DIRECTORY);
  let result:DiagnosticPersistencePreflight;
  try{const t=statDirectory(target);if(t.dev!==initial.dev)return 'blocked';result='requires-owner-verification';}
  catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')return 'blocked';result='empty-target';}
  const confirmed=statDirectory(root);
  return confirmed.dev===initial.dev&&confirmed.ino===initial.ino&&confirmed.birthtimeNs===initial.birthtimeNs?result:'blocked';
 }catch{return 'blocked';}
}
