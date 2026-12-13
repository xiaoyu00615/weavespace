import { useEffect, useId, useRef, useState } from 'react';
import { checkLocalDiagnostics, hostIdentityStatus, type DiagnosticsResult, type CheckResult } from '../client/local-diagnostics.ts';
import { useCapabilities } from '../capabilities/CapabilityContext';
import { useWorkspace } from '../state/WorkspaceContext';
import type { CoreNavKey } from '../state/types';
import { PluginPanel } from './PluginPanel';
import { TrashPanel } from './TrashPanel';

type SectionKey = Exclude<CoreNavKey, 'projects'>;

const SECTIONS: Record<SectionKey, { title: string; description: string }> = {
  trash: { title: '回收区', description: '查看当前项目的回收记录，并将可以恢复的项目放回原位置。' },
  plugins: { title: '插件', description: '查看本机已注册的插件及其能力，按需启用或停用。' },
  diagnostics: { title: '诊断', description: '查看工作台当前状态，按需检查本机 Host 连接，不扫描或修改文件。' },
};

const CHECK_LABEL:Record<CheckResult['state'],string>={
 ready:'正常',disabled:'未启用',legacy:'旧版单项目 Host','http-error':'HTTP 请求失败',
 'invalid-response':'响应格式不匹配',timeout:'连接超时',unreachable:'无法连接',cancelled:'已取消'
};
function HealthCheck({result}:{result:CheckResult}){
 return <>{CHECK_LABEL[result.state]}{result.httpStatus!==undefined?' · HTTP '+result.httpStatus:''} · {result.elapsedMs} ms</>;
}
function LocalConnectionCheck({workspaceKey,live}:{workspaceKey:string|null;live:boolean}){
 const [result,setResult]=useState<DiagnosticsResult|null>(null);
 const [busy,setBusy]=useState(false);
 const operation=useRef<AbortController|null>(null);
 useEffect(()=>()=>{operation.current?.abort();operation.current=null;},[]);
 async function check(){
  if(operation.current)return;
  const controller=new AbortController();
  operation.current=controller;setBusy(true);setResult(null);
  try{
   const next=await checkLocalDiagnostics(controller.signal);
   if(operation.current===controller&&!controller.signal.aborted)setResult(next);
  }finally{if(operation.current===controller){operation.current=null;setBusy(false);}}
 }
 const identity=result?hostIdentityStatus(result.host,workspaceKey,live):'unconfirmed';
 return <section className="workbench-page__card" aria-label="本机连接检查">
  <h2>本机连接检查</h2>
  <p>只读取当前页面同源的健康接口；不请求密钥、项目内容或外部模型。检查结果是当时的状态，不持续轮询。</p>
  <button className="chip" type="button" data-diagnostics-check disabled={busy} onClick={()=>void check()}>{busy?'检查中…':'检查本机连接'}</button>
  {busy&&<p role="status">正在检查 Host 与普通 AI 扩展…</p>}
  {result&&<div role="status" data-diagnostics-result>
   <dl className="workbench-page__facts">
    <div><dt>Host（经当前页面访问）</dt><dd data-diagnostics-host={result.host.state}><HealthCheck result={result.host}/></dd></div>
    <div><dt>当前工作区身份</dt><dd data-diagnostics-identity={identity}>{identity==='match'?'匹配':identity==='mismatch'?'不匹配，请核对启动目录':'尚未确认（演示、空工作区或不可用）'}</dd></div>
    <div><dt>普通 AI 扩展</dt><dd data-diagnostics-ai={result.ai.state}><HealthCheck result={result.ai}/></dd></div>
   </dl>
   {result.host.state!=='ready'&&<p>检查 Host 是否启动、Shell 代理端口是否正确。开发模式可在原启动目录运行 npm run dev:doctor（使用相同参数）。不要删除 workspace.lock。</p>}
   {result.host.state==='ready'&&result.ai.state==='disabled'&&<p>核心工作台可用，普通 AI 扩展未启用。已完成 AI 初始化时，可保存文档并正常关闭 Host，再使用 npm run dev:ai（相同 workspace store）。</p>}
   {result.ai.state==='ready'&&<p>AI 扩展已装配；不代表供应商、密钥或模型连接已验证。</p>}
  </div>}
 </section>;
}

function DiagnosticsSummary() {
  const { state } = useWorkspace();
  const { registry, ready } = useCapabilities();
  const plugins = ready ? registry.list() : [];
  const readyProjects = state.projects.filter((project) => project.status === 'READY').length;
  const unavailableProjects = state.projects.filter((project) => project.status === 'UNAVAILABLE').length;

  return (
    <>
      <section className="workbench-page__card" aria-label="状态概览">
        <h2>状态概览</h2>
        <dl className="workbench-page__facts">
          <div><dt>工作模式</dt><dd>{state.mode === 'live' ? '真实文件' : '演示'}</dd></div>
          <div><dt>项目</dt><dd>{state.projects.length ? `${readyProjects} 个可用 · ${unavailableProjects} 个不可用` : '没有项目记录'}</dd></div>
          <div><dt>插件注册表</dt><dd>{ready ? `${plugins.length} 个已注册 · ${plugins.filter((plugin) => plugin.status === 'ACTIVE').length} 个已启用` : '初始化中'}</dd></div>
        </dl>
      </section>
      <LocalConnectionCheck key={JSON.stringify([state.mode,state.workspaceMode,state.workspaceKey])} workspaceKey={state.workspaceKey} live={state.mode==='live'&&state.workspaceMode==='multi'}/>
      <section className="workbench-page__card" aria-label="最近提示">
        <h2>最近提示</h2>
        <p>{state.notice || '暂无提示。'}</p>
      </section>
    </>
  );
}

/** 一级页面只替换可见区域；项目工作台的组件和状态由 Shell 保留。 */
export function WorkbenchSectionPage({ section }: { section: SectionKey }) {
  const { dispatch } = useWorkspace();
  const titleId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const { title, description } = SECTIONS[section];

  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, [section]);

  return (
    <main className="workbench-page" aria-labelledby={titleId}>
      <div className="workbench-page__inner">
        <header className="workbench-page__header">
          <div>
            <h1 id={titleId} ref={heading} tabIndex={-1}>{title}</h1>
            <p>{description}</p>
          </div>
          <button type="button" className="chip" onClick={() => {
            document.getElementById('workbench-nav-projects')?.focus();
            dispatch({ type: 'SET_NAV_KEY', key: 'projects' });
          }}>返回项目</button>
        </header>
        {section === 'trash' ? <TrashPanel /> : section === 'plugins' ? <PluginPanel /> : <DiagnosticsSummary />}
      </div>
    </main>
  );
}
