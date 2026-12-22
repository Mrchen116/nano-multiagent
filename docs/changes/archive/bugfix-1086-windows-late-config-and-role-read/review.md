# bugfix-1086-windows-late-config-and-role-read: Review

## 范围与版本

- 本次问题与修复记录：[fix.md](fix.md)
- Reviewed HEAD：`aba3411bc007b19aa95353116e592f05b570c497`
- 基线范围：`2e3977313`（worktree 起点 `origin/develop`）.. `aba3411bc007b19aa95353116e592f05b570c497`
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| Windows `agent.config.get` 与 `node.agent.role.request` 60s 超时与 `deadline_at`、4 类配置 RPC（`agent.create` / `agent.config.apply` / `agent.config.operation.status` / `agent.config.get`）超时迟到回包幂等吸收与诊断日志、错连接/错类型/未匹配/已完成重复回包拒绝、TTL/FIFO/`disconnect`/`close`/显式 `request_id` 复用清理、以及无 DSH 依赖的本地 `ROLE.md` 读写 | `change-code-review`（独立只读 subagent `2a64eda5-850a-40ae-8d6a-ad2cb748d184`，第 2 轮复审 Reviewed HEAD `aba3411bc007b19aa95353116e592f05b570c497`） | `pass` | 第 1 轮（`9380e9a8e`）确认两项修复完整、不破坏 `control.ts` durable 状态机、严守 `AGENTS.md` 架构红线（`apps/node` 仅使用 `@nano/cli-runtime` 与 `@nano/product-contracts/node-rpc`），并指出 1 项 P2 生命周期隐患（`disconnect` 先于 durable 配置请求超时触发时会把已关闭连接重新写入 `timedOutConfigReplies`）及 `fix.md` 基线行号轻微漂移；第 2 轮（`aba3411bc`）新增 `connection !== undefined && this.transport.current(nodeId) === connection` 判定、补充 `disconnect -> timeout` 用例并修正测试标题与 `fix.md` 行号，复审确认问题已彻底关闭且无新回归。构建与验证全绿：7 包 `tsc` 0 errors；定向单测 5 文件 75/75 + 4 文件 16/16；真实 Node ↔ IM E2E 3 文件 7/7；契约测试 `test_runtime_dependency_contract.py` + `test_test_naming_and_size_contract.py` 18/18 与 `test_evaluation_worker_wire.py` 6/6；第 2 轮 `tsc` 与 `node-rpc.test.ts`（303 行）15/15、`agent-role.test.ts` 92 行。 |
| Current Spec 核对（`docs/specs/im/agents-nodes.md`、`docs/specs/gateway/service-lifecycle.md`、`docs/specs/im/personal-agent.md`） | `change-code-review`（独立只读 subagent `2a64eda5-850a-40ae-8d6a-ad2cb748d184`） | `no spec delta` | 仅调整慢速 Windows 节点 RPC 超时、超时配置回包幂等吸收与诊断日志，以及将 `node.agent.role.request` 切换为直接读写既有私有 `ROLE.md`（复用 `@nano/cli-runtime` `createNodeDocumentFileSystem()` + `roleDocument()`）；未修改线缆契约、HTTP 接口形态或客户端 UI，`Platform-Parity-Exempt` 理由核实成立。 |

## Findings 与关闭

- **第 1 轮 Finding #1（P2，非阻塞，已关闭）**：`disconnect` 先于 durable 配置请求超时触发时，`setTimeout` 回调无条件调用 `recordTimedOutConfigReply()` 会将已关闭连接重新写入 `timedOutConfigReplies` 并短时保留引用。**已于 `aba3411bc` 关闭**：增加 `connection !== undefined && this.transport.current(nodeId) === connection` 判定，并补充 `disconnect -> timeout` 回归用例。
- **第 1 轮 Finding #4（P3 文档行号，已关闭）**：`fix.md` 基线 `apps/node/src/main.ts` 引用行号已修正为 `1124-1130` 与 `1132-1140`。
- **第 1 轮测试标题微瑕（Info，已关闭）**：`apps/im-server/tests/node-rpc.test.ts:50` 标题已修正为 `... and absorbs timed-out config replies`。
- **其余非阻塞说明**：`createNodeDocumentFileSystem()` 与 DSH `ctx.fs` 混用时的既有 TOCTOU/ABA 及裸 `rename` 属 `@nano/cli-runtime` 既有行为（`agent-signatures.ts` 与 `cli-main-runtime.ts` 同用），不构成此次回归；TTL 内重复迟到配置回包每次打印一行 `stderr` 诊断（无敏感信息且受 WS 限流兜底）；未显式断言 `Gateway.onLateReply` 日志格式及 `ROLE.md` 精确 2,000 码元/纯空白等细枝边界。

## 流程收口

- 重要目标和关键修复覆盖：Windows 节点 `agent.config.get` 与 `node.agent.role.request` 获 `60_000ms` 超时与 `deadline_at`；4 类配置 RPC 已超时失效的迟到回包在原连接上幂等返回 `ack` 并记录诊断日志，不再跌落 `400 unsupported_message_type`；`node.agent.role.request` 直接读写本地 `ROLE.md`，PA 创建完成在线后即使 DSH 仍在冷启动期间，`GET /im/v1/agents/:id/role` 也不再无故返回 503。
- 开放问题：无
- 临时测试资源回收：未起长期后台服务或 `.dsh-runtime`，仅使用临时目录测试夹具并在 `afterEach` 自动删除。
- 交付范围与剩余事项：归档至 `docs/changes/archive/bugfix-1086-windows-late-config-and-role-read/`，提交并推送分支 `unit/bugfix-1086-windows-late-config-and-role-read`，创建目标为 `develop` 的 PR；worktree 按合入后清理规则保留至 PR 合入。
