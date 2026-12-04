# 身份消费者与安全资格矩阵（FS-IDENTITY-DESIGN-01 / 阶段 B + 阶段 D）

**用途：把"谁在用文件身份、用它证明什么、用错了会怎样"逐条固定下来。**
**本文件只做描述与判定，不改代码。所有行号对应基线 `1df480e`。**

---

## 0. 先把名字分清：仓库里有两个 `identityOf`

| 位置 | 输入 | 输出 | 是不是文件对象身份 |
|---|---|---|---|
| `packages/storage/local-provider.ts` `identityOf(path)` | 项目内相对路径 | `${dev}:${ino}`（**number** 口径） | **是** |
| `apps/shell/src/state/unsaved-marks.ts:219` `identityOf(mark)` | `{projectId, path}` | `JSON.stringify([projectId, path])` | **否**，是路径键 |

同名不同物。任何"统一 identity"的改造如果按名字批量替换，会把 Shell 的未保存标记通道一起改掉
（那是一条与文件系统无关的纯前端通道）。**这一条必须写进实施约束。**

同类需要保持独立的还有：`rootToken`（项目根，BigInt）、`SessionIdentity`（文档会话，
`providerId + path + resourceId`）、`opId`（业务操作幂等键）、`workspaceKey`（多窗口作用域）。

---

## 1. 编码现状（所有消费者共享的前提）

```ts
// packages/storage/local-provider.ts:399-405
function identityOfStats(stats: { dev: number | bigint; ino: number | bigint }): EntryIdentity {
  return { dev: String(stats.dev), ino: String(stats.ino) };
}
// :407-412
function sameEntryIdentity(left, right) {
  return left !== null && right !== null && left.dev === right.dev && left.ino === right.ino;
}
```

关键事实（均已实测，见 `investigation-corrections.md`）：

1. 实际调用点传进来的都是**默认（number）Stats**，`bigint` 分支从不触发；
2. 因此当 `ino > 2^53` 时，写进 `EntryIdentity` 的字符串**不是**真实 ID；
3. `sameEntryIdentity` 只比字符串，没有"无法确认"这一档；
4. 越界后失真比例按 `1 - 1/ulp` 上升（`b05v2` 实测 79/100）。

---

## 2. 十二个消费者的逐条判定

字段含义：
**依赖精确？** = 当前实现是否把"身份相等"当充分条件；**证据来源** = 实时磁盘 / 持久化历史；
**获取→使用** = 取身份与用身份之间隔了多久；**弱→强？** = 弱证据是否可能进入破坏性/授权入口；
**无法证明时** = 当前的实际行为；**目标行为** = 本设计要求的资格口径（D01–D04 见 §3）。

### #1 启动与按需回收对账（`reconcileTrashAtBoot` / `reconcileTrashRecord`）

| 项 | 内容 |
|---|---|
| 位置 | `server.ts:1526-1531`（启动）、`:1931`（列表时）、`:3349`（重放时）→ `trash.ts:160-234` |
| 依赖精确？ | **是**。`payload.identity === record.identity`、`source.identity === record.identity` 是唯一判据 |
| 证据来源 | 实时磁盘（`entryFacts` / `trashPayloadFacts`）**与**持久化历史（`record.identity`）**混用** |
| 获取→使用 | 记录侧：写入时刻（可能几天前）；磁盘侧：本次探测 |
| 过期窗口 | **跨会话**，无上界。记录里的 `identity` 可能是数周前的值 |
| 弱→强？ | **会**。`stored` 的 promotion 直接采信 `payload.identity === record.identity`，随后 `restoreEntry` 会按这个身份做破坏性 rename |
| 无法证明时 | `failed` / `unsafe` → `conflicted`（**不当 `missing`**，方向正确） |
| 目标行为 | D02（三值匹配）+ D03（恢复前必须重新取得 D03 资格，不能沿用对账结论） |

评价：这是全仓**最正确**的一处——它把"看不清"与"不存在"分开了，并且拒绝猜测。
它的问题不在判定逻辑，而在**输入的身份本身可能是舍入值**：两边都是同一个舍入值，所以"相等"
能成立，但证明不了"payload 就是当初那个对象"。

### #2 临时文件清理（`discardTmpFile`）

| 项 | 内容 |
|---|---|
| 位置 | `local-provider.ts:495-504`，配合 `TRASH_TMP_RE`（`:486`）、`trashTmpName()`（`:488-490`） |
| 依赖精确？ | **是**，但**方向安全**：只有 `sameEntryIdentity` 成立才 `unlink` |
| 证据来源 | 实时磁盘 + 进程内持有（`EntryIdentity`） |
| 获取→使用 | 毫秒级，同一函数内 |
| 过期窗口 | 极短 |
| 弱→强？ | 否。反向：仅用于**清理**，不用于授权 |
| 无法证明时 | 直接 `return`，不删（"清不掉不影响结论"） |
| 目标行为 | D03（弱化版）：清理是破坏性的，但失败代价只是残留文件。保留现语义，换成精确身份后**更准** |

**注意**：仓内没有独立的"临时文件清扫器"。孤儿 `.ws-tmp-*` 只会被 `:1028` 的白名单放过
（`trash` 目录初始化时允许它存在），**不会被主动删除**。这是一条已知残留（见 §4 缺口 G-2）。

### #3 排他占位清理（`releaseReservation`）

| 项 | 内容 |
|---|---|
| 位置 | `local-provider.ts:1149-1158`；配套 `probeReservation`（`:1173+`）、`ensureReservationOwned`（`:2732`） |
| 依赖精确？ | **是，且这是 P0** |
| 证据来源 | 实时磁盘 + 进程内 `EntryIdentity`（占位建立时取得） |
| 获取→使用 | 数十毫秒（占位 → 写 manifest → 复核 → rename） |
| 过期窗口 | "占位建立到最终 rename"之间；外部进程可删除占位并放入自己的同名对象 |
| 弱→强？ | **会**。若外部对象恰好与占位同 `dev:ino`（编号复用），归属复核认为"仍是我建的"，随后 `unlink` 或 `rename` 会作用于外部对象 |
| 无法证明时 | `probeReservation` 的 `failed` → `UNKNOWN`，不删不猜（方向正确） |
| 目标行为 | D03 强化：占位身份必须是精确值，且"归属"不能只靠 ID——见 `transaction-and-platform-safety.md` §5 |

这里是"编号复用"最危险的落点：**删除别人的文件**，而且发生在回收/恢复这两个用户看得见的操作里。

### #4 内部回收目录所有权（`.weavespace/.ws-internal`）

| 项 | 内容 |
|---|---|
| 位置 | `local-provider.ts:1008-1060`（`prepareTrashSetup` 段）：目录身份 `identityOfStats(ownerStats)`，标记内容比对 `:1049` |
| 依赖精确？ | **是，但按"不匹配就更新"处理** |
| 证据来源 | 实时磁盘（目录本身）+ 持久化 `marker.raw` 里的旧身份 |
| 获取→使用 | 每次进入回收区时 |
| 过期窗口 | 跨会话；项目被整体复制/移动后目录身份必然变 |
| 弱→强？ | **不会**。身份不匹配时走 `writeOwnFileAtomically` 更新标记，不放弃防伪（`:1050-1051` 注释明确） |
| 无法证明时 | `marker.kind === 'unsafe'` → `ERR_TRASH_UNAVAILABLE`；没有标记时只接受"看起来还是我们的空目录"（`:1017-1029`） |
| 目标行为 | D02：目录身份只作"作用域提示"，不作授权；**当前设计已符合** |

评价：语义处理是对的（不匹配 ≠ 攻击），但它同样受精度影响——目录 `ino` 越界时，标记里的值
与实时值同为舍入值，仍然"相等"，于是项目被替换后不会触发更新。

### #5 manifest 读取与核验（`manifest.json`）

| 项 | 内容 |
|---|---|
| 位置 | `readOwnInternalFile` / `readMarkerSafely`（`:627`、`:675` 附近）、`validateOpDir`（`:1099`）、`payloadStillMatches`（`:1131-1146`） |
| 依赖精确？ | **部分是**：payload 的 `dev:ino` + `size` 三方一致（记录 / 清单 / 磁盘） |
| 证据来源 | 实时磁盘 + 持久化清单 |
| 获取→使用 | 同一次操作内 |
| 过期窗口 | 占位 → rename 之间 |
| 弱→强？ | 否（清单自身不被当身份，只被当"自述"） |
| 无法证明时 | 类型异常 / 链接 / 重解析点 → fail-closed |
| 目标行为 | D02。清单里的 `identity` 是**提示**，不是凭据；当前实现符合，但要改为精确值以免"三方一致地错" |

`payloadStillMatches` 的注释（`:1124-1129`）已经写清了它的极限："`dev:ino` 不变不代表字节数不变"，
因此加了 size 双比。这是"用多个弱证据交叉"的正确做法，而不是"一个强证据"。

### #6 回收记录对账（`reconcileTrash`，纯函数）

| 项 | 内容 |
|---|---|
| 位置 | `apps/server/src/trash.ts:160-234` |
| 依赖精确？ | **是**。五处直接字符串比较（`:173, :181, :193, :202, :220, :229`） |
| 证据来源 | 调用方传入的 `TrashEvidence`（实时磁盘）+ `record`（持久化） |
| 获取→使用 | 同一次请求内 |
| 过期窗口 | 无（纯函数） |
| 弱→强？ | **会**：`stored` 结论会被 `restoreEntry` 当前置条件 |
| 无法证明时 | `failed` / `unsafe` → `conflicted`；**绝不当 `missing`** |
| 目标行为 | D02 三值化：把 `conflicted` 拆成"确定冲突"与"无法确认"，后者必须保留记录并提示用户 |

### #7 目标位置恢复（`restoreEntry`）

| 项 | 内容 |
|---|---|
| 位置 | `local-provider.ts:2795-2966` |
| 依赖精确？ | **是，P0**。`payloadStillMatches`（`:2933`）+ rename 后 `objectMatchesIdentity`（`:2956`） |
| 证据来源 | 记录里的 `identity`（历史）+ 实时磁盘 |
| 获取→使用 | 记录可能是数周前的 |
| 过期窗口 | 跨会话 |
| 弱→强？ | **会**。旧记录身份直接成为"要搬哪个对象"的依据 |
| 无法证明时 | 不一致 → `ERR_TRASH_STATE_CONFLICT` 或 `UNKNOWN`，不搬 |
| 目标行为 | **D03**：恢复前必须重新取得对象身份（用精确编码），并明确"记录身份只能当预期，不能当资格" |

**这就是任务书里那句"旧身份无法单独取得破坏性操作资格"的具体落点**：目前 `restoreEntry` 的
`expectedIdentity` 来自历史记录，代码没有任何地方能区分"这是当时精确测得的"与"这是舍入后的"。

### #8 metadata 去重与迁移（`commitMetadataRelocate`）

| 项 | 内容 |
|---|---|
| 位置 | `apps/server/src/store/file-store.ts:1414-1470`；调用方 `server.ts:3016-3056` |
| 依赖精确？ | **是**。四元组 `projectId\0rootToken\0path\0identity` |
| 证据来源 | 持久化（记录）+ 实时（`identityOf(to)`） |
| 获取→使用 | 记录是历史，`to` 是本次移动后 |
| 过期窗口 | 跨会话 |
| 弱→强？ | 否（不触发破坏性操作），但**会**丢记录（去重） |
| 无法证明时 | `verified` 为空 → `'none'`（**这是"没迁移"，不是"确认不需要迁移"**） |
| 目标行为 | D02：三值化，"无法确认"必须保留原记录并报告，不能静默 `'none'` |

实测补充（`b05v2`，100 轮）：**79/100 的迁移发生在舍入身份上**——记录身份与目标精确 BigInt 不等，
但与目标的 number 身份相等。所以这条链"能跑通"，只是证明了自洽，不是证明正确。

### #9 hidden 消费与刷新（`classifyHiddenRecord` / `decideHiddenRefresh`）

| 项 | 内容 |
|---|---|
| 位置 | `apps/server/src/hidden.ts:106-118`、`hidden-refresh.ts:65-81` |
| 依赖精确？ | **是**。三份证据：`preIdentity`、`savedIdentity`、`postIdentity` |
| 证据来源 | `preIdentity`/`postIdentity` 实时；`savedIdentity` 来自 Provider 的提交侧证据 |
| 获取→使用 | 同一次保存内 |
| 过期窗口 | 保存过程内 |
| 弱→强？ | **否，而且是正面范例**：`:76` 明确"没有提交侧证据 → 不得用保存后同路径身份顶替" |
| 无法证明时 | 一律 `skip`（不刷新），并给出具体 reason 码（`no-save-identity` / `rebound` / `post-mismatch`） |
| 目标行为 | D04 的参考实现：**提交证据只能来自提交侧，不能事后从目标路径读** |

`hidden.ts:106-118` 的 `unverified` 分支与 `metadata.ts` 的 `unverified` **方向相反**：
隐藏侧"无法确认 → 继续隐藏"（保守），标注侧"无法确认 → 不显示"（也是保守，但方向相反）。
两者各自合理，但**必须在契约里写明方向**，否则统一改造时会被"顺手拉平"成一种。

### #10 结构变更资源锚（`structure-change.ts` + `assertMetadataAnchorMatches`）

| 项 | 内容 |
|---|---|
| 位置 | `structure-change.ts:305-446`（`ERR_ENTRY_SOURCE_CHANGED` / `ERR_ENTRY_TARGET_CHANGED`）、`server.ts:411-432` |
| 依赖精确？ | **是** |
| 证据来源 | 实时磁盘（源/目标锚）+ 客户端带回来的锚（**派生值**，不是身份） |
| 获取→使用 | 用户点击到请求到达之间（可长达分钟） |
| 过期窗口 | 用户思考时间 |
| 弱→强？ | **会**：锚匹配后直接进入源身份核对，而源身份核对用的是 number 口径 |
| 无法证明时 | `409 ERR_METADATA_TARGET_CHANGED` / `ERR_ENTRY_SOURCE_CHANGED` |
| 目标行为 | D03：锚是"比对条件"，真正的资格必须由 Host 用精确身份重新取得 |

`metadataAnchorOf`（`metadata.ts:67-75`）是 `sha256` 前 32 位，**只是前置条件**。
它不能被当成身份来源——这一点 INV-01 已写，本轮维持。

### #11 文件写入条件检查（`writeConditional`）

| 项 | 内容 |
|---|---|
| 位置 | `local-provider.ts:1582-1669`（`committedIdentity` 在 rename **前**取，`:1622-1630`） |
| 依赖精确？ | **是**。`contentVersion`（内容哈希）+ 提交身份 |
| 证据来源 | 提交侧（临时文件）+ 保存前读到的 `contentVersion` |
| 获取→使用 | rename 前后 |
| 过期窗口 | 目标路径在 rename 后被外部替换（`afterCommit` 窗口） |
| 弱→强？ | **否**，且实现正确：`:1579-1580` 明确"取不到时保持 `undefined`，绝不用目标路径的现有身份回填" |
| 无法证明时 | 不带 `identity`，调用方（`decideHiddenRefresh`）因此 `skip` |
| 目标行为 | D04 保持：提交证据 = 提交侧的精确身份；绝不事后回读 |

### #12 项目根连续性（`buildRootToken` / `rootTokenOf` / `inspectProjectRoot`）

| 项 | 内容 |
|---|---|
| 位置 | `path-safety.ts:241-252`（`buildRootToken`，全 BigInt）、`:261-272`（`rootTokenOf`，必须 `{bigint:true}`）、`root-status.ts:58-100` |
| 依赖精确？ | **是，而且已经是精确的** |
| 证据来源 | 实时磁盘 |
| 获取→使用 | 每次进入边界时 |
| 过期窗口 | 极短（无缓存） |
| 弱→强？ | 否 |
| 无法证明时 | `ERR_ROOT_CHANGED` / `UNAVAILABLE`（8.3 短路径也会落在这里） |
| 目标行为 | **保持原契约，不参与本轮统一**。`${dev}:${ino}:${birthtimeNs}` 全 BigInt，是仓库内的正确样板 |

**这一条必须原样保留**。任务书明确"项目根已有 BigInt 实现保持原契约"，理由不只是省事：
根令牌参与授权决策，任何改动都会波及 DR01 已验收的多窗口/多项目语义。

---

## 3. 四类用途与资格（阶段 D）

| 类 | 名称 | 回答的问题 | 允许的证据 | 不允许的证据 | 失败语义 |
|---|---|---|---|---|---|
| **D01** | 精确对象标识 | 磁盘此刻返回的是哪个 ID | 本次 `lstat`/`stat`/`handle.stat` 的**精确**值 | 历史记录、缓存、客户端自述 | 无（D01 只是事实，不授权） |
| **D02** | 持久化记录匹配 | 这条记录还对不对得上当前对象 | 精确 ID **或**历史 ID（须标记"可能是舍入值"） | —— | **三值**：匹配 / 不匹配 / 无法确认 |
| **D03** | 单次破坏性操作资格 | 我现在能不能动这个对象 | 本次操作内取得的精确 ID + 根连续性 + 路径边界 + 操作归属 | 历史 ID、对账结论、锚、客户端声明 | fail-closed：拒绝或 UNKNOWN |
| **D04** | 保存提交证据 | 这个对象是我这次写出来的吗 | 提交侧（rename 前）取得的精确 ID | 提交后回读目标路径 | 缺证据 → 不刷新任何历史记录 |

### D01 · 精确对象标识

精确定义：`ExactEntryIdentity = { dev: bigint, ino: bigint }`，规范化字符串见
`exact-identity-contract.md` §2。

**D01 的相等不等于对象连续性已证明。** 理由有三条，全部有据：

1. 文件 ID 可以被文件系统自由复用（Microsoft 文档明示）；
2. 序列号 16 位会回绕（`b08` 实测 `seqSpaceRemaining ≈ 65530`）；
3. hardlink 下两个路径本来就是同一个对象（`b06` 已验证），所以"同 ID"不蕴含"同路径同历史"。

因此 D01 只能回答"这一刻是谁"，不能回答"还是原来那个"。

### D02 · 持久化记录匹配

必须允许三值。类型上不能只有 `boolean`：

```ts
type RecordMatch =
  | { kind: 'match'; precise: boolean }   // precise=false 表示记录值可能是舍入值
  | { kind: 'mismatch' }
  | { kind: 'unprovable'; reason: 'io' | 'unsafe' | 'absent' | 'legacy-ambiguous' };
```

**`unprovable` 不得折叠成 `mismatch`**。当前 `reconcileTrash` 已经做到"看不清 ≠ 不存在"，
但 `metadataMigration` 的 `'none'` 把 `unprovable` 折成了"没迁移"，这是要修的。

### D03 · 单次破坏性操作资格

资格不是身份，是**六项条件的合取**，且必须在同一次操作内取得：

```
资格 = 精确对象身份(D01)
     ∧ 根连续性（rootToken 未变）
     ∧ 路径边界（resolveInBoundary 通过，无重解析点）
     ∧ 操作归属（占位/句柄是我们自己的）
     ∧ 读取有效期（取得时刻距使用时刻在允许窗口内）
     ∧ 竞争窗口已被显式接受（残余风险写进文档，不假装消除）
```

**旧身份无法单独取得破坏性操作资格。** 这不是洁癖：`b05v2` 已经证明 79% 的记录身份
与真实 ID 不一致，若允许"历史 ID → 直接搬"，等于允许"按一个可能对应别的对象的编号去搬文件"。

类型约束不能代替运行时检查：即使接口签名要求 `ExactEntryIdentity`，也无法阻止调用方
从一条历史记录构造它。因此 D03 的资格必须由一个**只能由本次读取产生**的值类型承载，
且该值不提供任何反序列化入口（见 `exact-identity-contract.md` §7 的 `FreshIdentity` 品牌类型）。

### D04 · 保存提交证据

保持提交侧语义，`writeConditional:1622-1630` 的位置是对的。要补的是两点：

1. 提交证据必须是精确身份（现在是 number）；
2. **证据缺失或连续性无法确认时，不能自动刷新旧历史记录**——`decideHiddenRefresh` 已实现，
   但 `metadata` 侧没有对应机制（保存后不刷新标注记录），这属于功能缺口，不是缺陷。

---

## 4. 结构性缺口（本轮新发现，按危险度排序）

| 编号 | 缺口 | 位置 | 后果 | 建议归属 |
|---|---|---|---|---|
| G-1 | **拒绝会留下孤儿 op 目录与 manifest** | `trashEntry` 先写 manifest（`:2694-2716`），源身份复核在其后（`:2719-2728`） | 目录项副作用未被描述为"零变更"；旧 `manifest.identity` 可在重试时被发现 | FIX-03 |
| G-2 | **没有临时文件清扫器** | `TRASH_TMP_RE` 只在 `:1028` 白名单里被"放过" | 崩溃残留永久存在，占用名字空间；`validateOpDir` 允许它们 | FIX-03 |
| G-3 | **`'none'` 把"无法确认"折成"没有迁移"** | `server.ts:3050` | 数据可用性问题的表现与"确实无需迁移"无法区分 | FIX-02 |
| G-4 | **`restoreEntry` 的 `expectedIdentity` 没有"精确/历史"标记** | `:2795` 签名 | 历史舍入值可进入 D03 | FIX-02 |
| G-5 | **`metadata` 与 `hidden` 对 `unverified` 的方向相反** | `metadata.ts:300-317` vs `hidden.ts:106-118` | 统一改造时容易被"拉平" | FIX-02（文档+测试锁定） |
| G-6 | **`writeConditional` 临时文件名无随机量** | `:1615` `.ws-tmp-${pid}-${Date.now()}` | 同毫秒同目录并发可共用路径 | FIX-03（低优先级，需先证明可达） |

---

## 5. 明确不做的事

| 不做 | 理由 |
|---|---|
| 把 `rootToken` 并入文件身份 | 根身份参与授权，且已是精确实现；合并会改变 DR01 语义 |
| 把 `SessionIdentity` 改成 `dev:ino` | 会话身份是"进程内归属于哪个资源"，不是"磁盘上是哪个对象" |
| 把 `opId` 改成身份 | `opId` 是幂等键，必须由客户端重放同一个值；与对象无关 |
| 把 Shell 的 `identityOf(mark)` 一起改 | 它是 `projectId + path` 的路径键（`unsaved-marks.ts:219`），与文件系统无关 |
| 把 `workspaceKey` 当成身份 | 它是多窗口作用域，不是磁盘对象 |
| 让 `metadataAnchorOf` 承担身份职责 | 它是 sha256 前 32 位，**只是前置条件** |
