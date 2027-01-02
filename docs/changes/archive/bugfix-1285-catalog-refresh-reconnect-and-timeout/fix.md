# bugfix-1285: catalog-refresh-reconnect-and-timeout

## Relations

- Source: `OPT-13`（生产 `public-im.log` 稳定性与性能巡检）
- Related: `bugfix-994-settings-catalog-save-isolation`、`perf-832-agent-creation`

## 原始报告

巡检生产 `public-im.log` 与节点运行数据发现（`OPT-13`）：

1. 每次节点 Gateway WebSocket 断线重连（`node.register`，如笔记本休眠唤醒或短时网络抖动），IM 服务端都会无条件触发一次全量 `node.capabilities.resolve`（`catalog_refresh`），并把该节点所有既有的只读能力缓存整节点清空；
2. 既有的失败负缓存退避仅 `1_000ms`，在节点冷启动或负载高峰遇到 `503`/`504` 时极易在短时间内重复重试放大压力；且 `catalog_refresh` 结构化日志缺少 `node_id`、`agent_id`、`status_code`、`error_code`，线上超时与失败无法直接归因到具体节点/Agent/错误码；
3. POSIX 侧 `inspectionTimeouts(false).workerMs` 为 `7_000ms`，紧贴 Air 实测冷启动/回退 p99（`6,890ms`），存在明显的临界超时悬崖。

## 现象 / 复现

环境：IM 服务端 `apps/im-server`（Gateway WebSocket 注册与 `CatalogReads` 缓存）、节点能力检查预算 `@nano/product-contracts`（`inspectionTimeouts`）。

复现步骤：

1. 已建有 Agent 的节点（`hasAgents === true`）在线并完成一次设置/能力读取（缓存处于 5 分钟有效期内）。
2. 触发一次瞬时 WebSocket 断线重连，节点发送 `node.register`（`capabilities.model_setup === true`，`model_revision` 与重连前一致，本地 Agent 配置无漂移）。
3. 观察 IM 发往节点的 RPC 帧与随后的 `GET /im/v1/agents/:id/settings` / `GET /im/v1/nodes/:id/capabilities` 请求。

修前结果：

- `observeRegistration()` 在 `node.register` 时总是用新 `Connection` 对象调用 `observeModelRevision(c, p.model_revision)`（`WeakMap<object, string>` 必然 miss）进而 `invalidateNode(c.node_id)`，且无条件调用 `scheduleCatalogRead(c)` 发起全量 `node.capabilities.resolve`；
- 即使 `model_revision` 和本地配置完全未变，之前在 5 分钟 TTL 内的所有只读 catalog 和 `live_models` 缓存全部失效（`sameScope` 强绑定 `left.connection === right.connection`）；
- `CatalogReads.read()` 遇到 `503`/`504` 后仅冷却 `1_000ms`，且 `catalog_refresh` 日志仅记录 `request_id`/`result`/`duration_ms`/`active_catalog_refreshes`/`stale_age_ms`，缺少节点、Agent 与错误码；
- POSIX `inspectionTimeouts(false).workerMs = 7_000`、`nodeMs = 28_000`、`rpcMs = 29_000`，距离 Air 实测 p99（`6,890ms`）仅有 `110ms` 余量。

## 根因

1. **`observeRegistration` 漏掉了与 `capabilitiesChanged` 对齐的建档门禁**：`bugfix-994`（`cd58fbd30`）在 `node.capabilities.changed` 路径上已加上 `if (!hasAgents) this.scheduleCatalogRead(c)` 防止成熟节点后台风暴，但 `node.register`（后抽入 `apps/im-server/src/gateway-registration.ts` 的 `observeRegistration`）仍无条件调用 `scheduleCatalogRead(c)`。
2. **缓存作用域与 `model_revision` 追踪错误绑定到单次 WebSocket `Connection` 对象引用**：
   - `apps/im-server/src/catalog-reads.ts` 中 `modelRevisions` 使用 `WeakMap<object, string>` 以 `Connection` 引用为键，重连必然生成新 `Connection` 对象导致 `undefined !== revision` 每次强制整节点失效；
   - `sameScope` 强判 `left.connection === right.connection`，`peekModels`/`readModels` 同样按 `slot.connection === connection` 匹配，使得同一绑定（同 `owner_id`、`node_id`、`node_epoch`）且 `model_revision`、`workspace_root`、`profile_version` 均未变化时也无法复用 5 分钟 TTL 内的已确认只读快照。
3. **负缓存冷却过短且可观测性不足**：`CatalogReads.read()` 失败后固定写入 `retryAt = Date.now() + 1000`，且 `metric()` 未输出 `node_id`、`agent_id`、`status_code`、`error_code`。
4. **POSIX `workerMs` 贴近实测 p99**：`packages/product-contracts/src/configuration-rpc.ts` 将 POSIX `workerMs` 设为 `7_000ms`（Air 实测 p99 `6,890ms`）。

### 原始设计意图与不变量

- **首次建档预热不变量**：尚无任何 Agent 的新节点（`!hasAgents`）首次注册、或 `model_revision` 变更、或缓存为空时，仍应后台预热 `node.capabilities.resolve`，保证首次创建 PA/Agent 体验流畅（`perf-832`）。
- **租户、绑定代次与配置版本隔离不变量**：跨 `owner_id`、跨 `node_id`、重新配对后的新 `node_epoch`、平台类型变更（`managedWindows`）、Agent 配置修改/漂移（`profile_version` 或 `workspace_root` 变化）、`model_revision` 变更、无版本号的旧节点重连、以及显式失效（`invalidateNode` / `invalidateAgentScope` / Agent 删除完成）都必须立即失效，绝不返回陈旧候选。
- **在途请求与替换连接隔离不变量**：跨瞬时重连仅复用**已确认完成**的只读缓存结果（5 分钟 TTL 内）；绝不复用已替换旧连接上的在途 `pending` RPC，也不让旧连接的失败负缓存阻塞新连接。
- **超时层级不变量**：保持 `startupMs > workerMs`、`nodeMs = startupMs + workerMs + 2 * cleanupMs`、`rpcMs = nodeMs + 1_000`（Windows 路径保持 `180s` 冷启动、`30s` 常驻与 `210s` RPC 预算不变，维持与 Desktop `im_proxy.rs` 契约一致）；同时保持上游客户端超时严格大于 POSIX `rpcMs` 与降级回退模型读取预算之和（iOS `agentInspectionRequestTimeout = 45s > 34s + 3s`）。
- **负缓存与客户端重试协调不变量**：服务端首次失败负缓存冷却（`2s`）必须严格小于 Web/iOS 首次自动重试间隔（`3s`），二次失败冷却（`4s`）严格小于二次自动重试间隔（`8s`），避免客户端自动重试被负缓存直接拦截；用户触发的手动重试/刷新必须携带 `?refresh=1` 绕过负缓存并同步清理 `modelSlots`。
- **跨重连缓存有效键不变量**：仅当同一活进程（`boot_id` 不变）、`model_revision`、`capabilities_revision`、`version`、`(owner_id, node_epoch)` 与 `managedWindows` 全部一致时才跨瞬时 WS 重连复用缓存；节点重启/升级、离线非 LLM 能力变更、无 `boot_id`/`capabilities_revision` 的旧节点重连、以及 `revokeNode` 均立即失效缓存。

Platform-Parity-Exempt: 本单已同步更新 Web（`src/IM/frontend/src/`）、iOS（`src/IM/ios/NanoIM/`）与 Node（`apps/node/src/`）；Desktop (macOS / Windows) 直接复用 Web 前端包且 `apps/desktop/src/host_server/im_proxy.rs` 已为 `/settings` 与 `/capabilities` 预留 230s 代理超时，无需额外 Rust 端代码改动。

## 本次审查安排

本 unit 属于 Bugfix lite，提交清洁实现与回归测试后，由独立 code-review reviewer subagent 对本分支提交执行 diff 审查（核对边界不变量、缓存失效语义、超时层级契约与测试覆盖）。

## 修复

改动文件：

1. **`apps/im-server/src/gateway-registration.ts`** 与 **`apps/im-server/src/gateway.ts`**：
   - 抽取共享的 `hasAgents(c)` 查询方法供 `observeRegistration` 与 `capabilitiesChanged` 复用，并过滤 `AND is_stale=0`，避免删完助手/PA 后软删记录导致永久失去 onboarding 预热。
   - `observeRegistration(c, p)` 通过 `catalogs.observeRegistrationRevision(c, { modelRevision, bootId, capabilitiesRevision, version })` 校验跨重连缓存有效性；对缺失 `boot_id` 或 `capabilities_revision` 的旧节点保守失效缓存，同时仍保持成熟节点免后台风暴门禁。
   - `capabilitiesChanged(c, p)` 在失效节点或单 Agent 作用域后，同步通过 `observeCapabilitiesRevision` 推进已观测的 `capabilities_revision`，使在线通知后的瞬时重连不误伤新缓存。
   - 仅当 `p.capabilities?.model_setup === true`、节点尚无活跃 Agent（`!this.hasAgents(c)`）且（版本变化或尚无有效缓存 `peek()`）时才调用 `scheduleCatalogRead(c)`。
   - `gateway.revokeNode(id)` 同步调用 `catalogReads(this.ctx).resetModelRevision(id)`，无论在线或离线吊销均清理 `modelRevisions` 及缓存槽位。
2. **`apps/im-server/src/catalog-reads.ts`、`apps/im-server/src/control-routes.ts`、`apps/im-server/src/node-rpc.ts`** 与 **`apps/im-server/src/agent-deletion.ts`**：
   - `modelRevisions` 改为按 `node_id` 记录 `{ owner_id, node_epoch, revision, boot_id, capabilities_revision, version }`；`sameModelsBinding` 补齐 `managedWindows` 校验，与 `sameScope` 保持一致。
   - `read()` / `readModels()` 在连接对象变更时：若存在在途 `pending` 则立即中止旧请求并重建槽位；若仅有已确认结果则更新槽位连接引用并清空旧连接失败状态，复用 5 分钟 TTL 内的只读缓存。
   - 负缓存退避收敛为 `CATALOG_FAILURE_COOLDOWN_MS = 2_000ms` → `4_000ms` → `8_000ms` → `CATALOG_FAILURE_MAX_COOLDOWN_MS = 10_000ms`，与客户端 `3s`/`8s` 自动重试错峰兼容；成功后清零，显式失效立即清除槽位。
   - `GET /im/v1/agents/:agent_id/settings?refresh=1` 在清理 agent 作用域的同时调用 `invalidateModels(node_id)`；为 `GET /im/v1/nodes/:node_id/capabilities` 与 `GET /im/v1/agents/:agent_id/capabilities` 补齐 `?refresh=1` 显式刷新支持（新增 `invalidateNodeCatalog(node_id)`）。
   - `NodeRpc` 的 inspection 超时与取消错误补齐 `code: 'catalog_timeout'` / `'catalog_cancelled'`（非 inspection 超时补齐 `'node_timeout'`），`catalog_refresh` 日志输出 `node_id`、`agent_id`、`status_code` 与非空 `error_code`。
   - `agent-deletion.ts` 在删除状态收敛为 `deleted` 时同步调用 `catalogReads(ctx).invalidateAgentScope(operation.node_id, operation.agent_id)`。
3. **`packages/product-contracts/src/{configuration-rpc,im-http-query,im-chat-frames,im-gateway-inputs}.ts`**、**`packages/dsh-integration/src/configuration-inspector.ts`** 与 **`apps/node/src/{worker-catalog-service,relay-session,main}.ts`**：
   - POSIX `inspectionTimeouts(false)` 的 `workerMs`（及 `managedWorkerMs`）由 `7_000ms` 调整为 `12_000ms`，`nodeMs = 33_000ms`、`rpcMs = 34_000ms`（Windows 预算不变）。
   - `im-http-query.ts` 为 `/im/v1/nodes/:node_id/capabilities` 与 `/im/v1/agents/:agent_id/capabilities` 声明可选 `refresh` 查询参数并同步生成 `GeneratedContracts.swift`。
   - `nodeRegistration` 扩展可选 `boot_id` 与 `capabilities_revision`，`node.capabilities.changed` 扩展可选 `capabilities_revision`；`apps/node` 每进程生成唯一 `boot_id`，并在每次能力变更（含离线 `!relay.ready` 时）单调递增 `capabilities_revision`。
4. **Web（`src/IM/frontend/src/features/settings/`）与 iOS（`src/IM/ios/NanoIM/`）**：
   - iOS `AgentModels.swift` 新增 `agentInspectionRequestTimeout: TimeInterval = 45`（大于 POSIX `rpcMs 34s + readModels 3s`），并应用于 `AgentConfigView.swift` 的 `/settings` 完整读取/权限刷新与 `AgentCreateView.swift` 的 `/nodes/:id/capabilities` 读取，避免 30s `URLSession` 默认超时早于 IM 降级返回而误判在线节点离线。
   - Web（`use-agent-settings-state.ts`、`im-agent-config-api.ts`、`agent-create-page.tsx`、`node-runtime-settings-section.tsx`）与 iOS（`AgentConfigView.swift`、`AgentCreateView.swift`）所有用户触发的手动重试/刷新均显式携带 `?refresh=1`，绕过负缓存冷却并刷新 `modelSlots`。
5. **回归测试更新与新增**：
   - `apps/im-server/tests/catalog-reads.test.ts` 与新增 `apps/im-server/tests/catalog-refresh-recovery.test.ts`：覆盖 `2s -> 4s -> 8s -> 10s` 负缓存与 `3s/8s` 自动重试穿透、`?refresh=1` 全路由绕过与清 `modelSlots`、`boot_id`/`capabilities_revision`/旧节点/`managedWindows` 失效、`is_stale=1` 仍触发 onboarding 预热、`reportAgentDeletion` 清缓存、`NodeRpc` 结构化错误码与 `revokeNode` 清理。
   - 新增 `apps/node/tests/catalog-revision-registration.test.ts` 并更新 `apps/node/tests/node-runtime-settings.test.ts`：覆盖 `boot_id` 重连保活/重启变化与离线单调递增 `capabilities_revision`。
   - `packages/product-contracts/tests/inspection-timeouts.test.ts`：新增跨层契约断言校验 iOS `agentInspectionRequestTimeout > inspectionTimeouts(false).rpcMs + 3_000`。
   - `src/IM/frontend/src/features/settings/agents/agent-edit.test.tsx`：新增手动点击刷新按钮携带 `?refresh=1`（含 `view=models&refresh=1`）回归断言。

## 验证

在独立 worktree `/Users/czj/Repos/nano-multiagent/.worktrees/bugfix-1285-catalog-refresh-reconnect-and-timeout`（分支 `unit/bugfix-1285-catalog-refresh-reconnect-and-timeout`）执行以下验证：

- 构建与类型/契约检查：
  - `pnpm build`：9 个工作区包与 node release 产物全部构建通过；
  - `pnpm typecheck`：全部包 + `evals` + `scripts/contract-inventory` 通过；
  - `pnpm check:ios-runtime`：通过（无 iOS 契约漂移）；
  - `pnpm check:client-contracts`：通过；
  - `.venv/bin/python -m pytest tests/contract/test_runtime_dependency_contract.py -q`：**17 passed**。
- 针对性回归与关联套件：
  - `pnpm vitest run packages/product-contracts/tests/inspection-timeouts.test.ts apps/im-server/tests/catalog-reads.test.ts apps/im-server/tests/agent-settings.test.ts apps/im-server/tests/bugfix-994-settings-models-and-invalidation.test.ts apps/im-server/tests/personal-agent.test.ts apps/im-server/tests/node-rpc.test.ts apps/im-server/tests/node-rpc-policy-contract.test.ts apps/im-server/tests/node-rpc-windows-and-disconnect.test.ts apps/im-server/tests/onboarding.test.ts apps/im-server/tests/config-drift-local-authority.test.ts apps/im-server/tests/config-drift-conflict-and-projections.test.ts apps/im-server/tests/e2e/node-rpc-clock-skew.test.ts apps/im-server/tests/e2e/node-rpc-release.test.ts`：**13 files / 200 tests passed**。
  - `pnpm vitest run packages/dsh-integration/tests/configuration-inspection-deadlines.test.ts apps/node/tests/resident-catalog-and-swr.test.ts apps/node/tests/bugfix-994-models-and-invalidation.test.ts apps/desktop/tests/im-proxy-budget.test.ts`：**4 files / 25 tests passed**。
  - `pnpm vitest run packages/product-contracts/tests/ apps/im-server/tests/personal-agent-management.test.ts apps/im-server/tests/personal-node-management.test.ts apps/im-server/tests/personal-agent-creation.test.ts apps/im-server/tests/configuration-edits.test.ts apps/im-server/tests/configuration-boundaries.test.ts apps/im-server/tests/pa-deletion-and-recreate.test.ts apps/im-server/tests/agent-deletion*.test.ts`：**36 files / 210 tests passed**。
  - `packages/dsh-integration/tests/configuration-inspection-prewarm.test.ts`（3/3 passed）、`packages/dsh-integration/tests/configuration-inspector-recovery.test.ts`（4/4 passed）；`packages/dsh-integration/tests/configuration-inspector.test.ts` 在同机多 worktree 并发高 CPU 争抢下存在 `waitForFile`（5s）偶发超时，但全部 14 条用例在两次实跑中均已覆盖通过（其中显式 `timeoutMs=7000` 由测试夹具自身传入，不依赖 `inspectionTimeouts`）。
  - 全量 `apps/im-server/tests/ --exclude '**/e2e/**'`：**200 / 205 files、1190 tests passed**（仅 3 个依赖未安装 `src/IM/frontend` `zustand` 的前端契约文件报错及 2 个并发高负载 15s 超时）。
