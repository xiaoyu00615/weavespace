# UI-F03-B4-R4-01-DR01 · TASK-3D 交付证据

> 两段任务：
> **D1（实施）** 让 Autosave 的真实结果可见——定时写入的 `WriteOutcome` 被回传，
> V1 布局写入失败（配额 / 存储不可用）有独立 NOTICE、按 key+状态去重、
> 且同一次写入里不得覆盖标记通道的失败提示。
> **D2（只读评估）** 核对 `verifiedProjects` 在项目增删 / resync 之后的可信度，
> 给出最小修复方案与风险。**D2 没有改任何业务链代码。**

## 1. Git 基线

| 项 | 值 |
|---|---|
| 父提交（指定） | `c222183e68e4e4024b5d4912624481600c186513` |
| 父提交所属分支 | `wip/ui-f03-b4-04-01-dr01-task3c-r1-review-fix`（保持冻结） |
| 本轮分支 | `wip/ui-f03-b4-04-01-dr01-task3d-autosave-notice` |
| `main`（未动） | `79b99e53ed218e06ece85c49af70d4cd2385ac3a` |
| 实施提交 | `c71c5af17418d7d9c141ae69193ab5fb1949a06d`（`feat(ui-f03-b4-dr01): surface autosave outcome and layout quota notice`） |
| 证据提交 | `e90ae3ff7cad522f647fdf033760694809d77d31`（`docs(ui-f03-b4-dr01): add task3d evidence`） |
| 结束 HEAD | 与 `origin/wip/ui-f03-b4-04-01-dr01-task3d-autosave-notice` 一致（见 §9） |

起始核验：`HEAD` 精确等于父提交；工作区与暂存区干净；`main == origin/main`。

## 2. 变更文件

| 文件 | 变更 | 前 SHA-256 | 后 SHA-256 |
|---|---|---|---|
| `apps/shell/src/state/autosave-notice.ts` | **新增**（118 行） | — | `b2a6284bf333f2417dcfa3c03a7a6ce299909bc39acdae87eec8336e9b47d0da` |
| `apps/shell/src/state/workspace-persistence.ts` | 修改（+28 / −1） | `ef023b8e5f7688dc0fd2f80584f63eddef33744fbaee2ea708429ca669dd2b7a` | `3f876ce171ef89f51f5cdd5f648ff3314bc9db0157856d8668bee2c9f5c0c553` |
| `apps/shell/src/state/DocumentActionsContext.tsx` | 修改（+22 / −1） | `fdf9f22447263618d92e6ff62bf50094435120e38841e4ac16280cb200cbb11f` | `e33aeec9447227c79e7e41cd8dcceb24e57a7f4943d9b922fe2cb2a124715a43` |
| `tests/suites/131-dr01-autosave-notice.test.ts` | **新增**（444 行，14 项） | — | `65e3ca5a9e70af137276228b91622d082876848c710a4a7856661041a43b7016` |
| `docs/evidence/ui-f03-b4-r4-01-dr01/task3d-autosave-notice-report.md` | 新增（本文件） | — | — |

SHA 口径：工作区实际字节。`DocumentActionsContext.tsx` 在本仓库工作区本来就是 CRLF
（基线 `fdf9f224…` 即 CRLF 形态），其余三个文件是 LF——与各自基线一致，**没有换行符漂移**。

冻结件核对（本轮零改动）：

| 冻结文件 | 状态 |
|---|---|
| `unsaved-marks.ts` / `unsaved-mark-plan.ts` / `unsaved-mark-writer.ts` / `unsaved-mark-runtime.ts` | 未改 |
| `workspace-write-gate.ts` / `workspace-restore.ts` | 未改 |
| Suite 126 / 127 / 128 / 129 / 130 | 未改 |
| `main` | 未改 |

## 3. D1：Autosave 结果可见性

### 3.1 问题

`createWorkspaceAutosave` 的 `write()` 返回 `WriteOutcome`，但定时器路径是
`setTimer(() => { write(); })` —— 返回值直接被丢掉。只有显式 `flush()`（pagehide、
恢复终态）的调用方能看到结果。于是**配额写满**这种真实失败在用户侧完全静默：
界面看起来正常，下次启动布局却回到更早的版本。

### 3.2 结果回传（`workspace-persistence.ts:693`、`:746-760`）

```ts
onOutcome?(outcome: WriteOutcome): void;
```

- `runWrite()` 保留原有的 gate → marks → snapshot → store.write 顺序，判定逻辑一字未改；
- `write()` 包一层：拿到 outcome 后调用 `onOutcome`，**try/catch 吞掉异常**，
  再把 outcome 原样返回。提示层失败不得把"布局保存成功"改写成失败，反之亦然；
- `flush()` 与定时器路径都经过 `write()`，因此两条路径都会回传；
- `'held'` / `'skipped'` 也回传（可观测性），由通知层决定是否提示。

### 3.3 提示策略（`autosave-notice.ts`）

| outcome | 提示 | 文案 / 理由 |
|---|---|---|
| `quota` | ✅ | `界面布局未能写入本地存储：本地空间不足，本次改动可能在下次启动时回退` |
| `unavailable` | ✅ | `界面布局未能写入本地存储：本地存储暂不可用，本次改动可能在下次启动时回退` |
| `written` | ❌ | 成功不提示；**并清账**，下次同因失败要重新提示 |
| `skipped` | ❌ | 布局写不下属策略性跳过（形状/成员关系不满足），不代表存储故障；**不改动记账** |
| `held` | ❌ | 恢复期门禁的**预期**拦截，不是错误；同样不改动记账 |

文案只谈"界面布局"，不含 `已保存 / 已恢复 / 草稿已`——V1 快照里只有布局与标签路径，
正文不在其中，提示绝不能暗示正文落盘。

去重：`workspaceKey + status`。换工作区可再提示；`written` 清账后同一失败重新提示；
`skipped` / `held` 不改变记账（跳过不等于存储恢复）。

### 3.4 同一次写入的提示优先级（`autosave-notice.ts:83-118`）

`notice` 在 reducer 里是单值（`workspace-reducer.ts:1752-1753`），后派发即覆盖。
标记通道的失败（"旧记录可能已被改写""清理未能确认"）比"布局没存上"更需要用户注意，
所以由 `createWriteNoticeCoordinator()` 统一裁决：

```
write() 开始 → marks() → coordinator.beginWrite()
                          └ 标记派发提示时 recordMarksNotice(text)
             → store.write() → onOutcome()
                          └ settle(outcome, key)
                               ├ 有标记提示 → 让位（返回 null，且**不记账**）
                               └ 否则按 key+status 去重后返回布局提示
```

"不记账"是关键：让位只是把这一条布局提示推迟，不是永久丢弃。下一次写入若仍是失败
而标记恢复安静，用户照样会看到（`T3D-C2` 锁住这条）。

`settle()` 结束时清空内部标记位——门禁拦截（`held`）根本不会经过 `marks()`，
不能让上一次的标志泄漏过来压制一条真实失败。

### 3.5 Provider 装配（`DocumentActionsContext.tsx:1138-1205`）

```ts
const writeNotice = useMemo(() => createWriteNoticeCoordinator(), []);
// marks:  writeNotice.beginWrite() → … → writeNotice.recordMarksNotice(text)
// onOutcome: writeNotice.settle(outcome, stateRef.current.workspaceKey) → dispatch NOTICE
```

规则只有一份实现（`autosave-notice.ts`），Provider 与 Suite 131 用的是同一个对象类型，
测试不需要复制粘贴闭包逻辑。

## 4. 测试

### 4.1 Suite 131（新增 14 项）

| 组 | 用例 | 判据 |
|---|---|---|
| A | `A1` 定时写入回传 | 定时器路径 `onOutcome('written')`；flush 再来一次 |
| A | `A2` 门禁拦截 | 不排定时器；`flush='held'`；回传 `held`；marks 0 次；store.write 0 次 |
| A | `A3` 布局写不下 | 回传 `skipped`；marks 已执行；store.write 0 次 |
| A | `A4` `onOutcome` 抛异常 | `flush()` 仍返回 `'quota'`，store 仍被调用 |
| A | `A5` 真实 store 配额 | 回传 `'quota'` |
| B | `B1` 文案 | 两种失败都有文案、都点明"布局"、不含误导词；三态静默 |
| B | `B2` 去重 | 同 key 同状态一次；换状态/换 key 可再提示；`written` 后重提 |
| B | `B3` skip/held | 不提示也**不清账** |
| B | `B4` 让位 | `marksNotified` 时返回 null 且不记账，下一次仍提示 |
| B | `B5` 协调器 | settle 一次性、标志不跨写入泄漏 |
| C | `C1` 双失败 | 只派发标记提示，布局提示不覆盖 |
| C | `C2` 下一次 | 标记安静后布局提示补上；同因去重；成功后重提 |
| C | `C3` 布局成功 + 标记失败 | 只有标记提示 |
| C | `C4` 旧快照保护 | 配额失败时旧 V1 与 `LAST_KEY` 逐字节不变 |

### 4.2 红测基线（诚实记录）

把 `workspace-persistence.ts` 还原成父提交版本（其余不动）后跑 Suite 131：
**8 pass / 6 fail**。失败项：`A1` `A2` `A3` `A5` `C2` `C4`——正是依赖"结果回传"的用例。
`C1` / `C3` 在父版本下也绿，因为它们断言的是"布局提示不得覆盖标记提示"，
而父版本根本不产生布局提示；它们防的是**将来**把这条规则改坏（`M5` 能让 `C1` 变红）。

### 4.3 门禁

| 检查 | 结果 |
|---|---|
| Suite 126 | 70 / 70 |
| Suite 127 | 75 / 75 |
| Suite 128 | 62 / 62 |
| Suite 129 | 33（32 pass + 1 todo，未改） |
| Suite 130 | 31 / 31 |
| Suite 131 | **14 / 14**（TASK-3D-R1 后为 16 项，见 §10） |
| `npm run test:p0` | **2151 / 2148 pass / 0 fail / 2 skip / 1 todo**（较 TASK-3C-R1 的 2137 增加 14；R1 后为 2153） |
| `npm run typecheck` | 通过 |
| `npm run typecheck:apps` | 通过（shell + server） |
| `npm run build:shell` | 通过 |
| `git diff --check` | 通过 |

过程中 `tsc` 抓到一处真实类型缺陷：`lastStatus = outcome` 把 `'held' | 'skipped'`
也写进了只允许 `'quota' | 'unavailable'` 的槽位。改为先窄化出 `status` 再赋值，
并顺带让去重比较用同一个已窄化的值。**没有**用 `as` 掩盖。

## 5. 变异测试

脚本：`run_3d_mutations.py`；每个探针前独立还原被改文件，结束后按字节校验（`RESTORED True`）。

| 探针 | 变异 | 结果 | 咬住 |
|---|---|---|---|
| M1 | `write()` 不再回传 `onOutcome` | **BITTEN** | A1 A2 A3 A5 |
| M2 | `quota` 不再产出文案 | **BITTEN** | B2 B3 B4 B5 |
| M3 | 去掉 key+状态 去重 | **BITTEN** | B2 B3 B5 C2 |
| M4 | `written` 不清账 | **BITTEN** | C2 |
| M5 | 忽略 `marksNotified` | **BITTEN** | B4 B5 C1 C2 |
| M6 | `settle` 不清空标记位（跨写入泄漏） | **BITTEN** | B5 |
| M7 | `onOutcome` 不再被 try/catch 保护 | **BITTEN** | A4 |

7 / 7 BITTEN，无 SURVIVED。

## 6. D2：verified IDs 只读评估

### 6.1 现状（读代码，不改代码）

可信集合只有一个写入点：`DocumentActionsContext.tsx:1078-1089`（`connectWorkspace` 里
`loadWorkspace()` 成功返回之后）。

```ts
verifiedProjects.current = { workspaceKey: loaded.workspaceKey, ids: loaded.projects.map(...) };
```

写入判定在 `aliveForWrite()`（`unsaved-mark-runtime.ts:95-107`）：必须
`verified.workspaceKey === 当前 key` **且** `sameIds(verified.ids, state.projects)` 完全一致，
否则 `unknown`。`unknown` 遇到带项目身份的标记会让 `planMarkSet` 拒绝
（`unsaved-mark-plan.ts:417-419`，`deferred.length > 0` → `alive-unknown`），
即**不写、也不删**，旧记录原样保留。

三条项目集合变更路径都**没有**更新这个集合：

| 路径 | 已知信息 | 实际动作 | 结果 |
|---|---|---|---|
| 添加项目 | `settleApplied` 同一作用域里拿到 Host 的 `projects`（`add-project.ts:212-214`）与 `key`（`:239-242`） | 只 `onProjects` + `onWorkspaceKey` | key 变了 → `verified` 仍绑旧 key → `unknown` |
| 移除项目 | `onRemoved`（`DocumentActionsContext.tsx:1020-1032`）只派发 `PROJECT_REMOVED` + 合门禁；新 key 来自 `syncIdentity` | 新 key 写进 state，`verified` 不动 | 同上 → `unknown` |
| 只读 resync | `createResyncRunner` 末尾同样同时持有 `projects`（`add-project.ts:409`）与 `key`（`:451`） | 只 `onProjects` + `onWorkspaceKey` | key 不变但 ids 变了 → `sameIds` 失败 → `unknown` |

**影响**：不是数据损坏，是**可用性缺口**——这三种操作之后，带项目身份的未保存标记
会停写到下一次完整 `connectWorkspace`（重连 / 重启恢复）。Legacy（`projectId: null`）
的标记不受影响，仍会写。这与 TASK-3C 报告里的已知行为变化一致，本轮把它定位到具体代码。

### 6.2 最小修复方案（未实施，等批准）

**核心原则**：可信集合必须由**同一次 Host 响应的列表**与**为这份列表算出的 key**配对，
且绑定时修订号未变。**不得**用 `state.projects`（本地派发结果）当来源——它可能是
本地增量，缺别的窗口刚加的项目，那会把那些项目的标记按"已移除"删掉。

1. 在 `unsaved-mark-runtime.ts` 增加一个纯函数（可单测，不碰 React）：

   ```ts
   export function verifiedOf(key: string | null, projects: readonly {projectId: string}[]):
     VerifiedProjects | null {
     if (!isWorkspaceKey(key)) return null;      // 拿不到 key → unknown，绝不沿用旧 ids
     return { workspaceKey: key, ids: projects.map(p => p.projectId) };
   }
   ```

2. 三个流程各加**一次**调用（都在"列表 + key 都已拿到且未过期"的位置）：
   - 添加：`settleApplied` 里 `projects` 与 `key` 都成功时（`add-project.ts:239-243`），
     通过新的宿主回调 `onVerified(verifiedOf(key, projects))` 登记；`unsynced !== null`
     （列表没读到）时**不登记**，并把它置 null。
   - resync：`createResyncRunner` 末尾（`:449-452`）同样登记；`workspaceKey()` 抛错时置 null。
   - 移除：`syncIdentity` 拿到新 key 之后，用 `remove-project` 已有的
     `listProjects()` 端口再取一次列表再登记（`PROJECT_REMOVED` 之后本地列表已不可信为"完整"）。

3. `keyApplier` / `connectWorkspace` 统一成一个入口，保证"改 key"和"改 verified"在
   同一个修订号下发生；任何 `stale()` / 修订号变化都丢弃登记。

改动面估计：`unsaved-mark-runtime.ts` +12 行（纯函数）、`add-project.ts` +6、
`DocumentActionsContext.tsx` +15、`remove-project.ts` 或 `syncIdentity` +8，外加测试。

### 6.3 风险分析

| 风险 | 说明 | 缓解 |
|---|---|---|
| **把不完整列表当完整**（最高危） | 一登记就参与"项目已移除"的判定，缺的项目标记会被 drop | 只接受 Host `listProjects()` 的完整响应；禁止用 `state.projects`；`unsynced` 时不登记 |
| **key 与列表错配** | 先取 key 后列表变化，会把新列表挂到旧摘要 | 与现有顺序一致（先列表/根层，后 key），并在登记前校验修订号 |
| **抢在身份同步之前放行** | 移除后 `holdIdentity` 尚未 release 就登记 → 提前放行写入 | 只在 `keyApplier.apply(具体 key)` 之后登记；`null` key 一律 unknown |
| **多窗口** | 别的窗口增删项目，本地看不到 | 健康检查给出新 key 后，`listProjects()` 会拿到当前完整列表；登记必须与 key 同源 |
| **额外请求成本** | 移除路径多一次 `listProjects()` | 只在 APPLIED 后一次，且复用已有端口（unknown 分支本来也是这条路） |
| **回归面** | `alive` 变 trusted 后标记写入恢复，等于放宽了拒写 | 先加测试：增删后立即写标记能落盘；列表缺项时仍 unknown（用不完整列表做负例） |

**本轮建议**：接受这个可用性缺口（保守方向，不丢数据），把修复作为独立任务
（"verified 生命周期"）连同上面的负例测试一起做；若产品认为"添加项目后提示停更"
不可接受，则需要立刻排期。**D2 未改任何业务链代码。**

## 7. 明确未做（不宣称）

- marks-before-snapshot 顺序：**未改**（`workspace-persistence.ts` 的 `runWrite` 顺序原样）。
- 896 KiB 上限、V1 序列化结构、`/api/save`、正文持久化：**未改**。
- TASK-1 / TASK-2 / TASK-3C 已验收模块：**未改**（§2 冻结清单）。
- TASK-4（启动发现）、TASK-7（迁移推进 / 0c 单调写）：未启动。
- R7 0c 单调写、`flushMigrationJournal`、`unclaimedBatch` 真实认领、`adoptCarry`：仍未实现
  （Suite 129 的 todo 保留）。

## 8. 遗留风险

| 级别 | 项 | 归属 |
|---|---|---|
| P1 | 项目增删 / resync 后 `verified` 失效 → 带项目身份的标记停写到下次完整连接（§6） | 待批准的独立任务 |
| P2 | 布局 `quota` 提示与标记提示共用单值 `notice`：本轮只保证同一次写入不互相覆盖，**跨来源**（例如同时有文档保存失败的 NOTICE）仍是"后写覆盖" | 未评估 |
| P2 | 配额风险本身（`marks-before-snapshot` 可能让 V1 保存失败）仍按 TASK-3C-R1 的记录保留，需产品裁决 | 产品 |
| P2 | `unavailable` 在隐私模式/禁用存储下可能每次启动后首次即提示一次 | 可接受（有去重） |

## 9. 结束状态

| 项 | 值 |
|---|---|
| 分支 | `wip/ui-f03-b4-04-01-dr01-task3d-autosave-notice` |
| 推送 | 已推送（`git push -u origin`） |
| `HEAD == origin` | 是。推送后 `git rev-parse HEAD` 与 `git rev-parse origin/wip/ui-f03-b4-04-01-dr01-task3d-autosave-notice` 输出一致；本条由最后一次**只改本节**的提交写入（不改代码、测试、§2 数值与结论） |
| 提交序列 | `c71c5af` 实施 → `e90ae3f` 证据 → `d72ac4b` 哈希补录 → 本提交（仅本节） |
| 工作区 | 干净 |
| `main` | `79b99e53ed218e06ece85c49af70d4cd2385ac3a`，未改 |
| 合并 | 未合并任何分支 |
| TASK-4 / TASK-7 | 未启动 |

---

# §10 TASK-3D-R1 补充：V1 双阶段写入的真实失败边界

> 本节由 TASK-3D-R1（分支 `wip/ui-f03-b4-04-01-dr01-task3d-r1-pointer-failure`）追加。
> **只补证据与注释**：写入顺序、`WriteOutcome` 联合、`LAST_KEY` 格式、marks-before-snapshot
> 全部未改；没有新增任何回滚。

## 10.1 `createWorkspaceStore().write()` 的真实机制

`workspace-persistence.ts:539-559` 是**两次独立 `setItem`**，共用一个 `try/catch`：

```
① setItem(storageKeyFor(workspaceKey), encoded)   // record
② setItem(LAST_KEY, { version, workspaceKey, savedAt })  // 最近工作区指针
→ return 'written'
```

没有事务、没有回滚、没有"两次都成功才算成功"的判定。因此同一个 `'quota'` /
`'unavailable'` 结果对应两种完全不同的磁盘状态：

| 失败点 | record 键 | LAST_KEY | 返回 | 启动时 `readLast()` |
|---|---|---|---|---|
| ① record | 旧字节不变 | 不变 | `quota` / `unavailable` | 读旧 record（本次布局完全没落地） |
| ② LAST_KEY | **可能已更新，且不会回滚** | 保持旧值 | `quota` / `unavailable` | 由旧指针决定：指向本工作区 → 读到**新** record；指向别的工作区 → 仍恢复那个工作区，新 record 成为孤儿 |

`readLastSnapshot()`（`:515-527`）只用指针里的 `workspaceKey` 去 `readSnapshot()`，
**不比较 `savedAt`**。所以"指针旧了但键没变"时，新 record 依然会被读到——这不是缺陷，
但它意味着"指针写入失败"和"记录写入失败"的用户后果不同，不能用同一句话概括。

## 10.2 C4 范围澄清 + 新增 C5 / C6

| 用例 | 场景 | 关键断言 |
|---|---|---|
| `T3D-C4`（改名） | **record 键**写入失败 | `setAttempts === [record]`（故障确实在第一次 setItem）；旧 record 与 `LAST_KEY` 逐字节不变；`readLast().savedAt` 仍是旧值 |
| `T3D-C5`（新增） | `LAST_KEY` 配额失败，指针原指向 **K2** | 返回 `quota`；`onOutcome` 恰好一次 `quota`；K 的 record **已更新且与旧字节不同**；`LAST_KEY` 逐字节不变；`readLast().workspaceKey === K2`（仍恢复原工作区）；有一条布局失败提示且不含"回滚/已恢复/已保存" |
| `T3D-C6`（新增） | `LAST_KEY` 配额失败，指针原指向 **K**（当前工作区） | 返回 `quota`；record 已更新；`LAST_KEY` 原始字节不变；`readLast()` 读到 **K 的新 record**（`savedAt === NOW`），证明指针里的旧 `savedAt` 不参与选择 |

三个用例都用**真实** `createWorkspaceStore()` + `createWorkspaceAutosave()`，故障通过
`MemStorage.throwQuota`（`setItem` 抛 `QuotaExceededError`）注入，没有任何模拟 store。

Suite 131：**16 / 16 pass**（原 14 项全部保留，判据未放宽；C4 只改名 + 增加
`setAttempts` 与 `readLast` 断言）。

### 关于"红测"的如实说明

C4/C5/C6 是**特征测试（characterization）**：它们描述的是当前实现已经具备的部分写入行为，
因此**在未修改的父提交上本来就通过**，本轮没有、也不应伪造"先红后绿"的历史。
它们的价值在于：一旦有人把两键顺序调换、把 record 回滚、或把指针失败吞掉，
这三条就会立刻变红（见 §10.4 的 M1–M3）。

## 10.3 生产代码：只改注释

`apps/shell/src/state/autosave-notice.ts` 的 `quota` 文案说明原本写成"旧快照**没有被破坏**
（写入失败不改旧值）"——这只对 ① 成立，对 ② 是错的。已改为显式的两行矩阵说明：

- record 写入失败 → 旧字节不变；
- `LAST_KEY` 写入失败 → record 可能已更新，指针保持旧值；
- `store.write()` 对两个键**不具备原子性**；
- 文案只能承诺"本次改动可能没保留到下次启动"，不得承诺"写入已回滚"。

用户可见字符串**一字未改**（`界面布局未能写入本地存储：…本次改动可能在下次启动时回退`）：
它描述的是用户可观察的后果（改动可能不生效），不是机制层面的回滚声明；本轮没有
为了措辞去动已验收的提示文本。运行时行为零变化（`git diff` 中该文件只有注释行）。

## 10.4 变异测试（3 个定向探针）

脚本：`run_3d_r1_mutations.py`；每个探针前独立还原 `workspace-persistence.ts`，
结束后按字节校验（`RESTORED True`，SHA 回到 `3f876ce1…c553`）。

| 探针 | 变异 | 结果 | 咬住 |
|---|---|---|---|
| M1 | 把 `LAST_KEY` 写入**提前**到 record 之前 | **BITTEN** | C4（`setAttempts` 变成 `[LAST_KEY, record]` 且 `LAST_KEY` 被改）、C5、C6 |
| M2 | 指针失败后**回滚 record**（catch 里写回旧字节/删除） | **BITTEN** | C5（"record 已更新"失败）、C6、C4（回滚写入让 `setAttempts` 多一条）、C2 |
| M3 | 忽略 `LAST_KEY` 失败并错误返回 `'written'` | **BITTEN** | C5、C6（`flush()` 不再是 `quota`） |

M2 额外咬住 C2/C4 是**副作用**（回滚本身也调用 `setItem`，改动了 `setAttempts` 与写入次数），
不把它当成"更强的判别力"——真正为目标行为设定的是 C5/C6。

## 10.5 门禁（R1）

| 检查 | 结果 |
|---|---|
| Suite 126 / 127 / 128 | 70 / 75 / 62，全绿 |
| Suite 129 | 33（32 pass + 1 todo，未改） |
| Suite 130 | 31 / 31（未改） |
| Suite 131 | **16 / 16** |
| `npm run test:p0` | **2153 / 2150 pass / 0 fail / 2 skip / 1 todo**（较 TASK-3D 的 2151 增加 2） |
| `npm run typecheck` / `typecheck:apps` / `build:shell` / `git diff --check` | 全部通过 |

## 10.6 剩余风险（本轮不修）

| 级别 | 项 | 说明 |
|---|---|---|
| P2 | record 与指针可能不一致 | ②失败后，record 已新、指针仍旧。若指针指向别的工作区，新 record 变孤儿；若指向本工作区，下次启动读到新 record 而 `savedAt` 仍是旧值（仅展示用）。**本轮只如实验证，不引入修复**——修复需要事务或"先指针后备"协议，属于存储协议变更。 |
| P2 | 用户只看到一条布局失败提示 | 提示不区分 ①/②（`WriteOutcome` 不携带失败位置）。若需要区分，必须扩展 `WriteOutcome` 或让 `write()` 返回结构化结果，属独立任务。 |
| P2 | 孤儿 record 不会被清理 | 指针长期指向别的工作区时，旧工作区的 record 会一直留着（占配额）。清理策略属 TASK-7 / TASK-9。 |
| P1 | 配额顺序（marks 先于 V1） | 仍按 TASK-3C-R1 §6.1 记录，待产品裁决。 |

## 10.7 R1 Git

| 项 | 值 |
|---|---|
| 父提交 | `aaced85a990f25b3337e395eaa38d888a89a59b3` |
| 分支 | `wip/ui-f03-b4-04-01-dr01-task3d-r1-pointer-failure` |
| 实施提交 | `29b2f15a0fb9725ba6a37c4cc18b59631fbabed5`（`test(ui-f03-b4-dr01): pin two-phase v1 write failures`） |
| 证据提交 | `492c1fcf8576bdf0bfc8364786f396da802addda`（`docs(ui-f03-b4-dr01): record task3d-r1 evidence`） |
| `main` | `79b99e53ed218e06ece85c49af70d4cd2385ac3a`，未改 |
| 结束 HEAD | 与 `origin/wip/ui-f03-b4-04-01-dr01-task3d-r1-pointer-failure` 一致（推送后两条 `git rev-parse` 输出相同）；本条由最后一次**只改本节**的提交写入 |
| 提交序列 | `29b2f15` 实施 → `492c1fc` 证据 → `0cf25ee` 哈希补录 → 本提交 |

R1 变更文件：

| 文件 | 变更 | 前 SHA-256 | 后 SHA-256 |
|---|---|---|---|
| `apps/shell/src/state/autosave-notice.ts` | 修改（+17 / −2，仅注释） | `b2a6284bf333f2417dcfa3c03a7a6ce299909bc39acdae87eec8336e9b47d0da` | `02a5d241280eebe9367e61d6c70d3c55c2fb1406d05c947e43ad187fef1bbdec` |
| `tests/suites/131-dr01-autosave-notice.test.ts` | 修改（+108 / −5，16 项） | `65e3ca5a9e70af137276228b91622d082876848c710a4a7856661041a43b7016` | `edf87a1a9a46a8e8cdeac7d60a44379968a6cff52c36a6500788e620bdd88ddc` |
| `docs/evidence/ui-f03-b4-r4-01-dr01/task3d-autosave-notice-report.md` | 修改（本节 + §4.3 标注） | `—` | `—` |

冻结文件（`unsaved-marks.ts` / `unsaved-mark-plan.ts` / `unsaved-mark-writer.ts` /
`unsaved-mark-runtime.ts` / `workspace-write-gate.ts` / `workspace-restore.ts` /
Suite 126–130）**前后 SHA 完全一致**，未发生任何改动。
