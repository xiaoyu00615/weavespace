# 精确文件身份编码契约（FS-IDENTITY-DESIGN-01 / 阶段 C）

**本文件定义"文件对象身份"这一个概念的最小、独立、可测试的基础模块。**
**只给设计，不实施。目标读者是实现者与审查者。**

---

## 1. 目标与非目标

### 1.1 目标

1. 单个身份值从**读取到落盘**全程无损；
2. 编码自描述：能区分"精确值"与"历史可能舍入值"；
3. 失败可判定：读不到就抛 `IdentityUnavailable`，不返回 `null` 与"不存在"混同；
4. 破坏性操作资格**在类型上**无法由历史字符串构造；
5. 现有模块边界不变：不新增平台依赖、不改项目根契约、不改协议。

### 1.2 非目标

| 非目标 | 理由 |
|---|---|
| 不把 `size`/`mtime`/`nlink` 全部改 BigInt | 只要求**身份取值路径**无损；其它字段改类型会扩散到排序、展示、协议 |
| 不合并 `rootToken` | 见 `identity-eligibility-matrix.md` §5 |
| 不改 `SessionIdentity` / `opId` / `workspaceKey` / Shell 的 `identityOf(mark)` | 它们不是文件对象身份（后者同名不同物） |
| 不引入自动重新授权 | 任务书明令禁止 |
| 不承诺"身份相等 = 对象连续" | 见 §6 |

---

## 2. 编码设计

### 2.1 值类型

```ts
/** 精确对象身份：只允许由 BigInt Stats 构造。 */
export interface ExactEntryIdentity {
  readonly dev: bigint;
  readonly ino: bigint;
}
```

### 2.2 规范化字符串

```
wsid1:<dev-decimal>:<ino-decimal>
```

示例：`wsid1:2398801474:11258999070272339`

| 决策 | 选择 | 理由 |
|---|---|---|
| 基数 | **十进制** | 与现有 `dev:ino` 可读性一致；配置 diff 里能直接和 `fsutil`/资源管理器对照；十六进制需要补零规则，容易出现 `0x1c0abf` 与 `0x001c0abf` 两种写法 |
| 分隔符 | `:` | 与现有格式相同，日志解析脚本不用重写 |
| 版本前缀 | **`wsid1`** | 见 §2.3 |
| 前导零 | **禁止** | 一个值只有一种写法，否则字符串比较会失效 |
| 符号 | **禁止** | 身份是无符号 64 位；出现 `-` 说明上游有 bug，必须报错而不是容忍 |
| 空白 | **禁止** | 避免 `" wsid1:1:2"` 与 `"wsid1:1:2 "` 被当成不同身份 |

### 2.3 为什么必须有版本前缀，且为什么叫 `wsid1`

现状：配置里已有大量**无前缀**的 `dev:ino`，它们是 number 口径的产物，**可能已经不是真实 ID**。
新编码必须让读取侧一眼分辨这两类值，否则只能靠"猜"。

选 `wsid1` 而不是 `v2:` 的理由：

- `v2` 会让人以为"这是文件身份的第二个版本"，从而推出"v1 只是旧一点、仍然精确"——恰恰相反，
  v1（无前缀）**可能不精确**；
- `wsid1` 是独立命名空间（weavespace identity, version 1），与"历史值"不是同一版本序列；
- 将来若出现 ReFS 128 位 ID，可以用 `wsid2` 并行，不与旧值混淆。

**这是对 INV-01 `repair-options.md` §"v2:dev:ino" 建议的一处修正**：前缀的语义应当是
"精确编码的命名空间"，不是"文件身份的第 2 版"。

### 2.4 解析规则（严格）

```ts
const EXACT_RE = /^wsid1:(0|[1-9][0-9]{0,19}):(0|[1-9][0-9]{0,19})$/;
const LEGACY_RE = /^(0|[1-9][0-9]{0,19}):(0|[1-9][0-9]{0,19})$/;

type ParsedIdentity =
  | { kind: 'exact'; value: ExactEntryIdentity }
  | { kind: 'legacy'; dev: string; ino: string }   // 无前缀：可能是舍入值
  | { kind: 'invalid'; reason: string };
```

三条硬规则：

1. `0|[1-9][0-9]{0,19}`：不接受 `007`、不接受 `+7`、不接受空段；
2. 超出 `2^64-1` → `invalid`（不是"当成大数处理"）；
3. **不提供** `legacy → exact` 的转换函数。没有 `upgradeLegacyIdentity()` 这种东西。
   历史值只能按 §2.5 处理。

### 2.5 历史值（无前缀）的三种可能

一个无前缀的 `dev:ino` 可能是：

| 情况 | 判定方式 | 处理 |
|---|---|---|
| A. 该值在 `2^53` 以内 | 数值本身可精确表示 | 仍标记 `legacy`，但 `precise: true` 可推出 |
| B. 该值超过 `2^53` 且**不可**被 double 精确表示 | `BigInt(Number(ino)) !== ino` 恒成立，无法回推 | **只能当弱匹配** |
| C. 该值超过 `2^53` 但恰好可表示（如 `…000`） | 同上 | 仍按 B 处理（无法区分） |

关键：**B 与 C 在字符串上不可区分**。因此任何"把 legacy 值转成 exact"的实现都会把 C 类
误判成"精确"，从而让一个不可靠的值获得强资格。这就是禁止 `Number(exactIno)` 反推的原因。

---

## 3. 获取规则

### 3.1 唯一允许的读取方式

```ts
async function readEntryIdentity(absPath: string): Promise<ExactEntryIdentity> {
  const s = await lstat(absPath, { bigint: true });   // 必须
  return { dev: s.dev, ino: s.ino };
}
```

### 3.2 五条禁令

| 禁令 | 为什么 |
|---|---|
| 禁止 `identityOfStats(默认 Stats)` | 默认 Stats 的 `ino` 是 number，精度已丢，无法恢复 |
| 禁止 `BigInt(numberValue)` | 只是把已经错的值转成 bigint，`BigInt(Number(ino)) !== ino` 永远是错的那个 |
| 禁止用 `Number.isSafeInteger` 当判据 | 它是"这次是否失真"的**事后**判断，不是"这次是否可信"的**事前**判据；用它做分支会让同一模块里两种精度标准并存（INV-01 的 H03 就是这个病） |
| 禁止从路径/内容哈希派生身份 | 路径可被替换，哈希是内容身份（第八种身份），语义不同 |
| 禁止在保存后回读目标路径当提交证据 | 那正是 `R1-02` 修掉的错误（`hidden-refresh.ts:75-76` 的注释） |

### 3.3 不支持的文件系统

`dev`/`ino` 为 `0`、或同一路径两次读取给出不同身份（网络盘、某些 SMB/虚拟文件系统）时：

```ts
throw new IdentityUnavailableError('ERR_ENTRY_IDENTITY_UNAVAILABLE');
```

**不得**退化为"路径相等即同一对象"。Provider 已有 `ERR_COMMAND_UNSUPPORTED`（`server.ts:2310-2315`）
的语义先例：宁可不提供能力，也不提供错误的能力。

---

## 4. 生产入口清单与改造点

十二个入口，全部集中在 `packages/storage/local-provider.ts`（除标注外）。**每个入口都必须
回答"改成精确身份后，哪些既有行为必须保持不变"**。

| # | 入口 | 现状 | 改造 | 不得改变的行为 |
|---|---|---|---|---|
| 1 | `identityOf()` `:1718-1732` | `lstat`（number）+ 模板串 | 改 `readEntryIdentity`，返回 `wsid1:…` | 路径不存在时返回 `null`（不改抛错语义）；越界路径抛原有错误码 |
| 2 | `entryFacts()` `:1786-1791` | `lstat` + `${dev}:${ino}` | 同上；`identity` 为精确串 | `kind`/`size`/`untrusted` 语义不变；`size` 仍为 number |
| 3 | `writeConditional` 提交证据 `:1622-1630` | 对临时文件 `lstat`（number），rename **前**取 | 改精确；位置不变 | 取不到时保持 `undefined`，绝不回填目标路径 |
| 4 | `writeOwnFileAtomically` 临时身份 `:556` | `handle.stat()`（number） | `handle.stat({ bigint: true })` | 仍是"关闭前取、rename 前复核"的顺序 |
| 5 | `moveEntry` 源核对 `:2139-2140` | `${info.dev}:${info.ino}` | 精确比较 | 顺序不变：类型判定 → 身份 → 任何副作用之前 |
| 6 | `objectMatchesIdentity` `:1111-1118` | `lstat`（number）+ 串比较 | 接受 `ExactEntryIdentity` | 异常一律 `false`（"读不出来 ≠ 匹配"） |
| 7 | `trashEntry` 源复核 `:2719-2728` | 同上 | 精确比较 | `ERR_ENTRY_SOURCE_CHANGED` 语义不变 |
| 8 | `payloadStillMatches` `:1131-1146` | 身份 + 双 size | 身份改精确，size 逻辑不变 | 三方（记录/清单/磁盘）一致必须保留 |
| 9 | `restoreEntry` `:2933`/`:2956` | 用记录里的 `expectedIdentity` | 记录值经 §2.5 归一；**只有能证明精确时**才允许作为预期 | 不一致仍 `ERR_TRASH_STATE_CONFLICT`/`UNKNOWN`，不搬 |
| 10 | `reserveExclusive` / `reservePlaceholderOwned` / `probeReservation` / `releaseReservation` / `ensureReservationOwned` `:1149-1180+`、`:2300-2338` | `EntryIdentity`（number） | 精确 | `owned`/`missing`/`foreign`/`failed` 四态不变；`failed` 仍进 `UNKNOWN` |
| 11 | `trashPayloadFacts` `:2970+` | `lstat`（number） | 精确 | `present`/`missing`/`unsafe` 三态不变，探测失败仍**抛出**而不是 `missing` |
| 12 | `.ws-internal` 目录身份 `:1011`/`:1049` | `identityOfStats(ownerStats)`（number） | 精确；标记内容写 `wsid1` | 不匹配时**更新标记**而不是报错（项目被复制/移动是合法场景） |

### 4.1 参数传递面

`EntryIdentity` 从 `{dev: string; ino: string}` 改为 `ExactEntryIdentity` 会影响签名：

- `moveEntry(expectedIdentity)`、`trashEntry(expectedIdentity)`、`restoreEntry(expectedIdentity)`
  的 `expectedIdentity` 目前是 `string`，由 Host 从配置或客户端传下来。
- **不能**一律改成 `ExactEntryIdentity`：它必须能接受历史值。
- 正确做法：拆成两个入参语义——

```ts
// 历史预期（可能不精确）：只能用于 D02 匹配
expected: RecordIdentity
// 本次资格（必然精确）：用于 D03
fresh: FreshIdentity | null     // null = 调用方未能取得，破坏性操作必须拒绝
```

破坏性方法签名要求 `fresh` 非空，是**唯一**能把"旧身份不得单独获得资格"落进类型的地方。

---

## 5. 同一 Stats 上的混合字段

切到 `{ bigint: true }` 会让**所有**字段变 bigint，不只是 dev/ino。必须显式处理：

| 字段 | 现状用途 | 改造后 | 注意 |
|---|---|---|---|
| `dev` / `ino` | 身份 | `bigint` | 保持 |
| `size` | 展示、`payloadStillMatches` 三方比对 | 边界处 `Number(s.size)` | 文件 > 2^53 字节（8 PB）在本产品不具备现实性，但必须**在边界集中转换**并写注释 |
| `mtime` / `mtimeMs` | 排序、展示 | `Number(...)` | `bigint` 模式下 `mtimeMs` 也是 bigint；混用会静默算出 `0n` |
| `nlink` | `tmpFileStillOwned` 的 `nlink === 1` | `s.nlink === 1n` | 不要写 `Number(s.nlink)`，`1n` 直接比更清楚 |
| `birthtimeNs` | 项目根令牌 | 不变（`path-safety.ts` 已用 bigint） | 根契约不改 |
| `isFile()` / `isDirectory()` | 类型判定 | 不变 | 方法行为与是否 bigint 无关 |

**一条实现纪律**：把"取 bigint Stats"封装成**一个**函数，所有非身份字段的 `Number()` 转换
也集中在这一个函数里。散落的 `Number(s.size)` 会变成新的不一致源。

---

## 6. 比较语义：三值，不是布尔

```ts
type IdentityComparison = 'same' | 'different' | 'unprovable';
```

| 场景 | 结果 |
|---|---|
| 两次读取成功且 `dev`/`ino` 都相等 | `same`（**仅表示这一刻同一对象**） |
| 两次读取成功且任一不等 | `different` |
| 任一侧读不到、抛出、或值为 legacy 且落在不安全区间 | `unprovable` |

`unprovable` 的处置必须由**消费者**决定（见 `identity-eligibility-matrix.md` §3 的 D02/D03），
基础模块不替它决定。

### 6.1 `same` 到底证明了什么

| 能证明 | 不能证明 |
|---|---|
| 两次读取之间对象**没有被删除重建**（在序列号未回绕的前提下） | 对象从创建至今是同一个（序列号可回绕，ID 可被复用） |
| 硬链接的两个路径指向同一对象 | 同一路径的内容没被改过（内容身份是另一回事，用 `sha256:`） |
| 原子替换（temp+rename）后目标已是新对象 | 未来一刻仍是同一对象（TOCTOU） |

这张表要直接写进模块的 TSDoc，防止下一个读者又把它当充分条件。

---

## 7. 资格：`FreshIdentity` 品牌类型

```ts
declare const freshIdentityBrand: unique symbol;

/** 只能由 readEntryIdentity 在本次操作内产生；不提供任何反序列化入口。 */
export interface FreshIdentity {
  readonly [freshIdentityBrand]: true;
  readonly dev: bigint;
  readonly ino: bigint;
  /** 取得时刻（单调时钟，用于跨度检查） */
  readonly obtainedAt: number;
  readonly source: 'lstat' | 'stat' | 'handle';
}
```

设计要点：

1. **没有** `parseFreshIdentity()`、没有 `fromJSON`、没有构造函数导出 → 历史字符串在类型上
   无法变成 `FreshIdentity`；
2. 破坏性 API（`moveEntry` / `trashEntry` / `restoreEntry` / `releaseReservation`）要求
   `FreshIdentity`，因此"用旧记录直接搬"无法通过类型检查；
3. **类型不是运行时检查的替代**：`FreshIdentity` 只防止"无意构造"，防不了"故意伪造"
   （`as` 断言）。因此每个破坏性入口仍必须在动手前重新 `lstat` 一次并比对——
   这一条写进 `implementation-plan.md` 的验收用例，不能只靠类型。

跨度检查：`obtainedAt` 与使用时刻的差超过阈值（建议 2000 ms，可配）时，
要么重新读取，要么降级为 `UNKNOWN`。阈值不是安全参数，是**暴露窗口**的显式化。

---

## 8. 失败语义（fail-closed 方向表）

| 操作 | 身份读不到 | 身份不匹配 | 身份 legacy 且在 unsafe 区间 |
|---|---|---|---|
| 列表/展示（D02） | 不显示标注/隐藏仍生效（各有既定方向） | 视为不匹配，记录保留 | 同"无法确认"，记录保留 |
| 保存（D04） | 不带 `identity`，调用方 `skip` | `CONFLICT` | 不带 `identity` |
| 结构变更（D03） | `REJECTED` | `REJECTED` + 具体码 | `REJECTED`（`ERR_ENTRY_IDENTITY_UNVERIFIED`） |
| 回收（D03） | `REJECTED` | `REJECTED` | 同上 |
| 恢复（D03） | `REJECTED` | `REJECTED` | 同上 |
| 对账（D02） | `conflicted` | `conflicted` | `conflicted`（**不得 `missing`**） |
| 内部标记 | `ERR_TRASH_UNAVAILABLE` | 更新标记（合法场景） | 更新标记 |

**唯一允许"写入"的方向**：内部所有权标记在不匹配时更新（因为项目被复制/移动是合法场景）。
除此之外全部 fail-closed。

---

## 9. 与项目根身份的边界

| 项 | 文件对象身份 | 项目根身份 |
|---|---|---|
| 值 | `wsid1:dev:ino` | `${dev}:${ino}:${birthtimeNs}`（保持现状） |
| 精度 | 本轮改为精确 | **已经是精确**（`path-safety.ts:241-272` 全 BigInt） |
| 用途 | D01–D04 | 授权边界与记录作用域 |
| 是否合并 | **否** | **否** |

两者都精确之后仍然**不能**合并：根的 `birthtimeNs` 参与"根是否被换过"的判定，而文件身份
没有这一项；把 `birthtimeNs` 加进文件身份会改变所有既有字符串。

---

## 10. 可测不变量（实现阶段的验收锚点）

| 编号 | 不变量 | 检查方式 |
|---|---|---|
| INV-C1 | 所有持久化身份都带 `wsid1:` 前缀 | 全量配置扫描 + 写路径单测 |
| INV-C2 | 身份路径上不出现 `Number(`/`String(number)` | 对该模块做静态检查（grep/AST） |
| INV-C3 | 身份读取一律 `{ bigint: true }` | 静态检查（12 个入口逐一） |
| INV-C4 | legacy 值不可能被转成 `FreshIdentity` | 类型测试（`@ts-expect-error`） |
| INV-C5 | 比较是三值 | 属性测试：`same`/`different`/`unprovable` 全覆盖 |
| INV-C6 | 提交证据只来自提交侧 | 用例：`afterCommit` 替换后证据必须不变 |
| INV-C7 | 根令牌字符串与本轮之前**逐字节相同** | 冻结测试（固定输入 → 固定输出） |
| INV-C8 | 非法编码一律 `invalid`，不做容错 | 表驱动：前导零、`+`、空段、超 64 位、大写前缀 |
| INV-C9 | `dev`/`ino` 为 0 或读取不稳定 → `IdentityUnavailable` | 注入桩 |
| INV-C10 | `size`/`mtime`/`nlink` 的数值行为与改造前一致 | 快照测试（同一份 Stats 桩） |
| INV-C11 | `metadataAnchorOf` 的输出与本轮之前逐字节相同 | 冻结测试（锚是协议的一部分） |
| INV-C12 | Shell 的 `identityOf(mark)` 未被改动 | 冻结测试（`JSON.stringify([projectId, path])`） |

INV-C7 与 INV-C11 特别重要：它们保证"改身份编码"不会顺带改掉**协议**。根令牌与资源锚都会
出现在请求/响应里，一旦变化，旧客户端立刻失配。
