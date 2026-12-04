# FS-IDENTITY-FIX-02A-R1 · 测试与变异报告

- 基线：`b95dea8`（FIX-02A 最终提交）
- 终态代码：`local-provider.ts` `db29cd19…`（141200 B / 3091 行）、
  Suite 90 `ace1f6bc…`（20880 B）、Suite 141 `959b7893…`（13133 B）、
  变异脚本 `1df2e5af…`（15677 B）

---

## 1. 新增用例（Suite 141，6 条）

| 编号 | 检验什么 | 依赖哪处修复 |
|---|---|---|
| T1-01 | **真实**复制整个项目根后，副本上回收被拒绝；副本标记逐字节不变；orphan payload 保留 | D-2 |
| T1-02 | 复制后失败的回收对 `.weavespace` **零写入**（整棵树指纹比较，含临时文件） | D-2 |
| T1-03 | 原位连续两次回收都成功，标记字节不变（证明 D-2 没有伤到正常路径） | D-2 |
| T1-04 | 复制后恢复同样以拒绝收场（特征化：两版都拒绝，见 §5） | — |
| T2-01 | **结构闸门**：Provider 必须走 `readPathIdentity`，且不得内联 `lstat({bigint:true})` | 路径读取统一 |
| T2-02 | 外部对象经 `rename` 顶替占位 → 判 `foreign`（`ERR_ENTRY_EXISTS`），外部字节保留 | 路径读取统一 |

为什么要 T1-01 用 `cp` 复制整棵树，而不是像 Suite 90 R1-02d 那样写一个假 marker：
假 marker 只能证明"字符串不同时会拒绝"，证明不了"真实复制场景下旧标记不被覆盖"——
后者还要考虑 `.weavespace` 目录 inode 变化、payload 跟着复制、清单仍然自洽这些真实条件。

---

## 2. 红测证据（最终测试 × FIX-02A 的 Provider）

```
$ git show b95dea8:packages/storage/local-provider.ts > packages/storage/local-provider.ts
$ node tests/suites/141-...
not ok 1 - T1-01 真实项目根复制：副本上回收安全停止，原标记逐字节不变
not ok 2 - T1-02 复制后回收失败不会改动 `.weavespace` 任一字节（树指纹比较）
not ok 5 - T2-01 结构闸门（不是行为证明）：Provider 必须统一走 readPathIdentity
# tests 6  # pass 3  # fail 3

$ node tests/suites/90-...
not ok 8 - R1-02d marker 目录身份不一致（项目被复制）→ 安全停止，标记逐字节不变（D-2）
# tests 17 # pass 16 # fail 1
```

恢复后 `local-provider.ts` 的 SHA 回到 `db29cd19…`（日志与命令见
`logs/red-suite141-and-90-on-02a-provider.log.txt`）。

### 2.1 这三条绿得"不该绿"的用例说明了什么

| 用例 | 在旧 Provider 上 | 含义 |
|---|---|---|
| T1-03 | **绿** | 原位回收两版都成功 → 它是**回归锁**，不是 D-2 的判别器 |
| T1-04 | **绿** | 复制后恢复两版都拒绝（payload inode 变了） → **特征化测试** |
| T2-02 | **绿** | 旧 Provider 的内联 bigint 读取行为**本来就对**，错的是"没有证据" |

把这三条标清楚很重要：它们证明"新实现没有变坏"，但**不能**证明"新实现修好了什么"。
真正承重的是 T1-01 / T1-02 / T2-01 与 P01b。

---

## 3. 变异验证（6 个探针）

判定纪律与 FIX-02A 完全一致（未放宽）：预期用例必须全部 `not ok`；非零退出但零断言失败
判 `PROBE-ERROR`；spawn 失败/超时判 `PROBE-ERROR` 且脚本 exit 2；每次恢复后校验 SHA-256。

| ID | 变异 | 作用于 | 期望 | 结果 | 实际变红 |
|---|---|---|---|---|---|
| P01 | 适配层路径读取退回 number Stats | reader | E01-01 | **KILLED** | 16 条（E01 全组 + E02-01 + **Provider 用例**） |
| **P01b** | 同一处变异，但要求 **Provider 级**用例变红 | reader（Provider 实际调用） | T1-03、T2-02 | **KILLED** | Suite 141 的 5 条 |
| P02 | 句柄读取退回 number Stats | reader | E02-01 | **KILLED** | 5 条 |
| P03 | 内部比较改成 `Number` 比较 | reader | E06-02 | **KILLED** | 1 条 |
| P04 | 绕过占位归属核验 | provider | E07-01/02 | **KILLED** | 2 条 |
| P05 | 内部比较换回文本比较 | provider | 预期存活 | **SURVIVED（如预期）** | 无 |

### 3.1 P01 从 4 条变 16 条，本身就是修复的证据

FIX-02A 时 P01 只咬住 4 条（全是直接调用适配层的 E01/E02）。现在 Provider 也走同一入口，
同一次变异会把 E07、T1、T2 一并打红——**适配层从"测试专用"变成"生产承重"**，
失败面变大就是证据。

### 3.2 P01b 与 P01 是同一处变异，为什么还要单列

因为它们回答两个不同的问题：

- P01："适配层自己的读取有没有被改坏？"（单元级）
- P01b："Provider 是不是真的在用适配层？"（集成级）

P01b 的期望用例是 **T1-03**（原位回收必须成功）与 **T2-02**（外部顶替必须判 foreign）。
只看"被拒绝"的用例（T1-01/T1-02）区分不了"因为身份不符拒绝"和"因为读不到身份拒绝"——
这是本轮设计中最容易自欺的一点，已用错误码断言（`ERR_ENTRY_EXISTS` vs
`ERR_TRASH_UNAVAILABLE`）把两者分开。

### 3.3 P05 仍然存活（延续 FIX-02A 的已知缺口）

把 Provider 内部比较换回 `legacyIdentityText` 文本比较，Suite 140 仍然全绿。
真实文件系统造不出"两个不同对象、身份文本相同"的样本，所以没有行为判别力。
本轮**没有**改变这个结论：T2-01 只能防"退回内联读取"，防不了"比较函数被换掉"。

---

## 4. 门禁

| 命令 | 结果 |
|---|---|
| Suite 139 | 53 / 53 pass（**逐条保留，未改**） |
| Suite 140 | 19 / 19 pass（**逐条保留，未改**） |
| Suite 141（新增） | 6 / 6 pass |
| Suite 86 / 89 / 103 | 17 / 6 / 22 pass |
| 74,78,79,80,87,88,90,91,92,93,94,96,99 | 全 0 失败 |
| Suite 124–138 | 全 0 失败 |
| `npm run typecheck` | exit 0 |
| `npm run typecheck:apps` | exit 0 |
| `npm run build:shell` | exit 0 |
| `npm run test:p0` ×3 | **2631 / 2628 pass / 0 fail / 2 skip / 1 todo**，三次字节逐字节相同 |
| `git diff --check` | exit 0 |

基线 2625 → 2631（**+6** = Suite 141）；pass 2622 → 2628；fail 仍 0；skip/todo 未变。

---

## 5. 未覆盖 / 已知缺口

1. **P05**：Provider 内部比较被换回文本比较 → 无自动化判别力（同上轮，未改善）。
2. **T1-04 是特征化**：复制后恢复拒绝在两版上都成立，不能证明"修复"。
3. **复制项目的回收区恢复使用**：本轮只证明"安全拒绝"，没有验证任何人工恢复路径。
4. **`EACCES`/`EPERM` 仍无法真实制造**（Windows），权限分支靠分类函数直测（Suite 140 E05-03）。
5. **`rename` 竞争窗口**：未消除，本轮不涉及。
