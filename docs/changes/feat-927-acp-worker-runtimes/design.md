# feat-927: 节点接入本地自定义 ACP 外部执行引擎 — 技术方案

> 对齐: spec.md v2

## Changelog

## 现状分析

### 涉及范围

- **共享契约与多端生成层（`packages/product-contracts`、`scripts/`）**：
  - `packages/product-contracts/src/worker-runtimes.ts`：当前将 `cliWorkerRuntimes = ['codex', 'claude', 'antigravity']` 与 `workerRuntimes = ['dsh', ...cliWorkerRuntimes]` 定义为 4 值封闭枚举，并通过 `z.enum(workerRuntimes)`、`isWorkerRuntime()`、`normalizeNodeWorkerRuntimes()` 与 `normalizeAgentWorkerPolicy()` 强制校验。
  - `packages/product-contracts/src/node-rpc.ts`、`runtime-rpc.ts`、`runtime-notification.ts`、`runtime-rpc-work.ts`、`runtime-control-rpc.ts`、`work-events.ts`、`work-event-codec.ts`、`chat.ts`、`chat-codec.ts`、`im-control-http.ts`、`im-control-catalog.ts`、`im-work-http.ts`、`desktop-http.ts`、`desktop-local-wire.ts`、`client-parity.ts`：均直接引用 `workerRuntimes` / `cliWorkerRuntimes` 封闭枚举；`desktop-http.ts` 的 `Method` 仅支持 `'GET' | 'POST' | 'PUT' | 'ANY'` 且使用静态路径匹配。
  - `scripts/generate-client-contracts.ts`、`scripts/generate-desktop-http.ts` 与 `scripts/render-desktop-local.ts`：由 `packages/product-contracts` 生成 `apps/desktop/src/generated_contracts.rs`、`apps/desktop/src/generated_desktop_http.rs`、`apps/desktop/src/generated_desktop_local.rs`、`src/IM/ios/NanoIM/Client/GeneratedContracts.swift` 与 `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`（禁止手改生成文件）；`render-desktop-local.ts` 当前仅支持白名单 JSON Schema 关键字，尚不支持 `pattern`、`maxLength` 或对象形态 `additionalProperties`。
- **执行节点层（`apps/node`）**：
  - `apps/node/src/configuration.ts`：管理 `~/.nanoassistant/config.yaml` 的 `gateway.worker_runtimes` 读写、`persistRuntimeSettings()` 串行持久化与 Agent 配置的节点权威校验（`resolve()`）。
  - `apps/node/src/worker-models.ts`：唯一写者管理 `<ownerRoot>/worker-models-cache.json` 与并发零 Token CLI 探测，其中 `probeAntigravityModels()` 已实现 ACP v1 `initialize` + `session/new` 解析 `configOptions`；但当前 `spawnForProbe()` 对 Windows `.cmd/.bat` 使用 `shell: true`，且缓存键仅校验 `resolved_path`，无法在修改 `args`/`mode`/`env` 时失效或保留失败分类状态。
  - `apps/node/src/main.ts`、`local-admin.ts`、`local-bridge.ts`、`capabilities.ts`、`capability-requests.ts`：负责节点热更新（`node.runtime_settings.update` / `local.runtime_settings.update`）、模型刷新（`node.workers.refresh` / `local.workers.refresh`）、向多分区广播 `runtime.workers.catalog.updated` 及向 IM 广播 `node.capabilities.changed`。
- **DSH 集成与执行层（`packages/dsh-integration`）**：
  - `packages/dsh-integration/src/local-workers/drivers.ts`：`antigravity()` 已实现完整的 ACP v1 `stdio` JSON-RPC 驱动，但把 `agy acp --process-per-session`、强制 `auto` 模式、`_meta.antigravity.systemPrompt.append` 与 185 KB 输入上限耦合在一起；`openCliWorker()` 仅分派 3 个内置 CLI。
  - `packages/dsh-integration/src/local-workers/cli-process.ts` 与 `worker-executable.ts`：`CliProcess` 已对 Windows `.cmd/.bat` 采用无 `shell: true` 的 `cmd.exe /d /v:off /s /c` 包装，但遇任意非 JSON stdout 行会直接终止进程；`findWindowsWorker()` 当前仅扫描 `PATH` 且不支持显式绝对/相对路径或已带后缀命令。
  - `packages/dsh-integration/src/local-workers/worker-permissions.ts`：`identifyHostedAcpTool()` 仅识别 Antigravity 的 `mcp_${server}_${tool}` 与 `invoke_mcp_tool` 命名形式。
  - `packages/dsh-integration/src/policy/approval.ts`：`bindWorker()` 当前仅对 `row.runtime === 'antigravity'` 启用宿主 Auto 分类器复核。
  - `packages/dsh-integration/src/local-workers/manager.ts`、`policy.ts`、`inspector.ts`、`cli-skills.ts` 与 `packages/dsh-integration/src/global-mode.ts`：`recordSchema`、`resolveWorkerDispatch()`、`listWorkerRuntimesCatalog()`、`formatWorkerRuntimesContext()`、`delegate_worker` 工具 schema（`runtime: enum[...workerRuntimes]`）与 `read_worker` 工具描述均依赖静态 4 项枚举；`formatWorkerRuntimesContext()` 在单引擎无模型时会返回 `null` 且硬编码 `CLI not found on node`。
  - `packages/dsh-integration/src/credentials/redaction.ts` 与 `guard.ts`：已有 `SecretRedactionRegistry`（当前仅挂载于 DSH 原生工具出口，尚未接通外部 CLI Worker 出口）与 Layer 1 文件/附件守卫 `isProtectedCredentialTarget()`（当前仅守卫 `.credentials.yaml*`、`channel-credentials-v1.pem` 与临时 CLI 凭据目录）。
- **个人助手与随包内置 Skill 层（`packages/personal-assistant`）**：
  - `packages/personal-assistant/src/inbox.ts`：`deletionSessionIds()` 通过 `cliWorkerRuntimes` 列表排除外部 CLI Worker 的非 DSH 会话 ID。
  - `packages/personal-assistant/assets/skills/nanoassistant-docs/references/skills-tools-memory.md` 与 `web-im-and-agents.md`：说明外部 CLI Worker 与审批卡边界，当前仅列举 Codex / Claude / Antigravity。
- **中心服务层（`apps/im-server`）**：
  - `apps/im-server/src/control-routes.ts`、`control.ts`、`configuration-input.ts`、`agent-creation.ts`、`agent-settings.ts`、`catalog-reads.ts`：负责节点引擎热更新路由、刷新路由、5 分钟能力目录缓存与 Agent `worker_policy` 持久化及 `revoked_runtimes` 计算。
- **多端客户端与 Desktop 宿主层（`apps/desktop`、`src/IM/frontend`、`src/IM/ios`）**：
  - `apps/desktop/src/host_server.rs`：承载 `/desktop/v1/local-node/*` 本地环回管理接口并调用 `apps/node local-admin`。
  - `src/IM/frontend/src/features/settings/nodes/node-runtime-settings-section.tsx` 与 `src/IM/frontend/src/desktop/desktop-local-computer-card.tsx`：迭代静态 `workerRuntimes` 渲染引擎勾选列表。
  - `src/IM/frontend/src/features/settings/agents/worker-policy-field.tsx`、`agent-work-api.ts`、`agent-work-panel.tsx`、`agent-work-delegation.tsx`、`src/IM/frontend/src/features/chat/components/agent-activity-popover.tsx`：硬编码 `RUNTIME_LABELS` / `workerRuntimeNames` 4 项字典，且 Work 视图与活动弹窗不加载节点能力目录。
  - `src/IM/ios/NanoIM/Features/Agents/AgentModels.swift`（`WorkerRuntimeOrder.all`）、`AgentWorkModels.swift`、`AgentWorkerPolicyView.swift`、`AgentDelegationView.swift`、`src/IM/ios/NanoIM/Features/Me/NodeRuntimeSettingsView.swift`：Swift 模型本身已按 `String` 解码，但 `WorkerRuntimeOrder.all` 过滤了非内置 4 项，且 `NativeHTTPValidation.js` 含 4 值封闭枚举校验。

### 既有约束

- **架构红线（`AGENTS.md` / `SPEC.md`）**：仅 `packages/dsh-integration` 通过公开 exports 接入 DSH；`apps/node` 经 `@nano/dsh-integration/client` 通信；PA / Channels / IM 不 import DSH；禁止恢复旧 Python Kernel 或新增内核 HTTP 服务。
- **无 Shell 命令注入**：本地自定义 ACP 命令在**运行期与探测期**均必须以字面 `command` + `args[]` 直接 `spawn`（严禁 `shell: true`；Windows `.cmd/.bat` 统一复用无 `shell: true` 的安全 `cmd.exe /d /v:off /s /c` 包装并拒绝含换行/控制符的非法参数）。
- **双端 Fingerprint 严格一致**：`packages/product-contracts/src/configuration.ts` 与 `apps/im-server/src/control.ts` 对 `worker_policy`（含 `acp:<slug>` 键）必须共享同一规范化顺序与 `null` 省略语义，存量 Agent 回执 100% 兼容。
- **Prompt Cache Prefix 稳定**：`delegate_worker` / `read_worker` 工具 JSON schema 与静态系统提示词段不得随节点增删自定义 ACP 引擎或模型刷新而抖动；动态引擎清单继续通过 `runtime-context` 通道注入。
- **零阻塞常规能力读与单写者**：常规 `node.capabilities.resolve` / `agent.capabilities.resolve` 必须秒回缓存，不得同步阻塞等待 CLI 探测；`apps/node` 是 `config.yaml`、`acp-worker-secrets.json` 与 `worker-models-cache.json` 的唯一写入 owner。
- **安全与非破坏性边界**：`<ownerRoot>/acp-worker-secrets.json` 纳入 Layer 1 文件/附件守卫禁止 Agent 读盘外发；敏感自定义环境变量明文绝不经 IM/前端回传、绝不进入模型上下文、审批卡或持久化工作轨迹；修改/关闭/删除自定义 ACP 引擎绝不强杀正在运行的既有 Worker；`session/resume` 不可用或失败时绝不静默降级为 `session/new`；`single_thread` 模式仍禁止 `worker_policy`。

### 可复用能力

- **`drivers.ts:antigravity()`（抽取复用）**：已完整实现 ACP v1 `stdio` JSON-RPC 握手、`session/new`、`session/resume`、`session/prompt`、`session/cancel`、`session/request_permission`、`session/update`（消息、工具起止、`usage_update`、`config_option_update`）与首条 prompt 指令拼接 fallback。抽离为共享 `acp-driver.ts` 同时服务 `antigravity` 与所有 `acp:<slug>`。
- **`worker-models.ts:probeAntigravityModels()`（抽取复用并加固）**：抽离为共享 `probeAcpV1Models()`，复用 `WorkerModelCatalogManager` 的单飞锁与落盘缓存，并补齐无 `shell: true` 的 Windows 批处理包装与配置指纹校验。
- **`SecretRedactionRegistry`（`packages/dsh-integration/src/credentials/redaction.ts`，独立实例化复用）**：直接复用该类为每个自定义 ACP Worker（及每次节点探测）创建**独立作用域实例**，在外部 Worker 全部出口（`onDetail`、`onReport`/`onEnd`/`workerReportBridge`、`askWorkerOwner`、`CliProcess` stderr、`inspector` 与 `probeAcpV1Models`）做原文/`encodeURIComponent`/JSON 转义精确脱敏，同时不污染同分区其他无关 Agent。
- **`credentials/guard.ts`（直接扩展）**：向 `CredentialGuardOptions` 与 `isProtectedCredentialTarget()` 注册 `<ownerRoot>/acp-worker-secrets.json`，复用现有文件/搜索/附件三层拦截能力。
- **`approval.ts:bindWorker()` 与 `WorkerPermissions`（直接复用并扩展判定）**：将 `row.runtime === 'antigravity'` 扩展为 `usesHostAutoReview(row.runtime)`，让所有 `acp:<slug>` 接入宿主 Auto 分类器、主人私聊单次放行审批卡与无人值守 fallback。
- **`workerReportBridge`（`report-bridge.ts`，直接复用）**：已使用 `process.execPath` 绝对路径提供 `nano-parent` / `nano-computer` / `nano-tools` 三个 stdio MCP 桥接服务，可直接通过 ACP `session/new` / `session/resume` 的 `mcpServers` 注入。
- **现有节点热更新与 Desktop 本地桥接链路（`node.runtime_settings.update` / `local-bridge.ts` / `CatalogReads`，直接扩展）**：沿用既有的节点在线/更新门禁、IM 缓存失效、多分区扇出与 Desktop 停机直写降级机制。

### 相关历史

- `feat-788`（已归档）：接入 Antigravity CLI ACP v1 一级 Worker 驱动，确立了 ACP v1 `stdio` 握手、宿主 Auto 分类、拒绝静默回退 `session/new` 与隔离 `TMPDIR` 等基线。
- `feat-797`（已归档）：建立外部 CLI Worker 权限审批桥接与主人 Nano IM 私聊单次放行审批卡机制。
- `feat-817`（已归档）：建立 `read_worker` 跨运行时只读观测与本地持久化历史。
- `feat-845`（已归档）：建立节点多选 `gateway.worker_runtimes`、Agent `worker_policy` 渐进披露配置、零 Token 模型探测缓存与 `delegate_worker(action="list_runtimes")` 动态派发选择。
- `feat-908`（已归档）：引入 `SecretRedactionRegistry` 全出口精确值脱敏与 Layer 1 `credentials/guard.ts` 路径守卫底座。

## 架构总览

改动前，系统仅支持 4 个编译期写死的 `WorkerRuntime` 枚举值（`dsh`、`codex`、`claude`、`antigravity`），ACP v1 协议逻辑与 Antigravity 专属假设耦合在单函数内，节点与前端无法新增本地自定义 ACP 命令。改动后形成“**命名空间动态 Runtime 契约（含 `runtime_display_name` 快照）→ 节点本地自定义 ACP 元信息与受保护密文分离热管理 → 共享 ACP v1 探测与执行驱动（含宿主审批与 Worker 级全出口脱敏）→ 全端动态消费与多端同步**”闭环：

```mermaid
flowchart LR
  subgraph Clients["客户端 (Web / Desktop / iOS)"]
    WebNode["Web 节点详情抽屉 & Desktop 这台电脑<br/>(共用 CustomAcpWorkersEditor 弹窗)"]
    AgentUI["Global/PA Agent 设置 & Work 视图<br/>(动态 display_name + 快照回退)"]
    IosUI["iOS 端 (动态展示/选用<br/>无本地命令 CRUD)"]
  end

  subgraph IM["IM Server (apps/im-server)"]
    AcpApi["PUT/DELETE /im/v1/nodes/:id/acp-workers/:rt<br/>+ 既有 runtime-settings / refresh"]
    Cap["CatalogReads + Agent 配置与 Work 快照"]
  end

  subgraph DesktopHost["Desktop 宿主 (apps/desktop)"]
    HostApi["POST /desktop/v1/local-node/acp-workers/upsert|delete<br/>(静态路由 → local-admin / local-bridge)"]
  end

  subgraph Node["Node 守护进程 (apps/node)"]
    Cfg["NodeConfiguration (唯一写者)<br/>config.yaml: gateway.acp_workers[]<br/>acp-worker-secrets.json (0600)"]
    Prober["WorkerModelCatalogManager<br/>共享 probeAcpV1Models() + 指纹缓存"]
    Fanout["runtime.workers.catalog.updated<br/>+ node.capabilities.changed"]
  end

  subgraph Runtime["多分区执行层 (packages/dsh-integration)"]
    Pol["WorkerPolicyResolver & global-mode<br/>静态 string schema + 动态 runtime-context"]
    AcpDrv["共享 ACP v1 Driver (acp-driver.ts)<br/>Antigravity 预设 + 通用 acp:&lt;slug&gt;"]
    Safe["Approval (Host Auto + Owner Card)<br/>+ Per-Worker SecretRedactionRegistry<br/>+ Layer 1 Guard (acp-worker-secrets.json)"]
  end

  WebNode -->|远程节点| AcpApi --> Cfg
  WebNode -->|本机 Desktop| HostApi --> Cfg
  AgentUI <--> Cap
  IosUI <--> Cap
  Cfg --> Prober --> Fanout
  Fanout --> Cap
  Fanout --> Pol --> AcpDrv --> Safe
```

## 关键决策

### 1. 采用 `acp:<slug>` 命名空间扩展 `WorkerRuntime` 并补充 `runtime_display_name` 快照，保持内置引擎与静态工具前缀零破坏
- **理由**：保留 `dsh`、`codex`、`claude`、`antigravity` 为内置保留 ID，所有本地自定义 ACP 引擎使用统一前缀 `acp:<slug>`（`slug` 匹配 `/^[a-z0-9][a-z0-9._-]{0,63}$/`，与内置 ID 永不冲突）。共享契约导出 `workerRuntimeSchema` 与 `externalCliWorkerRuntimeSchema`，重新生成 Rust/Swift/JS 校验文件。`delegate_worker` 工具 JSON schema 中 `runtime` 改为 `type: 'string'`，同步更新 `read_worker` 静态工具描述覆盖自定义 ACP 引擎，确保增删自定义 ACP 引擎时静态工具定义和系统提示词前缀 100% 稳定。同时在 `WorkerRecord`、`RuntimeWorkerChange`、`WorkWorkerFields`、Work HTTP DTO 与 `WorkerPermissionRequest.worker` 上补充可选 `runtime_display_name?: string` 快照，解决非拥有者协作成员在活动弹窗/Work 视图无法读取节点能力目录、以及自定义引擎改名或删除后历史记录退化为裸 ID 的问题。
- **拒绝备选**：允许任意自由字符串作 runtime ID（易与未来内置引擎冲突）；或仅依赖 Web/iOS 现场拉取节点能力目录反查 `display_name`（协作成员无权读目录，且删除引擎后会丢失名称）。
- **风险**：前端/iOS 遗漏 4 项静态 `Record<WorkerRuntime, ...>` 或过滤列表；缓解：将前端字典改为 `Partial<Record<...>>` + 目录/快照联合解析函数，iOS 移除 `WorkerRuntimeOrder.all` 截断过滤，补齐跨端单测。

### 2. 自定义 ACP 元信息与环境变量密文分离存储，纳入 Layer 1 文件守卫并以 Worker 级 `SecretRedactionRegistry` 接通全部外部出口
- **理由**：
  - **分离存储与 Layer 1 路径守卫**：`~/.nanoassistant/config.yaml` 的 `gateway.acp_workers[]` 仅保存非敏感定义（`id`、`display_name`、`command`、`args`、`mode?`、`env_keys`）；UI/RPC 写入的环境变量明文单独持久化在 `<ownerRoot>/acp-worker-secrets.json`（POSIX `0600`，Windows 沿用当前用户专属目录 ACL，由 `NodeConfiguration` 串行队列单写者原子写回）。将该文件路径注册到 `packages/dsh-integration/src/credentials/guard.ts` 的 `isProtectedCredentialTarget()`（Layer 1 守卫），阻止同节点任意 DSH Agent 通过文件读、目录搜索或 `send_message(local_files=...)` 读取或外发该文件。IM 接口、能力快照与前端表单永远不返回明文，仅返回 `env_keys: string[]`，更新采用数组形态三态补丁 `env_updates?: Array<{ key: string; value: string | null }>`（省略键保持原密文、`string` 覆写、`null` 删除）；同时兼容无头运维手写 `config.yaml` 的 `env`（优先取 `acp-worker-secrets.json`，缺失键回退读取手写 `env`）。
  - **Worker 级作用域脱敏与全出口接线**：为避免用户配置的非敏感常规环境变量（如 `NODE_ENV=production`、`API_BASE_URL=https://...`）污染同分区其他无关 Agent 的正常文本，**不将自定义 ACP 环境变量写入分区共享 `SecretRedactionRegistry`**，而是为每个自定义 ACP Worker 实例（以及每次 `probeAcpV1Models()` 调用）创建**独立的 `SecretRedactionRegistry` 实例**，注册该 Worker 全部非空自定义环境变量值（沿用既有 `MIN_SECRET_LENGTH = 6` 阈值以防短字符误伤普通词元，而短值依然永不经 API/UI/上下文主动输出）。将该 Worker 专属脱敏器接通外部 Worker 全部 6 个出口：
    1. `manager.ts` `onDetail` 写入 `pending`（同步至 IM Work 视图）及 `history` 持久化表前（与正则 `redactSecrets()` 叠加）；
    2. `manager.ts` `onReport`、`onEnd` 及 `workerReportBridge`（`send_message` 回报）进入 `deliver()` 写入 `latestReport`/`latestError` 与唤醒父 Agent 前；
    3. `index.ts` `askWorkerOwner` 组装主人私聊审批卡 `summary`/`reason` 前；
    4. `manager.ts` `start()`/`activate()` 异常及 `CliProcess` stderr 退出诊断文本；
    5. `apps/node/src/worker-models.ts` `probeAcpV1Models()` 错误/诊断详情落盘缓存与返回前；
    6. `inspector.ts` `read_worker` 读取输出时的纵深防御脱敏。
- **拒绝备选**：把自定义 env 全部注册进分区共享 `SecretRedactionRegistry`（会误把其他 Agent 的常见 URL 或环境变量值替换成 `[redacted]`）；或放任 `acp-worker-secrets.json` 未纳入 Layer 1 路径守卫（存在同节点读盘窃密风险）。
- **风险**：节点经本地匿名 stdio `runtime.workers.catalog.updated` 将已解析 env 下发给本机 DSH 分区子进程；缓解：该通道仅限本机父子进程内存与匿名 stdio，不落盘、不经 IM，且永不拼入任何模型提示词或工具返回。

### 3. Desktop 本地 HTTP 沿用静态 `POST` 路由并让 `render-desktop-local.ts` 与 `env_updates` 数组无缝对齐代码生成
- **理由**：`packages/product-contracts/src/desktop-http.ts` 的 `Method` 仅支持 `'GET' | 'POST' | 'PUT' | 'ANY'` 且 `generate-desktop-http.ts` 生成的 query-rejection 中间件按静态路径字面量匹配；同时 `scripts/render-desktop-local.ts` 仅支持白名单 JSON Schema 关键字，不支持对象形态 `additionalProperties`（`z.record`）或任意 `pattern`。因此：
  - Desktop 本地环回接口沿用既有静态路径风格，新增两个静态 `POST` 路由：
    - `POST /desktop/v1/local-node/acp-workers/upsert`（JSON body 传 `runtime_id` 及配置字段）
    - `POST /desktop/v1/local-node/acp-workers/delete`（JSON body 传 `{ runtime_id }`）
  - 统一在 IM HTTP 与 Desktop Local 契约中将 `env_updates` 表达为确定结构数组 `Array<{ key: string; value: string | null }>`（零 `z.record`，两端 Schema 完全一致，且兼容 `render-desktop-local.ts`）。
  - 在 `scripts/render-desktop-local.ts` 中新增对 `maxLength` 以及固定内置格式 `pattern`（通过内置纯 Rust ASCII 谓词函数校验 `^acp:[a-z0-9][a-z0-9._-]{0,63}$`，不引入任何新 Cargo 依赖）的支持，确保 `scripts/generate-desktop-http.ts` 与 `scripts/generate-client-contracts.ts` 一次生成通过且 Rust/Swift/JS 三端严格一致。
- **拒绝备选**：为了单条路由强行改造 `desktop-http.ts` 引入 `:param` 路由与 `DELETE` 方法，或在 `desktop-local-wire.ts` 中使用 `z.record` 后手改生成的 Rust 文件（违背禁止手改生成产物约束）。

### 4. 抽离共享 ACP v1 Driver 并加固探测/Windows 启动、非 JSON stdout 容错与配置指纹缓存
- **理由**：将 `drivers.ts:antigravity()` 抽离为 `acp-driver.ts`（`runAcpV1Worker()`），同时服务内置 `antigravity`（全部既有行为 100% 不变）与通用 `acp:<slug>`：
  - **无 `shell: true` 的跨平台路径解析与启动**：抽出共享的 Windows 批处理安全包装与路径解析器（`worker-executable.ts` 扩展支持显式绝对/相对路径及已带 `.exe`/`.cmd`/`.bat` 后缀的命令），同时用于 `CliProcess` 与 `apps/node/src/worker-models.ts:spawnForProbe()`，彻底消除探测期的 `shell: true` 注入风险。
  - **Opt-in 非 JSON stdout 容错**：为 `CliProcess` 增加 `ignoreNonJsonStdout?: boolean`（默认 `false` 保持 `codex`/`claude`/`antigravity` 严格协议解析；通用 `acp:<slug>` 与 `probeAcpV1Models()` 设为 `true`），对小众 CLI 启动期输出到 stdout 的纯文本 banner/日志行忽略解析并记入有界脱敏诊断缓冲，异常退出时附带脱敏诊断，不再因单行启动日志直接杀进程。
  - **模式、指令、Skill 与恢复语义**：`acp:<slug>` 不要求 `auto` 模式（未填 `mode` 沿用目标默认模式；显式填 `mode` 时校验支持并调用 `session/set_mode`，不支持则明确报错）；首条 `session/prompt` 前置拼接 `options.instructions`；`cli-skills.ts` 为 `acp:<slug>` 注入有界 8 KiB 的项目/全局/内置 Skill 索引（排除 `root_only` 与未授权 `computer_use`，不传 Claude 专属 `--add-dir`），弥补小众 ACP Agent 通常不原生扫描 `.agents/skills/` 的短板；续派已有 `sessionId` 时检查 `sessionCapabilities.resume` 并调 `session/resume`，不支持或失败立即关闭报错，绝不静默降级为 `session/new`。
  - **宿主 MCP 与审批**：`identifyHostedAcpTool()` 扩展安全匹配常见 MCP 工具命名变体（`mcp_${server}_${tool}`、`mcp__${server}__${tool}`、`${server}.${tool}`、`${server}/${tool}` 及 `invoke_mcp_tool` 代理形式，保持严格的 `kind !== 'execute'` 与禁止 shell 参数冲突检查）；其余权限请求经 `approval.ts:bindWorker()` 走宿主 Auto 审核 + 主人私聊单次放行审批卡。
  - **探测缓存配置指纹与分类状态**：`WorkerModelsCacheFile` 为自定义 ACP 条目增加 `config_fingerprint`（`command` + `args` + `mode` + `env` 哈希，不含明文）与结构化 `probe_outcome`（`'ready' | 'no_models' | 'not_found' | 'auth_required' | 'handshake_failed' | 'timeout'`）及脱敏 `probe_detail`。修改 `args`/`mode`/`env` 自动失效旧缓存；常规 `snapshot()` 据 `probe_outcome` 准确区分：
    - `'ready'`：`available: true`、`model_probe_status: 'ready'`；
    - `'no_models'`（握手成功但未上报模型）：`available: true`、`model_probe_status: 'unavailable'`、`detail` 说明默认跟随引擎自身模型；
    - `'not_found' | 'auth_required' | 'handshake_failed' | 'timeout'`：`available: false`、`model_probe_status: 'unavailable'`、`detail` 给出分类原因与终端登录引导。
- **拒绝备选**：继续用 `resolved_path` 单一字段判断缓存有效性（改参数/env 后无法失效）；或沿用 `spawnForProbe` 的 `shell: true`（存在 Windows 批处理参数注入漏洞）。

### 5. 补齐动态 `runtime-context` 与 `CustomAcpWorkersEditor` 交互及 Desktop 脏状态协同
- **理由**：
  - **动态 `runtime-context`（`policy.ts`）**：修复两个既有盲区：① 只要 `allowed` 中包含任意 `acp:<slug>` 或存在不可用引擎，即便 `allowed.length === 1` 且无模型列表，也输出 `nano-worker-runtimes`，确保主 Agent 始终看到 `<runtime_id> (<display_name>)` 映射；② 不可用行输出脱敏后的真实 `entry.detail` 摘要，替换硬编码的 `CLI not found on node`；③ `AvailableWorkerSummary` 与 `WorkerRuntimeDiscoveryItem` 补充可选 `display_name`。
  - **Web/Desktop 共享编辑交互与状态协同**：详见下方「界面信息组织与关键交互决定」小节，明确使用独立 Modal Dialog、逐行字面参数输入、三态掩码 env 控件，并在 Desktop 局部热同步引擎列表而不覆盖未保存草稿。
  - **单 Milestone（`M1-local-acp-worker-runtimes`）**：保持单垂直闭环交付，不按前后端横切拆分。

## 接口与数据流

### 1. 共享契约（`packages/product-contracts`）

```ts
// packages/product-contracts/src/worker-runtimes.ts
export const builtinCliWorkerRuntimes = ['codex', 'claude', 'antigravity'] as const;
export const cliWorkerRuntimes = builtinCliWorkerRuntimes; // 向后兼容别名
export const builtinWorkerRuntimes = ['dsh', ...builtinCliWorkerRuntimes] as const;
export const workerRuntimes = builtinWorkerRuntimes; // 向后兼容别名

export const CUSTOM_ACP_RUNTIME_PREFIX = 'acp:';
export const CUSTOM_ACP_SLUG_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
export type CustomAcpWorkerRuntime = `acp:${string}`;
export type ExternalCliWorkerRuntime = (typeof builtinCliWorkerRuntimes)[number] | CustomAcpWorkerRuntime;
export type WorkerRuntime = 'dsh' | ExternalCliWorkerRuntime;

export interface CustomAcpWorkerMetadata {
  command: string;
  args: string[];
  mode?: string | null;
  env_keys: string[]; // 仅键名，永不含明文值
}

export interface CustomAcpEnvUpdate {
  key: string;
  /** string=新增或覆写，null=清除；未出现的既有键保持原密文不变。 */
  value: string | null;
}

export interface CustomAcpWorkerUpsertInput {
  display_name: string;
  command: string;
  args: string[];
  mode?: string | null;
  env_updates?: CustomAcpEnvUpdate[];
  /** 新增时默认 true；编辑时省略则保持原启用状态。 */
  enable?: boolean;
}

export interface WorkerRuntimeCatalogItem {
  runtime: WorkerRuntime;
  display_name?: string;          // 内置引擎可选，acp:<slug> 必填
  source?: 'builtin' | 'custom_acp';
  acp?: CustomAcpWorkerMetadata;  // 仅 source === 'custom_acp' 时返回
  enabled: boolean;
  available: boolean;
  resolved_path: string | null;
  detail: string;
  model_probe_status: WorkerModelProbeStatus;
  default_model: string | null;
  models: WorkerModelOption[];
  checked_at: string | null;
}
```

- **Work 与审批快照扩展**：`WorkerRecord`、`RuntimeWorkerChange`、`WorkWorkerFields`、`im-work-http.ts`（`workSession`/`delegationNode`/`activitySession`）、`WorkerPermissionRequest.worker` 与 iOS `AgentWorkModels.swift` 新增可选字段 `runtime_display_name?: string`，由节点在派工/审批时写入（自定义 ACP 填配置 `display_name`，内置引擎可省略），前端与 iOS 按 `runtime_display_name ?? catalogDisplayName ?? builtinLabel ?? runtime` 渲染。
- **规范化规则**：`normalizeNodeWorkerRuntimes(input, legacy?, allowedCustomIds?)` 按内置固定顺序（`dsh`, `codex`, `claude`, `antigravity`）在前、合法 `acp:<slug>` 按字典序去重在后排列；节点权威校验时额外检查所有 `acp:<slug>` 必须存在于当前 `gateway.acp_workers[]`。
- **代码生成**：扩展 `scripts/render-desktop-local.ts` 支持 `maxLength` 与 `acp:<slug>` 纯 Rust ASCII 谓词后，运行 `pnpm exec tsx scripts/generate-client-contracts.ts` 与 `pnpm exec tsx scripts/generate-desktop-http.ts`，确保 `apps/desktop/src/generated_desktop_http.rs`、`generated_desktop_local.rs`、`generated_contracts.rs`、`src/IM/ios/NanoIM/Client/GeneratedContracts.swift` 与 `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js` 全量同步且无手改。

### 2. 节点本地存储与内部运行态传递

- **配置文件（`~/.nanoassistant/config.yaml`）**：
  ```yaml
  gateway:
    worker_runtimes:
      - dsh
      - acp:my-agent
    acp_workers:
      - id: acp:my-agent
        display_name: My Agent
        command: /usr/local/bin/my-agent
        args: ["--acp"]
        mode: null
        env_keys: ["MY_AGENT_API_KEY"]
  ```
- **受保护密文文件（`<ownerRoot>/acp-worker-secrets.json`，`0600`，纳入 Layer 1 `credentials/guard.ts` 拦截）**：
  ```json
  { "version": 1, "workers": { "acp:my-agent": { "MY_AGENT_API_KEY": "..." } } }
  ```
- **探测缓存文件（`<ownerRoot>/worker-models-cache.json`）**：在 `CachedWorkerModelEntry` 增补可选 `config_fingerprint?: string`、`probe_outcome?: 'ready' | 'no_models' | 'not_found' | 'auth_required' | 'handshake_failed' | 'timeout'` 与脱敏 `probe_detail?: string`。
- **Node → DSH 分区（私有匿名 stdio `initialize` & `runtime.workers.catalog.updated`）**：随 `workerCatalog` 与 `workerRuntimes` 一并下发 `acpWorkers: ResolvedAcpWorkerLaunchConfig[]`（含 `id`、`display_name`、`command`、`args`、`mode` 与本机已解析 `env`），仅存于本机父子进程内存与匿名 stdio，永不返回给 IM 或客户端。

### 3. 控制面 HTTP & Relay / Local Bridge 接口

| 入口 | 协议与路径 | 节点执行器 | 语义与返回 |
|---|---|---|---|
| Web / 远程节点新增或修改 | `PUT /im/v1/nodes/:node_id/acp-workers/:runtime_id` | Relay RPC `node.acp_workers.upsert` | 校验节点拥有者、在线态、非升级中与参数合法性；节点原子写配置+密文、热更新全分区、受控超时（≤8s）探测该引擎并使 IM 节点缓存失效；返回 `{ node_id, worker_runtimes, catalog_item }`（不含 env 明文） |
| Web / 远程节点删除 | `DELETE /im/v1/nodes/:node_id/acp-workers/:runtime_id` | Relay RPC `node.acp_workers.delete` | 若删后会导致节点开放引擎为空返回 422 提示先启用其他引擎；否则原子移除配置、密文与 `worker_runtimes` 引用，不强杀既有运行中 Worker；返回 `{ node_id, worker_runtimes }` |
| Desktop 本机新增或修改 | `POST /desktop/v1/local-node/acp-workers/upsert`（静态路径 + JSON body 含 `runtime_id`） | `local-admin acp-worker-upsert` → 节点在线经 `local.acp_workers.upsert` 桥接热生效，停机直写落盘并直探 | 同上，返回最新 `worker_runtimes` 与 `catalog_item`，不触发节点重启 |
| Desktop 本机删除 | `POST /desktop/v1/local-node/acp-workers/delete`（静态路径 + JSON body 含 `{ runtime_id }`） | `local-admin acp-worker-delete` → 节点在线经 `local.acp_workers.delete` 桥接热生效，停机直写落盘 | 同上，不触发节点重启 |
| 既有启用/停用 & 模型刷新 | `PATCH /im/v1/nodes/:node_id/runtime-settings`、`POST /im/v1/nodes/:node_id/workers/refresh`、`PUT /desktop/v1/local-node/config`、`POST /desktop/v1/local-node/refresh-workers` | 沿用既有通道 | 直接支持 `acp:<slug>` 开关与并发零 Token 探测 |

### 4. 主流程时序图（配置 → 探测 → 派工 → 审批与 Worker 级脱敏）

```mermaid
sequenceDiagram
  actor Owner as 节点拥有者
  participant UI as Web 节点详情 / Desktop 本机卡片
  participant Edge as IM Server / Desktop Host
  participant Node as apps/node (唯一写者)
  participant Part as dsh-integration 分区
  participant ACP as 本地自定义 ACP v1 进程

  Owner->>UI: 在弹窗添加本地 ACP (名称/命令/逐行参数/可选模式/env_updates)
  UI->>Edge: PUT /im/.../acp-workers/:rt 或 POST /desktop/.../upsert
  Edge->>Node: node.acp_workers.upsert / local.acp_workers.upsert
  Node->>Node: 原子写 config.yaml + acp-worker-secrets.json (0600)
  Node->>ACP: probeAcpV1Models (无 shell:true + 专属 env + 独立脱敏器, ≤8s)
  ACP-->>Node: initialize(v1) + session/new (configOptions / modes)
  Node->>Node: 写入含 config_fingerprint & probe_outcome 的脱敏缓存
  Node->>Part: runtime.workers.catalog.updated (catalog + acpWorkers)
  Node-->>Edge: 返回 catalog_item (仅 env_keys) + worker_runtimes
  Edge-->>UI: 局部更新引擎列表 (保留 Desktop 未保存草稿)

  Note over Part,ACP: 派工、审批与 Worker 级全出口脱敏
  Part->>Part: resolveWorkerDispatch 校验 acp:my-agent 并记录 runtime_display_name 快照
  Part->>Part: 创建该 Worker 专属 SecretRedactionRegistry 并注册专属 env 值
  Part->>ACP: spawn(command, args, env) → initialize(v1) → session/new(mcpServers)
  opt 配置了 mode
    Part->>ACP: session/set_mode(modeId)
  end
  Part->>ACP: session/prompt (首条拼接 instructions + Skill 索引 + 文本)
  ACP->>Part: session/request_permission (普通动作)
  Part->>Part: approval.bindWorker → 宿主 Auto 审核
  opt 需要人工确认 (有人值守)
    Part->>Owner: 脱敏后的 Nano IM 私聊单次放行审批卡 (含 runtime_display_name)
    Owner-->>Part: 允许/拒绝
  end
  Part-->>ACP: selected(allow_once / reject_once)
  ACP-->>Part: session/update + result (全 6 出口经 Worker 专属脱敏器脱敏)
```

### 5. 界面信息组织与关键交互决定（现有 UX Grounding）

本改动在 Web「设置 → 电脑 → 节点详情抽屉」（`src/IM/frontend/src/features/settings/nodes/node-runtime-settings-section.tsx`）与 Desktop「这台电脑」高级运行设置区（`src/IM/frontend/src/desktop/desktop-local-computer-card.tsx`）既有引擎列表上做局部增量扩展，不重塑整页布局，因此跳过独立 HTML 原型，直接锁定以下 4 项核心交互决定：

1. **承载形态与阅读路径**：
   - 在既有「开放的后台执行引擎」多选列表中，自定义 ACP 引擎与 4 个内置引擎采用一致的行高与卡片结构并列展示（显示 `display_name`、`acp:<slug>` 副标、可用性状态徽章、已发现模型摘要），每行右侧附轻量「编辑 / 删除」操作按钮；列表底部紧邻操作区放置次级按钮「+ 添加本地 ACP 引擎」。
   - 新增与编辑统一在**独立 Modal Dialog（`CustomAcpWorkerModal`，宽 `480–560px`，内部纵向滚动，底部固定取消/保存按钮）**中完成，不在窄抽屉（`NodeDrawer`）或折叠网格卡片内原地展开多层表单，保证窄屏与桌面视口均无挤压拥挤。
2. **字面 `args[]` 输入控件**：
   - 启动参数采用**逐行多行输入（每行对应 `args[]` 一个字面元素）**并配明确辅助说明「每行一个参数，直接按字面传递，支持含空格路径，不经 Shell 展开」；保存时按行拆分为 `string[]`（过滤纯空行，保留行内合法空格），彻底杜绝按空格拆错路径参数的问题。
3. **三态掩码环境变量编辑**：
   - 已有环境变量在弹窗内按行展示：`键名（只读）` + `已配置（已隐藏）`状态徽章 + 「覆写」/「删除」操作；点击「覆写」原地展开空白密码输入框输入新值（永不把 `••••` 当提交值），点击「删除」切换为待清除删除线态并可点「撤销」。
   - 底部提供「+ 添加环境变量」新增 `键名 + 密码框值` 行；提交时仅将实际新增、覆写或标记删除的键序列化为 `env_updates: Array<{ key, value }>`，未触碰的既有键不发送、节点原样保留其密文。
4. **与 `DesktopLocalComputerCard` 脏表单状态协同**：
   - `DesktopLocalComputerCard` 底部「保存」负责代理、全局环境变量、审批模型与开放引擎多选；而 Modal 内的「添加/编辑/删除本地 ACP 引擎」属于即时热生效原子操作。
   - 当 Modal 成功新增、编辑或删除一个自定义 ACP 引擎时，卡片回调**仅局部更新** `workerCatalog` 列表，并在本地 `selectedWorkerRuntimes` 草稿中按需追加新启用的 `runtime_id` 或剔除被删除的 `runtime_id`，**严禁重置或覆盖用户尚未保存的代理、全局环境变量、审批模型或其他引擎勾选草稿**；若在节点离线/升级中，弹窗触发按钮同步禁用并提示原因。

### 6. Agent Context Engineering 影响与随包内置 Skill 同步

- **Consumer**：Global / PA 根主 Agent（决定是否及向哪个引擎派工与观测）、自定义 ACP Worker 子进程（接收角色说明、Skill 索引与任务材料）、宿主 Auto 审批分类器（审查自定义 ACP Worker 动作）。
- **Context Lifecycle**：
  - **Before**：`delegate_worker` 工具 schema 中 `runtime` 为 4 值静态 `enum`；`read_worker` 工具描述仅列举 `(DSH, Codex, Claude, Antigravity)`；`runtime-context`（`nano-worker-runtimes`，order `210`）在单引擎无模型时返回 `null`、不可用行硬编码 `CLI not found on node`；`AvailableWorkerSummary` / `WorkerRuntimeDiscoveryItem` 无 `display_name`；`cli-skills.ts` 仅对 `claude` 注入 `.agents/skills/` 索引；随包 Skill `nanoassistant-docs` 仅列举 3 个内置外部 CLI。
  - **After**：
    - `delegate_worker` 工具 schema 中 `runtime` 改为 `type: 'string'`、`read_worker` 静态工具描述补齐本地自定义 ACP 引擎说明；静态工具定义与 `nano-global-mode` 系统提示词前缀完全不随节点 ACP 增删变化，维持主会话 Prompt Cache Prefix 零漂移；
    - 动态 `runtime-context` 在允许集合包含任意自定义 ACP 引擎或存在不可用引擎时始终输出（即便仅 1 个无模型引擎），自定义行格式为 `- acp:<slug> (<display_name>) [default]: ...`，不可用行输出脱敏后的真实 `entry.detail`（区分找不到命令、未登录、握手失败与超时），`AvailableWorkerSummary` 与 `WorkerRuntimeDiscoveryItem` 同步携带 `display_name`；
    - 自定义 ACP Worker 首轮 prompt 前置注入精炼角色指令、`Disabled Skills` 与有界 8 KiB 的项目/全局/内置 Skill 索引（排除 `root_only` 与未授权 `computer_use`，不注入 Nano `MEMORY.md`、记忆工具或主 Agent 专属产品工具），经 `mcpServers` 注入 `nano-parent`（及授权时的 `nano-computer` / `nano-tools`）；
    - 同步更新随包内置 Skill `packages/personal-assistant/assets/skills/nanoassistant-docs/references/skills-tools-memory.md` 与 `web-im-and-agents.md`，统一口径说明节点可配置本地自定义 ACP v1 外部 CLI Worker 及其审批、Skill 与主 Agent 工具隔离边界。
- **Interactions & Validation**：
  - 单元/集成测试断言增删 `acp:<slug>` 前后 `delegate_worker` / `read_worker` 静态工具定义与系统提示词前缀字节完全一致；
  - 真实模型出站请求取证（见审查安排与 Runbook）：在隔离 `--profile daily` 栈中验证真实 LLM 收到动态 `runtime-context` 后，面对用户自然语言点名显示名、无模型引擎派发、未登录/不可用结构化拒绝清单、Worker 终局唤醒与 `read_worker` 时的实际理解与动作决策，并核对原始出站请求与轨迹中零环境变量明文泄露。

## 五端对齐矩阵

| 平台 | 处置方式 | 变更内容与验证投影 |
|---|---|---|
| `Web` | `native-sync` | 节点详情抽屉新增本地自定义 ACP 引擎管理（共享 `CustomAcpWorkerModal`，逐行参数、三态掩码 env、免重启生效与探测）；Agent 创建/编辑页「后台执行引擎」、Work 视图与活动弹窗改为动态展示 `runtime_display_name` / 目录 `display_name`；在隔离 Web 真实入口走查完整配置、派工、审批与脱敏旅程。 |
| `Desktop (macOS)` | `native-sync` | 复用 WebView 界面；`DesktopLocalComputerCard` 挂载同一 `CustomAcpWorkerModal` 并局部同步草稿状态，对接 `apps/desktop/src/host_server.rs` 新增静态路由 `POST /desktop/v1/local-node/acp-workers/upsert` 与 `POST /desktop/v1/local-node/acp-workers/delete`（热更新免重启，停机直写）；扩展 `render-desktop-local.ts` 并重新生成 `generated_desktop_http.rs` / `generated_desktop_local.rs`，验证 Rust `cargo check` 与本地桥接测试。 |
| `Desktop (Windows)` | `native-sync` | 与 `Desktop (macOS)` 共享相同前端与 Rust 宿主路由；扩展 `worker-executable.ts` 支持显式路径与已有后缀，探测与运行统一采用无 `shell: true` 的安全 Windows 批处理包装与用户目录密文读写；由单测覆盖 Windows 显式路径与批处理参数安全转义。 |
| `iOS` | `native-sync` | 重新生成 `GeneratedContracts.swift` 与 `NativeHTTPValidation.js` 放行 `acp:<slug>` 校验；更新 `AgentModels.swift`（移除 `WorkerRuntimeOrder.all` 截断过滤、优先展示目录 `display_name`）、`AgentWorkModels.swift`（解码可选 `runtime_display_name`）、`AgentWorkerPolicyView.swift`、`NodeRuntimeSettingsView.swift` 与 `AgentDelegationView.swift` 动态展示与选用节点已启用的 `acp:<slug>`；按首文档非目标，不在 iOS 端提供节点本地命令行/env 增删改管理入口。通过 Swift 编译与契约/解码单测验证。 |
| `Node (macOS / Windows / Linux)` | `native-sync` | `apps/node` 承载 `gateway.acp_workers[]` 配置、`acp-worker-secrets.json`（`0600`）单写者管理、`probeAcpV1Models()`（含指纹缓存与分类故障状态）、热更新与多分区扇出；`packages/dsh-integration` 抽离共享 `acp-driver.ts`、扩展 Layer 1 `credentials/guard.ts` 路径守卫、Worker 级 `SecretRedactionRegistry` 全 6 出口脱敏、宿主 Auto 审批与 `cli-skills.ts` 索引；`packages/personal-assistant` 将 `deletionSessionIds()` 改为排除所有非 `dsh` 外部 Worker。覆盖三系统路径与完整单元/集成测试。 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 编组 1：代码实现、契约一致性与 Agent Context 审查 | 1. 动态 `acp:<slug>` 契约、多端 codegen、`acp-worker-secrets.json` Layer 1 路径守卫、Worker 级全 6 出口脱敏、通用 ACP v1 Driver（含无 `shell: true`、非 JSON stdout 容错、无 `auto` 兼容、`session/resume` 严拒静默回退）与非破坏性删改是否严密；<br/>2. 真实模型在面对静态 `delegate_worker`/`read_worker` schema、动态 `runtime-context`（含显示名、单引擎无模型、真实不可用详情）与更新后的随包内置 Skill 时的实际理解与决策是否准确，且静态前缀无漂移、无密文泄露；<br/>3. delta-spec 与实现是否完全对齐。 | `change-code-review` + `agent-context-review`（合并同组，Gate 4 执行） | 1. 审查完整 git diff、生成契约、随包 Skill（`nanoassistant-docs`）改动、delta-spec 归并预览与全量单测/集成测试/编译证据（含缓存前缀稳定与 6 出口脱敏断言）；<br/>2. **复用编组 2 同一套隔离 `--profile daily` 运行栈与本地 ACP v1 实测夹具**，亲自读取真实模型出站请求日志（`llm_logs` / `.dsh-runtime` 原始轨迹，覆盖首次请求、按显示名点名派工、无模型引擎派发、不可用/未登录结构化拒绝后下一轮、Worker 终局唤醒与 `read_worker`），核实模型实际可见内容、前缀稳定性与决策质量。 |
| 编组 2：真实产品旅程与前端体验审查 | 1. 节点拥有者在 Web 节点详情抽屉新增/编辑/删除本地自定义 ACP 引擎（独立弹窗、逐行参数、三态掩码 env、热生效与分类错误诊断）的视觉组织与交互流畅度；<br/>2. Global/PA Agent 选用该引擎、实际派工给本地 ACP v1 进程、跨重启恢复续做（含不支持 `session/resume` 报错分支）、触发主人 Nano IM 私聊审批卡与查看 Work 轨迹（含 `runtime_display_name` 与密文脱敏）是否端到端跑通。 | `product-journey-review` + `frontend-experience-review`（合并同组，共享同一套隔离 `--profile daily` 栈，Gate 4 执行） | 在隔离 `--profile daily` 环境启动 IM + Node + Web，接入随测试提供的自包含本地 ACP v1 Node 脚本（真实 `stdio` JSON-RPC 进程，支持可配置模式、`session/resume` 开关、`configOptions` 开关、`session/request_permission` 与 env 回显测试），通过真实浏览器实测 Web 节点详情抽屉（含窄抽屉宽度）、Agent 设置页、聊天派工/审批卡/Work 视图与错误态交互，并在两个编组全部收口前保持隔离栈与轨迹原件活跃供编组 1 读取；Desktop 宿主与 iOS 复用编组 1 的 Rust/Swift 编译与单测证据。 |

## 契约层增量 (delta-spec)

- `gateway/spec.md`：更新 `Canonical Areas` 中 `Agent Capabilities` 索引摘要与计数（73 → 74），见 `docs/changes/feat-927-acp-worker-runtimes/specs/gateway/spec.md`。
- `gateway/agent-capabilities.md`：新增 Requirement「节点支持在线与本地管理自定义 ACP v1 执行引擎、密文隔离与零 Token 探测」，并与既有节点引擎开放/热更新及 Agent 引擎策略三条 Requirement 建立显式衔接，见 `docs/changes/feat-927-acp-worker-runtimes/specs/gateway/agent-capabilities.md`。
- `gateway/global-agent.md`：修订 `read_worker` 与 `delegate_worker` 两条 Requirement（完整保留全部仍适用既有 Scenario），将覆盖范围扩展至 `acp:<slug>`、补充动态上下文展示名与不可用详情规则及不支持 `session/resume` 严拒静默新建会话的保证，见 `docs/changes/feat-927-acp-worker-runtimes/specs/gateway/global-agent.md`。
- `gateway/tool-approval.md`：修订 `Scenario: 外部 worker 的 Auto 请求`（保留其余既有 Scenario），将本地自定义 ACP v1 引擎纳入宿主 Auto 审核、主人 Nano IM 私聊单次放行卡与交互提问转父级规则且不强求 `auto` 模式，见 `docs/changes/feat-927-acp-worker-runtimes/specs/gateway/tool-approval.md`。
- `im/agents-nodes.md`：修订节点详情抽屉与 Global / PA Agent「后台执行引擎」两条 Requirement（完整保留既有 Scenario），覆盖本地自定义 ACP 引擎在线增删改、三态脱敏环境变量管理及动态 `runtime_display_name` 呈现，见 `docs/changes/feat-927-acp-worker-runtimes/specs/im/agents-nodes.md`。
- `im/desktop-client.md`：锚定 canonical Requirement `Desktop 提供本机节点运行状态、运行日志与本机专属配置的图形化管理`（完整保留 4 条既有 Scenario 全部既有条款），在配置修改 Scenario 中增量扩展本地自定义 ACP 引擎热更新与停机直写能力，见 `docs/changes/feat-927-acp-worker-runtimes/specs/im/desktop-client.md`。
- `im/ios-client.md`：修订 iOS Agent 后台执行引擎与设备详情引擎管理两条 Requirement（完整保留既有条款），覆盖对节点已启用 `acp:<slug>` 的动态展示、选用与 `runtime_display_name` 显示，并明确不在手机端提供本地命令/env 管理，见 `docs/changes/feat-927-acp-worker-runtimes/specs/im/ios-client.md`。

## 风险与回退

- **风险 1：封闭 `WorkerRuntime` 枚举放开后遗漏某处静态校验或代码生成导致 `acp:<slug>` 被拒收或丢弃**。
  - **缓解**：以 `packages/product-contracts` 为单一事实源，全仓迁移 `cliWorkerRuntimes` / `workerRuntimes` 硬编码引用，扩展 `render-desktop-local.ts` 后统一重新生成 Rust/Swift/JS 校验产物并补齐跨端回归测试。
- **风险 2：小众 ACP v1 进程卡死、输出非 JSON 启动日志或回显敏感环境变量**。
  - **缓解**：探针强制 8s 超时并杀子进程树；通用 ACP 启用 `ignoreNonJsonStdout: true` 容忍启动 banner 并将脱敏 stderr 纳入诊断；`<ownerRoot>/acp-worker-secrets.json` 纳入 Layer 1 文件/附件守卫；每个自定义 ACP Worker 绑定独立 `SecretRedactionRegistry` 覆盖全部 6 个出口。
- **风险 3：不同小众 ACP Agent 对注入的 `nano-parent` MCP 工具命名不一致，或忽略 `mcpServers`**。
  - **缓解**：`identifyHostedAcpTool()` 仅对已绑定 `hostedWorkerMcp` 清单放宽命名分隔符匹配，同时保持严格的 `kind !== 'execute'` 与禁止 shell 参数冲突检查；目标忽略 `mcpServers` 时退化为正常终局正文交付。
- **回退方案**：`gateway.acp_workers`、`acp-worker-secrets.json` 与 `runtime_display_name` 均为纯新增可选能力，`worker_policy === null` 省略语义与 4 个内置引擎路径保持不变；回退本 unit 提交不会破坏存量节点或 Agent 配置。

## 一次性部署迁移

无。存量节点 `config.yaml` 无 `gateway.acp_workers` 字段时默认为空列表，既有 `worker_runtimes` 与 `worker_policy` 行为 100% 向后兼容。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 E2E 全栈（`apps/im-server` + `apps/node` + Web 构建产物） | `./scripts/e2e-down.sh` | `./scripts/e2e-up.sh --profile daily` | 读取 `.e2e-daily.json` 获取隔离 Web URL，访问 `<web_url>/api/health` 返回 `200` 且登录页/设置页正常加载 |

**Review 驱动方式**：
- 编组 1（`change-code-review` + `agent-context-review`）：在隔离 worktree 运行各包测试（`product-contracts`、`dsh-integration`、`personal-assistant`、`node`、`im-server`、`im-frontend`）、Desktop Rust `cargo check` 与 iOS 契约/Swift 校验；并**共享编组 2 启动的 `--profile daily` 隔离栈与本地 ACP v1 夹具**，读取 `.e2e-daily.json` 指向的 `.dsh-runtime` 轨迹与本机 `llm_logs` 真实出站请求原件，独立核验动态 `runtime-context`、前缀稳定性、真实模型按显示名派工与不可用拒退决策及零密文泄露。
- 编组 2（`product-journey-review` + `frontend-experience-review`）：在同一 `--profile daily` 隔离栈中配置随测试提供的自包含本地 ACP v1 Node 脚本，通过浏览器端到端实测 Web 节点详情抽屉新增/编辑/删除自定义 ACP、三态掩码 env、分类错误提示、Agent 后台执行引擎选择、聊天派工、主人私聊审批卡、跨重启恢复（成功与不支持 `session/resume` 报错）及 Work 视图 `runtime_display_name` 展示；**在编组 1 完成全部原件取证前禁止执行 `e2e-down.sh`**。

**验收前置**：无外部收费账号或私有硬件依赖；本地 ACP v1 实测夹具脚本随测试套件提供于本仓，Node.js 运行环境与 `--profile daily` 既有真实模型配置已在本机就绪。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| `M1-local-acp-worker-runtimes` | 节点本地自定义 ACP v1 执行引擎全链路接入与多端协同 | 无 | G1 | `packages/product-contracts`、`scripts/generate-*`、`scripts/render-desktop-local.ts`、`packages/dsh-integration`、`packages/personal-assistant`、`apps/node`、`apps/im-server`、`apps/desktop`、`src/IM/frontend`、`src/IM/ios` | **`[reviewer]`**<br/>1. 节点拥有者在 Web「设置 → 电脑 → 节点详情抽屉」通过独立弹窗新增本地自定义 ACP 引擎（名称、命令、逐行字面参数、可选启动模式、三态脱敏环境变量），保存后免重启生效并完成探测，敏感 env 值脱敏隐藏且支持覆写/清除；命令缺失、非 ACP 进程、未登录或节点离线/非拥有者时给出分类错误与保护；编辑/关闭/删除不强杀运行中 Worker，删除至零开放引擎时明确拦截。<br/>2. Global / PA Agent 创建与编辑页「后台执行引擎」与既有引擎并列展示已启用的自定义 ACP 引擎，支持继承、多选、设首选及有模型列表时的纯列表选择/白名单；未上报模型列表时清晰说明并保持「跟随引擎默认」且无手填框；SingleThread 仍不展示；引擎被关闭/删除或节点离线时标示失效并防误存。<br/>3. 主 Agent（经真实模型出站请求/轨迹原件核验）在面对动态 `runtime-context`（含显示名、单引擎无模型、真实不可用详情）时能按用户点名准确派工、补充、停止，并在统一工作视图、活动弹窗与 `read_worker` 中正确展示 `runtime_display_name`、状态、轮次、轨迹与用量（含删除/改名历史及协作成员视角）；节点重启后续做支持 `session/resume` 则恢复原会话，不支持或失败则明确报错不静默新建空白会话；越权/关闭/不可用/未登录返回结构化拒绝清单且静态工具/提示词前缀零漂移。<br/>4. 无 `auto` 模式的自定义 ACP 引擎沿用默认模式正常运行，合法启动模式按配置切换、非法模式明确报错；外部权限请求走宿主 Auto 审核与主人 Nano IM 私聊单次放行审批卡，交互提问取消并转父级；自定义敏感环境变量仅注入目标进程、文件受 Layer 1 路径守卫拦截且全 6 出口（Work 视图、持久化历史、汇报/终局唤醒、审批卡、探测/错误诊断、`read_worker`）全程脱敏、不误伤同分区无关 Agent。<br/>5. 随包内置 Skill（`nanoassistant-docs` 的 `skills-tools-memory.md` 与 `web-im-and-agents.md`）同步覆盖本地自定义 ACP Worker；iOS 端可展示与选用节点已启用的自定义 ACP 引擎（含 `runtime_display_name`）且不提供本机命令行/env 管理入口。<br/>**`[worker]`**<br/>1. `packages/product-contracts` 完成 `acp:<slug>`、`env_updates` 数组与 `runtime_display_name` 契约扩展，扩展 `scripts/render-desktop-local.ts` 后重新运行 `scripts/generate-client-contracts.ts` 与 `scripts/generate-desktop-http.ts` 生成 Rust/Swift/JS 契约，通过契约测试与 `test_runtime_dependency_contract.py`。<br/>2. 抽离共享 `acp-driver.ts` 与无 `shell: true` 的 `probeAcpV1Models()`，扩展 `worker-executable.ts`（显式路径/已有后缀）、`CliProcess`（opt-in 非 JSON stdout 容错）、`WorkerModelsCacheFile`（配置指纹与分类状态）、`credentials/guard.ts`（Layer 1 守卫 `acp-worker-secrets.json`）、Worker 级 `SecretRedactionRegistry`（全 6 出口接线）、`policy.ts`（单引擎/真实不可用详情/`display_name`）、`cli-skills.ts`（有界 8 KiB 索引）与 `packages/personal-assistant/src/inbox.ts`（`deletionSessionIds` 排除所有非 `dsh` 外部 Worker）；既有 `antigravity` 测试全绿并补齐上述全部新单测与缓存前缀稳定断言。<br/>3. `apps/node`、`apps/im-server`、`apps/desktop`（`cargo check`/测试）、`src/IM/frontend`（含 `CustomAcpWorkerModal` 及 Desktop 局部同步不丢草稿单测与构建）与 `src/IM/ios`（Swift 编译/解码与 `WorkerRuntimeOrder` 回归测试）全绿，并在隔离 `--profile daily` 栈完成含真实本地 ACP v1 夹具与真实模型出站请求原件的端到端自检并留存证据。 |
