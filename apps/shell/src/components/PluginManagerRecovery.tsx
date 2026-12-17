import {useState} from 'react';
import {useCapabilities} from '../capabilities/CapabilityContext';
import {getPluginManagerRecoveryAction,isTrustedPluginManager,PLUGIN_MANAGER_OWNER} from '../capabilities/plugin-manager-recovery-model.ts';

/** Core-owned failure surface; it never renders a second catalog or changes navigation. */
export function PluginManagerRecovery({onRetry}:{onRetry():void}){
 const {registry,ready}=useCapabilities();
 const [pending,setPending]=useState(false),[notice,setNotice]=useState('');
 const record=registry.list().find(item=>item.pluginId===PLUGIN_MANAGER_OWNER);
 const trusted=isTrustedPluginManager(record);
 const active=trusted&&registry.isActive(PLUGIN_MANAGER_OWNER);
 const action=getPluginManagerRecoveryAction({record,ready,active:!!active,pending});
 async function retry(){
  if(action==='none')return;
  setPending(true);setNotice('');
  try{
   if(action==='activate'){
    const result=await registry.setEnabled(PLUGIN_MANAGER_OWNER,true);
    if(!result.ok){setNotice(result.reason??'无法恢复插件管理，请检查本机插件状态。');return;}
   }
   onRetry();
  }catch{setNotice('无法恢复插件管理，请检查本机插件状态。');}
  finally{setPending(false);}
 }
 return <section data-plugin-manager-recovery="true" data-manager-trusted={String(!!trusted)} data-manager-active={String(!!active)} aria-labelledby="plugin-manager-recovery-title">
  <h2 id="plugin-manager-recovery-title">插件管理暂不可用</h2>
  <p role="alert">{trusted?'插件管理页面暂时无法显示。可以安全地重新加载；不会自动跳转或修改插件配置。':'未检测到可信的内置插件管理器。为避免执行来源不明的代码，系统不会提供自动重试。'}</p>
  <p>管理器状态：{record?.status??'未注册'}</p>
  {trusted&&<button type="button" data-plugin-manager-retry="true" disabled={!ready||pending} onClick={()=>void retry()}>{pending?'正在恢复…':active?'重新加载插件管理':'重试启动插件管理'}</button>}
  {notice&&<p role="status">{notice}</p>}
 </section>;
}
