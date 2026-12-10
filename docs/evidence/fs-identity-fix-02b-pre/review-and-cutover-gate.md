# FS-IDENTITY-FIX-02B-PRE · 复审裁决与切换门禁 R1

状态：PRE_STARTED / INITIAL_INVENTORY / PRODUCT_DECISIONS_PENDING。仅设计文档，无生产代码变化。

## 1. 基线与裁决

- FOLLOWUP 目标：6cc54c061f9e086325e728cd13f0c2e70a7452bb。
- 验证证据提交及本分支父节点：58937a244eb812766b7ae0fa6fd7a3d467f353d3。
- 冻结 main：79b99e53ed218e06ece85c49af70d4cd2385ac3a。
- 远端 compare 核对：验证提交为目标的直接子提交，仅新增 40 个证据文件。
- FOLLOWUP 专项（Suite 141、注释及证据勘误）接受；工程 P0 门禁 VALIDATION_FAILED，PR #2 不合并。允许推进仅设计的 PRE；生产切换需批准并复验。
- 本次 GPT 审查读取远端源码、报告、两份失败 TAP 和探针源码/输出，未在本机重新运行 Windows 测试。

证据路径：docs/evidence/fs-identity-fix-02a-r1-followup-validation/。
P0 run1: 2631/2626/2，run4: 2631/2627/1；另外五次报告通过，skip 2 / todo 1。
Suite 89 P2-01t 两次 MOVED 而非 REJECTED；Suite 103 R1-B03 一次 none 而非 moved。
独立 collision-proof 三次找到不同精确 ID 同旧文本并回收了 B；replace-collision-proof 三次中一次找到碰撞并真实替换 A 路径后 MOVED，两次未命中夹具。证明旧有损比较可以放行错误对象，不能反推每一次历史失败必然同一根因。
探针在既有本地目录上导入 Provider（绝对路径）；后续正式测试改成仓库相对导入、记录 SHA、打印操作前后精确 ID，严禁把 found:false 当通过。

## 2. 追加勘误（保留原证据）

- execution-report.md 是首个 FOLLOWUP 提交的记录：指纹当时记录链接自身；最终 6cc54c0 的 closure-addendum.md 已改为拒绝特殊对象。最终口径以后者为准。指纹根仅为 .weavespace，另有 b.md 独立断言。
- validation-report.md §6 的“三次失败运行”应为“两次失败运行、三次失败断言”。
- historical-errata.md §勘误3 引用的 f7/f8 数字并非现存三次 proof 日志中的 f4/f5；采用 proof 日志直接可核实的数值，例如 11258999070268915 与 11258999070268916 对应同一个旧文本 11258999070268916。
- IEEE-754 在 [2^53,2^54) 间隔 2，在 [2^54,2^55) 间隔 4；相邻整数不必然合并，取决于位置与 ties-to-even。参照 FIX-01 规范补充 A01。不得按舍入桶反推历史身份。
- 历史管道末端 exit 不能恢复为已观测到的 node exit；TAP fail 1 可证明断言失败，node exit 1 是按通常测试语义推定，不是原始观测。新验证直接捕获进程码。
- P05 变异的是 Provider 内部 sameEntryIdentity 别名；当前实证直接打到公开 trashEntry 的旧持久化比较。两个问题相关但不是同一测试路径。下一阶段必须分别杀死这两类回退，不能把公开入口新测试通过说成 P05 KILLED。
- P0 全量失败原因不能归咎于磁盘余量；RISK-FS-IDENTITY-02 继续开放。未重算全部 39 个证据 SHA-256；本轮依靠 GitHub 提交和抽查文件内容，不声明全量独立验签。

## 3. 初步真实入口清单（基于 58937a2，行号仅导航）

已直接读取下列文件；这是初始清单，不是完整消费者审计。

| 文件 | 位置/职责 | 切换义务 |
|---|---|---|
| packages/storage/local-provider.ts | 1054/1115 owner marker legacyIdentityText 与 raw equality | 新 marker 精确写；旧 marker 三值兼容；禁止覆盖、自动认领 |
| 同上 | 984 manifest vs record | 解析双方；不可证不得恢复；不重写任一历史值 |
| 同上 | 1166/1199 objectMatchesIdentity / payloadStillMatches | 区分 mismatch、unprovable、missing，保留文件类型与 size 检查 |
| 同上 | 1692 writeConditional committedIdentity | rename 前临时对象精确读，失败不回读目标补证 |
| 同上 | 1783 identityOf / 1853 entryFacts | 精确读及规范编码，不输出有损字符串 |
| 同上 | 2204/2205 move 源；2418/2449 结果；2583 再核验 | 精确匹配、保留 UNKNOWN 与拒绝语义 |
| 同上 | 2720/2721 trash 源；2785 再核验；2820/2835 结果 | 拒绝碰撞和不可证，不能误移动源 |
| 同上 | 2916 restore payload；2997 最终复核；3005/3020 结果；3079 facts | 精确比较与清单/记录/大小一致；无法核验不当 missing |
| apps/server/src/hidden.ts | 114 active/rebound | 不可证继续隐藏、历史记录保留 |
| apps/server/src/metadata.ts | 75 anchor；313 binding；409 candidate | 不可证不展示；旧锚允许安全失效 |
| apps/server/src/hidden-refresh.ts | 73/78 pre 与提交后检查 | 保留前后证据分离，不可证不重新绑定 |
| apps/server/src/trash.ts | 173–229 reconciliation | 不可证保留并映射 conflicted，不能转 missing/已恢复 |
| apps/server/src/server.ts | 1348 candidate；3039 move migration；4061 save evidence | 三值分流；不能以首条历史候选冒充匹配；session identityOf 与磁盘 identityOf 区分 |
| apps/server/src/store/file-store.ts | 1077/1143/1182/1229/1292/1338/1378/1426–1466/1515/1521/1539/1600/1670 | 区分 raw record key、CAS、对象身份比较；根令牌例外（1219）冻结 |
| apps/server/src/structure-change.ts | 318–362 身份获取及降级 | 失败/unsupported 不按路径补证 |

下一轮需继续扫描所有生产读写点、跨包导入/协议、Shell 与插件、测试模拟 Provider、schema/序列化及脚本。不要把此表当作完整名单。根令牌、sessionId、资源锚、对象身份与路径键属于不同命名空间。应确认第三方 Provider 能力及 opaque identity 契约，禁止把任意模拟字符串默默视为 wsid1。

## 4. 切换前必须批准的策略（建议，不构成批准）

D7 / M-5：旧 marker 的安全历史值可精确匹配后使用且保留旧字节；unsafe/invalid/不可用不得自动认领、覆盖或初始化；拒绝操作、保留历史与 payload。真实 Windows 中不少旧回收区会因此停止新增回收，必须明确提示；不自动删除 .weavespace。人工重新认领/重新绑定需另立任务，保留历史和孤儿对象。新建 marker 采用 wsid1。是否在后续提供显式恢复服务另议。
D8 / 四元组：暂保留原始记录键及原始字节；逻辑匹配仅用可证身份及完整 projectId/rootToken/path；多条语义等价记录歧义时拒绝自动覆盖/合并。CAS/记录定位不得机械改成归一化键。需要先逐条审查真实 store 调用契约，再定迁移方案。
D9 / 降级：不承诺直接回退旧程序。新旧标记/记录共存、旧隐藏内容可能重新显示，且旧版回收安全缺陷仍存在；必须备份、停止写入并验证兼容性。升级后不能自动用旧版重写新格式。
默认保持已批准 D1–D6：历史 unsafe 一律不可证、不自动迁移/删除历史，字段形状 string 不变，不增加 schema/协议字段，不随意改路径安全与根令牌。发现需要额外状态/字段则停止并请求批准。旧计划中“惰性重写”不作为授权。

## 5. 预定实施顺序

A. PRE 完整清单与决策矩阵，检查所有真实入口、根标记与混合状态，设计 deterministic 红测试与独立变异判据。
B. FIX-02B 在独立分支进行原子切换：精确读、规范编码、所有生产者/消费者、兼容读取同时完成；中间不发布/不合并；保留历史证据。
C. 测试双轨：确定性注入相邻 bigint ID（不得让注入绕过生产比较）+ 有界真实 NTFS 同时存在碰撞对、替换路径；无夹具时明确 SKIP/NOT_OBSERVED，不算 PASS。分别证明公开入口旧文本回退以及内部 sameEntryIdentity P05 回退会被杀死。验证旧 unsafe 输入拒绝、替换对象和源/payload/marker 保留，独立检查正常操作成功，防止全拒绝假通过。
D. 验证 Suite 86/89/90/103/139/140/141 原安全断言及新兼容矩阵；测试旧 unsafe hidden 保留/metadata 不展示、trash conflicted；原历史字节不被覆盖、同卷 rename 与原子保存身份差异、旧锚 fail closed；区分不可证与不存在。
E. Workbuddy 对最终 SHA 实际运行 Windows 专项、变异、类型检查、构建、P0，记录首次失败、所有真实进程码、受测卷与依赖环境。可在另一 NTFS 卷做对照，但不能替代原卷，且不在用户真实项目数据上实验。
F. FIX-03 继续操作资格及事务边界；BigInt 不能解决精确 ID 真实复用或 TOCTOU。FINAL 逐条风险结论，不提前关闭。

本轮只提交 PRE 初始调查与裁决；未实现 FIX-02B、未改变测试、未运行门禁、未合并任何 PR、未启动 UI。待 D7/D8/D9 批准及完整 inventory 后进入实施。
