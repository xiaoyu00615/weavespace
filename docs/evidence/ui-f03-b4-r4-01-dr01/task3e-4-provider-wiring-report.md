# TASK-3E-4 · Provider 可信成员集合真实业务链接线报告

> **一句话结论**：Provider 里那条"用 `loaded.projects` 登记可信集合"的旧链已经**整条删除**，
> 可信证据现在只可能来自 `GET /api/workspace/state` 的一次真实快照，经状态机裁决后由
> `verifiedForWrite()` 在**写入的同一拍**导出。五条业务链（connect / add / remove / resync /
> switchMode）各有明确的失效点与核验时机，规则集中在 `verified-projects-coordinator.ts`，
> Provider 只做转发。
>
> **本轮不做的事**：不接 3E-5 的全量并发矩阵、不改 Host、不改标记存储协议、不修
> `RISK-FS-IDENTITY-01`。DR01 整体**尚未**最终验收。

---

## 1. Git 基线与分支核验

| 项 | 值 |
|---|---|
| 指定基线（父提交） | `f523a2c0eed900c9e381430d1df47eb2a1fc1aa7` |
| 本地 HEAD | 同一 SHA（`git rev-parse HEAD` 精确一致） |
| 来源分支远端 | `wip/ui-f03-b4-04-01-dr01-task3e-int-01-hf1-integration` = 同一 SHA |
| 新分支 | `wip/ui-f03-b4-04-01-dr01-task3e-4-provider-wiring`（创建前本地 `rev-parse --verify` 退出码 1、远端 `ls-remote` 为空） |
| 创建方式 | 从指定 SHA 直接 `git switch -c`；未 amend / rebase / merge / Worktree |
| 起始工作区 | 干净（`git status --porcelain` 0 行） |
| `main` | `79b99e53ed218e06ece85c49af70d4cd2385ac3a` == `origin/main`，未改 |

---

## 2. 实际调用链盘点（实施前调查结果）

### 2.1 `verifiedProjects` 的读写点

| 位置 | 类型 | 本轮处置 |
|---|---|---|
| `DocumentActionsContext.tsx:957`（改动前） | 声明 `useRef<VerifiedProjects \| null>(null)` | **删除** |
| `DocumentActionsContext.tsx:1085`（改动前） | 唯一写入点：`verifiedProjects.current = { workspaceKey: loaded.workspaceKey, ids: loaded.projects.map(...) }` | **删除** |
| `DocumentActionsContext.tsx:1176`（改动前） | 唯一读取点：autosave 的 `marks()` 里 `verified: verifiedProjects.current` | **改为** `verificationBridge.verifiedForWrite()` |

改动后 `grep -c verifiedProjects apps/shell/src/state/DocumentActionsContext.tsx` = **0**。

### 2.2 `SET_WORKSPACE_KEY` 派发点（3 处）

| 位置 | 触发 | 对本轮的意义 |
|---|---|---|
| `DocumentActionsContext.tsx:821`（`keyApplier.setKey`） | 添加 / resync 的摘要落地 | 同时推进身份修订号 → 旧证据在 `evidenceDrift` 里判 `stale` |
| `DocumentActionsContext.tsx:1057`（`identitySync.onWorkspaceKey`） | 移除后的健康检查落地 | 同上 |
| `workspace-load.ts:172` | 连接 / 切模式时的加载 | 由 `connectWorkspace` / `switchMode` 在**入口**显式失效，不依赖这一拍 |

### 2.3 项目列表替换与成员删除点（5 处）

| 位置 | 动作 | 语义 |
|---|---|---|
| `workspace-load.ts:242` | `SET_PROJECTS`（加载成功） | 连接时的成员集合 |
| `workspace-load.ts:370` | `SET_PROJECTS`（`refreshProjectStatuses`，只刷新状态） | **成员不变** → 不影响证据（§12.2） |
| `DocumentActionsContext.tsx:863` | 添加的 `onProjects` | 成员 +1 |
| `DocumentActionsContext.tsx:908` | resync 的 `onProjects` | 成员可能变化 |
| `DocumentActionsContext.tsx:1114` | `PROJECT_REMOVED`（移除确认） | 成员 −1 |
| `DocumentActionsContext.tsx:1116` | 移除结果不明时的只读刷新 `onProjects` | 不改变业务结论 |

### 2.4 `loadEpoch` 推进点（3 处）

| 位置 | 时机 |
|---|---|
| `DocumentActionsContext.tsx:1196` | `connectWorkspace` 开始（`start()`） |
| `DocumentActionsContext.tsx:2470` | `switchMode` 的 `onLease`（`cancel()`） |
| `DocumentActionsContext.tsx:2500` | `switchMode` 提交后切到 Live（`start()`） |

### 2.5 身份同步门禁收放点

| 位置 | 方向 |
|---|---|
| `DocumentActionsContext.tsx:1110`（`onRemoved`） | `holdIdentity()`：**先于** `PROJECT_REMOVED` 合上 |
| `DocumentActionsContext.tsx:1177`（connect 成功且拿到摘要） | `releaseIdentity()` |
| `DocumentActionsContext.tsx:2494`（switch 提交） | `releaseIdentity()` |
| `workspace-identity-sync.ts:99/103/126/129`（`settleIdentitySync` / `settleWorkspaceKey`） | 统一规则：能确认身份才放行 |

### 2.6 五条业务链的真实入口与终态

| 链路 | 入口 | 终态（`AddProjectResult` / `RemoveUiResult` / `ResyncOutcome` / 连接返回值） |
|---|---|---|
| 连接 | `connectWorkspace(isCancelled)`（被 `restorer.restore()` 调用，也可由切换模式调用） | `{workspaceKey, workspaceMode} \| null` |
| 添加 | `actions.addProject.flow.confirm()` → `createProjectAdder.add()` | `applied` / `registered-unsynced` / `unknown` / `stale` / `cancelled` / `rejected` / `unsupported` / `busy` / `failed` |
| 移除 | `actions.removeProject(pid)` → `createRemoveProjectAction.remove()` | `removed` / `blocked` / `unsupported` / `unknown` / `failed` |
| resync | `actions.addProject.resync(pid?)` → `createResyncRunner()` | `{ok:true, projects}` / `{ok:false, message}` |
| 切换模式 | `actions.switchMode(mode)` → `switchModeInTransaction()` | `switched` / `blocked` / `aborted` |

### 2.7 项目重命名与状态刷新是否影响证据

| 事实 | 结论 |
|---|---|
| `renameProject`（`project-rename.ts` → `PROJECT_RENAMED`） | **只改显示名**：`projectId` 集合与 `workspaceKey` 都不变（Host 的 `workspaceKey()` 只哈希 `projectId + canonicalRoot + rootToken`），只有 Host `revision` 推进 → **不作废证据**（`evidenceDrift` 不看 Host revision），下一次核验自然替换 `revision`（Suite 136 `T3E4-F6`） |
| `refreshProjectStatuses`（READY ↔ UNAVAILABLE） | 只改可用性，成员 id 不变 → **不作废证据**；真正多出/少了成员才作废（`T3E4-F5`） |
| 普通展开目录 / 读树 | 与成员集合无关，**不触发** `workspaceSnapshot()`（§12.2 明确禁止） |

---

## 3. 生产代码改动

| 文件 | 变更 | 后 SHA-256 |
|---|---|---|
| `apps/shell/src/state/verified-projects-coordinator.ts`（新增 473 行） | 编排器 + 业务链桥接 + 三条核验资格函数 | `f8145a639f9a1e114934efe7c145355b8811bca9218458b737b6daa1f29b48ec` |
| `apps/shell/src/state/DocumentActionsContext.tsx` | `+191 / −34`：装配状态机与编排器、删旧链、五条链接线、autosave 换出口 | `94e94ab47c62ac2fcac187c38ced28d764bd4e97ff53d71cfd90c0d3c34e0731` |
| `apps/shell/src/state/add-project.ts` | `+126 / −3`：`beforeMutate` / `afterMutate` / `beforeResync` / `afterResync` 与三个同步事实 | `dd149131cfeb63ba9468999103e29efdda8e0bd4ae1fea12e2877b119c5902ef` |
| `apps/shell/src/state/remove-project.ts` | `+57 / −12`：`beforeRemove` / `afterRemove` 与身份同步事实 | `71503f37b185101ea59cf1e687283b3b2806ae6494c22da9b79cfed6b75d3d6c` |
| `tests/suites/136-dr01-verified-projects-wiring.test.ts`（新增 1173 行 / 39 项） | 见 §13 | `162eac5b3d7ae148158f315e47b4a0fc1ebd9473078b4f87ef053ee325b09202` |

**没有**修改 `verified-projects.ts`、`client-api.ts`、Host 生产代码、任何 `unsaved-mark-*`、
`workspace-*`（load / restore / identity-sync / write-gate / persistence）、以及 Suite 132–135。

### 3.1 旧链删除证据

```ts
// 改动前（DocumentActionsContext.tsx:1079-1090）
if (loaded && loaded.workspaceKey) {
  gate.releaseIdentity();
  verifiedProjects.current = {
    workspaceKey: loaded.workspaceKey,
    ids: loaded.projects.map((project) => project.projectId),
  };
  autosaveRef.current?.schedule();
}

// 改动后（connectOnce 只负责界面状态）
if (loaded && loaded.workspaceKey) gate.releaseIdentity();
return loaded ? { workspaceKey: loaded.workspaceKey, workspaceMode: loaded.workspaceMode } : null;
```

`ids` 现在**只能**来自 `parseWorkspaceSnapshot` 的同一次响应；`loaded.projects` 只用于
`SET_PROJECTS`（界面列表），不再进入任何可信度判定。

---

## 4. Provider 里的稳定状态机实例

```ts
const verifiedMachine = useMemo(() => createVerifiedProjectsMachine({ ownership }), [gate, keyRevision]);
```

- 只在 Provider 的 memo 作用域里创建**一次**：不在渲染、添加、移除、resync、autosave 里重建；
- `ownership()` 每次读**实时**值：`stateRef.current`（`dispatch` 返回即已提交）、
  `loadEpoch.current.current()`、`keyRevision.current()`、`gate.identityPending()`、
  `stateRef.current.projects` 的 id 集合；
- 不新增全局单例；组件卸载后实例不可达，其内部票据（`WeakMap`）随之被回收。

`modeRef` 与权威状态的关系没有变：`modeRef` 仍是"切换时先同步镜像、再派发"的那一份，
状态机读的是 `stateRef.current.mode`（权威）。两者在 `commit()` 的同步段里一起更新，
因此不存在"读镜像的旧模式去判证据"的窗口。

---

## 5. 核验编排器与桥接层的职责 / 接口

### 5.1 `createVerifiedProjectsCoordinator`（低层）

```ts
interface VerifiedProjectsCoordinator {
  beginOperation(kind): BusinessTicket;         // 计数 +1、序号 +1、捕获 mode+epoch
  settleOperation(ticket, {verify}): Promise<VerificationReport>;
  verifyNow(): Promise<VerificationReport>;     // 一次性票据（connect/switch 用）
  invalidate(reason): void;
  verifiedForWrite(): VerifiedProjects | null;  // 唯一出口（转调状态机）
  state(): VerifiedState;
  pendingOperations(): number;
}
```

职责：资格判定、单次快照、成功与异常都结算、迟到/被取代结果的丢弃、成功后的重新排程。
**不做**：fetch、HTTP 解析、持有成员集合、改 key / 列表、重试、碰存储、改 Host 结果。

### 5.2 `createWorkspaceVerificationBridge`（链路策略，Provider 只调这里）

```ts
beginConnect() / settleConnect(ticket, connected)
beforeAdd() / afterAdd(report)
beforeResync() / afterResync(report)
beforeRemove(pid) / afterRemove(report)
onModeLease() / afterModeSwitch(mode, status)
verifiedForWrite() / invalidate(reason) / state() / pendingOperations()
```

三条纯函数承载结果矩阵，供测试与实现共用：

| 函数 | 返回 true 的条件 |
|---|---|
| `shouldVerifyAfterAdd` | `applied` 且 `projectsSynced && rootSynced && identitySynced`；或 `cancelled` / `rejected`（零变更恢复活性） |
| `shouldVerifyAfterResync` | `ok === true` 且 `projectsSynced && rootsSynced && identitySynced` |
| `shouldVerifyAfterRemove` | `removed` 且 `identitySynced`；或 `failed` / `unsupported`（零变更） |

---

## 6. 业务归属 vs 状态机票据

| 层 | 载体 | 判据 | 失败后果 |
|---|---|---|---|
| 业务操作 | `BusinessTicket{mode, epoch, id}` | `mode` 与 `epoch` 未变（**不比 key**：合法操作自己会改摘要），且没有更晚的操作已结算 | 结果丢弃，不 invalidate、不核验 |
| 状态机票据 | `VerificationTicket`（对象身份 + 私有归属副本） | 是当前票据、未结算过、`mode/workspaceMode/loadEpoch/identityRevision/workspaceKey/projectIds` 全部未漂移 | 结算返回 `ignored`，**一个字段都不改** |

两层缺一不可：状态机票据只保证"这个请求还属于发起它的那一刻"，它**不**知道那个时刻的
业务是否已经被取代；业务票据反之亦然。

---

## 7. 五条业务链的接线时序

### 7.1 `connectWorkspace`

```
loadEpoch.start()                        ← 代次推进（票据在它**之后**领取，否则一领就过期）
beginConnect()                           ← 业务票据
invalidate('stale') + treeLoader.invalidateAll()
workspaceIdentity()（Host 探测）→ 取消检查 → SET_MODE live
loadWorkspace(...)  ← 项目列表 / 根层 / SET_WORKSPACE_KEY（界面状态）
取消检查 → gate.releaseIdentity()
finally: settleConnect(op, connected)    ← connected 非 null 且 multi 才核验（不 await）
       成功 → verifiedForWrite() 可导出 → schedule()
```

### 7.2 添加

```
flow.confirm() → bootstrap()（只读，不失效）
  → beforeMutate()  ← 紧贴 startPick 之前：beginOperation('add') + invalidate('mutating')
  → startPick / 轮询 queryPick
  → APPLIED → listProjects → onProjects → loadRoot → workspaceKey → onWorkspaceKey
  → afterMutate({result, projectsSynced, rootSynced, identitySynced})
  → settleOperation(verify = 结果矩阵)
```

### 7.3 移除

```
guard → localBlockers（零提交，直接返回，不失效）
  → beforeRemove(pid)  ← 紧贴 removeProject 之前：beginOperation('remove') + invalidate('mutating')
  → removeProject(opId) → APPLIED
  → onRemoved: gate.holdIdentity() → treeLoader.invalidateProject → PROJECT_REMOVED
  → syncIdentity(epoch) → settleIdentitySync（updated/unchanged 才放开）
  → afterRemove({result, identitySynced})
  → settleOperation(verify = removed && identitySynced)
```

### 7.4 resync

```
identity() 检查 live
  → beforeResync()  ← 开始实际读取之前：beginOperation('resync') + invalidate('mutating')
  → listProjects → onProjects → 补缺失根层 → workspaceKey → onWorkspaceKey
  → afterResync({result, projectsSynced, rootsSynced, identitySynced})
  → settleOperation(verify = ok && 三项事实)
```

### 7.5 switchMode

```
switchModeInTransaction:
  blocked（前置不满足）→ 不动任何证据、不核验
  onLease → loadEpoch.cancel() + treeLoader.invalidateAll() + onModeLease()（invalidate 'stale'）
  commit  → SET_MODE；live 时 loadEpoch.start() + loadWorkspace
  终态   → afterModeSwitch(mode, status)
            demo + switched → invalidate('demo')（零请求）
            live + switched → verifyNow()
            aborted         → verifyNow()（旧证据已作废，只能靠新核验恢复）
```

---

## 8. 并发与迟到完成

| 场景 | 规则 | 用例 |
|---|---|---|
| 两项成员操作重叠 | 在途计数 > 0 时**先结束的不核验**，让最后一个结束的操作核验 | `T3E4-G3` |
| 更早的操作迟到结束 | 序号已被更晚的结算超过 → `superseded`，**彻底沉默**（不 invalidate、不核验） | `T3E4-G1`（代次变了）、§8 的序号规则 |
| 旧快照成功迟到 | 状态机票据已被新票据取代 → `ignored`，新证据原样保留 | `T3E4-G2` |
| 旧快照失败迟到 | 同上（失败也不能给新工作区定性） | `T3E4-G6` |
| 同一操作的多个等待者 | `createRemoveProjectAction` 的 `inflight` 复用同一次提交 → 只领一次票、只核验一次 | `T3E4-G4` |
| 核验并发 | 两个 `beginVerification()` 允许重叠：后发者让先发者的票据失效（状态机原有语义，不另造队列） | `G2` / `G6` |
| 票据泄漏防线 | 桥接层在领新票前会先把漏结算的旧票收掉（`replace`），避免计数永久 +1 | 代码路径 |

**不允许的写法**（本轮明确避免）：旧业务结束时无条件 `invalidate`、无条件开新核验、
或让旧业务的 `finally` 覆盖新工作区的可信状态。`settleOperation` 对"不是当前票据/被取代"
的路径**不改任何状态**。

---

## 9. 关键失效点清单

| 事件 | 触发位置 | 方式 |
|---|---|---|
| 连接开始（含重连） | `connectWorkspace` | `invalidate('stale')` |
| 添加的真实 pick 请求之前 | `add-project.ts:322` → `beforeAdd` | `invalidate('mutating')` |
| 移除的真实 remove 请求之前 | `remove-project.ts:231` → `beforeRemove` | `invalidate('mutating')` |
| resync 开始实际读取之前 | `add-project.ts:492` → `beforeResync` | `invalidate('mutating')` |
| 模式切换租约到手 | `mode-switch.ts` 的 `onLease`（Provider 注入）→ `onModeLease` | `invalidate('stale')` |
| 切到 Demo | `afterModeSwitch('demo','switched')` | `invalidate('demo')` |
| 工作区摘要变化 | `SET_WORKSPACE_KEY`（三处） | **不新增监听**：`evidenceDrift` 的 `workspaceKey` / `identityRevision` 复核 + `verifiedForWrite()` 当场作废 |
| 身份进入待同步 | `gate.holdIdentity()` | `identityPending` 进 `evidenceDrift` |
| 成员集合变化 | `SET_PROJECTS` / `PROJECT_REMOVED` | `strictSetEquals(now.projectIds, evidence.projectIds)` |
| 代次推进 | `loadEpoch.start()/cancel()` | `loadEpoch` 比对 |

`verifiedForWrite()` 的实时复核是**最后一道**保护：上面任何一条漏掉的失效事件，都会在
下一次写入决策时被发现并当场作废（不是"返回 null 但证据还留着"）。

---

## 10. 模式切换中止与失败活性

- **租约阶段**就作废（`onModeLease`），不等最终提交；
- **中止**（`aborted`）：旧证据已经被清掉，**不恢复**；随后调用一次 `verifyNow()`——
  它自己领一张一次性票据、读当前归属；模式没变、代次是当前代，于是这次核验是对
  *原工作区* 的一次**新**核验（`T3E4-E4`）；
- **blocked**（前置检查未过，租约都没建立）：`afterModeSwitch` 直接返回 `null`，
  不发请求、不作废（那时什么都没发生）；
- **切到 Demo**：`invalidate('demo')`，零请求（`T3E4-E2`）；
- **核验失败不改变切换结果**：`afterModeSwitch` 的返回值被 `void` 掉，`switchMode`
  的 `outcome` 与提示文案完全由事务本身决定；
- **ABA**：`Live K1 → Demo → Live K1` 之后 `verifyNow()` 之前，`verifiedForWrite()` 为
  `null`（`T3E4-E5`），只有新快照能恢复。

---

## 11. 自动保存的实际接线

```ts
marks: () => {
  writeNotice.beginWrite();
  const current = stateRef.current;
  const report = writeMarksIfAllowed(
    { mode: current.mode, workspaceKey: current.workspaceKey, workspaceMode: current.workspaceMode, tabs: current.tabs },
    markPort,
    {
      storage,
      alive: aliveForWrite({
        mode: current.mode,
        workspaceMode: current.workspaceMode,
        workspaceKey: current.workspaceKey,
        projects: current.projects,
        verified: verificationBridge.verifiedForWrite(),   // ← 唯一入口，同一拍读取
        identityPending: gate.identityPending(),
      }),
    },
  );
  ...
}
```

- 读取出口与写入决策在**同一个同步片段**里（`marks()` 内部），中间没有 await；
- 不缓存 `verified`，不复用 `machine.state()`，不从 `state.projects` 构造；
- `null` 原样交给 `aliveForWrite`（它自己判 `unknown`），**不**改写成空集合；
- 没有 `if (!verified) return` 这类入口级拦截：V1 布局仍按原路序列化（`T3E4-F4`）。

---

## 12. 真实标记保护证据

| 用例 | 构造 | 断言 |
|---|---|---|
| `T3E4-F1` | 成员 `project-a(READY)` + `project-b(UNAVAILABLE)`，真实核验 | `alive.kind === 'trusted'` 且 `ids` **包含** UNAVAILABLE 成员 |
| `T3E4-F2` | 真实 `MemStorage` + 种入两条项目级标记（经 `writeMarksForAutosave`），不可证状态交给真实 writer | `status === 'alive-unknown'`；`writes` / `removes` 均 0；记录、`MARKS_LAST_KEY`、`MARKS_MOVING_KEY` **逐字节不变** |
| `T3E4-F3` | 同上，但证据是"快照请求失败"造成的 | 同上（失败路径同样零副作用） |
| `T3E4-F5` | 成员状态 READY→UNAVAILABLE（id 不变） | 证据仍有效；真的多出成员时才作废 |
| `T3E4-F6` | 只改显示名（Host revision +1） | 证据仍有效；下一次核验带新的 revision |

---

## 13. 测试：红绿与变异

### 13.1 红态（如实标注）

Suite 136 依赖本轮新增的 `verified-projects-coordinator.ts` 与四个新回调。在基线
（`f523a2c` 的四个文件字节）上运行：

```
# Error [ERR_MODULE_NOT_FOUND]: Cannot find module '…/verified-projects-coordinator.ts'
not ok 1 - tests\suites\136-dr01-verified-projects-wiring.test.ts
# tests 1  # pass 0  # fail 1
```

这是**模块/接口缺失的红**，不是逐条行为红测。行为红态由 §13.3 的变异给出（每个变异都
对应一条真实的判据）。

### 13.2 绿态

```
# Suite 136: tests 39 / pass 39 / fail 0 / cancelled 0 / skipped 0 / todo 0
```

分组覆盖（39 项）：

| 组 | 项数 | 覆盖 |
|---|---|---|
| A 连接 | 5 | 成功取证 / 旧链不能伪造 / 快照失败不改连接结论 / Legacy 零请求 / 取消零请求 |
| B 添加 | 6 | 请求前失效 / 成功链核验 / registered-unsynced / unknown / 取消恢复 / **摘要失败但 applied 不误登记** |
| C 移除 | 5 | 请求前失效（本地阻断不失效）/ 确认后核验 / unknown 不伪造 / 单飞一次核验 / 身份 pending |
| D resync | 5 | 成功恢复 / 列表失败 / 根层部分失败 / **摘要异常但 ok:true** / 迟到结果 |
| E 模式切换 | 5 | 租约失效 / Demo 零请求 / Live 核验 / 中止后可新核验 / ABA 不复活 |
| F 写入链 | 6 | verified→trusted / unknown→零写入 / 失败后字节不变 / V1 不被扩大拦截 / 状态刷新 / 重命名 |
| G 归属并发 | 6 | 旧业务迟到 / 旧快照成功与失败 / 两项重叠 / 重复等待者 / 失效无回退 |
| S 结构辅助 | 1 | Provider 源码里旧链为 0、autosave 走正式出口 |

S 组只是**辅助**证据（`readFileSync` + 字符串断言）；运行期归属由 A–G 驱动真实模块证明。

### 13.3 变异（M1–M10，全部 BITTEN，无 SURVIVED）

每次只改一处 → 跑 Suite 136 → 按字节还原（四个文件 SHA 回到 §3 的值，脚本末尾自检
`final bytes restored: true`）。

| 探针 | 变异 | 结果 | 咬住的用例 |
|---|---|---|---|
| M1 | 恢复 `loaded.projects` 可信登记（Provider 重新出现旧 ref） | **BITTEN** | `S1`（结构断言；运行期无法加载 `.tsx`，如实说明） |
| M2 | 添加：`startPick` 前不失效 | **BITTEN** | `B1` 等 5 项 |
| M3 | 移除：真实 remove 前不失效 | **BITTEN** | `C1` 等 5 项 |
| M4 | resync 失败后仍核验 | **BITTEN** | `D2`、`D3`、`D4` |
| M5 | 模式租约阶段不失效 | **BITTEN** | `E1`、`E4` |
| M6 | 忽略业务操作归属 | **BITTEN** | `G1` |
| M7 | 成员变更在途仍核验 | **BITTEN** | `G3` |
| M8 | 摘要未成功仍按成功链核验（去掉 `identitySynced`） | **BITTEN** | `B6` |
| M9 | autosave 绕过正式出口（自己用当前列表拼 verified） | **BITTEN** | `S1`（同上，结构断言） |
| M10 | 核验成功后不重新排程 | **BITTEN** | `A1` |

M1 / M9 的判别力来自结构断言而非运行期（`.tsx` 无法被 `node:test` 加载），这一点在
报告里明说，不包装成"运行期证明"。它们的**行为**后果由 `A2`（没有快照就没有 trusted）
与 `F2/F3`（unknown 时零写入）从另一侧钉住。

> 变异过程中发现并修复了一处**测试自身**的缺陷：最初的 G1/G3/A4/A5 先 `await` 结算再断言
> "没有发请求"，于是多余的请求会让用例挂住（node 报 `cancelled` 而不是 `fail`）。
> 现在统一改为**先断言请求数、再等结算**，M6/M7 才成为干净的 `fail 1`。

---

## 14. 全量门禁

### 14.1 结果（最终字节上实际执行）

| 检查 | 结果 |
|---|---|
| Suite 136 | 39 / 39 / 0 fail / 0 cancelled |
| Suite 132 / 133 / 134 / 135 | 23 / 10 / 39 / 83，全 0 fail |
| Suite 54（添加 HTTP 层） | 54 / 54 |
| Suite 57 / 60 / 61（移除编排 / 单飞 / 身份交错） | 16 / 9 / 8 |
| Suite 62 / 68（并发 / 身份交错 E-01） | 7 / 2 |
| Suite 32 / 33（持久化契约 / 恢复工作流） | 17 / 21 |
| `npm run test:p0`（3 次） | **2347 tests / 2344 pass / 0 fail / 0 cancelled / 2 skipped / 1 todo**（三次一致） |
| `npm run typecheck` / `typecheck:apps` / `build:shell` / `git diff --check` | 全部 `exit=0` |

`2344 = 2305 + 39`；既有 `skip 2 / todo 1` 未增加。

### 14.2 完整日志位置

```
D:\Workspace\projects\weavespace\docs\evidence\ui-f03-b4-r4-01-dr01\logs-task3e4\
  manifest.md                 环境（node v22.22.2 / npm 10.9.7）、命令、退出码、runId、
                              每份日志的字节数与 SHA-256
  p0-run1..3.log              三次全量运行的**完整 stdout + stderr**（各约 529 KB）
  suite-136.log 等 14 份       每个套件的完整输出
  typecheck*.log / build-shell.log / diff-check.log
```

`.gitignore:27` 忽略 `*.log`，因此完整日志保留在开发机（路径与逐份 SHA-256 见 `manifest.md`）；
仓库里提交的是清单。**没有**只保留 `tail -9`：所有统计都从完整日志 `grep` 得出。

### 14.3 `RISK-FS-IDENTITY-01`（Suite 89 `P2-01t`）追踪

| 项 | 本轮记录 |
|---|---|
| 观察 | 三次全量运行**均未出现**该失败（`fail 0 / cancelled 0`），单套件也未跑该用例 |
| 是否与本轮接线有关 | 无证据表明相关：本轮 diff 不触碰 `packages/storage`、`tests/suites/89-*`、`apps/server/*`，且 Suite 89 不引用 `client-api` / 任何本轮模块 |
| 结论 | **未复现**。风险保持打开：Provider 仍用 `dev:ino` 判身份，NTFS 文件记录复用时仍可能误判。不修、不降断言、不加 skip |
| 3E-INT-01 的 `fail 2` | 仍为"历史失败未定位"，本轮未复现，不与本风险合并 |

---

## 15. 冻结文件核验（逐项 sha256）

| 文件 | SHA-256 | 状态 |
|---|---|---|
| `apps/shell/src/state/verified-projects.ts` | `b9c0284c3283566da64120f4733bda6bae4e9cdf6dca34d2669362552a4fda37` | 未变（= 3E-3-R1） |
| `apps/shell/src/client/client-api.ts` | `f3512618c50cccc41ba48e735e1918190547e9d8a31ca2b534ff57e2a4170f45` | 未变（= INT-01） |
| `apps/server/src/server.ts` | `71c8d6d74950ed3c6df4f2994e799911b92eb6007398e6fb9dfc3a8d016aa96b` | 未变 |
| `apps/server/src/project-runtime.ts` | `3f7025122d016c29d06f723f82d6a5978b249ace5e2543f89d7d1bb1624ac93d` | 未变 |
| `apps/shell/src/state/workspace-identity-sync.ts` | `f6d9343e552a1d3675cc473edbc5cafc4ab08727e621ce92ea90d3b0c74a2d18` | 未变 |
| `apps/shell/src/state/workspace-write-gate.ts` | `317523cf7b8491100baa27fe4abe390071a91a61fcad4885bcd38439bb766891` | 未变 |
| `apps/shell/src/state/workspace-persistence.ts` | `3f876ce171ef89f51f5cdd5f648ff3314bc9db0157856d8668bee2c9f5c0c553` | 未变 |
| `apps/shell/src/state/workspace-restore.ts` | `a6254b4c00e3e0908435f9a699d5b0b933f210ba9fbe02df42b31949371cfca3` | 未变 |
| `apps/shell/src/state/unsaved-mark-runtime.ts` | `1ebe6590d4e41fe95f7ddb7946722f038a1eec17c82fe6efb1fe728e3e3073f3` | 未变 |
| `apps/shell/src/state/unsaved-mark-plan.ts` | `b3d9b300d68900f14cd26b7670168d6aaeea7ac53913c79bd777c1289b7cf9e6` | 未变 |
| `apps/shell/src/state/unsaved-mark-writer.ts` | `4cefe3ded4539a5e6ae053e636176dacb44ea9ad776b3459390681a9ed92cfe3` | 未变 |
| `apps/shell/src/state/unsaved-marks.ts` | `c965f42f28912a74e2e6ae52b4a2ee3b659819490fdcf4650f3b32be15cbd515` | 未变 |
| Suite 132 / 133 / 134 / 135 | `82155215…` / `f126d673…` / `90899784…` / `8c697e7c…` | 未变 |

`git status --porcelain` 只有 4 个生产/测试文件 + 2 个新文件 + 证据目录。

---

## 16. 已知风险与 3E-5 的验证接口

### 16.1 已知风险（本轮**未**解决）

1. **`RISK-FS-IDENTITY-01`**（Suite 89 `P2-01t`）：Windows 文件身份复用窗口，未复现、未修。
2. **未观测到的 Host 变化无法检测**：协议没有 Host 实例 ID；另一个窗口改了成员集合而本窗口
   既没连接也没 resync 时，本窗口的证据仍是"它离开时的那份"。`verifiedForWrite()` 只能
   比对**本窗口**的归属（key / 代次 / 修订号 / 本地成员表）。
3. **重命名只改显示名**：不作废证据是有意的（成员集合未变），但也意味着 `T3E4-F6` 里那份
   证据的 `revision` 会落后于 Host，直到下一次核验。对标记归属没有影响。
4. **连接时的核验是旁路**：不 await，恢复流程不会因它变慢；代价是"连接刚返回的这一瞬间"
   `verifiedForWrite()` 可能还是 `null`（标记写入顺延到下一次 autosave）。
5. **`add` 的 `identitySynced` 只要求摘要非空**：`workspaceKey()` 返回一个形状合法的旧值
   （极窄窗口）仍会被当作"同步完成"；随后的成员集合比对会兜住这种情况（`membership-mismatch`）。
6. **`settleOperation` 的"最后一个操作核验"策略**：两个操作重叠时，若后者是零变更且
   `verify=false`，则没人核验，证据保持 `unknown` 直到下一次显式 resync/连接（保守方向）。

### 16.2 交给 TASK-3E-5 的接口

- **唯一证据出口**：`machine.verifiedForWrite()`（经 `bridge.verifiedForWrite()`）；
  不要缓存、不要跨 await 持有；
- **业务链钩子已就位**：`beforeAdd/afterAdd`、`beforeRemove/afterRemove`、
  `beforeResync/afterResync`、`beginConnect/settleConnect`、`onModeLease/afterModeSwitch`；
  3E-5 只需扩展**测试矩阵**，不需要再改接线；
- **诊断**：`bridge.state()`（含 `kind` / `reason`）、`bridge.pendingOperations()`；
- **未暴露**：3E-5 若需要"最近一次核验的 report"，可加一个只读 `lastReport()`，本轮不加。

---

## 17. Git

| 项 | 值 |
|---|---|
| 分支 | `wip/ui-f03-b4-04-01-dr01-task3e-4-provider-wiring` |
| 父提交 | `f523a2c0eed900c9e381430d1df47eb2a1fc1aa7` |
| 提交信息 | `feat(ui-f03-b4-dr01): wire verified projects into provider lifecycle` |
| 合并 | 无（未合并 `main`，未动 INT-01 / 3E-3-R1 / HF1 等来源分支） |
| `main` | 仍 `79b99e5`，未改 |
| 工作区 | 干净（提交后 `git status --porcelain` 0 行） |

> 结束状态：HEAD == `origin/wip/…-task3e-4-provider-wiring`；
> 未启动 TASK-3E-5；未扩大 UI 范围；未修 Suite 89 的独立文件身份问题；
> **不**宣称 DR01 整体已最终验收。
