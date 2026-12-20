# bugfix-1034-cli-runtime-windows-ipc-spawn-and-vault: Review

## 范围与版本

- 本次问题与需求位置：`docs/changes/archive/bugfix-1034-cli-runtime-windows-ipc-spawn-and-vault/fix.md`（Windows CLI 运行时 `CLI-1`、`CLI-3a`、`CLI-4`、`CLI-5`、`CLI-6` 修复）
- 实际 `executed_base` / `validated_at`：`773e252c16f0a97f12421c27328f0bc380b24c0d`（`origin/develop`） / `8bb88a905b5e0f1324e27b8df7ce68393ce0e065`
- 最终 `effective_base` / `effective_through` 与保留依据：`773e252c16f0a97f12421c27328f0bc380b24c0d` / `HEAD`（自 `validated_at` 起仅新增本归档 `review.md`、移入 `docs/changes/archive/`，并将新增单测 `windows-ipc-spawn-and-vault.test.ts` 排版收敛至 400 行规模契约以内且 11 条断言完全未改，`src/` 无任何代码变更）
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| `CLI-1` Windows Named Pipe 桥接与裸 `node` MCP 零相对依赖不变量 | `change-code-review`（独立审查者：`pr-reviewer-core`，`full`） | `pass` | `packages/cli-runtime/src/drivers/report-bridge.ts:163-265` 在 `win32` 使用 `\\.\pipe\nano-worker-<uuid>`，保持零运行时相对 import；`windows-ipc-spawn-and-vault.test.ts` 实测裸 `node` 子进程 JSON-RPC 往返通过 |
| `CLI-3a` 后台 CLI 与 Chrome PowerShell 探测隐藏控制台窗口 | `change-code-review`（独立审查者：`pr-reviewer-core`，`full`） | `pass` | `packages/cli-runtime/src/drivers/cli-process.ts:58,136` 与 `packages/cli-runtime/src/computer/browser-connection.ts:117` 均显式传 `windowsHide: true` 且 `shell: false` |
| `CLI-4` 受控凭据 CLI `.cmd`/`.bat` 解析、原始命令授权前置与大小写无关环境合并 | `change-code-review`（独立审查者：`pr-reviewer-core`，`full`） | `pass` | `packages/cli-runtime/src/credentials/host-credential-vault.ts:847,893-903` 先对原始 `input.command` 校验 `assertCliInvocationMatchesBinding` 再解析 Windows 垫片；与 `packages/cli-runtime/src/credentials/host-dynamic-mcp.ts:162-179` 均通过 `mergeCliEnvironment` 消除 `Path`/`PATH` 重键 |
| `CLI-5` `SystemRoot` 大小写无关兜底与并发退出 `taskkill.exe` 幂等容错 | `change-code-review`（独立审查者：`pr-reviewer-core`，`full`） | `pass` | `packages/cli-runtime/src/drivers/process-tree.ts:12-83` 与 `packages/cli-runtime/src/drivers/cli-process.ts:276-297` 支持 `SYSTEMROOT`/`systemroot` 及 `C:\Windows` 兜底，已退出 PID（`ESRCH`）幂等返回、存活 PID 权限错误原样抛出 |
| `CLI-6` Codex 签名 TOML 路径转义（兼容 `.cmd` 禁双引号）与跨盘符 `EXDEV` 回退 | `change-code-review`（独立审查者：`pr-reviewer-core`，`full`） | `pass` | `packages/cli-runtime/src/drivers/signature.ts:24-77,185` 区分原生二进制与 `.cmd`/`.bat` 字面量引号，`EXDEV` 回退 `copyFile` 并在 `finally` 删除临时根目录 |
| 架构依赖边界与契约一致性（corrected-delta） | `change-code-review`（独立审查者：`pr-reviewer-core`，`full`） | `no spec delta` | `pytest tests/contract/test_runtime_dependency_contract.py -q`（16 passed）、`check_platform_parity.py` 与 `pnpm --filter @nano/cli-runtime typecheck` 全部通过 |

## Findings 与关闭

无存活 findings（独立代码审查 0 CRITICAL / 0 WARNING）。

## 流程收口

- 重要目标和关键设计覆盖：5 项 Windows CLI 运行时问题（`CLI-1`、`CLI-3a`、`CLI-4`、`CLI-5`、`CLI-6`）及跨平台回归单测均已覆盖并通过独立审查。
- 开放问题：无
- 最终 delta 校对：内部跨平台底层修复，无公开契约、随包 Skill 或 `docs/specs/` 增量（`no spec delta`）。
- 版本变化后保留 / 补验的判断与依据：`validated_at`（`8bb88a905b5e0f1324e27b8df7ce68393ce0e065`）之后仅归档本 unit 文档并收敛新增测试文件行数以满足 `test_test_naming_and_size_contract.py`（11/11 用例重跑全绿），`src/` 无改动，原验证结论完整有效。
- 关键旅程录屏：不适用，纯后端 `@nano/cli-runtime` 子进程/IPC/凭据底层跨平台修复，无客户端 UI 变更。
- 测试资源回收结果：单测创建的临时目录均在 `afterEach` / `finally` 中自动清理，无遗留后台进程；开发 worktree `.worktrees/bugfix-1034-cli-runtime-windows-ipc-spawn-and-vault` 按规则在 PR 合入前保留。
- 交付范围与剩余事项：归档后推送 `unit/bugfix-1034-cli-runtime-windows-ipc-spawn-and-vault` 并创建指向 `develop` 的 PR，交由维护者审查合入。
