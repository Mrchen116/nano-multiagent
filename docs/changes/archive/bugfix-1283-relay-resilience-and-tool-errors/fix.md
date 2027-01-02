# bugfix-1283: Relay 韧性、WorkSync 容错与工具错误治理

## Relations

- Related: bugfix-1086-windows-late-config-and-role-read, refactor-1092-node-rpc-policy, bugfix-1217-node-rpc-clock-skew-recovery-and-deleted-agent

## 原始报告

- 来源：线上生产运维巡检与用户反馈归因（对应 `OPT-15` 与 `OPT-10`），汇总以下五类影响日常使用与日志信噪比的根因问题：
  1. **公网 IM 故障期间 `WorkSync` HTML 解析崩溃与轮询风暴（`OPT-15` Part 1）**：Cloudflare 返回 502/522/530 HTML 错误页（`<!doctype html>`）或代理返回 200 非 JSON 页面时，`WorkSync` 未检查状态码与 `content-type` 直接调用 `response.json()` 抛出 `SyntaxError: Unexpected token '<'`；且公网 WS 断连后 `WorkSync` 仍持续轮询 HTTP，导致 `gateway.log` 被上千条相同堆栈刷屏。
  2. **纯文本回复命中 `not-sent` 被误标 `unknown` 及瞬断无宽限窗口（`OPT-15` Part 2）**：PA 私聊纯文本回复在 WS 未就绪时抛出确定性 `RelayDeliveryError('not-sent')`，却因 `hasLocalMedia &&` 限制漏判而落入 `state='unknown'`；瞬断 1–3 秒重连期间 `send_message` 直接失败；断连切换瞬间 `recoverOrdinaryCredentialWakeups` 与 `recoverPublications` 循环继续打请求并刷 `reportError` 堆栈。
  3. **无关联迟到 RPC 回执误报 `400 unsupported_message_type`（`OPT-15` Part 3）**：IM 重启或超时缓存过期后，Node 发回已知的 RPC 回执帧（如 `agent.config`、`agent.config.apply.result`），`gateway.ts` 跌落到 `fail(400, 'unsupported_message_type')`，误导排障并触发堆栈错误日志。
  4. **Air 节点 `web_search` HTTP 502（`OPT-10` Part 1）**：Desktop 托管模式（`CREWDEN_DESKTOP_MANAGED=1`）用 `MINIMAL_LOOPBACK_NO_PROXY` 覆写 `NO_PROXY`，丢弃指向 Tailscale（`100.64.0.0/10`，如 `100.88.34.122`）或私网 RFC1918 的 `SEARXNG_URL` 豁免；同时 `packages/dsh-integration/src/web.ts` 的 `searxng` 适配器仍经 `proxyRouteFor` 走代理，导致私网搜索请求被代理返回 502 且报错缺乏 host/route 诊断上下文。
  5. **`task_graph` 乐观锁冲突信息不足 & `computer_use` 失败展示缺失原因（`OPT-10` Part 2）**：`task_graph` 的 `version_conflict` 错误消息未写明传入的 `base_revision` 与当前 `current_revision`，`pa-task-deletion` 的 `409 task_revision_changed` 缺少结构化 `current_revision`；`computer_use` 失败时 `presentation` 仅输出裸 `desktop list_windows (failed)`，无法直观看到失败原因。

## 现象 / 复现

1. `WorkSync` 向返回 `HTTP 502` + `Content-Type: text/html`（`<!doctype html>...`）或 `HTTP 200` + `Content-Type: text/html` 的服务端请求游标时，原实现抛出 `SyntaxError`，并且公网 WS 进入 `reconnecting` 后 `WorkSync` 仍持续发起 HTTP 请求并重复写入完全相同的错误日志。
2. PA 向主人私聊或受审共享会话发送纯文本消息时，若 `relay.request` 抛出 `RelayDeliveryError(..., 'not-sent')`，原实现仅在 `hasLocalMedia` 为真时结算为 `rejected`，纯文本分支跌落到 `inbox.settlePublication(operationId, 'unknown')`。
3. IM 重启后收到携带未知 `request_id` 的 `agent.config` / `agent.config.apply.result` 帧时，`Gateway.handle` 返回 `400 unsupported_message_type`。
4. 在 `CREWDEN_DESKTOP_MANAGED=1` + `CREWDEN_DESKTOP_PROXY_BROKER_URL` 下配置 `SEARXNG_URL=http://100.88.34.122:8888`，`applyGatewayEnvironment` 将 `NO_PROXY` 重置为 `localhost,127.0.0.1,::1,[::1]`；`searchProviders` 的 `searxng` 适配器对私网/Tailscale 地址仍调用 `proxyRouteFor(url)`。
5. 对 revision 已递增为 2 的任务图以 `base_revision=1` 执行 `apply` / `prepareWaits` / `delete` 或 PA `task.delete`，以及 `computer_use` 返回 `isError: true` 时，报错与 Work 摘要分别缺失修订号对照与失败原因。

## 根因与原始设计意图 / 不变量

- **WorkSync 与 HTTP 入口**：原始设计让 `WorkSync` 独立于聊天 WS 通道并在 `400/409/413` 确定性错误时 `pause`、在网络/5xx/429 时指数退避重试，同时在 `apps/node/src/relay-session.ts` 仅对 LAN 断连暂停 `workAvailable`（保持非 LAN 独立）。根因在于：（a）`work-sync.ts`、`im-http.ts`、`node-updater.ts` 均假设响应体必为 JSON，未先检查 `response.ok` 与 `content-type`；（b）公网 IM 宕机（Cloudflare 5xx）时 WS 与 HTTP 同源不可用，继续轮询只会制造数千条重复错误日志。修复后需保持的不变量：429 `Retry-After` 下限语义、400/403 坏事件隔离与 `redacted()` 恢复、LAN `connecting/registering` 不误触 `lan.disconnect()`、WS 恢复 `ready` 后立即唤醒 `WorkSync`、`revoked` 状态彻底停止并吊销托管通道。
- **Relay 投递语义与瞬断宽限**：`RelayDeliveryError` 明确区分 `not-sent`（帧从未上链，确定未发送）、`rejected`（IM 明确拒收）与 `unknown`（已发出或超时，需对账确认）。`GlobalAgent.send` 与外部通道路径早已将确定性 `not-sent` 结算为 `rejected`，唯独 `PersonalAssistant.send` 的主人私聊与 `pa.action.commit` / `pa.action.prepare` 遗留了 `hasLocalMedia &&` 条件。新增 `WebRelayConnection.waitUntilReady(timeoutMs, signal)` 时需保持不变量：仅等待瞬态重连（`connecting` / `registering` / `reconnecting`），终态（`stopped` / `revoked` / `upgrade_required`）、超时或取消必须立刻以 `not-sent` 拒绝，绝不静默重放不确定帧。
- **NodeRpc 迟到与无关联回执**：`refactor-1092` 确立了配置类命令（`agent.create` / `agent.config.*`）在 `NodeRpc.accept` 中必须按 `(connection, request_id, responseType)` 严格关联，且不得因同 ID 错类型被普通消费集误吞。保持 `NodeRpc.accept` 与 `node-rpc-policy` 契约完全不变，在 `Gateway.handle` 兜底前识别 `rpcReplyTypes.has(type)` 并返回明确的 `400 uncorrelated_rpc_reply`（配合单行结构化诊断日志，避免触发未知协议帧堆栈告警），同时保留真正未知帧的 `400 unsupported_message_type`。
- **SearXNG 代理绕行与 `NO_PROXY`**：Desktop 代理 Broker 接管常规代理键以防止磁盘旧代理配置干扰公网访问，但不应把指向本机/私网/Tailscale（`100.64.0.0/10`）的 `SEARXNG_URL` 导流到公网代理；同时 `searxng` 适配器自身也应针对 loopback / RFC1918 / Tailscale 直连（在 `NODE_USE_ENV_PROXY=1` 启用全局 `EnvHttpProxyAgent` 时使用独立直连 `undici.Agent`），公网搜索后端（Brave / DeepSeek / DuckDuckGo）仍维持原代理路由。
- **工具冲突与隐私边界**：`TaskGraphError('version_conflict', ...)` 需保留 `code` 与 `{ current_revision }` 契约字段；`pa-task-deletion` 的 `409` 需符合 `imHttpErrorDetail` 严格 schema 并保持错误消息包含 `task_revision_changed`；`computerProcess` 的隐私不变量要求 `running` / `completed` 严禁暴露输入参数细节、剪贴板或截图结果，且 `failed` 态只能输出受控安全错误类别白名单（如 `accessibility_permission_required`、`screen_recording_required`、`approval_denied`、`window_not_bound`、`backend_error`），严禁将原始 Playwright/后端/护栏自由文本或 `args.input` 持久化写入 Work 视图。

## 本次审查安排

- 独立只读 Code Reviewer（`change-code-review`）：基于本分支提交完整 diff 审查 5 项根因修复的正确性、不变量保持（`WorkSync` 退避与 403 隔离、`RelayDeliveryError` 三态边界、`NodeRpc` 关联策略、代理绕行边界、`computer_use` 隐私脱敏）与回归测试覆盖度。
- 自动化验证：`pnpm build`、`pnpm typecheck`、全量 `packages/channels/tests` 与 `packages/personal-assistant/tests`、受影响的 `packages/dsh-integration` / `apps/node` / `apps/im-server` vitest 套件及 `tests/contract/test_runtime_dependency_contract.py`。

## 修复

1. **`WorkSync` 与 Node HTTP 非 JSON 容错及断连暂停（`OPT-15` Part 1）**：
   - `packages/personal-assistant/src/work-sync.ts`：`request()` 先检查 `response.ok` 与 `content-type` 再按需解析 JSON（且在流读取阶段保留 `AbortError` / `TimeoutError` 不误报为 `invalid_json`）；非 OK 的 HTML 响应与 200 非 JSON / 损坏 JSON 响应均取消 body 并抛出可重试的 `SyncError('work_sync_http_<status>', ...)`，不再抛出 `SyntaxError`；在 `run()` 中对 60s 窗口内重复的同类可重试故障日志节流并在窗口期满后汇报累计抑制次数（不节流 `pause` 错误与 `WARN work_sync_forbidden_*`），且在 `available()` 已转 `false` 时立即退出避免无效退避等待；新增 `reconnect()` 在 WS 恢复 `ready` 时立刻唤醒退避休眠（同时保持 `signal()` 不绕过 429 `Retry-After`）。
   - `apps/node/src/relay-session.ts`：任意 `state !== 'ready'` 均置 `workAvailable = false` 暂停 `WorkSync`（保留 `lan.disconnect()` 仅在非 `connecting`/`registering` 触发的不变量），WS 恢复 `ready` 后由 `enableWork` 重新置 `true` 并调用 `workSync.reconnect()`。
   - `apps/node/src/im-http.ts`、`apps/node/src/node-updater.ts`：对非 OK 及 200 响应增加显式非 JSON / 无效 JSON 防护，避免 HTML 页触发 `SyntaxError`，并保留流读取阶段的中断 `AbortError` / `TimeoutError`。
2. **纯文本 `not-sent` 准确结算、瞬断宽限窗口与恢复循环降噪（`OPT-15` Part 2）**：
   - `packages/channels/src/index.ts`：为 `WebRelayConnection` 新增 `waitUntilReady(timeoutMs = 3_000, signal?)`，在 `connecting` / `registering` / `reconnecting` 期间短暂等待 `ready`，并在终态（`stopped` / `revoked` / `upgrade_required`）、超时或取消时立即以 `RelayDeliveryError(..., 'not-sent')` 拒绝。
   - `packages/personal-assistant/src/external.ts`、`runtime-assembly.ts`、`global-agent.ts`、`personal-assistant.ts`：透传 `waitUntilReady`；在 `GlobalAgent.send` 对非本地外部渠道（`!knownExternalTarget`）前置 `conversation.query` 之前、以及 `settlePublication(..., 'sending')` 之前均执行 `waitUntilReady(3_000, signal)` + `signal.throwIfAborted()`（不阻塞离线 IM 下的飞书/微信直发，且等待期间取消/禁用直接重抛不落入 `unknown`、不破坏 `cancelled_by_disable`、不误返回 `unknownScreenshotReceipt`）；在 `PersonalAssistant.send` 覆盖远程 `resolve`、`pa.incident.read`、`pa.action.status`、`pendingCard`、`agent.message`、`pa.action.prepare`、`pa.action.review-result`（LLM 审查之后）与 `pa.action.commit` 的 `waitUntilReady` 门控与确定性 `not-sent` 结算；允许 `incident_ref` 在瞬态 `rejected(not_sent)` 后派生新 `${incidentKey}:${randomUUID()}` 补发（同文案与新文案均可），同时保证已送达（`confirmed`）、不确定（`sending`/`unknown`）及永久策略拒绝（`collaboration_scope_restricted`）绝不重复发送；在 `global-agent.ts` 的 `recoverPublications` 循环内检查 `if (!this.options.relay.ready) break` 并抑制断连切换期间预期的 `not-sent` 日志刷屏。
   - `apps/node/src/relay-inbound.ts`：`recoverOrdinaryCredentialWakeups` 在循环与 ack 前检查 `if (!relay.ready) break`，并对断连导致的预期 `RelayDeliveryError('not-sent')` 不调用 `reportError`。
3. **无关联迟到 RPC 回执独立错误码（`OPT-15` Part 3）**：
   - `apps/im-server/src/gateway.ts`：引入 `rpcReplyTypes`，在兜底 `fail(400, 'unsupported_message_type')` 之前拦截未关联的已知 RPC 回执帧，记录经换行与控制字符过滤的单行 `[im-gateway] ... uncorrelated_rpc_reply ...` 诊断并返回 `fail(400, 'uncorrelated_rpc_reply')`；`NodeRpc` 与 `node-rpc-policy` 契约保持不变。
4. **私网 / Tailscale `SEARXNG_URL` 自动绕行代理与错误诊断增强（`OPT-10` Part 1）**：
   - `packages/cli-runtime/src/drivers/private-host.ts`：收敛单一共享 `isDirectPrivateHost`，统一识别 loopback、RFC1918、IPv6 ULA/link-local、Tailscale CGNAT（`100.64.0.0/10`）以及 Node URL 归一化后的十六进制 IPv4 映射 IPv6（如 `[::ffff:6458:227a]`），由 `apps/node` 与 `packages/dsh-integration` 共同复用。
   - `apps/node/src/lifecycle.ts`：`mergeNoProxyWithPrivateSearxng` 为 IPv6 同时补充裸形式与括号形式；`applyGatewayEnvironment` 在 `CREWDEN_DESKTOP_MANAGED=1` 与常规代理模式下均保留既有 `no_proxy`（修复 `NO_PROXY=""` 清空小写 `no_proxy` 的缺陷）并将私网 `SEARXNG_URL` 主机去重追加到 `NO_PROXY` / `no_proxy`。
   - `packages/dsh-integration/src/web.ts`：`searxng` 适配器访问私网/Tailscale 主机时一律通过独立直连 `undici.Agent` 发送（同时绕过 `@deepseek-ai/dsh-http-proxy` 全局 dispatcher 与 `NODE_USE_ENV_PROXY=1`），并基于入参 `env` 准确计算 `route=proxied|direct`；非 OK 响应先取消 body，仅向节点本地 stderr 写入含 `host` 的结构化诊断，面向 LLM 的 `WebError` 仅包含 `provider`、`status` 与 `route`，不暴露宿主机私网 `host:port`。
5. **`task_graph` 冲突修订号明细 & `computer_use` 失败类别白名单（`OPT-10` Part 2）**：
   - `apps/im-server/src/task-graphs.ts`：`prepareWaits` 与 `execute` 的 `version_conflict` 错误消息同时写明 `passed base_revision=...` 与 `current_revision=...`，保留 `{ current_revision }` 结构化详情。
   - `apps/im-server/src/pa-task-deletion.ts`：`409` 冲突改为结构化 `imHttpErrorDetail`：`{ code: 'task_revision_changed', message: 'task_revision_changed (passed base_revision=..., current_revision=...)', current_revision: graph.revision }`。
   - `packages/personal-assistant/src/presentation.ts`：`computerProcess` 在 `failed` 态通过 `computerFailureCategory` 将错误码/错误类别映射为受控安全白名单（如 `accessibility_permission_required`、`screen_recording_required`、`approval_denied`、`window_not_bound`、`action_not_permitted`、`backend_error` 等）展示为 `<surface> <action> (failed: <category>)`，保留 `denied`/`interrupted` 原因码，绝不将 Playwright URL/表单/剪贴板/护栏自由文本或 `args.input` 写入持久化 Work 视图。

## 验证

- 构建与类型检查：
  - `pnpm build`（9/9 workspace packages + node release candidate）：全部通过。
  - `pnpm typecheck`（9/9 workspace packages + `evals` + `scripts/contract-inventory`）：全部通过。
- 回归与影响面 vitest 套件：
  - 首轮全影响面回归（共 **111/111 文件、892/892 用例通过**）：覆盖全量 `packages/channels/tests`、`packages/personal-assistant/tests`、`packages/dsh-integration/tests/{web,tool-presentation}.test.ts`、`apps/node/tests/{relay-session,im-http,lifecycle,node-updater,lan-identity,desktop-local-admin}.test.ts`、`apps/im-server/tests/{gateway-node-stream,node-rpc-policy-contract,node-rpc-windows-and-disconnect,node-connection,gateway-request-inventory,task-collaboration,pa-operations,personal-disclosure,task-proactivity-focus,e2e/usage}.test.ts`。
  - Review 修复补强定向回归（**8/8 文件、173/173 用例通过**）：`packages/personal-assistant/tests/{global-agent,personal-assistant,agent-lifecycle,interactive-replies,external-channel-files,wechat-delivery-and-approvals}.test.ts`、`packages/channels/tests/web-relay.test.ts`、`packages/dsh-integration/tests/web.test.ts`（新增外部通道离线 IM 免等待 `waitUntilReady`、等待期间取消/禁用保留 `cancelled_by_disable` 且不返回 `unknownScreenshotReceipt`、`NODE_USE_ENV_PROXY=1` 下 loopback 与 `100.88.34.122` 绕行代理零命中用例）。
  - Review v2 工程与安全复核修复回归（**19/19 文件、272/272 用例通过**）：覆盖 `packages/personal-assistant/tests/{personal-assistant,global-agent,computer-source,work-sync,agent-lifecycle,external-channel-files,wechat-delivery-and-approvals,interactive-replies}.test.ts`、`packages/channels/tests/web-relay.test.ts`、`packages/dsh-integration/tests/{web,cordis-inspect-and-web,tool-presentation}.test.ts`、`apps/node/tests/{im-http,relay-session,node-updater,lifecycle}.test.ts`、`apps/im-server/tests/{gateway-node-stream,task-collaboration,pa-operations}.test.ts`（新增 `incident_ref` 断连补发与永久拒绝不重发、全量 `!ready` mock 下前置 `conversation.query`/`pa.*` 宽限等待、`dsh-http-proxy` 无 `NODE_USE_ENV_PROXY=1` 绕过与 `NODE_USE_ENV_PROXY=1` 502 `route=proxied`、私网 `host:port` 不透出 `WebError`、`computer_use` 隐私白名单防泄漏、`::ffff:6458:227a` 与 `NO_PROXY=""`、`WorkSync.reconnect()` 与抑制计数、`im-http` `AbortError` 透传、`gateway` `request_id` 换行过滤回归）。
- 架构依赖边界与源码规范检查：
  - `python3 scripts/check_source_size.py`（阻断 0 份）、`GITHUB_BASE_REF=develop pytest tests/contract/test_test_naming_and_size_contract.py tests/contract/test_runtime_dependency_contract.py`（19/19 通过）、`python3 scripts/change_unit_ids.py check && python3 scripts/docs_check.py` 全部通过。
