# FS-IDENTITY-FIX-02A · 生产身份数据流矩阵

> 本文件回答一个问题：**这一轮到底把哪些身份读取改成了无损，哪些还没有。**
> 结论先说：内部短生命周期核验（临时文件、排他占位、内部标记文件）已经全部走 bigint；
> 一切会**离开进程**或**落盘**的身份仍然是旧的 `dev:ino` 文本，本轮刻意不动。
>
> 读法：`Stats 类型` 一列写的是**当前代码实际用的读取方式**；`本轮` 一列的
> `已接线` / `FIX-02B` 是唯一的进度凭据，不要从函数名推断。

---

## 0. 先排除一个同名陷阱

`packages/storage/local-provider.ts` 的 `identityOf(path)` 是**文件对象身份**；
`apps/shell/src/state/unsaved-marks.ts:219` 的 `identityOf(mark)` 是
`JSON.stringify([projectId, path])` —— **路径键**，与磁盘对象无关。

本轮的修改只发生在 `packages/storage/**`，**没有**触达 Shell 那一侧。
"按名字批量替换"会把路径键改成 bigint 对，那是纯粹的破坏。

---

## 1. 本轮改动总览

| 类别 | 入口 | 变化 |
|---|---|---|
| 读取适配层（新增） | `readPathIdentity` / `readHandleIdentity` / `identityFromStats` | 只读 `{ bigint: true }`，失败分五类 |
| 内部比较类型 | `EntryIdentity` | 由 `{dev:string,ino:string}` 改为 `ExactEntryIdentity`（bigint） |
| 内部比较函数 | `sameEntryIdentity` | 改为 `sameExactIdentity`（无 `Number()`） |
| 兼容降级 | `legacyIdentityText()` | 唯一的 `Number()`，只用于写盘/对外文本 |
| 已接线（无损） | 8 处读取 + 4 处比较 | 见 §2 |
| 未接线（保持旧口径） | 11 处格式化点 | 见 §3 |

`local-provider.ts` 对基线：**+136 / −49**。

---

## 2. 已接线的入口（本轮无损）

判定标准：身份只在本进程内用于"这是不是我刚创建/核验过的那个对象"，
**从不离开进程**，也**不写入任何持久化介质**。

| # | 入口 | 读取方式 | Stats 类型 | 经过 number | 内部短生命周期 | 对外返回 | 持久化 | 破坏性操作 |
|---|---|---|---|---|---|---|---|---|
| 1 | `writeOwnFileAtomically`（临时文件身份） | `readHandleIdentity(handle)` | BigIntStats | 否 | 是 | 否 | 否 | 否（只是采集） |
| 2 | `writeOwnFileAtomically`（当前目标身份） | `lstat(abs,{bigint:true})` | BigIntStats | 否 | 是 | 否 | 否 | 是（决定是否 rename） |
| 3 | `tmpFileStillOwned` | `lstat(abs,{bigint:true})` + `nlinkAsNumber` | BigIntStats | 否（仅 nlink 显式转换） | 是 | 否 | 否 | 是（rename 前最后一道） |
| 4 | `discardTmpFile` | `lstat(abs,{bigint:true})` | BigIntStats | 否 | 是 | 否 | 否 | 是（可能 unlink） |
| 5 | `readPlainFileSafely`（标记 / 清单读取） | 路径 + 句柄**各读一次**并比对 | BigIntStats | 否 | 是 | 否 | 否 | 否（只读） |
| 6 | `prepareTrashRoot`（回收区目录身份） | `lstat(abs,{bigint:true})` | BigIntStats | 否 | 是 | 否 | **写盘时降级**（见 §4） | 是 |
| 7 | `ensureGitignore`（既有 `.gitignore` 的身份） | `lstat(abs,{bigint:true})` | BigIntStats | 否 | 是 | 否 | 否 | 是（可能替换） |
| 8 | `reservePlaceholderOwned` | `readHandleIdentity(handle)` | BigIntStats | 否 | 是 | 否 | 否 | 是（建立占位） |
| 9 | `probeReservation` | `lstat(abs,{bigint:true})` | BigIntStats | 否 | 是 | 否 | 否 | 是（决定拒绝/继续） |
| 10 | `releaseReservation` | `lstat(abs,{bigint:true})` | BigIntStats | 否 | 是 | 否 | 否 | 是（可能 unlink） |
| 11 | `ensureReservationOwned` | 复用 #9 / #8 | BigIntStats | 否 | 是 | 否 | 否 | 是（放行 rename） |
| 12 | `moveEntry` 的 `reservationState` / `reserveExclusive` | `lstat` / `readHandleIdentity` | BigIntStats | 否 | 是 | 否 | 否 | 是（移动 / 覆盖） |
| 13 | `trashEntry` / `restoreEntry` 的占位段 | 复用 #8–#11 | BigIntStats | 否 | 是 | 否 | 否 | 是 |

**这些入口改造前后的行为差异只有一个**：两个不同的 64 位 `ino` 不再可能因为
`String(number)` 舍入而被判成同一个对象。其余判定顺序、错误码、UNKNOWN /
REJECTED 语义、清理策略全部未变（33 个历史套件 + 全量 p0 为证）。

---

## 3. 未接线的入口（本轮保持旧口径，FIX-02B 切换）

判定标准：身份**离开进程**（对外返回）或**落盘**（配置 / 记录 / 清单 / 标记）。
这些位置一旦改口径，就会同时改变协议与持久化编码，必须整批切换。

| # | 入口 | 读取方式 | Stats 类型 | 经过 number | 内部比较 | 对外返回 | 持久化 | 破坏性操作 | 本轮 |
|---|---|---|---|---|---|---|---|---|---|
| 14 | `identityOf(path)` | `lstat(path)` | **number** | **是** | 否 | **是**（`string \| null`） | 间接（配置记录来源） | 否 | FIX-02B |
| 15 | `entryFacts(path).identity` | `lstat(abs)` | **number** | **是** | 否 | **是** | 否 | 否 | FIX-02B |
| 16 | `writeConditional` 的 `committedIdentity` | `lstat(tempPath)` | **number** | **是** | 否 | **是**（`SaveResult.identity`） | 否 | 否 | FIX-02B |
| 17 | `moveEntry` 的结果确认 | `lstat` × N | **number** | **是** | 是（对 `expectedIdentity` 字符串） | 是 | 否 | 是（判定 moved/ambiguous） | FIX-02B |
| 18 | `trashEntry` 的源对象复核（`${again.dev}:${again.ino}` vs `expectedIdentity`） | `lstat` | **number** | **是** | 是 | 否 | 是（记录） | 是（rename 前） | FIX-02B |
| 19 | `objectMatchesIdentity` | `lstat` | **number** | **是** | 是 | 否 | 是（记录） | 是（决议 UNKNOWN） | FIX-02B |
| 20 | `payloadStillMatches` | `lstat` | **number** | **是** | 是 | 否 | 是（清单+记录） | 是（rename 前） | FIX-02B |
| 21 | `restoreEntry` 的 payload 身份核对 | `lstat` | **number** | **是** | 是 | 否 | 是 | 是 | FIX-02B |
| 22 | `trashPayloadFacts` | `lstat` | **number** | **是** | 否 | **是**（对账用） | 是（对账） | 否（只读） | FIX-02B |
| 23 | `verifyRestoreSourceReadOnly` 的清单身份 | 读文本 | — | 否 | 是（字符串） | 否 | 是（清单） | 是（拒绝恢复） | FIX-02B |
| 24 | `.ws-internal` 内容 | 由 #6 降级 | — | **是**（`legacyIdentityText`） | 是 | 否 | **是** | 是 | **FIX-02B**（本轮字节不变） |

### 3.1 为什么这 11 处必须一起切

`identityOf()` 返回的字符串会被写进 `workspace.json` / hidden 记录 / metadata /
回收记录；`writeConditional` 的 `committedIdentity` 会被拿去与 `identityOf()` 的返回值
**逐字比较**；`trashEntry` 的 `expectedIdentity` 来自这些记录，又在 `objectMatchesIdentity`
里与 `identityOf()` 口径的读数比较。

如果只改其中一处（例如只让 `identityOf()` 输出 `wsid1:`），立刻会出现：

- 提交证据与 `identityOf()` 不再相等 → 隐藏/元数据刷新把"无变化"判成"对象已换"；
- 旧记录（`dev:ino`）与新读数（`wsid1:`）永不相等 → 回收记录全部 `conflicted`；
- 清单与记录口径不一致 → `restoreEntry` 一律 `ERR_TRASH_STATE_CONFLICT`。

这正是任务书 §7 禁止的"只有部分入口开始输出 `wsid1`"。所以本轮**一处都不动**，
并把它们列进 `fix-02b-cutover-plan.md` 作为一个整体单元。

---

## 4. 唯一的兼容降级点：`legacyIdentityText()`

```ts
// packages/storage/exact-identity-reader.ts
export function legacyIdentityText(identity: ExactEntryIdentity): string {
  return `${legacyComponentText(identity.dev)}:${legacyComponentText(identity.ino)}`;
}
function legacyComponentText(value: bigint): string {
  return String(Number(value));   // 与旧代码 String(numberStats.ino) 逐字节相同
}
```

三条纪律（代码注释里也写死了）：

1. **只能用于写盘或填对外字段**，不得用于任何比较或归属判定；
2. 新代码不得用它生成"身份证据"；
3. FIX-02B 切换编码时整段删除。

它存在的唯一理由是：`prepareTrashRoot` 既要**精确核验**（内部比较），又要
**写出与旧版本逐字节相同的标记**（持久化兼容）。用同一次 bigint 读取派生两者，
就避免了 B05 禁止的"为同一个核验动作做两次独立路径读取"。

**已知代价**：`.ws-internal` 里的目录身份文本仍然是有损的（`ino` 超过 `2^53-1` 时被
舍入）。因此"目录被复制/移动"的检测在极端情况下可能漏判——这是 `RISK-FS-IDENTITY-01`
的一部分，**本轮没有关闭它**，只是把它的影响范围从"内部对象核验"收缩到"标记文本"。

---

## 5. 身份读取方式对照（改造前 / 改造后）

| 场景 | 改造前 | 改造后 |
|---|---|---|
| 路径读取 | `lstat(path)` → `String(stats.dev)` | `lstat(path, {bigint:true})` → `identityFromStats` |
| 句柄读取 | `handle.stat()` → `String(stats.dev)` | `handle.stat({bigint:true})` → `identityFromStats` |
| 比较 | 两个十进制字符串 `===` | 两个 bigint 逐字段 `===` |
| 失败 | 抛异常 / 恒有值 | 五类原因（`not-found` / `permission` / `io` / `unusable` / `no-bigint-stats`），**失败不带身份** |
| 非身份字段（`size`/`nlink`） | 直接是 number | bigint，经 `sizeAsNumber` / `nlinkAsNumber` 显式转换，超界返回 `null` |

`size` / `nlink` / `mtime` / 文件类型的行为**没有变化**：已接线的 13 个入口里
没有任何一个用 `size` 做判定（`payloadStillMatches` 比 size，但它属于 §3 的未接线清单）；
`nlink` 只在 #3 / #5 用于 `=== 1`，经显式转换后语义相同。

---

## 6. 尚未消除的 number 身份路径（如实清单）

以下位置**今天仍然会把 `ino` 送进 double**，本轮**没有**消除：

1. `identityOf()`（`local-provider.ts:1816`）
2. `entryFacts()`（`:1873`）
3. `committedIdentity`（`:1712`）
4. `moveEntry` 的结果确认（`:2441`、`:2472`）
5. `trashEntry` 的 `sourceIdentity` / 源复核（`:2743`、`:2808`）
6. `objectMatchesIdentity`（`:1184`）
7. `payloadStillMatches`（`:1214`）
8. `restoreEntry` 的 payload 身份（`:2939`）
9. `trashPayloadFacts`（`:3102`）
10. `legacyIdentityText()` 自身（`:1081` 调用点，标记文本）
11. `verifyRestoreSourceReadOnly` 的清单身份比较（字符串，来源同 #1，`:1007`）

**不得**把本轮的结论表述成"生产身份已全部无损"。准确的表述是：

> Provider 的**内部短生命周期归属核验**（临时文件、排他占位、内部标记文件）已经
> 不再经过 number；**对外返回与持久化身份**仍然是旧的 `dev:ino` 文本，其中 `ino`
> 超过 `2^53-1` 时仍会舍入。

---

## 7. FIX-02B 切换矩阵（提交给下一轮）

| 入口 | 本轮是否已无损 | 对外编码是否切换 | 后续消费者 | FIX-02B 切换要求 |
|---|---|---|---|---|
| `identityOf` | 否 | 否 | `server.ts`（hidden/metadata/trash 记录来源）、`trashPayloadFacts` 对账 | 输出改 `encodeExactIdentity`，同时给旧记录三条兼容读取路径 |
| `entryFacts.identity` | 否 | 否 | 树节点、回收前检查 | 同上；`EntryFacts` 增加编码版本字段需协议批准（D-4） |
| `committedIdentity` | 否 | 否 | 隐藏刷新、元数据锚、客户端 | 与 `identityOf` **同批**切换，否则提交证据与实时读数不相等 |
| `objectMatchesIdentity` | 否 | 否 | 回收 UNKNOWN 决议 | 改用 `matchRecord`（三值），`unprovable` 不得折叠成 `mismatch` |
| `payloadStillMatches` | 否 | 否 | 恢复前最终复核 | 同上 + 保留字节数三方一致 |
| `trashEntry.expectedIdentity` | 否（入参来自记录） | 否 | 回收记录、清单 | 入参改为 `ParsedIdentity`，`legacy-unsafe` 一律拒绝（不得 match） |
| `restoreEntry.expectedIdentity` | 否 | 否 | 恢复记录 | 同上 |
| `trashPayloadFacts` | 否 | 否 | 启动对账、`conflicted` 判定 | 输出精确编码；旧记录用 `parseStoredIdentity` 三值匹配 |
| `.ws-internal` | 否 | 否 | 回收区初始化 | 带编码版本前缀（`wsid1:`），旧标记按 `matchRecord` 判定；**不得**自动批量重写 |
| 清单 `manifest.identity` | 否 | 否 | `verifyRestoreSourceReadOnly` | 同上；schema 变更需 D-3 批准 |
| hidden / metadata 记录 | 否 | 否 | 隐藏刷新、锚 | 与 `identityOf` 同批；锚失效需按 D-4 允许安全失效 |

切换顺序（依赖决定）：
`identityOf` → `committedIdentity` → `objectMatchesIdentity` / `payloadStillMatches` →
回收/恢复入参 → `trashPayloadFacts` → `.ws-internal` / 清单 → hidden / metadata。
**任何一步单独上线都会造成口径不一致**，因此必须作为一次完整的兼容单元发布。
