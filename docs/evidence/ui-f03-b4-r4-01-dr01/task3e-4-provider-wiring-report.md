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

---

# 18. R1 复审修复（TASK-3E-4-R1 · Provider 业务归属及核验生命周期收口）

> 本轮只做**接线复审修复**。状态机（`verified-projects.ts`）、Client 协议
> （`client-api.ts`）、Host 生产代码、模式切换事务、reducer、标记存储全部保持冻结，
> 逐字节未改（见 §18.13）。**未**启动 TASK-3E-5，**不**宣称 DR01 已整体最终验收。

## 18.1 Git 基线核验

| 项 | 期望 | 实测 |
|---|---|---|
| 本地 HEAD | `e66259bc0b82ffa9767d26a3248cf3ea9b69e659` | `e66259bc…` ✓ |
| 来源分支远端 SHA | 同上 | `origin/wip/ui-f03-b4-04-01-dr01-task3e-4-provider-wiring` = `e66259bc…` ✓ |
| 新分支（本地） | 不存在 | `git rev-parse --verify` → `fatal: Needed a single revision` ✓ |
| 新分支（远端） | 不存在 | 同上 ✓ |
| 工作区 / 暂存区 | 干净 | `git status --porcelain` 0 行 ✓ |
| `main` == `origin/main` | `79b99e53…` | 两侧均为 `79b99e5` ✓ |

从 `e66259b` 直接创建 `wip/ui-f03-b4-04-01-dr01-task3e-4-r1-review-closure`；
未使用 amend / rebase / merge / worktree，未修改来源分支。

## 18.2 DR01–DR06 的真实代码事实（修复前）

按任务书要求先读真实代码复核，不按描述机械修改。修复前的缺陷都是**可指到行**的：

| # | 缺陷 | 修复前的真实机制 | 后果 |
|---|---|---|---|
| DR01 | 连接自身的 Demo→Live 被判过期 | `beginConnect()` 在 `connectWorkspace` 里领票时模式还是 `demo`；`connectOnce` 在 `workspaceIdentity()` 成功之后**合法地**写 `modeRef='live'` 并 `SET_MODE`；结算时 `ticketCurrent()` 只比 `now.mode === ticket.mode` → `'live' !== 'demo'` | Demo 发起的连接**永远**核验不到，`verifiedForWrite()` 一直是 `null`，标记通道永久 `unknown` |
| DR02 | 单一 `resyncTicket` 槽位 | 桥接层 `let resyncTicket: BusinessTicket \| null`；`beforeResync()` 先 `replace(resyncTicket)`（用 `verify:false` 结算旧的），再写入新票；`afterResync()` 读**当前槽位** | 两条并发 resync 互相消费票据：先完成者拿后完成者的票结算，后完成者拿不到票（`no-operation`）。`addTicket` 同构 |
| DR03 | 全局 `pending` / `settled` | `pending` 是单计数器，不看代次；`settled` 是序号上界，`if (ticket.id < previous) return SKIP('superseded')` | ① 旧代次在途操作阻塞当前代次核验；② 「A 先开始、B 后开始、B 先结束」时，最后真正收敛的 A 被 `superseded` 机械拒绝 → 整批永远建立不了证据 |
| DR04 | `verifyNow()` 绕过在途限制；模式切换不看加载结果 | `verifyNow` 只查 `eligibility()`，不查 `pending`；`switchMode.commit()` 里 `await loadWorkspace(...)` 的返回值被丢弃，`afterModeSwitch(mode, outcome.status)` 只凭 `status === 'switched'`；票据根本不存在（`onModeLease()` 只 `invalidate`，事后重新捕获当前归属） | 有业务在途时仍能提前建立证据；加载失败 / 被取消时照样发快照；旧模式事务迟到完成可以借"当前归属"取得资格 |
| DR05 | 根层结果被丢弃 | `add-project.ts` 的 `await host.loadRoot(...)` 之后无条件 `facts.rootSynced = true`；Provider 的 `loadRoot: async (id) => { await treeLoader.load(...) }` 把 `TreeLoadOutcome` 吞掉 | `rejected` / `failed` / `changed` / `stale` 全被记成"根层已同步"，于是 `applied + 三事实齐备` 判定被伪造 |
| DR06 | 只在写入时惰性发现失效；无生命周期清理 | 证据只在 `beforeAdd/beforeRemove/beforeResync` 与 `onModeLease` 失效（都是"业务开始"时刻），成员集合 / 摘要 / 模式的**落地**不触发任何复核；`成员 A→B→A`（中间不写）在读取时看起来完全一致 | ABA 无法被发现；重命名的 Host 结构修订变化被忽略；Provider 卸载后旧快照仍可登记证据、仍会为已死的 autosave 排程 |

补充事实（用于 DR05 的完整联合类型核对）：`TreeLoadOutcome` 共 8 个取值 ——
`applied` / `changed` / `rejected` / `failed` / `stale` / `skipped-mode` /
`skipped-inflight` / `skipped-no-cursor`。只有 `applied` 表示这一层真的写进了层表；
`void` 是既有兼容端口（旧调用方不返回结果）。

## 18.3 修复前行为红测（方法说明，含一处必须如实交代的偏差）

**如实交代**：本轮的实现顺序是「读真实代码 → 改实现 → 补测试 → 用变异探针复刻修复前
判定取得红证据」，**没有**严格做到"先写红测再改实现"。原因有二：

1. DR02 / DR04 / DR05 的修复必然改变**接口签名**（票据要交还给调用方、
   `afterModeSwitch` 要收下真实加载结果、`loadRoot` 要返回 `TreeLoadOutcome`），
   新用例在旧签名下**无法编译**，写不出可运行的"接口缺失红测"；
2. 旧实现的桥接层没有"票据"这个概念（只有槽位），红测无处安放。

因此红证据由**逐字复刻原缺陷的变异探针**提供（复刻的就是修复前那几行判定），
每个探针都在本轮的最终测试集上跑出 `not ok`：

| 探针 | 复刻的修复前判定 | 红证据（目标用例） |
|---|---|---|
| M11 | `const wantMode = ticket.mode;`（连接按发起时模式比较） | `not ok - T3E4-H1 真实 Demo 初始状态发起连接…可以核验一次` |
| M12 | `beginResync` 改用单一 `sharedResync` 槽位，`afterResync` 读槽位而非入参 | `not ok - T3E4-I1 两条真实 createResyncRunner 并发：各持各票，不串报告` |
| M14 | `if (ticket.id < lastSettledId) return SKIP('not-current')` | `not ok - T3E4-J2 …B 先结束：不因启动序号丢掉 A` |
| M17 | `if (!load.committed) {`（忽略 `loaded` / `cancelled` / `epoch`） | `not ok - T3E4-K2 Demo→Live 列表读取失败…不发快照` |
| M18 | `terminal: { mode: 'live', epoch: host.ownership().epoch }` | `not ok - T3E4-K10 旧模式事务迟到完成…` |
| M19 | `facts.rootSynced = true;`（不读 `TreeLoadOutcome`） | `not ok - T3E4-L1 根层返回 failed（不抛异常）…` |

M13 / M15 / M16 / M20 / M21 同样是"修复前形态"的复刻（旧代次污染、忽略未知结果、
`verifyNow` 旁路、无同步失效、布局排程被取消），也全部 BITTEN，见 §18.11。

## 18.4 业务票据独立持有方案（DR02）

**权威 = 对象身份 + 实例私有记录**，比较数字编号被明确禁止。

```ts
export interface BusinessTicket { readonly id: number; readonly kind: OperationKind;
  readonly mode: 'live' | 'demo'; readonly epoch: number; }   // id 只用于诊断
const records = new WeakMap<BusinessTicket, TicketRecord>();  // 私有权威
const active  = new Set<BusinessTicket>();                    // 在途（按对象身份）
```

`settleOperation(ticket, …)` 的第一步是 `records.get(ticket)`：查不到 → `unknown-ticket`。
因此跨实例、`{...ticket}` 复制、伪造字段都拿不到结算资格（`T3E4-I2` / `T3E4-I3`）。

**票据由该次操作的局部作用域持有**，桥接层不再有任何"当前票据"槽位：

| 链 | 领票位置 | 持票者 | 结算位置 |
|---|---|---|---|
| add | `add()` 内 `operation = host.beforeMutate?.()` | `add()` 的局部变量 | `finally` 里 `host.afterMutate?.(operation, report)` |
| remove | `runRemove()` 内 `const handle = host.beforeRemove?.(pid)` | `runRemove` → `createRemoveProjectAction.run` 的闭包 `mine` | 整笔操作（含身份同步）`finally` |
| resync | `resync()` 内 `const operation = host.beforeResync?.()` | `resync()` 的局部变量 | `finally` |
| connect | `connectWorkspace()` 内 `const op = …beginConnect()` | `connectWorkspace` 的局部变量 | `finally` 里的 `settleConnect(op, …)` |
| switch-mode | `onLease` 回调里 `modeTicket = …beginModeSwitch()` | `switchMode()` 的局部变量 | 事务返回后 `afterModeSwitch(modeTicket, …)` |

`add-project.ts` / `remove-project.ts` 因此只在窄回调上加了**一个不透明的
`Handle` 类型参数**（`AddProjectHost<Handle>` / `RemoveProjectHost<Handle>`，
缺省 `unknown`），业务语义、单飞、异常收敛、`AddProjectResult` 一律未动。

对应用例：`I1`（两条真实 runner 并发不串票）、`I2`（复制票据）、`I3`（跨实例）、
`I4`（旧操作不消费新票）、`I5`（重复结算）、`I6`（零提交不误消费）、
`I7`（remove 单飞多等待者只领一张票）、`J11`（同类型并发）。

## 18.5 代次隔离与并发收敛策略（DR03）

- **在途集合按代次过滤**：`pendingInScope()` 只统计 `record.epoch === 当前代次` 的票据；
  模式切换票据例外（它的合法提交会推进代次，属于"整份工作区"的操作）。
  → 不变量 1、2（`J9` / `J10`）。
- **最后收敛者核验**：某个操作收敛时若同代次仍有在途，它不核验；最后一个收敛的核验。
  与完成顺序无关 → 不变量 3、4、5（`J1` 正向、`J2` 反向、`J3` / `J4` 混合成功失败）。
- **删除"按启动序号拒绝"**：`settled` 上界被彻底移除（其复刻是 M14，BITTEN）。
- **一次性票据**：`record.settled` + `WeakSet` 双重一次性；重复结算返回 `duplicate`
  且**不**递减计数（`I5`）。
- **异常路径不泄漏**：三条链的 `finally` 都必然报告；`J8` 用 `bootstrap` 抛异常验证
  `pendingOperations() === 0` 且活性未被破坏。

## 18.6 未知操作的保守处理边界（DR03 §6.1）

- `addOutcomeUnconverged()` / `removeOutcomeUnconverged()` 定义"没有收敛"：
  `result === null`（编排层抛异常）、`unknown`（结果不可确认）、`registered-unsynced`、
  `applied` 但三个同步事实不齐、`removed` 但身份未落定。**失败 ≠ 未收敛**：
  `bootstrap` 连不上、明确被拒、`blocked` 都是"Host 一个字节都没改"。
- 未收敛 → 记录污染（`taintEpoch` + `taintSerial`），本代次内**任何**核验都被拒绝
  （`unconverged`），并且**不会**因为同批次另一个操作正常收敛而被掩盖 → `J5`。
- 清除只允许**新发起的完整重读**（connect / resync 且真的读到了 Host 项目列表），
  并且它的发起时刻必须**晚于**污染记录（`record.taintAt === taintSerial`）：
  「在旧操作尚未收敛时就开始的 resync」拿不到清除资格 → `J7`。
- 代次推进后污染自然失效（污染属于旧工作区）→ `T3E4-J10` 的反向用例 `T3E4-M10`。
- **不新增轮询、不自动重试业务请求**；也不承诺检测"本窗口未观察到的跨窗口 Host 变化"。

## 18.7 真实连接与模式切换时序

**连接（DR01）**：`loadEpoch.start()` → `beginConnect()` → `connectOnce()` →
`settleConnect(op, connected, { cancelled })`。

- 票据的 `mode` 是**发起时**的副本，但结算时可以声明**合法终态归属**
  （`OperationTerminal`）；只有 `connect` / `switch-mode` 允许改模式，
  只有 `switch-mode` 允许改代次。因此「连接自己把 Demo 推进到 Live」不算过期（`H1`）。
- 外部切模式 / 重连都会推进代次 → `now.epoch !== wantEpoch` → `not-current`（`H3` / `H4`）。
- `settleConnect` 把 `cancelled` 交给编排器，在**真正发请求之前**再判一次（`H6`）。
- `connected === null`（连不上 / 列表读取失败 / 被取消）→ `verify:false`，
  一枚请求都不发（`H5`）；Legacy 同理（`A4` / `H7`）。

**模式切换（DR04）**：票据在 `onLease` 里领（`beginModeSwitch()` 内部先 `invalidate('stale')`
再 `beginOperation`），`commit()` 把 `loadEpoch.start()` 之后的代次与
`loadWorkspace` 的**真实返回值**写进局部 `modeLoad`：

| 终态 | 判据 | 行为 |
|---|---|---|
| `blocked` | 租约未建立、`modeTicket === null` | 零失效、零请求（`K8`） |
| `switched` → `demo` | — | `invalidate('demo')`，结算 `verify:false`，零请求（`E2`） |
| `switched` → `live`，加载成功 | `load.committed && loaded && !cancelled && epoch !== null` | `terminal {mode:'live', epoch}` + `rebuild` → 核验（`E3` / `K1`） |
| `switched` → `live`，加载失败 / 取消 / 未提交 | 同上任一不成立 | `verify:false` + `unconverged`，零请求（`K2` / `K3`） |
| `aborted` | 只能凭**原**票据（`ticket.epoch`、`ticket.mode`） | 有在途 → `operation-pending`；否则一次新核验（`E4` / `K5` / `K6`） |
| 迟到 / 旧代次 | `terminal.epoch` 已不是当前代 | `not-current`，零请求（`K4` / `K10`） |

`verifyNow()` 与其它入口共用**同一个** `verifyIfAllowed()`（含 `pendingInScope` 与污染位），
`K7` 验证它不再能绕过在途限制。

## 18.8 根层实际加载结果证据（DR05）

- `AddProjectHost.loadRoot` 返回 `Promise<TreeLoadOutcome | void>`；
  Provider 直接 `return treeLoader.current.load(projectId, '', false)`（不再 `await` 后丢弃）。
- `rootLandingSucceeded(outcome)` 是唯一判据：`undefined`（兼容端口）或 `'applied'` 才算成功。
- `facts.rootSynced` 只在成功时为 `true`；`rejected` / `failed` / `changed` / `stale` /
  `skipped-*` 全部为 `false`（`L1` / `L2` 逐个取值验证）。
- **不改** `AddProjectResult` 的用户可见语义：根层返回失败态时业务结论仍是 `applied`
  （只有**抛异常**才收敛成 `registered-unsynced`），但同步事实如实记为未同步 →
  `shouldVerifyAfterAdd` 为 `false`、且 `addOutcomeUnconverged` 为 `true`。
- 顺序未变：`listProjects → loadRoot → workspaceKey`（`L5` 用调用顺序断言钉住）。
- 身份同步失败不会被 `applied` 掩盖（`B6`：摘要读取抛异常 → `identitySynced=false` → 不核验）。

## 18.9 关键同步失效点矩阵（DR06 §9.1）

失效的**唯一判据**仍是状态机的正式出口 `verifiedForWrite()`（逐项比对实时归属并当场作废）；
本轮只是把"什么时候问它"从"下一次写入"提前到"事件落地"。因此不存在第二套规则、
也不存在与 `WorkspaceState` 竞争的状态源。

| 事件 | 触发点 | 失效方式 | 用例 |
|---|---|---|---|
| `SET_WORKSPACE_KEY` | 状态提交后（生命周期 effect） | `reconcile()` → 摘要 / 修订号漂移 → `workspace-changed` / `stale` | `T3E4-M3` |
| `SET_WORKSPACE_MODE` / `SET_MODE` | 同上 | `demo` / `legacy` / `workspace-changed` | `E2` / `E5` / `K9` |
| `SET_PROJECTS`（成员集合） | 同上 | `membership-mismatch` | `T3E4-M1` |
| `PROJECT_REMOVED` | 同上 + `onRemoved` 里 `holdIdentity()` 后 `reconcileIdentity()` | `identity-pending` / `membership-mismatch` | `C1` / `C2` / `T3E4-M4` |
| `PROJECT_RENAMED` | `renameProject` 拿到 Host `APPLIED` 后 `afterRename()` | `invalidate('stale')` + **立刻**一次新核验 | `T3E4-F6` |
| `loadEpoch` 推进 | 连接 / 模式切换（各自 `invalidate` / `begin*`） | `stale` | `H3` / `K9` |
| `gate.holdIdentity()` | `onRemoved`、`settleIdentitySync → 'pending'` | `reconcileIdentity()` | `T3E4-M4` / `C5` |
| `keyRevision` 推进 | 每次摘要落地（状态机 `identityRevision`） | 由 `verifiedForWrite()` 复核 | `T3E4-M3` |
| 模式切换 | 租约（`beginModeSwitch` 内 `invalidate`）+ 终态 | `stale` → 新核验 | `E1` / `E4` |
| Provider 卸载 | `useEffect` cleanup → `dispose()` | 停证据 + 停排程 + 摘在途票据 | `T3E4-M8` / `T3E4-M9` |

**刻意不失效**（否则"保守"会变成"标记永远不写"）：项目排序、显示名称变化、
`READY ↔ UNAVAILABLE`、切换当前项目、标签 / 布局 / 树变化 → `T3E4-F5` / `T3E4-M5` / `T3E4-F6` 前半段。

> 与上一轮 §16.1 第 3 条的**契约反转**：上一轮记录"重命名不作废证据是有意的"。
> 本轮按 DR06 改为"Host 结构修订号已变 → 作废旧证据并立刻重验"。
> 依据是真实 Host 契约 `ProjectRuntime.renameProject` 每次都 `revision += 1`
> （`apps/server/src/project-runtime.ts:1067`）。`T3E4-F6` 已按新契约重写（更严，不是放宽）。

## 18.10 autosave 活性与 Provider 清理证据（DR06 §9.3 / §9.4）

- **布局保存独立**：`createWorkspaceKeyApplier.apply()` 在摘要合法时**直接**
  `host.schedule()`，与成员证据无关。`T3E4-M6` 用一个真实的 `createWorkspaceKeyApplier`
  + 真实 `coordinator`（快照故意失败）证明：证据为 `null` 时布局排程照样发生
  （`layoutSchedules === 1`），而核验通道一次都没排程（`scheduleCount === 0`）。
- **没有全局 `if (!verified) return`**：`aliveForWrite()` 只作用于**标记通道**；
  V1 布局走 `serializeWorkspaceForWrite()`，`F4` / `M6` 都证明证据为 `null` 时仍可序列化。
- **证据登记成功后重新排程**：`reportOf()` 只在 `state.kind === 'verified'` 时
  `host.schedule()`；`A1`（`scheduleCount === 1`）、`A3`（失败时 `0`）、
  `T3E4-M7`（登记后标记通道恢复写入资格）。
- **Provider 生命周期**：`useEffect(() => { attach(); return () => dispose(); })`。
  `dispose()` 会置停机位、清空在途集合、并 `machine.invalidate('stale')` 摘掉在途核验票据；
  `runVerification` 在 `await snapshot()` 之后重新判停机，因此**迟到的响应一个字段都不登记**
  （`M8`）；在途业务票据结算返回 `disposed`（`M9`）。
  StrictMode 的"挂载 → 卸载 → 挂载"由 `attach()` 复位（`M8` 后半段验证恢复）。

## 18.11 变异结果

探针逐条套在最终测试集上，每次变异按字节恢复并校验 SHA-256（驱动脚本见
`logs-task3e4-r1/probes.py`；恢复后 5 个被变异文件的指纹逐字节一致）。

| 探针 | 内容 | 结果 | 咬住的用例 |
|---|---|---|---|
| M1 | 连接成功后不核验（`verify` 恒 false） | BITTEN | `T3E4-A1` |
| M2 | 添加失败/未知也核验（`shouldVerifyAfterAdd` → true） | BITTEN | `T3E4-B7` |
| M3 | 移除未知/拒绝也核验（`shouldVerifyAfterRemove` → true） | BITTEN | `T3E4-C6` |
| M4 | resync 只看 `ok`，不看身份同步 | BITTEN | `T3E4-D4` |
| M5 | 提交前不作废旧证据（`beginAdd` 不 `invalidate`） | BITTEN | `T3E4-B1` |
| M6 | 业务票据按数字编号匹配（非对象身份） | BITTEN | `T3E4-I2` |
| M7 | 正式出口不复核实时归属 | BITTEN | `T3E4-F5` |
| M8 | 结算未成功时保留旧注册证据 | **SURVIVED** | —（纵深防御，见下） |
| M9 | 没有证据也判 `trusted` | BITTEN | `T3E4-F2` |
| M10 | 删掉状态机的票据归属判定（旧快照可覆盖） | BITTEN | `T3E4-G2` |
| M11 | 恢复连接「mode 严格相等」原缺陷 | BITTEN | `T3E4-H1` |
| M12 | 恢复 resync 共用票据槽位 | BITTEN | `T3E4-I1` |
| M13 | 旧代次也计入当前在途集合 | BITTEN | `T3E4-J9` |
| M14 | 按启动序号拒绝最后完成的操作 | BITTEN | `T3E4-J2` |
| M15 | 忽略并发批次里的未知结果 | BITTEN | `T3E4-J5` |
| M16 | `verifyNow` 绕过业务在途限制 | BITTEN | `T3E4-K7` |
| M17 | 模式切换忽略真实加载结果 | BITTEN | `T3E4-K2` |
| M18 | 模式终态用当前归属顶替原操作归属 | BITTEN | `T3E4-K10` |
| M19 | 根层任意正常返回都算同步成功 | BITTEN | `T3E4-L1` |
| M20 | 移除同步失效保护（`reconcile()` 空实现） | BITTEN | `T3E4-M2` |
| M21 | 布局排程被取消（独立通道丢失） | BITTEN | `T3E4-M6` |

**M8 如实记录为 SURVIVED**：把 `settle()` 里"未登记成功就清 `registered`"改成保留旧值，
全部 93 项用例仍然全绿。原因是 `verifiedForWrite()` 的第一道闸是
`if (state.kind !== 'verified' || registered === null) return null;`——状态已经被置成
`unknown`，旧 `registered` 根本走不到。这是**纵深防御**（两处独立判据），不是测试不足；
若第二道闸被删，`M7` 会咬住。不夸大判别力，也不为此增删实现。

## 18.12 全量门禁与日志

日志目录：`docs/evidence/ui-f03-b4-r4-01-dr01/logs-task3e4-r1/`（`*.log` 被
`.gitignore:27` 忽略，故以 `manifest.md` 记录运行编号、退出码与关键输出）。

| 门禁 | 结果 |
|---|---|
| `npm run test:p0` 第 1 次 | `2401 tests / 2398 pass / 0 fail / 0 cancelled / 2 skip / 1 todo`，exit 0 |
| `npm run test:p0` 第 2 次 | 同上，exit 0 |
| `npm run test:p0` 第 3 次 | 同上，exit 0 |
| `npm run typecheck` | exit 0 |
| `npm run typecheck:apps` | exit 0（shell + server 两侧） |
| `npm run build:shell` | exit 0（`✓ built in 1.91s`，仅既有 chunk 体积提示） |
| `git diff --check` | exit 0（无空白错误） |
| Suite 136 | 93 tests / 93 pass / 0 fail（本轮新增 54 项） |
| Suite 132 / 133 / 134 / 135 | 23 / 10 / 39 / 83，全绿 |
| Suite 54 / 57 / 60 / 61 / 62 / 66 / 68 | 54 / 16 / 9 / 8 / 7 / 4 / 2，全绿 |
| Suite 33 / 79 / 80 / 119 / 120 | 21 / 5 / 8 / 12 / 8，全绿 |

参考基线为 `2347 / 2344 / 0 / 0 / 2 / 1`；本轮总数 2401 = 基线 + 54（Suite 136 由 39 增至 93）。
**未增加 skip / todo**；无 `cancelled`。

**`RISK-FS-IDENTITY-01` 仍然打开**：Suite 89 的 `P2-01t`（Windows `dev:ino` 复用导致的
既有抖动）三次全量均未复现；本轮同样未修、未跳过、未改 Suite 89 或 storage 实现。
**历史未定位失败**：INT-01 轮 `run2` 曾出现一次 `fail 1` 且日志无 `not ok`，用例名不可追；
本轮三次全量均未复现——维持"未定位、未宣布已修复"的结论。

## 18.13 冻结文件核验

`git diff --name-only e66259b -- <冻结清单>` **无输出**，逐字节一致：

```
apps/shell/src/state/verified-projects.ts        apps/shell/src/client/client-api.ts
apps/shell/src/state/workspace-load.ts           apps/shell/src/state/workspace-identity-sync.ts
apps/shell/src/state/workspace-write-gate.ts     apps/shell/src/state/mode-switch.ts
apps/shell/src/state/workspace-reducer.ts        apps/shell/src/state/workspace-restore.ts
apps/shell/src/state/workspace-persistence.ts    apps/shell/src/state/unsaved-mark-runtime.ts
apps/shell/src/state/unsaved-mark-writer.ts      apps/shell/src/state/unsaved-mark-plan.ts
apps/shell/src/state/unsaved-marks.ts            apps/server/src/**（Host 生产代码）
tests/suites/（除 136 外的全部既有套件，含 Suite 89）
```

改动仅限任务书允许的 5 个文件：

| 文件 | 变更 |
|---|---|
| `verified-projects-coordinator.ts` | 重写编排与桥接层（票据对象身份、代次隔离、污染位、合法终态归属、真实加载结果、`dispose/attach`、`reconcile`） |
| `DocumentActionsContext.tsx` | 五条链改用「领票 → 持票 → 交票」；`modeTicket` / `modeLoad` 局部化；`commit` 接住 `loadWorkspace` 返回值；`loadRoot` 透传真实结果；`afterRename`；`reconcile` 生命周期；卸载清理 |
| `add-project.ts` | `Handle` 泛型 + 局部持票；`loadRoot` 返回真实结果；`rootLandingSucceeded` |
| `remove-project.ts` | `Handle` 泛型 + `onMutate` 出口 + 动作层局部持票 |
| `tests/suites/136-…` | 39 → 93 项（新增 H / I / J / K / L / M 六组） |

未新增生产模块（无第二个纯 TS 接线模块），因为本轮所有规则都能落在既有
Coordinator / Bridge 上；`verified-projects.ts` 一条都没改（接口未被突破）。

## 18.14 Git

| 项 | 值 |
|---|---|
| 分支 | `wip/ui-f03-b4-04-01-dr01-task3e-4-r1-review-closure` |
| 父提交 | `e66259bc0b82ffa9767d26a3248cf3ea9b69e659` |
| `main` | 仍 `79b99e53ed218e06ece85c49af70d4cd2385ac3a`，未改 |
| 来源分支 | 未修改（仍在 `e66259b`） |
| 工作区 | 提交后 `git status --porcelain` 0 行 |

## 18.15 遗留与风险（本轮**未**解决，不宣称已验收）

1. **`RISK-FS-IDENTITY-01`**（Suite 89 `P2-01t`）：Windows 文件身份复用窗口，未复现、未修。
2. **历史未定位失败**：INT-01 轮 `run2` 的 `fail 1` 仍无 `not ok` 可追，本轮未复现。
3. **未观测到的 Host 变化无法检测**：协议没有 Host 实例 ID；别的窗口改了成员集合而本窗口
   既没连接也没 resync 时，证据仍是"它离开时的那份"。
4. **连接 / 重命名后的核验仍是旁路**（不 await）：核验完成前 `verifiedForWrite()` 可能是
   `null`，标记写入顺延到下一次 autosave。这是刻意的（不为一次旁路核验拖慢恢复）。
5. **`add` 的 `identitySynced` 只要求摘要非空**：形状合法的旧值在极窄窗口里仍会被当作
   "同步完成"，由随后的成员集合比对兜住（`membership-mismatch`）。
6. **`blocked` 模式切换不失效**：租约未建立时界面成员集合确实没动，因此保留证据；
   若将来出现"前置检查通过但事务未提交"的新路径，需要重新评估这一条。
7. **完整并发矩阵**（含多窗口、Host 重启、连接与模式切换交叉）留给 TASK-3E-5。
8. **本轮未做真实浏览器验证**：改动全部集中在不渲染 UI 的编排层，
   `build:shell` 通过且 Suite 119/120 覆盖事务契约；真实 Chrome 证据不新增。

> 结束状态：`READY_FOR_GPT_REVIEW`。未启动 TASK-3E-5；不改已验收的状态机；
> 不重构标记存储；不扩大 UI 功能；**不**宣称 DR01 已整体最终验收。

---

# 19. R2 复审修复（TASK-3E-4-R2 · 权威状态同步失效与生命周期最终收口）

> 本轮只收口 F01–F06 及对应的测试证据问题。**不**推翻 Coordinator / Bridge /
> VerifiedProjectsMachine 架构，**不**改已验收的状态机（`verified-projects.ts` 逐字节未动），
> **未**启动 TASK-3E-5，**不**宣称 DR01 已整体最终验收。

## 19.1 Git 基线核验

| 项 | 期望 | 实测 |
|---|---|---|
| 本地 HEAD | `2bb01778f77ea8314afb841c0ca9ea610e90fcd3` | `2bb0177` ✓ |
| 来源分支远端 | 同上（`…task3e-4-r1-review-closure`） | `2bb0177` ✓ |
| 新分支（本地 / 远端） | 不存在 | `git rev-parse --verify` 两侧均 `fatal: Needed a single revision` ✓ |
| 工作区 / 暂存区 | 干净 | `git status --porcelain` 0 行 ✓ |
| `main` == `origin/main` | `79b99e53…` | 两侧均 `79b99e5` ✓ |

从 `2bb0177` 直接创建 `wip/ui-f03-b4-04-01-dr01-task3e-4-r2-lifecycle-closure`。
未使用 amend / rebase / merge / worktree，未改写来源分支。

## 19.2 F01–F06 修复前行为证据（10 条基线探针，全部 RED）

先写探针、先跑出红态，再改实现。探针只用**当时已存在的公开接口**
（`tests/probes/baseline-3e4r2.ts`，修复前输出原样留存于
`logs-task3e4-r2/baseline-probes-before.txt`）。修复前 10/10 RED：

| # | 缺陷 | 修复前实测 |
|---|---|---|
| P1 | F01 批处理把 `A→B→A` 折叠成一次渲染 | 证据**仍然有效**（中间那一拍从未被观察） |
| P2 | F02 loading 期间的 `A→B→A` | 旧快照**被登记成可信证据**（在途票据没被作废） |
| P3 | F04 `beginAdd → dispose → attach → 结算` | 旧票据**仍能发起核验**（`snapshotCalls=1`） |
| P4 | F03 §6.2 旧 Demo 终态 | 状态被改写成 `unknown/demo`（判归属之前就 `invalidate`） |
| P5 | F03 §6.1 终态 epoch 在 `await` 之后重读 | 旧事务按"当前代次"**取得了核验资格** |
| P6 | F03 §6.3 旧 switch-mode 票据 | 新代次被挡成 `operation-pending` |
| P7 | F05 部分 resync（列表成功、根层失败） | 污染被**错误清除** |
| P8 | F06 旧工作区 APPLIED 迟到 | 当前证据被清除 |
| P9 | F05 取消检查之前清污染 | **被取消的重读也解除了保护** |
| P10 | F10 连接后的独立布局排程 | 连接路径里**没有任何 `autosave` 排程** |

修复后同一套探针（P1 / P2 改用生产接线 `connectVerifiedProjectsSync`，P8 改用带归属的
`afterRename(origin)`）10/10 GREEN：`logs-task3e4-r2/baseline-probes-after.txt`。

**如实交代**：P1 / P2 / P8 在修复前属于"**接口缺失 + 行为红**"——当时根本没有"提交点
观察"的接口，唯一存在的观察方式是批处理之后的那一次 effect，探针复刻的正是它；
P8 的旧 `afterRename()` 也无法表达发起归属。其余 7 条在旧接口下就是纯粹的行为红。

## 19.3 权威状态同步订阅设计（F01）

`sync-store.ts` 增加通用订阅，**不 import 任何 DR01 业务模块**：

```ts
subscribe(listener: (previous, current, action) => void): () => void
```

纪律（逐条都被 Suite 137 的真实用例钉住）：

| 纪律 | 实现 | 用例 |
|---|---|---|
| 每次真实提交后**同步**通知 | 先 `current = reduce(...)`，再遍历观察者 | S1 |
| 通知时 `getState()` 已是新状态 | 提交先于通知 | S1 |
| `dispatch` 返回前完成失效 | 通知是同步的，不是微任务 | S1 / T1 |
| 支持取消订阅（幂等） | `Set.delete` | S2 |
| 观察者异常不打断提交 | `try/catch` + `onListenerError`（默认 `console.error`） | S3 |
| 清理期安全 | 迭代注册快照 + 退订后跳过 | S4 |
| 重入纪律 | 深度优先立即通知（**显式**记录：观察者必须幂等且不得 dispatch） | S5 |
| 不改变 reducer 行为 | 只读通知 | S6 |

`WorkspaceContext` 只**暴露**这一个能力（`useWorkspaceSubscription()`），
`const { state, dispatch, getState } = useWorkspace()` 那行**保持原样**（Suite 119 用它
断言"必须复用同一个入口"）。

生产接线抽成 `verified-projects-sync.ts` 的 `connectVerifiedProjectsSync`：
比较**真实提交前后**的四个归属维度（模式 / 同步模式 / 摘要 / 严格成员 id 集合）。
Provider 里 `projectIdsSignature + useEffect` 已**删除**，effect 只负责安装/释放订阅。

## 19.4 已登记证据与在途票据的失效矩阵（F02）

关键区别：`verifiedForWrite()` 在 `loading` 时直接返回 `null`，**不动**在途票据；
`reconcileCommit()` 走 `machine.invalidate()`，证据与在途票据一起作废。

| 事件 | 触发点 | 手段 | 用例 |
|---|---|---|---|
| `SET_PROJECTS` 成员集合真变 | 同步提交订阅 | `invalidate('membership-mismatch')` | 137-T1 / T3 |
| `SET_WORKSPACE_KEY` 摘要真变 | 订阅 | `invalidate('workspace-changed')` | 137-T2 / T4 |
| `SET_MODE` / `SET_WORKSPACE_MODE` | 订阅 | `invalidate('demo' / 'legacy' / 'stale')` | 137-T7（反向） |
| 非法的重复成员输入 | 订阅（保守判不等） | `invalidate('membership-mismatch')` | 137-T9 |
| `identityPending` 进入 true | `onRemoved` / 待同步落定 → `reconcileIdentity()` | `invalidate('identity-pending')` | 137-T5 |
| `loadEpoch` / `keyRevision` 漂移 | 各真实事件点 + 正式出口的惰性复核 | `stale` | 135 / 136 既有组 |
| 排序 / 显示名 / READY↔UNAVAILABLE / 当前项目 | **不失效** | 保持 `verified` | 137-T7 |
| Provider 卸载 | `dispose()` | 生命周期代数 +1 | 136-O1..O3 |

## 19.5 真实模式阶段与代次归属（F03）

`openModeSwitchStage(loadEpoch)`（生产函数，Provider 与 Suite 136 共用）：

```ts
const cancelled = loadEpoch.start();   // 推进一代
const epoch = loadEpoch.current();     // ★ 紧挨着 start()，任何 await 之前
finish(loaded) -> { committed: true, epoch, loaded, cancelled: cancelled() }
```

- 终态归属在**任何状态写入之前**判定：`coordinator.owns(ticket, terminal)`；
  不成立就 `settle(verify:false)` 并**沉默**（`not-current`）——不 `invalidate`、不发请求。
  → 旧 Demo 终态既不清除新证据（N4），也不改写当前状态（N5）。
- 代次上界：`switch-mode` 最多推进**一代**（租约 → 提交）。跳到别人的代次一律
  `not-current`（N1 / N3 / P5）。
- 活动集合隔离：`switch-mode` 只承认 `record.epoch` 与 `record.epoch + 1` 两代；
  再往后说明工作区已被别的操作接手，旧事务**不得再阻塞**（N6）。
- 异常释放：`switchModeInTransaction` 抛异常 → `afterModeSwitch(…, 'failed', …)`
  只结算票据、不核验（N7）；异常终态不会留下永久在途票据。
- `blocked`：`ticket === null` → 零失效、零请求（K8 保留）。

## 19.6 dispose / attach 隔离（F04）

`lifecycle` 代数在 `dispose()` 时 **+1 且永不回退**；票据记录里存签发时的代数。

| 场景 | 结果 | 用例 |
|---|---|---|
| 旧票据在 `dispose → attach` 后结算 | `disposed`，零请求、零证据、零排程 | O1 |
| 旧快照在 `attach` 后才回来（成功） | `disposed`，一个字段都不登记 | O2 |
| 旧快照在 `attach` 后才回来（失败） | `disposed`，状态不变 | O3 |
| 重新挂载后的**新**业务 | 正常核验 | O4 |
| 已销毁实例收到新业务 | 票据不进入活动集合，结算即 `disposed` | O5 |
| 旧业务为重新激活的实例排程 | 被 `lifecycle` 比对拦住 | O1 / O2 |

## 19.7 污染设置与清除矩阵（F05）

清除污染必须同时满足（缺一不可）：完整成功事实（列表 + 根层 + 摘要）、发起归属仍在、
无同代次在途、未被取消、身份不在待同步、`record.taintAt === taintSerial`
（本次重读之后没有更新的不确定性），而且**清除是最后一步**。

| 场景 | 结果 | 用例 |
|---|---|---|
| unknown → 完整 resync 成功 | 恢复 | P1 |
| 列表成功、根层失败 | **不**解除 | P2 |
| 列表成功、摘要失败 | **不**解除 | P3 |
| 重读被取消 | **不**解除 | P4（M29 咬住） |
| 重读发起后又出现未知 | **不**解除 | P5 |
| 失败重读 + 零变更操作 | **不**掩盖 | P6 |
| 两个完整成功反向结束 | 保留正常活性 | P7 |
| Legacy 连接 | **不**解除（没读过成员集合） | P8 |
| 身份待同步 | **不**解除 | P9 |

## 19.8 重命名归属（F06）

`shouldInvalidateAfterRename` 三个条件：Host 真的 `APPLIED`、**真的发过请求**
（同名改名是合成的 APPLIED）、发起归属仍是当前归属。
`backfill: 'stale'` **仍然**失效——它表示"Host 已应用，只是这一行不再属于当前列表"，
Host 的结构修订号确实涨了；简单丢掉所有 stale 会让标记停在 unknown。

Provider 在**调用端口之前**捕获 `{mode, workspaceKey, epoch}`（`sent.value`），
收敛后交给 `shouldInvalidateAfterRename`，只有成立才 `afterRename(origin)`；
桥接层再复核一次归属（Q6：过期归属 → `not-current`，零状态改动、零请求）。

## 19.9 真实连接的独立布局排程（F10）

`4f27eda` 的连接成功路径原本有 `autosaveRef.current?.schedule()`，DR01 系列里丢失
（本轮 `grep` 复核：连接路径 0 处）。现在由生产函数 `scheduleAfterConnect` 恢复：

- 与成员证据**无关**：`verifiedForWrite()` 是不是 `null`、快照成不成功都照排（R4）；
- 只有真的拿到摘要才排（R2）；
- **先**放开身份门禁、**再**排程（R1）；
- 恢复门禁不被绕过：真正落盘时 `gate.allowsWrite()` 仍会再判。

## 19.10 测试与生产接线的对应关系

| 生产实现 | 被谁驱动 |
|---|---|
| `connectVerifiedProjectsSync` | Suite 137 全部 T 组（真实 store + reducer + 状态机 + 编排） |
| `ownershipChangeReason` | 137-T1..T9（经生产接线间接驱动） |
| `openModeSwitchStage` | 136-N1 / N3（真实 `createLoadEpoch`） |
| `afterModeSwitch`（含 `owns` 前置） | 136-N2..N7 |
| `dispose/attach` 生命周期代数 | 136-O1..O5 |
| `afterResync` 的 `rebuild` 条件 | 136-P1..P9 |
| `shouldInvalidateAfterRename` + `afterRename(origin)` | 136-Q1..Q7 |
| `scheduleAfterConnect` | 136-R1..R5 |

Suite 136：93 → **127**（新增 N/O/P/Q/R 五组 34 项，原 93 项断言全部保留）。
Suite 137：新增 **16** 项（S 组 6 项订阅纪律 + T 组 10 项生产接线）。

## 19.11 变异结果（含 M8 / M18 / M21 / M28 复核）

驱动脚本 `logs-task3e4-r2/probes.py`：每个探针独立还原并按字节校验 SHA-256
（14 次运行全部 `restore=OK`）。判定只认 `fail > 0`；`cancelled` 记为 **HANG**，
不算 BITTEN（本轮先修正了两条会把用例挂住的测试写法，才拿到干净的红证据）。

| 探针 | 变异 | 结果 | 咬住的真实断言 |
|---|---|---|---|
| M8 | 结算未成功时保留旧 `registered` | **SURVIVED** | 纵深防御（见下） |
| M18 | `switch-mode` 终态不再按本次操作归属判定 | BITTEN | `T3E4-N4`「新证据必须保持」 |
| M21 | 移除 keyApplier 的布局排程 | BITTEN | `T3E4-M6`「布局排程不得依赖可信成员核验成功」 |
| M22 | 删除同步订阅接线，退回 effect | BITTEN | `DR137-T1`「ABA 之后旧证据不得复活」 |
| M23 | 只复核已登记证据，不作废在途票据 | BITTEN | `DR137-T3`「在途票据必须一起作废」 |
| M24 | 模式加载 `finish` 重新读取当前 epoch | BITTEN | `T3E4-N1`「不得跟着当前代次走」 |
| M25 | 旧 Demo 终态无条件 `invalidate` | BITTEN | `T3E4-N5`「迟到的旧终态一个字段都不许改」 |
| M26 | 旧 `switch-mode` 票据跨代参与 pending | BITTEN | `T3E4-N6`「超出合法阶段范围的模式票据不再计入在途」 |
| M27 | `attach` 后重新接受旧生命周期票据 | BITTEN | `T3E4-O1`「不得发快照」 |
| M28 | 部分 resync 成功即可清除污染 | **SURVIVED** | 保护链（见下） |
| M28b | 同时拆掉污染保护的两道闸（**保护链验证**，非独立缺陷） | BITTEN | `T3E4-P2`「没补齐根层就没有看见完整结构」 |
| M29 | 取消检查之前先解除污染 | BITTEN | `T3E4-P4`「取消检查之前不得清除污染」 |
| M30 | 重命名只检查 `APPLIED` | BITTEN | `T3E4-Q1`（同名改名不得失效） |
| M31 | 移除真实连接的独立布局排程 | BITTEN | `T3E4-R1`（顺序 `['release','schedule']`） |

**M18 复核**：R1 的 M18 变异体引用了不存在于桥接作用域的 `host`，属 **ReferenceError**，
不能作为判别力证据。本轮改为语义等价但**可执行**的变异（`owns()` 对 `switch-mode`
恒成立），BITTEN 且失败原因是真实断言，不是引用错误。

**M21 复核**：该探针确实**只**触达 `keyApplier` 的布局排程（`T3E4-M6`），
**不触达**连接排程——与复审判断一致。连接排程的判别探针是 **M31**，它咬住
`T3E4-R1` 的顺序断言。

**M8 复核（SURVIVED，如实记录）**：把 `settle()` 里"未登记成功就清 `registered`"
改成保留旧值，全部用例仍绿。保护链是 `verifiedForWrite()` 的第一道闸
`if (state.kind !== 'verified' || registered === null) return null;` ——状态已经是
`unknown`，旧 `registered` 根本走不到。这是两处独立判据的**纵深防御**，
不为此增删实现，也不夸大判别力。

**M28 复核（SURVIVED，如实记录）**：`rebuild` 改成 `report.projectsSynced` 后用例仍绿，
因为清除发生在 `if (options?.verify === false) return …` **之后**：
部分 resync 的 `verify` 也是 false，在到达清除之前就返回了。
即污染保护有**两道闸**（`verify` 早退 + 完整重读事实），单拆一道不够。
`M28b`（同时拆两道）立刻 BITTEN，证明这条链是真的、不是测试不足。
生产代码保留两道闸，未为凑探针数量做重复实现。

## 19.12 最终门禁

日志目录：`docs/evidence/ui-f03-b4-r4-01-dr01/logs-task3e4-r2/`（`*.log` 被
`.gitignore:27` 忽略，故以 `manifest.md` 记录运行编号、退出码与关键输出）。

| 门禁 | 结果 |
|---|---|
| Suite 136 | **127 / 127 pass**，exit 0 |
| Suite 137 | **16 / 16 pass**，exit 0 |
| Suite 132 / 133 / 134 / 135 | 23 / 10 / 39 / 83，全绿 |
| Suite 119（SyncStore / 入口契约） | 12 / 12 |
| Suite 109（重命名归属） | 34 / 34 |
| Suite 54/57/60/61/62/66/68 | 54/16/9/8/7/4/2，全绿 |
| Suite 33/79/80/120 | 21/5/8/8，全绿 |
| `npm run test:p0` ×5 | 3 次 `2451 / 2448 pass / 0 fail`；2 次 `fail 1`（Suite 103 抖动，见 §19.14） |
| `npm run typecheck` | exit 0 |
| `npm run typecheck:apps` | exit 0 |
| `npm run build:shell` | exit 0 |
| `git diff --check` | exit 0 |

总数 **2451** = 基线 2401 + 34（Suite 136）+ 16（Suite 137）。**未**增加 skip / todo
（仍是 2 skip / 1 todo），无 `cancelled` 被当作红测或通过。

## 19.13 冻结文件核验

`git diff --name-only 2bb0177 -- <冻结清单>` **无输出**，逐字节一致：

```
apps/shell/src/state/verified-projects.ts      apps/shell/src/client/client-api.ts
apps/shell/src/state/add-project.ts            apps/shell/src/state/remove-project.ts
apps/shell/src/state/workspace-load.ts         apps/shell/src/state/workspace-reducer.ts
apps/shell/src/state/mode-switch.ts            apps/shell/src/state/workspace-identity-sync.ts
apps/shell/src/state/workspace-write-gate.ts   apps/shell/src/state/workspace-restore.ts
apps/shell/src/state/workspace-persistence.ts  apps/shell/src/state/unsaved-mark-*.ts
apps/shell/src/state/unsaved-marks.ts          apps/server/src/**（Host 全部生产代码）
packages/**                                     tests/suites/（除 136 / 137 外全部既有套件）
```

改动仅限任务书允许的范围：

| 文件 | 变更 |
|---|---|
| `verified-projects-coordinator.ts` | 归属签名与 `reconcileCommit` / `reconcileIdentity`、`owns` / `ownsOwnership`、生命周期代数、模式阶段上界与活动集合隔离、污染清除次序、`afterResync` / `settleConnect` / `afterModeSwitch` / `afterRename` 的归属前置 |
| `DocumentActionsContext.tsx` | 订阅接线、`openModeSwitchStage`、异常释放、`scheduleAfterConnect`、重命名发起归属 |
| `sync-store.ts` | **仅**通用同步订阅（`subscribe` + 观察者纪律），未改提交语义 |
| `WorkspaceContext.tsx` | **仅**通用订阅暴露（`subscribe` + `useWorkspaceSubscription`） |
| `verified-projects-sync.ts`（新增） | 最少必要的纯 TS 生产接线：签名 / 接线 / 模式阶段 / 连接排程 / 重命名判定 |
| Suite 136 / Suite 137（新增） | 测试 |
| 本报告 | 证据 |

为什么必须新增 `verified-projects-sync.ts`：`.tsx` 不能被 `node:test` import（无 JSX
变换），而"批处理漏看一次提交""`await` 之后重新读代次""连接排程丢失"这三件事
恰恰只能靠真实运行来证明。规则只有一份实现，Provider 与测试调的是同一个函数。

## 19.14 历史风险记录校正

按要求把两条**分开**记录，不合并：

**A. 3E-3-R1 首次全量 `fail 2`（仍未定位）**
该轮日志中没有留下 `not ok` 行，用例名不可追；此后各轮均未复现。结论维持
"未定位，未宣布已修复"。

**B. INT-01 `run2` 的 `fail 1`（已定位到用例）**
证据：`logs-int01/p0-run2-failure-excerpt.txt`（原样摘录 `p0-run2.log` 12530–12568 行）。

- 用例：`P2-01t 删除前源对象被替换：Provider 按 expectedIdentity 拒绝，替换对象毫发无损`
  （`tests/suites/89-s11ux02c03p2-trash-crash.test.ts:330`）；
- 期望 `REJECTED`，实际 `MOVED`；
- **具体文件身份复用根因尚未实证确认**——只是"已知用例、未证实机制"。

**本轮新增观察（RISK-FS-IDENTITY-02，同一家族，独立记录）**

| 观察 | 证据 |
|---|---|
| R2 五次全量中两次 `fail 1`，均为 Suite 103 `R1-B03`（`'none' !== 'moved'`） | `p0-run1.log` / `p0-run3.log` |
| Suite 103 单独连跑 10 次全绿 | 见 `manifest.md` |
| **基线 `2bb0177` 的干净副本**（`git archive` 到临时目录，无任何本轮改动）三次全量：run1 同样失败于 **Suite 103 `R1-B03`**，run3 失败于 Suite 86 `R1-02c` | `logs-task3e4-r2/baseline-clone-p0-*.log` |

结论：全量运行存在**既有的**文件身份抖动（同一份字节两次结果不同），与 R2 改动
无代码交集（Host / storage 全部冻结、Suite 103 在 136/137 之前装载）。
按纪律：**未修、未跳过、未改 Suite 89 / 86 / 103 或 storage 实现**，风险保持打开。

## 19.15 Git 终态

| 项 | 值 |
|---|---|
| 分支 | `wip/ui-f03-b4-04-01-dr01-task3e-4-r2-lifecycle-closure` |
| 父提交 | `2bb01778f77ea8314afb841c0ca9ea610e90fcd3` |
| `main` | 仍 `79b99e53ed218e06ece85c49af70d4cd2385ac3a`（未改） |
| 来源分支 | 未改写（仍在 `2bb0177`） |
| 工作区 | 提交后 `git status --porcelain` 0 行 |

## 19.16 遗留（本轮**未**解决，不宣称已验收）

1. **RISK-FS-IDENTITY-01**（Suite 89 `P2-01t`）与 **RISK-FS-IDENTITY-02**
   （Suite 103 `R1-B03` / Suite 86 `R1-02c`）：全量运行的文件身份抖动，未定位根因。
2. **A（3E-3-R1 的 `fail 2`）** 仍无法定位；B 已定位到用例但机制未证实。
3. **未观测到的跨窗口 Host 变化**：协议仍没有 Host 实例 ID，别的窗口改了成员集合而本窗口
   既没连接也没 resync 时，证据仍是"它离开时的那份"（保守方向）。
4. **连接 / 重命名后的核验仍是旁路**（不 await）：核验完成前 `verifiedForWrite()` 可能是
   `null`，标记写入顺延到下一次自动保存。这是刻意取舍，本轮未改。
5. **`reconcileCommit` 每次提交都做一次集合比较**（O(n)）：项目数量级很小，
   未做缓存优化，避免引入第二份成员集合状态。
6. **完整并发矩阵**（多窗口、Host 重启、连接与模式切换交叉）留给 TASK-3E-5。

> 结束状态：`READY_FOR_GPT_REVIEW`。未启动 TASK-3E-5；未改已验收的状态机；
> 不重构标记存储；不扩大 UI 功能；**不**宣称 DR01 已整体最终验收。

---

# 20. R3 复审修复（TASK-3E-4-R3 · 阶段归属与未收敛保护定向收口）

> 本轮只修四个剩余边界：R3-01（相邻代次 ≠ 合法阶段归属）、R3-02（代次推进不解除未知
> 保护）、R3-03（旁路回调生命周期）、R3-04（同步订阅重入契约）。
> **不**推翻 R2 已验收的「SyncStore 权威同步提交 → 归属观察 → invalidate」，
> **不**改已验收的状态机（`verified-projects.ts` 逐字节未动），**未**启动 TASK-3E-5，
> **不**宣称 DR01 已整体最终验收。

## 20.1 Git 基线核验

| 项 | 期望 | 实测 |
|---|---|---|
| 本地 HEAD | `0e5fbc3c490c712f36e86571161f52deaf180c48` | `0e5fbc3` ✓ |
| 来源分支远端（`…task3e-4-r2-lifecycle-closure`） | 同上 | `0e5fbc3` ✓ |
| 新分支（本地 / 远端） | 不存在 | 两侧 `git rev-parse --verify` → `fatal: Needed a single revision` ✓ |
| 工作区 / 暂存区 | 干净 | `git status --porcelain` 0 行 ✓ |
| `main` == `origin/main` | `79b99e53…` | 两侧均 `79b99e5` ✓ |

从 `0e5fbc3` 直接创建 `wip/ui-f03-b4-04-01-dr01-task3e-4-r3-boundary-closure`。
未使用 amend / rebase / merge / worktree，未改写来源分支。

## 20.2 基线行为红测（先证明问题，再修）

探针 `tests/probes/baseline-3e4r3.ts` 只用**当时已存在的公开接口**，修复前
**7/7 RED**（`logs-task3e4-r3/baseline-probes-before.txt`），修复后 **7/7 GREEN**
（`baseline-probes-after.txt`）：

| # | 缺陷 | 修复前实测 |
|---|---|---|
| P1 | R3-01 旧模式票据 E + 新连接 E+1 | `pendingOperations=1`、新连接被挡成 `operation-pending` |
| P2 | R3-01 未经登记的 `terminal.epoch = E+1` | 旧事务**取得核验资格**并成功登记 |
| P3 | R3-02 代次推进本身 | `epoch 5→6` 之后污染被隐式清除 |
| P4 | R3-02 模式租约 → 中止（仍在原工作区） | 中止之后污染消失 |
| P5 | R3-03 重命名跨 `dispose → attach` | 旧回调开新快照、改写当前状态 |
| P6 | R3-03 旧连接跨 `dispose → attach` | 照常 `releaseIdentity` + `schedule` |
| P7 | R3-04 观察者重入 | 通知顺序 `A:first,A:second,B:second,B:first`，`applied=2` |

**如实交代**：P6 / P7 修复前属"**接口缺失 + 行为红**"——`scheduleAfterConnect` 没有任何
生命周期资格参数，`SyncStore` 也没有任何重入拒绝机制，探针复刻的是旧实现能表达出来的
那个行为。其余五条在旧接口下就是纯粹的行为红。全程没有把接口缺失、`ReferenceError`、
`cancelled` 冒充成红测。

## 20.3 私有阶段归属模型（R3-01）

`TicketRecord` 新增 `stages: Set<number>`：**出生时只有发起代次**。

```ts
beginOperation → record.stages = new Set([now.epoch])
claimStage(ticket, epoch)  // 只有 switch-mode、只有 record.epoch + 1、且当前代次必须已是它
   → record.stages.add(epoch)
```

| 判据 | 旧（R2） | 新（R3） |
|---|---|---|
| `inScope`（是否仍算在途） | `now === record.epoch \|\| now === record.epoch + 1` | `record.stages.has(now)` |
| `ticketCurrent`（终态归属） | `wantEpoch <= record.epoch + 1` | `record.stages.has(wantEpoch)` |

生产接线：`openModeSwitchStage(loadEpoch, { claim })` —— `start()` 之后**同一个同步拍**
里 `claim(epoch)`，Provider 传的就是 `verificationBridge.claimModeStage(modeTicket, epoch)`。
登记失败（票据已结算 / 不是模式切换 / 代数不相邻 / 当前代次还不是它）→ 这一代不属于它，
结算判 `not-current`：零请求、不污染、不改证据。

`claimStage` 还要求 `epochNow() === epoch`：**"真的领取了"必须与当前代次一致**。
没有这条，一个还没提交的事务可以先把 `E+1` 预登记进来（那时当前还是 `E`）。

## 20.4 模式中止与失败连接的未知保护（R3-02）

旧判据 `tainted && taintEpoch === epochNow()` 把"代次变了"当成"Host 未知操作已收敛"，
而现实里推进代次的路径有一半什么都没读到：模式租约（`loadEpoch.cancel()` **会**推进一代）、
连接失败、新模式加载失败、被取消的重读。

现在 `taintApplies = tainted`，**污染不按代次失效**。清除只有一条路，且是
`settleOperation` 的**最后一步**（归属 → 在途 → 取消 → 身份窗口 → 污染序号）：

| 时序 | 结果 | 用例 |
|---|---|---|
| unknown → 模式租约 → 中止 | 继续不可证 | `T3E4-P10` |
| unknown → 连接失败 | 继续不可证 | `T3E4-P11` |
| unknown → Live 加载失败 | 继续不可证 | `T3E4-P12` |
| unknown → 完整连接成功 | 可以重新核验 | `T3E4-P13` |
| unknown → 完整 resync 成功 | 可以重新核验 | `T3E4-P1` |
| unknown → 部分 resync（列表 OK / 根层失败 / 摘要失败） | 保持保护 | `T3E4-P2` / `P3` |
| unknown → 重读被取消 | 保持保护 | `T3E4-P4` |
| 重读发起后又产生未知 | 保持保护（`taintAt === taintSerial`） | `T3E4-P5` |
| 完整重读后，旧代次操作迟到 | 不覆盖新证据、不重新污染 | `T3E4-P14` |
| 两个正常成功操作反向完成 | 保持活性 | `T3E4-P7` |
| Legacy 连接 / 身份待同步 | 不清除 | `T3E4-P8` / `P9` |

旧业务迟到完成不会无条件污染新工作区：`settleOperation` 先判 `ticketCurrent`，
过期票据在 `recordTaint()` 之前就 `not-current` 返回了。

## 20.5 生命周期旁路检查（R3-03）

两条**离开编排器再回来**的旁路回调现在都带生命周期资格：

| 旁路 | 发起时 | 回来时 | 用例 |
|---|---|---|---|
| 重命名 APPLIED | `bridge.captureOwnership()` → 带 `lifecycle` 的凭据 | `ownsOwnership`（代数不等即拒）+ `shouldInvalidateAfterRename` 三条件 + 代数一致 | `T3E4-Q8` / `Q9` / `Q1`–`Q7` |
| 连接成功后的布局排程 | `connectWorkspace` 记下 `lifecycleToken()` | `scheduleAfterConnect({ stillCurrent: () => ownsLifecycle(token) })` | `T3E4-R6` / `R7` / `R1`–`R5` |

`scheduleAfterConnect` 的资格判定在**最前面**：旧实例的回调既不 `releaseIdentity()`，
也不 `schedule()`。StrictMode 的启动恢复活性由 Provider 的挂载 effect 接管——只在
"上一次连接确实被生命周期变更作废、且本地确有记录"时，为新生命周期补一次**新**连接
（同一条 `connectWorkspace` 生产链路，不是第二套恢复实现；`workspace-restore.ts` 未改）。

## 20.6 SyncStore 重入契约（R3-04）

**契约反转**（作者明示授权）：R2 允许观察者在通知期间 `dispatch`（深度优先），本轮改为
**禁止**。

- 旧行为：`['A1','A:2','B:2','B:1']` —— B 先看到更晚的提交，`getState()` 与参数
  `current` 分叉；
- 新行为：重入在**下一次 reducer 执行之前**抛 `ReentrantDispatchError`
  （`code: 'ERR_SYNC_STORE_REENTRANT'`），`['A:1','B:1']`，`applied === 1`；
- 外层提交保持完整；重入异常由通知循环捕获并交给 `onListenerError`，**其他观察者照常收到**；
- 错误报告钩子自己抛异常也不会中断通知流程；
- `WorkspaceProvider.dispatch` 是"先 `store.dispatch` 再交给 React"，重入被拒后
  `reduceDispatch` 不执行 → **两侧恒等**，绝不会只写一侧（`DR137-S9`）。

Suite 137 的 `S5` 按任务书 §7 明确调整：保留旧断言的文字记录（作为注释）并改为新契约断言；
同时新增 `S7`（未捕获的重入拒绝）、`S8`（钩子抛异常）、`S9`（两侧一致）。其余 ABA /
订阅纪律用例一条未削弱。

## 20.7 测试与生产接线的对应关系

| 生产实现 | 被谁驱动 |
|---|---|
| `claimStage` / `claimModeStage` | `T3E4-N2` / `N9` / `N10` / `N11`（含"当前代次还不是它"） |
| `inScope`（阶段集合） | `T3E4-N8`（E+1 不混）、`N6`（E+2）、`N9`（合法在途） |
| `ticketCurrent`（阶段集合） | `T3E4-N10`、`K4`、`K10` |
| `taintApplies`（不按代次） | `T3E4-P10`–`P12`、`M10`（契约反转） |
| `captureOwnership` / `ownsOwnership` | `T3E4-Q8`、`Q6`、`Q7`、`Q9` |
| `lifecycleToken` / `ownsLifecycle` | `T3E4-R6`、`R7`、`R1`–`R5` |
| `scheduleAfterConnect`（`stillCurrent`） | `T3E4-R1`–`R7`（Provider 与测试同一函数） |
| `openModeSwitchStage({ claim })` | `T3E4-N1`（阶段代次）、`N12`（钩子把真实领取的代次交给事务 / 拒绝时 `owned=false`）、`S3`（源码旁证：Provider 传的正是 `claimModeStage`） |
| `ReentrantDispatchError` | `DR137-S5` / `S7` / `S8` / `S9` |

数字：Suite 136 `127 → 141`（新增 N8–N12 / P10–P14 / Q8–Q9 / R6–R7 共 14 项，
原 127 项断言全部保留，只有 `M10` 因 R3-02 契约反转重写）；Suite 137 `16 → 19`
（`S5` 重写 + `S7`/`S8`/`S9` 新增）。合计 `2451 → 2468`。

**两处契约反转**（都写在这里，不藏在代码注释里）：

1. `M10`：旧断言"换代次之后 taint 失效"→ 新断言"代次推进不解除污染，只有完整重读解除"。
   依据：R3-02 明确要求"不得将代次变化本身视为 Host 未知操作已收敛"。
2. `S5`：旧断言"允许深度优先重入"→ 新断言"重入被拒绝且顺序一致"。
   依据：R3-04 明确要求"同步提交观察者不得在通知期间重新提交"。

## 20.8 变异结果（含 M18 / M21 / M8 / M28 复核）

驱动脚本 `logs-task3e4-r3/probes.py`；17 次运行逐条 `restore=OK`（按字节还原并核对
SHA-256）。判定只认 `fail > 0`，`cancelled` 记为 HANG（本轮先修正了三条"会挂住而不是
判错"的测试写法，才拿到干净红证据）。

| 探针 | 变异 | 结果 | 咬住的真实断言 |
|---|---|---|---|
| M32 | 恢复 `epoch + 1` 推断阶段归属 | BITTEN | `T3E4-N8`「E+1 不相邻即归属：旧事务从未登记第 6 代」 |
| M33 | 代次变化即解除污染 | BITTEN | `T3E4-P10`「中止终态在污染未消除时不得建立证据」 |
| M34 | 重命名不检查生命周期代数 | BITTEN | `T3E4-Q8`「上一生命周期的 APPLIED 不得开启新快照」 |
| M35 | 旧连接仍可放开身份门禁并排程 | BITTEN | `T3E4-R6`「旧实例既不放开身份门禁，也不替新实例排程」 |
| M36 | 允许破坏提交顺序的同步重入 | BITTEN | `DR137-S5`「重入必须被拒绝」 |
| M18 | 模式终态不再按本次操作归属判定 | BITTEN | `T3E4-N4`「新证据必须保持」 |
| M23 | 只复核已登记证据，不作废在途票据 | BITTEN | `DR137-T3`「在途票据必须一起作废」 |
| M24 | 模式加载 `finish` 重新读取当前 epoch | BITTEN | `T3E4-N1`「不得跟着当前代次走」 |
| M25 | 旧 Demo 终态无条件 invalidate | BITTEN | `T3E4-N5`「迟到的旧终态一个字段都不许改」 |
| M26 | 旧 switch-mode 票据跨代参与 pending | BITTEN | `T3E4-N6`「超出合法阶段范围的模式票据不再计入在途」 |
| M27 | `attach` 后重新接受旧生命周期票据 | BITTEN | `T3E4-O1`「不得发快照」 |
| M28 | 部分 resync 成功即可清除污染 | **SURVIVED** | 保护链（见下） |
| M29 | 取消检查之前先解除污染 | BITTEN | `T3E4-P4`「取消检查之前不得清除污染」 |
| M30 | 重命名只检查 APPLIED | BITTEN | `T3E4-Q1` |
| M31 | 移除真实连接的独立布局排程 | BITTEN | `T3E4-R1`（`['release','schedule']`） |
| M28b | 同时拆掉污染保护的两道闸（保护链验证） | BITTEN | `T3E4-P2`「没补齐根层就没有看见完整结构」 |
| M8 | 结算未成功时保留旧注册证据 | **SURVIVED** | 纵深防御（见下） |

**M18 复核（R2 已修正，本轮复跑）**：R1 的变异体引用了桥接作用域里不存在的 `host`
（ReferenceError，不能算判别力）。R2 起改为可执行的语义等价变异（`owns()` 对
`switch-mode` 恒成立），本轮同样 BITTEN，失败原因是真实断言，不是引用错误。

**M21 复核**：该探针只触达 `keyApplier` 的布局排程（`T3E4-M6`），**不触达**连接排程。
连接排程的判别探针是 `M31`（咬住 `T3E4-R1`）。本轮 `M31` 仍然 BITTEN。

**M8（SURVIVED，如实记录）**：`verified-projects.ts` 的 `verifiedForWrite()` 第一道闸是
`state.kind !== 'verified'` ——状态已经是 `unknown` 时旧 `registered` 根本走不到。
两处独立判据的纵深防御，不为此增删实现，也不夸大判别力。

**M28（SURVIVED，如实记录）**：`rebuild` 改成 `report.projectsSynced` 后用例仍绿，因为
清除发生在 `if (options?.verify === false) return …` **之后**：部分 resync 的 `verify`
也是 false，在到达清除之前就返回了。污染保护有**两道闸**，单拆一道不够；`M28b`
（同时拆两道）立刻 BITTEN，证明这条链是真的、不是测试不足。

## 20.9 已登记证据与在途票据的失效矩阵（承接 R2，本轮只补两处）

| 事件 | 触发点 | 手段 | 用例 |
|---|---|---|---|
| 权威状态归属维度真变 | 同步提交订阅 | `invalidate(reason)`（证据 + 在途票据） | 137-T1/T2/T3/T4/T9 |
| 身份窗口进入 pending | `reconcileIdentity()` | `invalidate('identity-pending')` | 137-T5 |
| 排序 / 显示名 / READY↔UNAVAILABLE / 当前项目 | — | **不失效** | 137-T7 |
| 模式租约（**R3-01**） | `beginModeSwitch` | `invalidate('stale')` + 领票（阶段集合只有发起代次） | E1 / N8 |
| 模式提交（**R3-01**） | `commit()` 的 `openModeSwitchStage` | `claimStage(E+1)` | N2 / N9 |
| 模式加载中 / 中止（**R3-02**） | 终态 | 污染保持，不因代次放行 | P10 / P12 |
| 重命名 APPLIED（**R3-03**） | `captureOwnership` + 三条件 | `invalidate('stale')` + 立刻重验 | Q2 / Q8 / Q9 |
| 连接成功后布局排程（**R3-03**） | `ownsLifecycle` | 旧代次不排程、不放开身份门禁 | R6 / R7 |
| 观察者重入（**R3-04**） | `SyncStore.dispatch` | `ReentrantDispatchError`（reducer 之前） | S5 / S7 / S9 |

## 20.10 全量门禁

日志目录 `docs/evidence/ui-f03-b4-r4-01-dr01/logs-task3e4-r3/`（`*.log` 被 `.gitignore:27`
忽略，故以 `manifest.md` 记录运行编号、退出码、字节数与指纹）。

| 门禁 | 结果 |
|---|---|
| `npm run test:p0` ×3（**连续、最终字节**） | 三次均 `2468 / 2465 pass / 0 fail / 0 cancelled / 2 skip / 1 todo`，exit 0 |
| Suite 136 | 141 / 141 |
| Suite 137 | 19 / 19 |
| Suite 132 / 133 / 134 / 135 | 23 / 10 / 39 / 83 |
| Suite 119 / 109 | 12 / 34 |
| Suite 33 / 79 / 80 / 120 | 21 / 5 / 8 / 8 |
| Suite 54 / 57 / 60 / 61 / 62 / 66 / 68 | 54 / 16 / 9 / 8 / 7 / 4 / 2 |
| `npm run typecheck` | exit 0 |
| `npm run typecheck:apps` | exit 0 |
| `npm run build:shell` | exit 0 |
| `git diff --check` | exit 0 |

总数 `2468 = 2451 + 17`。**未**新增 skip / todo（仍 2 skip / 1 todo），无 `cancelled`
被当作红测或通过。三次是**连续执行**，不存在"非连续成功报成连续通过"。

**本轮更早一次三连跑里复现过既有抖动，必须原样交代**（不隐藏）：

- 那次 run1 以 `fail 1` 失败于 `tests/suites/103-s11ux02c04r1-metadata-identity-host.test.ts:532`
  的 `R1-B03`，断言 `expected 'moved' / actual 'none'`（`'none' !== 'moved'`）；
- 归类 **RISK-FS-IDENTITY-02**：Host / storage / Suite 103 全在冻结清单内，本轮零改动；
- **Suite 103 单独连跑 10 次全绿**（22/22 × 10）；
- 父基线 `2bb0177` 的 `git archive` 干净副本在 R2 轮跑出同一条失败
  （`logs-task3e4-r2/baseline-clone-runs.txt` run1）；
- 该次原始日志已被最终字节的三次运行覆盖，失败块原文与指纹保留在
  `logs-task3e4-r3/p0-identity-flake-excerpt.txt`（覆盖原因：之后新增了 `T3E4-N12`，
  必须在最终字节上重跑门禁）；
- 结论：既有并发负载下的文件身份抖动，**未修、未跳过**，风险保持打开。
  最终字节的三连跑恰好全绿，**不**据此宣称风险已修复。

## 20.11 冻结文件核验

`git diff --name-only 0e5fbc3 -- <冻结清单>` **无输出**：

```
apps/shell/src/state/verified-projects.ts      apps/shell/src/client/client-api.ts
apps/shell/src/state/add-project.ts            apps/shell/src/state/remove-project.ts
apps/shell/src/state/workspace-load.ts         apps/shell/src/state/workspace-reducer.ts
apps/shell/src/state/mode-switch.ts            apps/shell/src/state/workspace-identity-sync.ts
apps/shell/src/state/workspace-write-gate.ts   apps/shell/src/state/workspace-restore.ts
apps/shell/src/state/workspace-persistence.ts  apps/shell/src/state/unsaved-mark-*.ts
apps/shell/src/state/unsaved-marks.ts          apps/server/src/**（Host 全部生产代码）
packages/**                                     tests/suites/（除 136 / 137 外全部既有套件）
```

`verified-projects.ts` 修复前后 SHA-256 均为
`b9c0284c3283566da64120f4733bda6bae4e9cdf6dca34d2669362552a4fda37`。

改动仅限任务书允许的 5 个生产文件 + 2 个套件 + 探针/日志：

| 文件 | 变更 |
|---|---|
| `verified-projects-coordinator.ts` | `stages` 阶段集合、`claimStage`、`ticketCurrent`/`inScope` 改按阶段集合、污染不按代次、`captureOwnership`/`lifecycleToken`/`ownsLifecycle`、`ownsOwnership` 加代数判定 |
| `verified-projects-sync.ts` | `openModeSwitchStage({ claim })`、`scheduleAfterConnect({ stillCurrent })`、`shouldInvalidateAfterRename` 加代数 |
| `DocumentActionsContext.tsx` | 连接记 `lifecycleToken` 并传 `stillCurrent`、模式 `claimModeStage`、重命名改 `captureOwnership`、挂载 effect 接管 StrictMode 启动恢复 |
| `sync-store.ts` | **仅**重入契约（`ReentrantDispatchError` + 钩子异常隔离），提交语义未改 |
| `WorkspaceContext.tsx` | 仅注释说明重入契约与两侧一致性 |
| Suite 136 / 137 | 见 §20.7 |
| `tests/probes/baseline-3e4r3.ts` | 本轮基线探针（入库，不参与 `test:p0`） |

未新增生产架构模块——R3 的四条边界都能落在既有 Coordinator / Bridge / SyncStore 上。

## 20.12 历史风险记录（本轮未修、未跳过）

- **RISK-FS-IDENTITY-01**：Suite 89 `P2-01t`（期望 `REJECTED`，实际 `MOVED`）。
- **RISK-FS-IDENTITY-02**：Suite 103 `R1-B03`（`'none' !== 'moved'`），父基线 `2bb0177`
  的 `git archive` 干净副本已复现；**本轮 run1 再次复现**（其余两次全绿，单跑 10 次全绿）。
- **关联观察**：Suite 86 `R1-02c`（基线副本 run3 出现）。
- **历史 A**：3E-3-R1 首次全量 `fail 2`，日志无 `not ok`，用例名不可追。
- **历史 B**：INT-01 `run2` 的 `fail 1` 已定位到 Suite 89 `P2-01t`
  （证据 `logs-int01/p0-run2-failure-excerpt.txt`），但**文件身份复用的具体机制尚未实证**。

本轮更早一次三连跑中，**RISK-FS-IDENTITY-02 复现过一次**（Suite 103 `R1-B03`）；
最终字节的三连跑未复现，`RISK-FS-IDENTITY-01`（Suite 89）与 Suite 86 全程未复现。
复现 ≠ 已定位；不复现 ≠ 已修复。
两者都不是"已接受的发布风险"，保留到 DR01 之后的独立文件身份调查。
本轮未改 Suite 89 / 86 / 103 与 storage 实现。

## 20.13 遗留（本轮**未**解决）

1. 上述三条文件身份抖动未定位。
2. **未观测到的跨窗口 Host 变化**：协议仍没有 Host 实例 ID；别的窗口改了成员集合而本窗口
   既没连接也没 resync 时，证据仍是"离开时的那份"（保守方向）。
3. **连接 / 重命名后的核验仍是旁路**（不 await）：核验完成前 `verifiedForWrite()` 可能是
   `null`，标记写入顺延到下一次自动保存。刻意取舍，本轮未改。
4. **污染不按代次失效**意味着：若某个工作区里出现过未知结果、而之后所有"重读"都失败，
   标记写入会一直停在 unknown——这是 R3-02 要的保守方向。合法恢复路径是**一次完整成功的
   连接 / resync**（`T3E4-P13` / `P1` 有断言）。
5. **Provider 挂载时的补连接只在"上一次连接被生命周期变更作废"时触发**：它是 StrictMode
   的活性兜底，不改变正常启动路径（`bootStarted` 语义未动）。
6. **完整并发矩阵**（多窗口、Host 重启、连接与模式切换交叉）留给 TASK-3E-5。
7. 本轮未做真实浏览器验证：改动集中在不渲染 UI 的编排层与 store 契约，
   `build:shell` 通过、Suite 119/120/33/79/80 覆盖事务与恢复契约。

> 结束状态：`READY_FOR_GPT_REVIEW`。未启动 TASK-3E-5；未改已验收的状态机；
> 不重构标记存储；不扩大 UI 功能；**不**宣称 DR01 已整体最终验收。

---

# 21. TASK-3E-4-R3A · StrictMode 启动恢复接管定向修复

## 21.1 Git 基线与范围

| 项 | 值 |
|---|---|
| 基线 | `847942ea17f37225becd7af4a83480994f6f61f9` |
| 来源分支 | `wip/ui-f03-b4-04-01-dr01-task3e-4-r3-boundary-closure` |
| 本轮分支 | `wip/ui-f03-b4-04-01-dr01-task3e-4-r3a-boot-restore` |
| 父提交 | `847942ea17f37225becd7af4a83480994f6f61f9` |
| 冻结 `main` | `79b99e53ed218e06ece85c49af70d4cd2385ac3a`（未动） |
| 禁止操作 | 未 amend / rebase / merge / Worktree |

新分支创建前已核对：基线存在、`origin/main` 同为 `79b99e5`、来源分支远端 SHA 等于基线、
工作区干净、本地与远端均无 `r3a` 分支。

## 21.2 修复前真实浏览器观察（RED）

**环境**：真实 Chrome headless + CDP；真实 Vite dev（源码直出，`StrictMode` 未关闭）；
真实 Host（静态 Multi，两个 READY 项目）；真实 V1 localStorage 记录（workspaceKey
`45bf4194…d89`、项目 `proj-a` 的 `README.md` / `notes.md` 两个标签）。
原始记录：`logs-task3e4-r3a/pre-fix-B1.json`。

| 观测项 | 修复前实测 |
|---|---|
| `/api/health` | 3 次（一次连接 = 探针 + `loadWorkspace` 身份复核各 1 次；多出的 1 次来自第二条连接只走到探针） |
| `/api/workspace/state` | 1 次（来自第二条裸连接，不是恢复流程） |
| `/api/open` | **0 次** |
| `__wsLifecycle()` | `mode=live`、`workspaceKey` 正确、`tabs=[]` |
| 界面提示 | `已加载 2 个项目（0 个不可用）`（加载文案，**没有**恢复报告） |
| V1 记录 | 479 字节，`tabs: []` —— 两个历史标签被自动保存静默抹掉 |

**实际执行时序**（与源码逐行对应）：

1. StrictMode 第一次 effect：`attach()`（生命周期 0）→ 启动 effect 设 `bootStarted=true`
   → `restorer.restore()` → `gate.hold()` → `connectLive` → `connectWorkspace()` 发出探针；
2. React 同步 cleanup：`dispose()` → 生命周期 1；启动 effect 没有 cleanup，`bootStarted` 不回退；
3. StrictMode 第二次 effect：`attach()`（生命周期 1），发现 `bootConnectLifecycle.current=0`
   且不再归属本代、`store.readLast()` 非空 → **裸 `connectWorkspace()`**；
4. 裸连接 `loadEpoch.start()` 推进代次 → 原恢复的 `connectOnce` 在 await 后自检为真 →
   返回 `null` → `restore()` 走 `!connected` 分支，`applyUi(snapshot, null, …)` 降级 `ui-only`；
5. 裸连接照常加载项目并进入 Live，但**不执行 `restoreTabs`**；恢复终态放开门禁后，
   自动保存把 `tabs: []` 写入 V1 —— 数据丢失成立。

> 这不是"连接成功即恢复成功"的文案差异，而是完整恢复被取代且旧记录被覆盖。

## 21.3 修复方案（单一完整所有者）

只允许改 `DocumentActionsContext.tsx` 与 `verified-projects-sync.ts` 的必要启动安排：

- `verified-projects-sync.ts` 新增 `scheduleBootRestore(start)`：用 `queueMicrotask` 推迟启动，
  返回的取消函数让**尚未开始**的启动失效；不使用毫秒计时器，不重复 `restorer` 的单飞 /
  终态缓存契约。
- `DocumentActionsContext.tsx`：删除 `bootConnectLifecycle` ref、mount effect 里的
  `ownsLifecycle(previous)` 裸 `connectWorkspace()` 补连、独立的 `bootStarted` effect；
  生命周期 `attach()/dispose()` 与启动安排合并到**同一个 effect**（在 `restorer` 构造之后）：
  cleanup 同时取消未开始的启动并 dispose；回调内 `bootStarted` 单飞 + `store.readLast()`
  判定 + `void restorer.restore()`。
- `connectOnce` 内的 `scheduleAfterConnect` 生命周期守卫、票据结算、`restorer` 内部
  `gate.hold()/release()/seal()`、Host 协议、StrictMode 本身均未改。

**修复后的时序**：第一次模拟挂载的启动安排在微任务执行前被取消（零请求）→ 第二次有效挂载
在生命周期 1 里启动完整 `restorer.restore()` → 一次连接走完探针、加载、快照、标签恢复、
终态与落盘。连接成功仍只是恢复的一个阶段。

## 21.4 定向浏览器矩阵（全部为真实浏览器）

| 场景 | 原始证据 | 实测结果 |
|---|---|---|
| B1 StrictMode + 有效历史 | `post-fix-B1.json` | 2 次 health（= 一次完整连接）、1 次快照、2 次 `/api/open`；`已恢复 2/2 个文件标签`；`tabs` 为 `doc:proj-a/README.md` / `notes.md`；两个 Host View（`view-1`/`view-2`）；V1 记录 626 字节仍含 2 标签 |
| B2 StrictMode + 无历史 | `post-fix-B2.json` | `mode=demo`、0 次 `/api/*`、0 标签，正常 Demo 启动未回归 |
| B3 有效历史 + Host 不可用 | `post-fix-B3.json` | 仅 1 次 health 探针；`已恢复界面布局，未恢复文件标签`；无第二条连接；V1 记录 626 字节、2 标签原样保留 |
| B4 有效历史 + 快照失败 | `post-fix-B4.json` | `/api/workspace/state` 被 CDP 拦断（无响应）；仍 `已恢复 2/2`、2 次 `/api/open`；未写入任何 `unsaved` 标记记录，可信状态保持 unknown |
| B5 恢复连接等待期间用户接管 | `post-fix-B5-r3.json` | 首次 health 被延迟 1200ms；用户点击演示树文件触发 `noteInteraction()`；后续 0 次快照 / 0 次 `/api/open`，迟到的连接结果没有恢复标签；V1 仍保留 2 标签 |
| B6 旧生命周期连接迟到 | `post-fix-B6.json` | 延迟首连接的真实浏览器运行仍只产生一次完整恢复；修复后不存在"第二条连接"，因此浏览器侧无法自然造出旧生命周期响应——该情形由 Suite 136 的 `R6`/`O1–O4`/`Q8` 用真实票据与生命周期代数确定性地证明（不放宽、不伪造浏览器结论） |
| B7 生产构建 | `post-fix-B7-r3.json` | `npm run build:shell` 产物 + 本机静态/代理预览；2 次 health、1 次快照、2 次 `/api/open`（均 200）、`已恢复 2/2`；V1 保留 2 标签 |

> B7 首次运行曾因验证代理未重写 `Origin` 被 Host 判跨站（403、`已恢复 0/2`）。
> 这是验证夹具问题，已修正代理头后重跑；原始失败证据保留为 `post-fix-B7.json` /
> `post-fix-B7-r2.json`，不冒充通过。

## 21.5 测试与变异

- Suite 136：`141 → 146`（新增 T1–T5 启动恢复专项；`R7` 名称改为
  **"新生命周期的合法连接可以独立排程"**，断言内容未变）；Suite 137 保持 19。
- R3 既有两处契约反转沿用：M10（taint 不随代次失效）、Suite 137 S5（禁止重入）。
  `S4` 中两条断言随本轮删除裸补连而更新（原本断言 `bootConnectLifecycle` 存在），
  属于实现契约调整，已如实记录。
- R3A 变异 `M37–M40`：**4/4 BITTEN**，每个探针运行后按 SHA-256 校验源文件还原
  （`logs-task3e4-r3a/mutation-probes.txt`）。
- R3 变异统计校正：**15 BITTEN / 2 SURVIVED，共 17 项**；两项 SURVIVED 为 M28 与 M8
  （纵深防御，两道闸共存），原文见 `logs-task3e4-r3/mutation-probes.txt`。

## 21.6 门禁

| 项 | 结果 |
|---|---|
| Suite 136 / 137 | 146/146、19/19 |
| Suite 132 / 133 / 134 / 135 | 23、10、39、83 全绿 |
| Suite 33 / 79 / 80 / 119 / 120 | 21、5、8、12、8 全绿 |
| 连续三次 `test:p0`（最终字节） | `2473 / 2470 pass / 0 fail / 0 cancelled / 2 skip / 1 todo`，退出码均 0 |
| `typecheck` / `typecheck:apps` / `build:shell` / `git diff --check` | 全部退出码 0 |

全量基线 `2468 → 2473` 恰为新增 5 项；未新增 skip / todo / cancelled。
每轮日志独立文件名、真实退出码、字节数与完整 SHA-256 见
`logs-task3e4-r3a/manifest.md`。更早一次 `diff --check` 因测试文件末尾多一空行失败
（`diff-check.log`），已修掉并重跑（`diff-check-b.log`），历史日志未覆盖。

## 21.7 冻结文件与风险

- 冻结清单（`verified-projects-coordinator.ts`、`verified-projects.ts`、`sync-store.ts`、
  `WorkspaceContext.tsx`、`workspace-restore.ts`、`workspace-load.ts`、
  `workspace-write-gate.ts`、`workspace-persistence.ts`、`workspace-identity-sync.ts`、
  `client-api.ts`、`add-project.ts`、`remove-project.ts`、`mode-switch.ts`、
  `unsaved-mark-*`、`unsaved-marks.ts`、Host、`packages/**`）经 `git diff --exit-code`
  核验全部未改（退出码 0）。
- 本轮生产改动只有两个文件：`DocumentActionsContext.tsx`、`verified-projects-sync.ts`；
  测试改动只有 `tests/suites/136-dr01-verified-projects-wiring.test.ts`。
- RISK-FS-IDENTITY-01（Suite 89 `P2-01t`）、RISK-FS-IDENTITY-02（Suite 103 `R1-B03`）
  与历史 A/B 继续记录，本轮未修、未跳过、未合并。
- §20.13 第 5 条（"挂载时补连接"兜底）由本轮方案取代；第 7 条（"本轮未做真实浏览器验证"）
  仅描述 R3，本轮已做 B1–B7 真实浏览器验证。

> 本轮结束状态：`READY_FOR_GPT_REVIEW`。未启动 TASK-3E-5。
