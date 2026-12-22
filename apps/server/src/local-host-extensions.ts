import type { PermissionService } from '../../../packages/permission/index.ts';
import type { ProjectRuntime } from './project-runtime.ts';
import type { ReadWithOwnedStore } from './store/owned-bootstrap-reader.ts';

export interface LocalHostExtensionRequest {
  readonly clientKey:string;
  readonly isAuthorized:()=>boolean;
  readonly signal:AbortSignal;
  readonly stream:(event:unknown)=>void;
  /** Trusted request-header facts filled by server.ts; never renderer payload fields. */
  readonly origin?:string;
  readonly secFetchSite?:string;
}
export interface LocalHostExtensionReply {
  readonly httpStatus:number;
  readonly body:unknown;
  /** Extension already emitted its final stream frame; server ends without a result frame. */
  readonly streamHandled?:true;
}
export interface LocalHostExtension {
  handlePost(path:string,body:Record<string,unknown>,request:LocalHostExtensionRequest):Promise<LocalHostExtensionReply|null>;
  /** Release acquired resources; optional for existing stateless extensions. */
  close?():void|Promise<void>;
}
export interface LocalHostExtensionDeps {
  readonly actorId:string;
  readonly runtime:ProjectRuntime;
  readonly permission:PermissionService;
  readonly isDisposed:()=>boolean;
  /** Internal-only proof bound to this Host's managed Store lock; never request-derived. */
  readonly ownedStoreRead?:ReadWithOwnedStore;
}
type Factory=(deps:LocalHostExtensionDeps)=>LocalHostExtension;
export interface LocalHostExtensionFactory {
  readonly namespace:string;
  readonly create:Factory;
}
type Configuration={readonly mode:'legacy';readonly create:Factory}|{readonly mode:'named';readonly factories:readonly LocalHostExtensionFactory[]}|{readonly mode:'none'};
type Route={readonly ok:true;readonly extension:LocalHostExtension}|{readonly ok:false;readonly httpStatus:404|501};
const namespacePattern=/^[a-z][a-z0-9-]{0,47}$/;
const invalid=()=>Error('Invalid local extension configuration');

/** Validate trusted startup composition before any Host resource is acquired. */
export function prepareLocalExtensionFactories(legacy:Factory|undefined,named:readonly LocalHostExtensionFactory[]|undefined):Configuration {
  if(legacy!==undefined){
    if(typeof legacy!=='function'||named!==undefined)throw invalid();
    return Object.freeze({mode:'legacy',create:legacy});
  }
  if(named===undefined)return Object.freeze({mode:'none'});
  if(!Array.isArray(named)||named.length>32)throw invalid();
  const seen=new Set<string>(),factories:LocalHostExtensionFactory[]=[];
  for(const raw of named){
    if(!raw||typeof raw!=='object'||!namespacePattern.test(raw.namespace)||typeof raw.namespace!=='string'||typeof raw.create!=='function'||seen.has(raw.namespace))throw invalid();
    seen.add(raw.namespace);factories.push(Object.freeze({namespace:raw.namespace,create:raw.create}));
  }
  return Object.freeze({mode:'named',factories:Object.freeze(factories)});
}

/** No request or renderer can register an owner. No fallback to another named handler. */
export function createLocalHostExtensions(config:Configuration,deps:LocalHostExtensionDeps|undefined){
  const owners=new Map<string,LocalHostExtension|undefined>();
  const acquired=new Set<LocalHostExtension>();
  let legacy:LocalHostExtension|undefined,closed=false,closing:Promise<void>|undefined;
  function acquire(create:Factory):LocalHostExtension|undefined{
    if(!deps)return undefined;
    try{
      const value=create(deps);
      if(!value||typeof value.handlePost!=='function'||acquired.has(value))throw invalid();
      acquired.add(value);
      return value;
    }catch{
      // Factories must clean unreturned partially acquired resources themselves.
      process.stderr.write('[extension] optional local extension unavailable\n');
      return undefined;
    }
  }
  if(config.mode==='legacy')legacy=acquire(config.create);
  if(config.mode==='named')for(const item of config.factories)owners.set(item.namespace,acquire(item.create));
  const available=(namespace:string)=>!closed&&!!deps&&!deps.isDisposed()&&
    (config.mode==='legacy'?legacy!==undefined:owners.get(namespace)!==undefined);
  function select(path:string):Route{
    if(closed||!deps||deps.isDisposed())return {ok:false,httpStatus:501};
    if(config.mode==='legacy')return legacy?{ok:true,extension:legacy}:{ok:false,httpStatus:501};
    if(config.mode==='none')return {ok:false,httpStatus:501};
    const name=/^\/api\/extensions\/([a-z][a-z0-9-]{0,47})\//.exec(path)?.[1];
    if(!name||!owners.has(name))return {ok:false,httpStatus:404};
    const extension=owners.get(name);
    return extension?{ok:true,extension}:{ok:false,httpStatus:501};
  }
  function close():Promise<void>{
    closed=true;
    return closing??=Promise.resolve().then(async()=>{
      const results=await Promise.allSettled([...acquired].map(async owner=>{await owner.close?.();}));
      if(results.some(result=>result.status==='rejected'))throw Error('Local extension cleanup incomplete');
    });
  }
  return Object.freeze({available,select,close});
}
