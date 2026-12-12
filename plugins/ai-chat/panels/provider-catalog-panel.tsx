import {useEffect,useRef,useState} from 'react';
import type {AiClientPort} from '../../../packages/contracts/ai-client.ts';
import {normalizeAiEndpoint,parseAiCatalog,type AiCatalogProfile} from '../../../packages/contracts/ai-model-catalog.ts';
import {blankCatalogForm as blank,catalogCanStage,type CatalogForm as Draft,type CatalogDraft,type AiWorkState} from '../work-state.ts';

/** Editing a draft never changes a live Host, credential, or network destination. */
export function ProviderCatalogPanel({port,project,locked,work}:{port:AiClientPort;project:string;locked:boolean;work:AiWorkState}){
 const {catalog,form:draft,dirty,staged,initialized}=work.catalog(project);
 const patch=(value:Partial<CatalogDraft>)=>work.setCatalog(project,{...work.catalog(project),...value});
 const setDraft=(value:Draft)=>patch({form:value});
 const [notice,setNotice]=useState('');
 const [pending,setPending]=useState(false);
 const alive=useRef(true);
 const file=useRef<HTMLInputElement>(null);
 useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
 const disabled=locked||pending||!project;
 let endpoint='';
 try{endpoint=normalizeAiEndpoint(draft.address,draft.format);}catch{/* invalid until complete */}
 function change<K extends keyof Draft>(key:K,value:Draft[K]){patch({form:{...work.catalog(project).form,[key]:value}});}
 function replace(next:readonly AiCatalogProfile[]){
  patch({catalog:next,form:blank(),dirty:false,staged:false,initialized:true});
 }
 async function loadActive(){
  if(disabled||!project||!port.modelCatalog)return;
  if((dirty||draft.id||draft.label||draft.model||draft.address)&&!window.confirm('用 Host 当前模型目录替换未导出的草稿？'))return;
  const finish=work.begin();if(!finish)return;
  setPending(true);
  try{
   const result=parseAiCatalog(await port.modelCatalog(project));
   replace(result);if(alive.current)setNotice('已读取当前生效的模型目录；以下编辑仅修改草稿。');
  }catch{if(alive.current)setNotice('无法读取 Host 模型目录；原草稿未改变。');}
  finally{finish();if(alive.current)setPending(false);}
 }
 async function importFile(selected:File|undefined){
  if(disabled||!selected)return;
  if((dirty||draft.id||draft.label||draft.model||draft.address)&&!window.confirm('用选中的目录文件替换草稿？'))return;
  const finish=work.begin();if(!finish)return;
  setPending(true);
  try{
   if(selected.size>65536)throw Error('size');
   const result=parseAiCatalog(JSON.parse(await selected.text()));
   patch({catalog:result,form:blank(),dirty:true,staged:false,initialized:true});if(alive.current)setNotice('已导入模型目录草稿，尚未应用到 Host。');
  }catch{if(alive.current)setNotice('文件格式无效，仅接受不含密钥的模型目录 JSON。');}
  finally{finish();if(alive.current)setPending(false);}
 }
 function saveDraft(){
  if(disabled||!initialized||!endpoint)return;
  try{
   const profile:AiCatalogProfile={id:draft.id||crypto.randomUUID(),label:draft.label.trim(),model:draft.model.trim(),endpoint};
   const prior=catalog.find(p=>p.id===profile.id);
   if(prior&&prior.endpoint!==profile.endpoint&&!window.confirm('请求地址发生变化。旧地址的 API Key 不会自动用于新地址。继续编辑草稿？'))return;
   const next=prior?catalog.map(p=>p.id===profile.id?profile:p):[...catalog,profile];
   patch({catalog:parseAiCatalog(next),form:blank(),dirty:true,staged:false});setNotice('已保存到草稿，尚未应用到 Host。还需点击「保存并在重启后应用」并批准。');
  }catch{setNotice('模型配置无效或超过 32 项。');}
 }
 function remove(id:string){
  if(disabled||!window.confirm('从草稿移除此模型？不会删除现有会话或系统凭据。'))return;
  patch({catalog:catalog.filter(p=>p.id!==id),form:draft.id===id?blank():draft,dirty:true,staged:false});setNotice('已从草稿移除，尚未应用到 Host。');
 }
 async function stage(){
  if(disabled||!project||!port.stageModelCatalog||!initialized||!dirty)return;
  if(!catalogCanStage(work.catalog(project))){setNotice('请先读取完整目录，并保存或清空当前编辑表单。');return;}
  if(!window.confirm('将完整草稿提交给本机系统确认？此操作替换下次启动的模型目录，不会立即改变当前连接。'))return;
  const finish=work.begin();if(!finish)return;
  setPending(true);
  try{
   await port.stageModelCatalog(project,parseAiCatalog(catalog));
   patch({dirty:false,staged:true});if(alive.current)setNotice('本机已确认保存。请先保存工作台文档，再正常关闭并重新启动 Host；新配置将在下次启动生效。');
  }catch{if(alive.current)setNotice('配置保存未确认。可能已取消、权限变化或 Host 不支持；请勿假定配置已应用。');}
  finally{finish();if(alive.current)setPending(false);}
 }
 function download(){
  if(disabled||!catalog.length)return;
  try{
   const bytes=JSON.stringify(parseAiCatalog(catalog),null,2)+'\n';
   if(new TextEncoder().encode(bytes).length>65536)throw Error('size');
   const url=URL.createObjectURL(new Blob([bytes],{type:'application/json'}));
   const a=document.createElement('a');a.href=url;a.download='ai-model-catalog.json';
   try{a.click();}finally{setTimeout(()=>URL.revokeObjectURL(url),1000);}
   setNotice('已发起目录文件下载。确认文件保存后，按启动配置说明重新启动 Host。');
  }catch{setNotice('无法导出模型目录，请缩小配置或检查浏览器下载权限。');}
 }
 return <section className="ws-ai-chat__catalog" aria-label="模型供应商目录">
  <h3>模型供应商目录</h3>
  <p data-catalog-state={staged?'staged':dirty?'draft':initialized?'loaded':'unread'} role="status">{catalog.length}/32 项 · {staged?'已确认保存，等待重启':dirty?'草稿有变更，未应用':initialized?'目录草稿':'尚未读取当前目录'}</p>
  {staged&&<p role="status">当前连接仍使用旧目录。保存工作台文档，正常退出 Host 后用相同 store 启动，再刷新页面核对生效模型。</p>}
  {!initialized&&<p role="status">请先读取当前生效目录，或导入完整备份，再添加或编辑模型，避免覆盖已有配置。</p>}
  <p>管理模型名称、接口地址和 Model ID。草稿不会改变当前连接。可导出备份，或经本机系统确认后保存，下一次启动应用。</p>
  <div className="ws-ai-chat__actions">
   <button type="button" disabled={disabled||!project||!port.modelCatalog} onClick={()=>void loadActive()}>读取当前目录</button>
   <button type="button" disabled={disabled} onClick={()=>file.current?.click()}>导入目录</button>
   <input ref={file} type="file" accept=".json,application/json" hidden onChange={e=>{const selected=e.currentTarget.files?.[0];e.currentTarget.value='';void importFile(selected);}}/>
  </div>
  {catalog.map(p=><div className="ws-ai-chat__profile" key={p.id}>
   <strong>{p.label}</strong><span>{p.model}</span><code>{p.endpoint}</code>
   <div className="ws-ai-chat__actions">
    <button type="button" disabled={disabled} onClick={()=>setDraft({id:p.id,label:p.label,model:p.model,address:p.endpoint,format:'full'})}>编辑</button>
    <button type="button" disabled={disabled} onClick={()=>remove(p.id)}>移除草稿项</button>
   </div>
  </div>)}
  <h3>{draft.id?'编辑模型':'新增模型'} · OpenAI-compatible</h3>
  <label>供应商 / 配置名称<input maxLength={128} value={draft.label} disabled={disabled||!initialized} onChange={e=>change('label',e.target.value)} placeholder="例如：我的 API 服务"/></label>
  <label>请求地址格式<select value={draft.format} disabled={disabled||!initialized} onChange={e=>change('format',e.target.value==='full'?'full':'base')}><option value="base">Base URL</option><option value="full">完整 Endpoint</option></select></label>
  <label>请求地址<input maxLength={2048} value={draft.address} disabled={disabled||!initialized} onChange={e=>change('address',e.target.value)} placeholder={draft.format==='base'?'https://example.com/v1':'https://example.com/v1/chat/completions'}/></label>
  <p>最终请求地址：{endpoint||'请输入有效的 HTTPS 地址'}</p>
  <label>Model ID<input maxLength={256} value={draft.model} disabled={disabled||!initialized} onChange={e=>change('model',e.target.value)} placeholder="供应商提供的模型 ID"/></label>
  <p>不要在名称、模型 ID 或地址中填写 API Key。凭据仅在当前生效模型的密钥设置中输入。</p>
  <div className="ws-ai-chat__actions">
   <button type="button" disabled={disabled||!initialized||!endpoint||!draft.label.trim()||!draft.model.trim()||(!draft.id&&catalog.length>=32)} onClick={saveDraft}>保存到草稿</button>
   <button type="button" disabled={disabled} onClick={()=>setDraft(blank())}>清空表单</button>
   <button type="button" disabled={disabled||!catalog.length} onClick={download}>导出模型目录</button>
   <button type="button" disabled={disabled||!initialized||!dirty||!project||!port.stageModelCatalog} onClick={()=>void stage()}>保存并在重启后应用</button>
  </div>
  {notice&&<p role="status">{notice}</p>}
 </section>;
}
