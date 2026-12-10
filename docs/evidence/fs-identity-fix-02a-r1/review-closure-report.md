# FS-IDENTITY-FIX-02A-R1 · 独立复审问题收口报告

> 复审提出的两条问题**都成立**，本轮把它们当作缺陷修，而不是当作文档补充：
>
> 1. `prepareTrashRoot()` 在目录身份不一致时**覆盖**了 `.ws-internal` —— 违反已批准的 D-2；
> 2. `readPathIdentity()` **没有进入生产调用链** —— "Provider 路径读取已验证"当时没有证据。
>
> 第二条是本轮最值得记的一点：上一轮报告里那张"已接线 13 处"的表描述的是
> `lstat(..., { bigint: true }) + identityFromStats` 这种**内联写法**，而测试打的是
> 一个没人调用的导出函数。**测试通过 ≠ 生产使用**。

- 基线：`b95dea81f9dc185fcbe9f8a9b88fe2f5fec2719f`（FIX-02A 最终提交）
- 分支：`wip/fs-identity-fix-02a-r1-review-closure`
- 冻结 main：`79b99e53ed218e06ece85c49af70d4cd2385ac3a`（未动）

---

## 1. 结论

| 复审问题 | 事实认定 | 处理 | 证据 |
|---|---|---|---|
| D-2 未严格落实 | **成立**。`row.identity !== identityText` 时调用 `writeOwnFileAtomically` 重写标记 | 改为 fail-closed：标记逐字节保留、连临时文件都不建 | Suite 141 T1-01/T1-02、Suite 90 R1-02d |
| Provider 路径读取判别力 | **成立**。`readPathIdentity` 生产调用点为 **0** | 10 处路径读取全部改走该入口；删除内联 bigint lstat | T2-01 结构闸门、T2-02 行为、P01b 变异 |

没有改动 `exact-identity.ts`（SHA 仍 `3b8fc607…`）与读取适配层的代码
（SHA 仍 `1919974f…`）：本轮改的是**调用方**和一处**判定分支**，不是身份模型。

---

## 2. 问题一：`.ws-internal` 被自动覆盖（违反 D-2）

### 2.1 事实

FIX-02A 的 `prepareTrashRoot()` 里这段：

```ts
if (row.identity !== identityText) {
  // 目录身份变化 = 项目被复制/移动过（文件也一起搬了）。更新标记，但不放弃防伪：
  // 真正被依赖的是 payload 的 dev:ino。
  const updated = await writeOwnFileAtomically(faults, ownerAbs, TRASH_OWNER_MARKER,
                                               markerContentOf(identityText), marker.identity);
  if (!updated.ok) return fail(updated.errorCode);
}
```

它把"标记里的目录身份"当成可自愈的缓存。但那份字符串是**唯一一份**记录
"这个 `.weavespace` 属于哪个目录实例"的历史证据；一旦覆盖，就再也无法回答
"这份回收区是跟着项目复制过来的，还是被外部塞进来的"。

D-2 的原文是"不自动升级、不覆盖、不删除原始历史身份"。这段代码三个词全踩：
它自动（无需人工确认）、升级（换成新的精确值）、覆盖（原地替换标记）。

### 2.2 修复

```ts
if (row.identity !== identityText) return fail('ERR_TRASH_UNAVAILABLE');
```

配套保证：

- 不调用任何写入路径，**连临时文件都不建**（`writeOwnFileAtomically` 会先 `open('wx')`）；
- 标记字节与 inode 都不变；
- 已经存在的 payload / opId 目录一个不动（D-6：归属不明的对象保留并报告）；
- 不引入 `identityLegacy` 字段，不改配置 schema。

### 2.3 代价：复制后的项目回收不可用（必须说清）

这是**有意的可用性取舍**，不是遗漏：

- 项目根被复制/移动 → 副本的 `.weavespace` 目录是新的 inode，与标记里的身份不符 →
  副本上**所有新的回收操作**都会 `ERR_TRASH_UNAVAILABLE`；
- 恢复（restore）也不比较标记身份，但它在副本里同样会失败：每个 payload 的
  `dev:ino` 必须等于记录值，而复制出来的对象必然是**新 inode** → `ERR_TRASH_STATE_CONFLICT`；
- 本层**不提供**"重新认领"入口（那需要一个新的、显式的产品动作，属于 D-2 的延伸决策，
  不在本轮授权范围）。后果是：副本的回收区需要人工处理 `.weavespace` 才能恢复使用。

两条路径都以"拒绝"收场，而不是以"改写历史把它修好"收场——这正是 D-2 的选择。
**这一点需要产品确认**（见 §6）。

### 2.4 为什么不选"保留标记但仍继续回收"

那样确实能让功能继续可用，但等于承认"这份回收区可能不是我们的"却照样往里写：
副本里的 `<opId>` 目录名、清单、payload 都会与本地记录混在一起，而出错的时机
是若干天后的对账。相比之下，"当场拒绝 + 不动任何字节"是唯一可解释的状态。

---

## 3. 问题二：`readPathIdentity` 没有进入生产调用链

### 3.1 事实（复审说对了）

```bash
$ grep -rn "readPathIdentity" packages apps --include=*.ts | grep -v exact-identity-reader.ts
（空）
```

生产侧当时是 10 处**内联**写法：`const info = await lstat(abs, { bigint: true });`
再 `identityFromStats(info)`。语义与适配层等价，但意味着：

- 适配层只是"给测试用的辅助函数"，删掉它生产照样跑；
- 测试打在适配层上，**不能**证明 Provider 用了它；
- 变异 P01（把适配层退回 number）只能咬住 E01（直接调用适配层的用例），
  对 Provider 没有任何约束力——这正是复审指出的"只测试未使用的辅助函数"。

### 3.2 盘点：Provider 的身份读取点（修复后）

| # | 位置（`local-provider.ts`） | 读取方式 | 用途 |
|---|---|---|---|
| 1 | `:513` `discardTmpFile` | `readPathIdentity` | 清理前确认临时文件仍属于自己 |
| 2 | `:529` `tmpFileStillOwned` | `readPathIdentity` | rename 前最后一道归属复核 |
| 3 | `:570` `writeOwnFileAtomically` | `readHandleIdentity` | 采集临时文件身份（句柄） |
| 4 | `:589` `writeOwnFileAtomically` | `readPathIdentity` | 目标现状身份（决定是否替换） |
| 5 | `:655` `readPlainFileSafely` | `readPathIdentity` | 打开前身份（与句柄身份比对） |
| 6 | `:680` `readPlainFileSafely` | `readHandleIdentity` | 打开后身份（判定"读取期间被换"） |
| 7 | `:738` `ensureGitignore` | `readPathIdentity` | `.gitignore` 现状身份 |
| 8 | `:1028` `prepareTrashRoot` | `readPathIdentity` | `.weavespace` 目录身份（首次） |
| 9 | `:1036` `prepareTrashRoot` | `readPathIdentity` | 建目录后的再次读取 |
| 10 | `:1197` `releaseReservation` | `readPathIdentity` | 只删能证明是自己的占位 |
| 11 | `:1220` `probeReservation` | `readPathIdentity` | owned / missing / foreign 判定 |
| 12 | `:1270` `reservePlaceholderOwned` | `readHandleIdentity` | 新占位身份 |
| 13 | `:2327` `moveEntry.reservationState` | `readPathIdentity` | 目标占位归属 |
| 14 | `:2371` `moveEntry.reserveExclusive` | `readHandleIdentity` | 新占位身份 |

**10 个路径点 + 4 个句柄点，全部经适配层；内联 `lstat(..., { bigint: true })` 的数量为 0。**

### 3.3 修复带来的行为变化（只在这一处）

`writeOwnFileAtomically` 的目标读取原来是"异常 → 判 missing / 其它异常 → 映射错误码"，
现在是"`not-found` → 保持 null；其余失败 → `identityFailureErrorCode`"。语义等价，
但错误码来源统一了：权限错误仍是 `ERR_PERMISSION_DENIED`，IO 仍是 `ERR_STORAGE_IO`，
"读到但不可用 / 平台不给 bigint" → `ERR_TRASH_UNAVAILABLE`。

### 3.4 三条证据（缺一不可）

1. **结构闸门（T2-01）**：`local-provider.ts` 必须 import 并调用 `readPathIdentity`
   （≥ 8 处），且**不得**再出现内联 `lstat(..., { bigint: true })`。
   它防的是"退回两套读法"，**它是结构检查，不是行为证明**——报告里必须这么写。
2. **行为证据（T2-02）**：外部对象用 `rename` 顶替占位 → 必须 `ERR_ENTRY_EXISTS`
   （判 `foreign`），而不是"读不到身份"的 `ERR_TRASH_UNAVAILABLE`。这个区分很关键：
   两条路径都返回 REJECTED，只有错误码能说明"是身份不符"还是"根本没读到身份"。
3. **变异证据（P01b）**：把适配层的路径读取退回 number Stats，**Suite 141 变红 5 条**
   （含 T1-03 原位回收必须成功、T2-02 必须判 foreign）。这是"Provider 真的依赖它"的
   行为证明，与本条 1 的结构检查互为补充。

### 3.5 一个必须承认的巧合

T2-02 在 **FIX-02A 的旧 Provider 上也是绿的**：旧代码的内联 bigint 读取行为正确，
错的是"没有证据"。所以 T2-02 不能区分新旧实现——真正区分的是 T2-01（结构）与
P01b（变异）。红测日志 `logs/red-suite141-and-90-on-02a-provider.log.txt` 记录了这一点：
旧 Provider 下 Suite 141 失败的是 T1-01、T1-02、T2-01（3 条），T1-03/T1-04/T2-02 仍绿。

---

## 4. 对既有断言的唯一改动：Suite 90 `R1-02d`

| | 旧断言（FIX-02A） | 新断言（本轮） |
|---|---|---|
| 结果 | `MOVED` | `REJECTED` + `ERR_TRASH_UNAVAILABLE` |
| 标记内容 | 被更新成当前目录身份 | **逐字节不变**（`deepEqual` Buffer） |
| 标记 inode | **变化**（替换过） | **不变**（连临时文件 + rename 都不允许） |
| 临时文件 | 期望被清理（未断言） | **断言没有残留** |
| payload | 不检查 | 不得创建 |
| 源文件 | 不检查 | 不得移动 |

断言条数 **4 → 7**，没有放宽任何一条。反转依据是**已批准的 D-2**，不是为了让测试变绿。
真实"项目根被复制"的场景另见 Suite 141（连整个根一起复制，而不是伪造 marker 字符串）。

---

## 5. 未改动 / 冻结

- `packages/storage/exact-identity.ts`：`3b8fc607…`（与任务书冻结值一致）
- `packages/storage/exact-identity-reader.ts`：`1919974f…`（**本轮一行未改**）
- `path-safety.ts`、`index.ts`、`project-registry/**`、`apps/**`、`plugins/**`
- 配置 schema/version、持久化编码、对外协议字段
- Suite 139（53 条）与 Suite 140（19 条）的全部既有断言

---

## 6. 需要产品确认的两件事

1. **复制/移动后的项目回收区如何恢复使用**：当前是"永久拒绝"，只留人工处理。
   若要提供入口，必须由产品定义"显式重新认领"的语义（谁有权、要不要保留旧身份记录）。
2. **`.ws-internal` 里目录身份的有损文本**（`legacyIdentityText`）是否在 FIX-02B 一并切换。
   切换后旧标记会全部对不上 → 按本轮语义**全部拒绝回收**，影响面比 02A 估计的大。

---

## 7. 门禁与终态

见 `test-and-mutation-report.md` §4 与 `logs/manifest.md`。要点：

- `test:p0` 三次：**2631 / 2628 pass / 0 fail / 2 skip / 1 todo**（基线 2625，+6 = Suite 141），
  三次源码字节逐字节相同；
- 34 个指定套件 0 失败；`typecheck` / `typecheck:apps` / `build:shell` 全 exit 0；
- 变异 6 个探针：5 KILLED + 1 预期存活（P05，02A 已量化的缺口）；
- 冻结核验：`packages apps plugins tests` 下只有 `local-provider.ts` 与 Suite 90 被修改，
  Suite 141 为新增。

**状态：READY_FOR_GPT_REVIEW**。未启动 FIX-02B，未切换 `wsid1` 持久化编码，
未迁移/删除/升级任何历史记录，未修改 Host / Shell，未合并 main，
`RISK-FS-IDENTITY-01/02` 仍开放。
