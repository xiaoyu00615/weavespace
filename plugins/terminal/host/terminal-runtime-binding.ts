import {createHash} from 'node:crypto';
import {isAbsolute} from 'node:path';
import {exactData,opaqueId} from '../../../packages/contracts/terminal.ts';
import type {ProjectRuntime} from '../../../apps/server/src/project-runtime.ts';
import type {PermissionService} from '../../../packages/permission/index.ts';

/** Trusted Host composition only. A project grant is a prerequisite, never shell consent. */
export function createTerminalRuntimeBinding(raw:unknown){
  const o=exactData(raw,['actorId','runtime','permission','isDisposed','resolveClientContext','executionEligible']);
  if(!o||!opaqueId(o.actorId,256)||!o.runtime||typeof o.runtime!=='object'||
    typeof (o.runtime as ProjectRuntime).assertUsable!=='function'||
    !o.permission||typeof o.permission!=='object'||typeof (o.permission as PermissionService).authorize!=='function'||
    typeof o.isDisposed!=='function'||typeof o.resolveClientContext!=='function'||typeof o.executionEligible!=='function')
    throw Error('Invalid terminal runtime binding options');
  const actorId=o.actorId,runtime=o.runtime as ProjectRuntime,permission=o.permission as PermissionService;
  const disposed=o.isDisposed as ()=>unknown;
  const context=o.resolveClientContext as (clientKey:string)=>unknown;
  const eligible=o.executionEligible as (clientKey:string,projectId:string)=>unknown;
  function rootProof(projectId:string):Readonly<{rootIdentity:string;canonicalRoot:string}>|null {
    const h=runtime.assertUsable(projectId);
    if(h.projectId!==projectId||typeof h.providerId!=='string'||!h.providerId||
      typeof h.canonicalRoot!=='string'||!isAbsolute(h.canonicalRoot)||h.canonicalRoot.includes('\0')||
      typeof h.rootToken!=='string'||!h.rootToken)return null;
    for(const action of ['read','write'] as const){
      if(permission.authorize({actorId,action,resourcePath:'',providerId:h.providerId}).allowed!==true)return null;
    }
    // Private binding identity, not a bearer credential or atomic filesystem proof.
    const rootIdentity=createHash('sha256').update(JSON.stringify(['terminal-root-v1',projectId,h.providerId,h.canonicalRoot,h.rootToken])).digest('hex');
    return Object.freeze({rootIdentity,canonicalRoot:h.canonicalRoot});
  }
  // Private Host-only details for the native dialog; never serialize this port.
  function resolveDetails(clientKey:unknown,projectId:unknown){
    if(!opaqueId(clientKey,256)||!opaqueId(projectId,128))return null;
    try{
      if(disposed()!==false)return null;
      const first=context(clientKey);
      if(!opaqueId(first,256)||eligible(clientKey,projectId)!==true)return null;
      const root=rootProof(projectId);
      if(!root||context(clientKey)!==first||eligible(clientKey,projectId)!==true||disposed()!==false)return null;
      // Re-read real root and grants after trusted lifetime/eligibility callbacks.
      const latest=rootProof(projectId);
      if(!latest||latest.rootIdentity!==root.rootIdentity||latest.canonicalRoot!==root.canonicalRoot)return null;
      return Object.freeze({...latest,contextId:first});
    }catch{return null;}
  }
  function resolveContext(clientKey:unknown,projectId:unknown){
    const d=resolveDetails(clientKey,projectId);
    return d?Object.freeze({rootIdentity:d.rootIdentity,contextId:d.contextId,executionAllowed:true as const}):null;
  }
  return Object.freeze({resolveContext,resolveDetails});
}
