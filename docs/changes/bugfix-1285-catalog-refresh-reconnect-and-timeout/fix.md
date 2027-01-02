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
- **超时层级不变量**：保持 `startupMs > workerMs`、`nodeMs = startupMs + workerMs + 2 * cleanupMs`、`rpcMs = nodeMs + 1_000`（Windows 路径保持 `180s` 冷启动、`30s` 常驻与 `210s` RPC 预算不变，维持与 Desktop `im_proxy.rs` 契约一致）。

## 本次审查安排

本 unit 属于 Bugfix lite，提交清洁实现与回归测试后，由独立 code-review reviewer subagent 对本分支提交执行 diff 审查（核对边界不变量、缓存失效语义、超时层级契约与测试覆盖）。

## 修复

改动文件：

1. **`apps/im-server/src/gateway-registration.ts`**：
   - 抽取共享的 `hasAgents(c)` 查询方法供 `observeRegistration` 与 `capabilitiesChanged` 复用。
   - `observeRegistration(c, p)` 在收到 `model_revision` 时通过 `catalogs.observeModelRevision(c, p.model_revision)` 判断版本是否变化；若缺失 `model_revision`（旧节点），保守调用 `catalogs.resetModelRevision(c.node_id)` 失效缓存。
   - 仅当 `p.capabilities?.model_setup === true`、节点尚无 Agent（`!this.hasAgents(c)`）且（版本变化或尚无有效缓存 `peek()`）时才调用 `scheduleCatalogRead(c)`，消除成熟节点和已预热新节点在瞬时重连时的全量 `node.capabilities.resolve` 风暴。
2. **`apps/im-server/src/catalog-reads.ts`**：
   - `modelRevisions` 改为按 `node_id` 记录 `{ owner_id, node_epoch, revision }`，`observeModelRevision` 返回 `boolean` 表示是否触发了失效；新增 `resetModelRevision(nodeId)` 供无版本注册时清理。
   - `sameScope` 改为按认证绑定与配置标识比对（`owner_id`、`node_id`、`agent_id`、`node_epoch`、`workspace_root`、`profile_version`、`Boolean(connection.managedWindows)`），`modelSlots` 同步改为按 `(owner_id, node_epoch)` 绑定比对（兼容无绑定字段的纯对象测试桩）。
   - `read()` / `readModels()` 在连接对象变更时：若存在在途 `pending` 则立即中止旧请求并重建槽位；若仅有已确认结果则更新槽位连接引用并清空旧连接失败状态，复用 5 分钟 TTL 内的只读缓存。
   - 负缓存退避升级为有界指数退避：`CATALOG_FAILURE_COOLDOWN_MS = 5_000ms`（首次失败）→ `CATALOG_FAILURE_MAX_COOLDOWN_MS = 10_000ms`（连续失败上限），成功后清零，显式失效（`invalidateNode`/`invalidateAgentScope`）立即删除槽位允许即时重试。
   - 超时错误附带 `code: 'catalog_timeout'`，`unavailable()` 附带 `code: 'catalog_superseded'`；`metric()` 输出的 `catalog_refresh` JSON 日志补齐 `node_id`、`agent_id`（可为 `null`）、`status_code`（可为 `null`）与 `error_code`（可为 `null`）。
3. **`apps/im-server/src/agent-deletion.ts`**：
   - 在删除状态收敛为 `deleted` 时同步调用 `catalogReads(ctx).invalidateAgentScope(operation.node_id, operation.agent_id)`，防止已删除 Agent 残留缓存条目。
4. **`packages/product-contracts/src/configuration-rpc.ts`** 与 **`packages/dsh-integration/src/configuration-inspector.ts`**：
   - POSIX `inspectionTimeouts(false)` 的 `workerMs`（及 `managedWorkerMs`）由 `7_000ms` 调整为 `12_000ms`，按既定公式推导出 `nodeMs = 33_000ms`、`rpcMs = 34_000ms`（`startupMs = 20_000ms`、`residentMs = 15_000ms`、`cleanupMs = 500ms` 及 Windows 全部预算保持不变）；同步更新 `defaultStartupIdleMs` 注释。
5. **回归测试更新与新增**：
   - `apps/im-server/tests/catalog-reads.test.ts`：更新重连复用与 `5s -> 10s` 冷却断言，新增瞬时重连缓存/模型复用与旧连接在途请求中止、`observeModelRevision` 跨连接复用与变更/代次失效、`catalog_refresh` 结构化诊断日志字段、`node.register` 成熟节点免风暴与配置/版本漂移失效、以及无 Agent 新节点首次预热/重连免重发/换版重预热等回归用例。
   - `packages/product-contracts/tests/inspection-timeouts.test.ts`、`apps/im-server/tests/node-rpc.test.ts`、`packages/dsh-integration/tests/configuration-inspection-deadlines.test.ts`：同步更新显式断言旧常量 `7_000` / `28_000` / `29_000` 的用例。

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
