# UI-F03-B4-R4-01-DR01 · TASK-3C 交付证据（Writer Runtime Integration）

> 把 TASK-3B-R1 的纯 TS Writer 接入真实运行时：Autosave 钩子、Restorer 身份端口、
> 真实原子内存收敛、Provider 装配。**未做**迁移推进 / 0c 单调写 / 提示消费 / 正文持久化。

## 1. Git 基线

| 项 | 值 |
|---|---|
| 起始 SHA（指定） | `f49cd4e665965e32aff2155fd829b0d3515d8def` |
| 父提交 | `f49cd4e665965e32aff2155fd829b0d3515d8def` |
| 来源分支 | `wip/ui-f03-b4-04-01-dr01-task3b-r1-port-safety` |
| 实施分支 | `wip/ui-f03-b4-04-01-dr01-task3c-runtime-integration` |
| 实施提交 | `1bc7f92`（Autosave / Provider / Restorer / 适配模块 / Suite 130） |
| 证据提交 | 见 §12 |
| `main`（未动） | `79b99e53ed218e06ece85c49af70d4cd2385ac3a` |

起始核验：`HEAD` 精确等于指定 SHA；工作区与暂存区干净；`main == origin/main == 79b99e5`。
分支从指定 SHA 直接创建，未合并任何分支。

## 2. 变更文件与 SHA

SHA-256 一律取 **git blob**（`git show <rev>:<path>`）；工作区的
`DocumentActionsContext.tsx` 是 CRLF，直接 `sha256sum` 会与 blob 不同，故不混用两种口径。

| 文件 | 变更 | 父提交 blob SHA | 本轮 blob SHA |
|---|---|---|---|
| `apps/shell/src/state/workspace-persistence.ts` | +22 / −4（Autosave `marks` 钩子） | `939ef1e3f7766d542669e55c3f933234323773eb20281237df01b71fea120a50` | `ef023b8e5f7688dc0fd2f80584f63eddef33744fbaee2ea708429ca669dd2b7a` |
| `apps/shell/src/state/workspace-restore.ts` | +111 / −4（身份批次 + 原子收敛） | `951e7670d73ba73f794e1cddda49ad4145191d4b524278dc90d2470012751a8c` | `a6254b4c00e3e0908435f9a699d5b0b933f210ba9fbe02df42b31949371cfca3` |
| `apps/shell/src/state/DocumentActionsContext.tsx` | +72 / −2（单例 Storage、alive、NOTICE、marks 装配） | `22c1c8cb9b9d6dd542ba0d613f10fac2164e15a99826c187b4a2d6c0d7707058` | `599b1002a8b627b5aa812d8ddaee801db6d014e460b4c7b2bec16a24cd8036d7` |
| `apps/shell/src/state/unsaved-mark-runtime.ts` | **新增**（153 行） | — | `036ce706f71008b6972d942457296e27206c682f90ad4b6dad8ae1ff7e83f1bb` |
| `tests/suites/130-dr01-unsaved-mark-runtime-integration.test.ts` | **新增**（547 行，21 项） | — | `c0a1ae03f1de24169d54759e6aca3f8e2a6c471bb694f9c2de7d55f9e3aa1a2e` |
| `docs/evidence/ui-f03-b4-r4-01-dr01/task3c-runtime-integration-report.md` | **新增**（本报告） | — | — |

## 3. 冻结文件（前后一致）

| 文件 | SHA-256 |
|---|---|
| `apps/shell/src/state/unsaved-marks.ts` | `c965f42f28912a74e2e6ae52b4a2ee3b659819490fdcf4650f3b32be15cbd515` |
| `apps/shell/src/state/unsaved-mark-plan.ts` | `b3d9b300d68900f14cd26b7670168d6aaeea7ac53913c79bd777c1289b7cf9e6` |
| `apps/shell/src/state/unsaved-mark-writer.ts` | `4cefe3ded4539a5e6ae053e636176dacb44ea9ad776b3459390681a9ed92cfe3` |
| `apps/shell/src/state/workspace-write-gate.ts` | `317523cf7b8491100baa27fe4abe390071a91a61fcad4885bcd38439bb766891` |
| `tests/suites/126-dr01-unsaved-marks-storage.test.ts` | `829d3af9a329ff8890d321d61ef3f9c9e9d9a409cb4e651591dd67c6b58d7873` |
| `tests/suites/127-dr01-unsaved-marks-write.test.ts` | `1665843542fa2116c1cfa0fb5d165f87a4a96686e612c37dd058c57be7677c74` |
| `tests/suites/128-dr01-unsaved-mark-plan.test.ts` | `4b55fb776b2b193d4306208667c09984014ba0a1b72cb41b22ae26d8211b454b` |
| `tests/suites/129-dr01-unsaved-mark-writer.test.ts` | `1c23a6a873f04742a4630a260592e12312336e5b7bff7ab25b079cb15c0ebf25` |

`git diff --name-only f49cd4e HEAD` 只有 §2 的 5 个文件（+ 报告）；Host / Server / V1 格式 / G 项严格策略均未改。

## 4. 四件事的实现

### A. Autosave 接入（`workspace-persistence.ts`）

```ts
export interface AutosaveOptions {
  /* ... */
  marks?(): void;
}

const write = (): WriteOutcome => {
  if (options.gate && !options.gate.allowsWrite()) return 'held';   // ① 门禁
  if (options.marks) { try { options.marks(); } catch { /* 旁路 */ } }  // ②③④ 标记
  const snapshot = options.snapshot();                              // ⑤ 快照
  if (!snapshot) return 'skipped';
  return options.store.write(snapshot);                             // ⑥ V1
};
```

- `schedule()` 保持原样：门禁不允许时连定时器都不排，因此 marks 也不会被调用；
- `flush()` 复用同一个 `write()`，`pagehide` 的同步落盘因此自动包含标记写入；
- marks 抛异常被就地吞掉，`WriteOutcome` 的取值与语义完全不变；
- `snapshot()` 返回 `null`（布局写不下）时 marks **已经执行过**。

### B. 统一 Storage（`DocumentActionsContext.tsx`）

```ts
const storage = useMemo(() => safeLocalStorage(), []);          // :948，整个会话一次
const store = useMemo(() => createWorkspaceStore(storage), [storage]);
```

`grep -n safeLocalStorage` 只有两处：函数定义（`:521`）与这一处调用。
V1 store 与 marks writer 拿到的是**同一个** `Storage | null`，不存在第二个包装。

### C. Restorer 身份端口（`workspace-restore.ts`）

新增状态：

```ts
let unclaimed: PersistedTab[] = [];     // 原始批次
let sourceKey: string | null = null;    // 只能来自 snapshot.workspaceKey
const markMemory = new Map<string, { hints: UnsavedMark[]; adoptedCarry: UnsavedMark[] }>();
```

生命周期（与任务书逐条对应）：

| 时机 | 行为 |
|---|---|
| `readLast()` 之后 | `sourceKey = snapshot.workspaceKey; unclaimed = snapshot.tabs.slice()`（`:809-810`） |
| Host 不可用 / workspace mismatch / 用户接管（`restoreTabs` 之前） | **原样保留** unclaimed 与 key，不写空批次 |
| `restoreTabs` 返回之后 | `hints = result.hints; pending = result.pending`，剩余条目已转入两处，**此时才** `unclaimed = []`（`:882`），并用快照 key 播种内存 |

批次身份来源证据：

- `hintBatches()` 的 key 来自 `markMemory` 的键，而 `markMemory` 只在 `:883` 用
  `snapshot.workspaceKey` 播种、在 `replaceMarkState(workspaceKey, ...)` 时用**磁盘写入用的那个 key** 更新；
- `unclaimedBatch()` / `pendingBatch()` 的 key 直接取 `sourceKey`；
- `workspace-restore.ts` 内**没有**任何 `state.workspaceKey` 参与批次身份：
  `grep -n "state.workspaceKey"` 只命中 `:193`（注释）与 `:715`（`applyPanes` 里
  "快照与当前摘要不一致就放弃指回窗格"的比对），两处都与批次构造无关；
- Provider 的适配器把 `currentKey` 只用于 `adoptedCarry()` / `replaceMarkState()`（写盘那一侧），不参与来源身份。

### D. 真实原子内存收敛（`workspace-restore.ts`）

```ts
replaceMarkState(workspaceKey, next) {
  if (!isWorkspaceKey(workspaceKey)) throw new Error('mark memory: invalid workspace key');
  const hintsNext = normalizeMarks(next.hints);        // 任一身份非法 → 在这里抛
  const carryNext = normalizeMarks(next.adoptedCarry);
  markMemory.set(workspaceKey, { hints: hintsNext, adoptedCarry: carryNext });  // 单次提交
}
```

- **一次 `Map.set`**：不存在"hints 已换、carry 还是旧的"中间态；
- 两份数组**先完整构造**再做唯一一次提交，任何一份非法都整体失败、内存原样；
- 只影响 `workspaceKey` 那一条，其他工作区的批次不动；
- `unsavedHints()` / `pendingTabs()` 签名与语义保持兼容；`unsavedHints()` 在内存播种后
  以内存为准（写入即真相），未播种时退回恢复期收集的提示。

## 5. alive 可信判据（`unsaved-mark-runtime.ts`）

| 条件 | 结果 |
|---|---|
| `mode !== 'live'`（Demo） | `unknown('unavailable')` |
| `workspaceMode === 'legacy'` | `unknown('incomplete')` —— 见下方说明 |
| `workspaceKey` 非法 | `unknown('unavailable')` |
| `gate.identityPending()` | `unknown('unavailable')` |
| 没有验证过的列表（`verified === null`） | `unknown('loading')` |
| `verified.workspaceKey !== 当前 key` | `unknown('loading')` |
| `verified.ids` 与当前 `projects` 的 id 集合不一致 | `unknown('incomplete')` |
| 以上都通过 | `trusted(new Set(verified.ids))`（**空数组也是可信空集**） |

`verified` 只在 `connectWorkspace()` 里、`loadWorkspace` 成功返回之后登记
（`DocumentActionsContext.tsx`，绑定当时的 `workspaceKey`）。`loadWorkspace` 只有在
`client.listProjects()` **成功**时才返回非 null，因此"请求失败 / 加载未完成"天然落在 `unknown`。

**为什么 Legacy 返回 unknown 而不是 trusted 空集**：TASK-2 的 `partitionMarks` 在 legacy 下
只对 `trusted` 做"项目已移除 → drop"；返回 trusted 空集会把带 `projectId` 的 carry
（从 Multi 切回来时很常见）当成已移除而**丢弃**。`unknown` 让这些条目走 `mismatch → carry`，
一条不丢；代价是 Legacy 下永远不做"已移除"判定，这正是 R7 §4.4 对模式不匹配的处理方式。

已检查的路径：

| 路径 | 对 alive 的影响 |
|---|---|
| 连接 / 恢复（`connectWorkspace`） | 成功后登记 `verified`，key 与列表同批产生 |
| 添加项目（`createProjectAdder` → `SET_PROJECTS`） | `projects` 变了但 `verified.ids` 没变 → id 集合不一致 → `unknown`（保守停写，等下一次完整加载） |
| 移除项目（`PROJECT_REMOVED` + `gate.holdIdentity()`） | 身份待同步期间 `unknown`；列表变化后同样 `unknown` |
| 只读 resync / 重新连接 | 走 `loadWorkspace` 或 `connectLive`，成功后重新登记 |
| 身份同步窗口 | `identityPending` → `unknown` |

## 6. NOTICE

`createNoticeGate().take(workspaceKey, report)`：

- 只有 `capacity` / `too-large` / `quota` / `guarded` / `transaction-conflict` /
  `written-sync-failed` / `port-failed` / `unavailable` / `unreadable` 有文案；
- `written` / `written-pointer-failed` **不提示**（它们只表示标记记录写入成功，不代表正文已保存）；
- 同一 `workspaceKey + status` 只提示一次；成功会刷新记账，因此"失败 → 成功 → 同一失败"会再次提示；
- 文案统一用"未写入 / 暂未更新 / 未能同步"，`T3C-E3` 用正则断言不含 `已保存|已恢复|草稿已`。

## 7. Suite 130（21 项，全部通过）

| 任务书条目 | 用例 |
|---|---|
| 1 gate held：marks 零调用 | `T3C-A1`（同时断言不排定时器、`flush() === 'held'`） |
| 2 snapshot null：marks 正常写入 | `T3C-A2` |
| 3 marks 抛异常：V1 仍保存 | `T3C-A3`（`flush()` 仍为 `'written'`、store 收到快照） |
| 4 schedule / flush 同一路径 | `T3C-A4` |
| 5 pagehide 同步写入 | `T3C-A5`（flush 返回时 marks 已执行） |
| 6 不同 key 批次不互认 | `T3C-B4`（hints 在 K，写 K2 时只写脏标签；K 记录仍 absent） |
| 7 restoreTabs 前中断，unclaimed 保留 | `T3C-B1`（Host 不可用）、`T3C-B2`（workspace mismatch） |
| 8 restoreTabs 完成，unclaimed 转移 | `T3C-B3`（unclaimed 清空、hints 带 key、兼容接口一致） |
| 9 Multi 完整列表 → trusted | `T3C-D1` |
| 10 空列表可信 vs 未验证 unknown | `T3C-D2` |
| 11 identity pending 禁止写入 | `T3C-D3` |
| 12 真实适配器原子替换 | `T3C-C1`（两份同时生效、其他 key 不受影响） |
| 13 原子替换失败两份不变 | `T3C-C2`（两种失败：hints 非法 / carry 非法） |
| 14 失败不改变 V1 语义 | `T3C-E1`（quota）、`T3C-E4`（guarded + transaction-conflict） |
| 15 NOTICE 不重复 | `T3C-E2` |
| 补充 | `T3C-C3`（写入后内存 = 落盘）、`T3C-D4`（Legacy 不用成员集合丢弃）、`T3C-E3`（文案）、`T3C-F1`（V1 序列化不变） |

测试使用真实的 `createWorkspaceAutosave` / `writeMarksIfAllowed` / `createWorkspaceRestorer` /
`createWorkspaceStore` 与真实适配器；只替换了存储（`MemStorage`）与 Host 连接
（纯数据 Promise）。`openInBackground` 在这些用例里不会被调用（只涉及 `hadUnsavedChanges`
跳过路径），它是唯一未被执行的真实依赖。

## 8. 门禁结果

| 命令 | 结果 |
|---|---|
| Suite 126 | 70 / 70 pass |
| Suite 127 | 75 / 75 pass |
| Suite 128 | 62 / 62 pass |
| Suite 129 | 33 tests / 32 pass / 1 todo（未改） |
| Suite 130 | **21 / 21 pass** |
| `npm run test:p0` | **2127 tests / 2124 pass / 0 fail / 2 skip / 1 todo**（退出码 0；本轮 +21） |
| `npm run typecheck` | 退出码 0 |
| `npm run typecheck:apps` | 退出码 0 |
| `npm run build:shell` | 退出码 0 |
| `git diff --check` | 退出码 0 |

## 9. 变异（12 探针，全部 BITTEN）

每个探针前把三个被改文件**独立还原**（`RESTORED True`），只跑 Suite 130。

| 探针 | 变异 | 结果 | 咬住 |
|---|---|---|---|
| R1 | marks 在 gate 之前执行 | BITTEN | A1–A5 |
| R2 | marks 异常不被捕获 | BITTEN | A3 |
| R3 | marks 依赖 `snapshot()` 非空 | BITTEN | A2 |
| R4 | `restoreTabs` 之后不清空 unclaimed | BITTEN | B3 |
| R5 | Host 不可用分支把 unclaimed 清掉 | BITTEN | B1 |
| R6 | 来源身份不再来自快照（`sourceKey = null`） | BITTEN | B1 / B2 / B3 / C1 / C2 |
| R7 | 先换 hints 再校验 carry（非原子） | BITTEN（**首轮 SURVIVED**） | C2 |
| R8 | 收敛时清掉所有工作区的批次 | BITTEN | C1 |
| R9 | `unsavedHints` 忽略内存收敛结果 | BITTEN | C1 / C2 / C3 |
| R10 | Legacy 也返回 trusted 空集 | BITTEN | D4 |
| R11 | alive 不校验验证列表的来源 key | BITTEN | D3 |
| R12 | NOTICE 不去重 | BITTEN | E2 |

**R7 首轮 SURVIVED 是真实的测试缺口**：原来的 `T3C-C2` 只构造了"hints 自身非法"的输入，
而 `normalizeMarks` 在第一次 `Map.set` 之前就会抛，非原子实现同样通不过，缺陷被掩盖。
补上"hints 合法、carry 非法"这一半（原子性的真正分界）后，非原子实现会让 hints 先落进去，
断言立刻失败。如实记录：先有缺口，后有补强，没有把 SURVIVED 改写成 BITTEN。

## 10. 行为变化与遗留风险（如实记录）

### 10.1 本轮引入的两处可见行为变化

1. **V1 结转内容会随标记写入收敛**：`unsavedHints()` 在内存播种后返回内存 hints（= 最近一次落盘
   `marks` + 恢复未重开的提示）。第一次标记写入后，V1 `carryOver` 不再包含"标记记录 carry 里的条目"
   （它们仍在标记记录的 `carry` 中，只是 V1 不再重复携带）。这是 R7 §6.2「写入即真相」的直接结果，
   提示消费/合并留给 TASK-5/6；本轮不宣称"提示已消费"。
2. **添加 / 移除项目后标记写入会暂停**：`verified.ids` 与 `state.projects` 不再一致 → `alive = unknown`，
   Multi 下带 `projectId` 的条目会 deferred → 整轮拒写；下一次完整 `loadWorkspace` 后恢复。
   方向是"宁可拒绝写入，也不误删历史标记"，但可用性上是一个可观察的停顿，**需要在 TASK-3D 评估**
   是否在 add/remove 成功路径上补一次"重新登记 verified"。

### 10.2 遗留风险

| 级别 | 项 | 说明 / 归属 |
|---|---|---|
| P0 | 隔离期无 0c 单调写 | `guarded` 全拒（安全但不可用）；`T3B-F1` 仍是 todo，依赖 TASK-1 改动 + TASK-7 |
| P0 | 无 `flushMigrationJournal` | 未收尾迁移期间 `transaction-conflict` 长期拒写；TASK-7 |
| P0 | 启动发现缺失 | 只有标记记录、没有 V1 记录时不会进入恢复，标记不会被发现；TASK-4 |
| P1 | 配额顺序 | 按 R7 保持 marks-before-snapshot。标记记录上限 896 KiB、V1 上限 64 KiB，同 origin 约 5 MiB；极端情况下 marks 先写可能让随后的 V1 `setItem` 抛 quota（V1 得到 `'quota'`，布局本次不保存）。本轮**未改**顺序、容量上限、键与协议；按任务要求记录，待产品裁决 |
| P2 | 多工作区累积 | 每个 key 一条标记记录（≤896 KiB），切换工作区不清理旧键；TASK-7/9 |
| P2 | 提示消费 | 本轮只做"写入即真相"，不做消费/合并；TASK-5/6 |
| P2 | NOTICE 频次 | 只按 key+status 去重，不做时间窗限流；接入后续可调 |

## 11. 明确未做（不宣称完成）

R7 0c 单调写、`flushMigrationJournal`、moving 链解析与来源删除、跨窗口删除安全、
启动时无 V1 快照的发现、marks 与 V1 的读侧合并、提示消费、正文持久化、V2 格式、
Host 身份契约修改——**全部未做**，属后续独立任务。

## 12. 提交

| 项 | 值 |
|---|---|
| 实施提交 | `1bc7f92`（`feat(ui-f03-b4-dr01): wire unsaved mark writer into runtime`） |
| 证据提交 | `b7740091ff5410697919b81eed3f516825ae3d6f`（`docs(ui-f03-b4-dr01): add task3c runtime integration evidence`） |
| 结束 SHA | 核验时 `HEAD = origin/wip/ui-f03-b4-04-01-dr01-task3c-runtime-integration = b774009`；本条与 §13 由最后一次仅改文档的提交写入 |

## 13. 结束状态

- 分支已推送，`HEAD` 与 origin 一致（核验时 `b774009`，其后仅追加本节文字）；
- 工作区干净；
- `main` 仍为 `79b99e53ed218e06ece85c49af70d4cd2385ac3a`；
- 未合并任何分支；未启动 TASK-3D / TASK-4。
