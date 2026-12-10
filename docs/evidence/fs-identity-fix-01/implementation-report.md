# FS-IDENTITY-FIX-01 · 实施报告

> 分支 `wip/fs-identity-fix-01`，基线 `2e2695b`（父 `1df480e`，来源分支
> `wip/fs-identity-design-01`），冻结 main `79b99e53`。
> 本轮**只建立基础模块**：不接线生产消费者、不迁移历史配置、不改 manifest、
> 不改协议与锚、不改破坏性操作资格。**本轮完成不代表实际运行的 Provider 已消除
> 精度缺陷** —— 缺陷仍在 `local-provider.ts` 的 `identityOfStats()` 里，等 FIX-02。

---

## 1. 交付物

| 文件 | 字节 | 行 | SHA-256（前 16） |
|---|---|---|---|
| `packages/storage/exact-identity.ts` | 18042 | 397 | `b2bff58859a7e249` |
| `tests/suites/139-fs-identity-exact.test.ts` | 25784 | 552 | `607ccafd38094df4` |
| `tests/types/exact-identity.typecheck.ts` | 2523 | 62 | `c0b40e03f1402a15` |
| `tools/fs-identity/mutations-fix01.mjs` | 11085 | 284 | `ccdf7ab35b8334e4` |
| `docs/evidence/fs-identity-fix-01/design-review-decisions.md` | — | — | 见 `logs/manifest.md` |
| `docs/evidence/fs-identity-fix-01/implementation-report.md` | 本文件 | — | — |
| `docs/evidence/fs-identity-fix-01/test-and-mutation-report.md` | — | — | — |
| `docs/evidence/fs-identity-fix-01/logs/manifest.md` | — | — | — |

三个代码文件的哈希在**最后一次门禁之前**采集，并与 `logs/bytes-before-p0.txt`、
`logs/bytes-after-p0.txt` 两份记录的 `cmp` 结果一致（见 §6 与 `test-and-mutation-report.md`）。
完整指纹以 `logs/manifest.md` 为准——本文件写死哈希会在下一次回填时过期，
这是 DESIGN-01 轮已经踩过的坑。

---

## 2. 新模块的实际接口

```ts
export interface ExactEntryIdentity {
  readonly dev: bigint;
  readonly ino: bigint;
}

export const EXACT_IDENTITY_PREFIX: 'wsid1';
export const EXACT_IDENTITY_SEPARATOR: ':';
export const MAX_IDENTITY_COMPONENT: bigint;      // 2^64-1
export const MAX_LEGACY_SAFE_COMPONENT: bigint;   // 2^53-1

export class ExactIdentityError extends Error {
  readonly code: IdentityErrorCode;
}

export function assertUsableIdentity(id: ExactEntryIdentity): void;
export function encodeExactIdentity(id: ExactEntryIdentity): string;
export function parseStoredIdentity(raw: unknown): ParsedIdentity;
export function matchRecord(record: ParsedIdentity, current: ExactEntryIdentity): RecordMatch;

export type ParsedIdentity = /* exact | legacy-safe | legacy-unsafe | invalid */;
export type RecordMatch    = /* match | mismatch | unprovable */;
export type IdentityErrorCode        = 'NOT_AN_OBJECT' | 'NOT_BIGINT' | 'NEGATIVE' | 'OUT_OF_RANGE' | 'ZERO_COMPONENT';
export type IdentityInvalidReason    = 'not-a-string' | 'empty' | 'whitespace' | 'unknown-version'
                                     | 'segment-count' | 'empty-segment' | 'signed' | 'non-decimal'
                                     | 'leading-zero' | 'out-of-range' | 'zero-component';
export type LegacyUnsafeReason       = 'dev' | 'ino';
```

与任务书 §4 的建议接口**逐字一致**，没有改名。额外导出的三个常量与两个错误/原因
联合类型是**运行时校验必需的**（调用方要按 `code` 分流），不构成新的资格入口。

### 2.1 各函数的职责边界

| 函数 | 做什么 | **不**做什么 |
|---|---|---|
| `assertUsableIdentity` | 运行时拒绝：非对象、非 bigint、负数、> 2^64-1、0 分量 | 不判断"这个值是不是从磁盘读的" |
| `encodeExactIdentity` | 校验后产出唯一规范形 `wsid1:<dev>:<ino>` | 不解析、不比较、不落盘 |
| `parseStoredIdentity` | 把任意值分类成 `exact` / `legacy-safe` / `legacy-unsafe` / `invalid`，**保留原始串** | 不升级、不修复、不改写历史 |
| `matchRecord` | 三值比较（`match` / `mismatch` / `unprovable`） | 不授权、不判连续性、不猜舍入桶 |

### 2.2 一个刻意的"不导出"

不导出 `isUsableIdentity`（内部布尔版）。理由：一旦有个返回布尔的"可用性"函数，
调用方就会写成 `if (isUsable(id)) destroy()`——那是资格判定，不是数据校验。
对外只给"抛错"和"三值"，逼调用方按原因写分支。

---

## 3. 规范化编码

```
wsid1:<dev-decimal>:<ino-decimal>
```

| 规则 | 实现方式 |
|---|---|
| 十进制 | `bigint.toString(10)` |
| 无前导零 / 无符号 / 无空白 | 由 `encode` 的构造方式天然保证；`parse` 端用 `^(?:0|[1-9][0-9]*)$` 反向校验 |
| 上限 `2^64-1` | `MAX_IDENTITY_COMPONENT`，编码前 `assertUsableIdentity` 拦一次 |
| 版本前缀 `wsid1` | 独立命名空间，不用 `v2`（避免暗示"v1 仍精确"） |
| **零值不可用** | `dev === 0` 或 `ino === 0` → `ZERO_COMPONENT` |

**零值策略的措辞**（任务书 §5 要求）：这是**当前产品约束**——`dev === 0` 在实际
调用里常常是"取不到"而不是"真的 0"，`ino === 0` 在真实文件上几乎不出现。**本模块
不宣称所有文件系统的 `dev = 0` 都必然无效**；真遇到 dev 恒为 0 的文件系统，正确
做法是那时显式放开并补测试。

### 3.1 运行时校验，不只靠类型

`encodeExactIdentity` 的第一行就是 `assertUsableIdentity(id)`。原因写进了模块注释：
`as` 断言、`JSON.parse` 的返回值、跨进程边界都能把 number 塞进一个标注为 `bigint`
的位置。**类型只约束"有意调用"，不约束"运行时真实值"。**

---

## 4. 历史解析契约

`parseStoredIdentity(raw: unknown)` 的分类表（**检查顺序即契约**，因为调用方按
`reason` 分流）：

| 顺序 | 条件 | 结果 |
|---|---|---|
| 1 | 不是 `string` | `invalid / not-a-string` |
| 2 | 空串 | `invalid / empty` |
| 3 | 任何空白（含首尾） | `invalid / whitespace` |
| 4 | `^([A-Za-z][A-Za-z0-9]*):` 且 token ≠ `wsid1` | `invalid / unknown-version` |
| 5 | 以字母开头但没有 `token:` 结构 | `invalid / unknown-version` |
| 6 | 段数 ≠ 2（去掉前缀后） | `invalid / segment-count` |
| 7 | 某段为空 | `invalid / empty-segment` |
| 8 | 某段以 `+`/`-` 开头 | `invalid / signed` |
| 9 | 某段含非数字字符 | `invalid / non-decimal` |
| 10 | 某段有前导零 | `invalid / leading-zero` |
| 11 | 某段 > `2^64-1` | `invalid / out-of-range` |
| 12 | 带前缀且某段为 0 | `invalid / zero-component` |
| 13 | 带前缀 | `exact` |
| 14 | 无前缀且两段都 ≤ `2^53-1` | `legacy-safe` |
| 15 | 无前缀且任一 > `2^53-1` | `legacy-unsafe`（附 `unsafeComponents`） |

三处需要解释：

1. **第 12 条**：编码器拒绝 0，所以 `wsid1:0:5` 不可能是本模块产出的规范形。
   接受它就破坏了"编码/解析往返一致"这条不变量（`encode(parse(x)) === x`）。
2. **第 13 条只声明语法**。`kind: 'exact'` 的意思是"这串东西是规范的 `wsid1` 编码"，
   **不是**"这个值一定是某次无损读取写下来的"。解析与信任分离——信任要由写入侧
   的读取方式（`{ bigint: true }`）与 FIX-02 的接线共同保证。
3. **`legacy-unsafe` 不因"恰好可表示"升级**（A02）。`raw` 在任何分支都原样保留，
   因为调用方要显示、要人工判定时，原始串是唯一凭据。

---

## 5. 三值匹配判定表

`matchRecord(record, current)`：

| # | 记录 | 当前 | 结果 |
|---|---|---|---|
| 1 | `exact` 数值相等 | 可用 | `{ kind: 'match', source: 'exact' }` |
| 2 | `exact` 数值不同 | 可用 | `{ kind: 'mismatch', reason: 'exact-differs' }` |
| 3 | `legacy-safe` 数值相等 | 可用 | `{ kind: 'match', source: 'legacy' }` |
| 4 | `legacy-safe` 数值不同 | 可用 | `{ kind: 'mismatch', reason: 'legacy-differs' }` |
| 5 | `legacy-unsafe` | 任意 | `{ kind: 'unprovable', reason: 'legacy-unsafe' }` |
| 6 | `invalid` | 任意 | `{ kind: 'unprovable', reason: 'invalid-record' }` |
| 7 | 任意（除 5、6） | 不可用 | `{ kind: 'unprovable', reason: 'current-identity-unusable' }` |

三条不肯让步的地方：

1. **`unprovable` 不是 `mismatch`**。把"看不见"折叠成"不存在"，会让"其实还在、
   只是认不出"的记录被当成垃圾清掉。变异 M04 专门打这一条。
2. **`legacy-unsafe` 一律 `unprovable`，不做舍入桶推断**。A01.5 已经证明桶边界
   不是整齐的（同一 ulp=2 区间内同时存在宽 1/2/3 的桶），任何"按桶反推原值"的
   算法都必须精确复刻 V8 的 ties-to-even，错一次就会把**另一个对象**认成本对象。
3. **比较只用 bigint**。模块源码里没有 `Number(`、没有 `parseInt/parseFloat`、
   没有 `Math.`——由 C06-01 直接读源码断言，M01/M02 证明一旦引入就会被咬住。

`match` 的语义边界写在这里，也写进模块注释：

> `match` 只说明两份数据描述同一个**对象标识**。它**不**证明对象从未被替换
> （NTFS 序列号 16 位，回绕后完整 FRN 可重现），更**不**构成任何操作授权。

---

## 6. 类型保护

- 编译期证据：`tests/types/exact-identity.typecheck.ts`（62 行，**9 条**
  `@ts-expect-error` 指令）。它不进 `tests/run-all.ts`（只装 `*.test.ts`），
  只由 `npm run typecheck` 覆盖。
- 判别力来自 `@ts-expect-error` 的语义：**注解下一行必须报错**。所以只要有人把
  `encodeExactIdentity` 的参数放宽成 `bigint | number`，那个文件就会报
  `TS2578: Unused '@ts-expect-error'`，`tsc` 直接失败——不需要任何人记得来改测试。
- 实测（变异 M07，见 `test-and-mutation-report.md`）：把签名放宽后
  `tsc` 报 1 条 TS2345 + **3 条 TS2578**，exit 1。这条证据**只**证明类型闸门有效，
  不冒充行为探针。
- 运行时证据是另一套：C03-06 用 `as unknown as` 模拟"跨进程传进来的 number"，
  断言 `NOT_BIGINT`。两者**都要有**，缺一条就只剩一半保护。

### 6.1 已知局限（必须写清，不能假装没有）

`ExactEntryIdentity` 是**结构性**类型（`{ dev: bigint; ino: bigint }`），没有品牌。
后果：

```ts
const p = parseStoredIdentity('9007199254740992:5'); // legacy-unsafe
if (p.kind === 'legacy-unsafe') {
  matchRecord(parseStoredIdentity('…exact…'), { dev: p.dev, ino: p.ino }); // 类型上通过
}
```

也就是说：**类型系统不能阻止"把历史值当现场身份用"**。本轮**不**引入品牌/票据
体系——A05 明确规定本轮不实现 `FreshIdentity` 构造体系，把这一点留到 FIX-02。
本模块能做的三件事是：

1. 把"两种身份"在**语义**上分开（`ParsedIdentity` vs `ExactEntryIdentity`）；
2. 让未窄化的 `ParsedIdentity` 无法直接当 `current` 传（`@ts-expect-error` 第 8 条，
   因为 `invalid` 分支没有 `dev/ino`）；
3. 在文档与注释里写死"从 legacy 值构造现场身份"是禁令。

**第 3 条是契约，不是机制。** 报告不把它说成"已由类型保证"。

---

## 7. 为什么没有接入 `packages/storage/index.ts`

任务书 §10 允许"仅在为新增模块测试且确有必要时"接入导出链，并**要求说明**。
本轮的判断是**不接入**：

1. 套件 139 直接 `import … from '../../packages/storage/exact-identity.ts'`，
   路径导入已足够（仓库里也有先例：`101-…test.ts` 直接导入 `path-safety.ts`）；
2. 一旦接入 `index.ts`，这个模块就成了"生产模块的公开面"——而它还没有任何生产
   消费者。DESIGN-01 曾记录过一个真实教训：**两个同名 `identityOf`**（一个在
   Provider、一个在 Shell 的 `unsaved-marks.ts:219` 是路径键），按名字批量替换
   会误伤。在没接线之前扩大导出面，只会让下一次批量改动更容易误伤；
3. `index.ts` 属于"现有生产导出链"，冻结区里逐字写明不许动。

因此 `packages/storage/index.ts` **零修改**（`git diff` 为空，见
`logs/freeze-check.log.txt`）。

---

## 8. 生产冻结核对

| 检查 | 结果 |
|---|---|
| `git diff --stat -- packages apps plugins tests` | **空**（既有文件零修改） |
| `git status --short -- packages/storage/{local-provider,path-safety,index}.ts packages/project-registry apps plugins` | **空** |
| `git diff --stat -- tests/suites` | **空**（既有断言零修改） |
| `git diff --check` | exit 0 |
| 新增文件 | 4 个（模块 / 套件 / 类型测试 / 变异脚本）+ 证据目录 |

`local-provider.ts`、`path-safety.ts`、`project-registry/**`、`apps/server/**`、
`apps/shell/**`、`plugins/**`、配置格式、manifest 格式、项目根令牌、DR01 全部
实现——**均未触碰**。

---

## 9. 送给 FIX-02 的四条输入

这四条都是本轮**核对源码**得到的，不是推测。它们不改变本轮范围，但下一轮必须先读。

### 9.1 `manifest.identity` 参与判定（A03）

`local-provider.ts:940` 的 `row.identity !== expectedIdentity` 会让"配置已升级、
manifest 未升级"的在途 op **永久恢复不了**（`ERR_TRASH_STATE_CONFLICT`）。
→ FIX-02 必须设计迁移顺序，或者在恢复路径上引入 `matchRecord` 而**不是**继续用
字符串相等。本轮不动。

### 9.2 降级会让隐藏对象重新可见（A04）

`hidden.ts:114` 的 `rebound` 意味着"记录失效、对象显示"。旧版本读 `wsid1:…` 恒不等
→ 原本隐藏的文件重新出现。这是**用户可见的回退**，必须在发布说明里写清。

### 9.3 锚会失效一次（A07）

`metadataAnchorOf` 把 `identity` 串进了 sha256。编码一变，同一对象派生出的锚就变
→ 旧页面持有的锚触发 `409 ERR_METADATA_TARGET_CHANGED`。fail-closed，可接受，
但要事先告知。

### 9.4 真实数据里两类的比例（观测，不是结论）

- INV-01 实测（C: 卷，20000 个文件）：`ino` 越过 `2^53` 的有 **54** 个
  （0.27%），其中字符串不一致 **37** 个。这 54 个的历史记录按新规则全部
  `legacy-unsafe`。
- 本轮对仓库所在 D: 卷做了一次**内联一次性**观测（未新增脚本，§10 未授权）：

  ```bash
  node --experimental-strip-types -e "
    import('./packages/storage/exact-identity.ts').then(async (m) => {
      const { readdir, lstat } = await import('node:fs/promises');
      for (const f of await readdir('packages/storage')) {
        const num = await lstat('packages/storage/' + f);
        console.log(f, m.parseStoredIdentity(num.dev + ':' + num.ino).kind);
      }
    });"
  ```

  结果：8/8 全是 `legacy-safe`（D: 卷的 `ino` 很小）。**说明 `legacy-unsafe`
  不是普遍现象，而是与卷/文件创建量相关**——FIX-02 的兼容策略不能假设"全都安全"
  或"全都不安全"，必须逐条判。

> 这四条都**不是**"风险已关闭"。`RISK-FS-IDENTITY-01/02` 仍然开放。

---

## 10. 本轮没有做、也没有证明的事

| 事项 | 状态 |
|---|---|
| 让实际运行的 Provider 用上无损身份 | **未做**（FIX-02） |
| 历史配置/回收记录/manifest 的迁移 | **未做**（FIX-02，且需 D-1…D-6 批准） |
| 破坏性操作的资格改造 | **未做**（FIX-03） |
| `FreshIdentity` / 操作票据 | **未做**（A05 明确不授权） |
| 消除"两个不同对象拿到同一 ID"这一类风险 | **做不到**（编码层无法解决，只能靠竞争窗口与事后判定） |
| 证明真实文件系统上不会发生精度碰撞 | **未证明**（也不宣称） |
| 原生扩展 / 新平台依赖 | **未引入** |

**本轮只做一件事**：建立一个无损、可判别、不会给历史弱身份发操作资格的基础模块。
