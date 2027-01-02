# Code Review: `bugfix-1243-computer-use-mcp-recovery`

- **Change Unit**: `bugfix-1243-computer-use-mcp-recovery` (Bugfix lite, R3-17)
- **Base Ref**: `origin/develop` (`4b4e800b0`)
- **Reviewed HEAD**: `3ccf5846d16e15d2513724c8417e8ef6120b97f9`
- **Validated At**: `3ccf5846d16e15d2513724c8417e8ef6120b97f9`
- **Reviewer**: Delivery Engineer Self-Review (`bugfix-1243-computer-use-mcp-recovery`)
- **Spec Delta**: `no spec delta`
- **Overall Verdict**: `Approved`

## 审查结果

| 维度 | 审查者 | 判断 | 关键结论 |
|---|---|---|---|
| `openMcp` 传输关闭检测与生命周期辅助（`mcp.ts`、`mcp-lifecycle.ts`） | Delivery Engineer | pass | 扩展 `McpClient.isClosed()` 与向后兼容的 `OpenMcpOptions.onClose`，挂载 `transport.onclose` 与 `client.onclose` 并在终端传输关闭错误（`NOT_CONNECTED`/`CONNECTION_CLOSED`/`SEND_FAILED`/断管）时幂等触发一次 `onClose`；显式 `close()` 幂等置 `closed=true` 且不误触发回调；独立拆出 `mcp-lifecycle.ts` 兼容既有单测对 `mcp.js` 的局部 mock。 |
| `DesktopBackend` 死连接失效与单实例恢复（`desktop.ts`） | Delivery Engineer | pass | 以 `connectionEpoch` 与 `activeClient` 锚定当前连接代次，传输异常关闭或调用抛出终端关闭错误时立即清理 `connection`、`activeClient`、`bound`、`navigation` 并尽力关闭旧句柄；绝不静默重放非幂等输入动作（`click`/`type`/`key`/`run_steps`），旧代次延迟 `onClose` 不会误清新建连接；单例 `HostComputerService` 下一次 `list_apps`/`bind` 自动拉起新连接。 |
| `BrowserBackend` 死席位回收与配对变更修复（`browser.ts`） | Delivery Engineer | pass | 传输死亡时立即分离 `client`/`mode`/`dir`/`connection`/`seen`/`clipboard`/`tabs`/`pendingTabs` 并通过 `releasePromise` 串行执行旧客户端关闭与临时席位目录清理；`status` 准确回落 `seat: 'unopened'`（`daily` 不再误报 `connected`）；`close_tab` 在死席位上可干净回收而不锁死席位；`open` 等待清理后重建新席位；修复 `current()` 中 Daily Chrome 配对变更误调 `close()` 改为 `release()`，避免永久杀死单例后端。 |
| 回归测试、体积限制与 CI 门禁 | Delivery Engineer | pass | 新增 `packages/cli-runtime/tests/computer-mcp-recovery.test.ts`（376 行，<=400）覆盖真实 `openMcp` 子进程退出、`DesktopBackend` + `HostComputerService` 恢复、`BrowserBackend` 死席位 `status`/`open`/`close_tab` 清理与配对变更复用；修改的生产文件均 <=800 行（`desktop.ts` 779、`browser.ts` 757、`mcp.ts` 178、`mcp-lifecycle.ts` 61）；构建、类型检查、7 组计算机测试（28/28）及仓库门禁均通过。 |
| 契约 Delta 与平台对等 | Delivery Engineer | pass | `no spec delta`；仅修改 `@nano/cli-runtime` 节点侧 MCP 生命周期与后端自愈逻辑，未改动共享契约或任何客户端 UI，`fix.md` 已声明 `Platform-Parity-Exempt`。 |

## Findings

无未关闭问题。

## 流程收口

- **归档路径**: `docs/changes/archive/bugfix-1243-computer-use-mcp-recovery/`
- **总评**: Approved
- **开放问题**: 无
