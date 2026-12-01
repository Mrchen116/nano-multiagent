# feat-845: 节点多 Worker 开放、Agent 引擎与模型配置及动态派发选择 — 技术方案

> 对齐: spec.md v1

## Changelog

## 现状分析

### 涉及范围

- **共享契约与多端生成层**：
  - `packages/product-contracts/src/worker-runtimes.ts`、`desktop-local.ts`、`configuration.ts`、`configuration-rpc.ts`、`runtime-rpc.ts`、`runtime-rpc-work.ts`、`index.ts`、`client-parity.ts`：定义 `WorkerRuntime` 与模型目录契约、Desktop 本机检查/保存/刷新契约、共享的 `normalizeAgentWorkerPolicy()` 与 `canonicalAgentConfiguration()` / `agentConfigurationFingerprint()`、Node↔IM 及 Node↔DSH 分区 RPC 契约。
  - `scripts/generate-client-contracts.ts`：由 `packages/product-contracts` 统一重新生成 `apps/desktop/src/generated_contracts.rs` 与 `src/IM/ios/NanoIM/Client/GeneratedContracts.swift`（禁止手改生成文件）。
- **执行节点层（`apps/node`）**：
  - `apps/node/src/configuration.ts`：当前仅支持单选 `gateway.worker_runtime`（默认 `dsh`），并将同一个 `workerRuntime` 注入到该节点全部 Agent；同时承载节点侧权威配置校验（`ConfigurationOperations.options.resolve`）。
  - `apps/node/src/local-admin.ts`、`apps/node/src/cli.ts`、`apps/node/src/local-bridge.ts`：Desktop 通过 `apps/desktop/src/host_server.rs` 路由 `/desktop/v1/local-node/*` 启动短生命周期 `apps/node local-admin <subcommand>` 子进程，并与常驻节点守护进程通过 `local-bridge.ts` 本地套接字/命名管道通信。
  - `apps/node/src/capabilities.ts`、`capability-requests.ts`、`main.ts`：负责响应 `node.capabilities.resolve` / `agent.capabilities.resolve`、管理多分区运行进程（`ordinary` + 多 `pa/<encoded-key>` 分区）及广播 `node.capabilities.changed`。
- **中心服务层（`apps/im-server`）**：
  - `apps/im-server/src/db.ts`、`schema.sql`、`control.ts`（含独立的 `gatewayKeys`、`gatewayCandidate`、`candidateFingerprint`、`profileResponse`）、`configuration-input.ts`、`control-routes.ts`、`catalog-reads.ts`（5 分钟 TTL 内存缓存 + `inspectionTimeouts(false)` 8s/9s 超时）、`agent-creation.ts`、`personal-agent-creation.ts`、`agent-settings.ts`。
- **DSH 集成与执行层（`packages/dsh-integration`）**：
  - `packages/dsh-integration/src/global-mode.ts`：注册 `delegate_worker` 工具（目前无 `runtime`/`model` 参数）与静态 `nano-global-mode` 提示词。
  - `packages/dsh-integration/src/agent-config.ts`（`mountDelegation`、`restrictSelection`）、`index.ts`（`agent/created` 钩子）、`history.ts`（`overrides` 持久化表，当前仅在 `saved?.baseRevision === desired.revision` 时沿用）、`model-policy.ts`（`syncTree` 与 `modelFallbacks`）、`context-order.ts`。
  - `packages/dsh-integration/src/local-workers/manager.ts`、`drivers.ts`、`inspector.ts`：管理四类一级 Worker 生命周期、持久记录与 `read_worker` 只读观测。
- **客户端界面与 Desktop 宿主层**：
  - Desktop Rust 宿主：`apps/desktop/src/host_server.rs`（现有 `/desktop/v1/local-node/inspect`、`probe-workers`、`config` Axum 路由）、`apps/desktop/src/local_node.rs`、`apps/desktop/src/generated_contracts.rs`。
  - Desktop 本机前端：`src/IM/frontend/src/desktop/desktop-local-computer-card.tsx`。
  - Web / Desktop Agent 设置页：`src/IM/frontend/src/features/settings/agents/agent-create-page.tsx`、`agent-detail-page.tsx`、`im-agent-config-api.ts`、`use-agent-settings-state.ts`。
  - iOS 原生 Agent 设置页：`src/IM/ios/NanoIM/Features/Agents/AgentConfigView.swift`、`AgentModels.swift`、`AgentSettingsRead.swift`、`PersonalAgentManagementView.swift`、`src/IM/ios/NanoIM/Client/GeneratedContracts.swift`。

### 既有约束

- **架构红线（`AGENTS.md` / `SPEC.md`）**：主执行运行时仅由 `packages/dsh-integration` 通过已声明的 DSH 公开 exports 接入，不得 fork/patch DSH 或引入 private import；`apps/node` 仅通过 `@nano/dsh-integration/client` 通信；PA / Channels / IM 不 import DSH。
- **双端 Fingerprint 严格一致**：`packages/product-contracts/src/configuration.ts` 与 `apps/im-server/src/control.ts` 必须对 `worker_policy` 使用完全一致的规范化逻辑，且 `worker_policy === null` 时双端均省略键（沿用 `approval_mode === null` 省略模式），确保存量 Agent 与历史配置操作回执 100% 兼容。
- **Prompt Cache Prefix 稳定**：`delegate_worker` 工具定义与静态 `systemPrompt.section` 位于请求前缀，工具 JSON schema 与静态系统提示词不得随外部 CLI 模型缓存刷新而变化。
- **常规能力读取零阻塞**：`inspectionTimeouts(false)` 固定 `nodeMs = 8_000 / rpcMs = 9_000`，且 `CatalogReads` 有 5 分钟 TTL；常规能力读取不得同步等待外部 CLI 子进程探测。
- **多分区单写者**：`apps/node` 同时承载 `ordinary` 与多个 `pa/*` 分区，`<ownerRoot>/worker-models-cache.json` 必须由 `apps/node` 作为唯一写入 owner，禁止各子分区直接并发写盘。
- **SingleThread 隔离与非破坏性缩减**：`single_thread` 模式无 `delegate_worker` 且禁止非空 `worker_policy`；配置缩减绝不强杀已在运行中的既有 Worker。

### 可复用能力

- **`probeDesktopWorkers()` 与 `worker-executable.ts`（复用并扩展）**：已实现跨 macOS / Windows / Linux 的 `codex` / `claude` / `antigravity` 可执行文件定位与 PATH 解析，作为模型探测前置定位层。
- **`local-bridge.ts`（复用并扩展）**：已提供 `local-admin` 短进程与常驻节点守护进程之间的受控 IPC（如 `active-tasks`），可扩展 `local.workers.refresh` 以共享常驻节点的单飞锁与在线 IM WebSocket。
- **`LocalWorkers`（`manager.ts` + `drivers.ts` + `inspector.ts`，复用并扩展）**：已统一管理四类引擎的 `workerId`、持久化记录与 `read_worker` 观测；Work 视图（`agent-work-delegation.tsx`、`agent-work-panel.tsx`）已支持渲染 `node.runtime` 与 `turn.model_id`。
- **`history.ts` `overrides` + `model-policy.ts` `modelRouteFrozen`（复用并补强）**：复用 `overrides` 持久化 DSH Worker 覆盖路由，并扩展独立于 `baseRevision` 的冻结字段 `pinnedModelRoute` + `modelRouteFrozen: true` + `modelFallbacks: []`。
- **`CatalogReads` + `node.capabilities.changed`（复用并解耦刷新）**：常规读继续复用 5 分钟缓存秒回，显式刷新走独立节点 RPC 并主动 `invalidateNode(nodeId)`。
- **`ModelFallbackField` 渐进披露交互模式（借鉴风格）**：Agent 设置页沿用连续画布 + 默认收起摘要 + 按需展开视觉节奏。

### 相关历史

- `feat-778`、`feat-788`：接入 Codex CLI、Claude Code 与 Antigravity CLI 本地一级 Worker 驱动与节点单选 `gateway.worker_runtime`。
- `feat-797`：打通外部 CLI Worker 权限审批桥接。
- `feat-817`（`Related`）：新增 `read_worker` 统一只读观测、Worker 轮次/Token 汇总与 Global `send_message` 纯对外边界，并将“派发时动态选择运行时与模型”拆出由本 unit 承接。

## 架构总览

改动前，节点层仅支持单选 `gateway.worker_runtime`，全节点所有 Global / PA Agent 共享唯一固定引擎且无法在派发时指定引擎或模型；改动后形成“**节点多选开放与零 Token 模型发现（唯一写者）→ 独立刷新与秒回能力同步 → Agent 渐进披露策略配置（节点权威校验）→ 多分区同步与运行时强校验透传**”四层闭环：

```mermaid
flowchart LR
  subgraph Desktop["Desktop 宿主 (apps/desktop)"]
    HS["host_server.rs<br/>/desktop/v1/local-node/*"]
  end

  subgraph Node["Node 守护进程 (apps/node)"]
    CLI["cli.ts local-admin (短进程)"]
    BR["local-bridge.ts<br/>local.workers.refresh"]
    NC["NodeConfiguration<br/>gateway.worker_runtimes<br/>权威校验 options.resolve"]
    WP["WorkerModelProber<br/>唯一写者 + 单飞锁<br/>worker-models-cache.json"]
    CAP["capabilities.ts<br/>秒回缓存 + 独立 node.workers.refresh"]
    CLI <--> BR
    BR --> WP
    NC --> CAP
    WP --> CAP
  end

  subgraph IM["IM Server (apps/im-server)"]
    CTRL["ConfigOperations<br/>共享规范化/指纹 + 静态校验"]
    CR["CatalogReads (5m 缓存)<br/>+ POST /nodes/:id/workers/refresh"]
  end

  subgraph Clients["客户端 (Web / Desktop / iOS)"]
    DC["Desktop「这台电脑」<br/>多选开放 + 刷新模型"]
    UI["Global / PA Agent 配置页<br/>摘要收起 → 多选/首选 → 单引擎模型"]
  end

  subgraph Partitions["多分区运行时 (ordinary & pa/*)"]
    RPC["runtime-rpc stdio<br/>initialize + catalog.updated<br/>+ models.observed"]
    GM["global-mode.ts<br/>静态 delegate_worker + 动态 runtime-context"]
    POL["WorkerPolicyResolver<br/>交集校验 + 固定 JSON 拒绝"]
    MGR["LocalWorkers Manager<br/>DSH pinnedModelRoute / CLI model"]
    RPC --> GM --> POL --> MGR
    MGR -.观察到新模型.-> RPC
  end

  DC <--> HS --> CLI
  CAP <--> CR
  UI <--> CR
  UI <--> CTRL
  CTRL --> NC
  NC --> RPC
  WP <--> RPC
```

## 关键决策

### 1. 节点开放列表采用 `gateway.worker_runtimes` 多选数组，平滑兼容旧单选 `gateway.worker_runtime`
- **理由**：节点作为第一道多选开关边界，读取时优先用去重后的 `worker_runtimes`，缺省时兼容读取 `worker_runtime ? [worker_runtime] : ['dsh']`，保证存量节点零迁移升级且不静默扩权；保存时同步写 `worker_runtimes`（非空）并将首项同步写回 `worker_runtime` 以兼容旧只读消费方。
- **拒绝备选**：仅靠自动探测默认开放全部已安装 CLI（违背用户确认的节点多选开关要求）。
- **风险**：手改 YAML 写出冲突字段；缓解：明确以 `worker_runtimes` 为主真相源并校验非空与合法性。

### 2. Agent 策略采用 `worker_policy: AgentWorkerPolicy | null`，以 `null` 表示“动态跟随节点默认”，双端共享规范化与节点权威校验
- **理由**：未定制的新建与存量 Agent 存 `null`，自动跟随节点后续新增开放的引擎（默认首选优先 `dsh`，否则取节点开放首项）；显式定制后锁定在显式配置内。将 `normalizeAgentWorkerPolicy()` 沉淀在 `packages/product-contracts/src/configuration.ts`，由 IM `control.ts`（`gatewayKeys` / `candidateFingerprint`）与 Node 共同调用，确保 `worker_policy === null` 时双端均省略键、零破坏存量 fingerprint。IM 侧仅做静态语法/模式校验与在线门禁，依赖节点实时 `worker_runtimes` 与 `llm.providers` 的权威校验统一归 Node 侧 `ConfigurationOperations.options.resolve`。
- **拒绝备选**：在 IM 与 Node 两处各自维护 `worker_policy` 规范化逻辑（极易 1 字节差异导致 `Candidate fingerprint does not match`）；或让 IM 依据 5 分钟缓存做节点实时越权校验（存在竞态）。
- **风险**：节点关闭某引擎导致显式定制 Agent 含失效项；缓解：配置页读取时结合节点在线目录标示 `revoked_runtimes` 并阻断超范围保存，运行时始终按 `node.worker_runtimes ∩ agent.allowed_runtimes` 拦截。

### 3. 显式刷新解耦为独立通道，常规能力读取零阻塞秒回缓存；`apps/node` 为缓存唯一写者并经 `local-bridge` / `runtime-rpc` 扇出多分区
- **理由**：现有 `node.capabilities.resolve` / `agent.capabilities.resolve` 受 `inspectionTimeouts(false)`（8s/9s）与 `CatalogReads` 5 分钟缓存约束，且 Desktop 的 `host_server.rs` 启动的 `local-admin` 短进程不持有在线 IM WebSocket。解耦后：
  - 常规读取（创建页与编辑页加载）**零阻塞秒回**节点当前内存/磁盘缓存（冷启动缺失时后台异步预热并通过 `node.capabilities.changed` 推送）；
  - Desktop 刷新走 `POST /desktop/v1/local-node/refresh-workers` → `cli.ts local-admin refresh-workers` → 节点在线时经 `local-bridge.ts`（`local.workers.refresh`）委托常驻节点单飞探测、写 `<ownerRoot>/worker-models-cache.json`、扇出全部活跃分区并向 IM 广播 `node.capabilities.changed`；节点停机时降级为 `local-admin` 本机直探落盘缓存；
  - Web/iOS 配置页刷新走独立 IM HTTP `POST /im/v1/nodes/:node_id/workers/refresh` → 独立节点 RPC `node.workers.refresh`（独立超时预算 20s，单 CLI 并发超时 ≤ 8s），完成后由 IM 调用 `catalogs.invalidateNode(nodeId)` 并返回最新 `worker_runtimes`；
  - `apps/node` 通过 `initialize` 与 `runtime.workers.catalog.updated` 向 `ordinary` 与全部 `pa/*` 分区下发最新目录；任一分区真实 CLI Worker 握手观察到新模型时，经 `runtime.workers.models.observed` 上报给 `apps/node` 统一合并写盘并扇出其余分区与 IM。
- **拒绝备选**：把 10s CLI 探测塞进 8s/9s 的 `node.capabilities.resolve`（会确定性撞超时把整页配置拖挂为 504）；或让多分区各自直接写 `<ownerRoot>/worker-models-cache.json`（并发写损坏且 PA/ordinary 分裂）。
- **风险**：某外部 CLI 未登录或响应慢；缓解：单引擎 8s 超时并发隔离，失败仅降级该引擎状态（保留上次缓存为 `cached`，无缓存则 `unavailable`），绝不阻塞节点或其他引擎。

### 4. 白名单控费防绕过与探测失败时的显式模型确定口径
- **理由**：封堵控费绕过漏洞并消除探测失败时的二义性：
  - **收紧白名单耦合规则**：当某引擎配置非空 `allowed_models` 白名单时，若 `default_model` 已设置则必须属于 `allowed_models`；若 `default_model` 留空，仅在该引擎当前已知默认模型明确属于 `allowed_models` 时允许保存，否则节点校验拒绝（`invalid_worker_policy`）并要求显式指定属于白名单的 `default_model`（UI 切换为白名单模式或取消勾选引擎默认模型时自动选中白名单首项并提示）。运行时在 `allowed_models` 非空情况下，省略 `model` 派发始终显式透传已校验位于白名单内的有效 `default_model`，绝不放任 CLI 走白名单外默认模型。
  - **显式传入 `model` 的分态校验口径**：
    1. `dsh`：始终严格校验属于节点已注册 `llm.providers`（若配置白名单则同时属于白名单）；
    2. 外部 CLI 配置了非空 `allowed_models` 白名单：严格校验属于白名单（允许含高阶手动输入的模型 ID）；
    3. 外部 CLI `allowed_models === null` 且 `model_probe_status === 'ready'`：严格校验属于已探测模型列表，不命中则返回拒绝清单；
    4. 外部 CLI `allowed_models === null` 且 `model_probe_status === 'cached'`：命中缓存模型列表或已配置 `default_model` 则放行，否则拒绝并提示先刷新或加入白名单；
    5. 外部 CLI `allowed_models === null` 且 `model_probe_status` 为 `'unavailable' | 'unprobed'`（无列表可核验）：透传给目标外部 CLI 自身校验执行（若 CLI 不支持则原样报错，绝不静默换模型）。
- **拒绝备选**：白名单排除引擎默认却仍放行 `default_model: null` 省略透传（会直接击穿白名单运行禁止模型）。

### 5. 静态工具与系统提示词前缀保持不变，动态引擎清单经 `runtime-context` 注入，拒绝统一返回结构化 JSON
- **理由**：`global-mode.ts` 的 `nano-global-mode`（`order: 800`）之后仍有 `801–830` 等静态段与历史消息；若将随模型缓存刷新而变的清单注入 `systemPrompt.section`，每次后台探测刷新都会击穿整个尾部系统提示词与历史 Prompt Cache Prefix。因此静态规则留在 `nano-global-mode`，动态 `worker-runtimes` 目录改为经非前缀动态 `runtime-context` 通道按需提供（带每引擎 12 模型截断与 `available: false` 省略模型列表），并统一拒绝路径返回固定结构化 JSON（不 `throw` 纯文本）。
- **拒绝备选**：把动态模型列表注入 `systemPrompt.section` 或 `delegate_worker` JSON schema `enum`。

### 6. DSH Worker 按次模型覆盖独立于 `baseRevision` 持久冻结，且清空继承的 `modelFallbacks`
- **理由**：现有 `history.ts` 仅在 `saved?.baseRevision === desired.revision` 时复用 `overrides`，且 `model-policy.ts` 会通过 `syncTree` 或 `modelFallbacks` 改写子会话模型。为显式覆盖模型的 DSH 一级 Worker 单独持久化 `pinnedModelRoute: { provider, model, reasoningEffort? }` 并强制 `modelRouteFrozen: true` 与 `modelFallbacks: []`，`history.configuration()` 对带 `pinnedModelRoute` 的 DSH Worker 不因父级 `desired.revision` 变更而丢弃；节点重启恢复时仅校验该模型是否仍存在于节点当前已注册 `providers`，存在则保持原冻结路由，不存在则明确报错。
- **拒绝备选**：依赖现有 `baseRevision` 等值匹配（父 Agent 改任意描述/工具并重启后旧 DSH Worker 会静默丢失模型覆盖）。

## 接口与数据流

### 1. 共享契约（`packages/product-contracts`）

```ts
// packages/product-contracts/src/worker-runtimes.ts
export type WorkerModelProbeStatus = 'ready' | 'cached' | 'unavailable' | 'unprobed';

export interface WorkerModelOption {
  id: string;
  display_name?: string;
  is_default?: boolean;
}

export interface WorkerRuntimeCatalogItem {
  runtime: WorkerRuntime;
  enabled: boolean;
  available: boolean;
  resolved_path: string | null;
  detail: string;
  model_probe_status: WorkerModelProbeStatus;
  default_model: string | null;
  models: WorkerModelOption[];
  checked_at: string | null;
}

export interface WorkerRuntimeModelPolicy {
  default_model?: string | null;
  allowed_models?: string[] | null;
}

export interface AgentWorkerPolicy {
  allowed_runtimes: WorkerRuntime[];
  default_runtime: WorkerRuntime;
  runtime_models?: Partial<Record<WorkerRuntime, WorkerRuntimeModelPolicy>>;
}
```

- `packages/product-contracts/src/configuration.ts` 新增并导出 `normalizeAgentWorkerPolicy(raw: unknown): AgentWorkerPolicy | null`：
  - 去重并按固定 `workerRuntimes` 顺序规范化 `allowed_runtimes`；
  - 裁剪全空（`default_model == null && allowed_models == null`）的 `runtime_models` 条目，对每个非空 `allowed_models` 去重排序；
  - `worker_policy === null` 时 `agentConfigurationFingerprint()` 与 `apps/im-server/src/control.ts:candidateFingerprint()` 均省略该键，保持历史 fingerprint 零变化。
- `packages/product-contracts/src/configuration-rpc.ts`：`parseAgentConfigurationFields` 支持解析和验证 `worker_policy`。
- `scripts/generate-client-contracts.ts`：同步生成 `apps/desktop/src/generated_contracts.rs` 与 `src/IM/ios/NanoIM/Client/GeneratedContracts.swift`。

### 2. Node、Desktop 宿主与多分区运行时协议

1. **节点配置（`apps/node/src/configuration.ts`）**：
   - `gateway.worker_runtimes?: WorkerRuntime[]`（主真相源），兼容旧单选 `gateway.worker_runtime?: WorkerRuntime`。
   - `LocalAgent` 新增 `worker_policy?: AgentWorkerPolicy | null`。
   - 节点侧权威校验 `ConfigurationOperations.options.resolve`：验证 `single_thread` 禁非空 `worker_policy`、`allowed_runtimes ⊆ node.worker_runtimes`、`default_runtime ∈ allowed_runtimes`、`dsh` 模型 ∈ 节点已注册模型，以及收紧白名单时的默认模型一致性（`R1-W1` 规则）。
2. **Desktop 本机管理链路（`apps/desktop/src/host_server.rs` ↔ `apps/node/src/cli.ts` / `local-admin.ts` / `local-bridge.ts`）**：
   - `GET /desktop/v1/local-node/inspect`：响应扩展 `worker_runtimes: WorkerRuntime[]`（保留 `worker_runtime: worker_runtimes[0]`），`workers` 每项扩展 `model_probe_status`、`default_model`、`models`、`checked_at`（秒读缓存，不阻塞）。
   - `PUT /desktop/v1/local-node/config`：接受 `worker_runtimes: WorkerRuntime[]`（兼容旧 `worker_runtime`），空数组返回 `422 invalid_worker_runtime`。
   - **新增 `POST /desktop/v1/local-node/refresh-workers`**（`host_server.rs` 独立 20s 超时）→ `invoke_local_admin("refresh-workers", ...)` → `apps/node/src/cli.ts local-admin refresh-workers`：
     - 常驻节点运行时：经 `apps/node/src/local-bridge.ts` 发送 `local.workers.refresh` 请求，由常驻节点单飞探测各已安装外部 CLI（单引擎 8s 超时并发隔离）、原子写入 `<ownerRoot>/worker-models-cache.json`、经 `runtime.workers.catalog.updated` 扇出所有在线分区并向在线 IM 广播 `node.capabilities.changed`；
     - 常驻节点停机时：`local-admin refresh-workers` 降级本机直探并原子写缓存返回。
3. **Node ↔ 多分区 `dsh-integration` stdio RPC（`packages/product-contracts/src/runtime-rpc.ts`、`apps/node/src/main.ts`、`packages/dsh-integration/src/index.ts`、`agent-config.ts`）**：
   - `initialize` 入参扩展：`workerCatalog: WorkerRuntimeCatalogItem[]`、`registeredDshModels: { name: string; provider: string; model: string; reasoningEffort?: string }[]`。
   - 新增节点 → 分区热更新通知 `runtime.workers.catalog.updated`：携带最新 `workerCatalog` 与 `registeredDshModels`，由 `apps/node/src/main.ts` 广播给 `ordinary` 与全部活跃 `pa/*` 分区。
   - 新增分区 → 节点回传通知 `runtime.workers.models.observed`：当某分区真实外部 CLI Worker 在 `session/new` / `configOptionsUpdated` 等握手观察到新模型列表时上报，由 `apps/node` 合并持久化至 `<ownerRoot>/worker-models-cache.json` 后反向扇出其余分区并广播 `node.capabilities.changed`。
   - `agent-config.ts`：`mountDelegation(scope)` 依据“Agent 有效允许引擎包含任一外部 CLI 且 `toolAllowlist` 含 `computer_use`”挂载 `computer_request_ref`；`restrictSelection(next)` 在根会话繁忙期立即收紧 `config.workerPolicy`，不中止运行中既有 Worker。
4. **IM Server 能力读取、独立刷新与持久化（`apps/im-server/src/`）**：
   - `db.ts` / `schema.sql`：`agent_profiles` 新增可空列 `worker_policy_json TEXT`（默认 `NULL`）。
   - `control.ts` / `configuration-input.ts` / `personal-agent-creation.ts`：共用 `normalizeAgentWorkerPolicy()` 同步 `gatewayKeys`、`candidateFingerprint()`、`parseConfigurationInput()` 与 `profileResponse()`；IM 侧执行静态语法/模式校验 + `requireSettingsNodeOnline` 门禁。
   - `agent-creation.ts`（`node.capabilities.resolve`）与 `control-routes.ts:agentCapabilities()`（`agent.capabilities.resolve`）：均投影 `worker_runtimes`（零阻塞秒回缓存）；`agent-settings.ts` 额外计算只读诊断字段 `revoked_runtimes: WorkerRuntime[]`（显式定制的 `allowed_runtimes` 中当前 `enabled === false` 的项）。
   - **新增 IM HTTP 路由 `POST /im/v1/nodes/:node_id/workers/refresh`**（鉴权校验节点所有权/管理权限，独立超时 20s）→ 调用新增节点 RPC `node.workers.refresh` → 节点完成单飞探测与分区扇出返回最新 `worker_runtimes` → IM 调用 `catalogs.invalidateNode(nodeId)` 失效 5 分钟缓存并返回结果。

### 3. 核心主流程时序图

```mermaid
sequenceDiagram
  autonumber
  participant User as 用户 (Web / Desktop / iOS)
  participant HS as Desktop host_server
  participant IM as IM Server (CatalogReads)
  participant Node as Node 守护进程 (唯一写者)
  participant CLI as 外部 CLI (Codex/Claude/AGY)
  participant Part as DSH 分区 (ordinary / pa/*)

  rect rgb(246, 245, 250)
    Note over User,Part: 1. Desktop 显式刷新与多选保存
    User->>HS: POST /desktop/v1/local-node/refresh-workers
    HS->>Node: local-admin → local-bridge (local.workers.refresh)
    Node->>CLI: 零 Token 并发探测 (单引擎 <= 8s)
    CLI-->>Node: 可用模型 + 默认模型
    Node->>Node: 原子写 worker-models-cache.json
    Node-->>Part: runtime.workers.catalog.updated (扇出所有分区)
    Node-->>IM: node.capabilities.changed (失效 5m 缓存)
    Node-->>HS: 返回最新 worker_runtimes
  end

  rect rgb(245, 250, 247)
    Note over User,Node: 2. Agent 配置页秒开读取、独立刷新与保存
    User->>IM: GET /agents/:id/settings 或 /nodes/:id/capabilities
    IM->>Node: agent/node.capabilities.resolve (零阻塞秒读缓存)
    Node-->>IM: models + worker_runtimes
    IM-->>User: 返回配置摘要、节点目录与 revoked_runtimes
    opt 用户点击「刷新节点引擎与模型」
      User->>IM: POST /im/v1/nodes/:node_id/workers/refresh (20s 超时)
      IM->>Node: node.workers.refresh
      Node-->>IM: 最新 worker_runtimes
      IM->>IM: catalogs.invalidateNode(nodeId)
      IM-->>User: 返回最新目录
    end
    User->>IM: PATCH Agent (worker_policy = null 或显式策略)
    IM->>Node: 节点权威校验 options.resolve + 乐观锁落盘
    Node-->>IM: ACK
  end

  rect rgb(252, 248, 242)
    Note over Part,CLI: 3. Global / PA 动态派发、模型透传与越权拒绝
    Part->>Part: delegate_worker(start, label, message, runtime?, model?)
    Part->>Part: WorkerPolicyResolver 强校验 (交集 × 可用 × 模型规则)
    alt 越权或本机不可用
      Part-->>Part: 固定 JSON { ok: false, code, message, available_workers }
    else 校验通过
      Part->>CLI: 透传目标 model (省略则用默认) 或写 DSH pinnedModelRoute
      CLI-->>Part: session 握手模型 (若有变化 → runtime.workers.models.observed 上报 Node)
      Part-->>Part: { ok: true, worker_id, runtime, model, state }
    end
  end
```

### 4. Agent Context Engineering 设计（模型可见信息与生命周期）

1. **Consumer**：仅 Global / PA 根主 Agent（`origin !== 'subagent'` 且 `mode === 'global'`）。SingleThread 主 Agent、DSH 子代理与外部 CLI Worker 不受影响。
2. **Context Lifecycle（严格保护 Prompt Cache Prefix）**：
   - **静态工具定义（Prefix 不可变）**：`delegate_worker` 参数 schema 固定不变，新增可选 `runtime?: WorkerRuntime`（静态枚举 `['dsh', 'codex', 'claude', 'antigravity']`）与 `model?: string`，绝不随动态模型目录重写工具定义。
   - **静态行为指引（`nano-global-mode`，`order: 800`）**：仅存放不变的行为规范（默认不填 `runtime` 与 `model`；任务契合或用户点名时按需选用；收到拒绝清单后依据清单重选或如实说明），永不插入会随缓存变动的模型名单。
   - **动态引擎与模型目录（非前缀 `runtime-context` 通道）**：仅当有效允许引擎数 ≥ 2 或任意引擎存在非默认模型策略/白名单时，通过位于静态系统提示词和既有历史前缀之后的动态运行上下文注入精简清单（并在目录实际变更或新会话/压缩恢复后更新），**保证后台模型刷新不击穿静态 `systemPrompt + tools` 缓存前缀**。
   - **容量与可用性护栏**：每引擎最多列出前 12 个模型（默认模型与白名单模型优先，超出折叠为 `... (+N more)`）；`available === false` 的引擎**不展开模型清单**，仅标 `unavailable (CLI not found on node)`。
3. **模型可见 Before / After 与具体样例**：
   - **Before**：`delegate_worker` 仅接受 `{ action, label?, message?, worker_id?, computer_request_ref? }`，主 Agent 无多引擎/模型可见信息。
   - **After**：
     - 工具参数描述：
       - `runtime`：`Optional on start only. Omit by default to use this Agent's default worker runtime. Pass another allowed runtime only when the task clearly fits it or the user asks for it.`
       - `model`：`Optional on start only. Omit by default so the chosen worker uses its default model. Specify a model only when the task genuinely requires it or the user explicitly requests one.`
     - 动态 `runtime-context` 注入样例（紧致、低噪）：
       ```text
       Available background worker runtimes (omit runtime & model by default):
       - codex [default]: ready | default=gpt-5.4 | allowed_models=[gpt-5.4, gpt-5.4-mini] (restricted)
       - dsh: ready | default=gpt-6.2-mini (override) | models=[gpt-6.2-sol, gpt-6.2-mini, deepseek-v3.2]
       - claude: unavailable (CLI not found on node)
       ```
     - 固定结构化 JSON 拒绝返回样例（统一走 `output.render`，不 `throw` 非结构化纯文本）：
       ```json
       {
         "ok": false,
         "code": "worker_model_not_allowed",
         "message": "Model \"o3-codex\" is outside the allowed model list for codex.",
         "available_workers": [
           { "runtime": "codex", "is_default": true, "available": true, "default_model": "gpt-5.4", "restricted": true, "models": ["gpt-5.4", "gpt-5.4-mini"] },
           { "runtime": "dsh", "is_default": false, "available": true, "default_model": "gpt-6.2-mini", "restricted": false, "models": ["gpt-6.2-sol", "gpt-6.2-mini", "deepseek-v3.2"] }
         ]
       }
       ```
     - 成功返回：`{ ok: true, worker_id, runtime, model: resolvedModel ?? null, state }`（兼容既有字段 `worker_id`、`runtime`、`state`）。
4. **Interactions**：
   - 与 `computer_use`：`computer_request_ref` 解析出的目标 `runtime === 'dsh'` 时返回固定拒绝 JSON（`code: 'computer_use_requires_cli_worker'` + 当前可用 CLI 列表），不静默切换引擎；
   - 与 `read_worker`：`list` / `summary` 与终局唤醒通知附带该 Worker 的 `model`（可用时）；
   - 与缩减配置：`restrictSelection` 立即约束后续 `start`，运行中旧 Worker 的 `send`/`stop`/`read_worker` 照常放行。
5. **Validation**：
   - 自动化单测验证“后台模型缓存刷新前后，主会话 `systemPrompt + tools` 前缀序列化字节 100% 不变”；
   - 隔离栈真实 LLM 4 场景取证（默认省略 `runtime`/`model`；点名外部引擎且省略 `model`；显式指定允许模型；请求越权/不可用组合后解析结构化拒绝 JSON 正确重选或说明）。

## 五端对齐矩阵

| 平台 | 处置方式 | 变更面与验证投影 |
|---|---|---|
| `Web` | `shared` | `src/IM/frontend` 实现 Global / PA Agent 创建与编辑页的渐进披露后台执行引擎与单引擎模型配置区（含失效/离线/探测未就绪提示与刷新按钮），以及 Desktop「这台电脑」多选开放与模型刷新共享界面；投影到 M1/M2 前端单测与真实 Web 浏览器体验验收 |
| `Desktop (macOS)` | `native-sync` | 主界面复用 WebView 共享页面；`apps/desktop/src/host_server.rs` 与 `generated_contracts.rs`（经 `scripts/generate-client-contracts.ts` 生成）同步 `worker_runtimes` 多选字段、模型探测返回字段及 `POST /desktop/v1/local-node/refresh-workers` 路由；投影到 M1 Cargo/契约测试与 Desktop 构建验证 |
| `Desktop (Windows)` | `native-sync` | 同 macOS 同步 Rust 本地管理路由与契约，并复用 `worker-executable.ts` Windows 路径解析驱动三类 CLI 零 Token 探测与 `local-bridge.ts` 命名管道刷新；投影到 M1 跨平台单测与契约一致性校验 |
| `iOS` | `native-sync` | 原生 SwiftUI 客户端（`GeneratedContracts.swift` 经生成脚本同步、`AgentModels.swift`、`AgentConfigView.swift`、`AgentSettingsRead.swift`、`PersonalAgentManagementView.swift` 复用入口）同步消费节点开放引擎与模型目录，在 Global / PA 创建与编辑页提供渐进披露摘要、多选/首选、单引擎模型设置与刷新按钮（SingleThread 隐藏）；按规范跳过 HTML 原型，投影到 M2 Swift 编译与契约/模型单测验证 |
| `Node (macOS / Windows / Linux)` | `native-sync` | `apps/node` 跨三系统支持 `gateway.worker_runtimes` 多选与旧单选兼容、三类 CLI 零 Token 动态模型探测与 `<ownerRoot>/worker-models-cache.json` 唯一写者持久化缓存、`local.workers.refresh` / `node.workers.refresh` 单飞刷新、`runtime-rpc` 多分区扇出与权威配置校验；投影到 M1 Node 单测、跨平台驱动单测与隔离 E2E 验收 |

## 前端原型

- **要通过原型判断的设计决定**：
  1. Desktop「这台电脑」从单选 `radiogroup` 演进为多选开关 + 模型发现摘要 + 顶部手动刷新 + 至少保留 1 项的内联阻断提示；
  2. Global / PA Agent 配置页如何在**普通用户零负担（默认收起一行摘要）**与**高阶用户细粒度控制（一级展开多选引擎+首选 → 二级单引擎抽屉覆盖默认模型/收紧模型白名单/手动兜底）**之间保持低噪层级；
  3. 三类异常态（节点已关闭某引擎、外部 CLI 模型探测未就绪、节点离线）如何在不破坏表单现场的前提下给出清晰提示与恢复动作。
- **原型入口**：[prototype.html](prototype.html)（iOS 原生界面按规范跳过 HTML 原型，其 SwiftUI 入口与状态直接对齐下表并在 M2 实施）。
- **用户目标与体验方案**：
  - Desktop「这台电脑」将原单选卡片平滑演进为 2 列复选卡片（标题使用通俗表达「开放的后台执行引擎」，避免内部术语），每张卡片同屏呈现安装状态、路径/内置说明、已发现模型数与默认模型，右上角提供「刷新可用模型」，底部明确阻断零勾选保存。
  - Agent 配置页在“基础模型”与“能力与权限”之间插入「后台执行引擎」区（仅 Global / PA 显示，SingleThread 不渲染）：默认以轻量摘要栏呈现首选引擎、跟随/自定义状态与已启用数量；高阶点击「自定义引擎与模型」展开引擎清单（仅列节点开放项及已失效残留项，附「恢复跟随节点默认」），单行内提供勾选、设为首选（仅剩 1 项自动锁定）与「模型设置」二级抽屉；仅在「收紧为指定白名单」时展示底部手动加白名单输入框，避免与默认模型手输框重复。
- **用户需要判断的问题**：收起态是否足够克制、高阶两级展开层级是否清晰、三类异常态（失效/探测未就绪/离线）的阻断与恢复动作是否直观。
- **呈现方式与覆盖范围**：现有页面背景（Crewden Desktop 本机页 + Agent 设置连续画布）+ 本次新增/修改可交互增量 + 顶部独立原型演示控制栏（切换入口与 5 个预设状态）。
- **交互边界**：节点多选/零校验/刷新、Agent 摘要收起与展开、恢复跟随、勾选引擎/切换首选、单引擎默认模型覆盖/白名单收紧/手输加白名单、失效一键清理均可交互；顶部控制栏与灰置的“基础模型 / 能力与权限 / 网络代理”明确标注为仅演示或现有界面背景。

### 现有 UX grounding

| 当前产品入口 | 画面与操作基线 | 沿用或改善的体验及原因 | 本次设计 |
|---|---|---|---|
| Desktop「这台电脑」高级设置（`src/IM/frontend/src/desktop/desktop-local-computer-card.tsx`） | 现有 `.local-panel-box` + 2 列 `.local-worker-options` 单选卡片（`role="radiogroup"`）+ `.desktop-chip` 可用/未安装标签 | 沿用 2 列卡片视觉语言与可用标签，避免用户重新学习；改善单选限制并补充模型发现摘要与手动刷新入口 | 改为 `role="checkbox"` 多选卡片，标题采用「开放的后台执行引擎」，增加模型发现计数/默认模型副文案、右上角「刷新可用模型」与零选择阻断提示 |
| Global / PA Agent 创建与编辑页（`agent-create-page.tsx`、`agent-detail-page.tsx`、`agent-settings.css`） | 连续画布 + 宽屏 2 列 grid（左侧标题 136px + 右侧表单区）+ 类似 `ModelFallbackField` 的默认收起摘要折叠模式 | 沿用连续画布与渐进披露节奏，避免把普通用户的创建/编辑表单拉长成复杂仪表盘；改善多引擎与单引擎模型控制可达性 | 新增「后台执行引擎」区块，默认一行摘要收起，展开后一级控引擎子集与首选，二级抽屉控单引擎默认模型与白名单；SingleThread 隐藏 |
| iOS 原生 Agent 设置页（`AgentConfigView.swift`、`PersonalAgentManagementView.swift`） | SwiftUI 分组 `Form`/`Section` 列表，PA 管理复用 `AgentConfigView(..., personal: true)` | 沿用原生 `NavigationLink` 渐进披露体验，不堆叠多层内嵌表单 | 在 Global / PA 模式下新增「后台执行引擎」行（展示默认首选与启用数），点入二级页面勾选引擎、设首选、刷新目录并进入单引擎模型设置 |

### 原型对齐契约

| 原型区域 / 状态 | 对齐级别 | 产品入口 | 必验 viewport / 状态 | 下游验收投影 |
|---|---|---|---|---|
| Desktop「这台电脑」多选引擎卡片 + 模型摘要 + 刷新 + 零勾选阻断 | `must-match` | Desktop「这台电脑」 | 1280×900；已安装/未安装混合、取消到最后 1 项阻断 | M1 `[reviewer]`、`[worker]` |
| Agent 配置页默认收起摘要（普通用户零负担 + 跟随节点默认标签） | `must-match` | Web/Desktop Agent 创建与编辑页（Global/PA） | 1280×900 & 390×844；默认折叠态 | M2 `[reviewer]`、`[worker]` |
| Agent 配置页一级展开（节点开放子集多选 + 默认首选 + 恢复跟随默认）与二级单引擎模型抽屉（默认覆盖 + 全部/白名单切换 + 手输兜底） | `must-match` | Web/Desktop Agent 创建与编辑页（Global/PA） | 1280×900 & 390×844；展开定制态、单引擎模型抽屉态 | M2 `[reviewer]`、`[worker]` |
| 异常态：节点已关闭某引擎（失效标示 + 禁存 + 一键移除）、外部模型探测未就绪（清晰提示 + 默认不填可用 + 手输不重复）、节点离线（禁存提示） | `must-match` | Web/Desktop Agent 编辑页 | 1280×900；三种异常态逐一验证 | M2 `[reviewer]`、`[worker]` |
| iOS 原生 Global/PA 后台执行引擎入口与二级设置 | `may-adapt` | iOS `AgentConfigView` | 原生 `Section` + `NavigationLink` 适配（遵循 SwiftUI 表单约定） | M2 `[worker]`（编译与契约单测） |
| 顶部演示条与灰置背景区（基础模型、能力与权限、网络代理） | `out-of-scope` | 真实产品保留既有真实组件，无顶部演示条 | N/A | N/A |

### 原型走查

- **实际渲染与走查范围**：使用本机 headless Chromium（Playwright）实际渲染 [prototype.html](prototype.html)，完整走查全部 8 个关键状态与视口：
  - `1280×900`：默认收起态（`01-agent-default-1280.png`）、高阶展开含二级模型抽屉（`02-agent-power-1280.png`）、节点关闭失效态（`03-agent-revoked-1280.png`）、探测未就绪+手输态（`04-agent-probe-missing-1280.png`）、Desktop 节点多选态（`05-node-multi-1280.png`）、Desktop 取消最后 1 项零勾选阻断态（`05b-node-zero-block-1280.png`）、Agent 节点离线态（`06-agent-offline-1280.png`）；
  - `390×844`：最新修订后的高阶展开窄屏挤压态（`07-agent-power-390.png`）。
  - 全部渲染零控制台报错。
- **代表性截图定位（仓外 scratch，不入库）**：`<appDataDir>/brain/10c0869d-7304-404f-af12-22960ba7c6bd/scratch/feat-845-proto/`（上述 8 张 PNG 均为最终修订后实拍）。
- **体验判断与修正**：
  1. 初版「探测未就绪 + 开放全部可用模型」态下，上方默认模型覆盖输入框与下方“手动补充模型标识”输入框语义重叠 → 已修正为仅在「收紧为指定白名单」模式显示底部加入白名单输入框；
  2. 初版未勾选引擎行仍展示“默认沿用引擎默认·开放全部 3 个可用模型” → 已修正为“未启用（已发现 N 个可用模型）”并在最新 `07-agent-power-390.png` 复核确认；
  3. 初版 Desktop 卡片中内置引擎路径文案与区块标题含内部术语“（Worker）” → 已改为通俗表达「开放的后台执行引擎」与「随客户端内置 · 无需额外安装」并在 `05`/`05b` 复核确认；
  4. 补拍并核验了 `05b-node-zero-block-1280.png`（零勾选阻断条清晰）与 `06-agent-offline-1280.png`（顶部离线栏 + 引擎区提示 + 保存禁用清晰）；
  5. `07-agent-power-390.png` 确认 390px 窄屏自动折叠为单列、无水平溢出或控件截断。
- **未验证项**：无（真实产品呈现仍须在 M1 / M2 实施后于真实 Web/Desktop 入口复验）。

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 编组 1：代码正确性与契约一致性 | 共享契约（含双端 fingerprint 一致性与 `generate-client-contracts.ts` 生成）、节点多选/唯一写者缓存/多分区扇出、Desktop `host_server.rs` ↔ `local-bridge.ts`、IM 独立刷新与节点权威校验、DSH `pinnedModelRoute` 跨 revision 保持、iOS 契约同步及 delta-spec 是否准确无回退 | `change-code-review`（M1/M2 收口及最终交付阶段） | 核对最终 diff、`pnpm` 全相关包测试、Rust/Swift 编译与契约测试、以及 `scripts/docs_check.py` / `scripts/check_platform_parity.py` |
| 编组 2：Agent Context 与多引擎动态派发旅程 | 主 Agent 是否默认省略 `runtime` 与 `model`、按任务/点名准确切换引擎与模型、越权/不可用/白名单违规时收到固定 JSON 拒绝清单并正确应对、运行中旧 Worker 不受缩减影响、后台模型缓存刷新前后静态 `systemPrompt + tools` 前缀字节是否 100% 不变 | `agent-context-review` + `product-journey-review`（M1 完成及最终交付阶段） | 复用同一隔离 E2E 栈（`./scripts/e2e-up.sh --profile daily` 扩展多引擎配置与 stub/实测 CLI）+ `LLM_PROXY/logs` 原始请求取证 + 4 场景真实模型行为与前缀缓存验证 |
| 编组 3：Web / Desktop 渐进披露前端体验 | Desktop「这台电脑」多选/刷新/零校验与 Agent 配置页收起摘要、两级展开、三类异常态在桌面宽屏与窄屏下的真实视觉与操作是否兑现原型契约且不干扰普通用户 | `frontend-experience-review`（M2 完成及最终交付阶段） | 在编组 2 同一隔离 Web/Desktop 栈中直接打开真实页面操作并截图（1280px & 390px），核对原型对齐契约中的全部 `must-match` 项 |

## 契约层增量 (delta-spec)

- **gateway (`docs/specs/gateway/`)**：
  - `docs/specs/gateway/global-agent.md` → 增量见 [specs/gateway/global-agent.md](specs/gateway/global-agent.md)
  - `docs/specs/gateway/agent-capabilities.md` → 增量见 [specs/gateway/agent-capabilities.md](specs/gateway/agent-capabilities.md)
  - `docs/specs/gateway/spec.md` → 增量见 [specs/gateway/spec.md](specs/gateway/spec.md)
- **im (`docs/specs/im/`)**：
  - `docs/specs/im/desktop-client.md` → 增量见 [specs/im/desktop-client.md](specs/im/desktop-client.md)
  - `docs/specs/im/agents-nodes.md` → 增量见 [specs/im/agents-nodes.md](specs/im/agents-nodes.md)
  - `docs/specs/im/ios-client.md` → 增量见 [specs/im/ios-client.md](specs/im/ios-client.md)
  - `docs/specs/im/spec.md` → 增量见 [specs/im/spec.md](specs/im/spec.md)

## 风险与回退

- **外部 CLI 探测协议随上游升级漂移**：各 CLI 探测单引擎 ≤ 8s 超时并发隔离、容错解析，失败保留上次缓存标注 `cached` 或标 `unavailable`，绝不阻塞常规“不填模型”派发，且高阶支持手动模型标识兜底。
- **Antigravity 探测起 `session/new` 产生空会话记录**：探测进程使用独立临时工作目录（`mkdtemp`）且读取 `configOptions` 后立即关闭退出，不发 `session/prompt`，不污染用户工作区；真实会话握手同时回写缓存。
- **双端 Fingerprint 漂移风险**：`packages/product-contracts/src/configuration.ts` 与 `apps/im-server/src/control.ts` 共用 `normalizeAgentWorkerPolicy()`，且 `worker_policy === null` 时双端均省略键，由回归测试锁定字节一致。
- **回退方案**：`worker_policy_json` 为可空新增列，`gateway.worker_runtimes` 同步保留兼容 `gateway.worker_runtime`；出现回归可直接回滚 PR，节点与历史 Agent 自动恢复单引擎兼容运行。

## 一次性部署迁移

无。存量单引擎节点配置由节点启动自动向后兼容读取为单元素 `worker_runtimes`；存量 Agent 数据库记录缺省 `worker_policy_json = NULL`，自动保持动态跟随节点语义且不改变既有 fingerprint，无需独立部署迁移脚本或 `deployment-prompt.md`。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 E2E 全栈（`apps/im-server` + `apps/node` + Web 前端） | `./scripts/e2e-down.sh` | `./scripts/e2e-up.sh --profile daily`（按需注入测试用外部 CLI PATH 与多引擎节点配置） | `curl -fsS "$IM_URL/health"` 且检查 `.e2e-daily.json` 中节点在线、`node.capabilities.resolve` 秒回 `worker_runtimes`、`POST /im/v1/nodes/:node_id/workers/refresh` 返回最新探测目录 |

**Review 驱动方式**：
- **M1 验证**：运行 `packages/product-contracts`、`apps/node`、`apps/im-server`、`packages/dsh-integration`、`apps/desktop` 单测与契约一致性测试；在隔离栈验证 Desktop「这台电脑」多选/刷新（`POST /desktop/v1/local-node/refresh-workers` ↔ `local-bridge.ts`）、IM 独立刷新（`POST /im/v1/nodes/:node_id/workers/refresh`），以及 Global / PA 4 场景真实模型派发与前缀缓存稳定性，结合 `LLM_PROXY/logs` 核验。
- **M2 验证**：在隔离栈通过浏览器打开 Web Agent 创建与编辑页（1280×900 与 390×844），验证默认收起、两级展开定制、节点关闭失效、探测未就绪手输与节点离线态，核对 SingleThread 不展示该区；运行前端单测/构建及 iOS Swift 编译与契约测试。

**验收前置**：
- 常规隔离栈与模型凭据复用项目 [固定日常验收模板](../../development/worktree-runtime.md#固定日常验收模板)（检查 `python3 scripts/dev_host.py check` 与 `.e2e-daily.json`）。
- 真实多引擎派发验证：本机需至少可用内置 `dsh` 及 1 个外部 CLI（如 `codex` / `claude`，通过 `which codex claude agy` 核验）；CI 与跨平台自动测试另提供 deterministic stub CLI 覆盖全部 3 类外部 CLI 零 Token 探测、模型透传与不可用故障场景。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| `M1` | 节点多引擎开放、零 Token 模型动态探测与 Global/PA 动态派发闭环 | 无 | `seq-1` | `packages/product-contracts`（含 `configuration.ts`、`configuration-rpc.ts`、`runtime-rpc.ts`、`desktop-local.ts`、`worker-runtimes.ts`）+ `scripts/generate-client-contracts.ts`；`apps/node`（`configuration.ts`、`worker-models.ts`、`local-admin.ts`、`cli.ts`、`local-bridge.ts`、`capabilities.ts`、`capability-requests.ts`、`main.ts`）；`apps/im-server`（`db.ts`、`schema.sql`、`control.ts`、`configuration-input.ts`、`control-routes.ts`、`catalog-reads.ts`、`agent-creation.ts`、`personal-agent-creation.ts`、`agent-settings.ts`）；`packages/dsh-integration`（`global-mode.ts`、`agent-config.ts`、`index.ts`、`history.ts`、`model-policy.ts`、`local-workers/{manager,drivers,inspector}.ts`）；`apps/desktop`（`host_server.rs`、`local_node.rs`、`generated_contracts.rs`）与 `src/IM/frontend/src/desktop/desktop-local-computer-card.tsx` | **`[reviewer]`**：① Desktop「这台电脑」可多选开放多个引擎、展示探测状态与已发现模型摘要、经 `refresh-workers` 手动刷新并阻止保存零引擎，存量单引擎配置平滑兼容；② 升级/刷新后新模型自动呈现（常规能力读取秒回不超时），探测暂不可得时默认不填模型仍可运行；③ Global/PA 常规任务默认不填引擎与模型走首选与默认（收紧白名单时不击穿），点名/契合任务可切换已允许引擎（默认仍不填模型），确需时可指定允许范围内模型（DSH 跨 revision 重启仍保持冻结路由且不 fallback 串味），同一 Agent 可并行派发多引擎并在工作视图与 `read_worker` 辨认引擎与模型；④ 越权、节点关闭或本机不可用时返回固定 JSON 拒绝清单（不静默降级），缩减配置不强杀运行中旧 Worker；⑤ SingleThread 行为无回归。<br>**`[worker]`**：① 全量相关包单测与契约一致性测试通过（覆盖双端 `candidateFingerprint` 一致性与存量兼容、3 类 CLI 零 Token 探测/唯一写者缓存/单飞刷新/多分区扇出、`host_server.rs` ↔ `local-bridge.ts`、DSH `pinnedModelRoute` 跨 revision 保持与 `modelFallbacks: []`、3 类 CLI 模型透传、后台模型缓存刷新前后主会话 `systemPrompt + tools` 前缀字节 100% 不变）；② `apps/desktop` Rust 编译与测试通过；③ 隔离栈真实 LLM 4 场景取证（含 `LLM_PROXY/logs` locator 与脱敏摘要）及 Desktop 节点多选界面实测截图结论记入 `M1` evidence。 |
| `M2` | Global/PA Agent 渐进披露配置页（Web/Desktop/iOS）与全链路验收 | `M1` | `seq-2` | `src/IM/frontend/src/features/settings/agents/`（创建与编辑页渐进披露后台执行引擎与单引擎模型组件、i18n、调用 `POST /im/v1/nodes/:node_id/workers/refresh` 与状态刷新）、`src/IM/ios/NanoIM/`（`GeneratedContracts.swift` 经生成脚本同步、`AgentModels.swift`、`AgentConfigView.swift`、`AgentSettingsRead.swift`、`PersonalAgentManagementView.swift` 联调与 Swift 测试） | **`[reviewer]`**：① 新建 Global/PA Agent 默认以简洁摘要收起，自动继承节点全部已开放引擎（首选优先 DSH 否则首项），节点日后新开引擎时动态跟随；② 高阶展开可缩减子集、指定首选（仅剩 1 项自动首选）、一键恢复跟随默认，单引擎抽屉可覆盖默认模型或收紧白名单（排除引擎默认时引导/要求显式选白名单内默认模型）并支持手动补充模型标识；③ 节点关闭某引擎时明确标示失效并阻止保存超范围配置、提供清理路径；探测未就绪时提示明确且不出现重复输入框；节点离线时明确告知并禁用保存；④ SingleThread 创建与编辑页不展示后台执行引擎区；⑤ Web/Desktop 真实页面在 1280px 与 390px 兑现全部原型 `must-match` 契约。<br>**`[worker]`**：① Web 前端单测与 `npm run build` 通过；② iOS Swift 编译与契约/配置单测通过；③ 真实浏览器 1280px/390px 走查截图对照原型契约的结论与定位记入 `M2` evidence；④ 跨节点开放→Agent 定制→真实派发端到端旅程闭环通过。 |
