# bugfix-1068-proxy-ws-upgrade-and-upgrade-migrations

Platform-Parity-Exempt: 本单仅修复 Desktop 本地代理转发明文 WebSocket 升级头、IM 服务端非升级访问 `/im/ws/*` 与迟到 RPC 回执处理、旧版节点 `cron_scheduling` 工具白名单归一化以及旧版 IM SQLite 数据库 `execution_mode` 迁移，不改变任何 Web / Desktop / iOS 用户界面、交互流程或对外客户端 HTTP/WebSocket 协议契约。

## 根因与问题

1. **[P0] Desktop 本地代理 Broker 剥离 `Connection: Upgrade`，导致明文 HTTP（`ws://`）非回环团队节点无法连接**：
   - `apps/desktop/src/network_proxy/broker.rs` 中 `format_origin_form_request` 和 `format_upstream_http_proxy_request` 无条件移除 `Connection` 头并追加 `Connection: close`。
   - 当托管节点经本地代理连往远端/局域网明文 HTTP IM 服务（如 `http://10.0.2.2:18021`）的 `/im/ws/gateway` 时，Fastify 因缺少 `Connection: Upgrade` 拒绝升级为 WebSocket，最终节点永久离线。
   - 同时，上游 HTTP 代理路径在无 `Content-Length` 且非 chunked 的升级请求下仅单向拷贝响应，未在 `101 Switching Protocols` 后进入 `copy_bidirectional` 双向转发。
2. **[P2] 非升级 HTTP GET 访问 `/im/ws/*` 返回 500 而非 404**：
   - `@fastify/websocket` 对非升级请求执行 `reply.code(404).send()` 返回空体 404，`apps/im-server/src/json-response.ts` 的 `checkErrorResponse` 将其当作非法 JSON 抛出 `TypeError`，被全局错误处理器改写为 HTTP 500。
3. **[P1/P2] `node.agent.role` 迟到回执被拒绝为 400 `unsupported_message_type`**：
   - `apps/im-server/src/node-rpc.ts` 中 `CONSUMED_LATE_REPLIES` 为手工枚举列表，遗漏 `node.agent.role` 等非配置型 RPC 回执；超时或取消后迟到的节点回执落入 `gateway.ts` 默认分支返回 400 `unsupported_message_type`。
4. **[P0] 旧版节点升级后因 `cron_scheduling` 依赖校验失败无法启动**：
   - `feat-908` 将 `cron_scheduling` 依赖工具由旧版 6 工具（含 `schedule_update`/`schedule_delete`/`schedule_run`/`schedule_history`）收敛为 4 工具（`schedule_create`/`schedule_list`/`schedule_view`/`schedule_edit`），但既有 `config.yaml` 与 IM `agent_profiles.tool_allowlist_json` 仍保留旧工具名，导致节点启动时 `apps/node/src/main.ts` 抛出 `Invalid capability dependencies` 退出，IM 侧编辑旧画像亦报 422。
5. **[P1] 旧版 IM 数据库升级后创建助手 500（缺少 `agent_profiles.execution_mode` 列）**：
   - 提交 `f2aaa9cc1` 将 `addColumn("agent_profiles", "execution_mode", "TEXT NOT NULL DEFAULT 'super'")` 插入已发布的迁移版本 `agent-worker-policy-v1` 中；已记录该版本的既有数据库永久跳过该列补齐，在 `POST /im/v1/nodes/<node>/agents` 写入时触发 `no such column: execution_mode`（500）。
   - 同时 `schema.sql` 缺少已通过运行时补列/迁移维护的 `users.email`、`users.email_verified_at` 与 `messages.caller_payload_json` 声明。

## 修复方案

1. **Desktop Proxy Broker 保留 Upgrade 语义并支持双向转发**（`apps/desktop/src/network_proxy/broker.rs`）：
   - 新增 `is_upgrade_request` 与 `format_upgrade_connection_header`，当请求包含非空 `Upgrade` 头（大小写不敏感）时，在 `format_origin_form_request` 中保留升级 `Connection` 头（确保包含 `Upgrade` 且去除 `close`），在 `format_upstream_http_proxy_request` 中输出 `Proxy-Connection: keep-alive` 与升级 `Connection` 头；非升级请求保持 `Connection: close` 不变。
   - 在 `handle_plain_http` 的上游 HTTP/HTTPS 代理分支为升级请求实现 407 鉴权捕获与 `101 Switching Protocols` 后的 `tokio::io::copy_bidirectional` 双向转发（Direct 与 SOCKS5 分支已直接使用 `copy_bidirectional`）。
2. **放行 `/im/ws/*` 空体 404 错误响应**（`apps/im-server/src/json-response.ts`）：
   - 在 `checkErrorResponse` 中对 `route.startsWith('/im/ws/')` 且状态码为 `404`、空响应体直接放行，避免将其包装为 HTTP 500。
3. **自动消费全部非配置型迟到 Node RPC 回执**（`apps/im-server/src/node-rpc.ts`）：
   - 由 `nodeCommands` 派生成员自动构建 `CONSUMED_LATE_REPLIES`（涵盖所有非 inspection、非 `CONFIGURATION_COMMANDS` 的 `responseType`，包含 `node.agent.role` 及其他查询/动作回执），同时严格保留 4 个配置型命令回执（`agent.created`、`agent.config.apply.result`、`agent.config.operation.status.result`、`agent.config`）与未知消息类型的原有拒绝语义。
4. **幂等归一化旧版 `cron_scheduling` 工具白名单**（`packages/product-contracts/src/capabilities.ts`、`packages/product-contracts/src/configuration.ts`、`packages/product-contracts/src/index.ts`、`apps/node/src/configuration.ts`、`apps/im-server/src/control.ts`、`apps/im-server/src/agent-settings.ts`）：
   - 导出 `legacyScheduleTools` 与 `normalizeLegacyScheduleTools`，仅当白名单中出现 `schedule_update`/`schedule_delete`/`schedule_run`/`schedule_history` 时将其幂等替换为 `schedule_view` 与 `schedule_edit` 并去重；不含旧工具名的不完整白名单保持原样并继续被 `validateCapabilities` 拒绝。
   - 在 `effectiveSelectedTools`、`canonicalAgentConfiguration`、`NodeConfiguration.read`、`gatewayCandidate`、`profileResponse` 及 `configurationDisplay` 同步应用，保证节点启动、IM 读/改旧画像与双端配置指纹完全一致。
5. **新增不可变迁移版本补齐 `agent_profiles.execution_mode` 并同步 `schema.sql`**（`apps/im-server/src/db.ts`、`apps/im-server/src/schema.sql`）：
   - 恢复 `agent-worker-policy-v1` 为原始单列迁移，新增不可变迁移 `agent-execution-mode-v1` 幂等补齐 `agent_profiles.execution_mode TEXT NOT NULL DEFAULT 'super'`。
   - 将 `users.email`、`users.email_verified_at` 与 `messages.caller_payload_json` 同步到 `apps/im-server/src/schema.sql`。

## 验证记录

- `pnpm --filter @nano/im-server... build && pnpm --filter @nano/node... build`：通过（0 错误）
- `cargo test --manifest-path apps/desktop/Cargo.toml network_proxy`：12/12 通过（含新增的 `format_origin_form_request` / `format_upstream_http_proxy_request` 升级头单测，以及 Direct 与上游 HTTP 代理 `ws://` 101 升级与双向流集成测试）
- `npx vitest run`（15 个定向核心测试文件，含 `http-error-contract.test.ts`、`node-rpc.test.ts`、`upgrade-migrations.test.ts`、`capabilities.test.ts`、`configuration.test.ts`、`control.test.ts`、`agent-settings.test.ts` 等）：147/147 通过
- `npx vitest run`（28 个契约与库存回归测试文件，含全部 `packages/product-contracts/tests/`、`contract-inventory-*`、`gateway-request-inventory.test.ts`、`runtime-wire-inventory.test.ts`、`auth-email-recovery.test.ts`、`apps/node/tests/migration.test.ts`）：119/119 通过
