# UI-F03-B4-R4-01-DR01 · TASK-1A 交付证据

## 1. Git 基线

| 项 | 值 |
|---|---|
| 设计分支 | `wip/ui-f03-b4-04-01-dr01-mark-design` |
| 实施分支 | `wip/ui-f03-b4-04-01-dr01-task1a`（从 `bc92a5d7aaaaf62bb7b6badef3681e4f94945b76` 新建） |
| 父提交 | `bc92a5d7aaaaf62bb7b6badef3681e4f94945b76` |
| `main` / `origin/main` | `79b99e53ed218e06ece85c49af70d4cd2385ac3a`（未变化） |
| 工作区（提交前） | 仅本任务新增的 3 个文件，无其它改动 |

## 2. 文件变更清单

| 文件 | 性质 |
|---|---|
| `apps/shell/src/state/unsaved-marks.ts` | 新建：纯存储基础模块（无写入接口、无运行时接入） |
| `tests/suites/126-dr01-unsaved-marks-storage.test.ts` | 新建：43 个顶层测试，自动被 `test:p0` 发现 |
| `docs/evidence/ui-f03-b4-r4-01-dr01/task1a-report.md` | 本证据 |

未修改任何既有生产代码、测试、配置、设计文档、`docs/36`、Host / G 项。

## 3. 实际实现的接口

- 常量：`MARKS_PREFIX`、`MARKS_LAST_KEY`、`MARKS_MOVING_KEY`、`MARKS_MOVING_CORRUPT_KEY`、`MARKS_VERSION = 1`、`MAX_HINTS/MARKS/CARRY/MARK_ENTRIES/MOVING/DONE/CHAIN/ATTEMPTS/MARKS_LENGTH/MOVING_LENGTH`。
- 键：`unsavedMarkKey(workspaceKey): string | null`（非法身份返回 `null`，不生成有效数据键）。
- 类型：`UnsavedMark`、`MarksCommit`、`PersistedMarksV1`、`PersistedPointerV1`、`MovingEntry`、`PersistedMovingV1`、`MarkPlanInput`，以及 `MarksRead` / `PointerRead` / `MovingRead` / `QuarantineRead` 四态结果。
- 纯函数：`identityOf`、`digestOf`、`hasForbiddenKey`、`buildRecord`、`classifyCapacity`。
- 只读 API（全部以 `StorageLike` 为首个参数）：`readUnsavedMarks`、`readPointer`、`readMoving`、`readQuarantine`、`isQuarantined`、`createMarksReader`。
- 零写入保证：模块内没有 `setItem` / `removeItem`；读取路径的异常一律产出 `unavailable` 或三态 `unavailable`。

## 4. 设计与实际代码的差异

| 项 | 设计文档 | 本轮实现 | 理由 |
|---|---|---|---|
| 读取函数签名 | `readUnsavedMarks(key)`（隐含实例持有存储） | `readUnsavedMarks(storage, key)` + `createMarksReader` | 任务书要求可注入 `StorageLike`、新建实例仍识别隔离 |
| `unsavedMarkKey` | `string` | `string \| null` | 禁止无效身份生成有效数据键 |
| 指纹编码 | `identity = projectId + '\u0000' + path`，`'\n'`/`'\u0001'` 拼接 | 结构化 JSON（`[projectId, path]` 数组排序）+ UTF-8 字节 | R7 拼接有确定性歧义；本轮修正 |
| FNV-1a 64 | 双 32 位通道 | 标准 BigInt 64 位，16 位小写十六进制 | 输出格式不变，便于固定向量校验 |
| `isQuarantined` | `boolean` | `boolean \| null`，另有 `readQuarantine` 三态 | 读取失败不得报告"未隔离" |
| `MarkPlan` | 含 retention/counts 的完整计划 | `MarkPlanInput` 只含本轮需要的三字段 | 不实现 `planMarkSet`，不反向依赖 TASK-2 |
| `classifyCapacity` | 设计中没有该函数 | 新增纯容量分类（too-many / carry-exceeded / too-large） | 落实 §5.6，供后续写侧复用；不裁剪 |
| `PERSIST_VERSION` | 设计注释误写为 5 | 未改；实测为 1，`MARKS_VERSION` 独立也为 1 | 不得据此修改既有版本 |

## 5. 红测与绿测

- 红测：先写 `126-dr01-unsaved-marks-storage.test.ts`，运行 `node tests/suites/126-...test.ts`，退出码 1，`ERR_MODULE_NOT_FOUND`（模块尚不存在），确认有效失败。
- 绿测：实现模块后重跑，**43 tests / 43 pass / 0 fail**（退出码 0）。
- 历史编号对应（本轮只完成映射中的基础判据，未运行 R7 全阶段测试）：

| 本轮测试 | 对应 R7 规划 |
|---|---|
| A1–A4 / A5–A6 | T1 T2 T9 T14（键、版本、身份） |
| B1–B5 / B8 | T14 T15 T33 T55（四态、零写入、异常不降级） |
| B6 | T68 T78（指针 digest 必填） |
| B7 | T16 T66（日志结构校验） |
| B9 / B10 | T67 T76 T33（声明 digest 校验、禁止字段按属性名） |
| C1–C8 | T28 T42 T67 T76 T77（指纹顺序/分区/编码/固定向量） |
| D1–D7 | T57 T65 T73 T77（事务身份、savedAt、字节稳定） |
| E1–E7 | T42 T50 T52 T61（预算而非硬上限、总数防御、不裁剪） |
| F1–F5 | T69 T81 T82（隔离只读三态） |

R7 的 T1–T91 / M1–M72 / M56b 仍是**全阶段规划**；本轮未宣称它们已实现或通过。

## 6. 变异探针（BITTEN / SURVIVED）

原始文件 SHA-256：`67e95b8220a7c12c7be51136efe01f95eec171b81229028d36e103f0cd3d303f`，每次变异后均逐字节还原，还原后 SHA-256 一致。

| # | 变异 | 结果 | 被咬住的测试 |
|---|---|---|---|
| P1 | `catch` 返回 `absent` | **BITTEN** | DR01-B5 |
| P2 | 跳过身份校验 | **BITTEN** | DR01-A6 |
| P3 | 不验证内容 digest | **BITTEN** | DR01-B9 |
| P4 | 恢复有歧义的拼接身份 | **BITTEN** | DR01-C6 |
| P5 | `buildRecord` 继承旧 `txn` | **BITTEN** | DR01-C4 / D2 / D4 |
| P6 | 每次重写 `savedAt` | **BITTEN** | DR01-D1 |
| P7 | 只查 marks 数量、不查总数 | **BITTEN** | DR01-E4 |
| P8 | 隔离读取失败当作未隔离 | **BITTEN** | DR01-F3 / F5 |

8 / 8 BITTEN，0 SURVIVED。

## 7. 门禁（实际命令与结果）

| 命令 | 结果 |
|---|---|
| `node tests/suites/126-dr01-unsaved-marks-storage.test.ts` | 43 pass / 0 fail，退出码 0 |
| `npm run test:p0` | `1..1909`，`# pass 1907`、`# fail 0`、`# skipped 2`，退出码 0 |
| `npm run typecheck` | 退出码 0 |
| `npm run typecheck:apps` | 退出码 0（shell + server） |
| `npm run build:shell` | 退出码 0（Vite 构建成功；仅有 chunk > 500 kB 的既有警告） |
| `git diff --check` | 退出码 0 |

测试运行前均执行三条独立赋值：
`export TEMP="C:/Users/Administrator/AppData/Local/Temp"; export TMPDIR="$TEMP"; export TMP="$TEMP"`。

## 8. 后续阻断项登记（本轮不实现）

1. 多窗口迁移唯一副本删除安全。
2. 指针首次写入失败后的启动发现路径。
3. 普通写入与迁移写入的职责隔离。
4. 延迟消费的身份绑定与重新编辑语义。
5. V1 旧未保存标记复活。
6. 多事务接管与历史链。
7. 迁移来源预检。
8. 日志不可用时的完整写入门禁。

以上事项必须在对应后续任务接入运行时之前验收。本轮没有实现任何写入、迁移、消费、Provider / autosave / restore 接入或 UI。

## 9. 未解决问题 / 风险

- P2：`classifyCapacity` 只分类不收缩，`too-large` 需要 TASK-2 的 `fitToBudget` 才能收敛。
- P2：指纹为非密码学 FNV-1a 64，只做完整性判别，不作抗碰撞证明。
- P2：UTF-8 编码自行实现并明确孤立 surrogate 按 U+FFFD 处理；与 `TextEncoder` 对齐但未做跨平台逐字节对照（固定向量已覆盖 ASCII 与结构化 JSON）。
- P3：本轮未测 `readMoving` 的 `too-large` 分支（只测 `shape` 与正常 `present`），留待写侧任务。

## 10. 停止条件

本轮只完成 TASK-1A：拥有经过真实测试、无运行时接入、无存储写入副作用的 DR01 基础模块。**不宣布整个 DR01 实现完成**，不启动 TASK-1B 或其它实施任务，等待 GPT 独立代码复审。

---

# R1 · 独立复审修复记录（追加，保留上述 TASK-1A 历史）

## R1.0 基线

父提交 `5ad85a2f30464fa238edc306c8b6fb57a816b7df`，仍在 `wip/ui-f03-b4-04-01-dr01-task1a`；设计分支 `bc92a5d` 与 `main` `79b99e5` 未变化。只改本报告允许的三个文件。

## R1.1–R1.05 修复落点

| 项 | 代码位置 | 修复 |
|---|---|---|
| R1-01 | `readUnsavedMarks` 数组校验 | 新增 `marks.length + carry.length <= MAX_MARK_ENTRIES`；200 条与 512 条合计合法，513 条与 512+48 非法；`MAX_MARKS` 仍是展示预算 |
| R1-02 | `buildRecord` / `keysAre` / 三个 reader | 显式构造 `{projectId, path}`；建立 `RECORD_KEYS` / `MARK_KEYS` / `COMMIT_KEYS` / `POINTER_KEYS` / `MOVING_KEYS` / `MOVING_ENTRY_KEYS` 白名单；pointer.projects 逐条按项目身份校验；合法文件名不误报 |
| R1-03 | `MovingEntry.digest` / `validDigest` | 类型改 `string \| null`；仅 `planned` / `blocked` 允许 null；`record-verified` / `done` / `superseded` 必须有 16 位小写十六进制指纹；null 永不是交付证据 |
| R1-04 | `hasForbiddenKey` / `safeStringifyLength` | 递归改迭代；`JSON.stringify` 栈溢出映射为 `invalid/shape`；版本 / 身份判断仍在白名单之前 |
| R1-05 | `readMoving` 身份校验 | `txn` 长度 1–64 且字符集约束；txn 不重复、from≠to、同方向至多一条未收尾事务；`done` + 新周期与 A→B→A 历史合法；体积防御前移到逐条校验之前以覆盖 `too-large` 分支 |

## R1 测试与变异

- 红测：在 `5ad85a2` 基线上新增 27 项后运行套件，**70 tests / 54 pass / 16 fail**（真实失败已记录）；修复后 **70 tests / 70 pass / 0 fail**。原 43 项全部保留。
- 新增测试 27 项：R1-01(4) / R1-02(8) / R1-03(4) / R1-04(3) / R1-05(8)。
- 变异：原八项 P1–P8 全部仍 **BITTEN**；新增 N1/N2/N3/N4/N6/N7 全部 BITTEN；N5（递归化）与 N5b（绕过记录白名单）单独 **SURVIVED**——这是两层独立防护，单层破坏不足以让测试红；组合 N5+N5b **BITTEN**（R1-04-1）。
- 模块 SHA-256：`f346cb9ffaade488c9c66867bdd76d24816c1c836b917573dcbf381e0df732a4`；15 次单项变异与 1 次组合变异后均逐字节还原并复核一致。

## R1 门禁

| 命令 | 结果 |
|---|---|
| Suite 126 | 70 pass / 0 fail |
| `npm run test:p0` | `1..1936`，`# pass 1934`、`# fail 0`、`# skipped 2`，退出码 0 |
| `npm run typecheck` / `npm run typecheck:apps` | 退出码 0 |
| `npm run build:shell` | 退出码 0 |
| `git diff --check` | 退出码 0 |

## R1 未解决问题

- P2：`too-large` 在记录侧仍只分类不收缩；需 TASK-2 `fitToBudget`。
- P2：指纹仍是非密码学 FNV-1a 64，不作抗碰撞声明。
- P2：`MAX_MOVING_LENGTH = 32K` 在合法字段与 `MAX_MOVING = 16` 下需 100 条日志才能触发；该分支的测试样本依赖`entries.length > MAX_MOVING`，因此以体积防御优先返回 `too-large`，属于有意的校验顺序选择。
- P3：未实现 `verifyDelivery`、迁移、旁置、重建、消费与任何写入接口；按任务书留待后续任务。
