# FS-IDENTITY-FIX-01-R1 · 实施报告

> 本轮是基础模块的**最后一次小型边界收口**。不重构模块、不接线生产消费者、不迁移
> 历史身份、不改 manifest、不改 Provider 行为。`match` 依旧**不是**操作授权。

- 基线：`a0deb059f7b89c9141d4666a82fd0b39e64433d5`（来源分支 `wip/fs-identity-fix-01`）
- 分支：`wip/fs-identity-fix-01-r1`
- 冻结 main：`79b99e53ed218e06ece85c49af70d4cd2385ac3a`（未动）

---

## 1. 一句话结论

三处运行时边界（历史零值、匹配入口的信任边界、有界解析）从"靠调用方自觉"改成
"模块自己验"，**全部先红后绿**；变异工具的判别规则同时修正，10 个探针在最终字节上
**10/10 咬住**，类型探针存活现在会让脚本非零退出。

---

## 2. 改动清单

| 文件 | 变更 | 规模 |
|---|---|---|
| `packages/storage/exact-identity.ts` | 修改（获准） | 397 → **473** 行；`+93 / −17` |
| `tests/suites/139-fs-identity-exact.test.ts` | 修改（获准） | 552 → **888** 行；35 → **53** 用例 |
| `tests/types/exact-identity.typecheck.ts` | 修改（获准） | 62 → **74** 行；9 → **11** 条 `@ts-expect-error` |
| `tools/fs-identity/mutations-fix01.mjs` | 修改（获准） | 284 → **503** 行；7 → **10** 变异 + `--self-test` |

最终字节（提交前实测）：

| 文件 | 字节 | SHA-256 |
|---|---|---|
| `exact-identity.ts` | 22452 | `3b8fc6075418e8fa082863cf31d0eccd1e8832d8b3a55a644b68f4ffd18ed1df` |
| `139-fs-identity-exact.test.ts` | 42601 | `c102d7a56a11b586b0f443184f23626db8e2eff5a6dc27a891c9c983328280f4` |
| `exact-identity.typecheck.ts` | 3227 | `1daf175a2d23f3b95392a76433d503fc0c57dd8d8660aa731acf47e9102296f4` |
| `mutations-fix01.mjs` | 20414 | `9abbe18bb8074cad98dc1e05003dab3bdeb463b0b17d4990c612b6a2cc3223c7` |

> 哈希以本节为准；`logs/manifest.md` 记录的是同一批值的复核结果。

**没有**接入 `packages/storage/index.ts`：新增/修改的导出面（`verifyRecord` 是
**不导出**的内部函数）不扩大生产可见面。理由与 FIX-01 相同——两个同名 `identityOf`
的教训说明"按名字扩散"比"不导出"危险。

---

## 3. A：历史零值分量

### 3.1 红（基线模块 + 最终测试）

```
not ok 31 - C07-01 历史零值分量 0:5 / 5:0 / 0:0 一律 invalid(zero-component)，raw 保留
not ok 32 - C07-02 历史零值记录与任何当前身份比较都只能 unprovable，绝不是 mismatch
```

基线模块把 `0:5` 判成 `legacy-safe`（两段都在 `2^53-1` 以内），于是
`matchRecord(parse('0:5'), {dev:5n, ino:5n})` 返回 **`mismatch('legacy-differs')`**——
一句"我确认它不匹配"的断言，建立在一个可能是占位符的值上。

### 3.2 绿

`parseStoredIdentity` 把零值检查**提到分类之前**，历史值与精确编码同一标准：

```ts
if (dev.value === 0n || ino.value === 0n) return invalid(raw, 'zero-component');
```

判定结果：`0:5` / `5:0` / `0:0` → `invalid`，`reason: 'zero-component'`，`raw` 逐字保留。
`matchRecord` 对 `invalid` 记录一律 `unprovable('invalid-record')`——**不是** `mismatch`。

### 3.3 为什么不选"legacy-safe 但比较时返回 unprovable"

那样会让同一个字符串有两个矛盾的分类：解析层说"这是可信的历史值"，比较层说
"不许用"。任何按 `kind` 分流的消费者（显示、标注、迁移）都会看到前者。分类只有
**一个**含义才不会分裂。所以拒绝发生在解析层，比较层自然继承。

### 3.4 不影响的既有行为

`C07-03` 把非零 `legacy-safe` 的 match / mismatch 与 `1:1`、`2398801474:12345`
全部锁住；`C03-04`（`assertUsableIdentity` 拒绝 0）与 `C04-05`（`wsid1:0:5`）未改。
带前缀的零仍是 `invalid`，只是理由的代码路径从分支内挪到了分支外。

---

## 4. B：匹配入口的信任边界

### 4.1 威胁模型

`matchRecord(record: ParsedIdentity, ...)` 的类型标注**只是调用方一侧的承诺**。
真实 record 来自 `JSON.parse` 过的配置、回收记录、跨进程消息，运行时它就是
`unknown`。类型系统管不到的地方有三类：

1. `kind` 是手写的（`'mystery'`、`'legacy'`、小写变体）；
2. `kind` 与 `raw` 不一致（声称 `legacy-safe`，raw 却是越界值）；
3. 字段不是 bigint（number、字符串、`undefined`）。

基线实现只要 `kind` 不属于 `invalid` / `legacy-unsafe`，就**直接进数值比较**并
返回 `match`。一个 `{kind:'legacy-safe', dev:9007199254740993n, ino:5n}` 会被判成
匹配——而 `9007199254740993n` 恰恰是"历史值不可能精确表达"的那个量级。

### 4.2 策略：让分类自证，复用同一个解析器

```ts
function verifyRecord(record: unknown): ParsedIdentity | null {
  // 1) kind 必须是四个已知值之一（未知 kind 不得落到最后一个分支）
  // 2) 用 raw 重新解析，kind 必须与解析结果一致
  // 3) 解析成功时，dev/ino 必须是 bigint 且与 raw 的值逐一相等
  // 4) 解析为 invalid 时直接返回它（比较层统一给 invalid-record）
}
```

四条纪律：

- **不维护第二套分类逻辑**。分类的唯一权威是 `raw`；`kind` 与字段都只是对它的一次
  "声称"。因此这里复用的就是 `parseStoredIdentity`——它已经包含长度、字符集、
  前导零、符号、零值、64 位范围的全部校验。
- **不做任何数值转换**。字段是 `number` 时直接不可信，**不**尝试 `BigInt(number)`：
  转换会把"上游传错了"变成"看起来正确"，而 number 一旦越界就已经失真。
- **不可信只能得到 `unprovable`**。这些输入既不能 `match`（会误判为同一对象），
  也不能 `mismatch`（那是"确认不存在"的口吻，会让真实存在的记录被清掉）。
- **判定顺序不变**：记录侧问题 → `legacy-unsafe` → 当前身份不可用 → 数值比较。
  `legacy-unsafe` 与"当前不可用"同时成立时仍报 `legacy-unsafe`，与 FIX-01 一致。

### 4.3 完整判定（C08 + C10 实测）

| 输入形态 | 结果 |
|---|---|
| 手写 `legacy-safe`，dev > 2^53−1 | `unprovable('invalid-record')` |
| 手写 `legacy-safe`，ino > 2^53−1 | `unprovable('invalid-record')` |
| 未知 kind（`'mystery'` / `''` / `42` / `null`） | `unprovable('invalid-record')` |
| kind 与 raw 不一致（任一方向） | `unprovable('invalid-record')` |
| 字段是 number（含 `1.0`） | `unprovable('invalid-record')` |
| 字段缺失 / 为 0 / 负数 / ≥ 2^64 | `unprovable('invalid-record')` |
| `raw` 缺失或不可解析 | `unprovable('invalid-record')` |
| **内容完全一致的记录（正向控制）** | `match` / `mismatch` 照旧 |

`C08-08` 是**成对控制**：证明上面那些拒绝来自"不自证"，而不是把路径堵死。
解析器自己产出的四类对象（exact / legacy-safe / legacy-unsafe / invalid）在
`C08-08` 与 `C10-01` 里都仍得到原结论——**没有引入"一律 unprovable"的退化**。

### 4.4 为什么不用"封闭结构/私有构造器"

TypeScript 的 `private` 与 `unique symbol` 品牌在 `JSON.parse` 之后**全部消失**。
要真封闭就得引入运行时构造器 + 序列化协议，那是 FIX-02 的协议变更范围，本轮
明确不做。用 `raw` 自证是**当前零协议变更前提下的最强方案**，且它的判别力可以被
变异探针验证（M09）。

---

## 5. C：有界解析

### 5.1 位置与顺序

```ts
if (segment === '') … 'empty-segment'
if (HAS_SIGN_RE.test(segment)) … 'signed'
if (!DIGITS_RE.test(segment)) … 'non-decimal'
if (!DECIMAL_SEGMENT_RE.test(segment)) … 'leading-zero'
if (segment.length > MAX_DECIMAL_DIGITS) … 'out-of-range'   // ← 新增
const value = BigInt(segment);                               // ← 一定在闸门之后
if (value > MAX_IDENTITY_COMPONENT) … 'out-of-range'
```

- 长度闸门放在字符集与**前导零之后**：错误优先级不变（`C09-05` 锁住
  `non-decimal` / `leading-zero` / `signed` 仍先于长度报出）。
- 上限 20 位来自 `2^64-1 = 18446744073709551615`（20 位）。21 位必然越界，
  所以长度检查不会误伤合法值。
- **长度通过 ≠ 值合法**：`18446744073709551616`（`2^64`）也是 20 位，仍要靠
  `MAX_IDENTITY_COMPONENT` 再判一次。两道检查都在。
- **绝不截断**：长度超限直接 `invalid`，`raw` 原样返回，`C09-02` 断言
  `'dev' in parsed === false`——invalid 结果不携带任何"值"。

### 5.2 这条边界的证据形态（必须说清）

`C09-02` / `C09-03` 在基线模块上**也是绿的**：`BigInt('1e5 位')` 语法合法，结果同样
越界 → `out-of-range`。也就是说这三条是**行为等价的特征化测试**，不是红测。
红测只有 `C09-04`——它把"闸门必须存在且必须早于 `BigInt()`"钉在源码上（行为上
不可观测，只能这样钉）。

`C09-04` 第一版写成"函数体内出现过 `MAX_DECIMAL_DIGITS`"，结果 M10（删掉闸门）**没咬住**：
函数注释里也有这个词。这是本轮最有价值的一次自我纠错，详见
`test-and-mutation-report.md` §6.3。修正后先剥注释再找，M10 稳定咬住。

---

## 6. 本轮**没有**做的事（对应停止条件）

| 项 | 状态 |
|---|---|
| FIX-02（生产消费者接线） | **未启动** |
| `local-provider.ts` / `path-safety.ts` / `index.ts` | 未修改（`git status` 为空） |
| `apps/**`、`plugins/**`、`packages/project-registry/**` | 未修改 |
| 历史配置 / 回收记录 / manifest 迁移 | 未做 |
| 回收区行为 | 未变 |
| 项目根令牌 / 锚 / 协议字段 | 未变 |
| `FreshIdentity` / `OperationEligibility` / 任何授权 API | **未实现**（`C06-02` 继续拦截 8 个禁用导出名） |
| DR01 已验收实现 | 未动 |
| `main` 合并 | 未做 |

因此：**Provider 运行期的精度缺陷照旧存在**。本轮只保证"接进去之后有一个无损、
可判别、不会给历史弱身份发资格的基础模块"。`RISK-FS-IDENTITY-01/RISK-FS-IDENTITY-02`
**仍未关闭**。

---

## 7. D-1～D-6 仍待批准

沿用 `docs/evidence/fs-identity-design-01/legacy-compatibility-and-migration.md` §7 的
六条决策，本轮**没有**任何一条被默认执行：

| 编号 | 议题 | 本轮影响 |
|---|---|---|
| D-1 | 旧记录如何在 UI 上呈现（"精确"/"历史"/"无法确认"） | 未触及显示层 |
| D-2 | 是否保留旧值以便无损回滚 | 未改任何持久化格式 |
| D-3 | 惰性重写的触发点 | 未做迁移 |
| D-4 | 无法确认归属的回收记录处置（本模块给 `unprovable`） | 未接线，**不自动恢复也不自动删除** |
| D-5 | 混合编码下的回收区状态 | 未改回收区 |
| D-6 | 降级路径的最低兼容验证 | 未做降级验证 |

D-1 / D-2 未获批之前**不得进入 FIX-02**。
