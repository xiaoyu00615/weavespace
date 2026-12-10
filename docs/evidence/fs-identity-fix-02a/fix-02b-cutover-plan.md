# FS-IDENTITY-FIX-02B · 切换计划（由 02A 提出，未执行）

> 本文件是**计划**，不是实施记录。02A 期间没有切换任何对外编码、没有迁移任何记录、
> 没有修改任何持久化介质。以下内容需要在下一轮获得批准后执行。

---

## 1. 为什么不能"逐个入口慢慢换"

身份字符串在本仓有三重身份：

1. **提交证据**：`writeConditional` 在 `rename` 前读临时文件，返回 `SaveResult.identity`；
2. **实时读数**：`identityOf()` 每次重新 `lstat`；
3. **持久化记录**：hidden / metadata / 回收记录 / 清单 / `.ws-internal` 里的字符串。

这三者**互相比较**：提交证据要与实时读数一致（否则"保存成功但对象已换"的判定反转）；
回收/恢复要拿记录去比实时读数（否则全部 `conflicted` / `STATE_CONFLICT`）。

只要其中一处换成 `wsid1:`，另外两处的字符串就**永不相等**。后果不是"慢慢变好"，
而是：隐藏刷新把所有对象判成已替换、回收记录全部停在冲突态、恢复一律拒绝。

**所以 FIX-02B 必须是一次原子切换**：所有生产者与消费者同一提交内改完。

---

## 2. 必须同步切换的清单

### 2.1 生产者（输出身份字符串的地方）

| # | 位置 | 现状 | 目标 |
|---|---|---|---|
| 1 | `local-provider.ts` `identityOf()` `:1816` | `lstat` number → `dev:ino` | `readPathIdentity` → `encodeExactIdentity` |
| 2 | `entryFacts()` `:1873` | 同上 | 同上（`EntryFacts` 是否需要编码版本字段需 D-4 批准） |
| 3 | `writeConditional` `committedIdentity` `:1712` | `lstat(temp)` number → `dev:ino` | `readPathIdentity(temp)` → `encodeExactIdentity`（仍必须在 `rename` **之前**读） |
| 4 | `trashPayloadFacts()` `:3102` | `lstat` number → `dev:ino` | 精确编码；签名返回类型不变（仍是 string） |
| 5 | `.ws-internal` 内容 `:1081` | `legacyIdentityText`（有损） | 精确编码 + 版本前缀；旧值按三值匹配读取 |
| 6 | 回收清单 `manifest.identity` | 记录字符串 | 精确编码；schema 变更需 D-3 批准 |
| 7 | hidden / metadata 记录 | 来自 #1 | 随 #1 一起变 |

### 2.2 消费者（拿身份字符串去比较的地方）

| # | 位置 | 现状 | 目标 |
|---|---|---|---|
| 8 | `objectMatchesIdentity()` `:1184` | 字符串 `===` | `matchRecord(parseStoredIdentity(记录), 实时精确身份)`，`unprovable` → UNKNOWN |
| 9 | `payloadStillMatches()` `:1214` | 字符串 `===` + 两处 size | 同上 + 保留 size 三方一致 |
| 10 | `trashEntry` 源复核 `:2808` | 字符串 `===` | 同上；`legacy-unsafe` 记录**一律拒绝**（不得返 MOVED） |
| 11 | `restoreEntry` payload 核对 `:2939` | 字符串 `===` | 同上 |
| 12 | `verifyRestoreSourceReadOnly` `:1007` | 清单 vs 记录字符串 | 两侧都解析后三值比较 |
| 13 | `moveEntry` 结果确认 `:2441`/`:2472` | 字符串 `===` | 同上 |
| 14 | `apps/server/src/server.ts` 的 hidden/metadata 比较与锚 | 字符串 | 随 #1 一起变；锚允许安全失效（D-4） |
| 15 | `apps/server/src/trash.ts`、`store/file-store.ts` 的四元组 key | 字符串 | 需要显式决定：**key 是否也切换**（见 §4.1） |

### 2.3 兼容读取层（必须与切换同批上线）

| 需求 | 做法 | 依据 |
|---|---|---|
| 旧记录（无前缀 `dev:ino`） | `parseStoredIdentity` → `legacy-safe` 可 match、`legacy-unsafe` 只能 `unprovable` | D-1 / D-2 |
| 旧记录与新读数比较 | 只能走 `matchRecord` 的三值；**禁止** `Number(exactIno)` 反向构造匹配 | D-5 |
| 无法确认归属的回收记录 | 停在 `conflicted`，可查看原因，不自动恢复、不自动删除 | D-1 / D-6 |
| 旧 `.ws-internal` | 读得到就按三值用；**不因编码不同自动重写** | D-2 |
| 升级时机 | 只在**本次操作**拿到 `FreshIdentity` 时惰性重写该条记录 | D-2（不批量升级） |

---

## 3. 切换顺序（同一提交内的逻辑顺序）

```text
1. 读：全部改 readPathIdentity / readHandleIdentity（生产者）
2. 写：encodeExactIdentity（生产者输出）
3. 比：全部改 matchRecord 三值（消费者）
4. 兼容：旧值按 legacy-safe / legacy-unsafe 分流
5. 删：legacyIdentityText 整段删除（不再有"降级写盘"）
```

**不允许**在中途发布。也不允许加"编码开关"：两套编码同时在线会让"这条记录是哪种口径"
变成运行时状态，而它实际是**数据的历史属性**（由字符串本身判断，不靠开关）。

---

## 4. 必须先批准的三个决策点

### 4.1 四元组 key 是否切换

`store/file-store.ts` 的 metadata 迁移用 `(projectId, path, dev, ino)` 之类的组合做去重 key。
若 key 里含编码后的身份字符串，切换编码会让**同一对象的旧 key 与新 key 不相等**，
去重失效 → 可能出现两条记录。

两条路：

- **A**：key 里改用精确身份的十进制分量（不带前缀）→ 新旧 key 对同一对象相等；
- **B**：key 保持字符串但当编码不同时视为不同 key → 需要一次迁移。

倾向 A，但它会改变"key 的字面内容"，属于存储格式变更，需要 D-3 批准。

### 4.2 `EntryFacts` 是否增加编码版本

前端目前把 `identity` 当不透明字符串用。切换后字符串以 `wsid1:` 开头，
若前端有任何"按 `:` 切分"的逻辑会坏。需要确认（02A 未改 Shell）。

### 4.3 降级路径

旧版本程序读到 `wsid1:` 字符串会当成"不认识的记录"（大概率判 `conflicted`）。
这是**可接受的失败方向**（不误删、不误恢复），但必须在发布说明里写清：
**升级后不可无损降级**。若要支持降级，只能引入"双写"或"兼容读取层"，二者都需要单独批准。

---

## 5. 验收设计要求（提交给 FIX-02B）

1. **切换前后同一对象的等价性**：同一文件，切换前 `identityOf` 与切换后的精确编码
   必须能通过 `matchRecord(legacy, exact)` 得到 `match(source:'legacy')`。
2. **三值不得折叠**：`legacy-unsafe` 记录在回收/恢复上必须得到 `unprovable` →
   UNKNOWN / 拒绝，**不得**变成 `mismatch` → 清理。
3. **不自动升级**：跑完一整轮对账后，旧记录字节不变（除本次操作触及的那一条）。
4. **协议形状不变**：`SaveResult.identity` / `EntryFacts.identity` 仍是 string。
5. **锚失效允许**：旧锚在新编码下必然失效，`409 ERR_METADATA_TARGET_CHANGED`
   属于预期行为，必须有测试固定这一点，而不是"想办法让旧锚继续有效"。
6. **回滚验证**：升级后若回退到 02A 代码，行为必须停在"拒绝/冲突"，不得误删。

---

## 6. 明确不在 FIX-02B 范围

- FreshIdentity / OperationEligibility 体系；
- 原生扩展（按身份原子 rename）；
- 真实 ID 复用检测（BigInt 无法解决）；
- 回收区业务语义变更（只换编码，不改流程）。
