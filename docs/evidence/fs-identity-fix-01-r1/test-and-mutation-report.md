# FS-IDENTITY-FIX-01-R1 · 测试与变异报告

> 本轮只处理三处运行时边界（历史零值、匹配入口信任边界、有界解析）+ 变异工具判别规则。
> 全部边界**先红后绿**；变异 **10 个探针在最终字节上 10/10 咬住**，脚本 exit 0。

- 基线：`a0deb059f7b89c9141d4666a82fd0b39e64433d5`
- 分支：`wip/fs-identity-fix-01-r1`
- 最终字节：`exact-identity.ts` `3b8fc6075418e8fa082863cf31d0eccd1e8832d8b3a55a644b68f4ffd18ed1df`（22452 B）

---

## 1. 结论

| 项 | 结果 |
|---|---|
| Suite 139 | 53 用例 / 53 pass / 0 fail |
| 红测（基线模块 × 最终测试） | 11 条失败，全部落在 C07 / C08 / C09-04 / C10-01 |
| 变异探针 | 10 个，**10 KILLED / 0 SURVIVED / 0 PROBE-ERROR**，脚本 exit 0 |
| 判定规则自检 | 8/8 通过（`--self-test`，不碰文件） |
| 模块恢复 | 每个探针后 SHA-256 回到 `3b8fc607…`，脚本自带断言 |
| typecheck / typecheck:apps / build:shell | 全部 exit 0 |
| `test:p0` 三次 | 2606 / 2603 pass / 0 fail / 2 skip / 1 todo，三次字节逐字节相同 |

---

## 2. 测试策略

三层证据，缺一层就会留下"看着绿其实没测到"的口子：

1. **行为特征化**：C01–C05、C07–C10 直接断言 `encodeExactIdentity` / `parseStoredIdentity` /
   `matchRecord` 的返回值。这些是生产函数本身，不是复制一份逻辑再测。
2. **既有断言不删**：Suite 139 原有的 35 条一条未改（只把 C06-03 的计数从 9 收紧到 11，
   因为新增了两条 `@ts-expect-error`）。本轮新增 18 条。
3. **类型闸门**：`tests/types/exact-identity.typecheck.ts` 里 11 条 `@ts-expect-error`，
   由 `npm run typecheck` 逐一命中。**运行时拒绝与编译期拒绝是两件事**，
   M07 专门证明它们互不替代（见 §6.2）。

顺序上先写测试再看模块。首次成稿时 11 条红，落盘为
`logs/red-suite139-before.log.txt`；之后又用**基线模块 + 最终测试**重跑一次，落盘为
`logs/red-suite139-baseline-module.log.txt`——后者可随时复现，是权威红测。

---

## 3. 用例清单（53）

| 组 | 条数 | 覆盖 |
|---|---|---|
| C01 | 5 | 精度碰撞前提 + 生产编码不同（2^53 / NTFS 形状 / dev 维度） |
| C02 | 3 | 两个方向的失真反例，证明指标不互相蕴含 |
| C03 | 7 | 边界与运行时校验（安全整数、2^53−1、2^53、2^64−1、2^64、0、负数、非 bigint、残缺对象） |
| C04 | 7 | 严格解析（前缀/版本/前导零/符号/空白/科学计数法/缺段/多段/过长/越界/往返） |
| C05 | 8 | 历史匹配三值（exact、legacy-safe、unsafe 的 dev/ino/两者、恰好可表示、逐字相同、舍入相似、无效输入） |
| C06 | 5 | 零依赖、导出面、类型测试仍在、返回值形状、四个 kind 可构造 |
| **C07** | **3** | **历史零值（本轮新增）**：`0:5`/`5:0`/`0:0` 一律 invalid + 回归锁 |
| **C08** | **8** | **匹配入口信任边界（本轮新增）**：手写 kind、kind 与 raw 不一致、number 字段、缺失/零/负/越界 + 正向控制 |
| **C09** | **5** | **有界解析（本轮新增）**：20 位上限、21 位不截断、10 万位、闸门顺序、错误优先级不变 |
| **C10** | **2** | **完整三值判定表 + match 语义边界（本轮新增）** |

C07/C08/C09/C10 = 18 条，正好等于 p0 从 2588 增到 2606 的增量。

---

## 4. 红证据

### 4.1 权威红测（基线模块 × 最终测试）

```
$ git show a0deb05:packages/storage/exact-identity.ts > packages/storage/exact-identity.ts
$ node tests/suites/139-fs-identity-exact.test.ts
not ok 31 - C07-01 历史零值分量 0:5 / 5:0 / 0:0 一律 invalid(zero-component)，raw 保留
not ok 32 - C07-02 历史零值记录与任何当前身份比较都只能 unprovable，绝不是 mismatch
not ok 34 - C08-01 手写 legacy-safe 但 dev 超出安全整数范围 → 不得 match
not ok 35 - C08-02 手写 legacy-safe 但 ino 超出安全整数范围 → 不得 match
not ok 36 - C08-03 未知 kind → 不得 match（不能靠"落到最后一个分支"兜住）
not ok 37 - C08-04 分类与 raw 不一致 → 不得 match
not ok 38 - C08-05 记录字段是 number 而不是 bigint → 不得 match（不做自动转换）
not ok 39 - C08-06 记录字段缺失 / 为零 / 负数 / 超出 64 位 → 不得 match
not ok 40 - C08-07 不可信的记录一律不得返回明确 mismatch（那是"确认不存在"的口吻）
not ok 45 - C09-04 长度闸门必须先于 BigInt 转换出现（源码顺序约束）
not ok 47 - C10-01 三值判定表全覆盖：每一格都有确定答案，且 unprovable 不被折叠
# tests 53   # pass 42   # fail 11
```

失败面与三个边界严格对应：C07 两条、C08 七条、C09 一条、C10 一条。

### 4.2 这三条**不是**红测（必须说清）

`C09-02`（21 位）、`C09-03`（10 万位）在基线模块上**也是绿的**。原因是
`BigInt('999…9')` 语法上合法、结果必然越界，同样落到 `out-of-range`。
它们的行为等价，所以只能算**特征化测试**——锁住"不截断、不进入转换后崩溃"这两件事。

真正的红测只有 `C09-04`：长度闸门在行为上不可观测（两种实现返回同一个 reason），
只能把"闸门存在且早于 `BigInt()`"钉在源码顺序上。这一条第一版写错了，详见 §6.3。

### 4.3 零值为什么必须落在解析层

基线把 `0:5` 判成 `legacy-safe`（两段都在 `2^53−1` 内），于是

```ts
matchRecord(parseStoredIdentity('0:5'), { dev: 5n, ino: 5n })
// → { kind: 'mismatch', reason: 'legacy-differs' }
```

一句"我确认它**不**是同一个对象"的断言，建立在一个可能是占位符的值上。如果这个记录
指向的回收 payload 还在，`mismatch` 会被下游读成"源对象已换、可以清掉"。
拒绝发生在解析层（`invalid` + `zero-component`），比较层自然继承 `unprovable`，
消费者只要按 `kind` 分流就不会看到两个矛盾的分类。

---

## 5. 三值判定表（修正后完整版）

`matchRecord(record, current)`——顺序即优先级：

| # | 记录侧 | 当前身份 | 结果 |
|---|---|---|---|
| 1 | `null` / 非对象 | 任意 | `unprovable('invalid-record')` |
| 2 | kind 未知 / 与 raw 不一致 / 字段不是 bigint 或与 raw 不符 | 任意 | `unprovable('invalid-record')` |
| 3 | `invalid`（含零值、形状错、越界） | 任意 | `unprovable('invalid-record')` |
| 4 | `legacy-unsafe`（dev 或 ino > 2^53−1） | 任意 | `unprovable('legacy-unsafe')` |
| 5 | 任意可信记录 | 不可用（0 / 越界 / 非 bigint） | `unprovable('current-identity-unusable')` |
| 6 | `exact`，数值相等 | 可用 | `match('exact')` |
| 7 | `exact`，数值不等 | 可用 | `mismatch('exact-differs')` |
| 8 | `legacy-safe`，数值相等 | 可用 | `match('legacy')` |
| 9 | `legacy-safe`，数值不等 | 可用 | `mismatch('legacy-differs')` |

四条不肯让步的规则：

1. **`unprovable` 不是 `mismatch`**——"看不见"和"不存在"是两件事，折叠会让真实存在的
   记录被当垃圾清掉。M04 专门咬这条。
2. **第 4 行先于第 5 行**：`legacy-unsafe` 与"当前不可用"同时成立时报 `legacy-unsafe`，
   与 FIX-01 口径一致（记录侧的问题优先暴露）。
3. **`legacy-unsafe` 不做舍入桶推断**，即便十进制写法与当前值逐字相同也不 `match`
   （`C05-05`）。
4. **`match` 只表示"同一个对象标识"**：不表示对象连续（同一 ID 可能被真实复用），
   更不构成操作授权（`C10-02` 把这条钉住）。本模块不导出任何 `canDestroy` /
   `authorize` / `upgradeLegacyIdentity`（`C06-02` 拦截 8 个禁用导出名）。

---

## 6. 变异验证

### 6.1 工具判别规则的修正（本轮的 D 节）

修正前后差异：

| 项 | FIX-01 口径 | R1 口径 |
|---|---|---|
| 类型探针成功条件 | 进程非零退出 | **必须命中预期的 `TS2578@expect-error 所在文件`**；只有无关模块的 `TS2345` → `SURVIVED` |
| 探针存活 | 只打印，脚本仍 exit 0 | **脚本 exit 1** |
| 非零退出但零断言失败 | 计为 KILLED | `PROBE-ERROR`（语法/导入/崩溃不得冒充咬住） |
| spawn 失败 / 超时 | 可能被当成"失败=咬住" | `PROBE-ERROR`，且脚本 exit 2 |
| 期望用例未全部变红 | 未区分 | `SURVIVED` + 列出实际命中的用例 |

自检（`--self-test`，喂合成结果，**不改文件**）：

```
PASS  行为探针：预期用例变红 → KILLED
PASS  行为探针：语法/导入错误（非零退出但零断言失败）→ PROBE-ERROR
PASS  行为探针：只有无关用例变红 → SURVIVED（判别力不归本探针）
PASS  行为探针：spawn 失败 → PROBE-ERROR
PASS  行为探针：超时 → PROBE-ERROR
PASS  类型探针：命中类型测试文件的 TS2578 → KILLED
PASS  类型探针：只有无关模块的 TS2345 → SURVIVED（不得冒充成功）
PASS  类型探针：tsc 仍然通过 → SURVIVED
[self-test] 8/8 judging rules hold
```

第 6、7 条是这一节的核心：类型探针只有在**它瞄准的那条 `@ts-expect-error` 反向失败**时
才算咬住。日志：`logs/mutation-judging-selftest.log.txt`。

### 6.2 十个探针的结果（最终字节）

| ID | 类型 | 变异 | 期望用例 | 结果 | 失败用例数 |
|---|---|---|---|---|---|
| M01 | 行为 | `encodeExactIdentity` 把 ino 转 Number | C01-02 | KILLED | 5 |
| M02 | 行为 | `encodeExactIdentity` 把 dev 转 Number | C01-05 | KILLED | 4 |
| M03 | 行为 | legacy-unsafe 不短路，落到数值比较 | C05-05 | KILLED | 7 |
| M04 | 行为 | `current-identity-unusable` 折叠成 mismatch | C05-07 | KILLED | 2 |
| M05 | 行为 | 移除 64 位范围校验与零值校验 | C03-03 | KILLED | 4 |
| M06 | 行为 | 允许 number 自动转 bigint | C03-06 | KILLED | 3 |
| M07 | **类型** | 放宽 `encodeExactIdentity` 参数类型允许 number | `TS2578@typecheck.ts:31/34/37` | KILLED | 3 条诊断 |
| **M08** | 行为 | **不再拒绝历史零值分量** | C07-01 | KILLED | 5 |
| **M09** | 行为 | **跳过匹配入口的分类自证** | C08-01 | KILLED | 7 |
| **M10** | 行为 | **移除 BigInt 前的长度闸门** | C09-04 | KILLED | 1 |

M01–M07 是 FIX-01 的探针，语义与变异点未改（M07 的**判定口径**按 6.1 收紧）。
M08–M10 只覆盖本轮三条边界，不追求数量。

两处需要如实标注的薄点：

- **M04 只有 2 条用例咬住**（C05-07 + C10-01），是全表最薄的。原因是
  `current-identity-unusable` 这个分支只有"当前身份不可用"才走到，场景本身窄。
- **M10 只有 1 条用例咬住**（C09-04），而它是**源码顺序**断言——本轮之前它是零。
  这正是 §6.3 的故事。

### 6.3 自我纠错：C09-04 第一版是假判别力

`C09-04` 初版写的是"`parseDecimalSegment` 函数体内出现过 `MAX_DECIMAL_DIGITS` 这个词"。
M10 删掉闸门代码行后，测试**仍然通过**——因为函数注释里也有这个词。

第一次运行的结果被**保留**：`logs/mutations-2026-12-04T07-21-22Z.json`，
M10 `SURVIVED`（exit 0，0 条失败），模块 SHA `3d1996eae710…`。

修正方式：先按行剥掉 `//` 与块注释，只在代码区找词，并同时要求闸门位置 < `BigInt(segment)`
的位置。修正后同一模块重跑：`logs/mutations-2026-12-04T07-22-25Z.json`，M10 `KILLED`。
之后又给模块头部补了 R1 边界说明段落（字节 21637 → 22452），在最终字节上第三次跑：
`logs/mutations-2026-12-04T07-29-32Z.json`，10/10。

三份日志的对照：

| 日志 | 模块 SHA（前 12） | 字节 | KILLED | 说明 |
|---|---|---|---|---|
| `…07-21-22Z.json` | `3d1996eae710` | 21637 | 9/10 | M10 存活（假判别力） |
| `…07-22-25Z.json` | `3d1996eae710` | 21637 | 10/10 | 修测试后 M10 咬住 |
| `…07-29-32Z.json` | `3b8fc6075418` | 22452 | 10/10 | 最终字节（含头部说明） |

保留第一份的原因：它证明"我原本以为咬住了，其实没有"。只留最终成功的那份，
会让读者以为这套探针一次就写对了。

### 6.4 恢复纪律

每个探针的执行序列固定为：

```
读原字节 → 内存 SHA 记录 → 写入变异 → 跑套件/tsc → 从内存写回原字节 → 重算 SHA 断言相等
```

三份日志里 `moduleSha256` 与 `moduleBytes` 都记录在案，最后一次运行后单独 `sha256sum`
复核为 `3b8fc6075418e8fa082863cf31d0eccd1e8832d8b3a55a644b68f4ffd18ed1df`。
本轮过程中还额外做过一次"手工施加 M07 再恢复"的独立验证（`cp` 备份 → 恢复 → 校验
SHA），未走脚本路径，结论一致。

---

## 7. 有什么仍然没被证明

1. **`match` 不证明对象连续**。同一个精确 ID 在删除后被真实复用，本模块无法识别——
   这是 FIX-02 的消费者资格问题，不是本模块能解决的。
2. **零值不是所有文件系统的普遍无效值**。本模块把 `dev=0` / `ino=0` 判为不可用，
   是**当前产品约束**（`C03-04` 的注释写明），不宣称"所有文件系统 `dev=0` 都必然无效"。
3. **`raw` 自证依赖解析器的完备性**。如果 `parseStoredIdentity` 漏了某种形状，
   `verifyRecord` 会跟着一起漏——两者共用同一实现，这既是"不维护第二套逻辑"的优点，
   也是单点失效面。C04 的 7 条用例是这个单点的防线。
4. **长度闸门只挡位数，不挡 CPU**。10 万位被拒绝时已经完成了一次 10 万字符的正则扫描
   （`C09-03` 实测仍在毫秒级），但没有做"输入总长度"的整体上限——那属于协议层。
5. **本模块没有任何生产者**。`identityOfStats()` 仍是 number 口径，运行期精度缺陷照旧。

---

## 8. 门禁

| 命令 | 结果 |
|---|---|
| `node tests/suites/139-…` | 53/53 pass，exit 0 |
| Suite 86 / 89 / 103 | 17 / 6 / 22 pass，全 exit 0 |
| `npm run typecheck` | exit 0 |
| `npm run typecheck:apps` | exit 0 |
| `npm run build:shell` | exit 0 |
| `npm run test:p0` ×3 | 2606 / 2603 / 0 fail / 2 skip / 1 todo，三次字节相同 |
| `git diff --check` | exit 0 |
| 冻结区集合比对 | 与获准清单完全一致（见 `logs/freeze-check.log.txt`） |

`tests/run-all.ts` 不解析任何 argv 筛选参数（DESIGN-01 轮已确认），所以"指定套件"
只能按文件单跑；`test:p0` 则是全量枚举。日志全部在 `logs/` 下。
