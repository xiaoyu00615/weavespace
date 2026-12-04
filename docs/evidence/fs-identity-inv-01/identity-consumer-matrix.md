# 身份消费者矩阵（FS-IDENTITY-INV-01 / 阶段 A）

> 基线：`5123e6840452917abfe82e6fdc700f5ab5e0519f`（分支 `wip/fs-identity-inv-01`，父分支 `wip/ui-f03-b4-04-01-dr01-final-acceptance`）
> 全部行号对应该基线，未做任何生产代码修改。

## 0. 先区分八种"身份"，它们不能互换

仓库里出现 `identity` 字样至少八种含义。把它们当成同一个概念，是这一轮最容易犯的错。

| # | 概念 | 真实载体 | 生产实现 | 能否跨删除/重建/重启长期保存 | 用途 |
|---|---|---|---|---|---|
| 1 | 路径身份 | 项目内相对路径字符串 | `entry-name.ts` `sameEntryPath` | 能，但**不证明对象** | 定位"哪一行" |
| 2 | 文件系统对象身份 | `${dev}:${ino}`（number Stats） | `local-provider.ts:399-405` `identityOfStats` | 能，但**可能丢精度**（见 §2） | 判断"还是不是当初那个对象" |
| 3 | 项目根身份 | `${dev}:${ino}:${birthtimeNs}`（**BigInt** Stats） | `path-safety.ts:241-252` `buildRootToken` | 能，且精确 | 判断"项目根是否被替换" |
| 4 | 文件内容版本 | `sha256:<hex>` | `local-provider.ts:370-372` `contentVersionOf` | 能，只证明字节相同 | 乐观并发控制 |
| 5 | 业务操作身份 | `opId`（`op-[A-Za-z0-9-]{8,80}`） | `project-intents.ts` / 回收记录 | 能（幂等键） | 重放与幂等 |
| 6 | 文档会话身份 | `SessionIdentity{resourceId, providerId, path}` | `packages/document/document-service.ts:66-67,325-337` | 仅进程内 | 会话归属与冲突检测 |
| 7 | 持久化历史记录身份 | 配置里 `metadata[].identity` / `hidden[].identity` / `trash[].identity` | `store/config.ts` | 能（长期） | 把"历史记录"绑到"某个对象" |
| 8 | 临时占位所有权 | 占位文件的 `EntryIdentity`（`dev:ino`，内存中） | `local-provider.ts:1186,1220-1244` | 仅本次操作 | 证明"这个 0 字节占位是我的" |

两条关键结论：

- **#2 与 #3 用了两套编码**：#3 走 `{ bigint: true }`（`path-safety.ts:257` 注释明确写了"number 模式会丢精度"），#2 走默认 number Stats，再 `String(...)`。同一个仓库里对"身份精度"有两套标准。
- **#5/#6/#7/#8 都不是文件系统对象身份**：`opId` 是幂等键、会话身份是进程内归属、记录身份是历史绑定、占位身份是短生命周期所有权。任何"统一 identity"的方案如果把它们合并，会把幂等与授权语义一起改掉。

## 1. 文件对象身份的唯一生产点

| 入口 | 实现 | 是否 BigInt | 输出形状 |
|---|---|---|---|
| `StorageProvider.identityOf(path)` | `local-provider.ts:1718-1732`，`lstat` + `String(s.dev):String(s.ino)` | 否 | `"dev:ino"`（十进制字符串） |
| `StorageProvider.entryFacts(path).identity` | `local-provider.ts:1786-1791`，`lstat` + `${info.dev}:${info.ino}` | 否 | 同上 |
| `moveEntry` 源/目标核对 | `local-provider.ts:2139-2140, 2187, 2207, 2354, 2385, 2519` | 否 | 同上 |
| `trashEntry` / `restoreEntry` / `trashPayloadFacts` | `local-provider.ts:2656-2657, 2721, 2756, 2771, 2852` | 否 | 同上 |
| `writeConditional` 的 `committedIdentity` | `local-provider.ts:1624-1630`（rename 前对**临时文件**取身份） | 否 | 同上 |
| 回收区内部标记 / 清单 | `local-provider.ts:686, 940, 1049` | 否 | 同上 |
| **项目根令牌** | `path-safety.ts:261-272` `rootTokenOf` → `statSync(..., {bigint:true})` | **是** | `"dev:ino:birthtimeNs"` |
| **项目根可用性探测** | `project-registry/root-status.ts:58-100` | **是** | 同上 |

`identityOfStats` 的输入类型写成 `dev: number | bigint`，注释说"Windows 上 ino 可能以 number 或 bigint 出现，统一按字符串比较"。这句话**只对"同一个入口内部自洽"成立**：它没有保证 number 与 bigint 两条路径给出同一个串（实测不等，见 §2）。

## 2. 实测：number 与 bigint 两条路径**不**等价

同一台机器（Windows 10.0.26200.9974 / Node v22.22.2 / C: NTFS，卷序列号 `0x8eface42` = 2398801474）对一个真实文件同时取六种入口，结果一致（`logs/b01-*.json`）。但对 20000 个真实新文件做批量扫描时（`logs/b01b-2026-12-04T04-13-35-884Z-7b86ed16.json`）：

- 54 个（0.27%）的 `ino` 落在 `Number.MAX_SAFE_INTEGER` 之上；
- **37 个（0.185%）的 `String(number)` 与 BigInt 精确值不同**，例如：

| BigInt 精确值 | Provider 实际拿到的 number | 差值 |
|---|---|---|
| 14355223814084013 | 14355223814084012 | −1 |
| 17451448557901283 | 17451448557901284 | +1 |
| 128634064358607432 | 128634064358607420 | −12 |
| 88946092642404940 | 88946092642404940 | 0（该值恰好可表示） |

也就是说：**大约每 540 个新文件就有 1 个，写进配置/回收记录/隐藏记录的"身份"不是这个文件的真实 ID。**

## 3. 消费者矩阵

风险列按"错判后会发生什么"排序：`破坏` = 误移动/误删/覆盖用户文件；`数据` = 标注/隐藏记录绑错或丢失；`可用` = 误拒或误报。

| # | 业务 | 身份生产者 | 身份消费者 | 获取时点 | 作用域 | 失败处理 | 错判后果 | 风险 |
|---|---|---|---|---|---|---|---|---|
| 1 | 结构变更（改名/移动） | Host `readSourceIdentity` → `identityOf`（`server.ts:2955-2956`） | `moveEntry` 两处核对（`:2139,:2519`）+ `verify()`（`:2385`） | 屏障内、副作用前 + rename 前 | 项目 + 根令牌 + 相对路径 | 读失败→`ERR_ENTRY_IDENTITY_UNVERIFIED`；不等→`ERR_ENTRY_SOURCE_CHANGED`；无法确认→`UNKNOWN` | 把**替换对象**当成原对象搬走；`verify` 误判成功还会掩盖"目标已被外部替换" | **破坏** |
| 2 | 回收（移入回收区） | `entryFacts().identity`（`server.ts:3160-3169`）→ 记录 | `trashEntry` 的 `expectedIdentity`（`:2656-2657,:2721`） | 屏障内、占位前 + rename 前 | 同上 + `opId` | 不等→`REJECTED`；无法确认→`UNKNOWN` | 把外部重建的同名文件搬进回收区（用户以为文件被删） | **破坏** |
| 3 | 临时占位所有权 | `open(target,'wx')` 后 `handle.stat()`（`:2319`） | `reservationState`（`:2270-2278`）、`releaseReservation`、`probeReservation` | 占位建立后 | 本次操作内存态 | `foreign`→拒绝且绝不删除；`missing`→可重新占位 | 删除/覆盖外部同名对象（"0 字节占位"外观可伪造） | **破坏** |
| 4 | 内部标记/清单写入 | 目录 `lstat` 身份（`:1011`） | `writeOwnFileAtomically` 的 `expectCurrent`（`:586-592`）、`tmpFileStillOwned`（`:513-524`） | 写标记前 + rename 前 | `.weavespace` 内部 | 不一致→`ERR_TRASH_UNAVAILABLE`，只清理自己的临时文件 | 外部对象顶替 `.ws-internal`，之后清理越界 | **破坏** |
| 5 | 回收对账 | `trashPayloadFacts` / `entryFacts`（`trash.ts:160-234`） | `reconcileTrash` 三处比较（payload / source / target） | 每次列表/恢复前 | `opId` + 根令牌 | 不一致/异常→`conflicted`（**绝不** `missing`） | 把外物认成自己的 payload → 恢复时搬错对象；或把"已完成"误判为未发生 | **破坏** |
| 6 | 恢复 | 记录 `identity` | `restoreEntry` 的 `expectedIdentity`（`:2798-2860`） | 恢复前 | `opId` + 目标路径 | 不等→拒绝；目标已存在→拒绝 | 把替换过的 payload 恢复到用户路径 | **破坏** |
| 7 | 隐藏（可见性） | `identityOf`（`server.ts:2868-2894` 写入记录） | `classifyHiddenRecord` / `markVisibility`（`hidden.ts:106-118,149-200`） | 设置时 + 每次读目录 | projectId + 根令牌 + 路径 | `null`→`missing`；异常→`unverified`（**继续隐藏**） | 新对象被误判 `active` → 用户新文件被"继承"隐藏 | 数据/可用 |
| 8 | 隐藏刷新（保存后） | `writeConditional` 的 `committedIdentity`（`:1624-1630`） | `decideHiddenRefresh`（`hidden-refresh.ts:65-81`） | 保存前 / 提交侧 / 保存后 | 同上 | 任一证据缺失→`skip` + 原因 | 把替换对象绑到旧隐藏记录（`rebound` 被吞） | 数据 |
| 9 | 资源元数据（标注/标签/颜色） | `identityOf`（`server.ts:2300-2324`） | `classifyMetadataRecord` / `markMetadata`（`metadata.ts:300-317,374-422`） | 设置时 + 每次读目录 | projectId + 根令牌 + 路径 | `unverified`→**不显示**（宁可少标注） | 旧标注套到新对象 | 数据 |
| 10 | 资源锚（编辑会话前置条件） | `metadataAnchorOf({projectId,path,rootToken,identity})`（`metadata.ts:67-80`） | 写入/改名/移动前的锚比对（`structure-change.ts:365-373`、`server.ts:2334-2340`） | 打开对话框/发起请求时 | 同上 | 不等→409 / `ERR_ENTRY_SOURCE_CHANGED` | 误拒（可用性）；或写入已替换对象（若比对被绕过） | 数据/可用 |
| 11 | 元数据迁移（结构变更后） | `identityOf(to)`（`server.ts:3037`） | `commitMetadataRelocate`（`file-store.ts:1414-1470`） | **磁盘已变更之后** | projectId + 根令牌 + 路径 + 身份四元组 | 读不到/不等→该条不迁移；整体异常→`metadataMigration:'failed'` | 标注跟着错误对象走；或记录被静默丢弃（`'none'`） | 数据 |
| 12 | 项目根身份 | `rootTokenOf`（bigint） | `inspectProjectRoot`（`root-status.ts:58-100`）、`assertRootContinuity`（`path-safety.ts:283-299`）、记录 `rootToken` | 注册时 + 每次 C0–C4 检查点 | 项目根 | 不连续→`ERR_ROOT_CHANGED`，拒绝读写 | 根被删除重建后仍当同一项目（授权边界） | 授权边界 |
| 13 | 文档会话身份 | `SessionIdentity`（`document-service.ts:66-67`） | `identityFor` / 冲突检测（`:325-337`） | 打开会话时 | 进程内 + `resourceId` | 冲突→`conflict` | 与文件对象身份**无关**；混用会把会话冲突当成文件替换 | 语义混淆 |
| 14 | Shell 未保存标记 | `projectId:path`（`apps/shell/src/state/unsaved-marks.ts:219`） | 标记计划（`unsaved-mark-plan.ts`） | 编辑时 | 项目 + 路径 | 与磁盘无关 | 与文件身份**无关**（是标记键）；不得拿来当"对象连续性"证据 | 语义混淆 |

## 4. 三条结构性观察

### 4.1 "身份相等"被当成"对象连续"的充分条件

`sameEntryIdentity` 只比较 `dev` 与 `ino`。**同一个 dev:ino 在语义上只说明"同一 inode 编号"**，不说明：

- 期间对象没有被删除重建（NTFS 会复用 MFT 记录号，只递增 sequence；sequence 恰好是低 16 位）；
- 期间没有跨设备/跨卷的重新挂载；
- 编号本身是精确的（number Stats 会丢低位）。

注释里已经承认"它不是授权凭据，也不能当作绝对防伪"（`local-provider.ts:262-263`），但**下游消费者全部按"相等即可信"使用**：`classifyHiddenRecord`、`classifyMetadataRecord`、`reconcileTrash`、`reservationState`、`verify()` 都是"相等 → 放行"。

### 4.2 所有比较都在"读之后、用之前"没有二次确认

`identityOf` 与随后的 `rename`/`unlink` 之间始终存在 TOCTOU 窗口。代码已用"两处核对 + 占位"把窗口压到最小（`moveEntry` 10c/10d、`trashEntry` step 10），但没有消除；注释如实写明了（`:2609-2610`、`:2065-2068`）。

### 4.3 无法获取身份时的 fail-closed 不一致

| 消费者 | 读不到身份时 | 是否 fail-closed |
|---|---|---|
| `moveEntry` / `trashEntry` | `ERR_ENTRY_IDENTITY_UNVERIFIED` / `REJECTED` | 是 |
| `classifyMetadataRecord` | `unverified` → 不显示 | 是（不声称） |
| `classifyHiddenRecord` | `unverified` → **继续隐藏** | 是，但方向相反（宁可少显示） |
| `verify()` | `ambiguous` → `UNKNOWN` | 是 |
| `reconcileTrash` | `conflicted` | 是 |
| `reclaimStaleTrash`（未展开） | 需逐条核对 | 待查 |

方向不同是有意的（隐藏宁可多藏、标注宁可少显示），但不能据此认为"所有消费者都能容忍身份噪声"：破坏类操作（1–6）一旦误判就是数据损失。

## 5. 本轮新增的旁证：写临时文件的命名不是唯一的

`local-provider.ts:1615`：

```ts
tempPath = join(parentDir, `.ws-tmp-${process.pid}-${Date.now()}`);
```

同一进程、同一毫秒、同一目录的两次 `writeConditional` 会得到**同一个临时路径**。当前文档保存是否可能并发到这个程度，本轮未验证（不属于身份机制），但如果成立，会以"内容互相覆盖"的形式表现为另一种"对象身份正确、内容错误"的事故。记为待验证项，不作为本轮根因。

---

## 附录 · 勘误（由 FS-IDENTITY-DESIGN-01 追加）

原文保留。以下两条必须与原文一起读：

| 编号 | 原文位置 | 问题 | 修正 |
|---|---|---|---|
| C-01 | §"NTFS 会复用 MFT 记录号…" | 写成"sequence 恰好是**低** 16 位" | **位段写反**。序列号是**高** 16 位，MFT 记录号是**低** 48 位（实测 `0x12_0000001c0abf` → 序列号 `0x12`=18、记录号 `0x1c0abf`=1837759；权威资料同） |
| C-11 | §"`reclaimStaleTrash`（未展开）" | 生产代码里**没有**这个函数 | 实际对应实现是 `reconcileTrashAtBoot` + `reconcileTrashRecord`（`server.ts:1466-1531`），共三处调用：启动 `:1526`、列表 `:1931`、操作重放 `:3349` |

另外补一条本轮新发现：仓库里存在**两个同名 `identityOf`**——

- `packages/storage/local-provider.ts`：文件对象身份（`dev:ino`）；
- `apps/shell/src/state/unsaved-marks.ts:219`：`JSON.stringify([projectId, path])` 的路径键。

任何"统一 identity"的改造都不能按名字批量替换，否则会把 Shell 的未保存标记通道一起改掉。

完整的 12 个消费者逐条判定（含获取时点、过期窗口、弱证据能否进入强资格入口）
见 `docs/evidence/fs-identity-design-01/identity-eligibility-matrix.md`。
