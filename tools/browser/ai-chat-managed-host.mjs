/**
 * TASK-3E-5-R1 · 独立临时 Managed Host 启动夹具（C1）
 *
 * 目的：为真实浏览器验证提供一台**能返回 `/api/workspace/state` 200** 的 Host。
 *
 * 约束（与任务书 C1 对齐）：
 * - 只用生产入口 `createShellServer({ managedStore })`，不改生产鉴权、不加测试专用成员接口；
 * - 项目登记走真实 `workspace.json`（`serializeConfig` 写出的 v4 配置），
 *   目录身份由真实 `inspectProjectRoot` 判定；
 * - 选择器只在**服务端**被 `createFakePicker` 替换（`managedStore.picker` 本来就是仅测试注入点），
 *   它不改变任何授权语义：落盘仍由 Host 自己的 `FileProjectStore` 完成；
 * - 进程只监听回环地址，随父进程 SIGTERM / stdin 关闭退出。
 *
 * 用法：
 *   node tools/browser/managed-host-task3e5-r1.mjs [--port 5177] [--base <dir>]
 * 就绪后向 stdout 打一行 JSON（`ready:true`），随后保持运行。
 */
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { createAiHostExtension } from '../../apps/server/src/ai-host-extension.ts';
import { createApprovedProviderStore } from '../../apps/server/src/ai-approved-provider-store.ts';
import {createAdapterPluginHost,createAdapterPluginPreference} from '../../apps/server/src/ai-adapter-plugins.ts';
import { createApprovalPreference } from '../../apps/server/src/ai-approval-preference.ts';
import { createProviderManagement } from '../../apps/server/src/ai-provider-management.ts';
import { createApprovedCatalogStore } from '../../apps/server/src/ai-approved-catalog.ts';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { createShellServer } from '../../apps/server/src/server.ts';
import { serializeConfig } from '../../apps/server/src/store/config.ts';
import { createFakePicker } from '../../apps/server/src/folder-picker/fake-picker.ts';
import { rootTokenOf } from '../../packages/storage/path-safety.ts';

const argOf = (name) => {
  const index = process.argv.indexOf(`--${name}`);
  return index >= 0 ? process.argv[index + 1] : null;
};

const port = Number(argOf('port') ?? process.env.R3A_HOST_PORT ?? '5177');
const baseArg = argOf('base');
const base = baseArg ? baseArg : await mkdtemp(join(tmpdir(), 'ws-3e5-r1-host-'));

const ROOT_NAMES = ['project-a', 'project-b', 'project-c'];
const FILES = {
  'project-a': { 'README.md': '# A / README\n', 'notes.md': '# A / notes\n' },
  'project-b': { 'doc.md': '# B / doc\n' },
  'project-c': { 'c.md': '# C / c\n' },
};

const roots = {};
for (const name of ROOT_NAMES) {
  const dir = join(base, name);
  await mkdir(dir, { recursive: true });
  roots[name] = dir;
  for (const [file, body] of Object.entries(FILES[name])) {
    await writeFile(join(dir, file), body, 'utf8');
  }
}

const storeDir = join(base, 'store');
await mkdir(storeDir, { recursive: true });

/** 真实 v4 配置：两个已授权项目（project-a / project-b）。 */
const projects = ['project-a', 'project-b'].map((projectId, index) => ({
  projectId,
  name: index === 0 ? '项目 A' : '项目 B',
  rootDir: roots[projectId],
  canonicalRoot: realpathSync(roots[projectId]),
  rootToken: rootTokenOf(roots[projectId]),
  grantedAt: '2026-12-04T00:00:00.000Z',
  grantSource: 'os-dialog',
}));

await writeFile(
  join(storeDir, 'workspace.json'),
  serializeConfig({
    version: 4,
    commitSeq: 0,
    issuedIds: ['project-a', 'project-b'],
    revoked: [],
    projects,
    hidden: [],
    trash: [],
  }),
  'utf8',
);

/* 服务端选择器：只在被请求时返回 project-c 目录（真实 Host 自己落盘登记）。 */
const picker = createFakePicker([{ status: 'picked', folder: { absolutePath: roots['project-c'] } }]);

const native=createRequire(import.meta.url)(resolve('packages/storage/native/windows/build/Release/ai_session_native.node'));
const keys=new Map();
const profile={id:'browser-test',label:'Browser test',model:'synthetic',endpoint:'https://provider.example/v1/chat/completions'};
const vault={read:k=>keys.get(k)??null,write:(k,v)=>{keys.set(k,v);return true;},remove:k=>{keys.delete(k);return true;}};
const models={catalog:process.env.WS_AIUX05_BROWSER==='1'?[profile,{...profile,id:'browser-test-two',label:'Browser second',model:'synthetic-two'}]:[profile],vault,canUse:()=>true,canManage:()=>true,
 fetcher:async(_url,init)=>{
  if(init.headers.Authorization!=='Bearer synthetic-browser-key')return new Response('denied',{status:401});
  if(process.env.WS_AIUX03_BROWSER==='1'||process.env.WS_AIUX04_BROWSER==='1'||process.env.WS_AIUX05_BROWSER==='1'||process.env.WS_AIUX06B_BROWSER==='1'){
   const request=JSON.parse(String(init.body)),last=request.messages.at(-1)?.content??'';
   if(last==='layout-fail')return new Response('synthetic unavailable',{status:503});
   if(last==='usage-no-tail'){
    const frame=value=>'data: '+JSON.stringify(value)+'\n\n';
    const body=frame({choices:[{index:0,delta:{content:'无 Usage 回复'},finish_reason:null}]})+
     frame({choices:[{index:0,delta:{},finish_reason:'stop'}]})+'data: [DONE]\n\n';
    return new Response(body,{headers:{'content-type':'text/event-stream'}});
   }
   if(process.env.WS_AIUX06B_BROWSER==='1'&&last==='浏览器验收问题'){
    const parts=['验','收','回复'],frame=value=>'data: '+JSON.stringify(value)+'\n\n';let timer;
    return new Response(new ReadableStream({
     start(controller){let i=0;const next=()=>{if(init.signal?.aborted){try{controller.close();}catch{}return;}if(i<parts.length){controller.enqueue(new TextEncoder().encode(frame({choices:[{index:0,delta:{content:parts[i++]},finish_reason:null}]})));timer=setTimeout(next,250);}else{controller.enqueue(new TextEncoder().encode(frame({choices:[{index:0,delta:{},finish_reason:'stop'}]})+frame({choices:[],usage:{prompt_tokens:3,completion_tokens:2,total_tokens:5}})+'data: [DONE]\n\n'));controller.close();}};next();},
     cancel(){clearTimeout(timer);}
    }),{headers:{'content-type':'text/event-stream'}});
   }
   if(last==='layout-markdown'||last==='layout-stream'||last==='composer-stop'){
    const markdown=['# 标题','', '**粗体** [安全链接](https://example.test/) [危险](/api/session-token)','', '- 列表一','- 列表二','','| A | B |','| --- | --- |','| long | '+ 'x'.repeat(160)+' |','','\x60\x60\x60js','const sample = "'+'x'.repeat(260)+'";','\x60\x60\x60','','<script>window.__layoutInjected=true</script>','![remote](https://example.test/image.png)'].join('\n');
    const parts=last==='layout-markdown'?[markdown]:['流式😀','继续生成😀','最后回复'];
    let timer;
    const frame=value=>'data: '+JSON.stringify(value)+'\n\n';
    return new Response(new ReadableStream({
     start(controller){let i=0;const next=()=>{if(init.signal?.aborted){try{controller.close();}catch{}return;}if(i<parts.length){controller.enqueue(new TextEncoder().encode(frame({choices:[{index:0,delta:{content:parts[i++]},finish_reason:null}]})));timer=setTimeout(next,last==='composer-stop'?3500:last==='layout-stream'?900:25);}else{controller.enqueue(new TextEncoder().encode(frame({choices:[{index:0,delta:{},finish_reason:'stop'}]})+'data: [DONE]\n\n'));controller.close();}};next();},
     cancel(){clearTimeout(timer);}
    }),{headers:{'content-type':'text/event-stream'}});
   }
  }
  if(process.env.WS_AIUX06B_BROWSER==='1'){
   // The managed-chat browser gate observes the real progressive counter, so
   // deliberately pace one-character SSE deltas beyond its 100ms poll interval.
   const chars=Array.from('验收回复');
   const frames=[
    ...chars.map(content=>'data: '+JSON.stringify({choices:[{index:0,delta:{content},finish_reason:null}]})+'\\n\\n'),
    'data: '+JSON.stringify({choices:[{index:0,delta:{},finish_reason:'stop'}]})+'\\n\\n',
    'data: '+JSON.stringify({choices:[],usage:{prompt_tokens:3,completion_tokens:2,total_tokens:5}})+'\\n\\n',
    'data: [DONE]\\n\\n'
   ];
   return new Response(new ReadableStream({
    start(controller){let i=0,timer;const push=()=>{if(init.signal?.aborted){try{controller.close();}catch{}return;}if(i>=frames.length){controller.close();return;}controller.enqueue(new TextEncoder().encode(frames[i++]));timer=setTimeout(push,i<=4?260:0);};push();},
    cancel(){clearTimeout(timer);}
   }),{headers:{'content-type':'text/event-stream'}});
  }
  const text='data: {"choices":[{"index":0,"delta":{"content":"验收回复"},"finish_reason":null}]}\\n\\ndata: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\\n\\ndata: {"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":2,"total_tokens":5}}\\n\\ndata: [DONE]\\n\\n';
  return new Response(text,{headers:{'content-type':'text/event-stream'}});
 }};
const v2=process.env.WS_CFG08_BROWSER==='1';
const personal=v2&&process.env.WS_CFG08_PERSONAL==='1';
const server = await createShellServer({port,managedStore:{dir:storeDir,picker},createLocalExtension:deps=>{
 const legacy=createApprovedCatalogStore(storeDir,vault);
 const activeModels=v2?{...models,catalog:[],fetcher:async(url,init)=>{
  if(new Headers(init.headers).get('authorization')==='Bearer network-fixture-key')throw new TypeError('private fixture details',{cause:Object.assign(Error('private network-fixture-key'),{code:'ECONNREFUSED'})});
  if(new Headers(init.headers).get('authorization')!=='Bearer synthetic-browser-key')return new Response('denied',{status:401});
  if(init.method==='GET')return Response.json({data:[{id:new URL(url).hostname==='apihub.agnes-ai.cn'?'agnes-3.0-flash':'synthetic'},{id:'synthetic-two'}]});
  if(new URL(url).hostname==='apihub.agnes-ai.cn'&&JSON.parse(String(init.body)).model==='agnes-3.0-flash'){
   // Reconstructed redacted Agnes response; synthetic metadata and counters.
   const meta={id:'fixture-id',object:'chat.completion.chunk',created:1,model:'agnes-3.0-flash'};
   const frames=[{...meta,choices:[{index:0,delta:{content:'验收回复'},finish_reason:null}]},{...meta,choices:[{index:0,delta:{},finish_reason:'stop'}]},{...meta,choices:[{index:0,delta:{}}],usage:{prompt_tokens:3,completion_tokens:2,total_tokens:5,fixture_extra_a:1,fixture_extra_b:2}}];
   return new Response(frames.map(f=>'data: '+JSON.stringify(f)+'\n\n').join('')+'data: [DONE]\n\n',{headers:{'content-type':'text/event-stream'}});
  }
  return models.fetcher(url,init);
 }}:models;
 const providerManagement=v2?createProviderManagement({store:createApprovedProviderStore(storeDir,vault),legacy,models:activeModels,adapterPlugins:createAdapterPluginHost(createAdapterPluginPreference(storeDir,vault)),storeScope:realpathSync.native(storeDir).toLowerCase(),actorId:deps.actorId,authorize:()=>!deps.isDisposed(),approvalMode:personal?'personal':'strict',modePreference:createApprovalPreference(storeDir,vault),approveMode:async()=>true,approveSave:async()=>{if(personal)throw Error('personal must not prompt');return true;},approveProbe:async()=>{if(personal)throw Error('personal must not prompt');return true;}}):undefined;
 return createAiHostExtension({...deps,config:{native,projects:projects.filter(p=>p.projectId==='project-a').map(p=>({projectId:p.projectId,rootToken:p.rootToken})),models:activeModels,...(providerManagement?{providerManagement}:{catalogActivation:{store:legacy,approve:async()=>true}})}});
}});

const health = await (await fetch(`${server.url}/api/health`)).json();
const snapshotResponse = await fetch(`${server.url}/api/workspace/state`);
const snapshot = await snapshotResponse.json();

process.stdout.write(
  `${JSON.stringify({
    ready: true,
    url: server.url,
    port,
    base,
    storeDir,
    roots,
    workspaceKey: health.workspaceKey ?? null,
    snapshotStatus: snapshotResponse.status,
    snapshotProjects: Array.isArray(snapshot?.projects)
      ? snapshot.projects.map((item) => item.projectId)
      : null,
    snapshotWorkspaceKey: snapshot?.workspaceKey ?? null,
  })}\n`,
);

const shutdown = async () => {
  await server.close().catch(() => {});
  process.exit(0);
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
// CI owns this process and stops the exact process tree after the browser gate.
