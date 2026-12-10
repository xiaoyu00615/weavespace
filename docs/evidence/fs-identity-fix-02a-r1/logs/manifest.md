# FS-IDENTITY-FIX-02A-R1 · 证据清单

> 本轮只做两件事：把 `.ws-internal` 的自动覆盖去掉（D-2），以及让 `readPathIdentity`
> 真正进入 Provider 的调用链（复审指出的"只测了没人调用的辅助函数"）。

---

## 1. 环境

| 项 | 值 |
|---|---|
| 采集时间 | 2026-12-04（UTC 09:55–10:40 / 本地 17:55–18:40） |
| OS / Node | Windows 10.0.26200.9974（x64） / v22.22.2 |
| 临时目录 | `C:\Users\Administrator\AppData\Local\Temp`（必须长路径，三个变量分别 export） |
| Git 基线 | `b95dea81f9dc185fcbe9f8a9b88fe2f5fec2719f` |
| 本轮分支 | `wip/fs-identity-fix-02a-r1-review-closure` |
| 冻结 main | `79b99e53ed218e06ece85c49af70d4cd2385ac3a`（未动） |

复现：

```bash
export TEMP="C:/Users/Administrator/AppData/Local/Temp"; export TMPDIR="$TEMP"; export TMP="$TEMP"
node tests/suites/141-fs-identity-d2-and-provider-reads.test.ts
node tools/fs-identity/mutations-fix02a.mjs --self-test
node tools/fs-identity/mutations-fix02a.mjs --dry-run
node tools/fs-identity/mutations-fix02a.mjs
npm run typecheck && npm run typecheck:apps && npm run build:shell
npm run test:p0
```

---

## 2. 代码与测试交付物（4 个）

| 文件 | 变更 | 字节（LF = blob） | 行 | SHA-256 |
|---|---|---|---|---|
| `packages/storage/local-provider.ts` | 修改 | 141200 | 3091 | `db29cd19692a7658f3cdf28da6e9d785e9eed3724caf6bbb6ef72279d1adb5dd` |
| `tests/suites/90-s11ux02c03p2r1-trash-provider-safety.test.ts` | 修改（R1-02d 反转） | 20880 | 456 | `ace1f6bcff0d4bae23e29371f66132d6899ed3934ddb68a7108ff24ebbf2765f` |
| `tests/suites/141-fs-identity-d2-and-provider-reads.test.ts` | 新增 | 13133 | 274 | `959b78930d5c23b74e8532951604c04d11d7d64dbea7c37533b96795dd4e7e21` |
| `tools/fs-identity/mutations-fix02a.mjs` | 修改（+P01b、日志目录） | 15677 | 408 | `1df2e5af81191e99d3c66859bcfb185b0100e78ade0a9ea02cd05f3f0d8d97d2` |

`local-provider.ts` 对基线：**+75 / −108**（净减 33 行：删掉了 10 处内联读法的样板与
`identityOfBigStats` 辅助函数，换成统一入口 + 失败分流）；Suite 90 `+25 / −9`；变异脚本 `+25 / −3`。

**未修改**（哈希复核）：`exact-identity.ts` `3b8fc607…`、`exact-identity-reader.ts`
`1919974f…`、Suite 139、Suite 140。

---

## 3. 文档（2 份）

| 文件 | 字节 | 行 | SHA-256 |
|---|---|---|---|
| `review-closure-report.md` | 11126 | 202 | `52823fb71b29767b5a02d05f1033b9522487570f9972c18fa4b60eb33cada6e0` |
| `test-and-mutation-report.md` | 6478 | 124 | `214722aa336bb258e98dc07fbda3fe68b1066bba0eb0eea6c87f62cff043289e` |

哈希在文档定稿后采集；若之后修改其中一份，请重跑 `sha256sum docs/evidence/fs-identity-fix-02a-r1/*.md`
并同步本表，**不要只改文件不改表**。

---

## 4. 日志（11 份）

两列字节：**LF 字节** = 工作区当前字节 = git blob 字节；**检出 CRLF 字节** = 别人 clone 后
`*.txt` 会变成的字节（`*.txt` 没有 `eol=lf` 规则，每行 +1）。`.json` 不变。

| 文件 | LF 字节 | 检出 CRLF | 行 | SHA-256（LF） |
|---|---|---|---|---|
| `build-shell.log.txt` | 1326 | 1356 | 30 | `83e1b7b700b2a226edbde2925675482d1af92804495b85a69b85dda8754eaa89` |
| `bytes-after-p0.txt` | 667 | 673 | 6 | `40a8f5048ce6e0880da4d0c8c1e270d9e540de6dea59c442c20e686d0aea5b66` |
| `bytes-before-p0.txt` | 667 | 673 | 6 | `40a8f5048ce6e0880da4d0c8c1e270d9e540de6dea59c442c20e686d0aea5b66` |
| `freeze-check.log.txt` | 1497 | 1522 | 25 | `81d6529077aa09384fe6b0fbe34ef2c47382f8f12b2d99216a75b23e05497a49` |
| `mutations-2026-12-04T10-35-30Z.json` | 7887 | 7887 | 195 | `f271823a13181d783b20481760b7f349044bd1a39e288d4bc4d05c00386d65dd` |
| `p0-run1.log.txt` | 591079 | 607038 | 15959 | `704f1bec20029f3f1125c6c1d5a37bb2ad654a63bb58842d07104e7b948ada4a` |
| `p0-run2.log.txt` | 591096 | 607055 | 15959 | `a615c4d90de310b5eed875da776cd29788f1c9a6743324fb4bd5fadfa0309b63` |
| `p0-run3.log.txt` | 591080 | 607039 | 15959 | `b52ca4ce0788fd457d2704052b85cf1c2d8af592205ef20d12aa3e42578efb44` |
| `red-suite141-and-90-on-02a-provider.log.txt` | 4852 | 4969 | 117 | `6e4c425bea1d3d6efa13d794b2f4141c9b8364196f035714e9c2be08b43d7460` |
| `suites-selected.log.txt` | 2787 | 2824 | 37 | `4895acb1210dd34c62b17c99476b4fb9b700b851f94a743d97562cb909957c8a` |
| `typecheck-apps.log.txt` | 272 | 285 | 13 | `c02ec54a069feafb29539bc9c6ef13782867417cbdfd4a92588ce30e2fb9a8d1` |
| `typecheck.log.txt` | 74 | 79 | 5 | `1fa4dea23cfa69c1a38e210692b96e0865f595f8e8192ba80974e2cb2e9319a3` |

CRLF 列的推算方式与上一轮一致（LF 字节 + 行数），本轮未逐点复验——**推算值只用于提示
"重新检出会变字节"，不是核对依据**；核对一律用 LF 工作区。

### 4.1 两处行尾空白清洗

`build-shell.log.txt`（vite-reporter 输出）1327→1326 B、
`red-suite141-and-90-on-02a-provider.log.txt`（TAP 的 yaml 空缩进行）4868→4852 B。
只删行尾空格，未改任何断言或输出文本。

### 4.2 `.gitignore` 的坑（第四次）

`logs/` 规则命中任意层级同名目录，暂存必须 `git add -f docs/evidence/fs-identity-fix-02a-r1/logs`。

### 4.3 为什么红测日志要留

`red-suite141-and-90-on-02a-provider.log.txt` 是**最终测试 × FIX-02A 的 Provider**
跑出来的红：T1-01 / T1-02 / T2-01 / R1-02d 失败，而 T1-03 / T1-04 / T2-02 仍然绿。
它同时说明"哪些用例真的承重、哪些只是回归锁"，比只留全绿的结果诚实。

---

## 5. 门禁摘要

| 命令 | 结果 |
|---|---|
| Suite 139 / 140 / 141 | 53 / 19 / 6 pass，全 0 失败 |
| 34 个指定套件 | 全 0 失败（`suites-selected.log.txt`） |
| `typecheck` / `typecheck:apps` / `build:shell` | exit 0 / 0 / 0 |
| `test:p0` ×3 | 2631 / 2628 pass / 0 fail / 2 skip / 1 todo |
| `git diff --check` | exit 0 |
| 变异 6 探针 | 5 KILLED + 1 预期存活（P05） |

---

## 6. 生产冻结

`packages apps plugins tests` 下的改动**只有**：

- `M packages/storage/local-provider.ts`
- `M tests/suites/90-s11ux02c03p2r1-trash-provider-safety.test.ts`（R1-02d 断言反转，理由见报告 §4）
- `A tests/suites/141-fs-identity-d2-and-provider-reads.test.ts`（新增）

`exact-identity.ts`、`exact-identity-reader.ts`、`path-safety.ts`、`index.ts`、
`project-registry/**`、`apps/**`、`plugins/**`、Suite 139、Suite 140 全部未改。

---

## 7. 未覆盖 / 仍开放

- P05 缺口（内部比较被换回文本比较）仍无自动化判别力。
- 复制项目的回收区"如何恢复使用"未实现，需产品决策。
- `RISK-FS-IDENTITY-01/02` 仍开放；`rename` 竞争窗口未消除。
- 未启动 FIX-02B、未切换 `wsid1`、未迁移历史记录、未改 Host/Shell、未合并 main。

---

## 8. Git 终态

| 项 | 值 |
|---|---|
| 分支 | `wip/fs-identity-fix-02a-r1-review-closure` |
| 父提交 | `b95dea81f9dc185fcbe9f8a9b88fe2f5fec2719f` |
| 内容提交 | 见 `git log --oneline -1`（本表不写死 SHA） |
| 远程分支 | 推送后与本地 HEAD 一致（`git ls-remote` 现查现比） |
| `main` / `origin/main` | `79b99e53…`（未动） |
| 工作区 | 干净 |
