/**
 * Read-only probe of the trusted Store kind marker.
 *
 * The marker is an accidental cross-environment guard, not a same-user security
 * boundary. Only `kind=development` enables development-only AI capabilities.
 */
import {lstatSync,readFileSync,realpathSync} from 'node:fs';
import {join,resolve} from 'node:path';

export const STORE_KIND_MARKER='.weavespace-store-kind.json';
const MAX_MARKER_BYTES=1024;

export function isDevelopmentStore(storeDir:string|undefined):boolean{
 if(!storeDir)return false;
 try{
  const dir=realpathSync.native(resolve(storeDir));
  if(!lstatSync(dir).isDirectory())return false;
  const marker=join(dir,STORE_KIND_MARKER);
  const stat=lstatSync(marker);
  if(!stat.isFile()||stat.isSymbolicLink()||stat.size>MAX_MARKER_BYTES||realpathSync.native(marker)!==marker)return false;
  const value:unknown=JSON.parse(readFileSync(marker,'utf8'));
  if(!value||typeof value!=='object'||Array.isArray(value))return false;
  const keys=Object.keys(value);
  if(keys.length!==2||!Object.hasOwn(value,'version')||!Object.hasOwn(value,'kind'))return false;
  const {version,kind}=value as Record<string,unknown>;
  return version===1&&kind==='development';
 }catch{return false;}
}
