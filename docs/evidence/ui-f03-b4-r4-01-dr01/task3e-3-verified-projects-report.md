# TASK-3E-3 · Verified Projects 可信成员集合状态机

> 交付一个**独立、可确定性测试**的状态机：只回答"此刻能不能把一份 Host 快照当作可信
> 成员集合"。纯 TS、无网络、无 React、不碰存储、不删标记。
>
> 核心原则三条：**可信度不足 ≠ 项目已不存在**；**证据失效不可逆**；
> **旧请求不得修改不属于它的工作区状态**。
>
> 本轮**不接 Provider**（那是 TASK-3E-4），因此代码里没有任何调用方——接线方式见 §16。
>
> **TASK-3E-3-R1 追加 §19**：票据身份改为对象（DR01）、归属证据私有化并深冻结（DR02）、
> 已登记证据绑定完整归属并由唯一正式出口 `verifiedForWrite()` 复核作废（DR03）、
> 集合比较严格化（DR04）、新证据强制 64 位小写十六进制 + 发起时 pending 即无效（DR05）。
> §1–§18 保持 3E-3 交付时的原文，未删改。

---

## 1. Git 基线核验

| 项 | 值 |
|---|---|
| 仓库 | `xiaoyu00615/weavespace` |
| 指定基线 / 父提交 | `9ffd5fb9745d4b05c5e136e1d4fd02f6ddc013c9` |
| 本地 HEAD | 同一 SHA（`git rev-parse HEAD` 精确比对） |
| 来源分支 | `wip/ui-f03-b4-04-01-dr01-task3e-2-r1-review-closure`，远端同 SHA |
| 新分支 | `wip/ui-f03-b4-04-01-dr01-task3e-3-verified-projects` |
| 新分支是否已存在 | 本地 `rev-parse --verify` 退出码 1；远端 `ls-remote` 空 → 均不存在 |
| 创建方式 | 从指定 SHA 直接 `git switch -c`；未 amend / rebase / merge / Worktree |
| 起始工作区 / 暂存区 | 干净（`git status --porcelain` 无输出） |
| `main` | `79b99e53ed218e06ece85c49af70d4cd2385ac3a` == `origin/main`，未改 |
| HF1 / 3E-6 工程线 | 未合入、未复制其任何提交 |

工程依据：设计文档 `task3e-identity-projects-contract-design.md`（独立提交 `34998b9`，
当前分支不含该文件，用 `git show` 读取 §7–§11）。

## 2. 实际修改文件

| 文件 | 操作 | 行数 |
|---|---|---|
| `apps/shell/src/state/verified-projects.ts` | **新增** | 445 |
| `tests/suites/135-dr01-verified-projects.test.ts` | **新增** | 932 |
| `docs/evidence/ui-f03-b4-r4-01-dr01/task3e-3-verified-projects-report.md` | **新增** | 本文件 |

`git status --porcelain` 只有这两个 `??`；**没有修改任何既有文件**
（`client-api.ts` / `unsaved-mark-runtime.ts` / `workspace-load.ts` / `server.ts` 的 SHA
与基线一致，见 §14）。

选 Suite 135 而不是设计稿里预留的 132：132 已被独立 HF1 工程线占用，避免将来合入时编号冲突。

## 3. 职责与非职责

| 职责 | 非职责（明确不做） |
|---|---|
| 保存可信度状态（absent / unknown / verified） | 发 HTTP 请求（由 Client 协议层做） |
| 接收协议层已处理好的快照 | 重新实现一套 HTTP 解析器 |
| 判定快照是否具备"可信成员集合"资格 | React Provider 编排 / NOTICE 文案 |
| 管理核验票据与核验代次 | 项目资源树加载、文档打开保存 |
| 拒绝迟到 / 跨工作区的结果 | localStorage 读写 |
| 证据失效（显式 + 隐式） | 未保存标记的实际删除 |
| 向 `aliveForWrite` 提供兼容的 `VerifiedProjects \| null` | 工作区快照迁移 |

## 4. 状态转移矩阵

```
absent ──begin──▶ unknown(loading) ──settle 合法──▶ verified
   ▲                   │  ▲                          │
   │                   │  └──begin（旧证据立即作废）──┘
   │                   │
   └──（不存在回到 absent 的路径）
                       └──settle/reject 失败──▶ unknown(reason)
verified ──invalidate(reason)──▶ unknown(reason)   （不可逆）
unknown  ──begin──▶ unknown(loading)               （重新核验）
unknown  ──settle 合法──▶ verified                 （活性恢复，L1）
```

| 起点 | 事件 | 终点 | 说明 |
|---|---|---|---|
| `absent` | `beginVerification()` | `unknown/loading` | 从未核验 → 正在核验 |
| `verified` | `beginVerification()` | `unknown/loading` | **旧证据在这一刻就作废**（M8b 的守卫） |
| `unknown/loading` | `settleVerification` 合法 | `verified` | key / ids / revision 同源 |
| `unknown/loading` | `UNSUPPORTED` | `unknown/demo` | Demo 没有 Host |
| `unknown/loading` | `rejectVerification` | `unknown/<映射理由>` | 见 §7 |
| 任意 | `invalidate(r)` | `unknown(r)` | 清证据 + 摘牌，**不可逆** |
| 任意 | 已被取代的票据结算 | 状态不变 | 返回 `ignored` |

**不变量**：
1. 不存在 `verified` 但 `workspaceKey` 非法；
2. 不存在 `verified` 的 ids 来自另一份快照（同一 `snapshot` 对象里取）；
3. 任何 `unknown` 都覆盖旧 `verified`（不做"回退到上一次可信值"的缓存）；
4. 一张票据只能结算一次；被取代的票据连状态都不许碰；
5. `unknown` 绝不产生"空集合"语义。

## 5. 请求票据与失效机制

**票据** = `{ id, ownership }`。`ownership` 是发起那一刻的**按值拷贝**（含 `projectIds`
数组副本），所以之后再改客户端的数组改不到票据。

**结算四查**（顺序不可交换）：

1. `settled.has(ticket)` → `ignored/already-settled`（一次性）；
2. `ticket.id !== currentTicket` → `ignored/stale-ticket`（**一个字段都不改**）；
3. 归属漂移（§6）→ 当前票据但归属已变 → 状态落 `unknown(<drift 理由>)`；
4. 内容条件（§6.1 的 14 条）→ `verified` 或 `unknown(<理由>)`。

**失效事件**（`invalidate(reason)`）：工作区切换 / Live↔Demo / 重连 / key 变化 /
身份修订号变化 / 身份 pending / 成员变更开始 / 观察到 Host 修订信息不匹配。

失效必须同时做三件事，缺一不可：

| # | 动作 | 实现 |
|---|---|---|
| 1 | 清除旧 `verified` | `state = unknown(reason)` |
| 2 | 使旧票据失效 | `currentTicket = null`（此后任何旧票据都走第 2 查） |
| 3 | 阻止旧证据复活 | 没有"按 key 匹配就恢复"的路径；只能靠新的 `begin` + 合法快照 |

## 6. 三个计数器不是同一件事

| 计数器 | 来源 | 语义 | 用途 |
|---|---|---|---|
| **Host revision** | `WorkspaceSnapshot.revision`（`ProjectRuntime.revision()`） | Host 内部项目运行时代数（添加 / 重命名 / 移除各自 +1） | 记录在 `verified.revision`，诊断与"变化观察"用 |
| **Client keyRevision** | `createWorkspaceKeyRevision()`（`workspace-identity-sync.ts`） | **身份落定次数**（每次写入摘要 +1） | 票据归属：ABA 防护 |
| **Verification generation** | 本模块 `ticket.id` / `currentTicket` | 本模块的核验代次 | 判断结果是否已被更新请求取代 |

**禁止**：把 Host revision 与 Client keyRevision 相互比较；只用 Host revision 判有效性；
因 revision 相等忽略 key 变化；把 Host revision 当跨重启永久单调的全局时钟；
因 key 相同直接复用旧快照证据。

对应测试：G1（revision 同、key 变 → 拒）、G2（key 同、revision 变 → 新证据有效）、
G3（重连后 revision 变小 → 仍可 verified，不设永久下限）、G4（观察到 revision 变化→
只能显式作废）、F1/F2（ABA 靠代次 / 修订号，而不是字符串比较）。

### 6.1 归属漂移的判据（`ownershipDrift`）

| 变化 | 理由 |
|---|---|
| `mode` 变（Live↔Demo） | `demo` / `stale` |
| `workspaceMode` 变 | `legacy` / `workspace-changed` |
| `loadEpoch` 变 | `stale` |
| `identityRevision` 变 | `stale` |
| `workspaceKey` 变 | `workspace-changed` |
| 客户端 `projectIds` 变 | `membership-mismatch` |

## 7. Client 错误分类映射

| 输入 | 结果 | 用例 |
|---|---|---|
| `UNSUPPORTED`（Demo） | `unknown/demo` | D1 |
| 当前 `workspaceMode === 'legacy'` | `unknown/legacy` | D2 |
| `WorkspaceSnapshotError` reason `http-status`，404 | `unknown/host-unsupported` | H1 |
| `WorkspaceSnapshotError` reason `http-status`，其余 | `unknown/request-failed` | H2 |
| 网络异常 / 超时 / 任意未知抛出（含字符串、null、普通对象） | `unknown/request-failed` | H3 |
| `WorkspaceSnapshotError` reason `not-json` | `unknown/invalid-shape` | H4 |
| 其余协议层形状错误（`body-shape` / `not-applied` / `revision` / …） | `unknown/invalid-shape` | H5 |

`host-unsupported` **只**表示"这一次快照能力不可用"，不得推断 Host 一定是 Legacy，
更不得自动切换模式（`demo` 与 `legacy` 只由客户端自己的归属决定）。

任何**当前有效**核验的失败都会清除旧 `verified`（H6）；已过期请求的错误不影响新状态（E1）。

## 8. 空工作区特殊契约

Host 侧：`entries.size === 0` ⇒ `workspaceKey()` 返回 `undefined` ⇒ HTTP `null`
（`project-runtime.ts:978-980`）。因此：

| workspaceKey | projects | 状态机判定 |
|---|---|---|
| `null` | `[]` | `unknown / identity-null`（B1） |
| `null` | 非空 | `unknown / identity-null`（B2） |
| 有效摘要 | `[]` | `unknown / inconsistent-snapshot`（B3） |
| 有效摘要 | 非空合法列表 | 继续其余条件（A3） |

**关键区分**：Suite 134 的 `T3E2-T02` 允许"有效摘要 + 空列表"**通过传输层**——那是
"保留原始字段"的行为，不代表具备可信资格。状态机必须拒绝它：一旦登记成可信空集，
`partitionMarks` 会把所有项目标记扔进 `drop`（`unsaved-mark-plan.ts:256-258`），
等于把"读不清"变成"项目都删了"（J6 钉住）。

## 9. UNAVAILABLE 成员保留证据

`UNAVAILABLE` 只是"这个根暂时读不到"，项目**仍在**成员集合里：

- `idsOfSnapshot()` 只校验 `status ∈ {READY, UNAVAILABLE}`，**不按状态过滤**；
- C5：快照 `a=UNAVAILABLE, b=READY` → `verified.ids = [a, b]`；
- J2：经 `toVerifiedProjects` + `aliveForWrite` 后 `trusted.ids` 仍含 `a`；
- N2：`a` 的历史标记在 `partitionMarks` 里仍进 `eligible`，不进 `drop`。

## 10. 与 `aliveForWrite` 的兼容方式

`unsaved-mark-runtime.ts` **完全冻结**（SHA 未变）。新增的适配出口：

```ts
toVerifiedProjects(state: VerifiedState, current: CurrentWorkspaceIdentity): VerifiedProjects | null
```

六个 `null` 条件（J4 逐个验证）：`absent` / `unknown` / 非 live / 非 multi /
`identityPending` / key 不一致 / 成员集合不一致。

导出的 `VerifiedProjects` = `{ workspaceKey, ids }`，其中 `ids` 是**新数组**（K3）。

## 11. 真实标记规划与写入安全证据

全部使用**真实**模块，不复制实现：

| 用例 | 断言 |
|---|---|
| J5 | `trusted` → 两条成员标记进 `eligible`；`unknown` → 进 `deferred`，**`drop` 为 0** |
| J6 | 有效 key + 空列表被拒 → `alive = unknown` → `planMarkSet` 返回 `refused: 'alive-unknown'`，`marks`/`carry` 为空，`droppedByPolicy` 里没有任何项目标记 |
| J7 | 真实 `writeMarksIfAllowed` + 内存 `StorageLike`：`status = 'alive-unknown'`，`writes = 0`，`removes = 0`，**旧记录逐字节不变** |
| N1 | 可信集合含 a、b；a/b 标记 eligible，只有集合外项目 z 才被 `drop` |
| N2 | a 为 UNAVAILABLE 时它的标记仍 eligible |

**不夸大的边界**：这里证明的是"项目级标记在不可证时不会被当成已移除而删除"，
**不是**"unknown 禁止一切写入"。非项目级标记（`projectId: null`）在 multi 下按既有
契约进 `mismatch`（carry），与本次改动无关。

## 12. 测试红绿与变异结果

### 12.1 红态（如实记录）

本轮是**新增模块**：实现与测试一并写就，首跑 58/58 全绿——所以"先红后绿"不成立于
逐条行为。基线（模块尚不存在）上的红态是**导入失败**：

```
# Error [ERR_MODULE_NOT_FOUND]: Cannot find module …/apps/shell/src/state/verified-projects.ts
# tests 1   # pass 0   # fail 1
```

这只证明"用例依赖新模块"，**不**证明每条用例都有判别力。真正的判别力由 §12.3 的变异
给出。

### 12.2 绿态

```
# tests 58   # pass 58   # fail 0   # skipped 0   # todo 0
```

分组覆盖：A 基础状态 4 项、B 快照条件 6 项、C 成员集合 6 项、D 模式与归属 5 项、
E 异步票据 4 项、F ABA 3 项、G revision 4 项、H 错误分类 6 项、I 显式失效 3 项、
J 适配与安全 7 项、K 引用隔离 3 项、L 活性恢复 2 项、M 理由全覆盖 1 项、
N 历史项目 / UNAVAILABLE 2 项、O 类型对齐 2 项。

`M1` 断言 13 种 `unknown` 理由**全部可达**且没有多余分类——新增理由必须同步
`ALL_VERIFIED_UNKNOWN_REASONS`，否则这条测试会红。

### 12.3 变异（M1–M12 + M8b）

每次只改 `verified-projects.ts` 的一处/一组守卫，跑 Suite 135，然后按字节还原
（还原后 SHA 回到 `bc679e0c…`，复跑 58/58 全绿）。

| 探针 | 变异 | 结果 | 咬住的用例 |
|---|---|---|---|
| M1 | 忽略 `mutating` | **BITTEN** | B4、J1、M1 |
| M2 | 允许 `workspaceKey === null` 继续判定 | **BITTEN** | B1、B2、M1 |
| M3 | 接受"有效 key + 空项目集合" | **BITTEN** | B3、J6、M1 |
| M4 | 过滤 `UNAVAILABLE` 成员 | **BITTEN** | A3、C5、J2、N2 |
| M5 | 忽略快照 key 与当前 key 的匹配 | **BITTEN** | B6 |
| M6 | 忽略成员集合一致性 | **BITTEN** | C3、C4 |
| M7 | 取消票据归属检查 | **BITTEN** | E1、E2、F3、I1 |
| M8 | **settle 阶段**保留旧 verified | **SURVIVED** | —（见下） |
| M8b | **begin 阶段**不作废旧 verified（真正的守卫） | **BITTEN** | A2、M1 |
| M9 | 允许迟到失败覆盖最新成功 | **BITTEN** | E1 |
| M10 | 失效后旧票据仍可重新登记 | **BITTEN** | F3、I1 |
| M11 | 忽略客户端代次 / 身份修订号 | **BITTEN** | F1、F2、M1 |
| M12 | 仅凭 Host revision 相等复用旧证据 | **BITTEN** | B4、G1 |

**M8 为什么 SURVIVED（如实说明，不美化）**：`beginVerification()` 在发起时就把
`state` 置成 `unknown('loading')`，等 `settle` 执行时**已经没有 verified 可保留**。
所以在 settle 里加"失败时保留旧 verified"是死代码——它被上游的 begin 清除覆盖。
保护链是：`begin → 状态清除` 先于 `settle → 结果落地`。M8b 证明这条上游守卫本身
是有测试咬住的（去掉 begin 的清除后 A2 立刻红）。两个探针合起来说明：
"旧证据不会被保留"由 begin 承担，而不是由 settle 承担。

## 13. 全量工程门禁（最终字节上实际执行）

| 检查 | 结果 |
|---|---|
| Suite 135 | **58 tests / 58 pass / 0 fail / 0 skip / 0 todo** |
| Suite 134 | **30 / 30 pass / 0 fail** |
| Suite 133 | **10 / 10 pass / 0 fail** |
| `npm run test:p0` | **2251 tests / 2248 pass / 0 fail / 2 skipped / 1 todo** |
| `npm run typecheck` | 通过 |
| `npm run typecheck:apps` | 通过（shell + server） |
| `npm run build:shell` | 通过（退出码 0） |
| `git diff --check` | 通过 |

`2248 = 2190 + 58`，与基线（§16 参考值 `2190 pass`）相比正好是新增的 58 项；
skip / todo 仍为 2 / 1，没有新增。

## 14. 冻结文件 SHA 核验

| 文件 | SHA-256 | 状态 |
|---|---|---|
| `apps/shell/src/client/client-api.ts` | `cc0a11d30dff2467…e66496d1` | 未变（= 3E-2-R1 交付值） |
| `apps/shell/src/state/unsaved-mark-runtime.ts` | `1ebe6590d4e41fe9…e3e3073f3` | 未变 |
| `apps/shell/src/state/unsaved-mark-plan.ts` | 未进入 diff | 未变 |
| `apps/shell/src/state/unsaved-mark-writer.ts` | 未进入 diff | 未变 |
| `apps/shell/src/state/workspace-load.ts` | `164ed601accd353f…67055a0e` | 未变 |
| `apps/server/src/server.ts` | `71c8d6d74950ed3c…d016aa96b` | 未变（= 3E-1-R2 交付值） |
| `apps/server/src/project-runtime.ts` | 未进入 diff | 未变 |

`git diff --name-only` 为空（两个新文件是 untracked，提交后才会出现在提交里）。

## 15. 已知风险与未解决事项

| 级别 | 项 | 说明 |
|---|---|---|
| P1 | **协议无法检测未被客户端观察到的 Host 变化** | 没有 Host 实例 ID。Host 重启后 revision 可能从更小的值开始（G3 已测），客户端只能靠 key 变化 / 重连事件感知；如果连 key 都没变（同一配置重启），协议层面**看不出来**。这是当前契约的边界，不是本模块的缺陷。 |
| P1 | 状态机依赖调用方正确 `invalidate` | 工作区切换 / 模式切换 / 成员变更开始 / 身份 pending 都必须显式告知（§10 只提供能力，不接业务点）。漏一次就可能短暂沿用旧证据。3E-4 必须把这五处接上。 |
| P2 | 跨窗口窗口期仍存在 | 设计 §10 表第 3/7 行：另一个窗口刚删除项目、本窗口尚未刷新时，`trusted` 仍会 drop 该项目的标记。这是"可信集合"语义本身的边界（集合确实是旧的），只能靠更频繁的核验缩小窗口。 |
| P2 | `PROJECT_ID_RE` 是**拷贝**而非导入 | `packages/project-registry/config.ts` 未导出该正则，而修改它超出本轮允许范围。已在代码注释里标明来源与"一字不差"，将来导出后应改为导入。 |
| P2 | `isWorkspaceKey` 仍是宽松判据 | 沿用 Shell 全局谓词（16–128 位 `[0-9a-zA-Z_-]`），比 Client 的"64 位小写十六进制"宽。客户端已严格校验，状态机不重复收紧，避免与 `aliveForWrite` 出现两套判据。 |
| P3 | 未接 Provider | 本轮交付组件，运行期行为**零变化**（没有调用方）。DR01 的整体修复并未完成。 |

## 16. 下一轮（TASK-3E-4）接线接口说明

```ts
const machine = createVerifiedProjectsMachine({ ownership: () => ({
  mode: state.mode,
  workspaceMode: state.workspaceMode,
  workspaceKey: state.workspaceKey,
  loadEpoch: loadEpoch.current(),
  identityRevision: keyRevision.current(),
  identityPending: gate.identityPending(),
  projectIds: state.projects.map((p) => p.projectId),
})});

// 核验
const ticket = machine.beginVerification();
try {
  machine.settleVerification(ticket, await client.workspaceSnapshot());
} catch (error) {
  machine.rejectVerification(ticket, error);
}

// 失效点（五处）
machine.invalidate('workspace-changed'); // 切工作区 / key 变化
machine.invalidate('demo');              // 切到 Demo
machine.invalidate('identity-pending');  // 身份待同步
machine.invalidate('mutating');          // add / remove / resync 开始

// 写入门禁
const alive = aliveForWrite({
  mode: state.mode,
  workspaceMode: state.workspaceMode,
  workspaceKey: state.workspaceKey,
  projects: state.projects,
  verified: toVerifiedProjects(machine.state(), currentIdentity),
  identityPending: gate.identityPending(),
});
```

三条接线纪律：

1. `begin` 之后**必须**用同一张票据结算（成功 `settle`、失败 `reject`），
   否则状态会停在 `loading`（写入门禁永久合上——保守，但会挡住正常保存）；
2. 结算发生在 `await` 之后，**不要**在结算前读 `machine.state()` 做业务判断；
3. `invalidate` 是"事件"，不是"结果"：它可以在没有在途请求时调用。

## 17. 与设计文档的差异（以当前代码为准）

| 设计稿 | 本轮实现 | 原因 |
|---|---|---|
| `UnknownReason` 10 种（含 `not-attempted`） | 13 种（加 `loading` / `identity-pending` / `membership-mismatch` / `inconsistent-snapshot`，去掉 `not-attempted`） | 任务书 §5 的清单；`absent` 已覆盖"从未核验"，不需要 `not-attempted` |
| 用 `ReadonlySet<string>` 存 ids | 用 `readonly string[]`（导出时冻结） | 与 `VerifiedProjects.ids` 的形状一致，避免到处转 Set |
| Suite 132 | Suite 135 | 132 已被 HF1 占用 |
| `verified` 状态可被"同一 revision + 同一 key"复用（可选优化） | **未实现** | 复用会引入"拿旧证据当新证据"的路径，收益不抵风险；每次核验都重新取快照 |

## 18. Git

| 项 | 值 |
|---|---|
| 分支 | `wip/ui-f03-b4-04-01-dr01-task3e-3-verified-projects` |
| 父提交 | `9ffd5fb9745d4b05c5e136e1d4fd02f6ddc013c9` |
| 提交信息 | `feat(ui-f03-b4-dr01): add verified projects membership state machine` |
| 合并 | 无（未合并 `main`，未动 3E-2 / R1 / R2 / 3E-1 分支） |
| `main` | `79b99e5`，未改 |

> 结束状态：HEAD 与 `origin/wip/…-task3e-3-verified-projects` 一致；工作区干净；
> `main` 仍 `79b99e5`；本轮交付的是可信成员集合状态机，**不是**完整工作区恢复功能。

---

## 19. TASK-3E-3-R1 · 复审收口（DR01–DR05）

> 五项复审问题各有一条**代码事实**：DR01 票据身份是数字、DR02 归属证据可改、
> DR03 已登记证据没有完整归属、DR04 集合比较靠 Set 去重、DR05 关键守卫偏宽。
> 本轮只修这五项；§1–§18 保持 3E-3 交付时的原文。

### 19.1 基线与分支

| 项 | 值 |
|---|---|
| 指定基线 / 父提交 | `ee34bc7d15a187797b83c72bb0ef54366cdcd5df` |
| 本地 HEAD | 同一 SHA；来源分支远端同 SHA |
| 新分支 | `wip/ui-f03-b4-04-01-dr01-task3e-3-r1-review-closure`（本地 `rev-parse --verify` 退出码 1、远端空） |
| 创建方式 | 从指定 SHA 直接 `git switch -c`；未 amend / rebase / merge / Worktree |
| 起始工作区 | 干净 |
| `main` | `79b99e5` == `origin/main`，未改 |
| HF1 | 未合入 |

起始文件 SHA-256：

```
bc679e0c950c534b6afbcb88900a2fa37be0ead4219a8d8908fd1ed376c68994  apps/shell/src/state/verified-projects.ts
bd9965fbc6eee79b35ca22bbe523b0dbe6615a292d19e94e162dd7a728eeb20b  tests/suites/135-dr01-verified-projects.test.ts
f23f29104cce80bbca44ecf588f94b5377f4632886c7d325c6e22d7b0c0054a2  docs/evidence/…/task3e-3-verified-projects-report.md
```

### 19.2 DR01：票据身份从"数字编号"改为"对象身份"

**修复前（`ee34bc7`）**：

```ts
let currentTicket: number | null = null;
…
if (currentTicket !== ticket.id) return { status: 'ignored', why: 'stale-ticket' };
```

两个实例各自从 1 开始编号，**同号即同权**：A 的票据交给 B，B 会把它当成自己的当前票据。

**修复后**：

```ts
let currentTicket: VerificationTicket | null = null;
const evidenceOf = new WeakMap<VerificationTicket, TicketEvidence>();
…
const record = evidenceOf.get(ticket);
if (!record) return { status: 'ignored', why: 'stale-ticket' };   // 跨实例 / 复制票据
if (settled.has(ticket)) return { status: 'ignored', why: 'already-settled' };
if (currentTicket !== ticket) return { status: 'ignored', why: 'stale-ticket' };
```

`id` 仅用于诊断（日志 / 断言），**不参与判定**。复制票据字段得到的新对象没有私有记录，
同样无效；伪造编号无从下手（门票不是编号）。

### 19.3 DR02：归属证据由实例私有持有

| 之前 | 现在 |
|---|---|
| 票据对象携带可变归属，结算直接读 `ticket.ownership` | 结算只读 `WeakMap` 里的私有副本；票据上的 `ownership` 是**深冻结的诊断副本** |
| `Object.freeze` 只作用于最外层 | `freezeOwnership()` 同时冻结 `projectIds` 数组（只冻外层等于没冻） |

`settle()` 的签名也改成接收内部证据：

```ts
const next = decide(record.ownership, now);
```

### 19.4 DR03：已登记证据绑定完整归属 + 正式出口

**修复前**：`verified` 只存 `workspaceKey / ids / revision`，读取靠纯函数
`toVerifiedProjects(state, current)`——它拿到的是调用方给的 `current`，**无法**发现
`loadEpoch / identityRevision` 变化，也不会作废证据。

**修复后**：私有 `RegisteredEvidence` 额外绑定 `ownership`（mode / workspaceMode / key /
loadEpoch / identityRevision / projectIds 的拷贝），并提供唯一正式出口：

```ts
verifiedForWrite(): VerifiedProjects | null
```

它每次调用都读**宿主实时归属**，逐项比对；不一致就 `dropEvidence(reason)` **当场作废**
并返回 `null`。因此：

- 不存在"只回 null、证据还在"的中间态（DR03 明令禁止）；
- `K1 → K2 → K1`、`epoch 1 → 2 → 1`、成员集合变了又变回来，都无法让旧证据复活；
- 恢复写入资格的唯一路径是**新的 `begin` + 完整核验**。

`toVerifiedProjects` **已删除**。保留一个"传 state 就能换出 VerifiedProjects"的纯函数，
等于给状态机生命周期留了第二条通道；§5.5 允许保留但必须不是正式入口——直接删掉是最
彻底的满足方式。`hasVerifiedEvidence(state)` 只是只读诊断（不读宿主、不作废），
明确标注"不是写入门禁"。

### 19.5 DR04：严格集合比较

```ts
function strictSetEquals(left, right) {
  if (!left.every((id) => PROJECT_ID_RE.test(id))) return false;   // 非法 id 不修补
  if (!right.every((id) => PROJECT_ID_RE.test(id))) return false;
  const a = new Set(left); const b = new Set(right);
  if (a.size !== left.length) return false;   // 左侧重复
  if (b.size !== right.length) return false;   // 右侧重复
  if (a.size !== b.size) return false;
  for (const id of a) if (!b.has(id)) return false;
  return true;
}
```

五个必需用例（S1–S5）与"正式出口也拒绝重复"（S6）全部经**真实状态机路径**验证：

| 输入 | 期望 | 用例 |
|---|---|---|
| `[A,B]` vs `[B,A]` | 成立 | S1 |
| `[A,A]` vs `[A,B]` | 不成立 | S2 |
| `[A,B]` vs `[A,A]` | 不成立 | S3（快照侧重复在 `idsOfSnapshot` 就判 `invalid-shape`） |
| `[A,A]` vs `[A,A]` | 不成立 | S4（基线会判"相等"，见 §19.8） |
| `[A,B]` vs `[A,C]` | 不成立 | S5 |

### 19.6 DR05：关键输入守卫

| 守卫 | 之前 | 现在 |
|---|---|---|
| 新快照摘要 | `isWorkspaceKey`（16–128 位任意 `[0-9a-zA-Z_-]`） | `^[0-9a-f]{64}$`（`isSnapshotKey`） |
| V1 历史记录 | `isWorkspaceKey` | **不变**（保持冻结；T1 断言它仍然接受 16 位旧 key） |
| 发起时 pending | 只看结算时的 `now.identityPending` | 额外检查票据发起时的 `was.identityPending`：出生即无效 |
| 成员集合 | `sameIds`（Set 去重） | `strictSetEquals`（拒绝双侧重复） |

T1–T4 覆盖：16 位宽松 key、非十六进制、大写、非字符串、`null`。

### 19.7 正式可信集合读取接口（3E-4 唯一可用入口）

```ts
const alive = aliveForWrite({
  mode, workspaceMode, workspaceKey, projects, identityPending,
  verified: machine.verifiedForWrite(),   // ← 唯一入口
});
```

`verifiedForWrite()` 的判定顺序（全部为"实时"读取）：

1. 状态不是 `verified` 或证据为空 → `null`（不产生副作用）；
2. `mode !== 'live'` → 作废 `demo`；
3. `workspaceMode !== 'multi'` → 作废 `legacy`；
4. `identityPending` → 作废 `identity-pending`；
5. `loadEpoch` 变 → `stale`；`identityRevision` 变 → `stale`；
6. `workspaceKey` 变 → `workspace-changed`；
7. 成员集合不严格相等 → `membership-mismatch`；
8. 全部通过 → 返回**冻结副本** `{ workspaceKey, ids }`。

### 19.8 红态（在 `ee34bc7` 基线上真实复现）

基线没有 `verifiedForWrite()`，所以"新出口"的用例在基线上是**链接失败 / 方法不存在**，
不能算行为红态。为了拿到行为红态，用**基线模块本身**跑同一组事件序列（临时探针，跑完删除）：

| 缺陷 | 基线实际输出 | 应有行为 |
|---|---|---|
| DR01 跨实例结算 | `outcome=applied`、`B.state=verified` | `ignored`，B 保持 `loading` |
| DR02 篡改票据归属 | `outcome=applied`、`state=verified` | 篡改被拒绝 / 不影响判定 |
| DR03 epoch 变化后导出 | `non-null`（旧证据仍可导出） | `null` 且证据作废 |
| DR05 16 位宽松 key | `state=verified` | `unknown/invalid-shape` |
| DR05 发起时 pending、途中解除 | `state=verified` | `unknown/identity-pending` |
| DR04 双侧重复成员 | `state=unknown` | 基线在这条路径上**没有暴露**缺陷 |

**如实说明两点**：

1. DR04 在基线上通过公开 API 无法复现错误结果（快照侧重复被 `idsOfSnapshot` 拒掉，
   客户端侧重复被长度比较拒掉）；它是**防御性严格化**，判别力由 S4 + M18 给出，
   不是"修好了一个能观测到的 bug"。
2. 新增正式接口相关用例（J4/R1–R7/S6/O2/O3）在基线上属于**接口缺失**，不算行为红测。

### 19.9 变异（M1–M12 + M8b + M13–M20）

每次只改一处/一组守卫，跑 Suite 135，然后按字节还原（还原后 SHA 回到 `b9c0284c…`，
复跑 83/83 全绿）。

| 探针 | 变异 | 结果 | 咬住的用例 |
|---|---|---|---|
| M1 | 忽略 `mutating` | BITTEN | B4、J1、M1 |
| M2 | 允许 `workspaceKey === null` | BITTEN | B1、B2、M1 |
| M3 | 接受"有效 key + 空集合" | BITTEN | B3、J6、M1 |
| M4 | 过滤 `UNAVAILABLE` | BITTEN | A3、C5、J2、N2 |
| M5 | 忽略快照 key 匹配 | BITTEN | B6 |
| M6 | 忽略结算时成员一致性 | BITTEN | C3、C4、S5 |
| M7 | 取消当前票据检查 | BITTEN | E1、E2、F3、I1 |
| **M8** | settle 阶段保留旧 verified | **SURVIVED** | —（见下） |
| M8b | begin 阶段不作废旧 verified | BITTEN | A2、M1、P1、P3、P4、Q2 |
| M9 | 迟到失败覆盖最新成功 | BITTEN | E1、P2 |
| M10 | 失效后旧票据仍可登记 | BITTEN | F3、I1 |
| M11 | 忽略代次 / 修订号 | BITTEN | F1、F2、M1 |
| M12 | 仅凭 revision 复用旧证据 | BITTEN | B4、G1 |
| **M13** | 恢复"数字编号 + 票据自带归属" | **BITTEN** | P1、P3、P4、Q2 |
| **M14** | 只冻结外层 + 以票据归属为权威 | **BITTEN** | K2、Q1 |
| **M15** | 忽略已登记证据的 `loadEpoch` | **BITTEN** | R1、R7 |
| **M16** | 忽略已登记证据的 `identityRevision` | **BITTEN** | R2 |
| **M17** | 失效时只回 null、不清证据 | **BITTEN** | R1–R7（8 项） |
| **M18** | 恢复非严格集合比较 | **BITTEN** | S4 |
| **M19** | 恢复宽松 `workspaceKey` 判定 | **BITTEN** | T1、T2 |
| **M20** | 忽略"发起时 pending" | **BITTEN** | T3 |

**20 项 BITTEN，1 项 SURVIVED。**

**M8 为什么 SURVIVED（如实说明）**：`beginVerification()` 在发起时就把 `state` 置成
`unknown('loading')` 并清空 `registered`，等 `settle` 执行时**已经没有 verified 可保留**。
在 settle 里加"失败时保留旧 verified"是死代码，被上游的 begin 清除覆盖。M8b 证明这条
上游守卫本身有测试咬住（去掉 begin 的清除后 A2 立刻红）。两条合起来说明：
"旧证据不会被保留"由 begin 承担，不由 settle 承担。

### 19.10 门禁（最终字节上实际执行）

| 检查 | 结果 |
|---|---|
| Suite 135 | **83 tests / 83 pass / 0 fail / 0 skip / 0 todo** |
| Suite 134 | **30 / 30 pass / 0 fail** |
| Suite 133 | **10 / 10 pass / 0 fail** |
| `npm run test:p0` | **2276 tests / 2273 pass / 0 fail / 2 skipped / 1 todo** |
| `npm run typecheck` | 通过 |
| `npm run typecheck:apps` | 通过（shell + server） |
| `npm run build:shell` | 通过（退出码 0） |
| `git diff --check` | 通过 |

`2273 = 2248 + 25`（Suite 135 从 58 项增至 83 项）。skip / todo 仍为 2 / 1。

**历史异常记录（不删除）**：本轮全量门禁的**第一次**运行报告 `fail 2`（`pass 2271`），
但输出被 `tail -9` 截断、未记录用例名；随后**连续 4 次**完整运行均为
`2276 / 2273 pass / 0 fail`，逐套件（133/134/135）单独运行也全绿。既不能归因于本轮改动
（只改了未接线的模块与它自己的套件），也不能证明是既有抖动——**原样保留为一次未解释的失败**。

### 19.11 冻结文件核验

| 文件 | 状态 |
|---|---|
| `apps/shell/src/state/unsaved-mark-runtime.ts` | 未进入 diff（`aliveForWrite` 完全冻结） |
| `apps/shell/src/state/unsaved-mark-plan.ts` / `-writer.ts` / `unsaved-marks.ts` | 未进入 diff |
| `apps/shell/src/client/client-api.ts` | 未进入 diff |
| `apps/shell/src/state/workspace-load.ts` / `workspace-identity-sync.ts` / `workspace-persistence.ts` | 未进入 diff |
| `apps/server/src/*` | 未进入 diff |
| 其他测试套件（126–134） | 未进入 diff |

`git status --porcelain` 只有 `M apps/shell/src/state/verified-projects.ts` 与
`M tests/suites/135-…test.ts`。

### 19.12 3E-4 接线纪律（只能这样做）

1. **只用** `machine.verifiedForWrite()` 取可信集合；不得把 `machine.state()` 缓存下来
   当证据，也不存在别的转换函数。
2. 每次核验：`const t = begin()` → `settle(t, await client.workspaceSnapshot())`
   或 `reject(t, error)`；`begin` 与结算必须成对，否则状态停在 `loading`（门禁合上）。
3. 五类失效点必须显式 `invalidate(...)`：切工作区 / 切模式 / 重连 / 成员变更开始 /
   身份进入待同步。
4. 传票据时**不要**自己复制或序列化它——复制品没有私有记录，会被忽略。
5. `verifiedForWrite()` 有副作用（可能作废证据）：不要把它当成纯查询在渲染路径里反复调用；
   每个写入决策读一次即可，读到的 `null` 就是"这次不许写"。

### 19.13 Git

| 项 | 值 |
|---|---|
| 分支 | `wip/ui-f03-b4-04-01-dr01-task3e-3-r1-review-closure` |
| 父提交 | `ee34bc7d15a187797b83c72bb0ef54366cdcd5df` |
| 提交信息 | `fix(ui-f03-b4-dr01): bind verified evidence to ticket identity and live ownership` |
| 合并 | 无（未合并 `main`，未动 3E-3 / 3E-2-R1 / R2 / 3E-1 分支） |

> 结束状态：HEAD 与 `origin/wip/…-task3e-3-r1-review-closure` 一致；工作区干净；
> `main` 仍 `79b99e5`；DR01 整体（含 Provider 接线）**仍未完成**，本轮只收口状态机。
