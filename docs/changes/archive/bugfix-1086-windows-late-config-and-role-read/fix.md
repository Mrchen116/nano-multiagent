# bugfix-1086 修复 Windows 慢机个人助手创建后迟到配置回包 400 与角色协议 503

## Relations

- Related: bugfix-1068-proxy-ws-upgrade-and-migrations, bugfix-1076-windows-startup-progress-and-resident-prompt-preview

## 原始报告与确认决策

- 用户报告（Windows 复测新-6）：
  1. `agent.created` / `agent.config` 超时迟到回包被拒绝 `400 unsupported_message_type`：
     - `apps/im-server/src/node-rpc.ts` 中 `agent.config.get`（回复类型 `agent.config`）未纳入 Windows 慢命令超时表，仅获得 10s 超时；
     - `CONSUMED_LATE_REPLIES` 排除了所有 `CONFIGURATION_COMMANDS`（`agent.create` / `agent.config.apply` / `agent.config.operation.status` / `agent.config.get`），慢速 Windows 节点 RPC 超时后发来的迟到回包被 `rpc.accept()` 拒绝并跌落到 `apps/im-server/src/gateway.ts` 的 `400 unsupported_message_type`。
     - 修复要求：为 Windows 节点上的 `agent.config.get` 与 `node.agent.role.request` 配置合理的 Windows 慢超时；已超时失效的迟到配置回包应幂等吞掉并记录清晰迟到诊断日志，同时不破坏未决 durable configuration operation 的状态机与幂等性。
  2. 个人助手创建后 `GET /im/v1/agents/:id/role -> 503: The current role agreement could not be confirmed.`：
     - `apps/im-server/src/control-routes.ts` 调用 `node.agent.role.request`，该命令未纳入 Windows 慢超时（仅 10s）；
     - `apps/node/src/main.ts` 的 `node.agent.role.request` 绕道调用 `runtime.request('configuration.role', ...)` 经过 DSH 运行时；PA 刚创建、DSH 尚在冷启动（慢机可达 ~180s）时必然超时或失败返回 `role_unavailable` → IM 503。
     - 修复要求：核查 `configuration.role` 契约与权限/脱敏规则，在不违反 `AGENTS.md` 架构红线（不在 `apps/node` private import DSH）的前提下直读/写本地角色协议文件或提供合理慢机超时与就绪容错，使 PA 创建完成在线后 `GET /im/v1/agents/:id/role` 不再无故 503。

## 现象 / 复现

1. 在慢速 Windows 节点上执行个人助手创建及后续设置读取时，`agent.config.get` 与 `node.agent.role.request` 仅获 10s 超时；`agent.create`、`agent.config.apply`、`agent.config.operation.status`、`agent.config.get` 一旦超时后收到节点迟到回包，`NodeRpc.accept()` 返回 `false`，跌落至 `Gateway.handle()` 的 `fail(400, "unsupported_message_type")`，向节点回发 400 错误帧并在 IM 服务端打印拒绝堆栈。
2. 个人助手创建刚完成、节点在线但 DSH 运行时子进程仍在冷启动期间，请求 `GET /im/v1/agents/:id/role`（及 PA 管理读取角色协议）会因 `node.agent.role.request` 调用 `runtime.request('configuration.role', ...)` 失败或 10s 超时而返回 `role_unavailable` → HTTP 503。

## 根因

- `apps/im-server/src/node-rpc.ts:34-41, 89`：`WINDOWS_SLOW_MUTATION_COMMANDS` 未包含 `agent.config.get` 与 `node.agent.role.request`，两者在 Windows 节点上仅获 10s 默认超时且未附带 `deadline_at`。
- `apps/im-server/src/node-rpc.ts:43-62, 128-135`：`CONSUMED_LATE_REPLIES` 排除全部 `CONFIGURATION_COMMANDS`，且 `NodeRpc` 未记录已超时配置 RPC 的 `(request_id, connection, responseType)`。超时移除 `this.pending` 后到达的合法迟到配置回包返回 `false`，直接跌落到 `apps/im-server/src/gateway.ts:1699` 报 `400 unsupported_message_type`。
- `apps/node/src/main.ts:1132-1140`：与旁侧直接读盘的 `node.heartbeat.md.request`（`:1124-1130`）不同，`node.agent.role.request` 在取得 `configuration.roleHome(input.agent_id)` 后仍绕道 `runtime.request('configuration.role', ...)`。而 `packages/dsh-integration/src/index.ts:1061-1073` 的 `configuration.role` 除校验 `agentHome` 归属与 `memoryMode !== 'legacy'` 外，仅调用已导出在 `@nano/cli-runtime` 的 `roleDocument(ctx.fs, canonExpected, update)`。注意 `dsh-fs-local` 的 `FsVersion` 与 `createNodeDocumentFileSystem()` 的内容 SHA-256 版本号算法不同，因此读写两侧必须统一使用同一套文件系统适配器，才能保证 `GET`/`PUT` 乐观并发令牌一致。

## 多端说明

Platform-Parity-Exempt: 本次修复仅收敛 IM 服务端 `NodeRpc`/`Gateway` 对慢速 Windows 节点 RPC 的超时与迟到回包处理，以及 Node 端 `node.agent.role.request` 本地 `ROLE.md` 读写路径（复用 `@nano/cli-runtime` 既有 `createNodeDocumentFileSystem()` 与 `roleDocument()`）；不新增或修改 `packages/product-contracts` 线缆契约、HTTP 接口形态或客户端 UI，Web、Desktop（共享前端）与 iOS 端无需同步改动。

## 修复

1. **`apps/im-server/src/node-rpc.ts`**：
   - 将 `WINDOWS_SLOW_MUTATION_COMMANDS` 扩展并重命名为 `WINDOWS_SLOW_COMMANDS`，纳入 `agent.config.get` 与 `node.agent.role.request`，使慢速 Windows 节点上的两类请求均获得 `60_000ms` 超时并附带 `deadline_at`（非 Windows 节点保持 `10_000ms` 不变）。
   - 新增 `LateReplyEvent` 与可选回调 `Transport.onLateReply`，并用带 TTL（`TIMED_OUT_CONFIG_REPLY_TTL_MS = 10 * 60_000`）和 FIFO 上限（`MAX_TIMED_OUT_CONFIG_REPLIES = 1024`）的 `timedOutConfigReplies` 记录已超时的配置 RPC（`agent.create` / `agent.config.apply` / `agent.config.operation.status` / `agent.config.get`）的 `connection`、`nodeId`、`command`、`responseType`、`timedOutAt` 与 `timeoutMs`。
   - `accept()` 在 `this.pending` 未命中时，仅当 `request_id`、`connection` 与 `responseType` 均匹配已记录的超时配置请求才幂等返回 `true`（回 `ack`，不再跌落到 `400 unsupported_message_type`）并触发 `onLateReply` 诊断事件；若超时前连接已断开或已被新连接替换（`transport.current(nodeId) !== connection`），不再写入已关闭连接引用；未匹配/伪造 `request_id`、错连接、错回复类型及已完成请求的重复回包仍返回 `false` 拒绝；条目保留至 TTL 过期、`disconnect(connection)`（避免滞留已关闭 socket 引用）或 `close()` / FIFO 淘汰，不影响未决 durable configuration operation 状态机与幂等恢复。
   - 若调用方显式复用同一 `request_id` 发起新请求，先清理 `timedOutConfigReplies` 中旧记录。
2. **`apps/im-server/src/gateway.ts`**：
   - 向 `new NodeRpc<Connection>({ ... })` 注入 `onLateReply`，以既有 `[im-gateway]` 前缀向 `stderr` 输出清晰的结构化迟到回包诊断日志（`node`、`command`、`type`、`request_id`、`reason`、`timeout_ms`、`late_by_ms`）。
3. **`apps/node/src/agent-role.ts` 与 `apps/node/src/main.ts`**：
   - 新增 `handleNodeAgentRoleRequest()`，复用 `@nano/cli-runtime` 已导出的 `createNodeDocumentFileSystem()` 与 `roleDocument()` 直接在 Node 本地读写 `configuration.roleHome(input.agent_id)` 对应的 `ROLE.md`（不绕道 DSH `configuration.role`，也不新增 DSH 依赖或 private import）。
   - 读写两侧统一使用同一 `createNodeDocumentFileSystem()` 实例，保持 `GET`/`PUT` 乐观并发版本令牌完全一致，完整保留 `legacy` 模式 / 未知 Agent 拒绝对外暴露、符号链接校验、2,000 UTF-16 码元上限、`role_conflict` 冲突检测和清空回写占位符语义。
4. **测试**：
   - 更新并扩展 `apps/im-server/tests/node-rpc.test.ts`（15 项测试，303 行），覆盖 Windows `agent.config.get` 与 `node.agent.role.request` 60s `deadline_at`、4 类配置 RPC 超时后同连接幂等吞掉迟到回包及诊断回调、错连接/错回复类型/未匹配 `request_id`/已完成重复回包拒绝、`disconnect` 先于 durable 超时不保留已关闭连接、TTL 过期、断开清理与 FIFO 上限。
   - 新增 `apps/node/tests/agent-role.test.ts`（3 项测试，92 行），覆盖缺失 `ROLE.md`、本地创建/读取/乐观更新/冲突检测/长度限制/清空、`roleHome` 不可用/异常及符号链接拒绝。

## 验证

- **构建**：工作区 7 个包/应用（`product-contracts`、`cli-runtime`、`channels`、`personal-assistant`、`dsh-integration`、`im-server`、`node`）`tsc` 编译全部通过（0 errors）。
- **定向单测（沙盒内）**：
  - `apps/im-server/tests/node-rpc.test.ts`（15/15）、`apps/node/tests/agent-role.test.ts`（3/3）、`apps/node/tests/configuration.test.ts`（17/17）、`apps/im-server/tests/agent-settings.test.ts`（32/32）、`apps/im-server/tests/personal-agent-management.test.ts`（8/8）（共 5 文件 75/75 通过）。
  - `apps/im-server/tests/config-drift-local-authority.test.ts`（6/6）、`apps/im-server/tests/config-drift-conflict-and-projections.test.ts`（3/3）、`apps/im-server/tests/agent-privacy-visibility.test.ts`（3/3）、`apps/node/tests/agent-signatures.test.ts`（4/4）（共 4 文件 16/16 通过）。
- **E2E 回归（沙盒外，因沙盒禁止监听 127.0.0.1 端口及 `processBirth`）**：
  - `apps/im-server/tests/e2e/pa-settings-management-journey.test.ts`（1/1）、`apps/im-server/tests/e2e/node-rpc-release.test.ts`（1/1）、`apps/im-server/tests/e2e/control-work.test.ts`（5/5）（共 3 文件 7/7 通过，含真实 Node ↔ IM WebSocket 的 `node.agent.role.request` 与 `agent.config.*` 链路）。
- **契约测试**：
  - `GITHUB_BASE_REF=develop .venv/bin/python -m pytest tests/contract/test_runtime_dependency_contract.py tests/contract/test_test_naming_and_size_contract.py -q`（18/18 通过，1.38s）。
  - `.venv/bin/python -m pytest tests/contract/test_evaluation_worker_wire.py -q`（6/6 通过，0.19s）。
  - 第 2 轮 P2 修正（`disconnect` 先于 durable 超时）后重跑 `tsc -p apps/im-server/tsconfig.json` 与 `apps/im-server/tests/node-rpc.test.ts`（15/15 通过，644ms）。
- **差异检查**：`git diff --check` 通过。
