# bugfix-994: 助手设置换模型失败、本地目录检视超时与刷新失败常驻 — 技术方案

> 对齐: [incident.md](incident.md)

## Changelog

## 现状分析

### 涉及范围

- **共享契约（`packages/product-contracts`）**：
  - `src/configuration-rpc.ts`：`inspectionTimeouts(windows, nodeCatalog)` 当前在 POSIX 下仅对 `nodeCatalog = true` 分配 `startupMs = 20_000`，现有助手读取与保存校验均为 `startupMs = 0, workerMs = 7_000`。
  - `src/im-gateway-inputs.ts`（L79）：`'node.capabilities.changed'` 当前仅接受 `{ model_revision?: string }`，无单 Agent 范围字段。
  - `src/runtime-notification.ts`（L19）：`'configuration.catalog.changed'` 当前要求 `agentId` 必填（`z.object({ agentId: id })`），无法表达节点级全局 Skill 变更。
  - `src/runtime-control-rpc.ts`（L43, L46–47, L92, L192）：`inspectionInput` / `catalogInput` 承载 `configuration.inspect` 与 `configuration.catalog`；`catalog` 响应 schema 要求 `workflows` 为数组。
  - `src/node-rpc.ts`、`src/im-http-query.ts`（L57）、`src/im-control-http.ts`（L66–68）& `src/im-control-catalog.ts`（L86–89）：新增零子进程的轻量节点模型目录 RPC `node.models.catalog`，在 `GET /im/v1/agents/:agent_id/settings` 的 `view` 查询参数与请求构建器扩展 `'models'` 轻量视图（与 `view=saved` 及完整视图并行），并在响应新增可选 `live_models` 字段。
- **DSH 集成与配置检视（`packages/dsh-integration`）**：
  - `src/configuration-inspector.ts`：`ConfigurationInspector` 负责临时检查子进程生命周期、预热 `spare`、超时与孤儿清理；`shippedCreationCatalog`（L79–91）将 `spare` 领用限定在 `freshDefaultWorkspace && readdir(cwd).length === 0`，且 L199 仅在 `fresh === true` 时补充 `spare`；`inspectCandidate`（L161–162）以参数哈希作为并发去重 key。
  - `src/client.ts`（L174–180）：`configuration.inspect` 反向 RPC 直接抛出 `InspectionError`，经 `src/rpc.ts:207-214`（仅对 `RpcError` 序列化 `data`）时剥离 `error.code`；L180 监听 `configuration.catalog.changed` 无条件全量 `inspector.invalidate()`。
  - `src/index.ts`（L801, L834–860, L1026–1065）：`configuration.prepare` 无条件调用 `preview(..., catalogOnly=true)`；`preview()` 仍遍历所有 provider/model 调 `resolveModelReasoningInfo` 与 `workflow.catalog().list()`；`configuration.apply`（L1062）依赖 `this.capabilities.matches(...)`。
  - `src/capability-state.ts`（L44–56）：通过 `reservations` 阻止同一 Agent 并发配置写入冲突（`capability_busy`）。
  - `src/knowledge/runtime.ts`（L195–210, L241, L306, L363）与 `files.ts`（L94–95, L142）：后台自动 Skill 复盘当前暂停，在线任务期 Skill 写入走 `KnowledgeRuntime.skill()`（支持 `scope: 'project' | 'global'`），目前调用 `invalidateSkills()` 后仅发 `knowledge.changed`。
- **节点宿主（`apps/node`）**：
  - `src/main.ts`：L1733–1739 `prepare` 的 `catch (error)` 吞掉所有异常且不打日志，一律返回 `capability_usage_unavailable`；L1916 将 `knowledge.changed` 映射为 `publishCatalogChange()`；L1067（`node.plugins.request`）未传 `agent_id`。
  - `src/capabilities.ts`（L75–93）与 `src/configuration.ts`（L353–392）：节点内存已持有全部 `llm.providers`、`models`、`default_model`、`resolveModelReasoning` 与 `workerModelCatalog` 快照，且固定传入 `extensions.global`（`~/.nanoassistant/plugins/plugins.json`）。
  - `src/capability-requests.ts`：设置页目录查询与提示词预览的超时协调及 `prewarm()` 触发点。
- **IM 服务端（`apps/im-server`）**：
  - `src/control.ts`（L281–296, L427–433）：`safeRejections` 未收录 `catalog_timeout` / `catalog_busy`。
  - `src/control-routes.ts`（L479–511）与 `src/agent-settings.ts`（L55, L96–98, L124）：`configurationDisplay` 仅投影当前已保存的 `[default_model, ...model_fallbacks]` 且不含全量可选模型与 `reasoning` 档位；`settings` 路由在 `live === null` 时无轻模型目录兜底。
  - `src/gateway.ts`（L720–733）与 `src/catalog-reads.ts`：收到 `node.capabilities.changed` 后全节点失效并无条件后台触发 `readNodeCreationCapabilities`（进而再触发 `spare` 预热）。
- **Web / Desktop 客户端（`src/IM/frontend`）**：
  - `src/features/settings/agents/use-agent-settings-state.ts`、`agent-detail-page.tsx`（L1298, L1310, L1385）、`im-agent-config-api.ts`（L672）、`settings-read-notice.tsx`（L12）与 `src/i18n/{zh,en}.json`：`!data?.ready` 与 `detailQuery.isFetching` 阻塞全部保存；`live_capabilities === null` 时无其他可选模型；无超时文案区分与退避自愈。
- **iOS 原生客户端（`src/IM/ios/NanoIM`）**：
  - `Features/Agents/AgentConfigView.swift`（L209, L460, L660, L747, L1202–1220）与 `AgentCreateView.swift`（L795–806）：未先拉 `view=saved`；`live_capabilities == nil` 时 `models` 为空且选择器置灰；L460 在线超时误标「离线配置摘要」；L1220 硬编码「等待节点确认配置」；`agentError` 缺 `catalog_timeout`、`catalog_busy` 与 `capability_usage_unavailable`。

### 既有约束

- **架构红线（`AGENTS.md` & `SPEC.md`）**：主执行运行时仅由 `packages/dsh-integration` 通过 DSH 公开 exports 接入；`apps/node` 仅通过 `@nano/dsh-integration/client` 交互；PA/Channels/IM 不 import DSH；不恢复第二套 Agent loop 或新增内核 HTTP 服务。
- **进程隔离不变量（`refactor-682`、`bugfix-969`）**：含真实第三方扩展（`extensions.global` / `extensions.agent` / `extensions.workspace` 或 `agentHome/plugins/` 自定义 Cordis 插件）或项目 `.env*` 的目录仍须在隔离临时检查进程中以原生 `cwd` 冷启执行，不把临时 preview 放回聊天主进程；`spare` 保持 `profileContext.cwd = slot.home` 的限制不可被绕过；异常退出租约回收不变。
- **安全与权限不变量（`feat-645`、`bugfix-969`）**：
  - 实际改动能力或环境字段（Feature / 工具白名单 / Skill / 工作区 / 插件 / 记忆模式 / 执行架构 / 主运行引擎）时，必须通过真实候选验证与动态占用检查，禁止用陈旧缓存扩大工具或 Skill 权限；
  - 节点离线、权限不足或存在未决配置操作（`pending_operation`）时，整页仍保持只读保护；
  - 模块加载无进展或插件卡死仍受 7 秒无进展上限与绝对期限约束。

### 可复用能力

- **复用 `bugfix-969` 的启动进度看门狗**：`ConfigurationInspector` 已内置 `configuration.startup.progress` 通知机制（`startupIdleMs = 7_000`、`startupMs = 20_000`、`executionMs = 7_000`），可扩展覆盖所有标准安装配置的现有助手目录读取与保存检视。
- **复用 `perf-832` 的 `inspectionCheckout` 机制**：`packages/dsh-integration/src/index.ts:689-694` 已支持预热进程在 `initialize` 时执行 `process.chdir(cwd)` 与注入 `deadlineAt` / `requestId`。
- **复用 `apps/node/src/capabilities.ts` 的节点内存模型投影**：`models`、`platform_default_model`、`resolveModelReasoning` 与 `workerModelCatalog.snapshot()` 均已在节点内存中直接可用，零 DSH 子进程即可在毫秒级响应 `node.models.catalog`。
- **复用 `configuration.apply` 与 `apps/node/src/configuration.ts:353-387` 的权威模型校验**：节点内存与运行时已对主模型、备用模型列表及推理强度执行权威校验，轻量保存短路 `preview()` 后合法性不降级。
- **复用 IM 现有 `view=saved` 与 `apps/im-server/src/node-rpc.ts:45-47`**：`agent.config.apply` / `agent.create` 在非 Windows 下已有 45s RPC 超时，大于上调后的 28s/29s 检视期限，无需放宽外层写入 RPC 上限。

### 相关历史

- `feat-645-capability-dependencies`：确立能力依赖图、关闭占用保护及「普通模型/显示配置不建立能力 hold」原则。
- `refactor-682-agent-catalog-lifecycle`：将临时 preview 隔离到 `ConfigurationInspector` 并引入 IM 5 分钟缓存。
- `perf-832-agent-creation`：引入 macOS `spare` 预热进程，仅开放给新建空白默认工作区。
- `bugfix-969-first-agent-catalog`：为 POSIX 节点默认创建目录增加 20s 启动加载进度预算。
- `bugfix-975-inspection-reuse`：加固 Windows PID 复用与临时目录清理租约，本方案保留其全部清理不变量。

## 架构总览

本方案不新增服务、不改变跨包依赖方向，只在现有 **Node → Integration (`ConfigurationInspector` / `NanoRuntime`) → IM (`Gateway` / `CatalogReads` / `ConfigOperations`) → Web / Desktop / iOS** 链路上做五处边界收口：

```mermaid
flowchart LR
  subgraph Client["Web / Desktop / iOS 设置页"]
    Saved["首屏并行: view=saved (零检视) + view=models (<5ms 内存模型)"]
    UI["轻量区: 资料/模型/推理/协作 (零等待、无页顶打扰)\n能力区: Feature/工具/Skill/路径 (原位超时提示 + 只读保护)"]
    Retry["能力区超时退避重拉 (3s/8s, 最多2次, 显式提示正在重试)"]
  end

  subgraph IM["apps/im-server"]
    Settings["GET /settings\n返回 display + live_capabilities + live_models"]
    Patch["PATCH /config\n透传 catalog_timeout(504) / catalog_busy(503)"]
    Cache["CatalogReads (5m TTL)\n按 agent_id/共享工作区精准失效 / 常态懒刷新"]
  end

  subgraph Node["apps/node + packages/dsh-integration"]
    Models["node.models.catalog\n纯内存毫秒级返回 models + reasoning + worker_runtimes"]
    Prepare["configuration.prepare\n按 diff 判断 + CapabilityState 并发预留"]
    FastPath["轻量短路: 零子进程\n保留 chatScope/initialRole + apply 校验模型"]
    CapPath["能力路径: validationOnly 精简扫\n经 RpcError.data.diagnostic_code 透传错误码"]
    Inspector["ConfigurationInspector\n1) 无.env/无全量三类插件目录领用 spare 并续补\n2) POSIX 托管冷启统一启用模块加载进度预算"]
    Know["KnowledgeRuntime\n仅 skill_manage/技能复盘按 scope 触发 catalog.changed"]
  end

  Saved --> Settings
  Saved -->|"view=models 并行"| Models
  UI --> Settings --> Cache --> Inspector
  UI --> Patch --> Prepare
  Prepare -->|"仅改模型/资料/协作"| FastPath
  Prepare -->|"改能力/工作区/插件/架构/引擎"| CapPath --> Inspector
  Know -->|"project(agentId)/global(node)"| Cache
  Settings -.->|"display.error=timeout"| Retry -.-> Settings
```

## 关键决策

### D1. 写路径按变更 diff 决定是否运行能力检视，保留并发预留检查并精简能力校验负载

**结论：在 `packages/dsh-integration/src/index.ts` 的 `prepare()` 中，当 `previous` 已存在且未改动任何能力/环境字段时，跳过 `preview()` 冷启动检视并经 `CapabilityState.prepareLightweight()` 登记零目标预留；确需能力校验时走 `validationOnly: true`，跳过 `model_reasoning` 遍历与 `workflows` 枚举。**

- **完整能力/环境敏感字段判定 `requiresCapabilityPreparation(previous, next)`**：
  当且仅当 `previous` 不存在（新建助手），或以下任一字段相对 `previous` 发生变化时返回 `true`（测试中对 `AgentConfiguration` 所有键做穷举分类断言，未知新增键默认 fail-closed 返回 `true`）：
  - `features`（深度比较）
  - `toolAllowlist`（深度比较）
  - `skillSelection`（深度比较）
  - `skillRoots`（深度比较）
  - `workspace`
  - `agentHome`
  - `extensions`（深度比较）
  - `knowledge?.enabled`、`knowledge?.memoryMode`、`knowledge?.legacyMemory`、`knowledge?.globalSkillRoot`（深度比较）
  - `executionMode`
  - `mode`
  - `personal`（深度比较）
  - `mainRuntime`（Node 侧跨引擎边界本身仍走切换与校验）
  - 其余归类为轻量字段：`displayName`、`revision`、`provider`、`model`、`reasoningEffort`、`maxTokens`、`modelFallbacks`、`workerRuntime`、`workerRuntimes`、`workerPolicy`、`workflow`、`approval`、`collaborationScope`、`executionNode`、`modelRouteFrozen`、`pinnedWorkerModel`、`freshDefaultWorkspace`。
- **并发预留与 `matches()` 闭环（`packages/dsh-integration/src/capability-state.ts`）**：
  - 新增 `CapabilityState.prepareLightweight(input)`：执行与 `prepare()` 相同的并发冲突检查（若 `this.reservations.get(agentId)` 已有不同 `operationId`/`fingerprint`/`candidate` 的在途预留，返回 `{ ready: false, error_code: 'capability_busy', ... }`），无冲突则写入零目标预留 `{ operationId, fingerprint, candidate: JSON.stringify(config), targets: [] }` 并返回 `{ ready: true }`。
  - 如此 `configuration.apply`（`index.ts:1062`）中的 `this.capabilities.matches(...)` 恒为 `true`，不会触发二次 `prepare()`，且与并发的能力保存互斥安全。
  - 轻量短路后仍按既有逻辑执行 `initialRole` 校验与 `collaborationScope` 收紧时的 `this.chatScope.reserve(...)`。
- **`validationOnly` 协议落点与并发去重隔离**：
  - 在 `packages/product-contracts/src/runtime-control-rpc.ts` 的 `inspectionInput`（`configuration.inspect`）和 `catalogInput`（`configuration.catalog`）上增加可选 `validationOnly?: boolean`（不在 `configuration.prepare` 暴露）。
  - `ConfigurationInspector.inspectCandidate()`（`configuration-inspector.ts:161-162`）的 SHA-256 并发去重 `key` 必须纳入 `Boolean(input.validationOnly)`，防止 `validationOnly` 与完整设置页 `catalog` 读取命中同一 `flight` 导致结果互相污染。
  - `preview()` 在 `catalogOnly && validationOnly` 时跳过 `resolveModelReasoningInfo(...)` 遍历与 `workflow.catalog().list()`，返回 `{ tools, skills, workflows: [] }` 以满足 `catalog` Zod schema（`runtime-control-rpc.ts:43`）。

### D2. 精准拆分记忆更新与技能/插件目录失效，终止 `knowledge.changed` 雪崩与后台双进程风暴

**结论：不再由 `knowledge.changed` 触发 `publishCatalogChange()`；在 `KnowledgeRuntime.skill()` 与 `review()` 的真实技能刷新点按 `project`/`global` 作用域触发 `configuration.catalog.changed`；IM 收到变更通知后按单 Agent（含共享工作区）或节点级精准失效，且仅对尚无助手的新节点保留后台创建目录预热。**

- **精确触发点与作用域**：
  1. `packages/dsh-integration/src/knowledge/runtime.ts`：新增可选回调 `onSkillsChanged?(change: { agentId?: string; scope: 'project' | 'global' })`：
     - 在 `KnowledgeRuntime.skill()`（L195–204，在线 `skill_manage` 写入入口）执行 `invalidateSkills(...)` 之后，按 `result.scope === 'global' ? { scope: 'global' } : { agentId: config.agentId, scope: 'project' }` 调用 `onSkillsChanged`；
     - 在 `KnowledgeRuntime.review()`（L363）仅当 `work.kinds.includes('skills')` 时同步调用 `onSkillsChanged({ agentId: config.agentId, scope: 'project' })`。
     - 普通记忆事实写入（L209）、记忆复盘（L349）与 Dreaming（`dreaming.ts` L406/L875）只继续触发 `knowledge.changed`，供 `KnowledgeRuntime` 自身恢复使用。
  2. `packages/product-contracts/src/runtime-notification.ts:19`：`'configuration.catalog.changed'` 扩展为 `z.object({ agentId: id.optional() })`（`agentId` 省略表示节点级变更，如 `global` Skill 写入）。
  3. `packages/dsh-integration/src/client.ts:180` 与 `configuration-inspector.ts`：`inspector.invalidate(scope?: { agentId?: string; workspace?: string })` 支持局部失效——携带 `agentId`/`workspace` 时仅中止并失效匹配该 `agentId` 或同一 `cwd/workspace` 的 `flights`/`failures`，不打断同节点其他无关 Agent 的在途检视与无关 `spare`；无参调用则全节点失效。
  4. `apps/node/src/main.ts`：
     - 移除 L1916 中 `|| method === 'knowledge.changed'` 对 `publishCatalogChange()` 的触发；收到 `configuration.catalog.changed` 时若携带 `agentId` 则传 `{ agentId }`（并附节点已知的该 Agent `workspace_root` 供本地 `inspector.invalidate` 同步失效同工作区 Agent），否则节点级失效；
     - L1067（`node.plugins.request` 变更成功后）改为调用 `publishCatalogChange({ agentId: input.agent_id })`。
  5. `packages/product-contracts/src/im-gateway-inputs.ts:79`：`'node.capabilities.changed'` schema 扩展为 `z.object({ model_revision: text.optional(), agent_id: id.optional() })`（向后兼容旧节点）。
  6. `apps/im-server/src/gateway.ts:720-733` & `src/catalog-reads.ts`：
     - 新增 `CatalogReads.invalidateAgentScope(nodeId, agentId, sharedWorkspaceRoot)`：当 `node.capabilities.changed` 携带 `agent_id` 时，精准失效该 `agent_id` 以及同节点上共享同一 `workspace_root` 的所有 Agent 缓存槽，不清空其他 Agent 缓存，且**不触发**后台 `readNodeCreationCapabilities`。
     - 当未携带 `agent_id`（节点级模型/全局 Skill 变更）时，执行 `invalidateNode(nodeId)`；**仅当该节点当前在 `agent_profiles` 中尚无已创建的活跃助手（首次引导/建助手阶段）时**才在 `setImmediate` 后台预热 `readNodeCreationCapabilities`，已有活跃助手的常态节点改为按需懒刷新。

### D3. 严守全部真实插件与 `.env` 边界放开标准工作区 `spare` 复用，并统一 POSIX 启动加载进度预算

**结论：核对全部三类真实 Nano 插件源与 `.env*` 后，允许确认干净的标准工作区（含非空现有助手与本地 E2E 工作区）在 macOS 上领用并自动续补 `spare`；同时对所有 POSIX 托管检视（macOS / Linux）统一启用模块加载进度预算。**

- **严格保守的 `canUsePrewarmedSpare(input)` 谓词**（任一文件系统异常均 fail-closed 返回 `false`）：
  1. 平台为 `darwin`（与 `prewarm()` 一致）、`input.method === 'catalog'` 且 `installedProfile(input)` 为真；
  2. **无 `.env*` 文件**：`readdir(input.cwd)` 中不存在任何匹配 `/^\.env(?:\.|$)/` 的条目（并核对工作区根到 `cwd` 间不存在 `.env*`）；
  3. **无任何自定义扩展 manifest（覆盖 `global`、`agent`、`workspace` 全部三类）**：遍历 `Object.values(input.config.extensions ?? {})`，每一项必须为空，或是绝对路径且 `lstat(manifest)` 返回 `ENOENT`（任何相对路径或真实存在的 `~/.nanoassistant/plugins/plugins.json`、Agent/Workspace 扩展文件均返回 `false`，保证 `configuration-inspection-prewarm.test.ts:69-93` 原样通过且不违反 `profileContext.cwd` 约束）；
  4. **无 Agent 私有自定义 Cordis 插件内容**：解析 `join(resolveAgentHome(input.config, input.cwd), 'plugins')`（遵循 `workspace-tools.ts:160-163, 202-206` 与 `agent-context.ts:12-23` 的同一结构，因为 `initializeContextProfile` 会在每个现有助手首次启动时自动写入仅含随包 `dsh-agent-context` 的 `package.json` 与空 `cordis.patch.yml`）。判定规则：若该目录不存在（`ENOENT`）、为空目录，或**仅包含随包 `agentContextBundle`（`dsh-agent-context`）且无其他自定义 dependencies/bundles、`cordis.patch.yml` 为空（`patches.length === 0`）、无 `localPackageNames` 与 `linkedRoots`（无多余目录/自定义入口）**，则视为干净并放行 `spare`；只要检测到任意非随包自定义插件、非空 `patches`、本地/链接包或任何文件系统/解析异常，均 fail-closed 返回 `false` 走原生冷启。
  - 满足 `freshDefaultWorkspace && shippedCreationCatalog` 时仍走 `fresh = true`；满足 `canUsePrewarmedSpare` 但目录非空时走 `taken = spare` 且 `fresh = false`（照常扫描真实 `cwd` 下 `.agents/skills` 与 `agentHome`，仅省去 1,612 模块冷加载）。
  - **续补预热**：`configuration-inspector.ts:199` 更新为 `if ((fresh || spareEligible) && owned.generation === this.generation && !owned.abort.signal.aborted) this.prewarm();`，确保标准现有助手消费一次 `spare` 后自动补充至多 1 个空闲 `spare`。
- **POSIX 统一启动加载进度预算（`packages/product-contracts/src/configuration-rpc.ts`）**：
  - `inspectionTimeouts(false, ...)` 统一返回 `startupMs = 20_000`、`startupIdleMs = 7_000`（`workerMs = 7_000`）、`managedWorkerMs = 7_000`、`cleanupMs = 500`、`nodeMs = 28_000`、`rpcMs = 29_000`（`ConfigurationInspector` 仍仅在 `installedProfile(input)` 为真时激活 `startupMs`，非标准测试/自定义 patch 保持 `startupMs = 0, workerMs = 7_000`）。
  - 效果：无模块加载进展的真卡死仍在 7 秒内因 `startup_stalled` 终止；挂载所有者扩展后的执行阶段仍受 7 秒限制；本地重负载下持续加载 1,612 个模块不再被 7 秒总预算误杀。

### D4. 打通双跳 RPC 错误码透传、提供零子进程轻量模型目录，并解耦前后端超时降级与自愈

**结论：跨 stdio `RpcPeer` 透传 `catalog_timeout`/`catalog_busy`；通过并行零子进程 `node.models.catalog`（`view=models` + `live_models`）在首屏与能力目录超时降级时均立即可选模型与推理档位；拆开轻量设置与能力区只读保护，页顶仅保留整页阻塞，在能力与自动化区块原位展示超时状态并执行最多 2 次透明退避自愈。**

1. **双跳 stdio `RpcPeer` 错误码透传闭环**：
   - `packages/dsh-integration/src/client.ts:174-179`：`configuration.inspect` handler 捕获 `InspectionError` 后包装为 `new RpcError(-32000, error.message, { diagnostic_code: error.code })` 再抛出，确保 `src/rpc.ts:207-214` 将 `diagnostic_code` 完整序列化跨过第一跳 stdio。
   - `packages/dsh-integration/src/index.ts` `prepare()`：捕获 `preview(...)` 抛出的 `RpcError`，若 `data?.diagnostic_code` 为 `'catalog_timeout'` 或 `'catalog_busy'`，直接返回结构化 `{ ready: false, error_code: diagnosticCode, message }`（第二跳无损返回 Node）。
   - `apps/node/src/main.ts:1733-1739`：`prepare` 的 `catch (error)` 一律先调用 `reportError(error)` 记录真实日志；若 `error` 是 `InspectionError` 或 `RpcError` 且含 `diagnostic_code ∈ {'catalog_timeout', 'catalog_busy'}`，同样返回对应 `error_code`（纵深防御）；仅真正查询运行占用失败或其他非检视异常时才返回 `capability_usage_unavailable`。
   - `apps/im-server/src/control.ts`：`safeRejections` 新增 `'catalog_timeout'`、`'catalog_busy'`；状态码映射：`catalog_timeout` → `504`，`catalog_busy` / `capability_usage_unavailable` → `503`。
2. **零子进程轻量模型目录 `node.models.catalog` 与并行 `view=models` / `live_models`（决策 2B）**：
   - 新增 Node RPC `node.models.catalog`（`packages/product-contracts/src/node-rpc.ts` & `apps/node/src/main.ts`）：直接复用 `apps/node/src/capabilities.ts:75-93` 抽出的纯内存投影 `projectModelCatalog(config, workerRuntimesCatalog, cachedModelReasoning)`，零 DSH 子进程、毫秒级返回 `{ platform_default_model, models, worker_runtimes }`（含每模型配置的 `provider`、`display_name`、`provider_display_name` 与安全 `reasoning` 描述符；节点在内存按 `model_revision` 缓存最近一次完整检视获得的 `model_reasoning` 并在模型配置修订变更时清空，使内置模型在目录未就绪/超时降级时也能保留推理档位列表；不暴露密钥）。
   - `apps/im-server/src/control-routes.ts`（`GET /im/v1/agents/:agent_id/settings`）：
     - `view=saved` 保持零节点 RPC（严守首屏不等待节点规则），若 IM 内存已持有当前连接同 `model_revision` 的缓存模型目录则一并附带 `live_models`，否则为 `null`。
     - 新增轻量视图 **`view=models`**（沿用 `packages/product-contracts/src/im-http-query.ts:57` 已声明的可选 `view` 查询参数，扩展 `im-control-http.ts:66-68` 请求构建器支持 `view?: 'saved' | 'models'`，并在 `apps/im-server/src/control-routes.ts:490` 校验并派发 `'saved' | 'models'`）：仅执行 3 秒有界超时的纯内存 `node.models.catalog`（按 `(node_id, connection, model_revision)` 复用 IM 内存缓存），零 DSH 子进程、毫秒级返回 `{ config, node, display, live_capabilities: null, live_models, pending_operation, ready: false }`。
     - 完整 `GET /settings`：若 `readAgentCatalog` 成功，直接从 `live` 投影 `live_models` 并更新 IM 内存模型缓存；若 `readAgentCatalog` 超时或失败（`live === null`）且 `connection` 仍在线、无 `pending_operation`，同时以缓存或短超时 `node.models.catalog` 填充 `live_models`（保持 `live_capabilities: null`、`ready: false`）。
     - 响应新增可选字段 `live_models`（在 `packages/product-contracts/src/im-control-catalog.ts` 声明、经 `im-control-http.ts` 导出并重新生成客户端契约）。
3. **Web（Desktop 共享）与 iOS 原生同步解耦、原位提示与透明退避自愈（决策 1B + 2B + 3A + 4B）**：
   - **并行首屏加载与模型/推理档位消费（2B + 3A）**：
     - Web（`use-agent-settings-state.ts`、`im-agent-config-api.ts:672`、`agent-detail-page.tsx`）与 iOS（`AgentConfigView.swift`）打开设置页时**并发**发起 `view=saved`、`view=models` 与完整 `GET /settings`（首屏 0ms 呈现基础资料，~10ms 填充完整可选模型与推理档位，无需等待能力检视返回或超时）。
     - 当 `live_capabilities === null` 时，两端均优先消费 `live_models`（再退回 `display?.models`）填充默认模型、备用模型与 `platform_default_model`；切换目标模型时，若 `live_models` 携带 `reasoning.kind === 'selectable'` 则按正常规则提供可选档位，若目标模型尚未探测/声明 `reasoning`（如节点刚重启首次检视未完成），则将 `reasoning_effort` 重置为继承（`null`）（3A），由节点 `configuration.apply` 最终权威校验。
   - **轻量区 vs 能力区局部只读与保存门禁**：
     - 两端拆分为 `basicReadOnly`（仅受 `denied || connectionReadOnly || pendingOperation || deleting || roleSaving` 约束）与 `capabilitiesReadOnly`（`basicReadOnly || !ready || fetchingCapabilities`）。
     - 仅修改轻量字段（`hasCapabilityOrEnvironmentDiff(draft, savedConfig) === false`）且 `nodeOnline && !pendingOperation && !versionConflict && !basicReadOnly` 时，**允许在 `live_capabilities === null`、首屏能力加载中、甚至后台退避重试 `isFetching === true` 期间直接点击保存**（Web 同步解除 `agent-detail-page.tsx:1298` `configSaveBlocked` 与 L1310 `mutationFn` 对轻量保存的 `!ready` / `isFetching` 误拦截；iOS 同步拆分 `basicDisabled` 与 `capabilitiesDisabled`）。
     - 凡触及能力/环境字段（Feature、工具、Skill、工作区、执行架构、主运行引擎）仍须等待 `live_capabilities` 就绪。
   - **页顶克制 + 能力区原位透明退避自愈（1B + 4B）**：
     - **页顶横条（1B）**：仅在整页级阻塞（节点离线、连接未知、无权限、存在未决配置操作，或 `live_models` 亦不可用导致全页读取失败）时展示。当节点在线、无未决操作且仅能力目录刷新中/超时/失败时，**页顶不再挂黄色报错横条**，不打扰查看或修改基本资料与模型的用户。
     - **能力区与自动化区原位提示与透明重试（1B + 4B）**：Web（`activeSection === 'abilities'` 能力页签与含 `cron_scheduling`/`heartbeat` 开关的 `activeSection === 'automation'` 自动化页签内原位渲染）与 iOS（能力与自动化对应入口原位渲染，修正 L460 在线超时误标「离线配置摘要」与 L1220 硬编码「等待节点确认配置」）在 `node.state === 'online'` 且 `display.error?.code === 'timeout'` 时：
       - 前台在线状态下自动按 **3 秒、8 秒** 执行最多 **2 次**退避重拉（保留用户未保存草稿、不阻塞轻量保存）；
       - 自动重试期间明确提示「能力目录刷新超时，正在自动重试…」/ `"Capability refresh timed out; retrying automatically…"`（同时保留手动「刷新状态」按钮）；
       - 一旦刷新成功即自动消除原位提示并解锁能力与自动化开关；2 次后仍超时则停止自动重试并切换为「节点较忙，能力目录刷新超时（当前展示上次确认结果），请稍后点击刷新」/ `"Node is busy; capability refresh timed out (showing last confirmed snapshot). Click refresh shortly."`。
     - **保存报错文案**：Web（`agent-detail-page.tsx`、`src/IM/frontend/src/i18n/{zh,en}.json`）与 iOS（`AgentCreateView.swift:795-806` `agentError`）统一补齐 `catalog_timeout`（节点响应超时，未能完成配置校验，修改未保存，请稍后重试）、`catalog_busy`（节点当前较忙，未能完成配置校验，修改未保存，请稍后重试）及 `capability_usage_unavailable`（暂时无法确认助手正在使用哪些功能，修改未保存，请稍后再试）。

## 接口与数据流

### 主流程 1：能力目录超时降级时直接换模型并秒级保存

```mermaid
sequenceDiagram
  participant User as Web / Desktop / iOS
  participant IM as apps/im-server
  participant Node as apps/node
  participant DSH as packages/dsh-integration

  User->>IM: GET /im/v1/agents/:id/settings?view=saved (首屏零检视即显)
  User->>IM: GET /im/v1/agents/:id/settings?view=models (并行轻量模型)
  IM->>Node: node.models.catalog (纯内存 <5ms)
  Node-->>IM: 200 {platform_default_model, models, worker_runtimes}
  IM-->>User: 200 {live_models} (~10ms 模型下拉全齐，无页顶横条)
  User->>IM: GET /im/v1/agents/:id/settings (并行完整能力目录)
  IM->>Node: agent.capabilities.resolve (deadline 28s)
  Node-->>IM: 504 catalog_timeout
  IM-->>User: 200 {ready: false, live_capabilities: null, live_models, display: {source: last_known, error: timeout}}
  Note over User: 仅「能力」区原位提示「正在自动重试…」+ 3s/8s 最多2次重拉<br/>基本资料与模型区零打扰、直接可用
  User->>IM: PATCH /im/v1/agents/:id/config (仅改 default_model)
  IM->>Node: agent.config.apply (operation_id, candidate)
  Node->>DSH: configuration.prepare(candidate)
  Note over DSH: requiresCapabilityPreparation === false<br/>prepareLightweight() 登记零目标预留，跳过 preview()
  DSH-->>Node: {ready: true}
  Node->>DSH: configuration.apply(candidate)
  Note over DSH: matches() === true；进程内校验 resolveModelInfo & reasoningEffort
  DSH-->>Node: {effective: true}
  Node-->>IM: {status: "applied", agent}
  IM-->>User: 200 OK (秒级生效)
```

### 主流程 2：能力保存遇超时时的双跳错误码透传

```mermaid
sequenceDiagram
  participant User as Web / Desktop / iOS
  participant IM as apps/im-server
  participant Node as apps/node
  participant DSH as packages/dsh-integration
  participant Insp as ConfigurationInspector

  User->>IM: PATCH /im/v1/agents/:id/config (修改 Feature / 工具 / Skill)
  IM->>Node: agent.config.apply
  Node->>DSH: configuration.prepare
  DSH->>Node: configuration.inspect (validationOnly: true)
  Node->>Insp: inspect(method='catalog', validationOnly=true)
  Insp-->>Node: throws InspectionError('catalog_timeout')
  Note over Node: client.ts 包装为 RpcError(-32000, msg, {diagnostic_code: 'catalog_timeout'})
  Node-->>DSH: JSON-RPC error (data.diagnostic_code='catalog_timeout')
  DSH-->>Node: {ready: false, error_code: 'catalog_timeout', message}
  Node-->>IM: {status: 'rejected', error_code: 'catalog_timeout'}
  IM-->>User: 504 {detail: {code: 'catalog_timeout', message}}
  Note over User: 提示「节点响应超时，未能完成配置校验，修改未保存」并保留草稿
```

### 协议字段增量与契约同步

- `packages/product-contracts/src/im-gateway-inputs.ts`（L79）：`'node.capabilities.changed'` 新增可选 `agent_id?: string`。
- `packages/product-contracts/src/runtime-notification.ts`（L19）：`'configuration.catalog.changed'` 中 `agentId` 改为可选（`agentId?: string`）。
- `packages/product-contracts/src/runtime-control-rpc.ts`：`inspectionInput`（`configuration.inspect`）与 `catalogInput`（`configuration.catalog`）新增可选 `validationOnly?: boolean`。
- `packages/product-contracts/src/configuration-rpc.ts`：`inspectionTimeouts(false, ...)` 统一 POSIX 启动预算 `startupMs = 20_000`、`nodeMs = 28_000`、`rpcMs = 29_000`。
- `packages/product-contracts/src/node-rpc.ts`：新增零子进程 RPC `node.models.catalog`（请求 `{}`，返回 `{ platform_default_model, models, worker_runtimes }`）。
- `packages/product-contracts/src/im-http-query.ts`（L57）、`im-control-http.ts`（L66–68）& `im-control-catalog.ts`（L86–89）：扩展 `GET /im/v1/agents/:agent_id/settings` 的 `view` 请求构建与服务端派发支持 `'saved' | 'models'`，并在 `settings` 响应新增可选 `live_models`。
- 执行 `pnpm run generate:client-contracts` 并通过 `pnpm run check:client-contracts` 校验生成物。

## 五端对齐矩阵

| 平台 | 处置方式 | 具体同步内容与验证投影 |
|---|---|---|
| `Web` | `native-sync` | 同步 `im-agent-config-api.ts`、`use-agent-settings-state.ts`、`agent-detail-page.tsx`、`settings-read-notice.tsx` 及 `src/IM/frontend/src/i18n/{zh,en}.json`：并行拉取 `view=models` 消费 `live_models`、拆分 `basicReadOnly`/`capabilitiesReadOnly`、解除轻量保存在 `!ready` 与后台重拉 `isFetching` 时的拦截、将能力目录超时提示收口到「能力」区原位（页顶仅展示整页阻塞）、补齐 `catalog_timeout`/`catalog_busy` 文案、超时最多 2 次显式透明退避自愈；由 Vitest 组件测试与真实浏览器 E2E 旅程验证（M1） |
| `Desktop (macOS)` | `shared` | 主窗口通过 WebView 直接复用 `src/IM/frontend` 设置页、模型选择、错误提示与自动恢复交互；本机节点能力（含 macOS `spare` 复用与启动进度预算）同步覆盖在 `Node (macOS / Windows / Linux)` 项（M1） |
| `Desktop (Windows)` | `shared` | 同上，主窗口 WebView 共享前端逻辑；Windows 节点保留既有 `windowsInspectionStartupMs` 与 PID 复用租约清理契约（M1） |
| `iOS` | `native-sync` | 同步 `AgentConfigView.swift` 与 `AgentCreateView.swift`：补齐首屏 `view=saved` 与 `view=models` 并发读取、解码并消费 `live_models`、拆分 `basicDisabled`/`capabilitiesDisabled` 允许首屏与超时降级态编辑并保存轻量配置、页顶仅展示整页阻塞并将目录超时提示收口到能力区原位（修正 L460 离线摘要误标与 L1220 硬编码提示）、`agentError` 补齐 `catalog_timeout`/`catalog_busy`/`capability_usage_unavailable`、超时最多 2 次透明退避自愈；由 Swift 单元测试与独立 iOS 模拟器实测验证（M1） |
| `Node (macOS / Windows / Linux)` | `native-sync` | 同步 `packages/product-contracts`、`packages/dsh-integration`、`apps/node`：写路径轻量短路 + `CapabilityState.prepareLightweight`、`validationOnly` 精简校验、`node.models.catalog` 纯内存模型目录、`KnowledgeRuntime.skill()`/`review()` 精准技能失效与停止 `knowledge.changed` 风暴、双跳 `RpcError.data.diagnostic_code` 透传、macOS 严守三类插件源与 `.env*` 的 `spare` 复用与续补、POSIX（macOS 与 Linux）统一 20s 模块加载进度预算（注：`prewarm()` 仍仅启用 macOS，Linux 通过 POSIX 启动进度预算 + 轻量短路 + 止风暴受益）；由单元/集成测试与隔离真实节点栈验证（M1） |

## 随包内置 Skill 与离线评测底座影响判断

- **随包内置 Skill**：本次不新增、重命名或修改任何模型工具参数、Feature 依赖、配置项语义或行为指引，对 `packages/personal-assistant/assets/skills/` 无影响，不触发 `agent-context-review`。
- **离线评测底座**：不触及 `runtime-assembly.ts`、PA 生命周期/时钟/任务宿主钩子或 `evals/` 宿主，无需同步 `evals/`；仍运行 `tests/contract/test_evaluation_worker_wire.py` 确认无回归。

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| G1 代码、契约与跨端一致性审查 | 轻量保存短路与 `prepareLightweight` 是否守住能力安全边界与并发预留互斥；`KnowledgeRuntime.skill()`（含 `project`/`global`）与 `knowledge.changed` 拆分是否止住风暴且不漏新技能失效；`canUsePrewarmedSpare` 是否覆盖全部三类插件源与 `.env*` 并正确续补；双跳 `RpcPeer` 错误码透传、`node.models.catalog`、`live_models` 与五端 delta-spec/契约是否闭合 | `change-code-review`（M1 完成后） | 审查最终 diff、规范 delta-spec 核对、全部定向/全量单测与合约检查（`check:client-contracts`、`docs_check.py`、`check_platform_parity.py`、`tests/contract/`） |
| G2 真实产品旅程与前端体验审查 | 真实隔离栈下：① 目录慢读或超时降级态（含后台自动重试窗口），Web 与 iOS 在基本资料/模型设置页零页顶报错打扰，均可通过并行 `view=models` / `live_models` 快速切换默认模型并秒级保存成功；② 真实能力保存超时诚实提示节点超时并保留草稿，不再报「无法确认正在使用哪些功能」；③ 切入能力与自动化页签时原位提示清晰（重试中显示「正在自动重试…」、2 次失败后停手并保留手动刷新、成功后自动消条并解锁开关），且 iOS 不再误标「离线配置摘要」；④ 普通记忆更新零 `preview` 风暴、标准工作区命中 `spare`（`prewarmed: true`）且 `skill_manage` 写入新技能后设置页可见 | `product-journey-review` + `frontend-experience-review`（M1 完成后，同一审查者共用同一隔离现场） | 真实 `./scripts/e2e-up.sh --profile daily` 隔离栈（真实 IM + Node + DSH）+ Playwright 真实浏览器（桌面 1440px 与窄屏）+ 独立 iOS 模拟器实操截图 + 节点 `gateway.log` 原始结构化日志证据 |

**关键旅程录屏**：**需要录制**。在最终受审版本的隔离 E2E 现场，使用 Web 桌面端（1280×800）录制关键场景（约 30–60 秒）：① 能力目录慢读/超时降级态下，页顶零报错打扰、默认模型下拉快速就绪并秒级切换保存成功；② 切到「能力」区块可见原位「正在自动重试…」提示与只读保护，负载恢复后自动重拉成功并消除原位提示解锁能力区；③ 能力改动遇超时时诚实展示节点超时提示而非「无法确认正在使用哪些功能」。录屏存于本地 scratch 目录随最终回复交付给 owner，不入库。

## 契约层增量 (delta-spec)

- **Gateway**：[docs/specs/gateway/agent-capabilities.md](../../../specs/gateway/agent-capabilities.md) — 详见 [specs/gateway/agent-capabilities.md](specs/gateway/agent-capabilities.md)：在保留 `临时能力检查不污染或阻塞持久执行` 既有全部 6 个 Scenario 的基础上，修订现有助手启动预算与轻量保存边界，并新增轻量短路、`catalog_timeout`/`catalog_busy` 错误区分、标准工作区 `spare` 复用及记忆与技能失效分离 Scenario。
- **IM**：[docs/specs/im/agents-nodes.md](../../../specs/im/agents-nodes.md) — 详见 [specs/im/agents-nodes.md](specs/im/agents-nodes.md)：精确修订现行 `节点 runtime 能力按需向在线网关解析,不入库快照` 与 `已保存配置的首次展示不等待节点能力检查` 两项 Requirement，并新增 `配置保存校验超时透传与目录超时退避自愈` Requirement。

## 风险与回退

- **风险 1：`requiresCapabilityPreparation` 遗漏新增敏感字段**
  - **缓解**：测试中对 `AgentConfiguration` 所有字段做穷举分类断言，任何未登记为轻量的字段默认 fail-closed 走完整能力校验。
- **风险 2：`spare` 被含 `.env*`、`extensions.global` 或 `agentHome/plugins/` 自定义插件的工作区误领用**
  - **缓解**：严格检查全部三类插件源与 `.env*`，任一读取异常 fail-closed 回退原生冷启，并保留 `configuration-inspection-prewarm.test.ts` 全量回归。
- **风险 3：需同步演进的既有契约测试**
  - 实施期需显式核对并按新契约同步以下既有测试（均须确认新行为符合更新后的 canonical spec，不降级任何不变量）：
    - `src/IM/frontend/src/features/settings/agents/agent-edit.test.tsx:157-175`（原断言目录失败阻断全部保存 → 更新为「阻断能力保存、放行轻量保存且展示 `live_models`」）
    - `packages/dsh-integration/tests/configuration-inspection-prewarm.test.ts`（保留 `extensions.global` / `.env` 禁用 `spare` 断言，补充干净非空标准工作区命中 `spare` 与续补用例）
    - `packages/dsh-integration/tests/configuration-inspection-deadlines.test.ts`（同步 POSIX 标准配置现有助手统一启动预算断言，保留非标准 patch 与停滞 7s 必杀断言）
    - `apps/im-server/tests/personal-agent.test.ts:234-268`（验证无助手节点 `node.capabilities.changed` 仍预热复用，并新增已有助手节点不触发后台 `preview` 风暴用例）
- **回退方案**：纯代码改动，无数据库结构变更或不可逆迁移；全部新增协议字段（`agent_id`、`validationOnly`、`live_models`）及 `node.models.catalog` 均向后兼容，可整单 `git revert`。

## 一次性部署迁移

无。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 IM / Node / DSH 栈 | `./scripts/e2e-down.sh` | `./scripts/e2e-up.sh --profile daily` | `.e2e-env` 中 `IM_URL/health` 返回 200 且节点在线 |
| iOS 独立模拟器（按需） | `xcrun simctl shutdown "$NANO_IOS_SIMULATOR_ID"` | 指定独占 `NANO_IOS_SIMULATOR_ID` 与 `NANO_IOS_BUILD_ROOT` 运行 `./src/IM/ios/scripts/build.sh` | 模拟器启动并连接隔离 IM URL |

**Review 驱动方式**：通过隔离栈真实 Web 浏览器与独立 iOS 模拟器操作助手设置页（基本资料、模型与推理、能力开关、保存与目录刷新），并结合隔离节点日志（`gateway.log`）核对 `inspection.start`、`prewarmed`、`catalog_timeout` 与零无效 `preview` 风暴；受控慢读/超时注入仅用于复现超时降级与退避自愈路径，真实模型不发起公网计费调用。

**验收前置**：本机已安装 Node/pnpm 与 Playwright 浏览器；iOS 模拟器构建环境可用（`xcodebuild` + 可用 iOS Simulator runtime）。

## Milestones

本次所有改动沿同一条配置读/写链路紧耦合（契约、检视器、Node、IM、Web/iOS 需一起验证端到端闭环），采用单一 `M1`。

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| `M1-settings-catalog-save-isolation` | 配置检视提速止风暴、轻量保存短路与五端降级自愈 | 无 | 无 | `packages/product-contracts`、`packages/dsh-integration`、`apps/node`、`apps/im-server`、`src/IM/frontend`、`src/IM/ios`、相关测试与 specs | `[reviewer]` 1) 真实隔离栈下目录慢读或超时降级态（含后台退避自动重试窗口）Web 与 iOS 在基本资料/模型设置页零页顶打扰，均可通过并行 `view=models` / `live_models` 快速切换默认模型并毫秒/秒级保存成功，非法模型/推理强度仍被拒绝；2) 实际改动能力时依赖与占用保护完整生效，能力保存超时经双跳 RPC 诚实提示节点超时（504）而非「无法确认正在使用哪些功能」；3) 本地干净标准工作区命中 `spare` 亚秒返回，含 `extensions.global`/`agentHome/plugins` 非随包插件/`.env` 目录保持原生冷启，POSIX 慢加载不 7s 误杀，真卡死 7s 必杀；4) 普通记忆更新零 `preview` 风暴，`skill_manage` 写入 `project`/`global` 技能精准刷新缓存；5) Web（Desktop 共享）与 iOS 在能力与自动化页签原位展示清晰超时与「正在自动重试…」提示、最多 2 次退避自愈消条、不误标离线摘要，能力与自动化开关保持保护。<br>`[worker]` 1) 补齐失败先行的回归单测与集成测试（覆盖 `AgentConfiguration` 穷举字段分类、轻量短路与 `prepareLightweight` 并发预留、非法模型拒绝、能力占用保护、双跳 `RpcError.data.diagnostic_code` 透传、`validationOnly` 去重隔离、`knowledge.changed` 不清缓存与 `skill_manage` `project`/`global` 精准失效、`canUsePrewarmedSpare` 全三类插件源与 `.env*` 正反例及续补、POSIX 进度与停滞中止、`node.models.catalog`、`view=models` / `live_models`、Web/iOS 局部只读与能力/自动化原位透明退避自愈）；2) 运行 `pnpm run generate:client-contracts` 与 `pnpm run check:client-contracts`、后端/前端/iOS 测试、`scripts/docs_check.py`、`scripts/check_platform_parity.py`、`tests/contract/` 全绿；3) 在隔离 E2E 现场留存 Web 关键旅程录屏、Web/iOS 截图与 `gateway.log` 原始指标证据供独立审查核验。 |
