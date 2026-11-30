/**
 * UI-F03-B3-R4：队列清理与事务中止恢复收尾。
 *
 * 与 116～119 的分工：
 * - 119 证明"事务的结论是真的"；
 * - 120 证明**收尾不留后患**：关掉的那一代队列真的被清理、新记录不会复用旧队列、
 *   迟到清理不会动新记录、切换中止后草稿能自己恢复同步并真正写盘。
 *
 * 三条自我约束：
 * 1. 队列一律用**真实** `createEditQueue`，队列登记用**生产**的 `doc-queues.ts`，
 *    关闭用生产的事务编排 `closeDocumentInTransaction`；
 * 2. 需要"磁盘真的变了"的地方一律用真实 Host（`makeHarness` + `startHost`），
 *    并以重新读盘/重新打开为最终判据，不看提示文案；
 * 3. 测试里的 apply 与 Provider 的 apply 是**同一个形状**（`hostViewIdOf` 取视图、
 *    拿不到就 `ensureHostView` 补绑、非 APPLIED 一律抛错）。Provider 是 `.tsx`，
 *    `node:test` 无法 import，因此这一层只能在这里复刻——它只有三行，且不参与任何判定。
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { createEditQueue, flushLatest, type EditQueue } from '../../apps/shell/src/client/edit-queue.ts';
import {
  createDocumentQueues,
  settleClosedDocument,
  syncDraftForSave,
  type DocumentQueues,
} from '../../apps/shell/src/state/doc-queues.ts';
import { runSaveFlow } from '../../apps/shell/src/client/save-flow.ts';
import { closeDocumentInTransaction } from '../../apps/shell/src/state/doc-operations.ts';
import { switchModeInTransaction } from '../../apps/shell/src/state/mode-switch.ts';
import type { CloseDocOutcome } from '../../apps/shell/src/state/view-instance-actions.ts';
import { instancesOfDoc } from '../../apps/shell/src/state/workspace-view-instances.ts';
import type { WorkspaceAction } from '../../apps/shell/src/state/types.ts';
import { MemoryStorage, makeHarness, makeRoots, nodeOf, startHost, type Harness } from '../helpers/s11c-harness.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const SHELL = join(HERE, '../../apps/shell/src/state');
const DOC = 'doc:project-a/a.md';

const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

/**
 * 队列 + 关闭的装配，与 Provider 同构。
 *
 * 存在的理由：`DocumentActionsContext.tsx` 是 `.tsx`，`node:test` 无法 import。
 * 因此把 Provider 在关闭路径上做的三件事原样搬过来——队列登记（`doc-queues`）、
 * 关闭编排（`doc-operations`）、关闭后的本地收尾（`settleClosedDocument`）——
 * 让测试驱动的是**同一批生产模块**，只是装配点写在这里。
 */
interface QueueKit {
  readonly queues: DocumentQueues;
  /** 被 `settleClosedDocument` 归还编辑代次的文档（归属断言用）。 */
  readonly forgotten: string[];
  /** 每一次 applyEdit 实际使用的 viewId（按发生顺序）。 */
  readonly appliedViews: string[];
  /** 取（或按生命周期新建）这份文档的队列。 */
  queueFor(docId: string): EditQueue;
  /**
   * 只造一条队列（**不**登记）：`syncDraftForSave` 的 `create` 就是它。
   * 与 Provider 的 `createQueueFor(docId, sessionId, projectId, lifecycle)` 同构。
   */
  createQueue(docId: string, lifecycle?: number): EditQueue;
  /**
   * 跑一次真实的关闭事务。
   *
   * `settle: 'defer'` 把"关闭后的本地收尾"推迟到调用方指定的时刻——
   * 用来制造"迟到清理"（D03）。
   */
  close(docId: string, options?: { settle?: 'now' | 'defer' }): Promise<{
    outcome: CloseDocOutcome;
    runDeferred: () => void;
  }>;
}

function makeKit(h: Harness): QueueKit {
  const queues = createDocumentQueues();
  const forgotten: string[] = [];
  const appliedViews: string[] = [];
  const originalApply = h.inner.applyEdit.bind(h.inner);

  /* 只做记录，不改行为：用来证明"某个 View 到底有没有被用来发编辑"。 */
  h.inner.applyEdit = (async (sessionId: string, buffer: string, expected?: string | null, viewId?: string | null) => {
    appliedViews.push(viewId ?? '(none)');
    return originalApply(sessionId, buffer, expected, viewId);
  }) as typeof h.inner.applyEdit;

  /**
   * 一条队列的 applier：与 Provider 的 `applierFor` 同形。
   * 视图从实例表解析（拿不到就补绑），非 APPLIED 一律抛错——队列只认抛错。
   */
  const createQueue = (docId: string, lifecycle = h.state.docLifecycle[docId] ?? 0): EditQueue =>
    createEditQueue<unknown>(async (text) => {
      if (lifecycle !== 0 && (h.state.docLifecycle[docId] ?? 0) !== lifecycle) {
        throw Object.assign(new Error('文档记录已经更换'), { errorCode: 'ERR_OWNER_CHANGED' });
      }
      const viewId = h.viewActions.hostViewIdOf(docId) ?? (await h.viewActions.ensureHostView(docId));
      const tab = h.state.tabs.find((item) => item.docId === docId);
      if (viewId === null) {
        throw Object.assign(new Error('没有可用的 Host View'), { errorCode: 'ERR_VIEW_NOT_BOUND' });
      }
      const outcome = await h.inner.applyEdit(tab?.sessionId ?? '', text, tab?.baseVersion ?? null, viewId);
      if (outcome.status !== 'APPLIED') {
        throw Object.assign(new Error(`applyEdit 被拒绝: ${outcome.errorCode ?? 'unknown'}`), {
          errorCode: outcome.errorCode ?? 'ERR_EDIT_REJECTED',
        });
      }
    });

  const queueFor = (docId: string): EditQueue => {
    const lifecycle = h.state.docLifecycle[docId] ?? 0;
    return queues.ensure(docId, lifecycle, () => createQueue(docId, lifecycle));
  };

  return {
    queues,
    forgotten,
    appliedViews,
    queueFor,
    createQueue,
    async close(docId, options) {
      const lifecycleAtStart = h.state.docLifecycle[docId] ?? 0;
      let deferredSettle: (() => void) | null = null;
      const settle = (id: string): void => {
        settleClosedDocument({
          queues,
          docId: id,
          lifecycleAtStart,
          lifecycleNow: () =>
            id in h.state.docLifecycle ? h.state.docLifecycle[id] : undefined,
          forget: () => {
            forgotten.push(id);
          },
        });
      };
      const outcome = await closeDocumentInTransaction(
        {
          arbiter: h.arbiter,
          hasTab: (id) => h.state.tabs.some((item) => item.docId === id),
          editEpochOf: () => 0,
          queueOf: (id) => queues.get(id),
          draftOf: (id) => h.state.tabs.find((item) => item.docId === id)?.buffer ?? '',
          closeDoc: (id, closeOptions) => h.viewActions.closeDoc(id, closeOptions),
          onClosed: (id) => {
            if (options?.settle === 'defer') {
              deferredSettle = () => settle(id);
              return;
            }
            settle(id);
          },
        },
        docId,
      );
      return {
        outcome,
        runDeferred: () => {
          const run = deferredSettle;
          deferredSettle = null;
          run?.();
        },
      };
    },
  };
}

/** 真实保存（与 `saveTab` 的提交步骤同一条客户端调用），并把结果写回标签。 */
async function saveNow(h: Harness, docId: string): Promise<void> {
  const tab = h.state.tabs.find((item) => item.docId === docId);
  assert.ok(tab, '前提：文档还在');
  const viewId = h.viewActions.hostViewIdOf(docId);
  assert.ok(viewId, '前提：这份文档有一个可用的 Host View');
  const saved = await h.inner.saveDocument(tab.sessionId as string, tab.baseVersion as string, viewId);
  assert.equal(saved.status, 'COMMITTED', `保存应成功，实际 ${saved.status}:${saved.errorCode ?? ''}`);
  h.dispatch({
    type: 'SAVE_RESULT',
    docId,
    status: 'COMMITTED',
    errorCode: null,
    dirty: false,
    documentState: 'CLEAN',
    baseVersion: saved.contentVersion ?? tab.baseVersion,
    revision: saved.document?.revision ?? tab.revision,
    notice: '已保存',
  });
}

async function withHost(
  prefix: string,
  body: (h: Harness) => Promise<void>,
): Promise<void> {
  const roots = await makeRoots(prefix);
  const host = await startHost(roots, 'multi');
  try {
    const h = makeHarness(host.url, new MemoryStorage());
    await h.bootLive();
    await body(h);
  } finally {
    await host.close();
    await roots.cleanup();
  }
}

/* ================================================================== */
/* D01 正常编辑、保存、关闭后，原队列被清理                              */
/* ================================================================== */

test('D01 编辑 → 保存 → 关闭：被关掉那一代的队列必须真的被清理', async () => {
  await withHost('ws-r4-d01-', async (h) => {
    await h.opener.openNode(nodeOf('a.md', 'project-a'), 'project-a');
    const kit = makeKit(h);

    const draft = '# A\n\nR4-D01 编辑并保存\n';
    const queue = kit.queueFor(DOC);
    h.dispatch({ type: 'EDIT_DOC', docId: DOC, text: draft });
    queue.schedule(draft);
    const flushed = await queue.flush();
    assert.equal(flushed.ok, true, '前提：真实队列同步成功');

    await saveNow(h, DOC);
    assert.equal(kit.queues.get(DOC), queue, '前提：关闭前队列仍登记着');

    const { outcome } = await kit.close(DOC);
    assert.equal(outcome.status, 'closed', `关闭应成功，实际 ${outcome.status}:${outcome.errorCode ?? ''}`);
    assert.equal(kit.queues.get(DOC), null, '原文档的队列必须被清理（R3 的判据读的是已删除的记录，永远不成立）');
    assert.equal(kit.queues.size(), 0, '不能留下任何条目');
    assert.deepEqual(kit.forgotten, [DOC], '同一条记录被关掉时归还编辑代次');
    assert.equal(h.state.tabs.length, 0, '文档记录已删除');
    assert.deepEqual(instancesOfDoc(h.state.viewInstances, DOC), [], '实例全部释放');

    /* 生产装配必须走同一个收尾入口：测试通过而生产没接线，等于没修。 */
    const source = readFileSync(join(SHELL, 'DocumentActionsContext.tsx'), 'utf8');
    assert.match(source, /queues\.current\.ensure\(/, '队列必须按生命周期登记');
    assert.match(source, /settleClosedDocument\(\{/, '关闭收尾必须走生产函数');
    assert.equal(
      /queues\.current\.delete\(/.test(source),
      false,
      '不得再出现"无条件删除这条 docId 的队列"',
    );
  });
});

/* ================================================================== */
/* D02 关闭并重新打开同一文件：旧队列不得被复用                          */
/* ================================================================== */

test('D02 关闭后重新打开同一个文件：不得复用上一代的队列，新草稿必须走新会话', async () => {
  await withHost('ws-r4-d02-', async (h) => {
    await h.opener.openNode(nodeOf('a.md', 'project-a'), 'project-a');
    const kit = makeKit(h);

    const firstDraft = '# A\n\n第一代的草稿\n';
    const first = kit.queueFor(DOC);
    h.dispatch({ type: 'EDIT_DOC', docId: DOC, text: firstDraft });
    first.schedule(firstDraft);
    assert.equal((await first.flush()).ok, true, '前提：第一代同步成功');
    /* Host 会拒绝关闭"最后一个还有草稿的视图"：先真的保存，关闭才是允许的操作。 */
    await saveNow(h, DOC);

    /*
     * 关掉，但**不**执行本地收尾（模拟"清理没发生"：R3 的真实行为）。
     * 旧条目因此还留在登记表里——正是 D02 要防的那种残留。
     */
    const closed = await kit.close(DOC, { settle: 'defer' });
    assert.equal(closed.outcome.status, 'closed', '前提：关闭成功');
    assert.equal(kit.queues.get(DOC), first, '前提：残留的旧条目仍在');

    await h.opener.openNode(nodeOf('a.md', 'project-a'), 'project-a');
    assert.equal(h.state.tabs.length, 1, '前提：文件真的被重新打开');
    const lifecycleNow = h.state.docLifecycle[DOC];
    assert.ok(lifecycleNow !== undefined, '新记录必须有自己的生命周期');

    const second = kit.queueFor(DOC);
    assert.notEqual(second, first, '新记录必须拿一条**新**队列');
    assert.equal(kit.queues.entryOf(DOC)?.lifecycle, lifecycleNow, '登记的生命周期必须是新记录的');

    const secondDraft = '# A\n\n第二代的草稿\n';
    h.dispatch({ type: 'EDIT_DOC', docId: DOC, text: secondDraft });
    second.schedule(secondDraft);
    assert.equal((await second.flush()).ok, true, '新草稿必须同步成功');
    assert.equal(second.lastSynced(), secondDraft);
    assert.equal(first.lastSynced(), firstDraft, '旧队列不得被新草稿污染');

    await saveNow(h, DOC);
    const viewId = h.viewActions.hostViewIdOf(DOC) as string;
    const disk = await h.inner.readDisk(h.state.tabs[0].sessionId as string, viewId);
    assert.equal(disk.status, 'APPLIED');
    assert.equal(
      disk.status === 'APPLIED' ? disk.content.replace(/\r\n/g, '\n') : '',
      secondDraft,
      '磁盘上必须是第二代的草稿',
    );
  });
});

/* ================================================================== */
/* D03 迟到清理不得删除新生命周期的队列                                  */
/* ================================================================== */

test('D03 迟到清理落到已重开的文档：新队列与新记录都必须原样保留', async () => {
  await withHost('ws-r4-d03-', async (h) => {
    await h.opener.openNode(nodeOf('a.md', 'project-a'), 'project-a');
    const kit = makeKit(h);

    const draft = '# A\n\n第一代\n';
    const first = kit.queueFor(DOC);
    h.dispatch({ type: 'EDIT_DOC', docId: DOC, text: draft });
    first.schedule(draft);
    assert.equal((await first.flush()).ok, true, '前提：第一代同步成功');
    await saveNow(h, DOC);

    /* 关闭成功，但收尾被推迟——真实世界里这是"提交延迟后才跑到的回调"。 */
    const closed = await kit.close(DOC, { settle: 'defer' });
    assert.equal(closed.outcome.status, 'closed');

    /* 关掉之后立刻重开，并且在新记录上编辑、同步。 */
    await h.opener.openNode(nodeOf('a.md', 'project-a'), 'project-a');
    const second = kit.queueFor(DOC);
    const newDraft = '# A\n\n重开之后写的一行\n';
    h.dispatch({ type: 'EDIT_DOC', docId: DOC, text: newDraft });
    second.schedule(newDraft);
    assert.equal((await second.flush()).ok, true, '前提：新记录同步成功');

    /* 现在那条迟到的清理才到达。 */
    closed.runDeferred();

    assert.equal(kit.queues.get(DOC), second, '新生命周期的队列不得被迟到清理删掉');
    assert.equal(kit.queues.entryOf(DOC)?.lifecycle, h.state.docLifecycle[DOC], '登记的生命周期不得被改写');
    assert.deepEqual(kit.forgotten, [], '已重开的记录不得被归还在途读取的编辑代次');
    assert.equal(h.state.tabs.length, 1, '新记录必须还在');
    assert.equal(second.lastSynced(), newDraft, '新队列的同步结论不得被回退');

    /* 再写一次也必须能同步：证明它仍然是一条**可用**的队列。 */
    const later = '# A\n\n迟到清理之后又写一行\n';
    h.dispatch({ type: 'EDIT_DOC', docId: DOC, text: later });
    second.schedule(later);
    assert.equal((await second.flush()).ok, true);
    assert.equal(second.lastSynced(), later);
  });
});

/* ================================================================== */
/* D04 切换中止 + 最后一个 View 已释放：草稿自行重绑、同步、保存         */
/* ================================================================== */

test('D04 切换中止后最后一个 View 已被释放：草稿能自行重绑、同步并真实写盘', async () => {
  await withHost('ws-r4-d04-', async (h) => {
    await h.opener.openNode(nodeOf('a.md', 'project-a'), 'project-a');
    const kit = makeKit(h);
    const oldViewId = h.viewActions.hostViewIdOf(DOC);
    assert.ok(oldViewId, '前提：有一个已绑定的 Host View');

    /* 把 Host 的 close 响应按住：切换进入"正在逐格归还"的窗口。 */
    const originalClose = h.inner.closeDocument.bind(h.inner);
    const held = deferred<{ status: string }>();
    let closedViews = 0;
    h.inner.closeDocument = (async () => {
      closedViews += 1;
      return held.promise;
    }) as typeof h.inner.closeDocument;

    const switching = switchModeInTransaction(
      {
        arbiter: h.arbiter,
        getState: () => h.state,
        dispatch: (action: WorkspaceAction) => h.dispatch(action),
        closeView: (sessionId, viewId) => h.inner.closeDocument(sessionId, viewId),
        /*
         * 与 Provider 同构：租约解除**之后**才被调用；等首次同步的结论。
         * 这里的 apply 就是上面 `queueFor` 里那条（按生命周期登记的真实队列）。
         */
        rescheduleDrafts: async (docIds) => {
          for (const id of docIds) {
            const tab = h.state.tabs.find((item) => item.docId === id);
            if (!tab || tab.mode !== 'live' || !tab.sessionId || !tab.dirty) continue;
            const queue = kit.queueFor(id);
            queue.schedule(tab.buffer);
            await queue.flush();
          }
        },
        commit: async () => {
          throw new Error('切换不得提交');
        },
      },
      'demo',
    );
    await tick();

    /* 切换在等 Host：用户继续输入（与 `editDoc` 同构）。 */
    const draft = '# A\n\n切换途中敲进去的一行\n';
    h.arbiter.noteEdit(DOC);
    h.dispatch({ type: 'EDIT_DOC', docId: DOC, text: draft });
    assert.equal(closedViews, 1, '前提：Host 的 close 已经发出');

    held.resolve({ status: 'APPLIED' });
    const outcome = await switching;

    assert.equal(outcome.status, 'aborted');
    assert.equal(outcome.errorCode, 'ERR_EDITED_DURING_SWITCH');
    assert.equal(h.arbiter.isModeSwitching(), false, '租约必须已经解除');
    assert.equal(h.state.mode, 'live', '中止时不得切模式');
    assert.equal(h.state.tabs.length, 1, '文档记录必须保留');
    assert.equal(h.state.tabs[0].buffer, draft, '草稿一个字符都不能少');
    /*
     * `rescheduleDrafts` 已经在中止流程里跑完（租约解除之后），因此此刻实例
     * 应该已经**重新绑上**一个新 View，而不是还挂着那个被归还的。
     */
    const reboundId = h.viewActions.hostViewIdOf(DOC);
    assert.ok(reboundId, '中止后的收尾必须真的重新绑上 Host View');
    assert.notEqual(reboundId, oldViewId, '已经归还的 View 不得继续挂在实例上');

    /* 恢复必须真的发生：新 View、真同步、没有用旧 View。 */
    const queue = kit.queues.get(DOC);
    assert.ok(queue, '恢复同步必须建立在这条文档的队列上');
    assert.equal(queue.lastSynced(), draft, '不需要用户再敲一个字，草稿必须已经同步到 Core');
    const newViewId = reboundId;
    assert.deepEqual(
      kit.appliedViews.filter((viewId) => viewId === oldViewId),
      [],
      '已归还的 View 不得被用来发编辑',
    );
    assert.ok(kit.appliedViews.includes(newViewId), '编辑必须走重新绑定的那个 View');

    h.inner.closeDocument = originalClose;
    await saveNow(h, DOC);
    const disk = await h.inner.readDisk(h.state.tabs[0].sessionId as string, newViewId);
    assert.equal(disk.status, 'APPLIED');
    assert.equal(
      disk.status === 'APPLIED' ? disk.content.replace(/\r\n/g, '\n') : '',
      draft,
      '磁盘内容必须与最新草稿一致',
    );
  });
});

/* ================================================================== */
/* D05 首次同步失败（lastSynced 为 null）→ 保存可安全重试               */
/* ================================================================== */

test('D05 首次同步就失败后解除故障：保存能重试现有草稿，不需要再次输入', async () => {
  await withHost('ws-r4-d05-', async (h) => {
    await h.opener.openNode(nodeOf('a.md', 'project-a'), 'project-a');
    /* 真实失败形态：Host 拒绝这次 applyEdit（不是"假队列主动抛错"）。 */
    const originalApply = h.inner.applyEdit.bind(h.inner);
    let broken = true;
    h.inner.applyEdit = (async (sessionId: string, buffer: string, expected?: string | null, viewId?: string | null) => {
      if (broken) return { status: 'REJECTED', errorCode: 'ERR_EDIT_REJECTED' } as const;
      return originalApply(sessionId, buffer, expected, viewId);
    }) as typeof h.inner.applyEdit;

    /* 故障注入必须在装配**之前**：装配时拿到的是"当前"的 applyEdit。 */
    const kit = makeKit(h);

    const draft = '# A\n\nD05 第一次同步就失败\n';
    const queue = kit.queueFor(DOC);
    h.dispatch({ type: 'EDIT_DOC', docId: DOC, text: draft });
    queue.schedule(draft);
    const first = await queue.flush();
    assert.equal(first.ok, false, '前提：第一次同步真的失败了');
    assert.equal(first.lastSynced, null, '前提：从未成功同步过');

    /* 故障解除。用户什么也没做，只点了"保存"。 */
    broken = false;
    const retried = await flushLatest(queue, draft);
    assert.equal(retried.ok, true, '保存必须能重试现有草稿');
    assert.ok(retried.ok && retried.lastSynced === draft);

    await saveNow(h, DOC);
    const viewId = h.viewActions.hostViewIdOf(DOC) as string;
    const disk = await h.inner.readDisk(h.state.tabs[0].sessionId as string, viewId);
    assert.equal(disk.status, 'APPLIED');
    assert.equal(disk.status === 'APPLIED' ? disk.content.replace(/\r\n/g, '\n') : '', draft);
    assert.equal(h.state.tabs[0].dirty, false, '保存之后不得仍被标成脏');
  });
});

/* ================================================================== */
/* D06 Host 真的关了，但响应被延迟 → 此间的编辑必须完整恢复              */
/* ================================================================== */

test('D06 Host 已执行 close、响应被延迟时接受的新编辑：草稿完整并能重新同步保存', async () => {
  await withHost('ws-r4-d06-', async (h) => {
    await h.opener.openNode(nodeOf('a.md', 'project-a'), 'project-a');
    const kit = makeKit(h);

    const synced = '# A\n\n关闭之前的已同步内容\n';
    const queue = kit.queueFor(DOC);
    h.dispatch({ type: 'EDIT_DOC', docId: DOC, text: synced });
    queue.schedule(synced);
    assert.equal((await queue.flush()).ok, true, '前提：关闭前草稿已同步');
    await saveNow(h, DOC);

    const sessionId = h.state.tabs[0].sessionId as string;
    const oldViewId = h.viewActions.hostViewIdOf(DOC) as string;

    /*
     * **真的**让 Host 先执行 close，再把响应按住。
     * 这样"旧 View 已经不存在"是 Host 的事实，不是测试伪造的 APPLIED。
     */
    const originalClose = h.inner.closeDocument.bind(h.inner);
    const held = deferred<void>();
    h.inner.closeDocument = (async (closeSessionId: string, viewId: string) => {
      const outcome = await originalClose(closeSessionId, viewId);
      await held.promise;
      return outcome;
    }) as typeof h.inner.closeDocument;

    const closing = kit.close(DOC);
    await tick();

    /* 此时 Shell 还没收到关闭响应；实例仍指向那个已经不在的 View。 */
    const viewStillListed = h.viewActions.hostViewIdOf(DOC);
    assert.equal(viewStillListed, oldViewId, '前提：Shell 尚未得知关闭结果');

    /* 用户继续输入。 */
    const draft = '# A\n\n关闭响应还没回来时敲的一行\n';
    const appliedBefore = kit.appliedViews.length;
    h.arbiter.noteEdit(DOC);
    h.dispatch({ type: 'EDIT_DOC', docId: DOC, text: draft });
    assert.equal(
      kit.appliedViews.length,
      appliedBefore,
      '关闭事务期间的输入不得拿"正在被归还"的 View 发出去',
    );

    held.resolve();
    const { outcome } = await closing;
    assert.equal(outcome.status, 'blocked');
    assert.equal(outcome.errorCode, 'ERR_EDITED_DURING_CLOSE');
    assert.equal(h.state.tabs.length, 1, '文档记录必须保留');
    assert.equal(h.state.tabs[0].buffer, draft, '草稿一个字符都不能少');
    /*
     * B4-R1：整份关闭被编辑打断后，那个已经被 Host 释放的实例**留成 pending**
     * （这正是本轮修掉的债务：删掉实例会让窗格变空、保存按钮禁用）。
     * 旧 View 必须已经从实例上摘掉，且不得再被绑定。
     */
    const survivors = instancesOfDoc(h.state.viewInstances, DOC);
    assert.equal(survivors.length, 1, '实例必须留下来（pending），而不是被摘掉');
    assert.equal(survivors[0].hostViewId, null, '旧 View 必须已经从实例上摘掉');
    assert.ok(h.state.retiredViewIds.includes(oldViewId as string), '旧 View 必须退役');

    /* 旧 View 在 Host 里确实没了（不是伪造的 APPLIED）。 */
    const stale = await originalApplyRead(h, sessionId, oldViewId);
    assert.notEqual(stale, 'APPLIED', '旧 View 必须真的已经被 Host 关闭');

    /* 不需要额外输入：保存即可重绑 → 同步 → 写盘。 */
    const retried = await flushLatest(queue, draft);
    assert.equal(retried.ok, true, '保存必须能把关闭期间接受的草稿同步上去');
    await saveNow(h, DOC);
    const viewId = h.viewActions.hostViewIdOf(DOC);
    assert.ok(viewId && viewId !== oldViewId, '保存必须使用重新绑定的新 View');
    assert.equal(
      kit.appliedViews.slice(appliedBefore).includes(oldViewId),
      false,
      '旧 View 不得参与这次恢复中的编辑',
    );
    const disk = await h.inner.readDisk(sessionId, viewId);
    assert.equal(disk.status, 'APPLIED');
    assert.equal(disk.status === 'APPLIED' ? disk.content.replace(/\r\n/g, '\n') : '', draft);

    /* 生产入口的同一件事：关闭事务期间的输入只更新缓冲，不排队列。 */
    const source = readFileSync(join(SHELL, 'DocumentActionsContext.tsx'), 'utf8');
    const implAt = source.indexOf('editDoc(docId: string, text: string) {');
    assert.ok(implAt > 0, '前提：能找到 editDoc 的实现');
    const editBody = source.slice(implAt, source.indexOf('async saveTab', implAt));
    const closingGuardAt = editBody.indexOf('arbiter.isDocClosing(docId)');
    const queueAt = editBody.indexOf('queueFor(docId, tab.sessionId, tab.projectId).schedule(text)');
    assert.ok(closingGuardAt > 0, 'editDoc 必须识别关闭事务');
    assert.ok(closingGuardAt < queueAt, '关闭事务的判断必须早于排队列');
  });
});

/** 只读探测：这个 View 在 Host 那边还能不能用（读取不改任何状态）。 */
async function originalApplyRead(h: Harness, sessionId: string, viewId: string): Promise<string> {
  const outcome = await h.inner.readDocument(sessionId, viewId);
  return outcome.status;
}

/* ================================================================== */
/* D07 切换期间的后台恢复不得建立未受管理的 Host View                    */
/* ================================================================== */

test('D07 切换租约期间后台恢复打开：必须明确拒绝，且一个请求都不发', async () => {
  await withHost('ws-r4-d07-', async (h) => {
    const begun = h.arbiter.beginModeSwitch();
    assert.equal(begun.ok, true);

    const before = h.callCount('openDocument');
    const result = await h.opener.openNode(nodeOf('b.md', 'project-a'), 'project-a', {
      background: true,
    });

    assert.equal(result.ok, false, '后台打开（恢复）不得在租约期间成功');
    assert.equal(result.errorCode, 'ERR_MODE_SWITCHING', '必须明确告诉调用方原因');
    assert.equal(h.callCount('openDocument'), before, '一个 open 都不许发出去');
    assert.equal(h.state.tabs.length, 0, '不得插入任何文档记录');
    assert.deepEqual(Object.keys(h.state.viewInstances), [], '不得留下任何无人管理的实例');
  });
});

/* ================================================================== */
/* D08 首次编辑竞态：关闭中键入 → 中止 → 直接保存（没有队列）            */
/* ================================================================== */

test('D08 关闭中首次输入后保存：必须现建队列、真发 applyEdit、真 COMMITTED', async () => {
  await withHost('ws-r41-d08-', async (h) => {
    /* 从**全新干净文件**开始：打开即可用，从未编辑过，因此没有任何队列。 */
    await h.opener.openNode(nodeOf('a.md', 'project-a'), 'project-a');
    const kit = makeKit(h);
    const savedViews: string[] = [];
    const originalSave = h.inner.saveDocument.bind(h.inner);
    h.inner.saveDocument = (async (sessionId: string, expected: string, viewId?: string | null) => {
      savedViews.push(viewId ?? '(none)');
      return originalSave(sessionId, expected, viewId);
    }) as typeof h.inner.saveDocument;

    assert.equal(kit.queues.get(DOC), null, '前提：从未编辑，没有队列');
    assert.equal(h.state.tabs[0]?.dirty, false, '前提：标签是干净的');
    assert.equal(kit.appliedViews.length, 0, '前提：一次 applyEdit 都没发过');

    const sessionId = h.state.tabs[0].sessionId as string;
    const oldViewId = h.viewActions.hostViewIdOf(DOC);
    assert.ok(oldViewId, '前提：有一个已绑定的 Host View');

    /*
     * 让 Host **真的**执行 close，然后把响应按住：
     * `hostApplied` 就是 Host 已经返回 APPLIED 的那个时刻，Shell 此时还不知道。
     */
    const originalClose = h.inner.closeDocument.bind(h.inner);
    const hostApplied = deferred<void>();
    const held = deferred<void>();
    /*
     * 只记结论字符串：`let` 在闭包里赋值不会被 TS 的控制流分析跟踪，
     * 记对象会让 `hostOutcome?.status` 被推成 `never`。
     */
    let hostStatus: string | null = null;
    h.inner.closeDocument = (async (closeSessionId: string, viewId: string) => {
      const outcome = await originalClose(closeSessionId, viewId);
      hostStatus = outcome.status;
      hostApplied.resolve();
      await held.promise;
      return outcome;
    }) as typeof h.inner.closeDocument;

    const closing = kit.close(DOC);
    await hostApplied.promise;
    assert.equal(hostStatus, 'APPLIED', '前提：Host 真的关掉了那个 View');

    /* 用户第一次输入：关闭事务在途 → 只更新缓冲，不排队列，旧 View 一次都不用。 */
    const draft = '# A\n\n关闭途中第一次敲进去的内容\n';
    h.arbiter.noteEdit(DOC);
    h.dispatch({ type: 'EDIT_DOC', docId: DOC, text: draft });
    assert.equal(kit.appliedViews.length, 0, '关闭事务期间不得用正在被归还的 View 发编辑');
    assert.equal(kit.queues.get(DOC), null, '关闭事务期间不建队列（editDoc 的纪律）');

    held.resolve();
    const { outcome } = await closing;
    assert.equal(outcome.status, 'blocked');
    assert.equal(outcome.errorCode, 'ERR_EDITED_DURING_CLOSE');
    assert.equal(h.state.tabs.length, 1, '文档记录必须保留');
    assert.equal(h.state.tabs[0].buffer, draft, '草稿一个字符都不能少');
    assert.equal(h.state.tabs[0].dirty, true, '草稿仍是未保存状态');
    assert.equal(h.viewActions.hostViewIdOf(DOC), null, '旧 View 必须已经从实例上解除绑定');
    assert.equal(kit.queues.get(DOC), null, '中止之后没有任何人补建队列——这正是 R4 的盲区');

    /* 不需要第二次输入：直接走生产保存路径（`syncDraftForSave` + `runSaveFlow`）。 */
    const buffer = h.state.tabs[0].buffer;
    const lifecycle = h.state.docLifecycle[DOC] ?? 0;
    const admission = await syncDraftForSave({
      queues: kit.queues,
      docId: DOC,
      lifecycle,
      dirty: h.state.tabs[0].dirty,
      buffer,
      create: () => kit.createQueue(DOC, lifecycle),
    });

    assert.equal(admission.created, true, '保存必须为这份草稿建立属于当前生命周期的队列');
    assert.ok(admission.queue, '必须返回真正被使用的队列');
    assert.equal(kit.queues.get(DOC), admission.queue, '新队列必须登记在账上（后续保存/关闭会用到它）');
    assert.equal(admission.result.ok, true, '这份草稿必须真的同步成功');
    assert.equal(admission.result.ok && admission.result.lastSynced, draft, '同步的必须就是当前草稿');
    assert.equal(h.arbiter.isDocClosing(DOC), false, '关闭事务必须已经解除');

    /* 真实保存：视图重新绑定，写盘走真实 Host。 */
    const rebound = await h.viewActions.ensureHostView(DOC);
    assert.ok(rebound, '保存前必须重新绑定一个真实有效的 Host View');
    assert.notEqual(rebound, oldViewId);

    const result = await runSaveFlow({
      buffer,
      sync: async () => admission.result,
      commit: () => h.inner.saveDocument(sessionId, h.state.tabs[0].baseVersion as string, rebound),
    });

    assert.equal(result.attempted, true, '同步成功之后才允许发起保存');
    assert.equal(result.status, 'COMMITTED', `保存应真实落盘，实际 ${result.status}:${result.errorCode ?? ''}`);
    assert.equal(result.dirty, false, '只有真实 COMMITTED 且 Core 确认干净才清脏标记');

    /* 旧 View 没有参与任何一步；新 View 承担了编辑与保存。 */
    assert.deepEqual(kit.appliedViews, [rebound], '这次编辑必须只用重新绑定的那个 View');
    assert.deepEqual(savedViews, [rebound], '保存必须用同一个有效 View');
    assert.equal(kit.appliedViews.includes(oldViewId), false, '旧 View 不得参与这次恢复');
    assert.equal(savedViews.includes(oldViewId), false, '旧 View 不得参与保存');

    /* 磁盘逐字节核对：写进去的必须是**最新草稿**，不是 Core 里的旧内容。 */
    const disk = await h.inner.readDisk(sessionId, rebound);
    assert.equal(disk.status, 'APPLIED');
    assert.equal(
      disk.status === 'APPLIED' ? disk.content.replace(/\r\n/g, '\n') : '',
      draft,
      '磁盘内容必须逐字节等于最新草稿',
    );
    assert.notEqual(
      disk.status === 'APPLIED' ? disk.content.replace(/\r\n/g, '\n') : '',
      '# A\n',
      '磁盘上不得留下 Core 的旧内容（R4 的假成功会写这个）',
    );
  });
});
