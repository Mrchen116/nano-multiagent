# Gate 2 Design Review: feat-850-remote-node-worker-runtimes

## Round 1

### Metadata

- **Reviewer**: independent `change-design-reviewer` subagent (`a3a8ffca-4d50-4a97-b912-ecf6b8e768b4`)
- **Review Mode**: `full`
- **Mode Reason**: Round 1 initial Gate 2 review of the frozen design package (`spec.md`, `design.md`, and 3 `delta-specs/*.md`) grounded against the worktree codebase at `/Users/czj/Repos/nano-multiagent/.worktrees/feat-845-agent-worker-runtime-selection`.
- **Started At**: `2026-12-01T18:40:49+09:00`
- **Completed At**: `2026-12-01T18:48:32+09:00`
- **Duration**: ~8m

### Verdict

**Issues Found** (`Changes Requested`) — **4 CRITICAL / 3 WARNING**

---

### Coverage & Evidence

1. **现状断言与真实代码组装核实**：
   - 已核对 `packages/product-contracts/src/{node-rpc,runtime-rpc,desktop-local}.ts`、`packages/dsh-integration/src/{index,agent-config,global-mode,personal-security}.ts`、`packages/dsh-integration/src/policy/{approval,codex,cc,classifier,review-session}.ts`、`packages/dsh-integration/src/local-workers/{policy,manager}.ts`、`apps/node/src/{configuration,capabilities,capability-requests,main,runtime-partitions,local-bridge,local-admin,model-setup,worker-models,approval,node-rpc,cli}.ts`、`apps/desktop/src/host_server.rs`、`apps/im-server/src/{control-routes,agent-creation,catalog-reads,agent-settings,gateway,node-rpc,node-updates}.ts`、`src/IM/frontend/src/features/settings/{im-settings-api.ts,agents/im-agent-config-api.ts,nodes/node-details.tsx,nodes/nodes-page.tsx}`、`src/IM/frontend/src/desktop/{desktop-local-computer-card.tsx,desktop-api.ts}`、`src/IM/ios/NanoIM/Features/{Me/SettingsNodesView.swift,Me/ComputerUpdate.swift,Agents/AgentModels.swift}`。
   - 核实发现 4 处高风险代码落点/状态同步缺口（`R1-C1` ~ `R1-C4`）与 2 处契约/语义不一致（`R1-W1`、`R1-W2`）。
2. **关键决策与架构边界核实**：
   - 架构方向符合 `AGENTS.md` 红线：不让 `apps/im-server` 或客户端 import DSH，节点与 DSH 分区继续仅走 JSON-RPC stdio；代理、`gateway.environment` 与进程启停继续留在 `local-admin` 本地边界；单独新增 `PATCH /im/v1/nodes/:node_id/runtime-settings` 而不混入 `PATCH /im/v1/nodes/:node_id/config` 职责清晰、复用 `GET /im/v1/nodes/:node_id/capabilities` 与 `POST /im/v1/nodes/:node_id/workers/refresh` 避免了冗余读/刷新接口。
   - **原型边界核查**：未生成独立 `prototype.html` 合理（增量挂载在已有 Web `NodeDetails` 抽屉与 iOS `SettingsNodeView` 表单，无新视觉范式待裁决）。
   - **Agent Context 影响核查**：`design.md` L142-143 判断基本成立——`delegate_worker` 静态工具 schema 除 `computer_use` 边界外不变（但 `R1-C1` 指出当节点热增/热关全部外部 CLI 时，`mountDelegation` 必须对启用 `computer_use` 的活跃 Global Agent 重评估以保持 `computer_request_ref` 一致），动态 `runtime-context` 仍走 `nano-worker-runtimes`，静态 Prompt Cache Prefix 不受破坏。
   - **Approval `ReviewSession` 核查**：已核实 `packages/dsh-integration/src/policy/review-session.ts`（L69-72, L83）将 `plan.reviewer` 纳入 `trunk.fingerprint`，审批模型热更新后下一次 Codex/PA Disclosure 审核会自动废弃旧 reviewer trunk 并以新模型重建；CC/DSH 分类器（`classifier.ts` L16）与 PA input 审核（`personal-security.ts` L312）每次均即时读取 `config.approval?.reviewer`，无需额外清理状态。
3. **Delta-Specs 核实**：
   - `delta-specs/im-agents-nodes.md` 与 `delta-specs/im-ios-client.md` 锚定 canonical target 正确，但两份文件均沿用了与真实运行不一致的「跟随节点默认模型」文案（见 `R1-W2`）。
   - `delta-specs/gateway-agent-capabilities.md` 使用 `MODIFIED` 覆盖了既有 Requirement，但丢失了 canonical spec 中仍适用的 2 个 Scenario 与原有缓存/刷新条款（见 `R1-W3`）。
4. **Milestones 与审查编组核实**：
   - 单 M1 垂直闭环划分合理，Stage 4 编组 G1（`change-code-review`）+ G2（`frontend-experience-review` + `product-journey-review` 共享隔离栈）覆盖了本次核心目标。
   - M1 文件范围清单缺少实际必改文件 `packages/product-contracts/src/runtime-rpc.ts`、`apps/im-server/src/agent-creation.ts`、`src/IM/frontend/src/features/settings/agents/im-agent-config-api.ts`（已归入对应 `R1-C1` / `R1-C4`）。

---

### Issues

#### `R1-C1` [CRITICAL] Node 分区内存快照与 DSH 热更新链路存在多处真实落点缺口（分区重启回退、`runtime-rpc.ts` 漏列、`computer_use` 委派与 `applyRevisionOnly` 状态漂移）

- **位置**：`design.md` §接口与数据流（L110-112）、§风险与回退（L161）、§Milestones（L171）
- **代码证据**：
  1. **`packages/product-contracts/src/runtime-rpc.ts`（L57-118）漏列**：`RuntimeMethod` / `runtimeMethods` / `RuntimeHandlerMap` 由此文件唯一声明，`packages/dsh-integration/src/index.ts`（L1361-1377）经 `productHandlers satisfies RuntimeHandlerMap` 分发所有运行时 RPC。`design.md` 新增了 `runtime.approval.reviewer.updated`，但在现状分析、接口与数据流及 M1 文件清单中均未纳入 `packages/product-contracts/src/runtime-rpc.ts`。
  2. **分区重启/惰性启动会读回旧配置（与 `design.md` L161 断言相悖）**：`apps/node/src/main.ts`（L109, L213, L242）在节点启动时一次性计算 `const agents = config.agents.map(a => configuration.runtime(a))` 并传入 `RuntimePartitions`；每次分区启动/崩溃重启的 `initialize`（L242）直接发送内存中的 `agents: partition.agents`，**并不会**重新调用 `configuration.runtime(...)` 从 `config.yaml` 重读 `worker_runtimes` 或 `tool_approval_model`。若 `applyNodeRuntimeSettings()` 不同步更新 `agents[]` / `partition.agents[]`（或在 `initialize` 时基于 `configuration` 重算），任何分区重启或延迟启动的 PA 分区都会回退到热更新前的旧 `workerRuntimes` / `workerRuntime` / `approval.reviewer`。
  3. **DSH 分区内 `worker_runtimes` / `approval.reviewer` 热更新状态不闭合**：
     - `packages/dsh-integration/src/index.ts`（L1292-1298）的 `runtime.workers.catalog.updated` 仅调用 `workers.setWorkerCatalog(...)`，未同步更新 `this.configurations` 与 `ConfigurationScopes` 中 live `scope.config` 的 `workerRuntimes` / `workerRuntime`，也未对已挂载 `scope.delegation` 的活跃 Global Agent 重跑 `mountDelegation(scope)`（`packages/dsh-integration/src/agent-config.ts` L206-221）。当节点从仅开 `['dsh']` 热增开 `codex`（或关闭所有外部 CLI）时，已启用 `computer_use` 的活跃 Global Agent 不会热更新 `delegate_worker` 的 `computer_request_ref` 参数。
     - `packages/dsh-integration/src/agent-config.ts`（L67-73）的 `applyRevisionOnly` 通过 `isDeepStrictEqual(current, execution)` 判定是否为纯展示变更；若节点热更新后 `this.configurations` / `scope.config` 中的 `workerRuntimes`、`workerRuntime` 或 `approval.reviewer` 与 `NodeConfiguration.runtime()` 产物不一致（包括将已清除的 `reviewer` 写成 `null` 而非 `delete`/省略），后续纯改名会误判执行配置变动并卡在 `whenIdle`。
     - `ConfigurationScopes.allConfigurations()`（`agent-config.ts` L102）当前为 `private`，需暴露显式方法同时更新 `this.configurations`（预设模板）与 `this.agents`（经 `history.configuration()` 克隆的 live `scope.config`），且仅在 `config.approval` 已存在时赋值或 `delete config.approval.reviewer`。
- **未修后果**：实现将出现契约编译不闭合、分区重启/PA 懒启动回退旧审批模型或旧引擎集合、热开外部 CLI 后 `computer_use` 委派入口不生效以及 `applyRevisionOnly` 退化。
- **修改方向**：
  - 将 `packages/product-contracts/src/runtime-rpc.ts` 纳入设计与 M1 清单，注册 `runtime.approval.reviewer.updated`（入参 `{ reviewer: { provider: string; model: string } | null }`）。
  - 在 `apps/node/src/main.ts` 的 `applyNodeRuntimeSettings()` 中同步刷新内存 `agents[]` / `partition.agents[]`（或在分区 `initialize` 时按 `configuration.runtime()` 重投影最新 `workerRuntimes`/`workerRuntime`/`approval.reviewer`）。
  - 在 `ConfigurationScopes` 新增热更新方法：收到 `runtime.workers.catalog.updated` 时同步更新各配置副本的 `workerRuntimes` / `workerRuntime`（未定制 `workerPolicy` 时）并对有 `scope.delegation` 的活跃 Agent 触发 `mountDelegation(scope)`；收到 `runtime.approval.reviewer.updated` 时同步更新 `allConfigurations()` 中已存在 `config.approval` 条目的 `reviewer`（`null` 时 `delete config.approval.reviewer`）。

---

#### `R1-C2` [CRITICAL] `persistModels` 与 `persistRuntimeSettings` 并发执行会静默覆写刚保存的 `tool_approval_model`

- **位置**：`design.md` §可复用能力（L38）、§风险与回退（L160）
- **代码证据**：
  - `apps/node/src/model-setup.ts`（L69, L116, L141, L144）：`ModelSetup.start()` 在异步网络探测 `this.probe(...)` **之前**就以 `const next = { ...current, providers, ... }` 捕获了当时的 `current.tool_approval_model`。
  - `apps/node/src/configuration.ts`（L349-351, L375-383）：只要节点经历过任意一次模型保存，`this.value.llm.revision` 即存在，此时 `this.modelRevision` 只返回 `this.value.llm.revision`。随后 `persistModels(next, revision)` 仅检查 `revision !== this.modelRevision` 与 `assertModelUpdate(next, revision)`，然后用 `this.value.llm = next` 整对象覆写磁盘与内存。
  - 若用户在 `ModelSetup` 探测期间（或另一页未刷新模型服务时）经 `persistRuntimeSettings` 修改或清除了 `tool_approval_model`，且 `persistRuntimeSettings` 未改 `llm.revision`、`persistModels` 又直接写回 `next`，则 `persistModels` 会把 `tool_approval_model` **静默回滚成旧值**，造成 `config.yaml` 与 DSH 活跃分区的 `approval.reviewer` 状态分裂。
- **未修后果**：仅靠共用 `NodeConfiguration.persistence` 队列无法消除竞态；并发保存模型服务与调整审批模型会静默丢失用户的审批模型修改，甚至在删模型场景下产生脏引用或状态漂移。
- **修改方向**：
  - 在 `NodeConfiguration.persistModels()` 写队列内，于 `assertModelUpdate(llm, revision)` 通过之后，合并保留队列内权威的 `this.value.llm.tool_approval_model`（即 `ModelSetup` 不拥有 `tool_approval_model` 字段写权；有值保留，无值删除），而不是用探测前捕获的 `llm.tool_approval_model` 覆盖；并在 `design.md` §风险与回退与 M1 单测中显式覆盖该并发场景。

---

#### `R1-C3` [CRITICAL] Desktop 本机免重启热更新在前端活跃任务门禁、`host_server.rs` 响应链路与 `local-admin.ts` 环境比对/回退三处与真实代码脱节

- **位置**：`design.md` §关键决策 #4（L74-75）、§风险与回退（L162）、§Milestones（L171）
- **代码证据**：
  1. **前端提前拦截**：`src/IM/frontend/src/desktop/desktop-local-computer-card.tsx`（L706-727, L784-808）在点击保存时**先于任何网络请求**无条件执行 `if (running && (inspect.active_tasks ?? 0) > 0) { setConfirmBusyCount(...); return; }`，直接阻断提交并弹出重启确认；且保存提示栏与主按钮文案始终写死「待重启生效」「保存并重启生效」。`design.md` 未设计该组件按「是否修改 proxy / environment」分流门禁与提示文案。
  2. **Rust 宿主丢弃 `restarted` 字段且函数名错误**：`design.md` L75/L162 引用的 `saveDesktopLocalConfig` 在代码库中不存在；真实链条是 `desktop-api.ts` `saveDesktopLocalNodeConfig` → `apps/desktop/src/host_server.rs`（L1449-1485）`handle_local_config` → `apps/node/src/cli.ts`（L106-114）→ `apps/node/src/local-admin.ts`（L519）`updateLocalNodeConfig`。并且 `handle_local_config` 在调用 `local-admin config` 成功后**丢弃**了 `{ ok, restarted, running }`，改以二次 `local-admin inspect` 的 `DesktopLocalInspectResponse` 作为 HTTP 响应返回前端。
  3. **`local-admin.ts` 环境比对与桥接错误分流缺细节**：
     - `config.value.gateway?.environment` 可能为 `undefined`，而 `mergeDesktopEnvironment` 必返回新对象且键序可能变化，必须以语义键值集合相等（`undefined` 等价 `{}`、忽略键序）计算 `needsRestart`。
     - 若 `local.runtime_settings.update` 桥接返回业务拒绝（`ok: false`，如 `unregistered_approval_model` / `invalid_worker_runtime` / `foreign_owner`），必须直接转为 `LocalAdminHttpError(422/403)` 返回，**绝不能**按 L162 回退到本地写盘与重启；仅当桥接 socket 连接失败/超时时才回退到重启流程（且回退前仍需执行 `active_tasks > 0 && !confirm_restart` 的 409 校验）。
- **未修后果**：Desktop 在存在活跃任务时仅改引擎或审批模型仍会被前端 L786 弹窗阻断，无法满足 `spec.md` 场景 3 与验收标准；且 `env` 浅比对/错误回退会导致误重启或误吞校验错误。
- **修改方向**：
  - 修正设计文档中的函数名（`updateLocalNodeConfig` / `saveDesktopLocalNodeConfig`），明确说明 `DesktopLocalComputerCard` 根据草稿 `proxy` 与 `environment` 相对 `inspect` 的语义差异计算 `needsRestart`：当 `running && !needsRestart` 时跳过客户端 `active_tasks` 弹窗直接提交，并展示「免重启即时生效 / 保存设置」文案及保存成功反馈。
  - 明确 `updateLocalNodeConfig` 的语义 env 相等判定函数，并严格区分桥接「不可达/超时（回退重启路径并保留 409 门禁）」与「业务错误（直接 422/403 透传）」两类结果。

---

#### `R1-C4` [CRITICAL] 节点能力透传 `tool_approval_model` 漏列实际投影文件 `apps/im-server/src/agent-creation.ts` 与前端 `im-agent-config-api.ts`

- **位置**：`design.md` §现状分析（L21）、§接口与数据流（L84）、§Milestones（L171）
- **代码证据**：
  - `apps/im-server/src/control-routes.ts`（L177-186）：`GET /im/v1/nodes/:node_id/capabilities` 委托给 `apps/im-server/src/agent-creation.ts` 的 `readNodeCreationCapabilities()`（L188-202），后者按显式字段列表构造响应对象；`apps/im-server/src/catalog-reads.ts` 仅负责内存缓存与失效，不投影业务字段。
  - `src/IM/frontend/src/features/settings/agents/im-agent-config-api.ts`（L139-156, L366-383）：前端 `NodeCapabilitiesWire` / `CapabilitySnapshot` 及 `GET /im/v1/nodes/:node_id/capabilities` 解析位于此文件，而非 `im-settings-api.ts`。
- **未修后果**：按 `design.md` 仅修改 `control-routes.ts` / `catalog-reads.ts` / `im-settings-api.ts` 会导致 `tool_approval_model` 在 `readNodeCreationCapabilities()` 被白名单过滤丢失，Web 与 iOS 无法回显已保存的审批模型。
- **修改方向**：将 `apps/im-server/src/agent-creation.ts`（`readNodeCreationCapabilities` 增加 `tool_approval_model: r.tool_approval_model ?? null`）与 `src/IM/frontend/src/features/settings/agents/im-agent-config-api.ts`（`CapabilitySnapshot` / `NodeCapabilitiesWire` 及归一化函数增加 `tool_approval_model`）补入 §接口与数据流与 M1 文件范围。

---

#### `R1-W1` [WARNING] 同步探模存在 10s NodeRpc 超时假失败风险，且升级切换/恢复态拦截与错误码映射未完整收口

- **位置**：`design.md` §接口与数据流（L96, L105-109, L127-131）
- **代码证据**：
  1. `apps/im-server/src/node-rpc.ts`（L38）对普通非 inspection 命令默认施加 `10_000` ms 硬超时；而 `apps/node/src/worker-models.ts`（L22, L744）单个外部 CLI 探测超时即 `8_000` ms。按 `design.md` L127-128 在 `node.runtime_settings.update` 中先落盘再**同步等待** `workerModelCatalog.refresh()`，在慢/挂起 CLI 场景下极易突破 10s，导致配置已落盘生效却向前端返回 `504`。建议落盘后立即用 `workerModelCatalog.snapshot()` 扇出并返回成功，同时对新增未探测且已安装的外部 CLI 异步触发单飞 `refreshWorkerCatalogAndBroadcast(true)`（与 `apps/node/src/main.ts` L1010-1013 启动预热模式一致），若坚持同步探模则必须在 `node-rpc.ts` 为该命令分配充足超时并处理已落盘超时语义。
  2. 升级切换/恢复态保护：`apps/im-server/src/node-rpc.ts`（L33）与 `agent-settings.ts`（L39）对 `ctx.updates?.gate(nodeId)` 返回 `409`，而 `design.md` L96 未声明升级切换/恢复态的 `409` 及使用 `settingsConnection` 校验活跃连接；`apps/node/src/local-bridge.ts` 新增 `local.runtime_settings.update` 也需在 `apps/node/src/main.ts` 接入 `admitted()` / `updateHolding` 守卫以防热更新切换窗口并发写盘；iOS `SettingsNodesView.swift`（L132）目前仅判断 `node.update?.operation?.switching == true`，新增的 `NodeRuntimeSettingsView` 与入口需同步拦截 `node.update?.operation?.relay_gated == true`（对应 Web `nodeUpdateNeedsRecovery`）。
  3. 明确 `node.runtime_settings.update` 的 `error_code`（含 `packages/product-contracts/src/node-rpc.ts` `spec.invalid`）到 HTTP `422 / 409 / 503 / 502` 的映射规则。
- **未修后果**：新增开放未探测 CLI 时易出现配置已生效却报超时的假失败；升级恢复态下 iOS 或本机桥接存在放行写盘风险；非法请求体错误码映射不清。

---

#### `R1-W2` [WARNING] 工具审批模型空值文案「跟随节点默认模型」与真实运行行为（「跟随各助手自身模型」）矛盾

- **位置**：`design.md` §接口与数据流（L95）、`delta-specs/im-agents-nodes.md`（L10）、`delta-specs/im-ios-client.md`（L10）（源自 `spec.md` L35, L68, L74）
- **代码证据**：
  - `packages/dsh-integration/src/policy/approval.ts`（L255）、`packages/dsh-integration/src/policy/codex.ts`（L59）、`packages/dsh-integration/src/personal-security.ts`（L312）在 `config.approval?.reviewer` 未设置时，全部回退为 `{ provider: header?.config.provider ?? config.provider, model: header?.config.model ?? config.model }`，即**跟随各助手当前使用的模型**，而非节点的 `llm.default_model`。
  - `src/IM/frontend/src/desktop/desktop-local-computer-card.tsx`（L598）已准确表述为「跟随各助手自身模型（默认）」/ `"Follow each assistant's model (Default)"`。
- **未修后果**：Web 与 iOS 展示「跟随节点默认模型」会直接误导为不同助手配置了不同模型的用户，且与同一产品内 Desktop 本机卡片文案冲突。
- **修改方向**：将 `spec.md`、`design.md` 与 `delta-specs/{im-agents-nodes,im-ios-client}.md` 中对应空值选项文案统一修正为「跟随各助手自身模型（默认）」。

---

#### `R1-W3` [WARNING] `delta-specs/gateway-agent-capabilities.md` 的 `MODIFIED` 块丢失了 canonical spec 仍适用的两个 Scenario 与缓存/刷新条款

- **位置**：`delta-specs/gateway-agent-capabilities.md`（L6-18）
- **代码证据**：
  - Canonical `docs/specs/gateway/agent-capabilities.md`（L1386-1401）在 `### Requirement: 节点多选开放后台执行引擎，并支持零 Token 动态发现、缓存刷新与手动兜底` 下包含仍完全适用的主条款（`<ownerRoot>/worker-models-cache.json`、`node.workers.refresh`、`local.workers.refresh`）及 2 个 Scenario：
    1. `#### Scenario: 多选开放与存量单选配置平滑兼容`
    2. `#### Scenario: 零 Token 动态发现、本地快照缓存与独立单飞刷新`
  - `delta-specs/gateway-agent-capabilities.md` 声明为 `## MODIFIED Requirements`，却只保留了新增的 1 个 Scenario，丢弃了上述仍适用的 2 个 Scenario 与原有缓存/刷新正文。
- **未修后果**：按 delta-spec 归并协议用 `MODIFIED` 覆盖 canonical requirement 时，会意外删除 `feat-845` 已确立的存量单选兼容与零 Token 动态发现/缓存刷新契约。
- **修改方向**：在 `MODIFIED` 中完整保留原有主条款与 2 个仍适用的 Scenario 再追加新 Scenario，或将在线热更新与 `tool_approval_model` 拆为独立 `## ADDED Requirements`。

---

### Recommendations

- **`R1-R1`**：`docs/specs/im/desktop-client.md`（L152-155）当前仍以「图形化修改本机代理、多执行引擎开放与模型刷新、环境变量与安全审核模型并平滑重启生效」描述 Desktop 本机卡片；后续归并时建议顺手同步微调该条标题/描述与 `im-agents-nodes.md` 中 Desktop 免重启分流保持一致。
- **`R1-R2`**：`apps/im-server/src/control-routes.ts` 的 `POST /im/v1/nodes/:node_id/workers/refresh`（L148）目前用 `ctx.gateway.nodes.has(nodeId)` 校验在线，可与新增的 `PATCH /im/v1/nodes/:node_id/runtime-settings` 一并复用 `settingsConnection`（校验 `owner_id` 与 socket `readyState === 1`）并显式检查 `ctx.updates?.gate(nodeId)`。


---

## Round 2

### Metadata

- **Reviewer**: independent `change-design-reviewer` subagent (`a3a8ffca-4d50-4a97-b912-ecf6b8e768b4`)
- **Review Mode**: `delta`
- **Mode Reason**: All Round 1 issues (`R1-C1`–`R1-C4`, `R1-W1`–`R1-W3`) plus `R1-R1`/`R1-R2` were addressed in bounded edits to `spec.md`, `design.md`, and `delta-specs/*.md`; reviewed every modified section, re-verified newly touched Rust/TS/Swift seams (`apps/desktop/src/host_server.rs` L1469-1495), and retained unaffected Round 1 architecture/prototype/ReviewSession evidence.
- **Started At**: `2026-12-01T18:53:02+09:00`
- **Completed At**: `2026-12-01T18:54:06+09:00`
- **Duration**: ~1m

### Verdict

**Approved** — **0 CRITICAL / 0 WARNING**

---

### Coverage & Evidence

- **本轮覆盖变化范围**：
  - 核对修订后的 `spec.md`、`design.md` 与 `delta-specs/{gateway-agent-capabilities,im-agents-nodes,im-ios-client}.md`。
  - 核实 `apps/desktop/src/host_server.rs`（L1469-1495 `handle_local_config`）可直接从 `cfg_res.body` 提取 `restarted` 并注入二次 `inspect` 响应对象，方案可行且与 `desktop-api.ts` 闭环。
  - 全量检索确认旧文案/错误函数名（`跟随节点默认模型`、`saveDesktopLocalConfig`）已零残留。
- **未受影响项引用**：
  - `retained_from: Round 1` — 架构红线（`AGENTS.md` 边界）、不单独生成前端 HTML 原型裁决、`ReviewSession` `trunk.fingerprint` 审批模型切换自动重建机制、单 M1 垂直闭环与 G1/G2 审查编组均未改变，沿用 Round 1 核实证据。

---

### Historical Issue Closure

| Issue ID | Author Resolution | Round 2 Evidence | Status |
|---|---|---|---|
| `R1-C1` | 补入 `runtime-rpc.ts`、Node 内存 `agents[]`/`partition.agents[]` 重投影、DSH `ConfigurationScopes`（`workerRuntimes`/`workerRuntime` + `mountDelegation` 及 `approval.reviewer` 判空与 `delete`） | `design.md` L13, L81, L84-85, L133-135, L150-154, L185, L195 完整闭合 | **closed** |
| `R1-C2` | 在 `NodeConfiguration.persistModels()` 写队列内保留权威 `this.value.llm.tool_approval_model` | `design.md` L44, L80, L172, L184, L195 及 `delta-specs/gateway-agent-capabilities.md` L16 已明确 | **closed** |
| `R1-C3` | 对齐前端 `envChanged` 门禁与文案、`local-admin.ts`（`updateLocalNodeConfig` 语义 env 比对与业务错误 422/403/409 不回退重启）、`host_server.rs` `restarted` 透传与 `desktop-api.ts`（`saveDesktopLocalNodeConfig`） | `design.md` L18, L22-23, L30, L86-90, L186, L195 与 `host_server.rs` L1469-1495 一致闭合 | **closed** |
| `R1-C4` | 补入 `apps/im-server/src/agent-creation.ts`（`readNodeCreationCapabilities`）与 `im-agent-config-api.ts`（`NodeCapabilitiesWire`/`CapabilitySnapshot`） | `design.md` L26, L28, L46, L76, L99-100, L195 完整闭合 | **closed** |
| `R1-W1` | 热更新即时 `snapshot()` 返回 + 异步单飞 `refreshWorkerCatalogAndBroadcast(true)`；补齐 IM `ctx.updates?.gate(nodeId)`（409）+ `settingsConnection`（503）、Node `local-bridge.ts` `updateHolding`（409）、iOS `relay_gated` 与 `422/409/503/502/504` 映射；顺手收口 `workers/refresh`（`R1-R2`） | `design.md` L38, L82, L113-132, L146-162, L195 完整闭合 | **closed** |
| `R1-W2` | 统一空值审批模型文案为「跟随各助手自身模型（默认）」 | `spec.md` L35/68/74-75、`design.md` L21/77/112/195 及 3 份 `delta-specs/*.md` 均已统一且无旧文案残留 | **closed** |
| `R1-W3` | 将 `delta-specs/gateway-agent-capabilities.md` 改为独立 `ADDED` Requirement，完整保留既有 canonical 两个 Scenario 与缓存/刷新契约；并补充 `desktop-client.md` 归并提示（`R1-R1`） | `delta-specs/gateway-agent-capabilities.md` L6-16 及 `design.md` L177, L180 完整闭合 | **closed** |

---

### Issues

None (`0 CRITICAL / 0 WARNING`).

### Recommendations

None.
