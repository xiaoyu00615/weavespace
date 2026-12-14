/**
 * UX-02B-TREE：Demo / Legacy / Multi **共用**的树分支渲染器（契约 C.2）。
 *
 * 以前 `ProjectTree.tsx`（单根）与 `ProjectList.tsx`（多根）各写了一份递归渲染，
 * 结果项目根行一个走 `TreeRow`、一个自绘卡片，缩进/箭头/图标必然走形。
 * 这里把它们收敛成同一条路径：根行与子行都是 `TreeRow`，层级只由 `depth` 驱动。
 *
 * 数据来自 `tree-model.ts` 的层表：
 * - 展开目录时才加载该层（不递归扫描整个项目）；
 * - 层状态（加载中 / 空 / 不可读 / 失败 / 还有下一页）在行内明确呈现；
 * - 链接显示为叶子，点击只给提示，绝不发起打开或展开。
 */
import { Fragment, useEffect } from 'react';
import type { ReactNode } from 'react';
import type { ResourceNodeState } from '../state/types.ts';
import { useDocumentActions } from '../state/DocumentActionsContext.tsx';
import { useQuickFile } from '../state/QuickFileContext.tsx';
import { useProjectPreview } from '../state/ProjectPreviewContext.tsx';
import {useResourcePanes} from '../resource-views/ResourcePaneContext';
import { isBinaryPreviewExtension } from '../../../../packages/contracts/readonly-preview.ts';
import { useWorkspace } from '../state/WorkspaceContext.tsx';
import { parentDirOf } from '../state/create-entry.ts';
import { makeDocId } from '../state/doc-identity.ts';
import { activationIdentityOf } from '../state/tree-commands.ts';
import { useCapabilities } from '../capabilities/CapabilityContext.tsx';
import { InlineCreateSlot, InlineRenameSlot } from './InlineCreateRow.tsx';
import { useTreeCommands } from './TreeCommandsContext.tsx';
import { LinkGlyph, TreeRow } from './FileTreeRow.tsx';
import { descend, type TreeTrails } from './tree-trails';
import { normalizeDir, type TreeLevelState, type TreeLevels } from './tree-model.ts';

export interface TreeBranchProps {
  /** 层表键：`''` = Demo/Legacy 单根；否则是 projectId。 */
  projectKey: string;
  /** 打开文件时用的项目身份；Demo/Legacy 为 null。 */
  projectId: string | null;
  /** 本层节点（由层表物化而来）。 */
  nodes: readonly ResourceNodeState[];
  levels: TreeLevels;
  depth: number;
  trails: TreeTrails;
  /** Demo 数据是静态的，不发起任何网络请求。 */
  isDemo: boolean;
}

/** 状态行缩进：与同层 `TreeRow` 的"箭头列"对齐。 */
function StatusRow({ depth, children }: { depth: number; children: ReactNode }) {
  return (
    <li className="tree__status" style={{ paddingLeft: `${depth * 18 + 26}px` }}>
      {children}
    </li>
  );
}

/**
 * 一层的状态提示（契约 B.6 / B.2.1）。
 *
 * 这四行是"空 / 不可读 / 加载中 / 还有下一页"唯一的呈现位置：
 * 绝不能把 `UNREADABLE` 或 `ERROR` 渲染成"空文件夹"。
 */
export function LevelStatus({
  level,
  depth,
  isDemo,
  onRetry,
  onMore,
}: {
  level: TreeLevelState | undefined;
  depth: number;
  isDemo: boolean;
  onRetry(): void;
  onMore(): void;
}) {
  if (isDemo) return null;
  if (!level || (level.status === 'loading' && level.entries.length === 0)) {
    return <StatusRow depth={depth}>正在加载…</StatusRow>;
  }
  if (level.status === 'loading') {
    return <StatusRow depth={depth}>正在加载更多…</StatusRow>;
  }
  if (level.status === 'error') {
    // 集合已变时不能"重试同一页"：旧游标已失效，必须重新从第一页取（R1-04）。
    const dirChanged = level.errorCode === 'ERR_DIR_CHANGED';
    return (
      <StatusRow depth={depth}>
        <span className="tree__status--error">
          {dirChanged
            ? '目录已变化，请刷新'
            : level.errorCode === 'ERR_DIR_UNREADABLE'
              ? '无法读取此文件夹'
              : level.errorCode === 'ERR_RESOURCE_NOT_FOUND'
                ? '该文件夹已不存在'
                : '加载失败'}
        </span>
        {' · '}
        <button type="button" className="tree__status-action" onClick={onRetry}>
          {dirChanged ? '刷新' : '重试'}
        </button>
      </StatusRow>
    );
  }
  if (level.status === 'ready' && level.entries.length === 0) {
    return <StatusRow depth={depth}>空文件夹</StatusRow>;
  }
  if (level.status === 'ready' && level.nextCursor !== null) {
    return (
      <StatusRow depth={depth}>
        已显示 {level.entries.length} / {level.total} 项 ·{' '}
        <button type="button" className="tree__status-action" disabled={level.loadingMore} onClick={onMore}>
          继续加载
        </button>
      </StatusRow>
    );
  }
  return null;
}

function TreeItem({
  projectKey,
  projectId,
  node,
  levels,
  depth,
  last,
  trails,
  expandedMap,
  isDemo,
}: TreeBranchProps & {
  node: ResourceNodeState;
  last: boolean;
  expandedMap: Readonly<Record<string, boolean>>;
}) {
  const { state, dispatch } = useWorkspace();
  const actions = useDocumentActions();
  const quick = useQuickFile();
  const projectPreview = useProjectPreview();
  const resourcePanes=useResourcePanes();
  const commands = useTreeCommands();
  const { ready, resolveViewer } = useCapabilities();
  const childTrails = descend(trails, last);
  const expanded = expandedMap[node.id] ?? false;

  /**
   * 已经处于展开态的目录（首次加载时的一级目录、恢复出来的展开状态、
   * 或刷新作废层表之后）必须把它的子层取回来；否则用户会看到"展开但一直正在加载"。
   * 失败态刻意**不**自动重试：那会造成"失败→重试→失败"的无限循环，重试由用户点按钮触发。
   */
  useEffect(() => {
    if (isDemo || !expanded || node.kind !== 'folder') return;
    const dir = normalizeDir(node.path ?? node.name);
    const level = levels[dir];
    if (!level || level.status === 'idle') void actions.loadTreeLevel(projectId, dir, false);
  }, [expanded, isDemo, node.kind, node.path, node.name, levels, projectId, actions]);

  const toggle = (): void => {
    if (projectKey === '') dispatch({ type: 'TOGGLE_NODE', path: node.id });
    else dispatch({ type: 'TOGGLE_PROJECT_NODE', projectId: projectKey, path: node.id });
  };

  if (node.kind === 'folder') {
    const dir = normalizeDir(node.path ?? node.name);
    const level = levels[dir];
    /**
     * 命令上下文只构造一次：右键、双击改名、键盘焦点都必须指向**同一个**目标，
     * 否则会出现"右键的是 docs、F2 改的是 docs2"这类错位（UX-02C-05）。
     */
    const target = {
      origin: 'folder' as const,
      projectId,
      nodePath: dir,
      // R1-01：折叠目录中创建时按这一行的真实节点 id 幂等展开
      nodeId: node.id,
      entryKind: 'directory' as const,
      // UX-02C-03-P1：这一行自身是否已隐藏（决定菜单给"隐藏"还是"取消隐藏"）
      nodeHidden: node.hidden === true,
      // UX-02C-04：当前展示元数据，对话框据此只提交差异
      ...(node.meta ? { nodeMeta: node.meta } : {}),
      // UX-02C-04-R1：打开菜单那一刻的身份预期，执行前用来判断"还是不是这一行"
      ...(node.anchor ? { nodeAnchor: node.anchor } : {}),
    };
    /**
     * 这一行的资源身份（UX-02C-05-R1 / R1.1）。
     *
     * `support` 来自**这一行所在层**的能力声明：`supported` + 无锚 = 身份未知
     * （fail-closed）；只有 `unsupported` 才允许按路径身份降级。两者都不靠
     * "有没有锚"反推，否则一次探测失败就会被当成"Provider 不支持"。
     */
    const identity = projectId
      ? activationIdentityOf({
          workspaceKey: state.workspaceKey,
          projectId,
          path: dir,
          anchor: node.anchor ?? null,
          support: levels[parentDirOf(dir)]?.identitySupport ?? null,
        })
      : undefined;
    const identifiedTarget = identity ? { ...target, nodeIdentity: identity.verification } : target;
    return (
      <TreeRow
        node={node}
        depth={depth}
        last={last}
        trails={trails}
        expanded={expanded}
        onContextMenu={(event) => commands.openContextMenu(event, identifiedTarget)}
        onFocus={(event) => commands.noteFocus(identifiedTarget, event.currentTarget)}
        // 双击名称改名只在有真实项目身份时提供（Demo / Legacy 没有可写的项目配置）
        {...(projectId ? { onRenameRequest: () => commands.beginRename(identifiedTarget) } : {})}
        // 身份的锚必须跟着这一行走（UX-02C-05-R1）：同路径目录被替换时不许"接着改名"
        {...(identity ? { activationIdentity: identity } : {})}
        onActivate={() => {
          const willExpand = !expanded;
          toggle();
          if (projectId) commands.noteSelection(projectId, 'folder', dir);
          // 只在首次展开（或失败后重试）时取该层；已缓存的层不重复请求（T-17）
          if (willExpand && !isDemo && (!level || level.status === 'idle' || level.status === 'error')) {
            void actions.loadTreeLevel(projectId, dir, false);
          }
        }}
      >
        {expanded && (
          <ul className="tree__children">
            {node.children && node.children.length > 0 && (
              <TreeBranch
                projectKey={projectKey}
                projectId={projectId}
                nodes={node.children}
                levels={levels}
                depth={depth + 1}
                trails={childTrails}
                isDemo={isDemo}
              />
            )}
            <InlineCreateSlot projectId={projectKey} parentDir={dir} depth={depth + 1} />
            <LevelStatus
              level={level}
              depth={depth}
              isDemo={isDemo}
              onRetry={() => void actions.loadTreeLevel(projectId, dir, false)}
              onMore={() => void actions.loadTreeLevel(projectId, dir, true)}
            />
          </ul>
        )}
      </TreeRow>
    );
  }

  if (node.kind === 'link') {
    const linkPath = node.path ?? node.name;
    const target = {
      origin: 'link' as const,
      projectId,
      nodePath: linkPath,
      entryKind: 'link' as const,
    };
    return (
      <TreeRow
        node={node}
        depth={depth}
        last={last}
        trails={trails}
        onContextMenu={(event) => commands.openContextMenu(event, target)}
        onFocus={(event) => commands.noteFocus(target, event.currentTarget)}
        onActivate={() =>
          dispatch({ type: 'NOTICE', message: `「${node.name}」是链接，不展开也不打开（避免越过项目根）` })
        }
      />
    );
  }

  const docId = projectId
    ? makeDocId(projectId, node.path ?? node.id)
    : (node.path ?? node.id);
  const selected =
    projectKey === '' ? state.selectedPath === docId : state.selectedByProject[projectKey] === docId;
  const tab = state.tabs.find((item) => item.docId === docId);
  const fileTarget = {
    origin: 'file' as const,
    projectId,
    nodePath: node.path ?? node.name,
    entryKind: 'file' as const,
    nodeHidden: node.hidden === true,
    ...(node.meta ? { nodeMeta: node.meta } : {}),
    ...(node.anchor ? { nodeAnchor: node.anchor } : {}),
  };

  const filePath = node.path ?? node.name;
  /** 同文件夹：身份 = 工作区 + 项目 + 路径 + 锚 + 身份状态（R1.1 补最后一项）。 */
  const identity = projectId
    ? activationIdentityOf({
        workspaceKey: state.workspaceKey,
        projectId,
        path: filePath,
        anchor: node.anchor ?? null,
        support: levels[parentDirOf(filePath)]?.identitySupport ?? null,
      })
    : undefined;
  const identifiedTarget = identity ? { ...fileTarget, nodeIdentity: identity.verification } : fileTarget;

  const activateFile = () => {
    const extension = node.extension ?? '';
    // Binary-capable viewers are read-only, never sent through the text session opener.
    if (isBinaryPreviewExtension(extension)) {
      const viewer = ready ? resolveViewer(extension) : null;
      if (!viewer?.ok || !viewer.viewer.acceptsBytes) {
        dispatch({ type:'NOTICE',message:'请先启用对应的只读查看器' });
        return;
      }
      if (state.mode !== 'live' || !projectId || !state.workspaceKey || !node.anchor) {
        dispatch({type:'NOTICE',message:'项目身份或资源身份未确认，请刷新项目树'});
        return;
      }
      quick.deactivate();
      commands.noteSelection(projectId,'file',filePath);
      dispatch({type:'SET_ACTIVE_PROJECT',projectId});
      void projectPreview.open({projectId,workspaceKey:state.workspaceKey,path:filePath,anchor:node.anchor,extension});
      return;
    }
    projectPreview.close();
    // 契约 B.1：不支持预览的文件仍是普通文件节点，但点击**不得**进入文本编辑器。
    // 能力注册表就绪时先问一次；未就绪时沿用既有打开链路，避免启动瞬间全部被挡。
    if (ready && !resolveViewer(node.extension ?? '').ok) {
      dispatch({
        type: 'NOTICE',
        message: `「${node.name}」此类型暂不支持预览或编辑，仍可在文件树中查看`,
      });
      return;
    }
    quick.deactivate();
    if (projectId) commands.noteSelection(projectId, 'file', node.path ?? node.name);
    resourcePanes.selectText();
    void actions.openNode(node, projectId);
  };

  return (
    <TreeRow
      node={node}
      depth={depth}
      last={last}
      trails={trails}
      selected={selected}
      opened={Boolean(tab)}
      dirty={tab?.dirty ?? false}
      onContextMenu={(event) => commands.openContextMenu(event, identifiedTarget)}
      onFocus={(event) => commands.noteFocus(identifiedTarget, event.currentTarget)}
      // 文件名双击按常见编辑器习惯打开；重命名仍由 F2 / 右键菜单提供。
      onDoubleActivate={activateFile}
      {...(identity ? { activationIdentity: identity } : {})}
      onActivate={activateFile}
    />
  );
}

/**
 * 一层的兄弟节点列表。
 *
 * `depth` 1 = 项目根的直接子项；`last` 让同层最后一项的引导线收尾；
 * `trails` 记录各祖先层是否还有后续兄弟（见 `tree-trails.ts`）。
 */
export function TreeBranch(props: TreeBranchProps) {
  const { state } = useWorkspace();
  const { nodes, depth, trails, projectKey } = props;
  const expandedMap =
    projectKey === '' ? state.expanded : (state.expandedByProject[projectKey] ?? {});
  return (
    <>
      {nodes.map((node, index) => (
        <Fragment key={`${projectKey}:${node.id}`}>
          <TreeItem
            {...props}
            node={node}
            last={index === nodes.length - 1}
            trails={trails}
            expandedMap={expandedMap}
            depth={depth}
          />
          {/* 改名输入行紧跟在被右键那一行下方：不把节点名字乐观改掉 */}
          <InlineRenameSlot
            projectId={projectKey}
            sourcePath={node.path ?? node.name}
            depth={depth}
          />
        </Fragment>
      ))}
    </>
  );
}

/** 链接图标单独导出，便于其它视图复用同一视觉语言。 */
export { LinkGlyph };
