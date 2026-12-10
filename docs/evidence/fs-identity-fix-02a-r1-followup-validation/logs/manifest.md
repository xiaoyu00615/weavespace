# 证据清单（FS-IDENTITY-FIX-02A-R1-FOLLOWUP-VALIDATION）

采集时间：2026-12-04 21:19 – 22:05（GMT+8）。
所有哈希为 **SHA-256**，字节数为**工作区实际字节**（LF 换行）。

## 0. 这一轮是什么

- 任务：VALIDATION_ONLY。验证 GPT 在 GitHub 上完成的
  `wip/fs-identity-fix-02a-r1-review-followup` 目标提交
  `6cc54c061f9e086325e728cd13f0c2e70a7452bb`（父 `eb5f11df…`，基线 `8461332…`）。
- 本机：Windows 11 25H2 / Node v22.22.2 / 临时目录在 C: NTFS（98.4% 已用）。
- **未修改任何生产代码、测试代码、脚本**。本目录只新增报告、日志与探针。

## 1. 报告（5 份）

| 文件 | 字节 | 行 | SHA-256 |
|---|---|---|---|
| `validation-report.md` | 12693 | 206 | `e1dd8bf4e6a54df0c7a1e4660f8168cd6f0bc61489ecc160a0866c24a431dccb` |
| `environment.md` | 4726 | 95 | `f2178bc2d72fd74654522a1a8745daf5782bd35941f272cbb5b2c4a420531acd` |
| `scope-verification.md` | 6657 | 106 | `1b5c52d212f5713189d6ff8bcee445914ef218d9ad34b278215601fd849c3c53` |
| `mutation-review.md` | 5674 | 89 | `f65bfec0662d98f58ba64c861dbb5345af83ca0ea87ad906293532a079a96010` |
| `historical-errata.md` | 6295 | 127 | `e4835b4cac67a31549ad2d10022eb665491b1d57653cca9882d987c72777f526` |

## 2. 测试日志

| 文件 | 字节（LF） | 行 | CRLF 检出字节 | SHA-256 |
|---|---|---|---|---|
| `logs/suite-139.tap.txt` | 11227 | 328 | 11555 | `97261cef8bd8bb8ec2ae12bf3d0f343002522d095fd59eebbd76fda12dcd8fd1` |
| `logs/suite-140.tap.txt` | 4763 | 125 | 4888 | `79d193a0e68ea5652bf9a342b389a776c8d350e9629e3e3574478208ab098303` |
| `logs/suite-141.tap.txt` | 1596 | 46 | 1642 | `c54dae26f3207154290bcd6b4ad0830f74f5993e1e46368765ea7e923e08aaf6` |
| `logs/suite-90.tap.txt` | 4357 | 112 | 4469 | `a2316e3c6525d8624cc4d8d782992844963a377768c98f5f122f4671e5019131` |

## 3. 全量 P0（7 次）

| 文件 | 字节（LF） | 行 | SHA-256 |
|---|---|---|---|
| `logs/p0-run1.log.txt`（**首次，失败 2 条**） | 592625 | 15996 | `2adbdff7329c0fd121727af278b2af9dfa651a36494f1afa0e860e0cb8a85505` |
| `logs/p0-run2.log.txt` | 590995 | 15959 | `29a2ca2a8a2be563b72c4eaa4d943b4469bd26d1c033e587b43928459a759ec8` |
| `logs/p0-run3.log.txt` | 590984 | 15959 | `582cfcd6b78e35a402dc44b0121f048ad917fd2a925a18e53199915ce550e34d` |
| `logs/p0-run4.log.txt`（**失败 1 条**） | 591635 | 15977 | `86b2dbdd590e7be67119c93ec3431d84fc204dc27359e6b9bec9aef4ee44128d` |
| `logs/p0-run5.log.txt` | 590979 | 15959 | `c453b5e676a2d7e6c66c38fd3f039671396916b6f201264a59a85a72efc80fd8` |
| `logs/p0-run6.log.txt` | 590996 | 15959 | `6acca15a24e54768ea83079f80945e05a16eb6cf2cb928df331ea17eba645606` |
| `logs/p0-run7.log.txt` | 591015 | 15959 | `93b2c30c51825086fe8d10f9e52201675a51f76061790bd7f43be62c9398317c` |
| `logs/p0-summary.log.txt` | 1397 | 21 | `e8f0514316cf03b10c5847f6ffae516fa8a4026298399f5a68fe41a4d9889ad3` |

## 4. 门禁与冻结核验

| 文件 | 字节（LF） | 行 | SHA-256 |
|---|---|---|---|
| `logs/typecheck.log.txt` | 74 | 5 | `1fa4dea23cfa69c1a38e210692b96e0865f595f8e8192ba80974e2cb2e9319a3` |
| `logs/typecheck-apps.log.txt` | 272 | 13 | `c02ec54a069feafb29539bc9c6ef13782867417cbdfd4a92588ce30e2fb9a8d1` |
| `logs/build-shell.log.txt` | 892 | 24 | `8308443dc660fa3aa8c86d457199aa1608080f628282236f1aa57535128f82c3` |
| `logs/freeze-check.log.txt` | 1438 | 26 | `8af4c3dc77a7b28ce1e408e4fd5386c6d6beb83fb8befbac91b664872f0a34e3` |
| `logs/comment-only-proof.log.txt` | 1712 | 32 | `23ce357d4fc5bad7efcf61e93167eedc892d1688d0325db8237aa079862eed7b` |

> **行尾空白清洗（4 个文件，提交前执行）**：`build-shell.log.txt`（1 行）、
> `p0-run1.log.txt`（4 行）、`p0-run4.log.txt`（2 行）、`p01b-manual-tap.txt`（10 行）
> 用了 `sed -i 's/[[:space:]]\+$//'`。原因：构建器 reporter 与 TAP 的 YAML 块会带行尾空格，
> `git diff --cached --check` 会 exit 2，提交就被阻断。**只删行尾空格，未改任何文字**；
> 上表的字节与哈希都是清洗后的值。这会让个别 TAP 缩进行变短，不影响内容判读。

## 5. 变异验证

| 文件 | 字节 | 行 | SHA-256 |
|---|---|---|---|
| `logs/mutation-selftest-dryrun.log.txt` | 673 | 14 | `47bb886e70f8a38872fa1fc4158170c4bff39720184aca43dbb9bdedf996634a` |
| `logs/mutation-run.log.txt` | 2319 | 18 | `00b29f5e9aeaa57194b1d5e97747ee0e0cc4b3ed493530f480dfb2f47562f2d3` |
| `logs/mutation-pre-sha.txt` | 209 | 2 | `af0f9df457d0058ce9682b4428a9fa2d6595609351105f15a40374f15c2d1d35` |
| `logs/mutations-2026-12-04T13-21-58Z.json` | 7888 | 195 | `d85c9ab52df2363863c07186acb6d511d5ef97f8b203981624f2a131666e1ae7` |
| `logs/p01b-manual-tap.txt` | 6571 | 151 | `e3e5cadf527f57069e1aabe0f1e79467a74964e35f1db7f753b4bae58ad84575` |

**输出路径处置**：`mutations-fix02a.mjs` 的 `OUT_DIR` 写死为
`docs/evidence/fs-identity-fix-02a-r1/logs`（上一轮目录）。本轮跑完把生成的 JSON
**移动到本目录**，并确认旧目录 `git status` 为空。脚本本身未改。

## 6. 独立探针（本轮新增，只读，不改仓库）

| 文件 | 作用 | 字节 | SHA-256 |
|---|---|---|---|
| `logs/probes/collision-scan.mjs` | 2400 个真实文件，检查 number 口径身份是否跨路径重复 | 1679 | `a4512cf8287b7a7b557ac59f6c712198e163e1b84df182e51540df22ba17ead7` |
| `logs/probes/collision-proof.mjs` | 找到碰撞对后，用 `identityOf` / `trashEntry` 验证是否误判 | 2897 | `2df37b15d521b7088d1322b75db108ba0c41b129ce7128e4ea24000df98b8b09` |
| `logs/probes/replace-collision-proof.mjs` | 确定性复现"源对象被替换后仍被搬走" | 2906 | `d5159b3dbf52d6bb930e0051f9270304116b51f9fa079b5c15d1066b4e4eedc2` |
| `logs/probes/frn-reuse.mjs` | 2000 次删除+重建，统计 `ino` 差值分布 | 1073 | `00d2d722de50639c5380191ac865c2f6f5f526f104ce91c99a88310bd12cbe89` |
| `logs/probes/replace-probe.mjs` | 复现 Suite 89 `P2-01t` 场景 300 轮 | 1878 | `15c3c001e775d4950c90fe329dbd7f3f96679f85ca5a7a2e29818c4ebcae3a36` |
| `logs/probe-collision-scan.log.txt` | 上述扫描输出 | 738 | `005ff152161be601751e0b177b02f7a0236de8586da649b5355b96ad43129041` |
| `logs/probe-collision-proof.log.txt` | 三次运行输出（三次命中） | 2104 | `c9655fc091adb46954efb578814841efd12b69f071e0a89a8321d6a282527f99` |
| `logs/probe-replace-collision.log.txt` | 三次运行输出（1 次命中，2 次未找到相邻对） | 780 | `5ea7c84020d930b6926c8bc3c5a7f3c7f52ba21fd100a4e8b9d347e9eddbe0ea` |
| `logs/probe-frn-reuse.log.txt` | 2000 次重建 + 300 轮 P2-01t 复现 | 455 | `39519680f60404fa3cded8713ff3203dbffb1cbbf36bcc4cd8cfaefcbba4475d` |

`replace-collision-proof.mjs` 有 2/3 次输出 `{"found":false}`：它只在**相邻 MFT 记录
恰好落进同一舍入桶**时才成立，记录对齐随卷状态变化。这个"找到了才继续、找不到就退出"
的行为是刻意保留的——不伪造结果。稳定的复现是 `collision-proof.mjs`（3/3）。

## 7. 字节与换行符（必须一起读）

- 本表"字节（LF）"是**当前工作区**的字节数，也是 git blob 的字节数
  （`.gitattributes` 把 `*.md`、`*.ts`、`*.json` 钉为 `eol=lf`；`*.txt` 走 `* text=auto`，
  工作区里现在就是 LF）。
- `core.autocrlf=true` 时重新检出 `.txt` 会变 CRLF，文件会变大为 `LF + 行数`。
  "CRLF 检出字节"列就是按此推算的值（不保证逐字节等于将来某台机器的检出结果）。
  核对时要么在 LF 工作区比，要么用 `git cat-file -p <sha>:<path>` 比 blob。
- **不要**把 CRLF 检出后的大小差异当成"日志被改过"。
- `evidence-manifest.sha256` 本身也是文本文件，同样会被 `text=auto` 转换。
  在 CRLF 工作区直接 `sha256sum -c` 会对所有 `.txt` 报不一致——这是换行转换，不是内容变化。
  要复核请用 blob 口径：

  ```bash
  git cat-file -p HEAD:docs/evidence/fs-identity-fix-02a-r1-followup-validation/logs/suite-139.tap.txt | sha256sum
  ```

  或先把工作区规范化为 LF（`git config core.autocrlf false` 后重新检出）。

## 8. 与历史证据的关系

- 未修改、未覆盖、未删除 `docs/evidence/fs-identity-inv-01`、
  `-design-01`、`-fix-02a`、`-fix-02a-r1` 下的任何文件（`git diff` 为空）。
- 本轮对历史报告的四处勘误写在 `historical-errata.md`，**不回写原报告**。
- `mutations-fix02a.mjs` 产生的 JSON 原本会落进 `-fix-02a-r1/logs/`，已移出，旧目录保持原样。
