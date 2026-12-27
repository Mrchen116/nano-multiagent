# bugfix-1035-im-node-rpc-windows-timeout-and-disconnect: 修复 Windows 节点运行时重启/重连超时误降为 10 秒及断连控制请求悬挂

Platform-Parity-Exempt: Backend-only IM server to Node WebSocket control RPC timeout budget and disconnect waiter cleanup; no client protocol or UI changes.

## Relations

- Related: `refactor-682`, `bugfix-969`, `feat-995`

## 原始报告

> 1. `IM-1` (`Windows Bug`, High): Windows `agent.runtime.restart` and `agent.runtime.reconnect` RPC timeout drops from 45s to 10s (`apps/im-server/src/node-rpc.ts:22-27, 38-48`).
> 2. `IM-7` (`UX Bug`, Medium): Node disconnect leaves non-durable control RPCs hanging for up to 60s, and `node-control-helpers.ts` `AbortController` timeouts are dead code (`apps/im-server/src/node-rpc.ts:48-49, 75, 88, 94-97`, `apps/im-server/src/node-control-helpers.ts:152-189, 242-270, 303-333, 354-382`).

## 现象 / 复现

1. **Windows 节点重启/重连过早超时（`IM-1`）**：
   - 在绑定了 Windows 电脑节点（`managedWindows === true`）的环境中，从设置页触发「重启运行时」（`POST /im/v1/agents/:agent_id/runtime/restart`）或通过 PA `agent_management(action="reconnect")` 触发重连时，IM Server 仅给予 `10,000 ms` 超时与 `deadline_at`（POSIX 节点为 `45,000 ms`）。
   - Windows 下 DSH 或外部 CLI（`codex.cmd` / `claude.exe` / `agy.cmd`）在 ConPTY 与 Defender 扫描下冷启动经常超过 10 秒，导致请求在 10 秒处直接返回 `504 node response timeout`，且节点侧收到 10 秒 `deadline_at` 后提前中止重启。
2. **节点断连后非持久化控制 RPC 悬挂 40–60 秒，且节点运行设置 15 秒超时预算失效（`IM-7`）**：
   - 当用户在「验证运行时」（40s）、「刷新 Worker/CLI 目录」（60s）、「保存自定义 ACP Worker」（60s）、「重启运行时」（45s/60s）等非持久化控制操作发起后节点 WebSocket 断开时，由于 `NodeRpc.accept()` 将 waiter 绑定在旧连接对象上，即使节点随后已用新连接重连，旧请求也无法完成，却仍悬挂 40–60 秒直到超时才报 `504`，而不是立即返回 `503 node_offline`。
   - `updateNodeRuntimeSettings` 与 `deleteNodeAcpWorker` 在 `node-control-helpers.ts` 中配置了 `15,000 ms` `AbortController` 并期望返回结构化错误码 `runtime_settings_timeout` / `acp_worker_timeout`，但 `NodeRpc.request` 对非 `inspection` 命令既忽略 `signal` 又套用默认 `10,000 ms` 计时器，导致请求在 10 秒即抛出非结构化 `node response timeout`。

## 根因

1. **功能原始意图与回归来源**：
   - `refactor-682` 引入 `NodeRpc` 请求关联、取消帧与断连清理时，最初仅区分了 `inspection`（目录与 Prompt 预览，超时/取消时向当前连接补发 `node.request.cancel` 并在断连时立即释放）与持久化配置变更（`agent.create`、`agent.config.apply`、`agent.config.operation.status` 及配置读取 `agent.config.get`）。
   - 后续在 Windows 慢操作适配与 `bugfix-969`（合入提交 `1ebef72d1`）中，`NodeRpc.request` 将 `applying`（含 `agent.runtime.restart`、`agent.runtime.reconnect`、`agent.config.apply`、`agent.create`）写成 `applying && !isWindows ? 45_000 : ... : slowReply ? 60_000 : 10_000`，默认假设 Windows 下的 `applying` 命令都已列入 `WINDOWS_SLOW_MUTATION_COMMANDS` 以升至 `60_000 ms`，但 `WINDOWS_SLOW_MUTATION_COMMANDS` 遗漏了 `'agent.runtime.restart'` 与 `'agent.runtime.reconnect'`，导致二者在 Windows 上穿透全部条件落入末尾 `10_000 ms`。
   - `feat-995`（提交 `9f8a6e65c`）新增 `node-control-helpers.ts`（`refreshNodeWorkers`、`updateNodeRuntimeSettings`、`upsertNodeAcpWorker`、`deleteNodeAcpWorker`）时，向 `ctx.gateway.request(..., controller.signal)` 传入了 `AbortSignal` 并为 `node.runtime_settings.update` / `node.acp_workers.delete` 设定了 15 秒超时，但未同步扩展 `NodeRpc.request` 的非持久化 `signal` 监听、15 秒超时档位及 `NodeRpc.disconnect()` 的非持久化 waiter 释放范围。
2. **修复必须保住的不变量**：
   - 持久化配置回执（`agent.created`、`agent.config.apply.result`、`agent.config.operation.status.result`）在 `disconnect()` 时仍保持原有持久化恢复语义（不由 `disconnect()` 提前终止，也不消费无 waiter 的迟到配置回执）；
   - 配置命令（`agent.create`、`agent.config.apply`、`agent.config.operation.status`、`agent.config.get`）绝不因外部 `AbortSignal` 被取消，且**只有** `inspection === true` 的命令才会向同连接发送 `node.request.cancel` 帧；
   - POSIX 节点的 `agent.runtime.restart` / `agent.runtime.reconnect` 继续维持 `45,000 ms` 预算，Windows 节点提升至 `60,000 ms`。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| `core`（`@pr-reviewer-core`） | 1. Windows 下 `agent.runtime.restart` / `agent.runtime.reconnect` 是否获得 60s 预算且不影响 POSIX 45s？<br>2. `NodeRpc.disconnect()` 与 `AbortSignal` 是否仅释放非持久化请求、绝不破坏持久化配置恢复且绝不向非 `inspection` 请求发送 `node.request.cancel`？<br>3. `node-control-helpers.ts` 的 15s/60s 超时与断连是否稳定映射为结构化 `504` / `503` 错误？ | `change-code-review` | 独立审查 diff，复核 `apps/im-server/tests/node-rpc.test.ts` 与新增 `apps/im-server/tests/node-rpc-windows-and-disconnect.test.ts` 实跑结果及 `pnpm --filter @nano/im-server typecheck`。 |

**关键旅程录屏**: 不录：纯 IM Server 后端至 Node WebSocket 控制 RPC 超时预算与连接断开 waiter 清理修复，无前端界面与交互改动。

## 修复

- `apps/im-server/src/node-rpc.ts`：
  - 将 `'agent.runtime.restart'` 与 `'agent.runtime.reconnect'` 加入 `WINDOWS_SLOW_MUTATION_COMMANDS`，使 Windows 节点获得 `60,000 ms` 超时与 `deadline_at`（POSIX 维持 `45,000 ms`）。
  - 新增 `NODE_CONTROL_MUTATION_TIMEOUT_MS = 15_000` 并赋予 `node.runtime_settings.update` 与 `node.acp_workers.delete` 15 秒超时预算及 `deadline_at`。
  - 对非配置命令支持 `AbortSignal` 立即终止并清理计时器/waiter（仅 `inspection` 发送 `node.request.cancel`），在 `accept()` 中安全消费迟到的非持久化控制响应，并在 `disconnect()` 时对非持久化 waiter 立即拒绝为 `{ statusCode: 503, code: 'node_offline' }`。
- `apps/im-server/src/node-control-helpers.ts`：
  - 复用 `NODE_CONTROL_MUTATION_TIMEOUT_MS`，并在 `refreshNodeWorkers`、`updateNodeRuntimeSettings`、`upsertNodeAcpWorker`、`deleteNodeAcpWorker` 的异常分支中将中途断连 `node_offline` 与 504 超时统一映射为结构化 `503 node_offline` 与 `504 worker_refresh_timeout / runtime_settings_timeout / acp_worker_timeout`。
- `apps/im-server/tests/node-rpc-windows-and-disconnect.test.ts`：
  - 新增覆盖 Windows 60s / POSIX 45s 重启与重连预算、断连立即释放非持久化 waiter 且保留持久化 `agent.config.apply`、`AbortSignal` 取消与迟到回执消费、以及 `node-control-helpers` 12s 慢成功 / 15s & 60s 结构化超时 / 断连 `503 node_offline` 的回归测试。

## 验证

- 修复前先运行 `pnpm exec vitest run apps/im-server/tests/node-rpc-windows-and-disconnect.test.ts` 复现失败（Windows `agent.runtime.restart` 仅 10s、`disconnect()` 与 `AbortSignal` 导致测试悬挂超时、`NODE_CONTROL_MUTATION_TIMEOUT_MS` 缺失且 10s 提前超时）。
- 修复后通过：
  - `pnpm exec vitest run apps/im-server/tests/node-rpc.test.ts apps/im-server/tests/node-rpc-windows-and-disconnect.test.ts`
  - `pnpm --filter @nano/im-server test`
  - `pnpm --filter @nano/im-server typecheck`
  - `python3 scripts/check_platform_parity.py --base-ref origin/develop --head-ref unit/bugfix-1035-im-node-rpc-windows-timeout-and-disconnect`
