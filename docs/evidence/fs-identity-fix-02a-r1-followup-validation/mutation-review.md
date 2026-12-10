# 变异验证复核（tools/fs-identity/mutations-fix02a.mjs）

## 1. 执行前阅读脚本（按要求）

| 项 | 实际内容 |
|---|---|
| 变异对象 | `P01`/`P01b`/`P02`/`P03` 作用于 `packages/storage/exact-identity-reader.ts`；`P04`/`P05` 作用于 `packages/storage/local-provider.ts` |
| 施加方式 | 对**文件全文**做一次 `find → replace`；`find` 串出现次数必须恰好为 1，否则抛错拒绝施加 |
| 恢复方式 | 每个探针跑完立即从**内存中的基线字节**写回，并重算 SHA-256 与基线比对；不匹配即 exit 2 |
| 判定规则 | 行为探针：进程非零退出 **且** TAP 出现 `not ok` **且** `expectTests` 每个前缀都命中 → `KILLED`；非零退出但零断言失败（语法/导入/崩溃）→ `PROBE-ERROR`；spawn 失败/超时 → `PROBE-ERROR`；exit 0 → `SURVIVED` |
| 退出码 | 任一探针未按预期 → `1`；恢复失败或 `PROBE-ERROR` → `2` |
| 输出路径 | **`docs/evidence/fs-identity-fix-02a-r1/logs/mutations-<时间戳>.json`**（脚本内 `OUT_DIR` 写死为上一轮的证据目录） |

**输出路径的处理**：脚本写死上一轮证据目录。为了不往已提交的历史证据里塞新文件，
本轮跑完后把生成的 JSON **移动**到 `docs/evidence/fs-identity-fix-02a-r1-followup-validation/logs/`，
并确认 `git status --short` 为空（旧目录字节未变）。这是流程处置，**没有修改脚本**。

## 2. 判定规则自检（不改文件、不跑套件）

`node tools/fs-identity/mutations-fix02a.mjs --self-test` → **6/6 通过，exit 0**
（`logs/mutation-selftest-dryrun.log.txt`）：预期用例变红→KILLED、语法错误→PROBE-ERROR、
只有无关用例变红→SURVIVED、spawn 失败→PROBE-ERROR、超时→PROBE-ERROR、全绿→SURVIVED。

`node tools/fs-identity/mutations-fix02a.mjs --dry-run` → **6 个 `find` 串均唯一，exit 0**。

## 3. 实际结果（最终字节，`logs/mutation-run.log.txt`、`logs/mutations-2026-12-04T13-21-58Z.json`）

| 探针 | 作用点 | 目标套件 | 预期 | 实际 | exit | 失败用例数 | 恢复后 SHA-256 |
|---|---|---|---|---|---|---|---|
| P01 | 适配层路径读取退回 number Stats | 140 | KILLED | **KILLED** | 1 | **16** | `1919974f2836…` |
| P01b | 同一处变异，但由 **Provider 级**用例咬住 | 141 | KILLED | **KILLED** | 1 | 5 | `1919974f2836…` |
| P02 | 句柄读取退回 number Stats | 140 | KILLED | **KILLED** | 1 | 5 | `1919974f2836…` |
| P03 | 内部精确比较改成 `Number` 比较 | 140 | KILLED | **KILLED** | 1 | 1（E06-02） | `1919974f2836…` |
| P04 | 占位归属核验被绕过（一律 owned） | 140 | KILLED | **KILLED** | 1 | 2（E07-01/02） | `d1bfd342afed…` |
| P05 | Provider 内部比较换回 legacy 文本比较 | 140 | SURVIVED（预期） | **SURVIVED** | 0 | 0 | `d1bfd342afed…` |

`[mutations] killed 5/6, expected-survivors 1, unexpected 0`，脚本 exit **0**。
结束后两个文件的 SHA-256 与开跑前完全一致：

```
1919974f2836088465152d2b8f5160ddcfedf1a59be109842845eea201ca07db  exact-identity-reader.ts
d1bfd342afed81a9e6126014186d9a10eeb4aaf4b5660c97f5333df873253038  local-provider.ts
```

（与 `logs/mutation-pre-sha.txt`、`git status --short` 为空三方一致。）

## 4. P01b 的判别力到底是什么（本轮单独复核）

任务要求核对"P01b 的 T2-02 是否在预期占位核验之前就失败"。为此本轮**手工**复现
P01b（只施加变异、保留完整 TAP、随后从备份还原），产物 `logs/p01b-manual-tap.txt`。

T2-02 的失败断言是**错误码**，不是状态：

```
error: 必须由归属核验判 foreign，而不是"读不到身份"
      + 'ERR_TRASH_UNAVAILABLE'   (actual)
      - 'ERR_ENTRY_EXISTS'        (expected)
```

即：变异把身份读成 number 之后，Provider 在**取得可用身份**这一步就失败了
（`ERR_TRASH_UNAVAILABLE`），**根本没有走到"占位归属比较"**。

**结论（勘误口径）**：P01b 的 KILLED 是真实的，但它证明的是
"Provider 的路径读取一旦退回 number，身份读取链就断"，
**不是**"归属比较能识别外部顶替对象"。后者由 P04 与 E07-01/02 证明（P04 变异的是比较函数本身）。
把 P01b 写成"证明了占位归属核验有效"会夸大——本轮报告按此口径修正。

T1-03 的失败则是干净的行为信号：`REJECTED/ERR_TRASH_UNAVAILABLE` vs 期望 `MOVED`，
说明正常回收路径确实依赖这条读取链。

## 5. P05 存活的正确定性

P05 把 `sameEntryIdentity` 换成 `legacyIdentityText(left) === legacyIdentityText(right)`。
结果：Suite 140 仍然 19/19 全绿（exit 0）。

**不能**把它解释成"理论上不可能构造出确定性身份碰撞"。本轮已用真实文件构造出碰撞对
（见 `validation-report.md` §5 与 `logs/probe-collision-proof.log.txt`）：
两个**同时存在**的普通文件，精确 `dev:ino` 不同、而 `String(Number(ino))` 文本相同。
所以 P05 存活的原因是**套件里没有这种夹具**，而不是物理上不可能。

**推论**：若把该夹具加入 Suite 140/141，P05 应当被咬死；这也意味着
"Provider 内部比较仍可能把两个不同对象当成同一个"这一缺口是**可自动检测**的，
只是当前没有检测。

## 6. 未做的变异

- 未把"移除 fs bigint 读取"当作本轮探针（那是 FIX-01 的探针，纯函数模块没有 fs）。
- 未新增探针。任务只要求"必要变异"，且本轮是验证轮：**不修改** GPT 研发分支的脚本。
  新增夹具需要改 Suite（属测试修改），已按 VALIDATION_ONLY 约束留给 GPT。
