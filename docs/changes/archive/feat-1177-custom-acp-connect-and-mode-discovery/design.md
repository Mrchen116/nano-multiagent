# feat-1177: 自定义 ACP 引擎先连后配、能力回执、模式选择与热更新闭环 — 技术方案

> 对齐: spec.md v2

## Changelog

## 现状分析

### 涉及范围

- **共享契约与代码生成**：
  - `packages/product-contracts/src/worker-runtimes.ts`：`CustomAcpModeOption`、`CustomAcpWorkerMetadata`（新增可选 `available_modes` / `default_mode`）、`CustomAcpWorkerUpsertInput`（新增可选 `skip_probe` / `draft_probe_outcome` / `draft_probe_detail`）、`CustomAcpWorkerProbeInput` / `CustomAcpWorkerProbeResult`、`normalizeCustomAcpWorkerProbe`、`normalizeCustomAcpWorkerUpsert` 与纯函数 `acpLaunchSignature`（供多端共享启动配置指纹比对，无 Node 专属依赖）。
  - `packages/product-contracts/src/node-rpc.ts`、`im-http-routes.ts`、`im-control-http.ts`：新增 `node.acp_workers.probe` 与 `POST /im/v1/nodes/:node_id/acp-workers/probe`。
  - `packages/product-contracts/src/desktop-local-wire.ts`、`desktop-http.ts`：新增 `localAdminCommands['acp-worker-probe']`、`nodeAdminBridgeRequests.probeAcpWorker`、`desktopHttpRoutes.localProbeAcpWorker`。
  - 生成脚本与产物：`scripts/generate-desktop-http.ts`（在 `handlers` 登记 `localProbeAcpWorker`）、`scripts/generate-client-contracts.ts`，重新生成 `apps/desktop/src/generated_desktop_http.rs`、`apps/desktop/src/generated_desktop_local.rs`、`src/IM/ios/NanoIM/Client/GeneratedContracts.swift`、`src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`。
- **Node 节点层（`apps/node/src/`）**：
  - `worker-models.ts`：`extractAcpV1ModelsAndModes`（提取 `id`/`name`/`description` 与 `default_mode`）、`probeAcpV1Models`、`CachedWorkerModelEntry`、`readWorkerModelsCache`、`buildWorkerRuntimeCatalog`、`WorkerModelCatalogManager`（`refresh()`、`observe()` 保留 `available_modes`/`default_mode`、新增 `recordDraftProbe()` 与无副作用 `probeAcpWorkerDraft()`）。
  - `worker-catalog-service.ts`、`runtime-hosts.ts`、`node-command-handlers.ts`、`local-bridge.ts`、`local-node-service.ts`：在线节点探活与 `skip_probe` 透传、分区扇出代际追踪与 `onReady` 补发/重试同步。
  - `local-admin.ts`、`local-admin-cli.ts`：新增 `probeLocalNodeAcpWorker`；将 `requestBridgeUpsertAcpWorker` / `requestBridgeProbeAcpWorker` 超时预算提升至 `40_000ms` 并区分 `unreachable` 与 `timeout`，节点在线时严禁静默回退写盘。
- **执行运行时层（热更新闭环）**：
  - `packages/cli-runtime/src/runtime/cli-main-runtime.ts`：`setAcpWorkers()` 对比 `LiveSessionSlot.acpLaunchSignature`——空闲热会话即时 `detachDriver` 并转为 `hibernated`，运行中会话标记 `ledger.setConfigDirty(sessionId, true)` 于本轮结束后释放，同时同步至 `slot.workers`。
  - `packages/cli-runtime/src/runtime/cli-workers.ts`：`LocalCliWorkers` 记录活跃自定义 ACP Worker 的 `acpLaunchSignature` 并新增 `syncAcpLaunches()`，空闲立即关闭以便下回合重建，运行中打 `configDirty` 标记于 `finish()` 后释放。
  - `packages/dsh-integration/src/local-workers/manager.ts`：`LocalWorkers` 在 `Active` 记录 `acpSignature` 与 `configDirty`，`setWorkerCatalog()` 与 `activate()` 对比最新 `acpWorkers`——空闲即时关闭重建，运行中不强杀并在本轮结束后释放。
- **IM 服务端与 PA（`apps/im-server/src/` & `packages/personal-assistant/`）**：
  - `apps/im-server/src/node-control-helpers.ts`、`control-routes.ts`、`node-rpc-policy.ts`：归一化透传 `acp.available_modes` / `acp.default_mode`；新增 `probeNodeAcpWorker` 与 `POST /im/v1/nodes/:node_id/acp-workers/probe`（复用 `cliProbe` 预算）。
  - `apps/im-server/src/personal-node-management.ts`：在 `upsert_acp_worker` 显式拒绝 `skip_probe` / `draft_probe_outcome` / `draft_probe_detail`，防止 PA 绕过实时探活。
  - `packages/personal-assistant/assets/personal-skills/nano-node-management/SKILL.md`：同步说明 `get` / `upsert_acp_worker` 返回的 `acp.available_modes` / `acp.default_mode` 供 PA 选择合法模式。
- **Desktop 原生宿主（`apps/desktop/src/`）**：
  - `host_server/node_admin.rs`、`host_server.rs`、`local_node.rs`、`generated_desktop_http.rs`、`generated_desktop_local.rs`：新增 `handle_local_probe_acp_worker`，并为 `AcpWorkerProbe` / `AcpWorkerUpsert` 保证宿主命令超时预算（`>= 48s`）覆盖 40s 本地桥接超时。
- **Web / Desktop 共享前端（`src/IM/frontend/src/`）**：
  - `features/settings/nodes/custom-acp-worker-modal.tsx` 与 `custom-acp-worker-modal.css`：新建两阶段弹窗、编辑态单页表单 + 富下拉、探活取消/代次守卫、保存失败留窗。
  - `features/settings/nodes/node-runtime-settings-section.tsx`、`desktop/desktop-local-computer-card.tsx`、`features/onboarding/onboarding-page.tsx`：统一接入 `onProbe`、`onSubmit` 返回 `WorkerRuntimeCatalogItem` 留窗契约与列表行模式标签。
  - `features/settings/agents/im-agent-config-api.ts`、`desktop/desktop-api.ts`：新增前端探活 API 调用。
- **测试固件**：
  - `packages/dsh-integration/tests/fixtures/fake-acp-v1-worker.mjs`：扩展可选 `--modes-json`（支持自定义 `id`/`name`/`description` 与 `currentModeId`）用于隔离栈与单测实测。

### 既有约束

- **密钥隔离与零明文回显**：自定义 ACP 环境变量明文仅存在节点本地 `acp-worker-secrets.json`（`0600`），受 Layer 1 文件/附件路径守卫保护，绝不经 IM 或前端回显；所有探活/草稿错误详情须经 `SecretRedactionRegistry` / `scrubProbeText` 精确脱敏，私有 `PATH` 沿用 `probeDesktopWorkers` 掩码语义不泄露目录路径。
- **零 `shell: true` 与跨平台子进程清理**：探活与热更新重建沿用 `spawnWindowsSafe` + `terminateRuntimeTree` / `stopProbe`，兼容 macOS / Linux / Windows。
- **未就绪不得冒充可用**：`skip_probe: true` 草稿保存必须由节点强制 `enable: false` 并写入非就绪 `probe_outcome`，绝不标记为 `available: true` 或 `ready_for_main: true`。
- **不强杀在途任务**：修改自定义 ACP 配置触发运行态热更新时，严禁强杀正在运行中的主 Agent 轮次或后台 Worker；仅空闲态立即释放、忙轮次标记脏状态待本轮完成后释放。
- **Desktop 局部同步与在线一致性**：Desktop 本机卡片仅局部更新引擎列表而不覆盖未保存的代理或全局环境变量草稿；且当本机节点在线（`live === true`）时严禁静默回退只写盘。

### 可复用能力

- **`probeAcpV1Models` 与 `extractAcpV1ModelsAndModes`**（`apps/node/src/worker-models.ts`）：**改并复用**。补充 `name`/`description`/`default_mode` 提取，并在 `ready`、`no_models` 与模式非法 `handshake_failed` 三分支统一返回。
- **`CliMainRuntime` 现有 `ledger.setConfigDirty(sessionId, true)` 机制**（`packages/cli-runtime/src/runtime/cli-main-runtime.ts:1851-1855`）：**直接复用**。已在轮次结束收尾时自动 `detachDriver`，本 unit 在 `setAcpWorkers()` 对忙会话直接打标即可实现温和切换。
- **`node-rpc-policy.ts` 的 `cliProbe` 预算与契约生成脚本**：**直接复用** `scripts/generate-client-contracts.ts` 与 `scripts/generate-desktop-http.ts`。
- **`CustomAcpWorkerModal` 三入口共享架构**：**改并复用**，统一接口即三端同步生效。

### 相关历史

- `docs/changes/archive/feat-927-acp-worker-runtimes/`：引入本地自定义 ACP v1 引擎链路，当时 `mode` 为自由文本、未缓存 `availableModes`，且未实现运行时配置签名热失效。
- `docs/changes/archive/bugfix-933-acp-onboarding-recovery/` 与 `bugfix-972-acp-work-recovery/`：固化了 30s ACP 探活预算与 `no_models` 就绪判定。
- `docs/changes/archive/feat-995-pa-settings-management/`：抽离了 `apps/im-server/src/node-control-helpers.ts` 并引入 PA `node_management`（对应 `packages/personal-assistant/assets/personal-skills/nano-node-management/SKILL.md`）。

## 架构总览

```mermaid
flowchart LR
  subgraph UI["Web / Desktop / Onboarding 共享弹窗"]
    S1["新建阶段1: 连接引擎"]
    S2["新建阶段2: 能力回执与模式卡片"]
    ED["编辑态: 单页表单 + 模式富下拉"]
    S1 -- "POST .../acp-workers/probe" --> S2
  end

  subgraph Edge["控制面入口"]
    IM["IM Server\nprobe / upsert\n(PA 禁止 skip_probe)"]
    DT["Desktop Host (Rust)\n>=48s 超时预算\nlocal-admin (40s 桥接，在线不回退)"]
  end

  subgraph Node["执行节点 (apps/node)"]
    Probe["probeAcpWorkerDraft\n内存合并既有密文 env，不写盘"]
    Upsert["applyNodeAcpWorkerUpsert\n落盘 + 缓存(含 available_modes)\n或 skip_probe 非就绪草稿"]
    FanOut["fanOutWorkerCatalog\n代际追踪 + onReady 补发/重试"]
  end

  subgraph Runtime["运行态热更新闭环"]
    CliMain["CliMainRuntime\n空闲 detach / 忙标 configDirty"]
    CliW["LocalCliWorkers\n空闲 close / 忙标 configDirty"]
    DshW["DSH LocalWorkers\n空闲 close / 忙标 configDirty"]
  end

  S1 & ED --> IM & DT
  IM & DT --> Probe & Upsert
  Upsert --> FanOut
  FanOut --> CliMain & CliW & DshW
```

**Before / After 对比**：
- **Before**：(1) 新建首屏裸露自由文本 Mode，探活丢弃 `availableModes`，保存失败直接关窗；(2) Desktop 桥接 18s < 30s 超时且在线静默回退写盘，导致运行中守护进程永远停在旧配置；(3) `CliMainRuntime` / `LocalCliWorkers` / DSH `LocalWorkers` 从不检查活跃进程的 ACP 启动配置指纹，且 `fanOutWorkerCatalog` 静默跳过未就绪分区，修改后必须重启应用。
- **After**：(1) 新建两阶段（先只读探测，后按真实上报的 `available_modes` 选择启用），编辑态单页表单 + 富下拉，失败留窗并支持未登录/超时安全暂存；(2) `available_modes` / `default_mode` 完整持久化且 `observe()` 不抹除；(3) Desktop 在线桥接预算对齐且禁止静默写盘回退，全运行时按 `acpLaunchSignature` 温和热更新（空闲立即释放、忙轮次结束后重建）并补齐分区 `onReady` 补发。

## 关键决策

### 1. 将 `available_modes` 与 `default_mode` 挂载在 `item.acp` 下，并在 `ready` / `no_models` / 模式非法 `handshake_failed` 三分支持久化且在 `observe()` 中保留

- **理由**：运行模式属于自定义 ACP 专属元数据，挂在 `item.acp`（`CustomAcpWorkerMetadata`）下不污染内置引擎，向前兼容 iOS 与存量节点；同时在 `WorkerModelCatalogManager.observe()` 重写缓存条目时，若 `config_fingerprint` 未变则自动保留已缓存的 `available_modes` 与 `default_mode`，防止首次真实派工后模式列表被擦除。
- **拒绝备选**：放在顶层 `WorkerRuntimeCatalogItem` 或仅在 `ready` 分支保存。
- **风险**：单引擎模式列表做有界裁剪（最多 32 条、每条 `description` ≤ 240 字符），避免大体积或恶意第三方 ACP 响应膨胀目录与 PA 上下文。

### 2. 新增独立只读 Dry-run 探活链路，并与 Desktop 在线桥接超时（40s / 宿主 ≥48s）对齐且禁止在线静默回退写盘

- **理由**：新建阶段先连后配、编辑态修改命令/参数/环境可原地验证（节点内存合并既有密文 env），不写脏配置；同时根治 `local-admin.ts` 既有 18s 桥接超时小于 30s 探活、超时误判为停机并静默直写磁盘导致守护进程内存陈旧的隐患。
- **拒绝备选**：沿用 18s 超时并在 `live === true` 时静默回退本地写盘。
- **风险**：桥接返回结构化区分 `ok | error | timeout | unreachable`；仅 `!live`（守护进程确实未运行）才走停机本地直探/直写分支。

### 3. `skip_probe: true` 草稿保存的节点硬不变量与 PA 写边界隔离

- **理由**：未登录/超时场景需要秒级暂存草稿避免二次卡死 30s，但绝不能让未验证配置冒充可用。节点在 `normalizeCustomAcpWorkerUpsert` 与写入路径强制不变量：(1) `skip_probe: true && enable === true` 返回 `422 invalid_acp_worker` 拒绝，省略 `enable` 时强制 `enable = false`（覆盖 `configuration.ts:914` 默认启用）；(2) 跳过 `refresh()`，改由 `recordDraftProbe()` 写入带当前 `config_fingerprint` 与非就绪 `probe_outcome`（缺省 `'handshake_failed'`）的缓存条目，详情由节点受控生成或经 `scrubProbeText`（含合并密文值）脱敏，确保 `available = false, ready_for_main = false`；(3) PA `personal-node-management.ts` 显式拒绝 `skip_probe` / `draft_probe_*`，保持 PA 写路径必经实时探测。
- **拒绝备选**：信任前端传 `enable: false` 或不写缓存条目的软约定。
- **风险**：无；用户后续点「刷新模型」或「编辑 → 重新探测」通过后即可自然转正。

### 4. 自定义 ACP 配置变更的全链路温和热更新（不强杀在途轮次 + 分区补发同步）

- **理由**：用户在界面修改 `command` / `args` / `mode` / `env` 后若已有热会话或未就绪分区仍停留在旧配置，会造成“UI 显示可用、聊天继续报错/跑旧模式”的严重割裂。通过共享纯函数 `acpLaunchSignature(launch)`（规范化 `{ id, command, args, mode, env }`）统一检测配置变化：
  - `CliMainRuntime.setAcpWorkers`：受影响 `acp:<slug>` 会话若处于 `idle_warm` 则立即 `detachDriver` 并转为 `hibernated`（保留 `cliSessionId` 供下条消息按新配置续接/重水合）；若处于 `running` 则调用 `ledger.setConfigDirty(sessionId, true)`，由既有轮次结束逻辑自动释放旧进程；同步触发 `slot.workers?.syncAcpLaunches()`。
  - `LocalCliWorkers`（CLI 分区后台 Worker）与 `LocalWorkers`（DSH 分区后台 Worker）：为活跃 Worker 记录 `acpLaunchSignature`；配置变更时空闲态立即关闭以便下回合按新配置重建，运行中打 `configDirty` 标记待本轮结束后自动释放。
  - `fanOutWorkerCatalog`（`worker-catalog-service.ts` + `runtime-hosts.ts`）：维护单调递增 `catalogRevision` 与每分区 `partitionSyncedRevision`；推送成功才推进该分区已同步代际，发送失败时记录告警并触发一次有界异步重试；任何分区在 `initialize` 完成就绪时检查代际落后即刻补发最新 `runtime.workers.catalog.updated`。
- **拒绝备选**：强杀运行中进程（违反既有不中断在途任务契约），或在 UI 仅提示“请手动重启应用”。
- **风险**：热进程释放后，不支持 `session/resume` 的 ACP 引擎下回合会走既有会话上下文重水合路径，延续身份与近期历史。

### 5. 前端交互组织与保存失败留窗状态交接契约

- **理由**：新建采用两阶段弹窗（阶段 1 连接引擎，降噪 `acp:<slug>`、无自由文本 Mode；阶段 2 能力回执 + 带英文原文 `name`/`description` 的单选卡片，无 `description` 收缩单行、无模式引擎折叠高级覆盖 + `--flag` 防呆）；编辑采用**单页表单（不拆 Tab）+ 运行模式富下拉选择器**，一屏看全 5 组字段且底栏保留唯一「重新探测」；探测进度与失败提示置顶展示。
- **状态交接契约**：
  - `CustomAcpWorkerModalProps` 变更为：`onProbe: (payload: CustomAcpWorkerProbeInput, signal?: AbortSignal) => Promise<CustomAcpWorkerProbeResult>` 与 `onSubmit: (runtimeId: CustomAcpWorkerRuntime, payload: CustomAcpWorkerUpsertInput) => Promise<WorkerRuntimeCatalogItem>`。
  - 三个调用方（`NodeRuntimeSettingsSection`、`DesktopLocalComputerCard`、`OnboardingPage`）在 `upsert` 成功后均先更新各自缓存并把 `res.catalog_item` 返回给弹窗，**不再在父组件 `onSuccess` 里无条件 `setAcpModalOpen(false)`**；弹窗根据返回值决定：若 `catalogItem.available === true || payload.skip_probe === true` 则调用 `onClose()`，否则**保持打开**、就地更新 `availableModes` / `defaultMode` / 错误详情。
  - 弹窗表单初始化 `useEffect` 仅监听 `open` 由 `false → true` 或目标 `runtime` ID 切换（不因同 `runtime` 的 `editingItem` 对象引用刷新而清空表单与错误），同时为在途 `onProbe` 维护代次号与 `AbortController`，防止关闭或切换目标后过期探测回执污染状态。

## 接口与数据流

### 1. 共享契约扩展（`packages/product-contracts/src/worker-runtimes.ts`）

```ts
export const customAcpModeOptionSchema = z.object({
  id: z.string().min(1).max(80),
  name: z.string().max(120).optional(),
  description: z.string().max(240).optional(),
});
export type CustomAcpModeOption = z.output<typeof customAcpModeOptionSchema>;

export const customAcpWorkerMetadataSchema = z.object({
  command: z.string().min(1),
  args: z.array(z.string()),
  mode: z.string().nullish(),
  env_keys: z.array(z.string()),
  available_modes: z.array(customAcpModeOptionSchema).max(32).optional(),
  default_mode: z.string().nullable().optional(),
});

export const acpDraftProbeOutcomes = ['not_found', 'auth_required', 'handshake_failed', 'timeout'] as const;

export const customAcpWorkerUpsertInputSchema = z.object({
  display_name: z.string().min(1),
  command: z.string().min(1),
  args: z.array(z.string()),
  mode: z.string().nullish(),
  env_updates: z.array(customAcpEnvUpdateSchema).optional(),
  enable: z.boolean().optional(),
  skip_probe: z.boolean().optional(),
  draft_probe_outcome: z.enum(acpDraftProbeOutcomes).optional(),
  draft_probe_detail: z.string().max(300).optional(),
});

export const acpProbeOutcomeKinds = ['ready', 'no_models', ...acpDraftProbeOutcomes] as const;

export const customAcpWorkerProbeInputSchema = z.object({
  runtime_id: customAcpWorkerRuntimeSchema.optional(),
  command: z.string().min(1),
  args: z.array(z.string()),
  mode: z.string().nullish(),
  env_updates: z.array(customAcpEnvUpdateSchema).optional(),
});

export const customAcpWorkerProbeResultSchema = z.object({
  outcome: z.enum(acpProbeOutcomeKinds),
  available: z.boolean(),
  resolved_path: z.string().nullable(),
  detail: z.string(),
  default_model: z.string().nullable(),
  models: z.array(workerModelOptionSchema),
  available_modes: z.array(customAcpModeOptionSchema).max(32),
  default_mode: z.string().nullable(),
  checked_at: z.string(),
});

/** Deterministic launch signature for runtime hot-reload comparison (browser-safe, no node:crypto). */
export function acpLaunchSignature(launch: ResolvedAcpWorkerLaunchConfig): string;
```

- `normalizeCustomAcpWorkerUpsert` 同步校验并透传 `skip_probe` / `draft_probe_outcome` / `draft_probe_detail`，当 `skip_probe === true && enable === true` 时抛出校验错误；当 `skip_probe === true && enable === undefined` 时自动归一化为 `enable: false`。
- `node-command-handlers.ts`、`local-bridge.ts`、`local-admin-cli.ts` 均完整透传 `skip_probe` / `draft_probe_outcome` / `draft_probe_detail`。

### 2. 路由、RPC 与超时预算映射

| 通道 | 入口 / 方法 | 超时与行为 |
|---|---|---|
| Web / Onboarding HTTP | `POST /im/v1/nodes/:node_id/acp-workers/probe` | 节点拥有者鉴权 + 在线/非升级检查；`CLI_PROBE_REQUEST_TIMEOUT_MS`（60s） |
| Relay RPC | `node.acp_workers.probe` → `node.acp_workers.probe.result` | `cliProbe` 预算；无副作用只读探活；若 `runtime_id` 存在则内存合并既有密文 env，不存在/已删按无既有密文平滑探测（不报 404） |
| Desktop HTTP | `POST /desktop/v1/local-node/acp-workers/probe` | `handle_local_probe_acp_worker` → `local-admin acp-worker-probe`；Rust 宿主命令超时 `>= 48s`（`AcpWorkerProbe` / `AcpWorkerUpsert` 共用） |
| Desktop 本地桥接 / 停机回退 | `local.acp_workers.probe` / `local.acp_workers.upsert` | 桥接 socket 超时 `40_000ms`（覆盖 30s ACP 探活）；`live === true` 时超时返回 504 `acp_worker_bridge_timeout`、不可达返回 503 `local_node_bridge_unavailable`，**绝不静默回退写盘**；仅 `!live` 走停机本地直探/直写 |

### 3. 主流程时序（只读探测 + 保存 + 运行态温和热更新）

```mermaid
sequenceDiagram
  participant User as 用户
  participant Modal as CustomAcpWorkerModal
  participant Edge as IM Server / Desktop Host
  participant Node as Node (Catalog + WorkerModels)
  participant RT as CliMainRuntime / LocalWorkers

  User->>Modal: 阶段1 填连接信息，点「测试并连接」
  Modal->>Edge: POST .../acp-workers/probe (携带 AbortSignal)
  Edge->>Node: node.acp_workers.probe / local.acp_workers.probe
  Node->>Node: 校验入参；内存合并既有密文 env；私有 PATH 掩码；不写盘
  Node-->>Modal: { outcome, available, models, available_modes, default_mode, detail }

  alt 探测成功 (ready / no_models)
    Modal-->>User: 切入阶段2：展示模型摘要与模式单选卡片
    User->>Modal: 选模式并点「保存并启用」
    Modal->>Edge: upsert(mode, enable: true)
    Edge->>Node: 落盘 config + secrets + refresh(写入 available_modes/default_mode)
    Node->>RT: fanOutWorkerCatalog (代际+1；未就绪分区 onReady 自动补发)
    RT->>RT: 对比 acpLaunchSignature：空闲热进程立即释放，忙轮次标 configDirty
    Node-->>Modal: 返回 catalog_item
    Modal-->>User: available=true → 关闭弹窗，列表更新模式标签；available=false → 留窗修错
  else 探测失败 (auth_required / timeout / not_found / handshake_failed)
    Modal-->>User: 置顶展示分类诊断，留在弹窗保留输入
    opt auth_required / timeout 点「暂不验证，先保存配置」
      Modal->>Edge: upsert(skip_probe: true, enable: false, draft_probe_outcome)
      Edge->>Node: 落盘 + recordDraftProbe(非就绪态, 脱敏文案)，跳过 30s refresh
      Node-->>Modal: 返回 catalog_item(available: false, enabled: false) → 关闭弹窗
    end
  end
```

### 4. Node 侧缓存、提取与 PA 上下文边界

- **模式提取（`extractAcpV1ModelsAndModes`）**：合并去重 `setup.configOptions`（`id === 'mode' || category === 'mode'`）与 `setup.modes.availableModes`，每项提取 `{ id, name?, description? }`（`name === id` 省略 `name`，`description` 裁剪至 ≤ 240 字符，列表上限 32 项）；`defaultMode` 优先取 `setup.modes.currentModeId`，其次 `modeConfig.currentValue`。
- **缓存读写（`worker-models.ts`）**：
  - `CachedWorkerModelEntry` 新增可选 `available_modes?: CustomAcpModeOption[]` 与 `default_mode?: string | null`。
  - `refresh()` 在 `ready`、`no_models` 与模式非法 `handshake_failed` 三分支均持久化 `available_modes` / `default_mode`。
  - `observe()` 在覆盖写回模型缓存时，若既有条目 `config_fingerprint` 匹配，自动继承保留 `available_modes` 与 `default_mode`（不擦除）。
  - `recordDraftProbe()` 写入带当前 `config_fingerprint`、`probe_outcome`（缺省 `'handshake_failed'`）与脱敏后 `probe_detail` 的未就绪条目，确保 `buildWorkerRuntimeCatalog` 投影 `available: false, ready_for_main: false`。
  - `probeAcpWorkerDraft()` 在 `env.PATH` 被自定义覆盖时，沿用 `probeDesktopWorkers` 规则将对外 `resolved_path` 掩码为 `command`（不泄露私有目录路径），并将合并后的全部 env 值与私有 PATH 段注册入 `scrubProbeText`。
- **PA Context 边界（Consumer / Lifecycle / Interactions / Validation）**：
  - **Consumer**：主 PA 通过 `node_management` 工具的 `action="get"`、`action="refresh_workers"` 与 `action="upsert_acp_worker"` 经 `JSON.stringify(result)` 直接消费 `worker_runtimes[*].acp.available_modes` 与 `acp.default_mode`。
  - **Context Lifecycle**：仅在主人明确请求电脑/节点管理查询或写入时按需返回；单个自定义 ACP 引擎模式上限 32 条、描述 ≤ 240 字符，对上下文体积有严格上界；不含任何环境变量值。
  - **Before / After & Interactions**：之前 PA 通过 `get` 只能看到当前 `acp.mode` 而不知道合法候选值，容易在帮主人修改模式时填错；现在 PA 可先 `get` 读取 `acp.available_modes` / `acp.default_mode` 再传入合法 `mode`；同时 `apps/im-server/src/personal-node-management.ts` 在 `upsert_acp_worker` 显式拒绝 `skip_probe` / `draft_probe_outcome` / `draft_probe_detail`（返回 422 `invalid_acp_worker`），防止 PA 绕过实时探活。同步更新 `packages/personal-assistant/assets/personal-skills/nano-node-management/SKILL.md` 说明新字段与模式选择指引。
  - **Validation**：由 `agent-context-review` 验证真实 `node_management` 渲染 JSON 输出含受控边界的 `available_modes` / `default_mode`、PA 拒绝 `skip_probe`，以及 `nano-node-management/SKILL.md` 与实际工具契约一致。

## 五端对齐矩阵

| 平台 | 处置方式 | 说明与验证投影 |
|---|---|---|
| `Web` | `native-sync` | 重设计 `CustomAcpWorkerModal`（新建两阶段、编辑单页 + 富下拉、在途探活取消/代次守卫、保存失败留窗），接入 `POST /im/v1/nodes/:node_id/acp-workers/probe`，更新 Web 节点抽屉（含列表模式标签）与 Onboarding；通过前端单测 + 隔离栈 Chromium 浏览器实测与录屏验证。 |
| `Desktop (macOS)` | `native-sync` | 新增 Rust 宿主路由 `POST /desktop/v1/local-node/acp-workers/probe`（更新 `scripts/generate-desktop-http.ts`、`generated_desktop_http.rs`、`generated_desktop_local.rs`、`node_admin.rs`、`local_node.rs` ≥48s 超时），共享 WebView 弹窗与 `desktop-local-computer-card.tsx`（局部同步 + 在线桥接 40s 超时且禁止静默写盘回退）；通过 Rust 编译/契约校验 + 前端与 `local-admin` 集成测试验证。 |
| `Desktop (Windows)` | `native-sync` | 与 macOS 共享 Rust 宿主路由、WebView 弹窗、`local-admin` 桥接协议与 `spawnWindowsSafe` / `terminateRuntimeTree` 探活与热更新重建；由跨平台单测与契约检查验证，无本机 Windows 交互环境时按《桌面原生验收表》如实记缺口。 |
| `iOS` | `platform-exempt` | iOS 端 `NodeRuntimeSettingsView` 不提供本地自定义 ACP 引擎新增/编辑表单；本次 `acp.available_modes` / `acp.default_mode` 为可选增量字段，同步重新生成 `GeneratedContracts.swift` / `NativeHTTPValidation.js`。因触及 `creation` 与 `settings` CI 选路路径，交付前须核验 `src/IM/ios/Tests/AssistantCreationRecoveryTests.swift`（`creation/iOS`）与 `src/IM/ios/Tests/AgentContractsTests.swift`（`settings/iOS`）均通过，并在 `review.md` 关键场景复核表登记两行 `retained`。 |
| `Node (macOS / Windows / Linux)` | `native-sync` | `apps/node`、`packages/cli-runtime` 与 `packages/dsh-integration` 实现模式发现持久化（含 `observe()` 保留）、无副作用 `probeAcpWorkerDraft`、`skip_probe` 草稿不变量、40s 本地桥接不静默回退，以及主引擎/后台 Worker 配置指纹温和热更新与分区 `onReady` 补发同步；通过对应包单元与集成测试及隔离真栈验证。 |

## 前端原型

- **要通过原型判断的设计决定**：
  1. 新建自定义 ACP 引擎时，两阶段弹窗（阶段 1 连接引擎 → 阶段 2 能力回执与模式选择）与降噪 `acp:<slug>` 是否清晰消除把 CLI `--flag` 误填成模式的痛点。
  2. 阶段 2 原样展示引擎上报的英文 `name`/`description` 单选卡片（无 `description` 收缩单行、无模式引擎隐藏空下拉并折叠高级覆盖 + `--flag` 防呆）是否直观。
  3. 探测失败（`not_found` / `handshake_failed` / `auth_required` / `timeout`）置顶报错留窗 + 未登录/超时提供次级「暂不验证，先保存配置」的主次权重是否合适。
  4. 编辑态单页表单（不拆 Tab）+ 运行模式富下拉选择器 + 顶部脏配置提示 + 底部唯一「重新探测」以及真实 456px 抽屉内引擎列表的轻量模式标签是否自然。
- **原型入口**：[prototype.html](prototype.html)（独立可直接打开的 Web 交互原型，完整还原真实 `/settings/nodes`「我的电脑」+ 右侧 456px「电脑详情」抽屉与 390px 手机抽屉）。
- **用户目标与体验方案**：
  - 入口沿用 Web「我的电脑 → 右侧 456px 电脑详情抽屉 → 后台执行引擎与审批模型」（Desktop 本机卡片与 Onboarding 共享同一弹窗组件）。
  - 新建流：`打开弹窗 → 阶段 1 填连接信息 → 点「测试并连接」→ 失败置顶留窗排障（未登录/超时可暂存草稿）或成功进入阶段 2 看模型回执与模式卡片 → 选模式点「保存并启用」`。
  - 编辑流：`点引擎行「编辑」→ 单页表单（不拆 Tab）一屏查看名称/命令/参数/模式富下拉/环境变量 → 只改名或切模式直接保存；改启动配置顶部提示并点左下角唯一「重新探测」；保存探活失败留窗修正`。
- **用户需要判断的问题**：新建两阶段节奏、英文原样模式卡片与单行降级、失败留窗与暂存权重、编辑态单页富下拉布局，以及 456px 真实抽屉下的信息密度（均已与用户对齐确认）。
- **呈现方式与覆盖范围**：真实 Crewden 左侧 88px 导航栏 +「我的电脑」页面 + 右侧 456px 滑出抽屉作上下文背景，承载完整可交互的自定义 ACP 新建/编辑弹窗，覆盖 6 个场景（含抽屉背景、新建多模式、新建无模式、失败与暂存、编辑单页重探、编辑修复失效模式）与 6 种探活模拟结果（含 `timeout`）。
- **交互边界**：抽屉开合、弹窗内全部表单/探测/切步/富下拉/环境变量/保存及背景列表更新均可真实操作；外层深色顶栏与橙色按钮仅为评审演示控件；左侧导航、离线电脑、浏览器连接与助手列表为真实背景。

### 现有 UX grounding

| 当前产品入口 | 画面与操作基线 | 沿用或改善的体验及原因 | 本次设计 |
|---|---|---|---|
| Web `/settings/nodes` + 456px 右侧 `NodeDrawer` (`nodes-page.tsx`, `node-details.tsx`, `node-runtime-settings-section.tsx`) | 88px 左侧淡紫导航栏 + 白底「我的电脑」卡片列表 + 右侧 456px「电脑详情」滑出抽屉，内含 `NodeRuntimeSettingsSection` 引擎列表 | **沿用**整体页面壳、抽屉结构、勾选开放与删除二次确认；**改善**自定义 ACP 引擎行无法一眼看到当前生效模式的问题 | 仅当自定义 ACP 显式配置了有效模式时在引擎行轻量展示 `模式: xxx` 标签；失效模式由下方红色详情行清晰说明，避免重复红胶囊 |
| 自定义 ACP 弹窗 (`custom-acp-worker-modal.tsx` + `.css`，三入口共用) | 540px 居中白底弹窗，单页平铺 6 组字段（含自由文本 `Mode` 与突出的 `acp:` ID 输入），保存返回即关窗 | **沿用**弹窗视觉容器、逐行字面参数、三态脱敏环境变量与 ESC/遮罩安全关闭；**改善**新建误填 CLI flag、保存失败关窗与编辑无候选列表 | 新建改为两阶段（先连后选，`acp:<slug>` 降噪），探活结果回传模式卡片；编辑保持单页表单 + 富下拉 + 唯一「重新探测」；失败留窗且未登录/超时支持安全暂存 |
| Desktop 本机电脑卡片 (`desktop-local-computer-card.tsx`) 与 Onboarding (`onboarding-page.tsx`) | 复用 `CustomAcpWorkerModal`，Desktop 局部同步 `workers` 不覆盖代理/全局 env 草稿 | **沿用**局部同步保护与三入口一致体验；**改善**保存返回 `available: false` 时无条件关窗与在线桥接 18s 超时静默回退 | 三入口统一注入 `onProbe` 并由弹窗按 `onSubmit` 返回的 `catalog_item` 决定关窗或留窗；Desktop 在线桥接超时提至 40s 且禁止静默回退写盘 |

### 原型对齐契约

| 原型区域 / 状态 | 对齐级别 | 产品入口 | 必验 viewport / 状态 | 下游验收投影 |
|---|---|---|---|---|
| 新建弹窗·阶段 1（连接表单、降噪 `acp:<slug>`、无自由文本 Mode、主 CTA「测试并连接」） | `must-match` | Web 节点抽屉 / Desktop 本机卡片 / Onboarding 弹窗 | Desktop 1280×800 & Mobile 375×812；初始态、展开修改标识态、探测中态 | M1 `[reviewer]` + `[worker]` |
| 新建弹窗·探测失败置顶留窗（分类诊断 + 未登录/超时「暂不验证，先保存配置」次级按钮） | `must-match` | 同上三入口 | Desktop 1280×800 & Mobile 375×812；`not_found`、`auth_required`、`handshake_failed`、`timeout` | M1 `[reviewer]` + `[worker]` |
| 新建弹窗·阶段 2（能力回执卡 + 英文原样模式单选卡片与无 `description` 单行降级；无模式引擎隐藏空下拉并折叠高级覆盖+`--flag`防呆） | `must-match` | 同上三入口 | Desktop 1280×800 & Mobile 375×812；带描述多模式、仅 ID 无描述、无模式引擎 | M1 `[reviewer]` + `[worker]` |
| 编辑弹窗（单页表单不拆 Tab、运行模式富下拉选择器、缓存模式即开即选、失效模式标红修复、改启动配置顶部提示+底栏唯一「重新探测」、提交探活失败留窗） | `must-match` | Web 节点抽屉 / Desktop 本机卡片 | Desktop 1280×800 & Mobile 375×812；常规编辑态、失效模式态、启动配置脏态、重探完成态 | M1 `[reviewer]` + `[worker]` |
| 456px 抽屉引擎列表行·有效生效模式轻量标签（失效时不贴重复红胶囊） | `must-match` | Web 节点抽屉 / Desktop 本机卡片 | Desktop 1280×800 & Mobile 375×812；显式有效模式 vs 引擎默认 vs 失效模式 | M1 `[reviewer]` + `[worker]` |
| Onboarding 与 Desktop 本机卡片的外围容器布局 | `may-adapt` | `onboarding-page.tsx` / `desktop-local-computer-card.tsx` | 沿用各自现有页面布局与触发按钮，仅弹窗内部与本机卡片引擎行标签对齐 | M1 `[reviewer]` |
| 外层深色评审顶栏、橙色演示控制区与虚线标注框 | `out-of-scope` | 仅原型评审外壳，真实产品不出现 | N/A | N/A |

### 原型走查

- **实际渲染与走查范围**：使用本仓 Playwright 无头 Chromium（桌面 1280×920 与手机 390px 窄屏）多轮实测 [prototype.html](prototype.html)，并由用户亲自审阅确认全部关键场景（0 console/page error）。
- **当前产品对照及代表性截图**：对照 `app-shell.css`、`nodes-page.tsx/.css`、`node-details.tsx`、`node-runtime-settings-section.tsx/.css` 与 `custom-acp-worker-modal.tsx/.css`，代表性截图保存在本次会话暂存目录 `/Users/czj/.gemini/antigravity/brain/750eb26c-c3d8-4156-9893-f9cb79722f81/scratch/feat-1177-proto-screenshots/`（最新真实页面与抽屉截图：`10-real-nodes-drawer.png`、`11-real-create-step1.png`、`12-real-edit-singlepage.png`、`13-real-mobile-drawer.png`，以及模式/防呆/失败状态截图：`02-create-step2-modes-clean.png`、`03-create-step2-narrow-375.png`、`04-create-nomodes-flag-guard.png`、`05-create-fail-auth-draft.png`、`06-edit-repair-invalid-mode.png`、`09-create-step2-compact-nodesc.png`）。
- **体验判断与修正**：
  1. 探测进度与失败提示置顶于弹窗内容区顶部，防止长表单将其挤出折线；
  2. 编辑态从双 Tab 收敛为单页表单 + 运行模式富下拉选择器，一屏看全 5 组字段且底栏保留唯一「重新探测」；
  3. 列表行仅在有效模式时展示 `模式: xxx` 标签，失效模式交由下方红字报错行呈现，避免重复红胶囊；
  4. 模式卡片按实测 `kimi acp` / `agy acp` 改为英文原文透出，无 `description` 时自动单行紧凑且 `name === id` 不重复；
  5. 完整按真实 `/settings/nodes` 与右侧 456px「电脑详情」抽屉还原背景并补齐 `timeout` 模拟分支。
- **未验证项**：原型未接真实后端与真机 Desktop WKWebView / WebView2 宿主，真实端到端行为留待 M1 实施与真实隔离栈验收验证。

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 编组 1：代码、契约与 PA 上下文审查 | 1) 节点探活/缓存（含 `observe()` 保留）、`skip_probe` 硬不变量、密钥合并与脱敏、Desktop Rust 路由与 40s/48s 桥接不静默回退、全运行时 ACP 指纹温和热更新与分区 `onReady` 补发是否严密正确；2) PA `node_management` 实际渲染输出是否含受控边界的 `available_modes` / `default_mode`、拒绝 `skip_probe`，且 `personal-skills/nano-node-management/SKILL.md` 与实际工具契约一致；3) delta-spec 与 `creation/iOS`、`settings/iOS` `retained` 门禁是否完整对齐 | `change-code-review` + `agent-context-review`（交付验收阶段） | 审阅完整 diff、`pnpm run check:client-contracts`、Node/CLI-Runtime/DSH-Integration/IM/Frontend 单测与集成测试、`cargo check` Desktop、真实 `node_management` 渲染 JSON 产物与 `nano-node-management/SKILL.md` 对照、以及 `AssistantCreationRecoveryTests` + `AgentContractsTests` 校验结果 |
| 编组 2：真实产品前端体验与用户旅程验收 | 用户在真实隔离栈 Web 入口能否顺畅完成“新建两阶段探测选模式启用 → 未登录失败留窗与暂存 → 编辑态单页富下拉修复失效模式与列表标签更新 → 修改自定义 ACP 命令/模式后已有活跃助手免重启下回合按新配置执行”，且视觉层级、456px 抽屉密度与 375px 窄屏可读性兑现原型 `must-match` | `product-journey-review` + `frontend-experience-review`（交付验收阶段，共用同一隔离现场） | 使用 `./scripts/e2e-up.sh --profile daily` 启动隔离 IM + Node 栈，配合 `fake-acp-v1-worker.mjs`（覆盖 `--modes-json` 带英文 `name`/`description`、无 `--modes`、`--auth-error` 与修改后热更新切换）在真实 Chromium 浏览器走查 Web `/settings/nodes` 抽屉与 Onboarding（1280×800 与 375×812），核对全部 spec Scenario 与原型 `must-match`，并保留代表性截图与录屏 |

**关键旅程录屏**: 录；在最终受审版本的隔离 Web 栈（`1280×800`）录制 1 段连续关键旅程（新建两阶段连接探测选模式启用 → 未登录失败留窗暂存草稿 → 编辑态单页富下拉修复失效模式并验证列表模式标签更新），保存至 `~/.cache/nano-evidence/journeys/feat-1177/`。

## 契约层增量 (delta-spec)

- `gateway`（[docs/specs/gateway/agent-capabilities.md](../../specs/gateway/agent-capabilities.md)）：`MODIFIED` 既有 `Requirement: 节点支持在线与本地管理自定义 ACP v1 执行引擎、密文隔离与零 Token 探测`（保留既有全部 3 条 Scenario 及同文档 `ACP 慢启动与检测超时有可恢复的结果`、主引擎引用删除拦截与全出口脱敏不变量），增量补充：
  - 新增只读无副作用连接探测（`node.acp_workers.probe` / `local.acp_workers.probe`），不写盘即可返回模型摘要、`available_modes`（`id`/`name`/`description`，≤32 项，描述 ≤240 字符）、`default_mode` 与分类故障，编辑态在节点内存合并既有密文 env 并执行私有 `PATH` 掩码与全出口脱敏；
  - 缓存（含 `observe()` 保留）与 `item.acp` 持久化并透出 `available_modes` / `default_mode`（覆盖 `ready`、`no_models` 与模式非法 `handshake_failed`）；
  - `upsert` 支持 `skip_probe: true` 草稿保存，节点强制 `enable = false` 并写入脱敏非就绪态，绝不冒充可用；
  - 修改自定义 ACP 配置后，分区扇出按代际追踪并在未就绪分区 `onReady` 时自动补发；主引擎与后台 Worker 按启动配置指纹实现温和热更新（空闲热进程立即释放，运行中轮次不强杀、标记脏状态待本轮结束后下回合切换）。
- `im`（[docs/specs/im/agents-nodes.md](../../specs/im/agents-nodes.md)）：`MODIFIED` 既有 `Requirement: 节点拥有者可在 Web 节点详情在线管理后台执行引擎与工具审批模型并免重启生效` 与 `Requirement: 无 LLM API 的新用户可通过本机已就绪外部 CLI 或本地自定义 ACP v1 引擎完成首次引导并自由切换路径`（保留既有全部 Scenario、多选开放、审批模型、删除二次确认与 Onboarding 双页签/代理引导行为），增量补充：
  - 新增 `POST /im/v1/nodes/:node_id/acp-workers/probe`；
  - 自定义 ACP 弹窗升级为新建两阶段（先连后选）、编辑单页表单 + 运行模式富下拉、探活失败置顶留窗与未登录/超时草稿暂存、列表行轻量展示有效运行模式标签。
- `im`（[docs/specs/im/desktop-client.md](../../specs/im/desktop-client.md)）：`MODIFIED` 既有 `Requirement: Desktop 提供本机节点运行状态、运行日志与本机专属配置的图形化管理`（保留既有局部同步、在线热更新/重启边界与代理/全局环境变量行为），增量补充：
  - 新增 `POST /desktop/v1/local-node/acp-workers/probe`；
  - Desktop 本机节点在线桥接超时预算对齐至 40s（宿主命令 ≥48s）以容纳 30s ACP 探活，且节点在线时桥接超时或不可达明确报错，严禁静默回退只写盘造成运行态陈旧。
- `im`（[docs/specs/im/personal-agent.md](../../specs/im/personal-agent.md)）：`MODIFIED` 既有 `node_management` 条款（保留全部既有权限与写边界），明确 `get` / `upsert_acp_worker` 透出有界的 `acp.available_modes` / `acp.default_mode`，且 PA `upsert_acp_worker` 显式拒绝 `skip_probe` / `draft_probe_*` 草稿旁路。
- 随包内置 Skills：同步更新 `packages/personal-assistant/assets/personal-skills/nano-node-management/SKILL.md` 说明 `acp.available_modes` / `acp.default_mode`；复查 `packages/personal-assistant/assets/skills/nanoassistant-docs/references/web-im-and-agents.md` 保持一致。

## 风险与回退

- **风险 1：编辑态只读探活泄露既有密文或私有 PATH**：合并既有密文 env 时若误回显至 `detail` 或 `resolved_path`，可能泄露本机敏感值。**缓释**：沿用 `SecretRedactionRegistry` / `scrubProbeText` 对全部合并 env 值及私有 `PATH` 段脱敏，并对私有 `PATH` 掩码 `resolved_path`，在 `apps/node` 单测覆盖。
- **风险 2：温和热更新误中断运行中的主会话或后台 Worker**：**缓释**：仅对非 `running`/`starting` 的空闲进程立即关闭/释放；运行中仅置 `configDirty = true` 待本轮自然结束，且在 `cli-runtime` 与 `dsh-integration` 单测中覆盖忙/闲两种分支。
- **风险 3：Desktop 在线桥接超时误回退导致“UI 成功但守护进程陈旧”**：**缓释**：桥接超时提至 40s（Rust 宿主 ≥48s），明确区分 `timeout` / `unreachable` 与 `!live`，`live === true` 绝不静默写盘，并以 `local-admin` 单测锁死该不变量。
- **回退方案**：新增契约字段与 `/acp-workers/probe` 路由均为纯增量可选扩展，不破坏存量 `config.yaml`、`acp-worker-secrets.json` 或旧版 `worker-models-cache.json`；回退本 unit 提交即可无损恢复旧行为。

## 一次性部署迁移

无。存量 `worker-models-cache.json` 缺少 `available_modes` 字段时自动兼容，下次刷新或编辑探测即自然补齐。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 IM + Node E2E 栈 | `./scripts/e2e-down.sh` | `./scripts/e2e-up.sh --profile daily` | 检查脚本输出的 `.e2e-daily.json` 与 Web IM URL HTTP 200，且目标节点在线 |

**Review 驱动方式**：
- 编组 1（代码、契约与 PA Context）：运行 `pnpm --filter @nano/product-contracts build && pnpm run check:client-contracts`、受影响包测试（`@nano/node`、`@nano/cli-runtime`、`@nano/dsh-integration`、`@nano/im-server`、`@nano/im-frontend`）、`cargo check` Desktop、iOS 既有 `AssistantCreationRecoveryTests` 与 `AgentContractsTests`，并检查真实 `node_management` 渲染 JSON 输出与 `packages/personal-assistant/assets/personal-skills/nano-node-management/SKILL.md` 一致性。
- 编组 2（真实产品体验与旅程）：启动隔离栈后，使用扩展后的 `packages/dsh-integration/tests/fixtures/fake-acp-v1-worker.mjs`（覆盖 `--modes-json` 带英文 `name`/`description` 与 `currentModeId`、无 `--modes`、`--auth-error` 未登录，以及修改命令/模式后对已有活跃自定义 ACP Agent 发起新消息验证免重启热生效）在真实 Chromium 浏览器走查 Web `/settings/nodes` 456px 抽屉与 Onboarding（1280×800 与 375×812），核对全部 spec Scenario、原型 `must-match` 并交付录屏与代表性截图。

**验收前置**：无仓外账号或付费凭据依赖；使用本仓 `packages/dsh-integration/tests/fixtures/fake-acp-v1-worker.mjs` 即可复现全部真实握手、模式描述、未登录与热更新场景。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 自定义 ACP 先连后配、只读探活、模式发现持久化、PA 说明同步与运行态温和热更新 | — | — | `packages/product-contracts/`、`scripts/generate-desktop-http.ts`、`apps/node/`、`packages/cli-runtime/`、`packages/dsh-integration/`（含 `tests/fixtures/fake-acp-v1-worker.mjs`）、`apps/im-server/`、`apps/desktop/`、`packages/personal-assistant/assets/personal-skills/nano-node-management/SKILL.md`、`src/IM/frontend/`、生成契约与测试、更新对应 `docs/specs/` | `[reviewer]` 1) 覆盖 `spec.md` v2 全部 4 组 Requirement / 10 个 Scenario（新建两阶段多模式与无模式、`--flag` 防呆、失败置顶留窗与未登录/超时暂存、编辑单页富下拉/失效修复/脏配置重探、列表行模式标签、修改配置后空闲即时热生效/忙轮次结束后下回合切换/Desktop 在线不静默写盘）；2) 真实产品逐项兑现「原型对齐契约」全部 5 个 `must-match` 项（含 1280×800 与 375×812 视口与 1 段 Web 关键旅程录屏）；3) PA `node_management` 真实渲染输出与 `nano-node-management/SKILL.md` 一致且拒绝 `skip_probe`；4) 核验 `creation/iOS` 与 `settings/iOS` 关键场景 `retained` 闭环。<br>`[worker]` 1) `pnpm --filter @nano/product-contracts build && pnpm run check:client-contracts` 通过无漂移；2) 单测/集成测试覆盖 `extractAcpV1ModelsAndModes`（`name`/`description`/`default_mode`）、`ready`/`no_models`/`mode 非法` 三分支缓存与 `observe()` 保留、`probeAcpWorkerDraft`（含未知 `runtime_id` 容错、编辑态密文合并脱敏与私有 `PATH` 掩码）、`skip_probe` 节点强制 `enable=false` 非就绪与 PA 422 拒绝、Desktop 40s 桥接超时与在线不静默回退、`CliMainRuntime`/`LocalCliWorkers`/DSH `LocalWorkers` 忙闲温和热更新与 `fanOutWorkerCatalog` 分区 `onReady` 补发、前端三入口弹窗全状态与取消/代次守卫；3) `apps/desktop` `cargo check`、`src/IM/frontend` `npm run build` & `vitest`、iOS `AssistantCreationRecoveryTests` & `AgentContractsTests`、`./scripts/docs-check` 通过；4) 保存真实隔离栈关键截图、原型对照结论与关键旅程录屏至对应证据目录。 |
