# UI-F03-B4-R4-01-G · G 项严格保护（方案 A）证据

**分支** `wip/ui-f03-b4-04-01-g-strict-guard` · **起点** `1d53bbd`（父 `be86c9f`）

产品负责人已批准按原始任务书第 10 节 G 项的字面执行：**组内标签关联或顺序无法按
既有 V1 契约恢复时，不得覆盖有效旧快照。**

## 一句话结论

`serializeWorkspace()` 不变（仍然能为"单窗格三份文档"产出合法 V1）；新增
`isLegacySnapshotWritable()` / `serializeWorkspaceForWrite()` 把"能不能写"与"允不允许
覆盖"分开。缺口期间 `flush()` 返回 `'skipped'`，旧记录逐字节不变。

## 文件

| 文件 | 内容 |
| --- | --- |
| `snapshot-protection.json` | 字节级证据：A=true（能产出 3 条文档的合法 V1）、C=false、两次 `flush()` 均 `skipped`、记录与指针 SHA-256 前后一致 |
| `snapshot-protection.mjs` | 生成上面那份 JSON 的脚本（真实 autosave + MemoryStorage） |
| `mutations-gsg.json` | 3 个变异探针的结果与还原 SHA-256 |
| `mutate-gsg.mjs` | 变异脚本（改一处判据 → 跑套件 → 按原始字节还原） |
| `suites-123-125.txt` | 套件 123+124+125 的完整 TAP 输出（44 pass） |
| `suites-s11c.txt` | 套件 32–36 + 116 的完整 TAP 输出（80 pass） |
| `p0-2026-12-01.txt` | `npm run test:p0` 完整输出（1866 tests / 1864 pass / 0 fail / 2 skipped），未截断 |

## 复跑

```bash
# 字节级证据
node --experimental-strip-types --no-warnings \
  docs/evidence/ui-f03-b4-r4-01-g/snapshot-protection.mjs

# 变异（会临时改写 workspace-persistence.ts，结束时逐字节还原）
node docs/evidence/ui-f03-b4-r4-01-g/mutate-gsg.mjs

# 套件
node --test tests/suites/123-*.test.ts tests/suites/124-*.test.ts tests/suites/125-*.test.ts
node --test tests/suites/3[2-6]-*.test.ts tests/suites/116-*.test.ts

# 全量
npm run test:p0
```

测试运行前必须把临时目录写成三条独立赋值（Windows 8.3 短路径会让 `inspectProjectRoot`
判 REPARSE_POINT）：

```bash
export TEMP="C:/Users/Administrator/AppData/Local/Temp"
export TMPDIR="$TEMP"
export TMP="$TEMP"
```

## 关键数字

- 旧记录 SHA-256：`7326586decfb21ba41dec54aaf433d2124271b62f30d698aff0ec44493ff86fc`，
  三标签状态下连续两次 `flush()` 之后仍然是同一个值，字节数 478。
- 变异：M1 / M2 / M3 全部 BITTEN，`shaBefore === shaAfter`（逐字节还原）。
- 门禁：`test:p0` 1866 / 1864 pass / 0 fail / 2 skipped；123–125 = 44 pass；
  S11-C 32–36 + 116 = 80 pass；typecheck / typecheck:apps / build:shell 通过。

## 不在本轮范围

- 真实浏览器重采（E17–E20 的 E20-07~12 断言的是严格策略**之前**的行为，见 docs/36 §18.13）。
- Demo 模式无法打开文件（P1-1）、Demo 原生丢弃确认框的浏览器验证、P0 偶发失败。
- V2 格式。
