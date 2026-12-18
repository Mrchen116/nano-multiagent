# refactor-1019: 常驻只读能力目录（设计方案）

> 首文档：[motivation.md](motivation.md)
> 归属：Node / DSH Integration（IM 与多端 HTTP/WS 协议保持兼容，仅在内部 `runtime-control-rpc.ts` 增加向后兼容的可选字段 `residentOnly`）

## Changelog

- **v1 (2026-12-19)**：初始完整设计方案（常驻零子进程能力目录、删除 `spare` 预热、按需隔离异步清理、CLI auth 探针 SWR、五端对齐矩阵与里程碑）。
- **v2 (2026-12-19)**：回应 Gate 2 Round 1 审查意见（`R1-C1`–`R1-C4`、`R1-W1`–`R1-W2`、`R1-R1`–`R1-R4`）：
  - `R1-C1`：明确模板采样使用 `createScope(this.host, {})` + `await probe.dispose()`、`ContextRolloverEngine` 隔离 `compaction` 域、`Cron` 使用唯一 `probeId` 并显式等待 `nanoScheduleOwner` 注入栅栏；`GlobalMode` 完整传入 `{ mode, executionMode, personal }`（`R1-R1`）；
  - `R1-C2`：为 `configuration.catalog` 引入可选 `residentOnly?: boolean`，常驻不符时在 < 2ms 返回结构化 `resident_catalog_ineligible` 错误，消除反向 RPC 丢 `signal`/`deadlineAt`/`requestId`/`nodeCatalog` 及失败二次冷启；修正 `residentCatalog` 入参（含 `freshDefaultWorkspace`，去除冗余 `providers`），并确认双路径均更新 `CapabilityRequests.modelReasoningCache`、按 `runtime.partitions.get(RuntimePartitions.key(candidate))` 定位目标分区（`R1-R4`）；
  - `R1-C3`：明确 `ConfigurationInspector` 成功路径异步 `release` 状态机（`flight.completed` 标志防无限重试、完成即出 `flights`、`pendingReleases` 与 `maxWorkers` 排队等待、`stopInspectionGroup` 成功路径跳过 150ms sleep，并纳入既有同步断言测试的适配清单）；
  - `R1-C4`：修复 4 项等价与安全边界（`!config.workspace` 不标 `contextTools` 为 `workspace`、`dsh-agent-context` 严格对齐 `agent-context.ts:15-21` 含 `dependencies` 检查、`isIsolatedPreviewHome` 严格对齐 `index.ts:829`、`globalPluginTools` 防跨 Agent 泄漏，以及 `preview()` 全 feature 开启口径对齐 `R1-R2`）；
  - `R1-W1`：`WorkerModelCatalogManager` SWR 后台刷新内移 `persist()`、增加按 runtime 单调递增 `authGeneration` 防并发覆盖、延迟绑定 `onAuthChanged` 避开 `relay` TDZ 且同时执行 `fanOutWorkerCatalog()` 与 `notifyImCapabilitiesChanged()`；
  - `R1-W2`：同步收敛 `motivation.md` Scenario 3 与 `design.md` / delta-spec 口径一致。

## 现状分析

### 涉及范围

- `packages/product-contracts/src/runtime-control-rpc.ts`：`catalogInput` 增加可选布尔字段 `residentOnly?: boolean`（向后兼容内部 Node↔DSH stdio 契约，不触及 IM HTTP 或 Web/iOS/Desktop 客户端协议）。
- `packages/dsh-integration/src/`：
  - `index.ts`：`configuration.catalog`、`configuration.preview`、`configuration.prepare` 全部经 `preview()` 转发至 `configuration.inspect` 一次性子进程。
  - `configuration-inspector.ts`：维护 `spare` 预热进程（仅 macOS、120s 过期、`.env*` / `plugins.json` / 自定义插件禁用）、一次性冷启/销毁与同步阻塞 `await this.release(slot)`。
  - `agent-config.ts` / `capabilities.ts` / `workspace-tools.ts` / `workflow/engine.ts`：常驻 DSH 进程内已持有工具注册表、插件挂载状态、Skill 文件系统解析器（`@deepseek-ai/dsh-skill-filesystem`）、Workflow 目录解析器与 LLM 模型推理信息解析能力。
- `apps/node/src/`：
  - `capability-requests.ts`：对所有 DSH 节点/助手直接调 `this.options.inspector.inspect({ method: 'catalog', ... })`，完全绕过已运行的常驻 DSH 分区；并在 `nodeDefaults` 读完后触发 `inspector.prewarm()`。
  - `main.ts`：节点启动时执行 `inspector.initialize().then(() => inspector.prewarm())`；将 `workerModelCatalog.snapshot()` 注入 `CapabilityRequests`。
  - `runtime-partitions.ts`：已支持 `configuration.catalog` 路由且将其归类为 `readOnly = true`（不拦截已停用助手）。
  - `worker-models.ts`：`WorkerModelCatalogManager.snapshot()` 在 60s auth TTL 过期时同步阻塞等待外部 CLI 子进程（`codex login status` / `claude auth status` / `agy login --status`）。

### 既有约束

1. **架构红线（`AGENTS.md` / `SPEC.md`）**：
   - 仅通过 `@deepseek-ai/dsh-*` 已声明公开 exports 接入，禁止 fork/patch 或 private import；
   - `apps/node` 仅通过 `@nano/dsh-integration/client` 与常驻运行时 RPC 通信，不新增内核 HTTP 服务；
   - 绝不向线上聊天主进程写入临时 `preview-*` Session 目录（`refactor-682` 核心不变量）；
   - 绝不把未挂载的第三方自定义代码插件加载进线上聊天主进程（防挂死隔离不变量）；
   - Personal Agent（PA）独立运行分区安全边界不变，停用 PA 不因读能力目录而被激活或混入 `ordinary` 分区执行第三方代码。
2. **业务不变量**：
   - 能力目录返回的工具集合、`source_group`、`enabled`、`plugin_bundle`、`plugin_title`、Skill 列表/来源分组/过滤规则、Features、`commands` / `workflows`、`fixed_tools`、`model_reasoning` 与既有口径 100% 一致；
   - 关闭正在被活跃任务/定时任务/在途工具占用的能力，以及缺失必需依赖的能力保存，继续由 `CapabilityState.prepare` 准确拦截，不以陈旧缓存放行越权或非法配置；
   - 外部 CLI 主运行时与零 API 节点继续走 `CliCatalogInspector`，不拉起 DSH 分区。

### 可复用能力

- `@deepseek-ai/dsh-scope` 的 `createScope` 与 `scopeOf`（已在 `index.ts:56`、`agent-config.ts:6` 使用）：创建隔离的临时 Cordis 作用域并在其上采集 `tools.schemas(scopeOf(probe.ctx))`，通过 `await probe.dispose()` 彻底回收，不污染 `layers.global`、不创建 `Agent` 或持久化 `Session`。
- `@deepseek-ai/dsh-skill-filesystem` 的 `FileSystemSkillProvider`（已在 `capabilities.ts` 使用，`watch: false`）：零 `Agent`、零监听器的官方 Skill 解析器。
- `@deepseek-ai/dsh-app-boot` 的 `readPluginMeta` 与既有 `agent-context.ts` 清单判定规则：静态读取 `<agentHome>/plugins/` 清单与 `dsh-agent-context` 启用状态，零插件代码执行。
- `WorkflowCatalog`（`workflow/catalog.ts`）：仅需 `(agentHome, ownerConfigRoot, namespaces, cwd)`，零 `Agent` 依赖。
- `resolveModelReasoningInfo(ctx, provider, modelId)`（`index.ts`）：在常驻 DSH 进程内存直接解析内置/自定义模型推理档位（`ordinary` 与 live `personal:*` 分区均已在 `initialize` / `model.setup.sync` 同步 `modelSetup.inspectionProviders`）。

### 相关历史

- `refactor-682`：引入 `ConfigurationInspector` 隔离一次性进程解决 `preview-*` Session 泄漏与坏插件阻塞主进程，但带来了 2s–4s 冷启成本。
- `perf-832` / `bugfix-969` / `bugfix-975` / `bugfix-994`：先后叠加 `spare` 预热、POSIX 启动预算、轻量保存短路与前端局部降级，但未移除“读能力目录即起临时进程 + 建临时 Agent”的底层路径。

---

## 架构总览

```mermaid
flowchart TD
    UI["Web / Desktop / iOS\n打开助手设置 / 能力页 / 新建页 / 保存能力"] --> IM["IM Server\nCatalogReads (5min 内存缓存)"]
    IM -- "缓存命中 (~74ms)" --> UI
    IM -- "缓存未命中 / 保存校验" --> Node["apps/node\nCapabilityRequests / prepare"]

    Node --> CheckCLI{"外部 CLI 主引擎\n或零 API 节点?"}
    CheckCLI -- "是" --> CliInsp["CliCatalogInspector\n(纯内存 + 扫 SKILL.md, 零 DSH)"]
    CheckCLI -- "否 (DSH)" --> CheckOp{"操作类型?"}

    CheckOp -- "显式点击预览 System Prompt" --> IsoInsp["ConfigurationInspector\n(保留完整 signal/deadline/nodeCatalog\n+ 成功路径后台异步 release)"]
    CheckOp -- "能力目录读取" --> PartitionAvail{"目标常驻 DSH 分区\nruntime.available?"}

    PartitionAvail -- "否 (重启中 / PA停用)" --> IsoInsp
    PartitionAvail -- "是" --> ResidentRPC["常驻 DSH 进程\nconfiguration.catalog (residentOnly: true)"]

    ResidentRPC --> Elig{"assessResidentCatalogEligibility\n无未挂载第三方自定义插件?"}
    Elig -- "否 (返回 resident_catalog_ineligible,\n<2ms 无反向 RPC)" --> IsoInsp
    Elig -- "是 (99.9% 常规场景:\n含 .env* / 停用标准助手 /\n已挂载自定义插件助手)" --> FastPath["ResidentCatalog (零子进程, <150ms)\n1. createScope 缓存内置工具模板 + live 插件工具\n2. FileSystemSkillProvider(watch:false)\n3. WorkflowCatalog (非 validationOnly)\n4. 缓存 model_reasoning (非 validationOnly)"]

    Node -. "并行读取外部 CLI 状态" .-> WorkerCat["WorkerModelCatalogManager.snapshot()\nSWR: 已有缓存立即返回 + 后台单飞刷新 60s 探针"]
```

---

## 关键决策

### D1. 在常驻 DSH 进程内实现零 `Agent`、零 `Session` 的只读能力目录（`resident-catalog.ts`）

#### 1.1 准入判定 `assessResidentCatalogEligibility(config, cwd, scopes, freshDefaultWorkspace)`

对每一次 DSH 能力目录读取与 `configuration.prepare` 校验，按以下确定性、fail-closed 规则判定是否走常驻只读路径：

1. **对齐隔离预览 Home 语义（`isIsolatedPreviewHome`）**：
   - 与 `packages/dsh-integration/src/index.ts:829` 保持 100% 一致：
     `const isIsolatedPreviewHome = Boolean(freshDefaultWorkspace || (config.agentId === 'preview' && !config.agentHome));`
   - 当 `isIsolatedPreviewHome === true` 时（新建助手创建目录或新建默认目录预览，不继承目标目录里历史 `.nanoassistant/plugins/` 或 `.nanoassistant/workflows/`）：
     - 跳过 `<agentHome>/plugins/` 扫描（视作无自定义插件且 `contextBundleEnabled = true`）；
     - 仅检查 `freshDefaultWorkspace ? undefined : config.extensions`（与 `index.ts:835` 对齐）；
     - Workflow 目录扫描时使用空白 `agentHome`（不读取目标目录下遗留的 `.nanoassistant/workflows/`），仅保留全局/工作区标准口径。
2. **检查 `config.extensions`（`global` / `agent` / `workspace` 声明式 `plugins.json`）**：
   - 若 `freshDefaultWorkspace === true`，与 `index.ts:835` 一致视为无声明式扩展（`allowGlobalPluginTools = false`）；
   - 否则逐项检查 `config.extensions` 中的 `global` / `agent` / `workspace` 路径：
     - 路径为空或文件 `ENOENT` → 干净；
     - 相对路径、读取出错或非 JSON 数组 → **fail-closed 回退隔离检视**；
     - 解析为 JSON 数组且长度为 `0`（`[]`）→ 干净；
     - 解析为非空数组：
       - 若该路径已在当前常驻 DSH 进程成功挂载（`global` 位于 `scopes.mountedGlobalExtensions`；`agent`/`workspace` 位于该 `agentId` 的 `scopes.mountedAgentExtensions(config.agentId)`）→ **允许常驻直读**（`global` 非空已挂载时置 `allowGlobalPluginTools = true`）；
       - 否则 → **fail-closed 回退隔离检视**（不把未挂载声明式插件加载进线上主进程）。
3. **检查 `<agentHome>/plugins/`（仅当 `!isIsolatedPreviewHome`）**：
   - 确定 `agentHome = resolveAgentHome(config, cwd)`；若 `!agentHome` 或 `<agentHome>/plugins/` 不存在（`ENOENT`），视为无自定义插件且随包 `dsh-agent-context` 默认启用（`contextBundleEnabled = true`）；
   - 若 `<agentHome>/plugins/` 存在，先做静态清单检查（检查 `STANDARD_PLUGIN_DIR_ENTRIES`、`package.json`、`cordis.patch.yml`、`pnpm-workspace.yaml`、`runtime.json`，零插件 JS 执行）：
     - **无自定义插件**（仅含标准文件与至多随包 `dsh-agent-context`）：
       - 精确判定 `contextBundleEnabled`：若常驻进程中该 `agentId` 已有针对该 `canonicalAgentHome` 的 live `Mount`，直接以 live `Mount` 中是否包含 `contextTools` 为准；否则读取 `package.json` 并严格复用 `agent-context.ts:15-21` 与 `@deepseek-ai/dsh-plugin-manager` 的持久规则：
         `const bundles = manifest.dsh?.profile?.bundles ?? [];`
         `const contextBundleEnabled = bundles.includes(agentContextBundle) || (!manifest.nano?.agentContextDefaultInitialized && !manifest.dependencies?.[agentContextBundle]);`
         （`setBundleEnabled('dsh-agent-context', false)` 仅将其移出 `dsh.profile.bundles`；若 `nano.agentContextDefaultInitialized` 未置位且 `dependencies['dsh-agent-context']` 存在，也视作历史显式 opt-out。）→ **允许常驻直读**。
     - **存在第三方自定义插件**（额外目录项、非空 `cordis.patch.yml`、`package.json` 含非 `dsh-agent-context` 依赖/bundles/localPackages/linkedRoots/overlays、`pnpm-workspace.yaml` 非 `['.']`、非空 `runtime.json` 或任意解析异常）：
       - 若解析异常 → **fail-closed 回退隔离检视**；
       - 若 `scopes.hasLiveWorkspaceMount(config.agentId, canonicalAgentHome)` 为真（即该现有助手的 `WorkspaceOwner` 与 `Mount` 已在当前常驻 DSH 进程存活并挂载完成）→ **允许常驻直读**（直接读取其 live `mount.tools`、`mount.toolMetadata` 及对应工具 schema）；
       - 否则（例如：新建助手指向含未知第三方插件的已有目录，或停用/刚重启尚无 live `Mount` 且安装了第三方自定义插件的助手）→ **fail-closed 回退隔离检视**。
4. **不作为准入阻断的条件**：
   - 工作区存在 `.env` / `.env.*`（含 `.env.example` / `.env.local`）**不再阻断常驻直读**（内置工具、Skill frontmatter、Workflow 文件与模型推理均不依赖 `cwd/.env`；若该目录同时含未挂载第三方自定义插件，步骤 2/3 已将其路由至原生 `cwd` 的隔离检视器）；
   - 跨平台无差异：macOS、Windows、Linux 全部同等走常驻零子进程直读。

#### 1.2 工具目录构建（`createScope` 零污染、零 `Agent`、单一事实源）

1. **基线工具模板缓存（`BaseToolTemplateCache`）**：
   - 缓存键：`mode`（`global` | `single_thread`）× `executionMode`（`super` | `native`）× `personal`（`0` | `1`）× `hasWorkspace`（`0` | `1`）× `contextBundleEnabled`（`0` | `1`）× `hasCredentialsMcp`（`0` | `1`），总组合数有界（最多十余个），随常驻进程生命周期常驻内存，并按模板键单飞去重防止并发重复构建。
   - **首次未命中时（约 10–25 ms，之后 0 ms）**：
     - 在 `scopes.withToolChangeSuppressed(async () => ...)` 保护下（阻止向在线 Agent 广播无效的 `tools/change` 刷新），使用官方公开导出 `const probe = createScope(this.host, {})`（来自 `@deepseek-ai/dsh-scope`，确保 `scopeOf(probe.ctx)` 非空，**绝不写入 `layers.global`、绝不与 `dsh-base` 的 `send_message` 冲突、绝不污染任何在线 Agent**），并在 `finally` 中通过 `await probe.dispose()` 彻底回收（等待 `quiesceFiber` / `fiber.inertia` 完成）。
     - 在 `probe.ctx` 上仅挂载 Nano 自身可信内置工具注册（不调 `ctx.agents.create`，不触碰 `sessionPersistence`）：
       - `GlobalMode`：严格对齐 `agent-config.ts:210, 303-305` 与 `global-mode.ts`：
         - `mode !== 'global'`：`await probe.ctx.plugin(GlobalMode, { mode, personal }).await()`；
         - `mode === 'global'`：若 `executionMode !== 'native'` 先 `await probe.ctx.plugin(GlobalMode.delegation, { workerRuntime: 'dsh' }).await()`，再 `await probe.ctx.plugin(GlobalMode, { mode, executionMode, personal, proactiveCare: false }).await()`（保证 `delegate_worker`、`read_worker`、`superMode` `send_message` 与 `personal` 通信工具描述与 `preview()` 逐字节一致）；
       - 通用内置：`TaskGraphs.registerTool(probe.ctx, () => undefined)`、`MemoryCuration.registerTool(probe.ctx)`、`SkillCreation.registerTool(probe.ctx)`、`host.nanoKnowledge.documents.registerTool(probe.ctx)`、`host.nanoComputer.register(probe.ctx)`；
       - `Cron`：构造唯一 `probeId = '__resident_template_' + randomUUID()`，先在 `const scheduleScope = probe.ctx.isolate('nanoScheduleOwner', Cron.scheduleOwnerRealm(probeId))` 提供只读 `{ mode: 'logical' }` 占位，挂载 `await probe.ctx.plugin(Cron, { agentId: probeId }).await()`，并显式等待 `await new Promise<void>(ready => scheduleScope.inject(['nanoScheduleOwner'], () => ready()))` 栅栏（对齐 `agent-config.ts:218-223`，防止 `Cron.apply` 异步子 fiber 竞态），不触碰 `CronOwners` 真实存储或定时调度器；
       - `hasWorkspace`：注册 `plugin_manager` schema（与 `workspace-tools.ts:87-94` 共用同一份工具声明常量）；
       - `contextBundleEnabled`：严格隔离 `compaction` 服务域挂载 `await probe.ctx.isolate('compaction', Symbol()).plugin(ContextRolloverEngine, { modelSurface: 'always' }).await()`（对齐 `workspace-tools.ts:79`，绝不覆写常驻 `host` 的 `compaction` 服务）；
       - `hasCredentialsMcp`：`registerCredentialAndMcpTools(probe.ctx, () => undefined)`；
       - `personal`：`await probe.ctx.plugin(PersonalTools, templatePersonalConfig).await()` + `GlobalMode.registerUserMessage(probe.ctx)`。
     - 读取 `probe.ctx.tools.schemas(scopeOf(probe.ctx))` 提取不可变 `{ name, description }[]`（同时剔除当前 `host` 上已挂载的 `this.globalPluginTools`，让模板保持纯净的“无全局插件”基线），在 `finally` 中 `await probe.dispose()` 彻底回收。
2. **单次读取拼装（< 2 ms）**：
   - 取基线模板列表，剔除动态 `mcp__*`（与原检视口径一致）；
   - **全局插件工具防跨 Agent 泄漏**：仅当 `allowGlobalPluginTools === true` 时，从 `host.tools.schemas()` 合并 `this.globalPluginTools` 对应的 `{ name, description }`；`extensions.global` 为空、`ENOENT` 或 `freshDefaultWorkspace === true` 时绝不混入其他 Agent 触发加载的 `globalPluginTools`；
   - 若该 Agent 在常驻进程存在 live `Mount` 或已挂载声明式 `agentDeclarativeTools`，从 `scopes.liveMountedToolSchemas(config.agentId)` 合并其已挂载的插件工具 `{ name, description }`（按 name 去重）；
   - 应用与 `ToolSelection.catalog` 完全一致的 `allowCordisInspect(config)` 过滤；
   - 计算 `workspaceToolNames` 与 `metadata`：
     - **对齐 `workspace-tools.ts:80-83`**：仅当 **`Boolean(config.workspace) && contextBundleEnabled`** 时，将 `contextTools` 纳入 `workspaceToolNames` 并绑定 `dsh-agent-context` 的 `readPluginMeta`；当 `!config.workspace` 时保留其工具 schema 但不标注 `source_group: 'workspace'`；
     - 若存在 live `Mount`，合并 `mount.tools` 与 `mount.toolMetadata`；
   - 使用与 `preview(..., catalogOnly=true)`（`index.ts:838`）完全一致的全 feature 开启候选配置 `{ ...config, features: { task_graph: true, proactive_planning: true, memory_curation: true, skill_creation: true, cron_scheduling: true, heartbeat: true } }` 调用 `scopes.selection(catalogConfig, allNames)` 计算 `selected`，为每个 `workspaceToolNames` 工具标注 `source_group: 'workspace'`、`enabled: selected.has(name)`、`plugin_bundle`、`plugin_title`。

#### 1.3 Skill / Workflow / Model Reasoning 零 `Agent` 查询

- **Skills**：在 `packages/dsh-integration/src/capabilities.ts` 新增 `discoverSkillCatalog(ctx, config, cwd)`：遍历 `config.skillRoots`，使用官方 `FileSystemSkillProvider(ctx, noopControl, { providerName, includeDefaultRoots: false, customSkillDirs: [root.path], watch: false })` 读取候选列表，在 `finally` 立即 `await provider.dispose()`；按与 `skillCatalog()` 完全一致的优先级去重和内置规则（`skill-creator`、`nano-proactive-care`、`nano-event-source-development`、`nano-computer-use`）过滤返回。
- **Workflows**：`validationOnly === true` 时返回 `[]`；否则在 `NanoWorkflowEngine` 新增 `catalogForConfig(config, cwd, options?: { isolatedPreviewHome?: boolean })`：当 `isolatedPreviewHome` 为真时传入空/跳过 agentHome 路径（对齐 `index.ts:829` 不扫描目标目录遗留 `.nanoassistant/workflows/`），否则使用 `resolveAgentHome(config, cwd) ?? cwd`，直接构造 `new WorkflowCatalog(agentHome, process.env.NANO_OWNER_CONFIG_ROOT, this.namespaces, cwd)` 并调用 `.list()`。
- **Model Reasoning**：`validationOnly === true` 时跳过；否则在常驻 DSH 内维护以 `JSON.stringify(modelSetup.inspectionProviders)` 为键的 `modelReasoningCache`，缓存 `resolveModelReasoningInfo(ctx, providerName, item.id)` 结果，在 `model.setup.*` 或 `initialize` 刷新 provider 时自动更新。

---

### D2. 彻底移除 `spare` 预热、打通无反向 RPC 的 Node 常驻路由，并安全实现按需隔离异步清理

1. **Node 侧 `CapabilityRequests.catalog` 优先走常驻分区（消除反向 RPC 丢取消/超时信号）**：
   - `packages/product-contracts/src/runtime-control-rpc.ts`：`catalogInput` 新增可选 `residentOnly?: boolean`。
   - `apps/node/src/capability-requests.ts` 新增可选注入 `residentCatalog?: (params: { agentId?: string; config: AgentConfiguration; cwd: string; freshDefaultWorkspace?: true; validationOnly?: boolean; residentOnly: true }) => Promise<CatalogPayload>`（不传冗余 `providers`，复用常驻分区已同步的 `modelSetup.inspectionProviders`）。
   - 在 `apps/node/src/main.ts` 中，`residentCatalog` 通过 **`runtime.partitions.get(RuntimePartitions.key(params.config))`** 定位目标分区（不调用会对 `preview` 抛错的 `forAgent`）：
     - 若目标分区不存在或 `partition.runtime.available !== true`（如重启恢复中、或已停用 PA 的个人分区未运行），直接返回 `undefined` / 抛 `resident_catalog_unavailable`（不唤醒停用 PA 分区，守住 PA 隔离红线）；
     - 若目标分区可用（`ordinary` 对所有已启用/已停用普通助手及 `nodeDefaults` 均在线；`personal:*` 对活跃 PA 在线），直接发 `partition.runtime.request('configuration.catalog', params)`。
   - 在 `CapabilityRequests.catalog` 中：
     - 将 `residentCatalog(...)` 与 `signal` 中止竞争（`signal.aborted` 立即抛 `InspectionError('catalog_cancelled', ...)`）；
     - 常驻 DSH `handle('configuration.catalog', ...)` 在 `residentOnly === true` 且 `assessResidentCatalogEligibility` 返回不符时，**不发反向 `configuration.inspect` RPC**，直接在 < 2ms 抛出 `new RpcError(-32000, 'Resident catalog ineligible', { diagnostic_code: 'resident_catalog_ineligible' })`；
     - `CapabilityRequests.catalog` **仅**在收到 `resident_catalog_ineligible`、`resident_catalog_unavailable` 或分区断连/不可用传输错误时，才回退到 `this.options.inspector.inspect({ method: 'catalog', nodeCatalog, config: candidate, cwd: workspace, providers, packageManager, requestId, deadlineAt, ...(nodeDefaults && allocated ? { freshDefaultWorkspace: true } : {}) }, signal)`——从而**完整保留 `AbortSignal`、`deadlineAt`、`requestId` 与 `nodeCatalog` 预算**，且绝不对 `catalog_cancelled` / `catalog_timeout` / `catalog_busy` / `catalog_cleanup_failed` 二次冷启！
     - **两条路径均更新 `this.modelReasoningCache`**（常驻快路径与隔离回退路径拿到 `catalog.model_reasoning` 后，在 `modelRevision` 未变时同样写入 `this.modelReasoningCache`）。
   - DSH 内部 `configuration.prepare` 调用 `resolveCatalog(input.config, cwd, { validationOnly: true, freshDefaultWorkspace, residentOnly: false })`：
     - 符合常驻准入 → 原地零子进程执行 `residentCatalog`（< 60 ms）；
     - 不符（未挂载第三方自定义插件）→ 继续经 `this.peer.request('configuration.inspect', ...)` 委托 Node 隔离检视并保留完整诊断码透传。
2. **彻底删除 `spare` 预热机制**：
   - 从 `packages/dsh-integration/src/configuration-inspector.ts` 删除 `Spare`、`prewarm()`、`retireSpare()`、`spareIdleMs`、`prewarmEnabled`、`canUsePrewarmedSpare()`、`shippedCreationCatalog()`；
   - 从 `apps/node/src/main.ts` 删除启动期 `.then(() => inspector.prewarm())`（保留 `await inspector.initialize()` 用于回收历史孤儿目录）；
   - 从 `apps/node/src/capability-requests.ts` 删除 `if (nodeDefaults) this.options.inspector.prewarm()`；
   - 从 `packages/dsh-integration/src/index.ts` 移除不再使用的 `inspectionCheckout` 预热切目录逻辑。
3. **隔离检视器成功路径异步 `release` 状态机（零无限重试、零假 `catalog_busy`、零孤儿泄漏）**：
   - 在 `packages/dsh-integration/src/configuration-inspector.ts` 中：
     1. **`Flight` 增加 `completed: boolean`**：当 `operation` 成功返回且通过 `checkDeadline()` 与 `flight.generation === this.generation` 校验后，立即置 `flight.completed = true`、从 `this.flights` 删除 `owned` 并递减 `this.active`，随后 resolve `owned.result`。在 waiter 的 `finish()` 中，仅当 `!shared.completed && shared.waiters === 0` 时才调用 `shared.abort.abort(cancelled())`。这彻底消除已成功 flight 滞留 `this.flights` 导致后续同 key 请求进入 `waitForRelease` 无限微任务递归的风险。
     2. **独立的 `pendingReleases: Set<Promise<void>>` 槽位管控**：
        - 成功路径在 resolve `result` 同时启动后台 `release(slot)` 并登记到 `this.pendingReleases`（清理完成后自动从集合移除；若清理失败仍记录 `this.cleanupError = cleanupFailed()` 并在下次检视前触发 `recover()`）；
        - 并发准入同时计入 `this.active + this.pendingReleases.size`：若 `this.active >= maxWorkers` 直接报 `catalog_busy`；若 `this.active < maxWorkers` 但 `this.active + this.pendingReleases.size >= maxWorkers`，等待 `await Promise.race(this.pendingReleases)`（同时监听 `signal` 取消）腾出槽位后再启动新检视，不产生假 `catalog_busy`；
        - `close()` 等待 `Promise.allSettled([...this.pendingReleases, ...[...this.flights.values()].map(f => f.result)])`，确保节点退出前全部子进程与临时目录回收完毕；
        - 失败、超时或取消路径保持同步 `await this.release(slot)` 后再删 `flights` / 减 `active`，完整保留 `waitForRelease` 取消重试等待旧进程退出的不变量。
     3. **POSIX 成功路径跳过无意义的 `delay(150)`**：`stopInspectionGroup(pid, { immediate })` 在成功路径（未发 `configuration.cancel`、DSH 内部 `cleanup.done` 已完成）传 `immediate: true` 直接 `killGroup(pid, 'SIGKILL')` 并确认进程组退出，将后台清理本身也从 ~200ms 压至 ~15ms；取消/超时路径保留 150ms 优雅退出窗口。

---

### D3. `WorkerModelCatalogManager.snapshot()` 外部 CLI 登录态探针改为 SWR 后台异步刷新

- 修改 `apps/node/src/worker-models.ts`：
  - `WorkerModelProberDeps` 新增可选回调 `onAuthChanged?: () => void`（或允许实例化后通过 setter `setOnAuthChanged(cb)` 注册，避开 `apps/node/src/main.ts` 中 `workerModelCatalog` 在 `L95` 构造而 `relay` 在 `L753` 声明的 TDZ 陷阱）。
  - 为每个 runtime 维护单调递增的 `authGeneration = new Map<ExternalCliRuntime, number>()`：在 `force === true`（`refresh()` / `probeRuntimeAuth()`）和 `removeRuntime(runtime)` 时递增该 runtime 的代次，防止过时的 SWR 后台探针回写覆盖更新的探测结果或重新复活已移除 runtime。
  - `ensureAuthProbed(probes, force, options?: { allowStaleWhileRevalidate?: boolean })`：
    - 当 `force === false && options?.allowStaleWhileRevalidate === true`（仅 `snapshot()` 使用）：
      - 命中未过期缓存（`< 60s` 且 `resolvedPath` 一致）：直接返回；
      - 命中已过期缓存（`>= 60s` 且 `resolvedPath` 一致）：**不阻塞等待**，立即返回现有缓存，同时在后台单飞启动异步刷新（共享 `this.authInFlight`）；
      - 将 `unauthenticated` 模型缓存驱逐后的 **`await this.persist()` 移入每个 runtime 的 `run` IIFE 内部**，确保未 `await` 的后台刷新一旦检测到登出也能可靠落盘；
      - 后台 `run` 完成后校验 `authGeneration.get(runtime) === gen` 且 `this.lastProbes` 仍匹配当前路径，再更新 `authCache`（更新后 `checkedAtMs = Date.now()` 立刻进入 `< 60s` 新鲜期，绝不产生通知循环）；若 `outcome.auth_status !== previousStatus`，触发 `onAuthChanged()`。
      - 若完全无历史缓存（刚启动尚未完成首次探测）：保持等待首次填充或共享启动期已发起的 `authInFlight`。
    - `refresh()` 与 `probeRuntimeAuth()` 继续传 `force = true` 同步等待真实探针结果。
  - `apps/node/src/main.ts` 在 `relay` 与 `fanOutWorkerCatalog` 均初始化后注册 `workerModelCatalog.setOnAuthChanged(...)`：**同时执行 `void fanOutWorkerCatalog().catch(reportError)` 与 `notifyImCapabilitiesChanged()`**，确保线上 DSH `LocalWorkers`（`delegate_worker`）与 IM 能力缓存同步感知登录态变化。

---

## 接口与数据流

### 主流程 1：打开现有助手「能力」页（未命中 IM 缓存，含 `.env.example` 工作区）

1. 客户端（Web / Desktop / iOS）并发请求 `view=saved`、`view=models` 与全量 `settings`。
2. IM 服务端 `CatalogReads` 未命中缓存，通过 WS RPC 发送 `agent.capabilities.resolve` 到 Node。
3. Node `CapabilityRequests.catalog` 并行：
   - 调用 `workerModelCatalog.snapshot()`：命中已有 auth 缓存（过期则 SWR 后台单飞异步刷新），**< 2 ms** 返回；
   - 通过 `residentCatalog` 向运行中的常驻 DSH 分区（`ordinary` 或 `personal:*`）发 `configuration.catalog`（`residentOnly: true`）。
4. 常驻 DSH `assessResidentCatalogEligibility` 检查 `extensions` 与 `<agentHome>/plugins/`：无未挂载第三方自定义插件 → 直接进入 `residentCatalog`：
   - `createScope` 基线工具模板缓存命中（**0 ms**，首次 ~15 ms）+ 合并 live 插件工具（若有）→ **< 2 ms**；
   - `FileSystemSkillProvider(watch: false)` 扫磁盘 `SKILL.md` → **~20–50 ms**；
   - `WorkflowCatalog.list()` → **< 5 ms**；
   - 缓存 `model_reasoning` → **< 1 ms**。
5. 常驻 DSH 返回完整 `catalog`（零子进程、零 `preview-*` Session），Node 刷新 `modelReasoningCache` 并投影返回 IM，整段 Node 耗时 **< 150 ms**，浏览器点击到能力页 Ready **< 800 ms**。

### 主流程 2：修改能力开关并保存（`configuration.prepare`）

1. IM 收到配置更新并下发 `agent.config.apply` 到 Node，Node 调用常驻 DSH `configuration.prepare`。
2. 非能力/非环境轻量改动仍由 `bugfix-994` 的 `prepareLightweight` 短路（0 ms）。
3. 涉及能力/工具/Skill/Feature 的改动：`prepare()` 调用 `resolveCatalog(input.config, cwd, { validationOnly: true, freshDefaultWorkspace, residentOnly: false })`：
   - 常规工作区或已挂载插件助手：原地走常驻 `residentCatalog(..., validationOnly: true)`（跳过 `workflows` 与 `model_reasoning`），**< 60 ms** 拿到最新工具与 Skill 清单，随即执行完整的 `CapabilityState.prepare`（依赖闭包 + 动态占用保护）；
   - 含未挂载第三方自定义插件的工作区：经 `configuration.inspect` 走按需隔离检视器并透传错误码。

### 主流程 3：显式点击「预览系统提示词」或未挂载第三方自定义插件回退

1. `CapabilityRequests.preview` 直接调用 `inspector.inspect({ method: 'preview', ... }, signal)`；`CapabilityRequests.catalog` 仅在收到 `resident_catalog_ineligible` 或分区不可用时携带完整 `signal` / `deadlineAt` / `requestId` / `nodeCatalog` 回退 `inspector.inspect({ method: 'catalog', ... }, signal)`。
2. 隔离工作进程拿到结果并通过 deadline/generation 校验后，置 `completed = true`、移出 `flights` 并**立即向调用方返回结果**，同时在 `pendingReleases` 中以 POSIX `immediate: true` 后台异步完成进程终止与临时目录清理。

### 协议字段增量与契约同步

- `packages/product-contracts/src/runtime-control-rpc.ts`：`catalogInput` 增加可选 `residentOnly?: boolean`（仅内部 Node↔DSH stdio RPC 使用，向后兼容）。
- 不新增/修改任何 HTTP 路由、IM 数据库 schema 或 Web / Desktop / iOS 客户端 Wire 契约；实施后仍执行 `pnpm run check:client-contracts` 确认客户端生成契约零漂移。

---

## 五端对齐矩阵

| 平台 | 处置方式 | 具体同步内容与验证投影 |
|---|---|---|
| `Web` | `platform-exempt` | 不修改前端源码与 HTTP/WS 协议；复用既有 `use-agent-settings-state.ts` 与能力页逻辑，在本地隔离栈用真实浏览器实测「冷态/含 `.env.example`/重进能力页/能力保存」端到端点击到 Ready 耗时与功能不变性（M1） |
| `Desktop (macOS)` | `shared` | 共享 `src/IM/frontend` 前端逻辑；本机 Node 与常驻 DSH 零子进程能力目录同步覆盖在 `Node (macOS / Windows / Linux)` 项（M1） |
| `Desktop (Windows)` | `shared` | 同上，主窗口共享前端；Windows 节点不再受“无 `spare` 只能冷启”限制，直接受益于跨平台常驻零子进程能力目录，且保留按需隔离时的 Windows 启动预算与 PID 租约回收契约（M1） |
| `iOS` | `platform-exempt` | 不修改 iOS Swift 源码与 HTTP 契约；现有 `AgentConfigView.swift` 的 `GET /im/v1/agents/:id/settings` 与能力编辑契约 100% 兼容，服务端与节点加速自动惠及 iOS 端进入「能力」视图的响应速度（M1） |
| `Node (macOS / Windows / Linux)` | `native-sync` | 同步 `packages/product-contracts`（`runtime-control-rpc.ts` 可选 `residentOnly`）、`packages/dsh-integration`（`resident-catalog.ts`、`capabilities.ts`、`agent-config.ts`、`workspace-tools.ts`、`workflow/engine.ts`、`index.ts`、`configuration-inspector.ts`）与 `apps/node`（`capability-requests.ts`、`main.ts`、`worker-models.ts`）：实现 `createScope` 常驻零子进程能力目录、彻底删除 `spare` 预热、按需隔离成功路径安全异步清理、以及 `WorkerModelCatalogManager` SWR 异步 CLI auth 探针；由单元/集成测试与隔离真实节点栈基准对比验证（M1） |

---

## 随包内置 Skill 与离线评测底座影响判断

- **随包内置 Skill**：本次不新增、重命名或修改任何模型工具参数、Feature 依赖、配置项语义或行为指引，对 `packages/personal-assistant/assets/skills/` 无影响，不触发 `agent-context-review`。
- **离线评测底座**：不触及 `runtime-assembly.ts`、PA 生命周期/时钟/任务宿主钩子或 `evals/` 宿主，无需同步 `evals/`；仍运行 `tests/contract/test_evaluation_worker_wire.py` 与 `tests/contract/test_runtime_dependency_contract.py` 确认无回归。

---

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| G1 代码、安全边界与契约审查 | ① `residentCatalog` 与原隔离 `preview(..., catalogOnly=true)` 返回的 tools、skills、features、`source_group`、`plugin_bundle`、`enabled`、`fixed_tools`、`commands`/`workflows`、`model_reasoning` 在所有角色/模式/空工作区/`dsh-agent-context` 开关/live 插件组合下是否 100% 等价；② `createScope` + `compaction` 隔离 + `Cron` barrier 是否零 `layers.global` 污染、零 `ctx.agents.create`、零 `preview-*` Session 写盘；③ `assessResidentCatalogEligibility` 是否严格对齐 `isIsolatedPreviewHome`、`agent-context.ts` opt-out、`globalPluginTools` 防泄漏，且 `residentOnly` 消除双跳反向 RPC 丢信号与二次冷启；④ `spare` 是否彻底清理且异步 `release` 状态机（`completed` / `pendingReleases` / `maxWorkers` / `close()`）零竞态与孤儿；⑤ `WorkerModelCatalogManager` SWR 是否可靠落盘、防 `authGeneration` 竞态、避开 `relay` TDZ 并同步 `fanOutWorkerCatalog()`；⑥ delta-spec 与测试是否闭合 | `change-code-review`（M1 完成后） | 审查最终 diff、核对 [specs/gateway/agent-capabilities.md](specs/gateway/agent-capabilities.md)、执行 `packages/dsh-integration` / `apps/node` / `apps/im-server` 定向与全量相关测试、运行 `pnpm run check:client-contracts`、`scripts/docs_check.py`、`scripts/check_platform_parity.py`、`tests/contract/` |
| G2 真实隔离栈产品旅程与性能对比验收 | ① 真实本地隔离栈（同基线配置，`e2e-global`、`e2e-peer` 含 `.env.example`、`e2e`、`disabled` 助手）下，未命中 IM 缓存打开能力页时 `gateway.log` 确认命中 `dsh.resident-catalog` 且零 `node.configuration-inspector` 子进程启动；② 实测 Node 解析耗时 < 300ms（目标 < 150ms）、浏览器点击到能力页 Ready < 800ms（对照基线 2,232ms / 3,929ms）；③ 修改能力保存、依赖拦截、关闭占用保护、停用助手读取、显式点击「预览系统提示词」与安装/停用插件后能力目录刷新全部正常工作 | `product-journey-review`（M1 完成后） | 真实 `./scripts/e2e-up.sh` 隔离栈 + 真实浏览器实操计时 + `gateway.log` / `.im.log` 原始埋点证据对照基线 |

**关键旅程录屏**：本次无 UI 交互变更（纯后端/节点常驻性能优化，Web/Desktop/iOS 均无界面修改），不需要录屏；通过实测耗时对比表与 `gateway.log` / `.im.log` 原始日志证据完成验收。

---

## 契约层增量 (delta-spec)

- **Gateway**：[docs/specs/gateway/agent-capabilities.md](../../../specs/gateway/agent-capabilities.md) — 详见 [specs/gateway/agent-capabilities.md](specs/gateway/agent-capabilities.md)：修订 `临时能力检查不污染或阻塞持久执行` Requirement，将原 `标准工作区安全复用预热检查进程` 替换为 `常规能力目录读取与保存校验在常驻运行时零子进程完成`，并补充 `按需隔离检查成功路径异步清理且不阻塞返回` 与 `外部 CLI 登录态探针后台异步刷新不阻塞目录读取` Scenario。

---

## 风险与回退

- **风险 1：常驻基线工具模板与真实 `ctx.agents.create` 工具目录出现细微漂移**
  - **缓解**：① 模板通过 `createScope` 直接复用真实产品工具注册函数（含 `GlobalMode` 完整 `{ mode, executionMode, personal }` 与 `Cron` 注入栅栏）；② 编写严格的**对比等价测试（Parity Test）**：覆盖 `single_thread`、`global`（`super` / `native`）、`personal`、`!config.workspace`、`dsh-agent-context` 开启/禁用（含 `dependencies` opt-out）、`isIsolatedPreviewHome`、`globalPluginTools` 隔离、已挂载自定义插件，以及 `toolAllowlist: undefined` 与显式 `toolAllowlist` 两种配置，将 `residentCatalog` 与隔离 `preview(..., catalogOnly=true)` 的输出逐字段深度断言。
- **风险 2：`createScope` 模板采样对在线 Agent 或 `host` 服务产生副作用**
  - **缓解**：① `createScope(this.host, {})` 保证 `scopeOf(probe.ctx)` 独立，不写入 `layers.global`；② `ContextRolloverEngine` 隔离在独立 `compaction` Symbol 域，不覆写主进程 `compaction` 服务；③ `withToolChangeSuppressed` 屏蔽采样期 `tools/change` 刷新，`finally` 必执行 `await probe.dispose()`；④ 单测验证并发聊天 turn 期间多次执行 `residentCatalog`，在线 Agent 可见工具集不变、不产生 `preview-*` Session 目录。
- **风险 3：隔离检视器成功路径异步 `release()` 导致递归重试、假 `catalog_busy` 或清理测试失败**
  - **缓解**：按 D2.3 实现 `flight.completed` + 完成即移出 `flights` + `pendingReleases` 排队等待 `maxWorkers` + `close()` 全量收敛；POSIX 成功路径跳过 150ms `delay`。
- **风险 4：需同步演进的既有测试清单**
  - 实施期需显式核对并按新契约同步以下既有测试（确认新行为符合更新后的 canonical spec，不降级任何不变量）：
    - `packages/dsh-integration/tests/configuration-inspection-prewarm.test.ts`（原测 `spare` 预热与 `.env` 禁用 `spare` → 替换为验证 `residentCatalog` 零子进程直读、`.env` 工作区直读、无 `spare` 后台进程、未挂载自定义插件回退隔离检视与成功异步释放）
    - `packages/dsh-integration/tests/configuration-inspector.test.ts:46-47, 217-219`（成功路径完成后同步断言 `preview_active === 0` / 进程已退出 / 目录已空 → 适配为 `expect.poll(...)` 验证异步清理快速收敛，同时保留 cancel/timeout/orphan/cleanup_failed 同步清理断言）
    - `packages/dsh-integration/tests/bugfix-994-settings-save-isolation.test.ts`（保留轻量短路与占用保护全部断言，移除 `prewarm()` 相关断言并新增标准工作区能力保存零子进程校验断言）
    - `apps/node/tests/bugfix-994-models-and-invalidation.test.ts`（同步验证 `CapabilityRequests.catalog` 优先走 `residentCatalog`、`resident_catalog_ineligible` 保留 `signal`/`deadlineAt` 回退隔离检视、双路径填充 `modelReasoningCache`、以及 `WorkerModelCatalogManager` SWR + `authGeneration` 竞态防护）
- **回退方案**：纯代码架构重构，零数据库迁移与零客户端协议破坏，可整单 `git revert` 立即恢复。

---

## 一次性部署迁移

无。

---

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 IM / Node / DSH 栈 | `./scripts/e2e-down.sh --wt "$WT_ROOT"` | `./scripts/e2e-up.sh --wt "$WT_ROOT"` | `$IM_URL/health` 返回 200 且节点在线 |

**Review 驱动方式**：在独立隔离目录起栈，向 `e2e-peer` 工作区写入 `.env.example` 复刻基线场景，使用真实浏览器打开 `e2e-global`、`e2e-peer`、`e2e` 的「能力」页并记录点击到 Ready 耗时，同时核对 `gateway.log` 中 `dsh.resident-catalog` 命中日志与零 `node.configuration-inspector` 冷启，再验证修改能力保存、停用助手读取、以及显式点击「预览系统提示词」按需走隔离检查且正常返回。

**验收前置**：Node/pnpm 依赖已构建完成，隔离栈使用独立 `--wt` 目录，测完通过 `./scripts/e2e-down.sh --wt "$WT_ROOT"` 完整回收。

---

## Milestones

本次所有改动围绕“常驻零子进程能力目录 + 去 `spare` + 安全异步清理 + SWR auth 探针”紧密闭环，采用单一 `M1`：

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| `M1-resident-capability-catalog` | 常驻零子进程能力目录、移除 `spare` 预热、按需隔离异步清理与 CLI auth SWR | 无 | 无 | `packages/product-contracts`、`packages/dsh-integration`、`apps/node`、对应单元/集成测试与 `docs/specs/gateway/agent-capabilities.md` | `[reviewer]` 1) 真实本地隔离栈（含 `.env.example` 工作区、标准工作区、停用助手）未命中 IM 缓存打开能力页均命中 `dsh.resident-catalog`（零 `node.configuration-inspector` 子进程、零 `preview-*` Session 目录），Node 解析耗时 < 300ms，浏览器点击到能力页 Ready < 800ms；2) 能力保存校验、依赖拦截、关闭占用保护、插件启停刷新均完整生效；3) 显式点击「预览系统提示词」及未挂载自定义插件目录仍按需走隔离检查且不拖垮主进程。<br>`[worker]` 1) 补齐等价对比测试（覆盖全部角色/模式/空工作区/`dsh-agent-context` 禁用与 `dependencies` opt-out/`isIsolatedPreviewHome`/`globalPluginTools` 防泄漏/live 插件/`toolAllowlist` 有无）、并发聊天无污染/零 `preview-*` Session 测试、`residentOnly` 回退保留 `signal`/`deadlineAt` 且不二次冷启测试、异步 `release` 状态机（无无限递归、无假 `catalog_busy`、`close()` 回收、POSIX `immediate` 跳过 150ms sleep）测试、`WorkerModelCatalogManager` SWR（落盘、`authGeneration` 防覆盖、`fanOutWorkerCatalog` + `notifyImCapabilitiesChanged`、无 `relay` TDZ）测试；2) `packages/dsh-integration`、`apps/node`、`apps/im-server` 相关测试及 `pnpm run check:client-contracts`、`tests/contract/test_runtime_dependency_contract.py`、`tests/contract/test_evaluation_worker_wire.py`、`scripts/docs_check.py`、`scripts/check_platform_parity.py` 全绿；3) 在隔离 E2E 现场留存前后耗时对比与 `gateway.log` 原始证据供独立审查核验。 |
