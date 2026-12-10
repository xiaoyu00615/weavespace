# 事务、崩溃与平台安全（FS-IDENTITY-DESIGN-01 / 阶段 F + 阶段 G）

**两部分：F 处理"改编码这件事本身"的事务与回滚；G 处理"身份核对与 rename 之间"的窗口。**
**结论先行：G 里的窗口在本层无法消除，只能缩小 + 事后判定 + 保证可恢复。任何"已消除"的说法都不成立。**

---

# 第一部分 · 事务与回滚

## 1. 事务边界与介质

| 介质 | 写入方式 | 原子性 | 备份 | 与本轮的关系 |
|---|---|---|---|---|
| `workspace.json` | `tmp → fsync(tmp) → copyFile(main → .bak) → rename`（`file-store.ts:445-456`） | **尽可能原子**（Windows 上 fsync+rename，非事务语义） | `.bak` 恒为**上一份** | 身份值的主要载体 |
| `workspace.log`（事务日志） | `appendText + fsync` | 追加原子 | 无 | 记录 `commitSeq` 与操作 |
| `trash/<opId>/manifest.json` | `writeFile(..., { flag: 'wx' })` | 排他创建，**非原子替换** | 无 | 含 `identity`，但**不参与判定**（见 §2.3） |
| `.weavespace/.ws-internal` | `writeOwnFileAtomically`（`local-provider.ts:542-619`） | 临时文件 + rename | 无 | 含目录身份 |
| `trash/<opId>/payload` | 占位 `wx` + `rename` | 目录项级 | 内容就是数据本身 | 含真实文件 |

`file-store.ts:12-14` 的注释已经把立场写清楚了：Windows 上 `fsync + rename` 是
"尽可能原子"的落盘，**不是事务性文件系统语义**。本设计不改变这个立场。

## 2. 崩溃点矩阵

以"某条记录从旧值 `dev:ino` 升级为 `wsid1:dev:ino`"为主线。前提：采用
`legacy-compatibility-and-migration.md` §4 的**惰性重写**（只在核验现场升级）。

| # | 崩溃点 | 落盘状态 | 新版本能否恢复 | 旧版本能否读取 | 处置 |
|---|---|---|---|---|---|
| P-1 | 取身份后、尚未写配置 | 全旧 | 是 | 是 | 重试即可 |
| P-2 | `tmp` 写了一半 | 主文件不变，`tmp` 残留 | 是 | 是 | 残留 `tmp` 由启动清理（现状：`writeConfigAtomic` 的 catch 会 remove，崩溃则残留 → 需要一条启动清理规则） |
| P-3 | `tmp` 已 fsync、`rename` 之前 | 主文件不变 | 是 | 是 | 同上 |
| P-4 | `rename` 之后 | 新值已生效，`commitSeq+1` | 是 | **部分**（§3） | 无需处理 |
| P-5 | 配置已新、`manifest.json` 仍旧 | 同一 op 内两种编码 | 是（manifest 不参与判定） | 是（同上） | 无需处理，但要**验证**"不参与判定"（§2.3） |
| P-6 | `manifest` 已写、`payload` 未 rename | 记录 `pending`，回收区无 payload | 是对账 → `aborted` | 是 | 已实现 |
| P-7 | `payload` 已 rename、配置未更新 | 记录 `pending`，回收区有 payload | 是对账 → `stored` | 是 | 已实现 |
| P-8 | 升级跨越未完成回收（`pending`/`restoring`） | 记录可能是旧值，payload 身份可能是旧值 | **风险点**：见 §2.2 | 是 | 升级动作**必须跳过**非终态记录 |
| P-9 | 降级时存在 `wsid1` 记录 | 新值，旧程序读 | — | **部分**（§3） | 见 §3、`legacy…` §5 |

### 2.1 P-8 是唯一需要新增规则的崩溃点

现状：`reconcileTrash` 对 `pending` / `restoring` 做判定，用的是"记录身份 vs 磁盘身份"。
如果升级动作发生在**事务中间**（记录已改成 `wsid1`、payload 还是旧对象），而 payload 的
身份只能通过 `trashPayloadFacts` 实时读取（读的是**当前**编码），那么两侧编码可能不一致。

**规则（一句话）：升级只能由"本次操作已经拿到 `FreshIdentity`，且该记录就是当前对象"来驱动，
不允许由"启动扫描"驱动。**

推论：

- 启动阶段**只读**，不重写任何记录 → P-8 在启动路径上不可能发生；
- 事务进行中的记录（`pending` / `restoring`）不会在事务之外被改写；
- 同一记录不会被"顺手升级两次"（同一次操作内幂等）。

这条规则同时挡住了两种坏做法：批量升级（没有现场证据）与后台补写（没有本次资格）。

### 2.2 `pending` / `restoring` 记录在升级中必须原样保留

理由：这类记录的 `identity` 是**正在进行的事务**的预期值。改写它等于改写事务的输入，
而事务已经按旧值走了一半。保留原值 + 读取时归一（`matchRecord`）即可。

### 2.3 必须验证的一个前提：`manifest.identity` 不参与判定

现状（已核对源码）：`restoreEntry` 只使用 `manifestSize`（`:2864`、`:2933`），
`validateOpDir` 只校验 `manifest` 的自洽性与 `size`（`:960`、`:872`）。
`manifest.identity` 字段被写入（`:2704`）但**从未被比较**。

这带来两个结论：

1. **好消息**：manifest 与配置的编码不必同步升级，混合状态无害；
2. **坏消息**：manifest 里的 `identity` 目前是**纯装饰**。若未来有人把它当证据用，
   它就是一个未经核验的历史值——必须在那时按 L-2/L-8 处理（`unprovable`）。

→ 建议在 `manifest` 里加一个 `identityEncoding` 字段说明编码版本，**只为诊断**，
不进入任何判定。这条属于 FIX-03 的可观测性。

## 3. 新旧版本混合状态

| 组合 | 现象 | 是否可接受 |
|---|---|---|
| 配置新 + 磁盘读新 | 正常 | 是 |
| 配置旧 + 磁盘读新（新程序读旧记录） | `matchRecord` 走 legacy 分支；L-1/L-3 正常匹配，L-2/L-8 变 `unprovable` | 是（设计目标） |
| 配置新 + 旧版本程序 | 字符串不等 → 标注失效 / 继续隐藏 / 回收 `conflicted` | 是（安全但用户可见，见 §4） |
| 同一项目内不同记录编码不同 | 惰性重写的必然结果 | 是 |
| 同一 op 内 manifest 与记录编码不同 | 无害（§2.3） | 是 |

**唯一不可接受**：同一**条**记录在两次读取之间反复改变编码。禁止"读时重写"——
任何写入都必须发生在有 `FreshIdentity` 的操作里，且同一记录不重复改写（幂等）。

## 4. 回滚（与 `legacy…` §5 一致，此处只列工程处置）

| 场景 | 处置 |
|---|---|
| 升级后发现缺陷，需要退回旧版本 | ① 确认无 `pending`/`restoring`；② 导出 `workspace.json` + 所有 `trash/<opId>/manifest.json`；③ 恢复 `.bak`；④ 接受"回收区记录将停在 `conflicted`" |
| 只回滚代码不回滚数据 | 旧版本会把这些记录当失效——**可用性下降但不丢数据** |
| 无法回滚（已覆盖旧值） | 只有在 D-2 决策选 (b) 原地覆盖时才会发生。**本设计倾向 (a) 保留 `identityLegacy`** |

---

# 第二部分 · TOCTOU 与强所有权

## 5. 先把问题说准：持有句柄 ≠ 移动的是那个句柄

这是本轮最容易被误判的一处，必须写死：

> **在路径级 rename 里，被移动的是"那一刻占着这个名字的目录项"，不是"我手里这个句柄对应的对象"。**
> 即使你先 `open()` 拿到句柄、`fstat()` 确认身份、再 `rename(path, target)`，
> 只要在 `fstat` 与 `rename` 之间名字被换掉，`rename` 移动的就是**新对象**。

因此"保持句柄"本身不提供任何保证，除非**平台能按句柄执行移动**，或者**持有句柄能阻止
别人改动这个名字**。这两件事在不同平台上答案不同。

## 6. Windows

| 能力 | 是否存在 | 说明 |
|---|---|---|
| `MoveFileExW(..., MOVEFILE_REPLACE_EXISTING)` | 有 | 目标存在即**替换**。没有"检查源文件 ID 后再移动"的入口 |
| `SetFileInformationByHandle(h, FileRenameInfo, ...)` | 有 | **按句柄**重命名——这是唯一"按句柄移动"的路径。但：需要原生调用；Node 无公开 API；且它作用于**句柄自己**，不接受"目标必须是空"以外的资格条件 |
| `NtSetInformationFile(FileRenameInformationEx)` + `FILE_RENAME_FLAG_POSIX_SEMANTICS` | 有 | 更细的语义控制（可见性、是否替换），**仍然不做 ID 校验** |
| 句柄阻止删除/改名 | **有条件** | 只有当所有打开者都以"不允许 `FILE_SHARE_DELETE`"打开时，别人的 delete/rename 才会拿到 `ERROR_ACCESS_DENIED`。**Node 的 `fs.open` 默认带 `FILE_SHARE_DELETE`**，所以拿不到这个保护 |
| `GetFileInformationByHandleEx(FileIdInfo)` | 有 | 128 位 ID（ReFS）；NTFS 上 64 位部分即 FRN。仍只是"读"，不是"资格" |
| 重解析点/符号链接 | 有坑 | `lstat` 不跟随；`stat` 跟随。项目内已有 `isUntrustedResolution` 处理 junction |

**结论（Windows）**：用 Node 公开 API，**不存在**"校验 ID + 原子移动"的契约。
`MoveFileEx` 的 `REPLACE_EXISTING` 反而让"目标被外部抢先创建"变成静默覆盖，
所以现有实现用 `open(target,'wx')` 占位是对的——它把"目标存在"变成一个可观测的 `EEXIST`。

## 7. POSIX

| 能力 | 是否存在 | 说明 |
|---|---|---|
| `rename(2)` | 有 | 名字替换是原子的；**不做任何 ID 校验** |
| `renameat2(..., RENAME_NOREPLACE)` | Linux 有 | 目标存在则 `EEXIST`，**消除"覆盖别人目标"的窗口**；对"源被换掉"无效 |
| `renameat2(..., RENAME_EXCHANGE)` | Linux 有 | 交换两个名字，可用于"先交换再检查，错了换回来"的补偿式协议 |
| `open(..., O_EXCL\|O_CREAT)` | 有 | 排他占位；POSIX 上等价于 `open`+`link` 的原子创建 |
| `name_to_handle_at` / `open_by_handle_at` | Linux 有 | 可按句柄打开对象；但**移动仍然按路径** |
| 持有 fd 阻止 unlink | **是** | POSIX 上 unlink 一个被打开的 fd 是允许的（只是名字消失），所以**持有 fd 不阻止名字被换**，反而保证内容还活着 |

**结论（POSIX）**：`RENAME_NOREPLACE` 能收紧**目标侧**，但源侧窗口依旧；
且它不可移植（macOS 无 `renameat2`），Node 也不暴露。

## 8. 真正提供"按身份原子移动"的原语

**跨平台：没有。**

- Windows：`SetFileInformationByHandle` 能"按句柄移动"，但需要原生；
  且它不校验"目标为空"，需要自己先占位；
- Linux：`renameat2` 只处理名字冲突，不处理身份；
- macOS：`renamex_np(RENAME_EXCL)` 类似 `NOREPLACE`，同样不校验身份。

所以任何"我们已用句柄/原语消除了 TOCTOU"的表述都是错的。**能做的只有三件事**：

1. **缩小窗口**（把最后一次核对放到离 `rename` 最近）；
2. **事后判定**（rename 之后立刻核验目标身份，不符则 `UNKNOWN`，不报成功）；
3. **保证可恢复**（把可能搬错的对象搬进**自己的私有目录**，而不是删除；记录进 `UNKNOWN` → 对账 → `conflicted`，用户可见）。

第 3 点现有实现已经做到了：`trashEntry` 把对象搬到 `.weavespace/trash/<opId>/payload`，
即使搬错也**没删**；`reconcileTrash` 会判 `conflicted` 而不是 `missing`。

## 9. Node 能力边界与残余风险（逐条）

| 编号 | 残余窗口 | 位置 | 现状对策 | 能否消除（Node） |
|---|---|---|---|---|
| R-1 | 源身份核对 → `rename` 之间源被换 | `trashEntry:2719` → `:2753`；`moveEntry` 同类 | 核对紧邻 rename；rename 后 `objectMatchesIdentity` 复核 | **否** |
| R-2 | 占位建立 → `ensureReservationOwned` 之间占位被换成外部对象 | `:2686` → `:2732` | 归属复核 + `failed`→`UNKNOWN` | **否**（若外部对象与占位同 ID，复核会误认——这是编号复用的直接后果） |
| R-3 | `ensureReservationOwned` → `rename` 之间目标被外部创建 | `:2732` → `:2753` | Windows 上 rename 会覆盖 → 已在 rename 前用 `payloadStillMatches` 收紧 | **部分**（POSIX 可用 `NOREPLACE`，Node 不暴露） |
| R-4 | `writeConditional` 的 rename 之后、`afterCommit` 之前目标被换 | `:1632` → `:1657` | 提交证据在 rename 前取，因此证据仍正确；`decideHiddenRefresh` 会 `skip` | 是（语义已正确） |
| R-5 | 临时文件名冲突（同毫秒同 pid 同目录） | `:1615` `.ws-tmp-${pid}-${Date.now()}` | 无 | 是（加随机量即可，属 FIX-03） |
| R-6 | 8.3 短路径 / junction 让"同一目录"有两种字符串形式 | `inspectProjectRoot`、`resolveInBoundary` | 长路径口径 + `isUntrustedResolution` | 部分（环境约束，不是代码缺陷） |
| R-7 | 跨卷移动（`rename` 会 `EXDEV`） | 未验证 | —— | 不属本轮 |

## 10. 可收紧清单（按收益/成本排序）

| 优先级 | 措施 | 收益 | 成本 | 是否本轮批准 |
|---|---|---|---|---|
| 1 | 临时文件名加随机量（`crypto.randomUUID()`） | 消除 R-5 | 一行 | 建议 FIX-03 |
| 2 | `manifest` 增加 `identityEncoding` 诊断字段 | 可观测性 | 一行 | 建议 FIX-03 |
| 3 | rename 后立刻核验并把"核验时读到的真实身份"写进 `UNKNOWN` 的诊断字段 | 下一次失败可定位 | 小 | 建议 FIX-03 |
| 4 | 用 `handle.stat({bigint:true})` 取代路径 `lstat` 做"占位归属"复核 | 缩小 R-2（句柄指向的对象不会变） | 中 | 需评估：Windows 上句柄不阻止名字被换，收益有限 |
| 5 | POSIX 上用 `renameat2(RENAME_NOREPLACE)` | 消除 R-3 的一半 | 需原生/FFI | **不批准**（新平台依赖） |
| 6 | Windows 上用 `SetFileInformationByHandle` | 按句柄移动 | 需原生 | **不批准**（本轮明确"不预先批准原生扩展"） |

**第 4 项值得单独说明**：`handle.stat()` 读到的是**句柄绑定对象**的身份，不会因为名字被换而变。
所以"用句柄读身份"能让**读取**更可靠，但**不能**让 `rename(path, ...)` 更可靠——
后者仍然按名字。这就是 §5 那句话的工程含义。

## 11. 明确不做

| 不做 | 理由 |
|---|---|
| 引入原生扩展（N-API / FFI） | 任务书"不预先批准原生扩展" |
| 引入新的平台依赖（`renameat2` 绑定等） | 同上 |
| 把"持句柄"当成"已消除窗口" | 技术上不成立 |
| 用 `MoveFileEx(REPLACE_EXISTING)` 替代占位 | 会把"目标被抢"变成静默覆盖，比现状差 |
| 用"复制 + 删除"替代 rename | 破坏原子性，且大文件不可接受 |

## 12. 这一部分的净结论

> 现有实现已经把窗口压到"最后一次 `lstat` 与 `rename` 之间"，并且用"事后核验 + 搬进私有目录 +
> `UNKNOWN`→`conflicted`"保证了**误搬可发现、可恢复、不丢数据**。
> 本轮的设计不承诺消除这个窗口——**任何承诺都是假的**。设计要做的只有：
> 把身份换成精确值（让核验本身可信），把残留窗口写进文档与验收用例（让它可被审查），
> 以及拒绝那些看起来能"解决"问题但实际引入新依赖的方案。
