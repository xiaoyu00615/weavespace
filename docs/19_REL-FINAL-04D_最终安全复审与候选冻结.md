# REL-FINAL-04D — 最终安全复审与候选冻结审计

基线：REL-FINAL-04C-R3-FIX `6b0bc305dc3d1cf4067c47dc8ddd0b750f02c590`。新分支 `wip/rel-final-04d-security-review`。本轮只补发布证据门禁、工作流触发和只读安全审计；不连接生产远端写入器，不创建 preview/stable，不发布、不修改 main、不启用 DSH。

## 1. 04C-R3-FIX 验收结论

固定 SHA 三套 CI 全部 SUCCESS：
- Full / P0：Run 48441864531；P0 2848 tests / 2845 pass / 0 fail / 2 skip / 1 todo。MR3F-01—05 全 PASS。
- Security / ACL / publisher：Run 48441864556；ACL-01—08 全 PASS，PG01—25 25/25，PE01—12 12/12。
- Updater / Windows：Run 48441864562；windows-release 10/10、windows-real-prepare 3/3。
- 原始真实浏览器：Run 48441864531 / Job 148795366000；未修改的 MR3-01—06 全 PASS，browser167-native=0。保留前一轮真实 MR3-05 RED Run 48441223189 / Job 148793126547，不以新绿覆盖首错。

## 2. 本轮新增发布门禁闭合

04C-R3 的 workflow 已在 Workbench Chrome / managed-layout-166 Job 内增加必跑 `Run real browser unsaved marker recovery`；04B/04C/04D 的 security Job 有真实 `Run real Windows ACL denial contracts`。但旧 publisher-gate 仅验证 Job 成功和旧步骤，未逐项要求这两个步骤。04D 修改：
- 04D candidate 的发布 admission 必须看到 managed-layout-166 的真实 browser marker recovery step 成功；
- 必须看到 windows-security-red 的真实 Windows ACL denial step 成功；
- PG26/PG27 负对照分别跳过上述步骤，必须拒绝 admission；
- executor 测试夹具同样使用 04D 分支身份，包含真实新门禁步骤。
- 三套 CI 的 push branch allowlist 均显式加入本分支；避免“创建了分支但只有一部分 workflow 触发”的假全绿。

这些是基于 GitHub Job/Step 原始结果的门禁，不是对工作流源码本身的签名。候选 SHA 的人工独立 review 仍是信任根。

## 3. 未关闭安全边界（不得伪装为通过）

### A. 未保存标记 / DR01
- T3B-F1 / R7 §4.4 0c 隔离期单调写仍是原始 TODO。moving:corrupt 存在时当前 writer 对所有记录拒写（guarded）；它不会破坏旧记录，但在隔离期不能把新标记单调并入。不能称 TASK-1/7 完整。
- 同一 workspace 多标签同时写入无跨窗口 CAS；R7 §9.10 明确不承诺该场景。MR3 证明的是一个实际顺序，不是任意并发交错。
- 若整个 record key 消失，R3-FIX 选择保守保留旧提示；这避免把 eviction 当成消费证明，但可能产生过期提示。没有逐条 tombstone。
- V1 `hadUnsavedChanges` 冻结旧状态可能在独立 mark 消费后再次提示；本轮未改 V1 格式。
- TASK-7 完整身份迁移、隔离样本显式重置/恢复及迁移期 pending-consume 跨重启恢复未闭合。旧设计说明明确 pendingConsume 可因进程退出而丢，重启后会再次提示。
- 标记只是提醒，不是正文；正文恢复、自动重开均未承诺。正常 Host/Provider 正文保存另行验收。

### B. 发布器 / 远端执行
- `publisher-executor.mjs` 没有生产 GitHub 写入 adapter / CLI。PE01 只证明本地 bare Git 的原子 update-ref 测试适配器，不是 GitHub 远端写入证明。
- `publisher-gate.mjs` 当前 target policy 仍允许 `wip/v01-ai-chat-release-r1` 与 `release/stable`，与设计文档中 preview/stable 的表述不完全一致；当前仓库没有 preview 或 stable ref。不能授权正式推广。
- `GET /rulesets` 返回空数组；传统 main branch protection GET 返回 403（integration 无权限）。因此不能声称 main/stable 有强制保护。
- 无 GitHub Release、无 tags；无 owner/reviewer 对当前候选 SHA 的真实批准。测试里的 JSON approval 都是合成 fixture，不是批准。
- 即使 CI 三绿，也不等于可发布。没有真实原子远端 CAS 写入器、仓库保护证明、首个 stable 初始化批准前，RELEASE HOLD。

### C. P0 历史 SKIP / TODO
- `S4R2-08` 仍为历史 SKIP（需要真实 ACL）；本候选另有独立 ACL-01—08 真 Windows 权限拒绝、恢复、清理，作为补充证据，不删除历史 SKIP。
- `C-04` 是 POSIX inode 语义，在 Windows runner 条件跳过，非 Windows 专项失败。
- `T3B-F1` 是隔离期 0c 单调写真实 TODO，仍开放，不能计入 PASS。
- P0 总结中的 `pass` 不包括 TODO/SKIP，必须保留完整统计。

## 4. 仓库与候选身份
- 04C-R3-FIX 是 f01d0ee 的后代；GitHub compare 显示 12 commits ahead、0 behind，merge-base 正是 f01d0ee。
- a3330a1d 与 53cfce25 均是 f01d0ee 双父提交的祖先；当前 04C-R3-FIX 分别 14 / 26 commits ahead、0 behind。
- main 固定在 `79b99e53ed218e06ece85c49af70d4cd2385ac3a`，本轮不修改。
- 当前未发现 preview、release/stable 分支；无 GitHub Release。分支保护无法从当前集成权限读取。
- 04D 是独立审计/候选验证分支，不是 release/stable/preview，不创建 tag，不产生发布动作。

## 5. 候选冻结判定

本轮目标为“证据冻结”，不是“发布批准”：
1. 04D 分支上补齐工作流触发和 PG26/PG27 强制步骤；
2. 重新运行三套 CI，包含真实浏览器 MR3-01—06、P0 MR3F-01—05、ACL-01—08、PG/PE、真实 updater Windows 构建；
3. 若全部通过，将最终 SHA、三套首轮 CI、浏览器 artifact 与报告固定为 04D REVIEW-FROZEN；
4. 仍维持 RELEASE HOLD。0c、TASK-7、并发 CAS、远端 writer、branch protection、真实批准及真实用户 API key 验收未闭合前，不创建发布候选 tag，不推进 preview/stable，不修改 main，不开启 DSH。

本文件是独立审计结论，不降低任何旧断言，不把历史 skip/todo 改成通过。


## 6. REL-FINAL-04D-R1 实际验证结果

R1 固定 SHA `b0738c56b276d1c24b94ebe94d5fc66b04f6030e` 三套 CI 首轮均 SUCCESS：Full Run `48446684481`、Updater Run `48446684483`、Security Run `48446684534`。所有 Job 均 completed/success。

- P0：2848 tests / 2845 pass / 0 fail / 2 skip / 1 todo；MR3F-01—05 属于 P0 且全通过。
- Workbench Chrome Suite 167：MR3-01—06 全部 PASS，`browser167-native=0`；真实 Chrome 158、真实 Shell、真实 Managed Multi Host、两个独立 CDP target。Artifact `16355215526` 已下载并检查，`pre-edit-write-readiness` 与 `verified-writer-ready` 两次采样均显示 gate=open、identityPending=false、restoring=false、verification=verified、pendingOperations=0、tainted=false、ready=true；实际编辑后写入 unsaved record 和 pointer。
- Security：PG01—27 27/27；PE01—12 12/12；ACL-01—08 全通过，包含真实 EPERM、DACL 原样恢复、文件字节不变及清理确认。
- AI：windows-ai 136/136；managed-browser 通过；shell-build 成功；两端 typecheck 成功。
- Updater：windows-release 10/10；windows-real-prepare 3/3，REL10 两版本构建、激活、回滚和外部存储保留通过。

首轮 04D SHA `12468b0be5ed851a2830ba5731f2911251a65bfa` 的真实浏览器失败 Run `48445123653` / Job `148806622050` / Artifact `16354047914` 保留为首次失败。它只执行到 MR3-01；V1 实际写入、独立 mark 尚未写入，属于浏览器夹具未等待 write gate / verified membership 的同步缺口。R1 在 DEV-only 只读诊断中记录真实 gate 与核验状态，测试增加连续三次 readiness 采样，原 MR3-01—06 断言未改。R1 随后真实 Chrome 六项全部通过。

## 7. 04D 结论与冻结边界

04D 最终状态定义为 **REVIEW-BASELINE-FROZEN / RELEASE-HOLD**，不是发布批准。R1 固定 SHA 的代码与三套 CI、真实 Chrome、ACL、发布门禁证据可作为安全复审基线；本报告的最终文档提交仍须由它自己的三套 CI 绑定确认。冻结只固定独立审计分支，不创建 tag，不创建 preview/stable，不合并 main，不触发生产发布。

即使本 SHA 三套 CI 全绿，以下未完成项仍然阻止正式首版发布批准：0c 单调写 TODO、TASK-7 身份迁移与跨重启消费恢复、同一 workspace 多窗口无 CAS、全记录消失的消费歧义、V1 旧 dirty 兼容提示、publisher target policy 与设计不一致、生产远端原子 writer 缺失、仓库保护无法核实、当前候选真实 owner/reviewer 批准缺失，以及本机真实用户 API key 验收未完成。不得把它们记为已通过。

下一步建议：04E 专项关闭 0c / TASK-7 与消费 tombstone / 并发写契约；04F 单独解决发布目标策略、真实 GitHub 原子写入器和仓库保护证明；随后做本机安装与真实 API key 用户验收。DSH 继续关闭。
