export const PLUGIN_MANAGER_OWNER='weavespace.plugin-manager';
type ManagerRecord={pluginId:string;protectedPage?:boolean}|undefined;
export type PluginManagerRecoveryAction='none'|'activate'|'render';

export function isTrustedPluginManager(record:ManagerRecord):boolean{
 return record?.pluginId===PLUGIN_MANAGER_OWNER&&record.protectedPage===true;
}

export function getPluginManagerRecoveryAction({record,ready,active,pending}:{record:ManagerRecord;ready:boolean;active:boolean;pending:boolean}):PluginManagerRecoveryAction{
 if(!ready||pending||!isTrustedPluginManager(record))return 'none';
 return active?'render':'activate';
}
