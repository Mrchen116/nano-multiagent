# feat-850: 节点后台执行引擎与审批模型的远程在线管理及免重启生效 — 技术方案

> 对齐: [spec.md](spec.md)

## Changelog

## 现状分析

### 涉及范围

- **共享契约（`packages/product-contracts`）**：
  - `src/node-rpc.ts` 定义 `node.capabilities.resolve` 返回结构与 `nodeCommands` 节点控制面 RPC 契约。
  - `src/runtime-rpc.ts` 定义 Gateway ↔ DSH 分区 stdio JSON-RPC 方法集合（`RuntimeMethod` / `RuntimeHandlerMap` / `dispatchRuntime`）。
- **节点网关（`apps/node`）**：
  - `src/configuration.ts` 持有 `NodeConfiguration`（单一串行写队列 `this.persistence`）及 `validateNodeSettings` / `persistModels`。
  - `src/capabilities.ts` 将节点配置、模型与 `worker_runtimes` 投影为能力响应。
  - `src/main.ts` 注册远端 RPC `handlers`、维护分区内存中的 `agents[]` / `RuntimePartitions` 投影，并通过 `fanOutWorkerCatalog()` 向活跃运行时分区广播 `runtime.workers.catalog.updated`。
  - `src/local-bridge.ts` 与 `src/local-admin.ts`（`updateLocalNodeConfig`）服务 Desktop 本机电脑卡片的读写与保存。
- **执行集成层（`packages/dsh-integration`）**：
  - `src/index.ts` 与 `src/agent-config.ts`（`ConfigurationScopes`）持有每个活跃分区的 `this.configurations`、实时生效配置、委派工具挂载（`mountDelegation`）及 `runtime.workers.catalog.updated` RPC 处理器。
  - `src/policy/approval.ts`、`src/policy/codex.ts` 与 `src/personal-security.ts` 实时从有效 `AgentConfiguration.approval.reviewer` 读取工具/输入审批模型（缺省时回退至各助手自身模型）。
- **Desktop 宿主（`apps/desktop`）**：
  - `src/host_server.rs`（`handle_local_config`）调用 `local-admin config` 后返回最新本机状态（需透传 `restarted` 字段或保持前端能区分免重启热更新与已重启）。
- **中心 IM 服务（`apps/im-server`）**：
  - `src/control-routes.ts` 提供节点控制面路由（`GET /im/v1/nodes/:node_id/capabilities`、`POST /im/v1/nodes/:node_id/workers/refresh`、`PATCH /im/v1/nodes/:node_id/runtime-settings`）。
  - `src/agent-creation.ts`（`readNodeCreationCapabilities`）白名单投影 `GET /im/v1/nodes/:node_id/capabilities` 响应字段；`src/catalog-reads.ts` 负责能力缓存与失效。
- **Web / Desktop 前端（`src/IM/frontend`）**：
  - `src/features/settings/agents/im-agent-config-api.ts` 负责 `NodeCapabilitiesWire` / `CapabilitySnapshot` 归一化与能力请求。
  - `src/features/settings/nodes/node-details.tsx` 与新增 `node-runtime-settings-section.tsx` 为纯 Web 节点详情抽屉。
  - `src/desktop/desktop-local-computer-card.tsx` 与 `src/desktop/desktop-api.ts`（`saveDesktopLocalNodeConfig`）为 Desktop 本机电脑卡片。
- **iOS 原生端（`src/IM/ios`）**：
  - `NanoIM/Features/Me/SettingsNodesView.swift` 与新增 `NodeRuntimeSettingsView.swift` 为设备详情页。
  - `NanoIM/Features/Agents/AgentModels.swift` 定义 `AgentCapabilities`、`WorkerRuntimeCatalogItem` 及新响应模型；`NanoIM/Client/IMClient.swift` 提供节点能力读取与运行时设置热更新接口。

### 既有约束

- 遵循 [AGENTS.md](../../../AGENTS.md) 架构红线：`apps/im-server` 与客户端不得 import DSH，节点与 DSH 分区仅经既有 `runtime-rpc.ts` 声明的 JSON-RPC stdio 通信。
- 严格遵守节点拥有者权限边界（`requireNode(ctx, nodeId, u.owner_id)`）、升级切换/恢复态拦截（IM 侧 `ctx.updates?.gate(nodeId)` + `settingsConnection`；Node 侧 `updateHolding` / `admitted()`；iOS 侧同步校验 `switching` 与 `relay_gated`），仅在线可管理节点可接受远程修改。
- 不破坏 `feat-845` 已确立的静态系统提示词 / 工具 schema Prompt Cache Prefix 不变性（除非外置 CLI 有无变化导致 `computer_use` 挂载条件改变），也不中断运行中的 Agent 与既有 Worker。
- 代理 `HTTP_PROXY` / 环境变量 `gateway.environment` 与守护进程启停继续保留在本地（`local-admin.ts`），不暴露给远端 HTTP API。

### 可复用能力

- **复用 `NodeConfiguration.persistence` 串行写队列**：新增 `persistRuntimeSettings` 与 `persistModels` / `write` 共用同一写队列，并在 `persistModels` 内保留队列内权威 `this.value.llm.tool_approval_model`，彻底防止 `model-setup` 异步探模期间并发改审批模型被旧对象静默覆盖。
- **复用 `fanOutWorkerCatalog` 与 `node.capabilities.changed`**：`apps/node/src/main.ts` 已具备目录扇出与 IM 缓存失效通道，可直接承接热更新后的目录广播。
- **复用 `GET /im/v1/nodes/:node_id/capabilities` 与 `POST /im/v1/nodes/:node_id/workers/refresh`**：在 `capabilities.ts` → `node-rpc.ts` → `agent-creation.ts` → `im-agent-config-api.ts` 整条既有白名单链路中补齐 `tool_approval_model`，无需另造只读 GET 接口；同时统一 `workers/refresh` 的 `settingsConnection` 与 `ctx.updates?.gate(nodeId)` 守卫。
- **复用 `normalizeNodeWorkerRuntimes`** 与 Web/iOS 已有的 `WorkerRuntimeCatalogItem` 类型和状态渲染逻辑。

### 相关历史

- `feat-845-agent-worker-runtime-selection`（同 PR 前置 unit）完成了节点 `gateway.worker_runtimes` 多选配置、四引擎零 Token 动态模型/推理强度探测、Agent 级 `worker_policy` 与 Desktop 本机卡片多选；本 unit（`feat-850`）承接其节点级远程在线管理与免重启热生效缺口，同时补齐 `tool_approval_model` 远程管理。

## 架构总览

本方案在现有「IM 控制面 ↔ 在线节点 Gateway ↔ 活跃/待启 DSH 运行时分区」链路上新增一条窄而专注的热更新通道，将**节点能力配置（`worker_runtimes` + `tool_approval_model`）**与**本地底层环境配置（`proxy` / `environment` / 进程启停）**解耦：

```mermaid
flowchart LR
  Web["Web 节点详情 / iOS 设备详情"] -->|"PATCH /im/v1/nodes/:id/runtime-settings"| IM["IM Server (owner + gate + online)"]
  Desktop["Desktop 本机卡片"] -->|"仅改引擎/审批且在线"| Bridge["LocalNodeBridge (local.runtime_settings.update)"]
  IM -->|"RPC: node.runtime_settings.update"| Node["Node Gateway (applyNodeRuntimeSettings)"]
  Bridge --> Node
  Node -->|"串行原子落盘 + 刷新内存 agents[]"| Cfg["config.yaml & partition.agents"]
  Node -->|"即时 snapshot 扇出 + 异步单飞探模"| Part["DSH Partitions (workers + scopes + reviewer)"]
  Node -->|"node.capabilities.changed"| IM
```

- **改动前**：`worker_runtimes` 与 `tool_approval_model` 只能通过 Desktop `local-admin` 写盘并重启节点，纯 Web / iOS 节点详情既看不到也改不了，无桌面节点只能 SSH 手改配置。
- **改动后**：Web / iOS 节点详情直接读取节点能力并经 `PATCH /im/v1/nodes/:node_id/runtime-settings` 热更新；Desktop 本机卡片在节点在线且未改代理/环境变量时走同一热更新函数免重启生效。

## 关键决策

1. **新增独立控制面端点 `PATCH /im/v1/nodes/:node_id/runtime-settings` 与节点 RPC `node.runtime_settings.update`，不混入 `PATCH /im/v1/nodes/:node_id/config`**
   - 理由：`PATCH /nodes/:id/config` 只更新 IM 数据库中的 `alias / relay_enabled / reporting_enabled` 并单向推送 `config.sync`，不经节点权威校验；而 `worker_runtimes` 与 `tool_approval_model` 属于节点权威配置，必须经在线节点校验落盘并同步返回生效结果。
2. **复用 `GET /im/v1/nodes/:node_id/capabilities` 完整透传 `tool_approval_model` 与 `worker_runtimes`**
   - 理由：经由 `apps/node/src/capabilities.ts` → `packages/product-contracts/src/node-rpc.ts` → `apps/im-server/src/agent-creation.ts`（`readNodeCreationCapabilities`）→ `src/IM/frontend/src/features/settings/agents/im-agent-config-api.ts`（及 iOS `AgentCapabilities`）打通白名单投影，表单一次请求即可拿到全部只读上下文。
   - 空值文案统一对齐真实运行语义（`approval.ts:255` / `codex.ts:59` / `personal-security.ts:312` / `desktop-local-computer-card.tsx:598`）：**「跟随各助手自身模型（默认）」/「Follow each assistant's own model (default)」**。
3. **节点内串行落盘 + 内存分区投影同步 + 立即返回快照（异步单飞探模），避免 10s RPC 超时假失败**
   - 理由：
     - `NodeConfiguration.persistRuntimeSettings` 与 `persistModels` 共用 `this.persistence` 串行队列；同时 `persistModels` 在写盘前保留队列内权威的 `this.value.llm.tool_approval_model`（有值保留、无值删除），彻底消除 `model-setup.ts` 异步探模期间旧快照静默覆写并发审批模型修改的风险。
     - 落盘成功后，同步重投影 `apps/node/src/main.ts` 内存中的 `agents[]` 及各 `RuntimePartitions` 持有的 `partition.agents[]`，确保懒启动或后续重启的分区（如 PA）永远初始化最新 `workerRuntimes` 与 `approval.reviewer`，绝不回退旧值。
     - 因为 `apps/im-server/src/node-rpc.ts` 对普通命令有 10s 超时而单 CLI 探模超时为 8s，热更新立即以 `await workerModelCatalog.snapshot()` 扇出并返回（毫秒级，零假失败）；若检测到新开放的外部 CLI 处于 `available && model_probe_status === 'unprobed'`，则在后台异步触发单飞 `refreshWorkerCatalogAndBroadcast(true)`（完成后再扇出并广播 `node.capabilities.changed`）。
4. **DSH 分区热更新同时覆盖 `workers`、`this.configurations` 与 `ConfigurationScopes`**
   - 理由：在 `packages/product-contracts/src/runtime-rpc.ts` 注册 `runtime.node.settings.updated`（或 `runtime.approval.reviewer.updated` + 扩展 `runtime.workers.catalog.updated`；为语义清晰，扩展 `runtime.workers.catalog.updated` 附带可选 `workerRuntimes` 并新增 `runtime.approval.reviewer.updated` 均注册在 `runtime-rpc.ts`）。
   - 分区收到 `workerRuntimes` 变更时，更新 `workers.setWorkerCatalog(...)`，并在 `ConfigurationScopes` 中同步更新每个 Agent 的 `workerRuntimes`/`workerRuntime`、对活跃 Global 根重算 `mountDelegation(scope)`（确保全关/新开外部 CLI 时 `computer_request_ref` 能力同步热更新）；收到 `runtime.approval.reviewer.updated` 时，遍历 `this.configurations` 与 `ConfigurationScopes.allConfigurations()`，仅在 `config.approval` 已存在时设置新 `reviewer`（清除时使用 `delete config.approval.reviewer` 而非置 `null`，与 `applyRevisionOnly` 的 `isDeepStrictEqual` 保持精确结构一致）。
5. **Desktop 本机卡片前后端一致分流：未改代理/环境变量且在线时免重启热生效，业务拒绝不回退重启**
   - 理由：
     - 前端 `desktop-local-computer-card.tsx` 独立计算 `envChanged`（比对当前代理/自定义环境变量与加载基线）：当 `running && !envChanged` 时，不拦截 `active_tasks > 0` 也不弹窗确认重启，主按钮文案直接显示「保存设置」（热生效提示）；仅当 `envChanged` 时才走原有「保存并重启生效」与活跃任务重启确认门禁。
     - 后端 `apps/node/src/local-admin.ts`（`updateLocalNodeConfig`）对 `config.value.gateway?.environment`（可能 `undefined`）与 `mergedEnvironment` 做键集合+值语义比对：若 `!envChanged && wasRunning`，调用本机桥接 `local.runtime_settings.update`（桥接端接入 `updateHolding` 守卫，返回 409 `node_updating`）；若桥接返回业务拒绝（`ok: false`，如 `422` / `403` / `409`），**直接向上抛出对应 HTTP 错误，绝不回退写盘重启**；仅当 Unix socket 不可达/超时时回退到本地写盘 + 原有 `active_tasks` 409 门禁与重启逻辑。
     - `apps/desktop/src/host_server.rs`（`handle_local_config`）解析 `local-admin config` 输出的 `restarted` 布尔值，在返回给前端的 `DesktopLocalInspectResponse` 中附带 `restarted?: boolean`（并在 `desktop-api.ts` 声明），前端据此准确显示「已热更新生效（无需重启）」或「已保存并重启节点」。
6. **不单独生成前端 HTML 原型**
   - 理由：本次 UI 为增量挂载在既有 Web `NodeDetails` 抽屉（沿用 `BrowserPairingSection` 样式）和 iOS `SettingsNodeView` 原生表单（沿用 `ModelServicesView` 导航入口与 `AgentWorkerPolicyView` 控件），交互边界明确，直接在真实隔离栈页面完成渲染与交互验收。

## 接口与数据流

### 1. 节点能力读取增量
- `apps/node/src/capabilities.ts`：`projectCapabilities()` 增加 `tool_approval_model: node.llm.tool_approval_model ?? null`。
- `packages/product-contracts/src/node-rpc.ts`：`capabilities` Zod schema 增加 `tool_approval_model: text.nullish()`。
- `apps/im-server/src/agent-creation.ts`：`readNodeCreationCapabilities()` 白名单投影补入 `tool_approval_model: capabilities.tool_approval_model ?? null`。
- `src/IM/frontend/src/features/settings/agents/im-agent-config-api.ts`：`NodeCapabilitiesWire` 与 `CapabilitySnapshot` 补入 `tool_approval_model: string | null`。
- `src/IM/ios/NanoIM/Features/Agents/AgentModels.swift`：`AgentCapabilities` 补入 `var tool_approval_model: String? = nil`。

### 2. 节点运行时设置热更新契约
- **HTTP**：`PATCH /im/v1/nodes/:node_id/runtime-settings`（响应头 `Cache-Control: private, no-store`）
  - 请求体（至少提供一项）：
    ```json
    {
      "worker_runtimes": ["dsh", "codex"],
      "tool_approval_model": "codexOAuth:gpt-6-luna"
    }
    ```
    （`tool_approval_model: null` 表示清除覆盖，跟随各助手自身模型）
  - 鉴权、守卫与状态码映射：
    - 非节点拥有者 → `404/403`（`requireNode`）；
    - 升级切换或恢复拦截态（`ctx.updates?.gate(nodeId)`）→ `409`；
    - 节点离线或无有效控制连接（`!settingsConnection(ctx, nodeId)`）→ `503`；
    - 请求体非法、零引擎、非法引擎名或节点返回 `invalid_worker_runtimes` / `unregistered_approval_model` / `invalid_node_runtime_settings` → `422`；
    - 节点返回 `node_updating` → `409`；其他节点失败 → `502`；RPC 超时 → `504`。
  - 成功响应（`200`）：
    ```json
    {
      "node_id": "node-1",
      "worker_runtimes": [ /* WorkerRuntimeCatalogItem[] */ ],
      "tool_approval_model": "codexOAuth:gpt-6-luna"
    }
    ```
- **顺带收口 `POST /im/v1/nodes/:node_id/workers/refresh`**：同样检查 `ctx.updates?.gate(nodeId)`（409）与 `settingsConnection`（503），与 `runtime-settings` 守卫口径保持一致。
- **Node RPC**（`packages/product-contracts/src/node-rpc.ts`）：`node.runtime_settings.update`（`inspection: false`）
  - 入参：`{ worker_runtimes?: WorkerRuntime[]; tool_approval_model?: string | null }`（至少包含其一）
  - 返回：`{ worker_runtimes: WorkerRuntimeCatalogItem[]; tool_approval_model: string | null } | { error_code: string; message: string }`
- **Local Bridge**（`apps/node/src/local-bridge.ts`）：`local.runtime_settings.update`
  - 校验 `ownerId` 与本机节点匹配，受 `updateHolding` 守卫拦截（返回 `node_updating`），调用与 `node.runtime_settings.update` 相同的 `applyNodeRuntimeSettings()`。
- **DSH Partition RPC**（`packages/product-contracts/src/runtime-rpc.ts`）：
  - `runtime.workers.catalog.updated`：补充可选 `workerRuntimes?: WorkerRuntime[]`，同步更新分区 `workers` 目录、所有配置副本的 `workerRuntimes`/`workerRuntime` 及活跃 Global 根的 `mountDelegation(scope)`。
  - `runtime.approval.reviewer.updated`：入参 `{ reviewer: { provider: string; model: string } | null }`，原地更新 `this.configurations` 与 `ConfigurationScopes.allConfigurations()` 中已启用 `approval` 的 `reviewer`（`null` 时 `delete config.approval.reviewer`）。

### 主流程时序

```mermaid
sequenceDiagram
  participant UI as Web / iOS 节点详情
  participant IM as IM Server
  participant Node as Node Gateway
  participant Part as DSH Partitions

  UI->>IM: PATCH /im/v1/nodes/:id/runtime-settings
  IM->>IM: 校验 owner + updates.gate(409) + settingsConnection(503) + body(422)
  IM->>Node: RPC node.runtime_settings.update
  Node->>Node: persistRuntimeSettings (串行校验 + 原子写 config.yaml)
  Node->>Node: 重投影内存 agents[] 与 partition.agents[]
  Node->>Node: workerModelCatalog.snapshot() (毫秒级)
  Node->>Part: runtime.workers.catalog.updated (+ workerRuntimes)
  opt tool_approval_model 变更
    Node->>Part: runtime.approval.reviewer.updated
  end
  Node->>IM: node.capabilities.changed
  Node-->>IM: { worker_runtimes, tool_approval_model }
  opt 存在新开放且 unprobed 的可用外部 CLI
    Node-->>Node: 异步单飞 refreshWorkerCatalogAndBroadcast(true)
  end
  IM->>IM: catalogs.invalidateNode(node_id)
  IM-->>UI: 200 { node_id, worker_runtimes, tool_approval_model }
```

### Agent Context 影响判断
- 本 unit **不改变**静态系统提示词、`delegate_worker` 参数/文案或动态 `runtime-context` 格式；仅通过既有 `runtime.workers.catalog.updated` 实时同步节点开放引擎集合，并原地更新 `approval.reviewer` 路由。保持 `feat-845` 已验证的 Prompt Cache Prefix 不变性（仅当节点在「全无外部 CLI ↔ 有外部 CLI」之间切换时，由既有 `mountDelegation` 规则更新 `computer_request_ref` 声明）。

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| G1：代码、热更新链路与契约增量审查 | 串行写队列（含 `persistModels` 保留权威 `tool_approval_model`）是否防竞态？内存 `agents[]`/分区投影、DSH `runtime-rpc.ts`/`ConfigurationScopes` 热更新与 Desktop `local-admin`/`host_server.rs` 分流是否无遗漏？delta-spec 是否与实现一致？ | `change-code-review`（Stage 4） | 审查 `feat-850` 完整 diff、单测与集成测试（`product-contracts`、`dsh-integration`、`apps/node`、`apps/im-server`、`apps/desktop`）及 3 份 delta-spec |
| G2：Web / Desktop / iOS 体验与实机验证审查 | Web 节点详情抽屉（1280px/390px）、Desktop 本机热更新分流反馈、iOS 设备详情表单（含 `relay_gated` 与零引擎保护）是否清晰可用、端到端免重启生效？ | `frontend-experience-review` + `product-journey-review`（Stage 4 共享隔离栈） | 复用本 worktree 隔离测试栈（`http://127.0.0.1:53089`）走完「节点详情改引擎 + 改审批模型 → 删原模型成功 → Agent 页实时同步」旅程，并核对前端 Vitest、Desktop Cargo 与 iOS `xcodebuild` 单测 |

## 五端对齐矩阵

| 平台 | 处置方式 | 变更面与验证投影 |
|---|---|---|
| `Web` | `shared` | `src/IM/frontend/src/features/settings/nodes/node-runtime-settings-section.*` 与 `node-details.tsx` 在「设置 → 电脑 → 节点详情抽屉」新增「后台执行引擎与审批模型」在线管理区，支持 4 引擎多选、刷新模型、审批模型切换/清除与免重启热更新；投影到前端 Vitest 与真实浏览器 1280px/390px 验收 |
| `Desktop (macOS)` | `native-sync` | 复用共享 WebView 界面；`apps/desktop/src/host_server.rs` 透传 `restarted` 标志，`desktop-local-computer-card.tsx` 区分仅改引擎/审批模型免重启热生效与改代理/环境变量走重启确认；投影到 Cargo 与 Desktop Vitest |
| `Desktop (Windows)` | `native-sync` | 同 macOS 共享 `apps/desktop/src/host_server.rs`、`apps/node/src/local-admin.ts` 与 `local-bridge.ts` 命名管道热更新路径；投影到跨平台单测与 Windows 构建检查 |
| `iOS` | `native-sync` | `NodeRuntimeSettingsView.swift`、`SettingsNodesView.swift`、`SettingsModels.swift`、`AgentModels.swift` 在「我的电脑 → 设备详情」提供对等的「后台执行引擎与审批模型」二级设置页；投影到 `xcodebuild AgentContractsTests` 验证 |
| `Node (macOS / Windows / Linux)` | `native-sync` | `apps/node` 与 `packages/dsh-integration` 实现 `persistRuntimeSettings` 串行落盘、`persistModels`/`modelRevision` 竞态保护、全分区内存重投影与 `runtime.workers.catalog.updated` / `runtime.approval.reviewer.updated` 免重启热生效；投影到 Node / DSH Vitest 与真机隔离栈验证 |

## 契约层增量 (delta-spec)

- `gateway (agent-capabilities)`: [docs/specs/gateway/agent-capabilities.md](../../../docs/specs/gateway/agent-capabilities.md) — [delta-specs/gateway-agent-capabilities.md](delta-specs/gateway-agent-capabilities.md)（新增 Requirement：在线节点免重启热更新 `worker_runtimes` 与 `tool_approval_model`，`capabilities` 暴露 `tool_approval_model`，保留原有多选与缓存/刷新条款及 Scenario）
- `im (agents-nodes)`: [docs/specs/im/agents-nodes.md](../../../docs/specs/im/agents-nodes.md) — [delta-specs/im-agents-nodes.md](delta-specs/im-agents-nodes.md)（新增 Requirement：Web 节点详情在线管理后台执行引擎与工具审批模型、拥有者/离线/升级保护、Desktop 本机仅改这两项时免重启热生效）
- `im (ios-client)`: [docs/specs/im/ios-client.md](../../../docs/specs/im/ios-client.md) — [delta-specs/im-ios-client.md](delta-specs/im-ios-client.md)（新增 Requirement：iOS 原生设备详情同步支持后台执行引擎与工具审批模型在线管理）
- `im (desktop-client)`: 归并阶段同步微调 [docs/specs/im/desktop-client.md](../../../docs/specs/im/desktop-client.md) L152-155 描述，说明仅改执行引擎或审批模型且节点在线时免重启热生效。

## 风险与回退

- **并发修改竞态**：用户在「模型服务」增删改模型的同时在「节点详情」设置/清除审批模型 → 共用 `NodeConfiguration.persistence` 串行队列且 `persistModels` 保留队列内权威 `this.value.llm.tool_approval_model`，彻底消除覆写与引用竞态。
- **分区懒启动 / 重启回退旧值**：热更新同步重投影内存 `agents[]` 与各 `partition.agents[]`，确保任何懒启动或重启后的分区均以最新 `workerRuntimes` 和 `approval.reviewer` 初始化。
- **Desktop 桥接故障分流**：`updateLocalNodeConfig` 仅在 Unix socket 不可达/超时时回退到本地写盘 + `active_tasks` 409 门禁与重启；业务拒绝（422/403/409）直接透传错误不误重启。
- **回退策略**：新增端点、RPC 与 UI 区块均严格向后兼容旧节点/旧客户端（缺省 `tool_approval_model` 为 `null`），无需数据迁移，可单次 revert。

## Milestones

单 M1 交付（端到端闭环紧密耦合且改动面聚焦，不按层横切）。

| ID | 依赖 | 并行组 | 文件范围 | 退出标准 |
|---|---|---|---|---|
| M1 | — | A | `packages/product-contracts/src/{node-rpc,runtime-rpc}.ts`, `packages/dsh-integration/src/{index,agent-config}.ts`, `apps/node/src/{configuration,capabilities,main,local-bridge,local-admin}.ts`, `apps/desktop/src/host_server.rs`, `apps/im-server/src/{control-routes,agent-creation}.ts`, `src/IM/frontend/src/features/settings/{agents/im-agent-config-api,nodes/node-details,nodes/node-runtime-settings-section,nodes/nodes-page.css}*`, `src/IM/frontend/src/desktop/{desktop-api,desktop-local-computer-card}.*`, `src/IM/ios/NanoIM/{Client/IMClient,Features/Agents/AgentModels,Features/Me/SettingsNodesView,Features/Me/NodeRuntimeSettingsView}.swift`, 对应测试与 specs | **`[reviewer]`** 1) 在隔离测试栈的 Web「设置 → 电脑 → 节点详情抽屉」可查看并多选开关在线节点的 4 个后台执行引擎、触发刷新模型、切换/清除「工具审批模型」（空值文案为「跟随各助手自身模型（默认）」），保存后节点在线不重启且 Agent 设置页立即同步、删旧模型不再被原审批模型阻塞；2) 零引擎与未注册审批模型被明确拦截，离线/升级切换/恢复中/非拥有者禁止修改；3) Desktop 本机仅改引擎或审批模型且在线时免重启生效、不弹活跃任务重启确认，改代理/环境变量仍走重启确认；4) iOS 原生设备详情具备对等入口、校验与交互（含 `relay_gated` 与 `switching` 拦截）。<br>**`[worker]`** 1) 新增/更新 Node（`persistRuntimeSettings`、并发 `persistModels` 保护、内存 `agents[]` 重投影、热更新 RPC、`local-admin` 分流与业务错误透传）、DSH（`runtime.workers.catalog.updated` + `runtime.approval.reviewer.updated` + `ConfigurationScopes`）、Desktop Rust（`host_server.rs` `restarted` 透传）、IM Server（`PATCH /im/v1/nodes/:node_id/runtime-settings` 鉴权/升级门禁/离线/校验与 `readNodeCreationCapabilities`）、Web/Desktop Vitest 及 iOS `AgentContractsTests` 测试全部通过且新增测试文件 ≤ 400 行；2) 全量 `pnpm build` / `typecheck` / `pytest` / `ruff` / `docs-check` / `check_platform_parity` / `cargo test` / `xcodebuild` 通过。 |
