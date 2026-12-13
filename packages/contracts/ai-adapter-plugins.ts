/** Safe Host-owned plugin lifecycle projection, not executable module paths from a request. */
import type {PluginManifest,PluginStatus} from './types.ts';
export interface AiAdapterPluginInfo {
 readonly manifest:PluginManifest;
 readonly status:PluginStatus;
 readonly errorCode?:string;
}
export interface AiAdapterPluginChange {
 readonly status:'ready'|'conflict'|'busy'|'invalid'|'denied'|'unavailable';
 readonly plugin?:AiAdapterPluginInfo;
}
export interface AiAdapterPluginsPort {
 list():Promise<readonly AiAdapterPluginInfo[]>;
 setEnabled(id:string,enabled:boolean,expectedEnabled:boolean):Promise<AiAdapterPluginChange>;
}
