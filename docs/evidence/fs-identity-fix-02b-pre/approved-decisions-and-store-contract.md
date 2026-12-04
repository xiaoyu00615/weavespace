# FIX-02B-PRE R2 · 已批准决策与存储/Provider 切换契约

状态：DESIGN_IN_PROGRESS / DECISIONS_APPROVED / CUTOVER_NOT_IMPLEMENTED。
父提交 cc9aee9c04f285ee92d60c1cfa9638fc458e6dc7。main 冻结 79b99e53ed218e06ece85c49af70d4cd2385ac3a。

## 1. 产品批准

用户明确确认 D7=A、D8=A、D9=A。此记录替代 R1 中相应的待批准状态，不改变 D1–D6。
- D7：旧回收区身份不可证时拒绝自动接管，保留原标记和全部历史/payload。后续人工重新认领独立设计，不在本轮实现。不自动删 .weavespace。
- D8：保留历史原始记录键，不自动合并；对象归属使用可证身份进行逻辑匹配。CAS、记录定位与对象归属不同。
- D9：不承诺直接降级；备份、停止写入、兼容核验。不得让已知有损旧代码自动重写新身份。降级可能使隐藏项重新出现，旧回收区也可能无法操作。
- 不扩大 schema/协议字段；旧身份只读兼容，不以本次重新观察到的 ID 覆盖不可证历史。
- 本文所列更细的技术处理是据批准策略提出的实现约束；若发现既有显式用户操作契约冲突，不自行改变其产品语义。

## 2. 证据及调查范围

通过远端固定 SHA 读取核心源码并核对关键行。生产源树 apps/packages/plugins 共 168 个 TS/TSX 文件，目录树未截断；尚未逐一读取全部文件。批量获取超过工具调用上限，不能把未返回结果的批次算作扫描成功。本地 git ls-remote 实测因 github.com DNS 解析失败退出 128，无法克隆完整仓库或跑工程测试（本地 Node v22.16.0，Git 2.47.3；不是 Windows 验证环境）。

本轮核心文件 blob SHA（Git 对象 SHA，非 SHA-256）：
- local-provider.ts 2e281921bfc6ad27c4ce02970b9bd8d793dc591e
- exact-identity-reader.ts b84d3a6cdf860d2c1d23053c4b365be5bb60ef81
- exact-identity.ts 95f66f3837581cdf9f1df6af52a775e5d4aaacfb
- server.ts fbc8649fc525bace3b6d57f8d6428220cb9b9967
- store/file-store.ts 41fca204834bef7d1c7e052c9df9fdf160f75a17
- store/config.ts 54704bc2daae0945b936d04c4e7750949529c0e7
- trash.ts 9c2bbbe319ac23f83311c23949a565e1269b66c6
- hidden.ts 15e47d7204c80ddc09bb644c1f7c1dff49d6b162
- metadata.ts 1f1afc7c215dafaf0e44a9592a1b59ae62ad67c4
- hidden-refresh.ts 783f56629dc2867d9dd44d9a6aa55a2194f3fa31
- structure-change.ts 3a325a619c0b828a444b889c14338180480052e7

已补读 storage/index、contracts/types、contracts/metadata、document-service、path-safety、project-registry/config、project-registry/project-registry、root-status、Host tree/project-runtime/project-intents/create-entry、Shell client-api、MetadataContext、TrashContext、TreeCommandsContext、DocumentActionsContext、trash/trash-ledger/resource-metadata/doc-identity/structure-intent/structure-change/unsaved-marks/workspace-identity-sync 及 protocol/index 的相关入口。未发现这些已读片段中 Shell 解析磁盘 dev:ino 的证据；不能据此断言全部 Shell 无消费者。unsaved-marks.identityOf 是标记身份而非磁盘 ID；DocumentService SessionIdentity 是会话身份；结构目标根 identity=rootToken 是明确例外。

## 3. Provider 完整切换候选（行号基于父提交）

| 区域 | 当前入口 | 必须保留的语义 |
|---|---|---|
| owner | 1054/1076/1115 legacyIdentityText/marker write/比较 | 缺失 marker 仅既有受限空目录例外；unsafe 旧 marker 拒绝；新 marker 精确写；匹配旧 marker 字节不动 |
| restore owner | 842–865 | 目前只核验 marker 形状。D7 的归属保护不能只接线 trash；恢复也不得凭不可证 owner 归属放行。需测试旧记录的可恢复性及独立 payload 核验，不放宽原边界 |
| manifest | 984 | 两侧分别解析且只接受可证同一 ID；相同 unsafe 文本不算 match；原 path/size/opId 等校验保留 |
| objectMatchesIdentity | 1166–1169 | 结果确认不能把 IO/不可证折叠成不存在，失败后未知结论不伪装成 REJECTED |
| payloadStillMatches | 1194–1199 | 同一次 bigint Stats 提取身份、类型、size；转换 size 用安全整数规则 |
| writeConditional | 1685–1692 | rename 前读临时对象精确身份；无证据则省略提交 identity，不回读目标 |
| identityOf | 1783–1796 | 保留边界、根连续性、不跟随末段链接的既有意图；只有明确 not-found 返回 null，其他失败明确抛出 |
| entryFacts | 1836–1853 | 保留父链安全与末段类型；不可用身份不是 missing；size 不作有损转换 |
| move source | 2187–2205、2570–2583 | 真实文件/目录类型检查优先；精确匹配；副作用前拒绝，之后未知不夸大 |
| move target parent | 2248–2252、2268–2272 | 旧清单遗漏的两处；保留显式预期和无预期时的现场目录基准，均精确 |
| move result | 2416–2449 | 移动、未移动、歧义分别证明，读失败不能当明确缺失 |
| trash source | 2709–2721、2784–2785 | A/B 碰撞及替换测试；拒绝时源/marker/payload 不变 |
| trash result | 2820、2835 | 结果确认使用精确身份 |
| restore payload | 2908–2916、2997 | 初检、末检、size/类型/manifest 一致性 |
| restore result | 3005、3020 | 结果确认不得使用旧有损文本 |
| trashPayloadFacts | 3059–3079 | 父链安全；present/unsafe/missing 分开；精确 ID、安全 size |

type-only lstat/stat（存在性、类型、版本）不机械替换；先确认每个读点实际目的。根 token 不归此编码管辖。内部占位比较已经走 sameExactIdentity，不能退化。真实 ID 重用及 TOCTOU 属 FIX-03，非本阶段声称解决。

## 4. 对象比较与历史记录键分离

新现场对象必须来自受信 Provider 的精确读取结果，编码 wsid1；历史字符串仅用 parseStoredIdentity + matchRecord 判断。不能把任意旧字符串转换成 bigint 后冒充现场身份。两份历史值之间，只在双方均 exact/legacy-safe 时可证明 ID 相等；任一 unsafe/invalid 为 unprovable。此处证明的是 ID 相等，不是连续性或操作授权。

| 场景 | 规则 |
|---|---|
| exact/legacy-safe 唯一逻辑匹配 | 允许既有授权操作，原始记录键用于选择和 CAS |
| unsafe/invalid/无读取能力 | unprovable；不得自动覆盖、清理、恢复或迁移身份 |
| 确认不同 ID | mismatch；区别于不可证 |
| 真实缺失 | 仅明确证据支持 missing；旧不可证非终态 trash 保守冲突 |
| 两条以上语义等价候选 | 歧义；不选首条、不自动合并/覆盖/删除 |
| 根记录 | 根令牌独立比较；禁止按 wsid1 解析根 token |

### store/config.ts
v5，hidden 唯一键 projectId/path（620），trash 唯一键 opId，metadata 唯一键 projectId/rootToken/path/raw identity（666–667）。读入非空字符串并保留原值。不能把 parser 换成只接受 wsid1 或按逻辑 ID 去重：旧配置可能被整份拒绝。保留 schema、序列化、checksum、排序口径；不声明整个配置文件所有字节在合法状态更新后都不变，保护对象是历史身份和记录内容。

### store/file-store.ts
- commitHidden(1030–1115)：当前 hidden=true 会以同路径新记录替换旧记录。D7/D8 约束自动接管；不可证旧记录禁止自动覆盖。用户显式取消隐藏仍是既有独立操作，不能把不可证视为已验证归属。核对显式隐藏/取消隐藏授权与响应语义，不改唯一键。
- commitHiddenUpdate(1127–1146)：原始 expectIdentity CAS 保留；只有 Host 已证明 pre 与保存/后读证据匹配才允许业务性再绑定。绝不把“升级读到新编码”当成保存提交。
- commitMetadata(1216–1292)：根例外；对同路径候选按完整四元组范围选择唯一可证记录。显式编辑已有 safe 旧记录时保留其 raw identity；新记录才写精确身份。未匹配 unsafe 历史不参与字段合并。
- commitMetadataClear(1338)：显式清当前对象按唯一可证候选选原始键；不得删掉同路径的其他历史。
- commitMetadataClearStale(1378)：当前 != 不能用来证明失效。只有明确 mismatch 或已核实不存在且符合现有显式清理契约的记录才可能删除；unsafe/invalid 保留。provider unsupported 不能以 null 冒充缺失；此处需审查 Host 入口并明确失败映射。
- commitMetadataRelocate(1426–1466)：用原始四元组定位源记录，只变 path；目标出现语义等价歧义时保留双方并跳过，不按规范化键去重。现有 raw key 碰撞跳过/drop 的契约需单列测试，防止 D8 历史丢失；绝不自动合并记录。
- commitMetadataUpdateIdentity(1502–1550)：CAS 使用旧 raw key；新保存提交证据可证明真实对象换代时才允许既有业务更新；新目标身份若与其他记录语义等价，拒绝自动覆盖。
- trash commit/reconcile 的 opId + raw expectIdentity CAS 保持，不将历史身份替换为现场值。

## 5. Host/展示/对账具体分流

- hidden classify: now null 确实不存在才 missing；unprovable -> unverified -> 继续隐藏；mismatch -> rebound。保留父级隐藏传播、根过滤。
- metadata classify/markMetadata: unprovable/歧义不展示旧标注；唯一 match 显示；锚只从当前可用现场身份派生，根令牌例外；不兼容旧 anchor，允许 409。
- prepareMetadataRefresh: 原 candidates.find + candidates[0] 回退不能在歧义时产生可更新记录；只对唯一可证记录再绑定，保存前/提交/保存后证据分别核验，CAS 用原始 raw。
- hidden-refresh: pre 与旧记录三值；saved 与 post 均为真实本次精确证据，不能接受“同样的 unsafe 文本”；失败仅跳过刷新，保存结果不反转。
- metadata move: Host 对新位置逐条核验；保留原始记录键，逻辑匹配不确定则不迁移；利用已有 failed/none 状态如实表达，不悄悄改变枚举。R1-B03 增加实际源、目标、候选身份和判定诊断证据；仍不宣称根因已定位。
- trash reconciliation: 非终态 unsafe/invalid 历史不能 promote-stored/restored/aborted，也不能因为身份不确定 mark-missing。保留记录及 payload，映射已有 conflicted，区分原因；既有终态保留。明确缺失证据独立测试。
- /api/metadata/clear 当前 unsupported + 无 anchor 可走 stale 清理；需要显式阻止把无身份能力当不存在。
- /api/files move/rename 与 /api/trash/entry/restore 保持现有权限、root token、结构意图、并发门禁及错误码形状。具体错误优先级需完整测试矩阵。对外 string 形状不变。

## 6. PRE-03 测试设计（待实现）

1. 真实碰撞辅助夹具移植为仓库相对导入、有界、临时目录、打印 exact+legacy IDs、finally 清理。分别验证同存 A/B 和真实 rename 替换路径；没有找到碰撞只记 NOT_OBSERVED，不算通过。禁止操作真实项目。
2. 确定性生产入口注入：在身份读取适配层的受控测试缝注入两个不同 bigint ID（同 number 文本），须保持真实文件类型/size 与边界检查。禁止绕过 Provider 比较或直接伪造最终返回。先设计注入接口、冻结普通调用路径。旧实现须红；新实现拒绝且实际源字节/位置/对象身份不变，无新 payload；正常正确身份回收必须成功。
3. 单独杀死 P05 内部 sameEntryIdentity 退化；公开 trashEntry 旧编码回退另建探针。两者不混算。
4. 旧 marker：safe match 保持旧字节，safe mismatch / unsafe / invalid 拒绝自动认领；新 marker 精确；恢复 owner 与 manifest/payload 组合矩阵；包含旧 marker 可用但 payload 不可证及反向组合。
5. metadata raw key：safe+exact 逻辑匹配、unsafe 同文本、双语义等价候选、完整四元组隔离、CAS 并发变更、显式 clear 当前对象与 stale 的区别、移位时目标冲突、root token 例外；保留历史及 schema。
6. hidden/trash 对账：不可证 vs mismatch vs 明确 missing，不能隐式解除隐藏或把回收内容标记为已恢复；保留终态；错误码与原安全断言保持。
7. 保留原 Suite 86/89/90/103 的安全要求。若原 fixture 用有损或任意模拟身份，记录必要 fixture 适配，禁止降低断言。提交证据来自 rename 前对象，独立验证 atomic save 与同卷 rename。
8. 记录真实执行退出码、旧证据不覆盖；最终完整切换才进行 Workbuddy Windows 验证。既有 CI 取消不作 PASS。

## 7. PRE 剩余门禁

- 继续全仓源码扫描（168 个生产 TS/TSX 只是清单总量，尚未完成逐文件检索）；补齐非 TS 脚本、schema、测试 fake Provider、导入架构边界。
- 确认所有真实 Provider 实现和 opaque 身份能力的契约；没有精确读取能力时不得借字符串碰巧相等获得操作资格。测试 mock 必须按真实契约适配。
- 完整核查 restore owner 的 D7 策略对现有合法恢复测试的影响、错误优先级、显式清理及 metadata relocate 既有契约；形成最终切换矩阵。
- 不在本次提交修改任何生产代码/测试、schema、历史记录或 main。未运行工程验证；不签 PRE FINAL。
