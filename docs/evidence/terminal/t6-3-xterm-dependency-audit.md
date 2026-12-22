# T6-3 xterm 依赖许可、完整性与审计记录（安装前）

日期：2026-12-23
分支：`wip/terminal-t5-03-closure-20261219`
计划提交：`2ad7d686`（`docs/evidence/terminal/t6-3-xterm-core-plan.md`，先于依赖与代码）
依据：`t6-0-implementation-pre.md` §7.4、`t6-3-xterm-core-plan.md` §2.1。
状态：**安装前记录已固定；仅新增 `@xterm/xterm@5.5.0` 与 `@xterm/addon-fit@0.10.0`，不带 `^`/`~`。**

## 1. 固定版本与注册表元数据（`npm view`，2026-12-23）

| 包 | 版本 | 许可 | 文件数 | 解包大小 | shasum (SHA-1) | SRI integrity |
| --- | --- | --- | --- | --- | --- | --- |
| `@xterm/xterm` | `5.5.0` | MIT | 106 | 2,400,898 B | `275fb8f6e14afa6e8a0c05d4ebc94523ff775396` | `sha512-hqJHYaQb5OptNunnyAnkHyM8aCjZ1MEIDTQu1iIbbTD/xops91NB5yq1ZK/dC2JDbVWtF23zUtl9JE2NqwT87A==` |
| `@xterm/addon-fit` | `0.10.0` | MIT | 7 | 13,516 B | `bebf87fadd74e3af30fdcdeef47030e2592c6f55` | `sha512-UFYkDm4HUahf2lnEyHvio51TNGiLK66mqP2JoATy7hRZeXaGMRDr00JiSF7m63vR5WKATF605yEggJKsw0JpMQ==` |

- 注册表：`https://mirrors.cloud.tencent.com/npm/`（环境 npm 配置）；tarball：
  - `https://mirrors.cloud.tencent.com/npm/@xterm/xterm/-/xterm-5.5.0.tgz`
  - `https://mirrors.cloud.tencent.com/npm/@xterm/addon-fit/-/addon-fit-0.10.0.tgz`
- `@xterm/xterm@5.5.0` 无 `dependencies`；`@xterm/addon-fit@0.10.0` 仅 `peerDependencies: { "@xterm/xterm": "^5.0.0" }`，由精确固定 `5.5.0` 满足；不引入其他传递运行时依赖。
- 允许使用的版本范围被锁文件与精确依赖固定，不使用浮动版本；不引入 `@xterm/addon-web-links`、`@xterm/addon-clipboard`、`@xterm/addon-search` 等附加组件。

## 2. 安装前审计（`apps/terminal`，运行时依赖）

```
npm audit --prefix apps/terminal --omit=dev
found 0 vulnerabilities
```

## 3. 安装后复核（安装完成后追加，不修改上述安装前事实）

待安装后记录：

- `apps/terminal/package-lock.json` 中两个包的 `version`/`resolved`/`integrity` 是否与上表 SRI 一致；
- `node_modules/@xterm/xterm`、`node_modules/@xterm/addon-fit` 实际安装版本与文件清单（限制数量）；
- 安装后 `npm audit --prefix apps/terminal --omit=dev` 输出；
- 未新增其他运行时依赖（lockfile `packages` 中运行时树只增加这两个包）。
