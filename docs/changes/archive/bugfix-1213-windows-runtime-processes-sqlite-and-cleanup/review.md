# Code Review: `bugfix-1213-windows-runtime-processes-sqlite-and-cleanup`

- **Reviewed HEAD**: `798639c591a6d9c2deef7f5a74694e0e667f9b96`
- **Validated At**: `798639c591a6d9c2deef7f5a74694e0e667f9b96`
- **Base Ref**: `origin/develop` (`f663052a2`)
- **Reviewer**: Independent Code Reviewer (`dccb4db5-6b2c-48bc-b84c-6982f3c3869d`)
- **Spec Delta**: `no spec delta`

## Review Results

| 维度 | 审查者 | Verdict | 关键结论 |
|---|---|---|---|
| 代码架构、正确性与 7 项修复完整性 | Independent Code Reviewer (`dccb4db5-6b2c-48bc-b84c-6982f3c3869d`) | Approved | 逐文件核查全部 19 处变更，确认 BUG-W21（`cli-runner.ts` 自定义 `.cmd`/`.bat` 尾部反斜杠双写 + 可操作拒绝提示）、BUG-W22（`mcp.ts` Windows 树杀 + `browser.ts` `release()` 瞬态锁容忍）、BUG-W23（`client.ts` / `dynamic-mcp.ts` / `model-probe.ts` 进程树终止与竞态消除）、BUG-W24（`@nano/cli-runtime` 全部 4 个 SQLite WAL 库含只读连接补齐 `PRAGMA busy_timeout = 5000;`）、BUG-W25（`configuration-inspector.ts` 与 `browser-connection.ts` 绝对路径 `powershell.exe` + 10s 超时）、BUG-W26（`MemoryDocuments.close()` 显式等待递归 watcher `'close'` 事件与句柄排空）与 BUG-W30（`browser.ts` `resolveBrowserUploadFile` `realpath.native` 8.3 短路径防绕过含 UNC 前缀处理、`agent-deletion.ts` / `browser-connection.ts` / `host-credential-vault.ts` Windows 锁重试、`static-range.ts` 大小写无关规范化路径比对且保持符号链接拦截）全部准确闭环；审查中发现并修复了 `dynamic-mcp.ts` Windows stdio 桥接脚本 3 处缺陷（提交 `798639c59`），0 surviving findings。 |
| 跨平台边界与并发安全 | Independent Code Reviewer (`dccb4db5-6b2c-48bc-b84c-6982f3c3869d`) | Approved | 审查并直接修复 `packages/dsh-integration/src/mcp/dynamic-mcp.ts` 内联 Windows stdio 桥接中的关键缺陷：(1) `cmd.exe` `/c` 参数原为 `set "NANO_MCP_CMD"=`（引号在 `=` 前），会导致自定义 `.cmd`/`.bat` 启动时向 `stdout` 打印 `NANO_MCP_CMD=...` 破坏 JSON-RPC 流且向子进程泄露凭据参数，已改为 `set "NANO_MCP_CMD="` 并新增自定义 `.cmd` MCP 端到端回归测试；(2) 桥接同时记录根进程与子进程 PID 并在正常退出时清理 PID 文件，确保 `probeWithValues` 在 `probeServer` 关闭桥接进程后仍能清理存活子进程树；(3) `disposeLiveEntry` 与 `startLiveMount` 失败路径在 `mcpFiber.dispose()` 后追加清扫以消除自动重连竞态，并为 `node -e` 补齐 `--` 参数分隔符与相对命令路径解析；同步在 `browser.ts` 补齐 `\\?\UNC\` 前缀规范化。核对与并行 Unit 1210/1211/1212 改动文件清单完全无重叠。 |
| 独立验证与仓库门禁 | Independent Code Reviewer (`dccb4db5-6b2c-48bc-b84c-6982f3c3869d`) | Pass | 独立复跑全部门禁与回归套件：`pnpm build`、`pnpm typecheck`、`pnpm inventory:contracts`（0 contract regressions，6581 observations）、`scripts/check_source_size.py`（生产源码 1307 份，阻断 0 份）、`pytest tests/contract/test_runtime_dependency_contract.py -q`（17 passed）；受影响 Vitest 套件全部通过（`windows-controlled-cli-shim.test.ts` 含新增自定义 `.cmd` MCP 测试、`windows-cli-runner-and-workflows.test.ts`、`credentials-and-dynamic-mcp.test.ts`、`agent-deletion-native.test.ts`、`configuration-inspector-recovery.test.ts`、`windows-runtime-sqlite-and-cleanup.test.ts`、`windows-cli-mcp-and-browser.test.ts`、`host-services.test.ts`、`host-scheduler.test.ts`、`memory-documents.test.ts`、`windows-static-and-error-logging.test.ts`、`model-probe.test.ts`；`supervisor.test.ts` 9/10 通过，仅既有用例 `reports a cleanup deadline` 受 Windows 下 1500ms 静态定时器与 10s 硬超时影响，与本单元无关）。 |

## Findings（已全部修复闭环）

1. **[Critical][已修复 `798639c59`] `packages/dsh-integration/src/mcp/dynamic-mcp.ts` — `WINDOWS_STDIO_BRIDGE_SCRIPT` 中 `.cmd`/`.bat` 清除桥接环境变量引号错位**：原 `'\"set \"'+k+'\"=&%'+k+'%\"'` 在 Windows `cmd.exe` 中展开为 `set "NANO_MCP_CMD"=`，不仅未清除环境变量，反而将含参数的 `NANO_MCP_CMD=...` 直接输出到 `stdout`，立即破坏 stdio MCP 的 JSON-RPC 协议流并泄露凭据参数。已修复为 `'\"set \"'+k+'=\"&%'+k+'%\"'`，并通过新增自定义 `.cmd` stdio MCP 挂载测试实机验证 `stdout` 干净且子进程不可见 `NANO_MCP_CMD`。
2. **[High][已修复 `798639c59`] `packages/dsh-integration/src/mcp/dynamic-mcp.ts` — `probeWithValues` 退出后孤儿子进程残留与 `disposeLiveEntry` 自动重连竞态**：原桥接仅写入桥接进程自身 PID，`probeServer` 内部 `generation.close()` 先强杀桥接后 `finally` 无法再通过已退出的桥接 PID 清理存活子进程树；且 `disposeLiveEntry` 先杀进程再调用 `mcpFiber.dispose()` 存在自动重连窗口。已改为同时记录桥接与子进程 PID、正常退出时主动删除 PID 文件、`terminateStdioPidFile` 对仍存活的子进程补做树杀，并在 `mcpFiber.dispose()` 后追加一次清扫。
3. **[Low][已修复 `798639c59`] `packages/dsh-integration/src/mcp/dynamic-mcp.ts` & `packages/cli-runtime/src/computer/browser.ts` — 边界加固**：为 `node -e` 桥接补齐 `--` 参数分隔符、`env.WINDIR` 回退、可操作批处理拒绝文案及相对 `spec.command` 基于 `effectiveCwd` 的解析；在 `browser.ts` 路径规范化中补充 `\\?\UNC\` 前缀还原为 `\\`。

## 流程收口

- **归档路径**: `docs/changes/archive/bugfix-1213-windows-runtime-processes-sqlite-and-cleanup/`
- **开放问题**: 无
