/**
 * Shell 能力注册表（S10-A）——**组合根**。
 *
 * 这是 Shell 唯一 import 具体插件模块的地方：把插件（manifest + 模块）交给
 * `packages/plugin-runtime` 的注册表，之后所有组件只按**能力名**取实现
 * （`file.viewer`），不 import 任何插件的解析/渲染代码。
 *
 * 边界：
 * - 权限、存储、条件保存仍由 Core 的 CommandBus / PermissionService 强制，插件拿不到这些入口；
 * - 停用某个插件只影响「用什么渲染」，不影响文件树、会话、草稿与保存链路；
 * - 注册顺序即优先级：Markdown 先注册，通用文本作为回退。
 */
import {
  createPluginRuntime,
  type PluginModule,
  type PluginRuntime,
} from '../../../../packages/plugin-runtime/index.ts';
import { createShellDiagnostics, type ShellDiagnostics } from '../diagnostics/shell-diagnostics.ts';
import { createHostPluginSnapshot } from './host-plugin-snapshot.ts';
import type { AiAdapterPluginInfo } from '../../../../packages/contracts/ai-adapter-plugins.ts';
import type { PluginManifest, PluginStatus, ViewerCapability } from '../../../../packages/contracts/types.ts';
import markdownManifest from '../../../../plugins/markdown/manifest.json';
import plaintextManifest from '../../../../plugins/plaintext/manifest.json';
import { createMarkdownClientModule } from '../../../../plugins/markdown/client.tsx';
import { createPlaintextClientModule } from '../../../../plugins/plaintext/client.tsx';
import jsonManifest from '../../../../plugins/json-tools/manifest.json';
import {createJsonClientModule} from '../../../../plugins/json-tools/client.tsx';
import { resolveExactThenFallback } from './viewer-resolution.ts';
import imageManifest from '../../../../plugins/image-viewer/manifest.json';
import { createImageViewerClientModule } from '../../../../plugins/image-viewer/client.tsx';
import { isBinaryPreviewExtension } from '../../../../packages/contracts/readonly-preview.ts';

import summaryManifest from '../../../../plugins/workspace-summary/manifest.json';
import { createWorkspaceSummaryClientModule } from '../../../../plugins/workspace-summary/client.tsx';
import { collectContextPanels, type ContextPanelContribution } from './context-panels.ts';
import { collectSidePanels, type SidePanelContribution } from './side-panels.ts';
import dockStatusManifest from '../../../../plugins/dock-status/manifest.json';
import { createDockStatusClientModule } from '../../../../plugins/dock-status/client.tsx';
import terminalManifest from '../../../../plugins/terminal/manifest.json';
import { createTerminalClientModule } from '../../../../plugins/terminal/client.tsx';
import {
  createTerminalDeactivationGuard,
  type TerminalDeactivationGuardPort
} from './terminal-guard.ts';
import { confirmTerminalDeactivation } from './terminal-deactivation.ts';
import { collectBottomPanels, type BottomPanelContribution } from './bottom-panels.ts';
import profileManifest from '../../../../plugins/profile/manifest.json';
import { createProfileClientModule, PROFILE_PAGE_DESCRIPTOR } from '../../../../plugins/profile/client.tsx';
import { createProfileStore } from '../../../../plugins/profile/profile-store.ts';
import diagnosticsPageManifest from '../../../../plugins/diagnostics-page/manifest.json';
import { createDiagnosticsPageClientModule, DIAGNOSTICS_PAGE_DESCRIPTOR } from '../../../../plugins/diagnostics-page/client.ts';
import trashPageManifest from '../../../../plugins/trash-page/manifest.json';
import { createTrashPageClientModule, TRASH_PAGE_DESCRIPTOR } from '../../../../plugins/trash-page/client.ts';
import projectWorkbenchManifest from '../../../../plugins/project-workbench/manifest.json';
import { createProjectWorkbenchClientModule, PROJECT_WORKBENCH_DESCRIPTOR } from '../../../../plugins/project-workbench/client.ts';
import pluginManagerManifest from '../../../../plugins/plugin-manager/manifest.json';
import { createPluginManagerClientModule, PLUGIN_MANAGER_DESCRIPTOR } from '../../../../plugins/plugin-manager/client.ts';
import type { LocalProfileReader, PrimaryPageDescriptor } from '../../../../packages/contracts/types.ts';
import { collectPrimaryPages, collectInstalledPrimaryPages, type PrimaryPageContribution, type InstalledPrimaryPage, type TrustedPrimaryPageDescriptor } from './primary-pages.ts';
import { collectPageRegions, type PageRegionContribution, type PageRegionProjection } from './page-regions.ts';
import {projectWorkbenchRegionPanels,type WorkbenchRegionSnapshot} from './workbench-region-panels.ts';
import {WORKBENCH_CATALOG_PLACEMENTS} from '../../../../packages/contracts/project-workbench-regions.ts';
import type { PreferenceStorage } from '../preferences/workbench-preferences.ts';
import aiChatManifest from '../../../../plugins/ai-chat/manifest.json';
import { createAiChatClientModule } from '../../../../plugins/ai-chat/client.tsx';
import { createAiClient } from '../client/ai-client.ts';
import dshAgentManifest from '../../../../plugins/dsh-ai/manifest.json';
import { createDshAgentClientModule } from '../../../../plugins/dsh-ai/client.tsx';
import { createAgentClient } from '../client/agent-client.ts';
import {
  isPersistablePluginId,
  shouldActivatePlugin,
  type PluginPreferenceStore,
} from '../preferences/workbench-preferences.ts';

export interface ShellPluginInfo {
  pluginId: string;
  version: string;
  apiVersion: string;
  status: PluginStatus;
  capabilities: string[];
  fileExtensions: string[];
  requires: string[];
  requestedPermissions: string[];
  entrypoints: { host?: string; client?: string };
  /** 清单里的用户可见名称与中文简介，统一来自插件自身 manifest。 */
  readonly protectedPage?: boolean;
  displayName?: string;
  description?: string;
  errorCode?: string;
  errorMessage?: string;
}

export type ViewerResolution =
  | { ok: true; providerId: string; viewer: ViewerCapability }
  | { ok: false; errorCode: string; reason: string };

export interface ShellCapabilityRegistry {
  readonly runtime: PluginRuntime;
  readonly diagnostics?: ShellDiagnostics;
  readonly profile: LocalProfileReader;
  primaryPages(): readonly PrimaryPageContribution[];
  installedPrimaryPages(): readonly InstalledPrimaryPage[];
  pageRegions(): readonly PageRegionContribution[];
  pageRegionPlacements(): PageRegionProjection;
  workbenchRegionPanels(): WorkbenchRegionSnapshot;
  /** Read-only source facts for the UI catalog; placement acceptance remains P04-owned. */
  pluginCatalogFacts(): {
    readonly plugins: readonly ShellPluginInfo[];
    readonly installedPages: readonly InstalledPrimaryPage[];
    readonly activePages: readonly PrimaryPageContribution[];
    readonly regions: readonly PageRegionContribution[];
    readonly projection: PageRegionProjection;
    readonly declarations: typeof WORKBENCH_CATALOG_PLACEMENTS;
  };
  /**
   * 显式启动已登记插件（S10-A-R2）。
   *
   * 构造注册表**只登记、不启动**；启动由宿主在受控时机调用一次。
   * 重复调用返回同一个 Promise：StrictMode 重放 effect 不会重复激活插件。
   */
  start(): Promise<void>;
  list(): ShellPluginInfo[];
  /** Refresh Host-owned plugin facts, not a browser activation preference. */
  refreshHostPlugins?(): Promise<void>;
  /** Host snapshot publication is independent of local runtime lifecycle. */
  subscribeHostPlugins?(listener:()=>void):()=>void;
  isActive(pluginId: string): boolean;
  /** 启用/停用某个插件（停用只影响它提供的能力）。 */
  setEnabled(pluginId: string, enabled: boolean): Promise<{ ok: boolean; errorCode?: string; reason?: string }>;
  /** 按扩展名解析查看器；没有可用实现时返回可识别错误，不抛。 */
  resolveViewer(extension: string): ViewerResolution;
  contextPanels(): readonly ContextPanelContribution[];
  sidePanels(): readonly SidePanelContribution[];
  bottomPanels(): readonly BottomPanelContribution[];
  /** 注入「某插件是否还有未保存内容」，用于阻止会丢草稿的停用。 */
  setDirtyChecker(check: (pluginId: string) => boolean): void;
}

/** 小写扩展名（含点）；没有扩展名时返回空串。 */
export function extensionOf(pathOrName: string): string {
  const base = pathOrName.replace(/\\/g, '/').split('/').pop() ?? pathOrName;
  const dot = base.lastIndexOf('.');
  return dot <= 0 ? '' : base.slice(dot).toLowerCase();
}

const VIEWER_CAPABILITY = 'file.viewer';

interface RegistryPlugin {
  manifest: PluginManifest;
  module: PluginModule;
  activate: boolean;
  readonly primaryPage?: PrimaryPageDescriptor;
}

const BUILTIN_PLUGINS: readonly RegistryPlugin[] = [
  { manifest: markdownManifest as PluginManifest, module: createMarkdownClientModule(), activate: true },
  { manifest: plaintextManifest as PluginManifest, module: createPlaintextClientModule(), activate: true },
  { manifest: jsonManifest as PluginManifest, module: createJsonClientModule(), activate: true },
  { manifest: imageManifest as PluginManifest, module: createImageViewerClientModule(), activate: true },
  { manifest: summaryManifest as PluginManifest, module: createWorkspaceSummaryClientModule(), activate: true },
  { manifest: dockStatusManifest as PluginManifest, module: createDockStatusClientModule(), activate: true },
  { manifest: terminalManifest as PluginManifest, module: createTerminalClientModule(), activate: false },
];

export interface ShellCapabilityRegistryOptions {
  /** Trusted host mode check; no real AI requests in Demo or legacy mode. */
  aiAllowed?: () => boolean;
  /** 追加插件（测试用替代实现）；排在内置插件之后，只在回退时生效。 */
  extraPlugins?: readonly { manifest: PluginManifest; module: PluginModule; activate?: boolean }[];
  /** User-owned activation overrides, stored separately from project/session data. */
  preferences?: PluginPreferenceStore;
  profileStorage?: PreferenceStorage | null;
  /** Trusted composition root only. Headless callers without a view do not register the page. */
  renderDiagnosticsPage?: () => unknown;
  renderTrashPage?: () => unknown;
  renderProjectWorkbenchPage?: () => unknown;
  /** Trusted Shell view port; without it the protected manager page is not registered. */
  renderPluginManagerPage?: () => unknown;
  /** 初始就停用的插件 id（用于验证回退路径）。 */
  disabled?: readonly string[];
  /** Trusted test/composition port for terminal deactivation; defaults to the real Host guard fetch. */
  terminalDeactivationGuard?: TerminalDeactivationGuardPort;
}

export function createShellCapabilityRegistry(
  options: ShellCapabilityRegistryOptions = {},
): ShellCapabilityRegistry {
  let dirtyChecker: (pluginId: string) => boolean = () => false;

  const runtime = createPluginRuntime({
    hasDirtyState: (pluginId) => dirtyChecker(pluginId),
  });
  const terminalDeactivation = options.terminalDeactivationGuard ?? createTerminalDeactivationGuard({
    isActive: () => runtime.status(terminalManifest.id)?.status === 'ACTIVE'
  });

  const profileStore=createProfileStore(options.profileStorage??null);
  const profile:LocalProfileReader=Object.freeze({read:()=>profileStore.read(),effectiveDisplayName:()=>profileStore.effectiveDisplayName()});
  const aiClient=createAiClient(options.aiAllowed,()=>profile.effectiveDisplayName());
  const hostSnapshot=createHostPluginSnapshot<AiAdapterPluginInfo>(
    ()=>!!options.aiAllowed?.()&&!!aiClient.adapterPlugins,
    async()=> (await aiClient.adapterPlugins!.list()).filter(p=>!runtime.status(p.manifest.id)),
  );
  const refreshHostPlugins=hostSnapshot.refresh;
  const guardedBuiltinPlugins: readonly RegistryPlugin[] = BUILTIN_PLUGINS.map((plugin) =>
    plugin.manifest.id === terminalManifest.id
      ? {
          ...plugin,
          module: {
            ...plugin.module,
            canDeactivate: () => terminalDeactivation.canDeactivate()
          }
        }
      : plugin
  );
  const plugins: RegistryPlugin[] = [
    ...guardedBuiltinPlugins,
    { manifest: profileManifest as PluginManifest, module: createProfileClientModule(profileStore), activate: true, primaryPage: PROFILE_PAGE_DESCRIPTOR },
    ...(options.renderDiagnosticsPage ? [{ manifest: diagnosticsPageManifest as PluginManifest, module: createDiagnosticsPageClientModule(options.renderDiagnosticsPage), activate: true, primaryPage: DIAGNOSTICS_PAGE_DESCRIPTOR }] : []),
    ...(options.renderTrashPage ? [{ manifest: trashPageManifest as PluginManifest, module: createTrashPageClientModule(options.renderTrashPage), activate: true, primaryPage: TRASH_PAGE_DESCRIPTOR }] : []),
    ...(options.renderProjectWorkbenchPage ? [{ manifest: projectWorkbenchManifest as PluginManifest, module: createProjectWorkbenchClientModule(options.renderProjectWorkbenchPage), activate: true, primaryPage: PROJECT_WORKBENCH_DESCRIPTOR }] : []),
    ...(options.renderPluginManagerPage ? [{ manifest: pluginManagerManifest as PluginManifest, module: createPluginManagerClientModule(options.renderPluginManagerPage), activate: true, primaryPage: PLUGIN_MANAGER_DESCRIPTOR }] : []),
    { manifest: aiChatManifest as PluginManifest, module: createAiChatClientModule(aiClient), activate: false },
    { manifest: dshAgentManifest as PluginManifest, module: createDshAgentClientModule(createAgentClient(options.aiAllowed)), activate: false },
    // Extra providers may supply V1 capabilities, never trusted metadata or aliases.
    ...(options.extraPlugins ?? []).map((p) => ({ manifest:p.manifest, module:p.module, activate: p.activate ?? true })),
  ];

  const diagnostics=createShellDiagnostics([...BUILTIN_PLUGINS.map(p=>p.manifest.id),profileManifest.id,aiChatManifest.id,dshAgentManifest.id,...(options.renderDiagnosticsPage?[diagnosticsPageManifest.id]:[]),...(options.renderTrashPage?[trashPageManifest.id]:[]),...(options.renderProjectWorkbenchPage?[projectWorkbenchManifest.id]:[]),...(options.renderPluginManagerPage?[pluginManagerManifest.id]:[])]);
  runtime.subscribeLifecycle(diagnostics.captureLifecycle);
  const disabled = new Set(options.disabled ?? []);
  const manifestOf = (pluginId: string): PluginManifest | undefined =>
    plugins.find((plugin) => plugin.manifest.id === pluginId)?.manifest;
  const autoStart: string[] = [];
  const trustedPages: TrustedPrimaryPageDescriptor[] = [];
  let protectedWorkbenchRegistered = false;
  let protectedPluginManagerRegistered = false;
  const isProtectedWorkbench = (id: string) => protectedWorkbenchRegistered && id === projectWorkbenchManifest.id;
  const isProtectedPluginManager = (id: string) => protectedPluginManagerRegistered && id === pluginManagerManifest.id;

  for (const plugin of plugins) {
    const registered = runtime.register(plugin.manifest, plugin.module);
    if (!registered.ok && registered.errorCode) {
      // 注册失败不阻断宿主：记录在 record 上（status=BLOCKED_DEPENDENCY），
      // 宿主按能力解析时会得到 ERR_CAPABILITY_MISSING，而不是崩溃。
      continue;
    }
    if (registered.ok && plugin.primaryPage) trustedPages.push(Object.freeze({owner:plugin.manifest.id,descriptor:plugin.primaryPage}));
    if (registered.ok && plugin.manifest.id === projectWorkbenchManifest.id && plugin.primaryPage === PROJECT_WORKBENCH_DESCRIPTOR) protectedWorkbenchRegistered = true;
    if (registered.ok && plugin.manifest.id === pluginManagerManifest.id && plugin.primaryPage === PLUGIN_MANAGER_DESCRIPTOR) protectedPluginManagerRegistered = true;
    const wantsActivation = shouldActivatePlugin(plugin.manifest.id, plugin.activate, options.preferences);
    // UI activation is a saved preference, not a grant to contact the AI Host.
    // Initial workspace mode may still be Demo while the real workspace restores.
    // The AI client checks current trusted mode for each request independently.
    if (isProtectedWorkbench(plugin.manifest.id) || isProtectedPluginManager(plugin.manifest.id) || (wantsActivation && !disabled.has(plugin.manifest.id))) {
      autoStart.push(plugin.manifest.id);
    }
  }

  Object.freeze(trustedPages);
  const collectWorkbenchRegionFacts=()=>{
    const pages=collectPrimaryPages(runtime,trustedPages);
    const regions=collectPageRegions(runtime,pages);
    const snapshot=projectWorkbenchRegionPanels(pages,regions,collectSidePanels(runtime),collectBottomPanels(runtime,'page-region'));
    return {pages,regions,snapshot};
  };
  const workbenchRegionPanels=()=>collectWorkbenchRegionFacts().snapshot;

  /** 启动结果只计算一次；StrictMode 重放时复用同一个 Promise。 */
  let startPromise: Promise<void> | null = null;

  return {
    runtime,
    diagnostics,
    profile,
    primaryPages:()=>collectPrimaryPages(runtime,trustedPages),
    installedPrimaryPages:()=>collectInstalledPrimaryPages(runtime,trustedPages),
    pageRegions:()=>collectPageRegions(runtime,collectPrimaryPages(runtime,trustedPages)),
    workbenchRegionPanels,
    pageRegionPlacements:()=>workbenchRegionPanels().projection,
    pluginCatalogFacts() {
      const {pages,regions,snapshot}=collectWorkbenchRegionFacts();
      const declarations=WORKBENCH_CATALOG_PLACEMENTS.filter(declaration=>{
        const manifest=manifestOf(declaration.pluginId);
        return manifest?.id===declaration.pluginId&&manifest.provides.includes(declaration.capability);
      });
      return {
        plugins:this.list(),
        installedPages:collectInstalledPrimaryPages(runtime,trustedPages),
        activePages:pages,
        regions,
        projection:snapshot.projection,
        declarations,
      };
    },
    start() {
      if (!startPromise) {
        startPromise = Promise.all(autoStart.map((id) => runtime.activate(id))).then(
          () => { diagnostics.markReady(); },
        );
      }
      return startPromise;
    },

    refreshHostPlugins,
    subscribeHostPlugins:hostSnapshot.subscribe,
    list() {
      const local:ShellPluginInfo[]=runtime.list().map((record) => {
        const manifest = manifestOf(record.pluginId);
        return {
          pluginId: record.pluginId,
          version: record.version,
          apiVersion: record.apiVersion,
          status: record.status,
          capabilities: [...record.capabilities],
          fileExtensions: [...record.fileExtensions],
          requires: [...(manifest?.requires ?? [])],
          requestedPermissions: [...(manifest?.requestedPermissions ?? [])],
          entrypoints: { ...(manifest?.entrypoints ?? {}) },
          ...(isProtectedWorkbench(record.pluginId) || isProtectedPluginManager(record.pluginId) ? { protectedPage: true } : {}),
          ...(manifest?.displayName ? { displayName: manifest.displayName } : {}),
          ...(manifest?.description ? { description: manifest.description } : {}),
          ...(record.lastErrorCode ? { errorCode: record.lastErrorCode } : {}),
          ...(record.lastErrorMessage ? { errorMessage: record.lastErrorMessage } : {}),
        };
      });
      const hosted:ShellPluginInfo[]=hostSnapshot.list().map(({manifest:m,status,errorCode})=>({pluginId:m.id,version:m.version,apiVersion:m.apiVersion,status,capabilities:[...m.provides],fileExtensions:[...m.fileExtensions],requires:[...m.requires],requestedPermissions:[...m.requestedPermissions],entrypoints:{...m.entrypoints},displayName:m.displayName,description:m.description,...(errorCode?{errorCode}:{})}));
      return [...local,...hosted];
    },

    isActive(pluginId) {
      return runtime.status(pluginId)?.status === 'ACTIVE'||hostSnapshot.list().some(p=>p.manifest.id===pluginId&&p.status==='ACTIVE');
    },

    async setEnabled(pluginId, enabled) {
      const hosted=hostSnapshot.list().find(p=>p.manifest.id===pluginId);
      if(hosted&&aiClient.adapterPlugins){
        try{
          const result=await aiClient.adapterPlugins.setEnabled(pluginId,enabled,hosted.status==='ACTIVE');
          await refreshHostPlugins();
          if(result.status==='ready'&&hostSnapshot.list().some(p=>p.manifest.id===pluginId&&(p.status==='ACTIVE')===enabled))return {ok:true};
          const reasons:Record<string,string>={busy:'当前 AI 请求尚未结束，请完成后再切换适配器',conflict:'适配器状态已变化，请重新核对',denied:'Host 拒绝适配器启停',invalid:'适配器操作无效',unavailable:'适配器启停未确认，请刷新后核对'};
          return {ok:false,errorCode:result.plugin?.errorCode??'ERR_ADAPTER_PLUGIN_'+result.status.toUpperCase(),reason:reasons[result.status]??'适配器状态未确认，请刷新后核对'};
        }catch{await refreshHostPlugins();return {ok:false,errorCode:'ERR_ADAPTER_PLUGIN_UNCONFIRMED',reason:'适配器启停结果未确认，请核对 Host 状态后再试'};}
      }
      return diagnostics.observeToggle(pluginId,enabled,async()=>{
      // DSH may expose its blocked-status panel for inspection, but it is never
      // auto-activated or persisted; execution remains disabled by Host policy.
      const record = runtime.status(pluginId);
      if (!record) {
        return { ok: false, errorCode: 'ERR_PLUGIN_NOT_REGISTERED', reason: '插件未注册' };
      }
      if (!enabled && (isProtectedWorkbench(pluginId) || isProtectedPluginManager(pluginId))) {
        const reason = isProtectedWorkbench(pluginId) ? '项目工作台为受保护页面，不能停用' : '插件管理页面为受保护页面，不能停用';
        return { ok: false, errorCode: 'ERR_PLUGIN_DEACTIVATE_BLOCKED', reason };
      }
      if (pluginId === terminalManifest.id && !enabled) {
        const result = await terminalDeactivation.check();
        if (!result.ok) {
          return { ok: false, errorCode: result.errorCode, reason: result.reason };
        }
      }
      const preferenceStore = isPersistablePluginId(pluginId) ? options.preferences : undefined;
      const previousPreference = preferenceStore?.get(pluginId);
      if (preferenceStore && !preferenceStore.set(pluginId, enabled)) {
        return {
          ok: false,
          errorCode: 'ERR_PLUGIN_PREFERENCE_UNAVAILABLE',
          reason: '无法保存插件启停偏好；本次没有更改插件状态',
        };
      }
      const restorePreference = () => !preferenceStore || preferenceStore.set(pluginId, previousPreference);
      if (enabled) {
        if (record.status === 'ACTIVE') return { ok: true };
        const activated = await runtime.activate(pluginId);
        if (activated?.status !== 'ACTIVE') {
          const restored = restorePreference();
          return {
            ok: false,
            errorCode: activated?.lastErrorCode ?? 'ERR_PLUGIN_CRASHED',
            reason: (activated?.lastErrorMessage ?? '激活失败') + (restored ? '' : '；插件偏好回滚失败'),
          };
        }
        if (pluginId === terminalManifest.id) terminalDeactivation.noteActivated();
        return { ok: true };
      }
      const wasActive = record.status === 'ACTIVE';
      const result = await runtime.deactivate(pluginId);
      if (!result.ok) {
        const restored = restorePreference();
        return {
          ok: false,
          errorCode: result.errorCode,
          reason: (result.reason ?? '停用失败') + (restored ? '' : '；插件偏好回滚失败'),
        };
      }
      if (pluginId === terminalManifest.id) {
        return confirmTerminalDeactivation({
          pluginId,
          wasActive,
          previousPreference,
          runtime,
          preferenceStore,
          guard: terminalDeactivation,
        });
      }
      return { ok: true };
      });
    },

    contextPanels: () => collectContextPanels(runtime),
    sidePanels: () => collectSidePanels(runtime),
    bottomPanels: () => collectBottomPanels(runtime),

    resolveViewer(extension) {
      const ext = extension.toLowerCase();
      const resolved = resolveExactThenFallback(
        () => runtime.resolveCapability<ViewerCapability>(VIEWER_CAPABILITY, { extension: ext }),
        () => runtime.resolveCapability<ViewerCapability>(VIEWER_CAPABILITY, {
          extension: '.txt',
          preferPluginId: plaintextManifest.id,
        }),
        () => !isBinaryPreviewExtension(ext) && runtime.status(plaintextManifest.id)?.status === 'ACTIVE',
      );
      if (!resolved.ok) {
        return { ok: false, errorCode: resolved.errorCode, reason: resolved.reason };
      }
      return { ok: true, providerId: resolved.provider.pluginId, viewer: resolved.value };
    },

    setDirtyChecker(check) {
      dirtyChecker = check;
    },
  };
}
