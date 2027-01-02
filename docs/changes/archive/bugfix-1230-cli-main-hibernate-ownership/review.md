# Code Review: `bugfix-1230-cli-main-hibernate-ownership`

- **Change Unit**: `bugfix-1230-cli-main-hibernate-ownership` (Bugfix lite)
- **Base Ref**: `origin/develop` (`b569c5311`)
- **Reviewed HEAD**: `2467850771281fb665ef0a46cc6825a44b6475b6`
- **Validated At**: `2467850771281fb665ef0a46cc6825a44b6475b6`
- **Reviewer**: Delivery Engineer Self-Review (`bugfix-1230-cli-main-hibernate-ownership`)
- **Spec Delta**: `no spec delta`
- **Overall Verdict**: `Approved`

## Review Results

| 维度 | 审查者 | Verdict | 关键结论 |
|---|---|---|---|
| `CliProcess.close()` 重试与写隔离（`packages/cli-runtime/src/drivers/cli-process.ts`） | Delivery Engineer | Approved | 新增 `closeRequested` 保证一旦请求关闭 `ended` 永久为 `true`（永不再接受写入且不把延迟退出误报给 `onExit`）；`close()` 失败/超时时清 `this.closing` 并对底层 `terminate()` 挂载静默 `.catch` 防 unhandledRejection，支持后续真实重试或在子进程已退出时直接干净 resolve。核查全部 driver 包装层（Codex/Claude/ACP/HostMcpGateway/report-bridge），均无永久缓存 rejected Promise 隐患。 |
| `CliMainRuntime` 退场所有权与分项清理（`packages/cli-runtime/src/runtime/cli-main-runtime.ts`） | Delivery Engineer | Approved | `LiveSessionSlot` 引入 `retiring` 保存未确认退出的 `driver`/`process`/`gateway`/`controller`；`detachDriver` 立即中止旧回调代次并按资源分项清理，仅全部确认关闭后才清空 `slot.retiring`，任一项失败则保留该项并向上抛错供后续真实重试。 |
| 状态机真实性与准入守卫（`hibernateSession`/`ensureLiveDriver`/`agent.disable`/`shutdown`/`setAcpWorkers`） | Delivery Engineer | Approved | `hibernateSession`、`interruptMain`、`setAcpWorkers`、`finishTurnToIdleOrNext`、`recoverAgent` 均改为仅在 `detachDriver` 确认退出且无活跃/退场资源后才置 `hibernated`；`ensureLiveDriver` 对 `hasOwnedRuntime(slot)` 执行 fail-closed 退场重试，旧进程未退出绝不起第二个 CLI 主进程；`agent.disable`、`unregisterAgent`、`shutdown` 退场失败时保留槽位所有权并抛错，绝不误报 `{ confirmed: true }`。 |
| 回归测试与门禁检查 | Delivery Engineer | Pass | 新增 `cli-process-close-retry.test.ts`（120 行）与 `cli-hibernate-ownership.test.ts`（346 行），同步修正 `custom-acp-main-runtime.test.ts` 2 处异步退场断言；`@nano/cli-runtime` 构建、全部核心 Vitest 测试套件及仓库门禁（`check_source_size.py`、`docs_check.py`、`check_change_unit_archived.py`、`check_platform_parity.py`）全部通过。 |
| 契约 Delta 与平台对等 | Delivery Engineer | no spec delta | Bugfix lite 缺陷修复，仅触及 `packages/cli-runtime` 节点侧子进程退场所有权，不改变任何外部契约或客户端界面；`fix.md` 已声明 `Platform-Parity-Exempt`。 |

## Findings

无未关闭问题。

## 流程收口

- **归档路径**: `docs/changes/archive/bugfix-1230-cli-main-hibernate-ownership/`
- **总评**: `Approved`
- **开放问题**: 无
