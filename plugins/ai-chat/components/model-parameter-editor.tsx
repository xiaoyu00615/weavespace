import {effectiveApprovedParameters,type AiApprovedParameterView} from '../../../packages/contracts/ai-approved-parameter-view.ts';
import {useId} from 'react';
import type {AiModelParameterOverrides} from '../../../packages/contracts/ai-model-parameters.ts';
import {ChatIcon} from './chat-action.tsx';
import {PARAMETER_FIELDS,editParameter,applyCapacityPreset,previewParameterDraft} from './model-parameter-editor-policy.ts';
type Props={scope:'provider'|'model';value?:AiModelParameterOverrides;providerDefaults?:AiModelParameterOverrides;approved?:AiApprovedParameterView;disabled:boolean;onChange:(v:AiModelParameterOverrides)=>void};
const sourceText={builtin:'内置',plugin:'插件建议','user-provider':'用户供应商','user-model':'用户模型'} as const;
const fmt=(v:number|null)=>v===null?'自动 / 未指定':v.toLocaleString();
export function ModelParameterEditor({scope,value,providerDefaults,approved,disabled,onChange}:Props){
 const id=useId();
 const preview=scope==='provider'?previewParameterDraft(value):previewParameterDraft(providerDefaults,value);
 const count=Object.keys(value??{}).length;
 const confirmed=approved?effectiveApprovedParameters(approved):null;
 const approvedLocal=confirmed?{maxInputChars:confirmed.maxInputChars,maxInputBytes:confirmed.context.maxDraftBytes,maxContextBytes:confirmed.context.maxBytes,maxContextMessages:confirmed.context.maxMessages,timeoutMs:confirmed.timeoutMs}:null;
 const live=preview?{maxInputChars:preview.effective.maxInputChars,maxInputBytes:preview.effective.context.maxDraftBytes,maxContextBytes:preview.effective.context.maxBytes,maxContextMessages:preview.effective.context.maxMessages,timeoutMs:preview.effective.timeoutMs}:null;
 return <details className="ws-ai-advanced" data-ai-advanced={scope}>
  <summary><ChatIcon name="sliders"/><span>{scope==='provider'?'供应商默认参数':'高级参数'}</span><small>{count?count+' 项自定义':'继承默认'}</small></summary>
  <div className="ws-ai-advanced__body">
   <p>空白继承上一级；自动表示明确不发送该参数（超时为 Host 默认）。当前预览仅含内置与用户草稿，未包含动态插件建议；保存后以实际 Host 为准。</p>
   {approved&&<p data-ai-approved-readback>下方同时显示最近一次 Host 已批准读回的参数及来源；重新读取可更新。{approved.diagnostic?' 插件建议无效、冲突或不兼容，已回退。':''}</p>}
   <div className="ws-ai-advanced__presets"><label>容量预设<select aria-label="容量预设" data-ai-capacity-preset disabled={disabled} value="" onChange={e=>{const v=e.target.value;if(v==='standard'||v==='extended'||v==='long'||v==='large')onChange(applyCapacityPreset(value,v));}}><option value="">选择容量预设…</option><option value="standard">标准 · 16K 字符</option><option value="extended">扩展 · 32K 字符</option><option value="long">长文本 · 64K 字符</option><option value="large">超长 · 128K 字符（受 Host 限制）</option></select></label><button type="button" disabled={disabled||!count} onClick={()=>onChange({})}>全部继承</button></div>
   {PARAMETER_FIELDS.map(field=>{
    const own=value?.[field.key],r=preview?.resolved,requested=r?.values[field.key],actual=live&&Object.hasOwn(live,field.key)?live[field.key as keyof typeof live]:requested;
    const name=id+'-'+field.key;
    return <div key={field.key} className="ws-ai-advanced__field" data-ai-parameter={field.key}>
     <label htmlFor={name}>{field.label}<small>{field.unit}</small></label>
     <div className="ws-ai-advanced__controls">
      <input id={name} aria-label={field.label} data-ai-param-value={field.key} type="number" step={field.key==='temperature'||field.key==='topP'?'any':'1'} value={own??''} placeholder={own===null?'自动':'继承'} disabled={disabled} onChange={e=>onChange(editParameter(value,field.key,e.target.value===''?undefined:e.target.valueAsNumber))}/>
      <select aria-label={field.label+'预设'} data-ai-param-preset={field.key} value="" disabled={disabled} onChange={e=>{if(e.target.value!=='')onChange(editParameter(value,field.key,Number(e.target.value)));}}><option value="">预设…</option>{field.presets.map(n=><option key={n} value={n}>{n.toLocaleString()}</option>)}</select>
      {field.nullable&&<button type="button" data-ai-param-auto={field.key} aria-pressed={own===null} disabled={disabled||own===null} onClick={()=>onChange(editParameter(value,field.key,null))}>自动</button>}
      <button type="button" aria-label={field.label+'恢复继承'} data-ai-param-inherit={field.key} disabled={disabled||own===undefined} onClick={()=>onChange(editParameter(value,field.key,undefined))}>继承</button>
     </div>
     {r&&requested!==undefined&&<p className="ws-ai-advanced__source" data-ai-param-source={r.sources[field.key]}>草稿：{fmt(requested)} · {sourceText[r.sources[field.key]]}{actual!==undefined&&actual!==requested?' · Host 有效上限 '+fmt(actual):''}</p>}
     {approved&&<p className="ws-ai-advanced__source" data-ai-approved-source={approved.sources[field.key]}>已批准：{fmt(approved.values[field.key])} · {sourceText[approved.sources[field.key]]}{approvedLocal&&Object.hasOwn(approvedLocal,field.key)&&approvedLocal[field.key as keyof typeof approvedLocal]!==approved.values[field.key]?' · 有效值 '+fmt(approvedLocal[field.key as keyof typeof approvedLocal]):''}</p>}
    </div>;
   })}
   {!preview&&<p role="status" data-ai-parameter-invalid>参数无效或相互冲突，修正后才可保存。</p>}
   {preview&&preview.effective.limited.length>0&&<p role="status" data-ai-parameter-bounded>部分配置超过当前 Host 硬上限；保留填写值，但运行时只使用标示的有效值。</p>}
   <p>Token 窗口为模型能力说明，不等同本地上下文字节。最大输出为请求参数，仍受本地 64 KiB 输出保护；不同供应商可能不支持所填参数。</p>
  </div>
 </details>;
}
