# REL-FINAL-04D-R2 — 统一最终候选（CI 未验收 / RELEASE HOLD）

## 固定输入与首次失败
- 候选父提交 1635d3b5cc96157489ba56c40921cd8a4f088b67；复审父提交 7750c439534ec8bba8ee3064a4fd1009a92390a1（包含已通过 R1 b0738c56b276d1c24b94ebe94d5fc66b04f6030e）；共同基线 6b0bc305dc3d1cf4067c47dc8ddd0b750f02c590。
- 候选首次 CI：Full 48449229780 failure，Security 48449229809 success，Updater 48449229841 success；14/15 jobs。Job 148820807189 / step Run real browser unsaved marker recovery / MR3-01: `A wait failed: actual independent mark`，suite exit 2。Artifact 16356720311 存在、未过期（本轮仅核验元数据，未下载重哈希）。不得重跑覆盖首次失败。
- Git 比较显示最终候选未继承 R1 的 DocumentActionsContext DEV-only 只读 writeReadiness 和 Suite167 连续三次就绪采样。旧 suite blob 75dbcedfc9e9fcc1b8c9f8b87601e602fcfe179a；R1 blob b372fa0b9c7af58bcfbb7797083c0ff2e419db2f。该分叉是明确缺口，但完整运行时根因仍待新 SHA 的真实 Chrome 证据确认。

## 收敛范围
以最终候选树为基础，双父提交保留两线历史；逐字恢复 R1 诊断及 Suite167 已验证文件，并保留复审报告。三套 push workflow 保留原分支并显式加入安全复审线及 R2；不修改步骤、触发条件或安全断言。最终候选更严格 publisher gate、live evidence、PE01–14 与 PG01–32 保持；补 PG33 缺失 browser step 负对照以保留复审线原有覆盖，原断言不删。未修改实际保存、Host、Provider、更新器或 DSH 逻辑。

## 验收与限制
新固定 SHA 首次三套 CI 15/15；P0（披露历史 SKIP/TODO）、MR3F-01–05、MR3-01–06 实际编辑/保存/跨窗口顺序恢复、PG01–33、PE01–14、ACL-01–08、AI、Windows 真实构建和 updater 全部核验。确认就绪诊断仅 DEV 只读、原浏览器行为断言完整；若失败保留首次原始证据并继续定位，不以重跑替代修复。

本次合并不是发布批准，不关闭 0c/TASK-7 TODO、同 workspace 多窗口 CAS、记录消失与 V1 兼容提示边界，不声称草稿正文恢复。生产远端原子 writer、仓库保护、可信审批、本机安装/更新与真实 API 验收仍未闭合。禁止修改 main/preview/stable、创建发布标签、发布或开启 DSH。状态 CI_PENDING / RELEASE_HOLD。
