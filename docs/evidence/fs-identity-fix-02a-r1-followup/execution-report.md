# FS-IDENTITY-FIX-02A-R1-FOLLOWUP · 执行记录

状态：**IMPLEMENTED_ON_GITHUB / VALIDATION_NOT_RUN**

## 基线与范围

- 仓库：`xiaoyu00615/weavespace`
- Issue：[#1 FS-IDENTITY-FIX-02A-R1-FOLLOWUP](https://github.com/xiaoyu00615/weavespace/issues/1)
- 基线：`8461332ee2d3f8cdf45f0a1c8f114f9d19ca50ce`
- 开发分支：`wip/fs-identity-fix-02a-r1-review-followup`
- `main`：`79b99e53ed218e06ece85c49af70d4cd2385ac3a`，未修改
- 本轮只补齐 FIX-02A-R1 的测试证据与过期注释，不改变运行时行为。

## R1-01：精确身份与目录树指纹

### T1-01

- 新增 `exactDevIno()`，通过 `lstatSync(path, { bigint: true })` 读取 `dev:ino`，全程不经过 `Number`。
- 对比原项目 marker 与复制后 marker 的精确身份，证明复制件是另一个文件对象。
- 在副本回收被拒前捕获 marker 身份，操作后再次读取并断言 `dev:ino` 完全一致。
- 原有 marker 字节逐字节相等断言保留。

### T1-02

- 目录树指纹包含根 `.weavespace` 本身，以及全部子目录和文件。
- 每个对象记录类型、精确 `dev`/`ino`、mode、nlink、size、mtimeNs、ctimeNs。
- 普通文件附 SHA-256 内容摘要；符号链接记录链接自身身份与目标文本，不跟随目标。
- 所有身份字段使用 bigint Stats；刻意不纳入 atime，因为只读遍历本身可能改变访问时间。
- 失败操作前后比较完整指纹，检测对象替换、元数据变化和内容变化。

## R1-02：过期注释校正

仅修改 `packages/storage/local-provider.ts` 的注释：
- `verifyTrashOwnerReadOnly`：说明不比较 marker 目录身份不代表允许复制后的自动接管；恢复仍独立核验 payload 身份。
- `prepareTrashRoot`：说明 marker 身份仅首次建立时写入，后续只核验；同卷 rename、复制、跨卷 move 分别解释；身份不一致按 D-2 fail-closed。
- 将“建立/更新标记”更正为“首次建立标记”，与当前实现一致。

本轮不修改该文件任何可执行语句。

## 变更文件

- `tests/suites/141-fs-identity-d2-and-provider-reads.test.ts`
- `packages/storage/local-provider.ts`（注释范围）
- 本报告

## 验证状态

**以下命令尚未执行，本记录不声称通过：**

| 检查 | 状态 |
|---|---|
| `node tests/suites/141-fs-identity-d2-and-provider-reads.test.ts` | NOT RUN |
| `node tests/suites/90-s11ux02c03p2r1-trash-provider-safety.test.ts` | NOT RUN |
| `npm run typecheck` | NOT RUN |
| `npm run typecheck:apps` | NOT RUN |
| `npm run test:p0` | NOT RUN |

当前 GitHub 连接提供仓库读写 API；仓库基线树中未发现 `.github/workflows/**` 工作流，连接本身也不提供 Node/Windows/NTFS 执行终端。GitHub API 成功写入不能替代上述测试。必须在具备 Node 22 + Windows/NTFS 的项目环境执行后，才能将任务标记为 READY_FOR_REVIEW。

## 明确未做

- 未改 `exact-identity.ts`、`exact-identity-reader.ts` 的任何字节。
- 未改 Provider 可执行代码、Host、Shell、协议、schema 或持久化格式。
- 未改变 D-1…D-6；未引入 `identityLegacy`；未迁移历史身份。
- 未启动 FIX-02B；未修改/合并 `main`。
- 未把未执行的门禁写成 PASS。
