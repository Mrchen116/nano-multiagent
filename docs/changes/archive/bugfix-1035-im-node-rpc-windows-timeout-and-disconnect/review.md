# bugfix-1035-im-node-rpc-windows-timeout-and-disconnect: Review

## 范围与版本

- 本次问题与需求/设计位置：`docs/changes/archive/bugfix-1035-im-node-rpc-windows-timeout-and-disconnect/fix.md`
- 实际 `executed_base` / `validated_at`：`04a90a67da432541866cde2e14cd3817442bce2d` / `23c00b07c1f3e2c8eb54e32a5cbb7ed0ca038925`
- Reviewed HEAD：`23c00b07c1f3e2c8eb54e32a5cbb7ed0ca038925`
- 最终 `effective_base` / `effective_through` 与保留依据：基线 `04a90a67da432541866cde2e14cd3817442bce2d`，自 `23c00b07c1f3e2c8eb54e32a5cbb7ed0ca038925` 起仅新增本归档 `review.md` 与目录归档移动，受审代码与测试零改动，原审查证据完整保留有效。
- 整体结论：Approved

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| `IM-1` Windows 节点 `agent.runtime.restart` / `agent.runtime.reconnect` 60s 超时预算与 POSIX 45s 不变量 | `change-code-review`（独立审查：`@pr-reviewer-core`，full） | pass | 受审版本 `23c00b07c1f3e2c8eb54e32a5cbb7ed0ca038925`：`apps/im-server/src/node-rpc.ts:24-31,74-78` 将重启与重连纳入 `WINDOWS_SLOW_MUTATION_COMMANDS`，Windows 获得 60s 计时与 `deadline_at`，POSIX 维持 45s；`apps/im-server/tests/node-rpc-windows-and-disconnect.test.ts` 实测通过 |
| `IM-7` 非持久化控制 RPC 断连即时释放、`AbortSignal` 支持、迟到回执消费与持久化配置恢复隔离 | `change-code-review`（独立审查：`@pr-reviewer-core`，full） | pass | `apps/im-server/src/node-rpc.ts:33-55,76-133` 对非配置命令支持 `AbortSignal` 与迟到回执消费，断连立即以 `503 node_offline` 拒绝非持久化 waiter，同时保持 `DURABLE_CONFIGURATION_REPLIES` 恢复语义且绝不向非 `inspection` 请求发送 `node.request.cancel`；`apps/im-server/tests/node-rpc.test.ts` 与新增单测全部通过 |
| `IM-7` 节点控制辅助函数 15s/60s 超时预算对齐与结构化 `503`/`504` 错误映射 | `change-code-review`（独立审查：`@pr-reviewer-core`，full） | pass | `apps/im-server/src/node-control-helpers.ts:180-191,248-277,340-346,370-400` 共享 `NODE_CONTROL_MUTATION_TIMEOUT_MS`（15s），12s 慢响应正常完成，15s/60s 超时及中途断连稳定映射结构化 `504`/`503` 错误码 |
| 架构依赖边界与契约一致性（corrected-delta） | `change-code-review`（独立审查：`@pr-reviewer-core`，full） | no spec delta | 纯 IM Server 至 Node 控制通道内部超时与连接清理修复，不改变外部协议或客户端 schema；`pytest tests/contract/test_runtime_dependency_contract.py -q`（16 passed）、`docs_check.py` 与 `check_platform_parity.py` 通过 |

## Findings 与关闭

无存活 findings（0 CRITICAL / 0 WARNING）。

## 流程收口

- 重要目标和关键设计覆盖：已完整覆盖 `IM-1`（Windows 运行时重启/重连 60s 预算恢复）与 `IM-7`（断连非持久化 waiter 即时 `503 node_offline`、`AbortSignal` 监听与 15s 控制变更超时结构化错误映射），并保持持久化配置操作恢复与 `node.request.cancel` 边界不变。
- 开放问题：无
- 最终 delta 校对：无需更新 `docs/specs/`（`no spec delta`）。
- 版本变化后保留 / 补验的判断与依据：归档提交仅移动 `docs/changes/bugfix-1035-im-node-rpc-windows-timeout-and-disconnect/` 至 `docs/changes/archive/` 并写入 `review.md`，未触碰任何代码或测试，`23c00b07c1f3e2c8eb54e32a5cbb7ed0ca038925` 独立审查结论完整保留。
- 关键旅程录屏：不适用（纯后端控制通道超时预算与断连 waiter 清理，无客户端界面改动）。
- 测试资源回收结果：单测全部在进程内与内存数据库运行，无残留后台服务或临时目录；开发 worktree `.worktrees/bugfix-1035-im-node-rpc-windows-timeout-and-disconnect` 按规保留至 PR 合入后清理。
- 交付范围与剩余事项：分支推送并向 `develop` 创建 PR，等待远端 CI 与人工合入。
