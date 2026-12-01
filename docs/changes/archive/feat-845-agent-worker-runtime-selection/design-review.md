# Design Review: feat-845-agent-worker-runtime-selection

## Round 1

### Metadata

- **Reviewer**: independent Gate 2 design reviewer (`change-design-reviewer`, Antigravity subagent `44a1f156-3ed1-4b44-b7a1-8234d7df6693`)
- **Review Target**: `docs/changes/feat-845-agent-worker-runtime-selection/`（`spec.md`、`design.md`、`prototype.html`、`specs/gateway/{global-agent,agent-capabilities,spec}.md`、`specs/im/{desktop-client,agents-nodes,ios-client,spec}.md`、`milestones/` 骨架）
- **Codebase Baseline**: `origin/develop` (`abbc203ce`，核实全部生产组装入口、协议定义、canonical specs 与校验脚本)
- **review_mode**: `full`
- **mode_reason**: R1 首次 Gate 2 独立设计审查，覆盖全部现状断言、架构与接口闭合性、用户约束、Agent Context 设计模式、前端原型与体验设计模式、delta-spec 锚点与完整性以及 milestone / 审查编组。
- **started_at**: `2026-12-01T12:32:38+09:00`
- **completed_at**: `2026-12-01T12:42:07+09:00`
- **duration**: `9m29s`

### Verdict

**Issues Found**（`4 CRITICAL` / `4 WARNING`）— **Changes Requested**

方案整体方向、需求拆解、渐进披露体验立意、架构红线遵守与两阶段 Milestone 拆分均合理，但经对照 `origin/develop` 真实生产组装入口逐项取证，发现 4 处会在 M1/归并阶段直接阻断实施或破坏现有契约的 CRITICAL 缺陷，以及 4 处会造成防误烧边界漏洞、缓存前缀击穿或验证缺口的 WARNING 缺陷。

### Coverage 与证据

- **现状断言与真实生产入口核实**：
  - `packages/product-contracts/src/`：`worker-runtimes.ts`、`desktop-local.ts`、`configuration.ts`（`approval_mode === null` 指纹省略机制属实）、`configuration-rpc.ts`（`parseAgentConfigurationFields` 与 `inspectionTimeouts(false) = { nodeMs: 8_000, rpcMs: 9_000 }`）、`runtime-rpc.ts`、`runtime-rpc-work.ts`。
  - `apps/node/src/`：`configuration.ts`、`local-admin.ts`、`cli.ts`、`local-bridge.ts`、`capability-requests.ts`、`main.ts`（核实 `RuntimePartitions` 多分区 `ordinary` + `pa/*` 启动与 `initialize` 协议，发现 Desktop 本机管理走 `host_server.rs` → `cli.ts local-admin` 短进程而非独立 HTTP/Tauri command，详见 `R1-C2`；多分区同步缺口见 `R1-C3`）。
  - `apps/desktop/src/`：`host_server.rs`（Lines 487-526 路由为 `/desktop/v1/local-node/*`，含已有 `POST /desktop/v1/local-node/probe-workers`）、`lib.rs`、`local_node.rs`。
  - `apps/im-server/src/`：`control.ts`（发现独立 `gatewayKeys` 与 `candidateFingerprint()` 副本，见 `R1-W2`）、`control-routes.ts`（编辑页走 `GET /im/v1/agents/:agent_id/settings` → `agent.capabilities.resolve`）、`catalog-reads.ts`（5 分钟 TTL + 9s RPC 超时，与 10s 探测超时冲突，见 `R1-C4`）、`agent-creation.ts`、`configuration-input.ts`、`personal-agent-creation.ts`。
  - `packages/dsh-integration/src/`：`global-mode.ts`、`agent-config.ts`（`mountDelegation` 中 `computerUse` 挂载条件与 `restrictSelection`）、`index.ts`（`agent/created` 钩子）、`history.ts`（`saved?.baseRevision === desired.revision` 跨 revision 丢覆盖问题，见 `R1-C3`）、`model-policy.ts`（`syncTree` 与 `modelFallbacks`）、`local-workers/manager.ts` & `drivers.ts`（验证 `workerId` 预计算与 Claude `control_request: initialize` / Codex `app-server` / Antigravity `session/new` 协议基础属实）、`context-order.ts`（验证 `systemPrompt.section` 位于静态前缀，详见 `R1-W3`）。
  - 客户端与 Work 视图：`src/IM/frontend/src/desktop/desktop-local-computer-card.tsx`、`src/IM/frontend/src/features/settings/agents/agent-detail-page.tsx`、`agent-work-delegation.tsx`（Line 132 已渲染 `node.runtime`）、`agent-work-panel.tsx`（Line 779 已渲染 `turn.model_id`）、`src/IM/ios/NanoIM/Features/Agents/PersonalAgentManagementView.swift`（经 `AgentConfigView(..., personal: true)` 复用编辑入口）。
- **用户约束与需求覆盖（`spec.md` Q1–Q6）**：
  - 节点多选开关与存量单选兼容（Q1）、Agent 动态跟随 `null` vs 显式子集/首选（Q2）、渐进披露与按引擎覆盖默认/白名单（Q3）、引导默认不填模型（Q4）、越权/不可用明确拒绝返清单与不强杀旧 Worker、SingleThread 隔离（Q5）、零 Token 动态发现/缓存刷新/手输兜底（Q6）均已纳入方案；但在“收紧白名单且未覆写默认模型”边界（`R1-W1`）与“配置页刷新协议”（`R1-C4`）上尚未闭合。
- **架构职责、依赖方向与复用判断**：
  - 严格遵守 `AGENTS.md` 架构红线（不 fork/patch DSH、不 private import、PA/IM 不 import DSH）。
  - 复用 `probeDesktopWorkers`、`LocalWorkers`、`CatalogReads`、`ModelFallbackField` 交互节奏与既有 Work 视图字段方向正确；但配置权威校验 owner 应明确定位在 Node 侧 `ConfigurationOperations.options.resolve`（IM 仅做静态模式/语法与在线门禁），而非由 IM 充当节点实时真相校验者（见 `R1-W2`）。
- **专项设计模式：Agent Context Review（`agent-context-review`）**：
  - 结论：**Issues Found**（归入 `R1-W3` 与 `R1-C3`）。静态 `delegate_worker` schema 与“默认不填 `runtime`/`model`”行为指引方向正确，且真实模型 4 场景验证安排充分；但将动态 `nano-worker-runtimes` 注入 `systemPrompt.section`（紧邻 `order: 800`）会在缓存刷新时击穿后续静态系统提示词（`order: 801–830`）与对话前缀缓存，违背 Key Decision 4 的 Prefix 稳定目标；同时缺少长模型列表截断/可用性呈现约束，以及拒绝返回形式（`throw` vs 结构化对象）未二选一定型。
- **专项设计模式：Frontend Experience Review（`frontend-experience-review`）**：
  - 结论：**Inconclusive（证据缺口）/ 局部需补齐**（归入 `R1-W4` 与 `R1-C4`）。实看 `scratch/feat-845-proto/01`–`06` 全部 6 张渲染截图并核对 `prototype.html`：
    - `01-agent-default-1280.png`（默认收起态）、`02-agent-power-1280.png`（高阶展开+单引擎模型抽屉）、`03-agent-revoked-1280.png`（节点关闭失效+一键移除）、`04-agent-probe-missing-1280.png`（探测未就绪无双输入框）的视觉层级、渐进披露克制度与错误恢复路径均清晰成立（Pass）；
    - `05-node-multi-1280.png` 布局清晰，但缺失 `must-match` 的“取消到最后 1 项零勾选阻断”态截图，且主标题含内部术语“（Worker）”；
    - 缺失 `must-match` 的“Agent 节点离线态”渲染截图；
    - `06-agent-power-390.png` 为修订前旧截图（`12:24`），底部未勾选的 Claude Code 仍显示旧文案，未复拍验证修订后窄屏效果。
- **Delta-spec 与脚本校验**：
  - 对照 `origin/develop:scripts/docs_check.py` 与 `scripts/check_platform_parity.py`：`## 五端对齐矩阵` 5 行名称与 `disposition` 枚举合法，列数满足 `>= 3`。
  - Requirement 计数核对：`gateway/global-agent.md`（25+1=26）、`gateway/agent-capabilities.md`（69+2=71）、`im/desktop-client.md`（7）、`im/agents-nodes.md`（58+1=59）、`im/ios-client.md`（20+1=21）计数一致。
  - **但 `specs/im/desktop-client.md` 存在严重锚点错误与既有 Scenario 遗漏**（见 `R1-C1`）。
- **Milestones 与审查编组**：
  - `M1` / `M2` 具备双轨 `[reviewer]` / `[worker]` 退出标准且并行依赖明确；3 个审查编组覆盖全面并复用隔离 E2E 栈。待 `R1-C2`/`R1-C3`/`R1-C4` 补齐后，需同步补充 M1 范围中的实际改动文件（`host_server.rs`、`cli.ts`、`local-bridge.ts`、`runtime-rpc.ts`、`control-routes.ts`、`catalog-reads.ts`）。
- **一次性部署迁移**：确认无需 `deployment-prompt.md`（`worker_policy_json` 可空且 `gateway.worker_runtime` 向后兼容）。

### 历史问题闭环

N/A（首轮审查）。

### Issues

#### `R1-C1` [CRITICAL] `specs/im/desktop-client.md` 锚定了不存在的 Requirement 标题且在 `MODIFIED Requirements` 中遗漏 3 条仍适用的既有 Scenario
- **位置**：`docs/changes/feat-845-agent-worker-runtime-selection/specs/im/desktop-client.md`（Lines 3-10）
- **证据**：
  - `origin/develop:docs/specs/im/desktop-client.md` Line 146 的实际权威标题是 `### Requirement: Desktop 提供本机节点运行状态、运行日志与本机专属配置的图形化管理`；delta-spec 写作 `### Requirement: 桌面客户端提供本机节点与日常浏览器的图形化运维管理`，在 canonical spec 中不存在。
  - 该 Requirement 原包含 4 条 Scenario（Lines 148-162）：`图形化查看本机节点状态与运行日志`、`图形化修改本机代理、外部编程工具接入、环境变量与安全审核模型并平滑重启生效`、`在「这台电脑」引导配对与断开日常 Chrome`、`本机配置校验失败或重启未就绪时保留原可用状态`。delta-spec 的 `MODIFIED Requirements` 仅保留了改写后的第 2 条，遗漏了其余 3 条仍适用的 Scenario。
- **未修后果**：归并时无法精确锚定 canonical Requirement，且按 `MODIFIED` 替换语义会误删日志查看、Chrome 配对与失败回滚 3 条既有桌面核心契约。
- **修订方向**：将标题精确对齐为 `### Requirement: Desktop 提供本机节点运行状态、运行日志与本机专属配置的图形化管理`，并在 `MODIFIED Requirements` 下完整保留其余 3 条仍适用的既有 Scenario。

#### `R1-C2` [CRITICAL] Desktop 本机刷新协议与常驻节点广播链路与真实生产代码脱节
- **位置**：`docs/changes/feat-845-agent-worker-runtime-selection/design.md`（Lines 173-176, 199-203, 266, 368）
- **证据**：
  - 核实 `origin/develop:apps/desktop/src/host_server.rs`（Lines 487-526）、`apps/desktop/src/lib.rs`、`apps/node/src/cli.ts`（Lines 35-90）与 `apps/node/src/local-bridge.ts`：Desktop WebView 通过本地 Axum HTTP 路由 `/desktop/v1/local-node/*`（已有 `GET /desktop/v1/local-node/inspect`、`POST /desktop/v1/local-node/probe-workers`、`PUT /desktop/v1/local-node/config`）与宿主通信，**不存在** `POST /local/workers/refresh` 或 Tauri command `refresh_local_workers`。
  - `host_server.rs` 的 `invoke_local_admin` 每次启动一个短生命周期 `apps/node local-admin <subcommand>` CLI 子进程；该短进程**不持有**在线 IM WebSocket 连接，无法像 `design.md` Line 176 所述直接向在线 IM 发送 `node.capabilities.changed`，也无法与常驻节点守护进程共享内存单飞锁。
- **未修后果**：M1 实施时 Desktop 宿主与 Node `local-admin` 契约无法对接；即使改成 CLI 子进程直探写缓存，在线常驻节点既不知晓缓存更新，也不会向 IM 发出 `node.capabilities.changed` 失效 5 分钟能力缓存，导致 Desktop 刷新后 Web/iOS 配置页与主 Agent 长时间看不到新模型。
- **修订方向**：明确基于现有 `apps/desktop/src/host_server.rs` 路由体系（如新增 `POST /desktop/v1/local-node/refresh-workers` 或为 `POST /desktop/v1/local-node/probe-workers` 增加 `refresh_models: true`）→ `apps/node/src/cli.ts` `local-admin` 子命令；并设计常驻节点在线时经 `apps/node/src/local-bridge.ts`（如 `local.workers.refresh`）委托守护进程执行单飞探测、写缓存、通知运行时分区并广播 `node.capabilities.changed`，守护进程停机时再由 `local-admin` 本地直探落盘缓存。

#### `R1-C3` [CRITICAL] `apps/node` ↔ 多分区 `dsh-integration` 运行时同步契约未闭合，且 DSH Worker 模型覆盖复用 `history.ts` `overrides` 存在跨 revision 失效与 fallback 串味缺陷
- **位置**：`docs/changes/feat-845-agent-worker-runtime-selection/design.md`（Lines 41, 106-114, 121-125, 169-185, 220-226, 237）
- **证据**：
  1. **多分区 stdio RPC 同步缺失**：`origin/develop:apps/node/src/main.ts`（Lines 185-230）表明节点同时运行 `ordinary` 分区与每个 Personal Agent 独立的 `pa/<encoded-key>` 分区，各子进程仅通过 `initialize` 与 `packages/product-contracts/src/runtime-rpc.ts` 声明的 stdio RPC 与节点通信，且 `home` 为 `partitionHome` 而非 `<ownerRoot>`。`design.md` 未定义：① `initialize` 与运行时热更新 RPC 如何向所有在线分区下发节点 `worker_runtimes`、节点已注册 DSH 模型清单及最新外部 CLI `worker_models` 目录；② 某分区内真实外部 CLI Worker 握手发现新模型时如何经 RPC/通知回传给 `apps/node` 统一原子写入 `<ownerRoot>/worker-models-cache.json` 并扇出其他分区（避免多分区并发写同一文件或 PA 分区与 ordinary 分区状态分裂）；③ `packages/dsh-integration/src/agent-config.ts` 中 `mountDelegation`（Line 198）的 `computerUse` 开关与 `restrictSelection`（Line 212）如何从单值 `workerRuntime !== 'dsh'` 升级为多运行时策略并支持繁忙期即时收紧 `worker_policy`。
  2. **DSH `history.ts` `overrides` 跨 revision 丢失与 `modelFallbacks` / `syncTree` 污染**：
     - 核实 `origin/develop:packages/dsh-integration/src/history.ts`（Lines 115-124）：`history.configuration()` 仅在 `saved?.baseRevision === desired.revision` 时复用 `overrides`。一旦用户随后修改该 Agent 的任意配置（`desired.revision` 变化），节点重启后 resume 既有 DSH Worker 会跳过 `saved` 并回落到 `parent` 或 `desired`，静默丢失该 Worker 绑定的模型覆盖，违反 `specs/gateway/global-agent.md` 的“在重启恢复后保持一致”。
     - 核实 `origin/develop:packages/dsh-integration/src/model-policy.ts`（Lines 77-85）：若 DSH Worker 的 override 未设置 `modelRouteFrozen: true` 且未清空继承自父 Agent 的 `modelFallbacks`，根 Agent 切模型会通过 `syncTree` 改写子 Worker 路由，且子 Worker 遇模型故障时会静默回退到父 Agent 的 `modelFallbacks`，违背“显式指定模型后不静默改用其他模型”的边界。
- **未修后果**：PA 分区或在线根会话拿不到实时模型缓存与节点开放范围，缩减配置在根 Agent 繁忙期无法即时拦截新派发；DSH 一级 Worker 的按次指定模型会在 Agent 改配置+重启后静默丢失，或在故障/根切模型时静默替换模型。
- **修订方向**：
  - 补充 `apps/node` ↔ `packages/dsh-integration` 的 `initialize` / `runtime-rpc.ts` 同步契约（由 `apps/node` 作为 `<ownerRoot>/worker-models-cache.json` 唯一写入 owner，初始化下发+变更推送给全部活跃分区，分区 CLI 握手发现新模型通过 notification 上报给 `apps/node` 合并持久化并广播）；补充 `agent-config.ts` `mountDelegation` 与 `restrictSelection` 的多运行时更新规则。
  - 明确 DSH Worker 按次模型覆盖在 `history.ts` / `LocalWorkers` 中独立于 `baseRevision` 持久保留（如在 `StoredWorker` 或 `overrides` 显式标记 `pinnedModelRoute` + `modelRouteFrozen: true` + `modelFallbacks: []`），resume 时仅重新校验该模型是否仍存在于节点当前 `providers`，存在则保持原模型路由不随 `desired.revision` 丢失，不存在则明确报错。

#### `R1-C4` [CRITICAL] Agent 配置页刷新模型目录缺少 IM HTTP 契约，且复用 `node.capabilities.resolve` 存在 5 分钟缓存拦截与 10s > 8s/9s 确定性超时冲突
- **位置**：`docs/changes/feat-845-agent-worker-runtime-selection/design.md`（Lines 114, 178, 208-210）与 `prototype.html`（Line 630）
- **证据**：
  - 核实 `origin/develop:packages/product-contracts/src/configuration-rpc.ts`（Line 78）、`apps/node/src/capability-requests.ts`（Lines 44-52）与 `apps/im-server/src/catalog-reads.ts`（Lines 45-70）：
    - 非 Windows 下 `inspectionTimeouts(false)` 固定为 `nodeMs = 8_000`、`rpcMs = 9_000`；而 `design.md` Line 114 为每个外部 CLI 设定了 **10s** 探测超时。若把 `refresh_workers: true` 塞进 `node.capabilities.resolve`（并与 `inspector.inspect` 共享该 8s/9s deadline），任一未登录/超时 CLI 必在 8s/9s 先触发整条 `catalog_timeout` / HTTP 504，导致整个配置页能力拉取失败，而非单引擎降级为 `unavailable`。
    - `CatalogReads.read()` 有 **5 分钟（300,000ms）内存缓存**，且现有 Agent 编辑页实际调用 `GET /im/v1/agents/:agent_id/settings` → `agent.capabilities.resolve`（`control-routes.ts` Lines 88-93、231-263），而创建页调用 `GET /im/v1/nodes/:node_id/capabilities` → `node.capabilities.resolve`（`agent-creation.ts`）。`design.md` 未定义 IM HTTP 侧供原型“刷新节点引擎与模型”按钮调用的路由、未说明如何绕过或失效 `CatalogReads` 5 分钟缓存，也未说明 `agent.capabilities.resolve` 与 `control-routes.ts:agentCapabilities()` 对 `worker_runtimes` 的投影。
- **未修后果**：原型与时序图中“在 Agent 配置页点击刷新”无后端接口可接；或者接入 `node.capabilities.resolve` 后要么被 5 分钟缓存吞掉、要么因 10s 探测撞上 8s/9s 能力检查超时把整页配置拖挂为 504。
- **修订方向**：
  - 将“显式刷新外部 CLI 模型”与常规能力快照读取解耦：例如新增独立节点 RPC `node.workers.refresh` 与 IM HTTP 入口 `POST /im/v1/nodes/:node_id/workers/refresh`（具备适配外部探测的独立超时预算，如 15s–20s，单 CLI 超时 ≤ 8s–10s 并行隔离，完成后写入缓存、`catalogs.invalidateNode(nodeId)` 并返回最新 `worker_runtimes`）；而常规 `node.capabilities.resolve` 与 `agent.capabilities.resolve` 始终**零阻塞秒回**节点当前内存/磁盘缓存（冷启动缺失时异步触发后台刷新并通过 `node.capabilities.changed` 通知）。
  - 同步明确 `agent.capabilities.resolve`、`control-routes.ts:agentCapabilities()` 与 `agent-creation.ts` 均投影 `worker_runtimes`。

#### `R1-W1` [WARNING] 引擎收紧 `allowed_models` 但未设置 `default_model` 且引擎默认不在白名单内时存在控费绕过漏洞，且外部 CLI 探测失败时的显式模型校验规则未定型
- **位置**：`docs/changes/feat-845-agent-worker-runtime-selection/design.md`（Lines 155-158, 182, 220-226）、`specs/gateway/agent-capabilities.md`（Line 34）与 `specs/gateway/global-agent.md`（Lines 22, 28）
- **证据**：
  - 若高阶用户为控费将 Codex `allowed_models` 收紧为 `["gpt-5.4-mini"]`（排除了 Codex 自身默认 `gpt-5.4`）但保持 `default_model: null`：按 `design.md` Line 182 该配置可通过保存校验。之后主 Agent 按指引省略 `model` 调用 `delegate_worker(runtime="codex")` 时，若直接省略透传给 CLI，会实际运行被禁止的 `gpt-5.4`（击穿白名单）；若拒绝，则默认省略 `model` 永远不可用。
  - 当某外部 CLI 的 `model_probe_status === 'unavailable'`（`models: []`）且用户未收紧 `allowed_models`（即 `allowed_models: null`）时，主 Agent 显式传入一个用户口述的模型 ID（如新发模型），`WorkerPolicyResolver` 究竟是“放行透传给 CLI 自行校验”还是“因不在已探测列表中而拒绝”，`design.md` 与 `gateway/global-agent.md` 未作区分说明。
- **未修后果**：控费白名单会在最常见的“省略 `model`”路径上被绕过，或导致默认派发必败；外部 CLI 探测失败时是否允许显式模型透传在实现和测试中出现二义性。
- **修订方向**：
  - 明确白名单与默认模型耦合规则（二选一收口，推荐方案 A）：**当 `allowed_models` 为非空白名单时，若 `default_model` 未显式设置且引擎自身默认模型不在 `allowed_models` 内（或引擎默认未知），保存校验要求显式指定属于 `allowed_models` 的 `default_model`（UI 在用户切换为白名单模式或取消勾选引擎默认模型时自动提示/要求指定，或运行时明确将省略 `model` 解析为有效 `default_model` 并透传给 CLI，绝不放任 CLI 走白名单外默认模型）**。
  - 明确外部 CLI 在 `allowed_models === null` 且 `model_probe_status !== 'ready'`（`unavailable` / `unprobed`）时显式传入 `model` 的策略（例如：`dsh` 始终严格校验节点已注册模型；外部 CLI 在有 `allowed_models` 白名单时严格校验白名单；无白名单且 `ready` 时校验已探测集合；无白名单且 `unavailable` 时透传由 CLI 自身返回真实错误或要求先刷新/白名单显式加入，写清确定口径）。

#### `R1-W2` [WARNING] 配置校验权责归属与 IM/Node 双端 `candidateFingerprint` 同步未对齐真实实现
- **位置**：`docs/changes/feat-845-agent-worker-runtime-selection/design.md`（Lines 32, 180-184, 342）
- **证据**：
  - 核实 `origin/develop:apps/im-server/src/control.ts`（Lines 43-102）：IM Server 独立实现了 `gatewayKeys` 与 `candidateFingerprint()`，并未复用 `packages/product-contracts/src/configuration.ts` 的 `agentConfigurationFingerprint()`。`design.md` 仅提及 `product-contracts/configuration.ts`，漏列 `apps/im-server/src/control.ts`（`gatewayKeys`、`gatewayCandidate`、`candidateFingerprint`、`profileResponse`）、`packages/product-contracts/src/configuration-rpc.ts`（`parseAgentConfigurationFields`）、`apps/im-server/src/configuration-input.ts`（`parseConfigurationInput`）以及 `apps/im-server/src/personal-agent-creation.ts`（PA 创建字段说明与默认值）。
  - 核实 `origin/develop:packages/personal-assistant/src/configuration.ts`（Lines 50-75）与 `apps/im-server/src/control.ts`：IM 数据库不持久化节点 `gateway.worker_runtimes` 与 `llm.providers`，真正持有实时节点配置并执行权威校验的是 Node 侧 `ConfigurationOperations.options.resolve`（`apps/node/src/configuration.ts`），而 `design.md` Line 180-183 将依赖节点实时真相的校验写成 IM `control.ts` 职责。
- **未修后果**：若两处 fingerprint 对 `worker_policy` 的规范化（如 `allowed_runtimes` 顺序/去重、`runtime_models` 键序与空条目清理、`null` 省略）哪怕有 1 字节差异，所有定制 `worker_policy` 的保存都会被节点以 `Candidate fingerprint does not match` 拒绝；若把节点实时校验放在 IM 侧依赖缓存，还会产生竞态。
- **修订方向**：明确 `worker_policy` 规范化函数沉淀在 `packages/product-contracts/src/configuration.ts` 并由 `apps/im-server/src/control.ts` 共同调用（统一保证 `worker_policy === null` 时双端均省略键、非空时 canonical 排序且裁剪空 `runtime_models`）；明确 IM 侧仅做静态语法/模式校验（`single_thread` 拒非空）+ `requireSettingsNodeOnline` 门禁，节点实时 `worker_runtimes` 与 `dsh` 已注册模型校验由 Node 侧 `ConfigurationOperations.options.resolve` 权威执行。

#### `R1-W3` [WARNING] Agent Context 动态段落 `nano-worker-runtimes` 注入在静态 System Prompt 中段会破坏 Prompt Cache Prefix，且内容边界与拒绝形态未定型
- **位置**：`docs/changes/feat-845-agent-worker-runtime-selection/design.md`（Lines 33, 234-256）
- **证据**（`agent-context-review` 设计模式审查）：
  1. **静态前缀与动态段落矛盾**：核实 `origin/develop:packages/dsh-integration/src/global-mode.ts`（Line 42）、`features/*.ts` 与 `context-order.ts`：`systemPrompt.section` 在 `order: 800`（`nano-global-mode`）之后仍有 `801`（`nano-inbox-source`）、`805`（`nano-personal-agent`）、`808`（`nano-interactive-replies`）、`810`（`nano-task-graphs`）、`815`（`nano-heartbeat`）、`830`（`nano-skill-creation`）及全部历史消息。`design.md` Line 237 将随 `worker-models-cache.json` 刷新而动态变化的 `nano-worker-runtimes` 放在紧邻 `nano-global-mode` 尾部的系统提示词中，会在后台探测完成或手动刷新时直接击穿主会话的整个系统提示词尾部与对话 Prompt Cache Prefix（抵消了 Key Decision 4 保护工具 schema 静态化的努力）。
  2. **模型可见内容质量与长度上限**：Line 237 直接按引擎列出 `models` 列表，但对节点注册 20–40 个模型或外部 CLI 报出大量模型的场景未设精简上限（如只展示关键默认与受限白名单，或截断并提示超长），也未说明 `available: false`（本机不可用）引擎是否仍列出模型清单（容易误导模型尝试调用不可用引擎）。
  3. **拒绝返回形态二义性**：Line 252 写作“以工具错误或结构化拒绝返回”。在 `global-mode.ts` 中 `throw new Error(...)` 仅返回纯文本错误，而返回结构化 `{ ok: false, code, message, available_workers }` 走 `output.render` 返回稳定 JSON。设计未定型且缺少 1 段具体的模型可见 `nano-worker-runtimes` 与拒绝返回样例。
- **未修后果**：后台模型探测刷新会引发主会话高频 Prompt Cache Miss（增加延迟与费用）；模型目录较长时系统提示词膨胀并诱发主 Agent 偏离“默认不填”指引；拒绝形态不统一会影响下游模型稳定解析 `available_workers`。
- **修订方向**：
  - 将静态规则指引（“默认省略 `runtime` 与 `model`、按需选择与拒绝后重选规则”）留在静态 `nano-global-mode`，而将动态变化的 `nano-worker-runtimes` 清单迁至动态 `runtime-context` 增量通道（或仅在变化时作为非前缀动态消息注入，不修改静态 system prompt）；并在 M1 验证中用 `verify-context-cache-prefix` 思路验证“后台模型缓存刷新前后主会话 system prompt + tools 前缀字节完全不变”。
  - 补充 1 份紧凑的模型可见样例：限定每引擎展示模型数上限（或长列表折叠摘要）、对 `available: false` 引擎不展开模型清单仅标注不可用、并固定拒绝路径返回结构化 JSON 对象（明确 `ok: false`、`code`、`message` 与精简 `available_workers`）。

#### `R1-W4` [WARNING] 前端原型走查缺少 2 项 `must-match` 关键状态截图，且窄屏截图 `06` 滞后于原型修订
- **位置**：`docs/changes/feat-845-agent-worker-runtime-selection/design.md`（Lines 295-313）与截图目录 `<appDataDir>/brain/10c0869d-7304-404f-af12-22960ba7c6bd/scratch/feat-845-proto/`
- **证据**（`frontend-experience-review` 设计模式审查）：
  - `design.md` 原型对齐契约将 Desktop「取消到最后 1 项阻断」与 Agent「节点离线（禁存提示）」列为 `must-match`，但 6 张走查截图（`01`–`06`）均未包含这两项状态的实际渲染画面，而 Line 313 却记录 `未验证项：无`。
  - 实看 `06-agent-power-390.png`（文件时间 `12:24`，早于 `02`–`05` 的 `12:26`）：底部未勾选的 `Claude Code` 行仍渲染旧文案“默认沿用引擎默认（claude-sonnet-4-6）· 开放全部 3 个可用模型”，与 Line 310 声称已修正为“未启用（已发现 3 个可用模型）”不一致，说明窄屏在最后一轮原型修改后未重新截屏复核。
  - 另观察 `05-node-multi-1280.png`：卡片区块标题“开放的执行引擎（Worker）”带有内部术语“Worker”，与 `specs/im/desktop-client.md`“界面以通俗语言说明各项设置用途且不暴露内部运行时路径或架构术语”略有冲突。
- **未修后果**：下游 M1/M2 实现者与产品 reviewer 缺少两项 `must-match` 异常态的视觉参照基线，窄屏对照也基于过期画面。
- **修订方向**：补拍 Desktop 零勾选阻断态、Agent 节点离线态以及最新修订后的 390px 窄屏截图（更新 `design.md` 截图清单）；同时将 Desktop 卡片区块标题中的“（Worker）”调整为通俗表述（如“开放的后台执行引擎”）。

### Recommendations

- **`R1-R1` 明确跨端契约生成脚本落点**：`origin/develop:scripts/generate-client-contracts.ts` 统一生成 `apps/desktop/src/generated_contracts.rs` 与 `src/IM/ios/NanoIM/Client/GeneratedContracts.swift`。建议在 `design.md`「涉及范围」与 M1/M2 范围中明确通过更新 `packages/product-contracts` + 运行 `scripts/generate-client-contracts.ts` 同步 Rust/Swift 契约，避免实施阶段手改生成文件。
- **`R1-R2` 同步审视 `gateway/global-agent.md` 既有场景措辞**：`origin/develop:docs/specs/gateway/global-agent.md` Line 463（`Scenario: 机器级派工与中断恢复`）目前表述为“使用节点配置的 DSH、Codex CLI、Claude Code 或 Antigravity CLI，默认 DSH”。虽然语义未硬冲突，但归并时可顺手确认是否补充一句“按节点开放与 Agent 允许策略选用”，避免读者在两处 Scenario 之间产生“节点单选 vs Agent 策略”的细微理解偏差。


### Author Resolutions (Round 1)

- **`R1-C1` (`accepted`)**：已核实 `origin/develop:docs/specs/im/desktop-client.md` Line 146 权威标题及全部 4 条 Scenario，修正 `specs/im/desktop-client.md` 锚定精确标题 `### Requirement: Desktop 提供本机节点运行状态、运行日志与本机专属配置的图形化管理` 并完整保留其余 3 条既有 Scenario。
- **`R1-C2` (`accepted`)**：已核实 `origin/develop:apps/desktop/src/host_server.rs`（Lines 517-525）与 `apps/node/src/local-bridge.ts`，更新 `design.md`（涉及范围、架构图、决策 3、接口与数据流、五端对齐矩阵、M1 范围）对齐真实路径：新增 `POST /desktop/v1/local-node/refresh-workers` → `cli.ts local-admin refresh-workers` → 在线时经 `local-bridge.ts`（`local.workers.refresh`）委托常驻节点单飞刷新、写盘、扇出分区并广播 `node.capabilities.changed`，停机时降级本机直探落盘。
- **`R1-C3` (`accepted`)**：在 `design.md`（涉及范围、决策 3/6、接口与数据流、时序图、M1 退出标准）与 `specs/gateway/{global-agent,agent-capabilities}.md` 补齐两项闭环：① 明确 `apps/node` 作为 `<ownerRoot>/worker-models-cache.json` 唯一写入 owner，经 `runtime-rpc.ts` 的 `initialize`、`runtime.workers.catalog.updated`、`runtime.workers.models.observed` 与 `ordinary` / `pa/*` 多分区双向同步，并同步更新 `agent-config.ts` 的 `mountDelegation` 与 `restrictSelection`；② 明确 DSH 一级 Worker 模型覆盖持久化独立于 `baseRevision` 的 `pinnedModelRoute`（强制 `modelRouteFrozen: true` 与 `modelFallbacks: []`），跨父级 revision 重启仍保持原冻结路由且不被 `syncTree`/fallback 串味。
- **`R1-C4` (`accepted`)**：在 `design.md`（决策 3、接口与数据流、时序图、Runbook、M1/M2）与 `specs/gateway/agent-capabilities.md` 彻底解耦常规读与显式刷新：`node.capabilities.resolve` 与 `agent.capabilities.resolve`（含 `control-routes.ts:agentCapabilities()`、`agent-creation.ts`）零阻塞秒回缓存快照；新增独立节点 RPC `node.workers.refresh` 与 IM HTTP 路由 `POST /im/v1/nodes/:node_id/workers/refresh`（独立 20s 超时，单 CLI 并发超时 ≤ 8s），完成后调用 `catalogs.invalidateNode(nodeId)` 返回最新目录。
- **`R1-W1` (`accepted`)**：在 `design.md`（决策 4、M1/M2）与 `specs/gateway/{global-agent,agent-capabilities}.md` 明确收紧白名单与默认模型耦合规则（白名单排除引擎默认或引擎默认未知时强制显式指定白名单内 `default_model`，运行时省略 `model` 必透传白名单内有效默认模型防绕过），并锁定外部 CLI 探测各状态（`ready` / `cached` / `unavailable` / `unprobed`）下显式传入 `model` 的确定校验口径。
- **`R1-W2` (`accepted`)**：在 `design.md`（涉及范围、决策 2、接口与数据流、M1 范围）与 `specs/gateway/agent-capabilities.md` 明确 `normalizeAgentWorkerPolicy()` 沉淀在 `packages/product-contracts/src/configuration.ts` 并由 IM `control.ts` 共用以保双端 `candidateFingerprint` 逐字节一致，补齐 `configuration-rpc.ts`、`configuration-input.ts`、`personal-agent-creation.ts` 落点，明确 IM 静态语法/在线门禁与 Node `ConfigurationOperations.options.resolve` 权威校验权责。
- **`R1-W3` (`accepted`)**：在 `design.md`（决策 5、Agent Context Engineering、M1 退出标准）与 `specs/gateway/global-agent.md` 将动态 `worker-runtimes` 清单迁出静态 `systemPrompt.section` 改走非前缀动态 `runtime-context`（静态规则留在 `nano-global-mode`），补充每引擎 12 模型截断、`available: false` 省略模型清单、固定结构化 JSON 拒绝形态、模型可见样例，并在 M1 `[worker]` 加入缓存刷新前后前缀字节不变性验证。
- **`R1-W4` (`accepted`)**：已将 `prototype.html` 中 Desktop 区块标题改为通俗表达「开放的后台执行引擎」，补拍并亲自核验 `05b-node-zero-block-1280.png`（零勾选阻断）、`06-agent-offline-1280.png`（节点离线）、`07-agent-power-390.png`（修订后最新 390px 窄屏）并删除过期 `06-agent-power-390.png`，同步更新 `design.md` 原型走查段落。
- **`R1-R1` & `R1-R2` (`accepted`)**：已在 `design.md` 涉及范围、五端对齐矩阵与 M1/M2 明确通过 `scripts/generate-client-contracts.ts` 同步 Rust/Swift 契约；并在 `specs/gateway/global-agent.md` 补充对既有 `Scenario: 机器级派工与中断恢复` 的承接说明。


---

## Round 2

### Metadata

- **Reviewer**: independent Gate 2 design reviewer (`change-design-reviewer`, Antigravity subagent `44a1f156-3ed1-4b44-b7a1-8234d7df6693`)
- **Review Target**: `docs/changes/feat-845-agent-worker-runtime-selection/`（修订后的 `design.md`、`prototype.html`、`specs/im/desktop-client.md`、`specs/gateway/{global-agent,agent-capabilities}.md` 及最新 8 张原型截图）
- **Codebase Baseline**: `origin/develop` (`abbc203ce`)
- **review_mode**: `delta`
- **mode_reason**: 本轮修订针对 Round 1 全部 4 CRITICAL / 4 WARNING 与 2 条 Recommendations 展开有界接口、上下文通道、delta-spec、原型截图与 M1/M2 范围补强，未改变 `spec.md` 需求或架构红线；故本轮采用 `delta` 模式逐项核验 R1 闭环及全部新增/改动设计与波及范围，未变更部分保留 Round 1 证据。
- **started_at**: `2026-12-01T12:48:16+09:00`
- **completed_at**: `2026-12-01T12:49:13+09:00`
- **duration**: `57s`

### Verdict

**Approved**（`0 CRITICAL` / `0 WARNING`）

Round 1 全部 4 项 CRITICAL、4 项 WARNING 及 2 项 Recommendations 均已闭环落地且无新引入的架构/接口/契约冲突，方案具备进入实施阶段（M1 → M2）的条件。

### Coverage 与证据

- **本轮变化与波及范围核验**：
  - **Desktop 本机管理与刷新通道**：核对 `design.md`（Lines 16, 25, 58-74, 117-120, 195-200, 224-234, 315, 417），已与 `origin/develop:apps/desktop/src/host_server.rs`（`/desktop/v1/local-node/*`）及 `apps/node/src/{cli,local-admin,local-bridge}.ts` 精确对齐；在线经 `local-bridge.ts`（`local.workers.refresh`）委托常驻节点单飞探测、写盘、扇出多分区并广播 `node.capabilities.changed`，停机降级本机直探写缓存。
  - **Node ↔ 多分区 `dsh-integration` 同步与 DSH `pinnedModelRoute`**：核对 `design.md`（Lines 44, 121, 140-142, 201-205, 417）与 `specs/gateway/global-agent.md`（Line 26），`apps/node` 明确为 `<ownerRoot>/worker-models-cache.json` 唯一写者，经 `initialize`、`runtime.workers.catalog.updated`、`runtime.workers.models.observed` 双向同步 `ordinary` 与所有 `pa/*` 分区；`agent-config.ts` 补齐 `mountDelegation`（`computerUse` 条件）与繁忙期 `restrictSelection`；DSH Worker 覆写模型通过独立于 `baseRevision` 的 `pinnedModelRoute` + `modelRouteFrozen: true` + `modelFallbacks: []` 持久冻结。
  - **IM 独立刷新路由、缓存失效与超时预算**：核对 `design.md`（Lines 116-123, 206-210, 236-252, 403, 417-418）与 `specs/gateway/agent-capabilities.md`（Lines 7, 13, 17-18），常规 `node.capabilities.resolve` / `agent.capabilities.resolve`（含 `agent-creation.ts` 与 `control-routes.ts:agentCapabilities()`）零阻塞秒回缓存（满足 8s/9s 预算）；显式刷新解耦为 `POST /im/v1/nodes/:node_id/workers/refresh` → `node.workers.refresh`（20s 独立超时，单 CLI ≤ 8s 并发隔离）并主动调用 `catalogs.invalidateNode(nodeId)` 失效 5 分钟缓存。
  - **白名单控费耦合、外部 CLI 探测分态校验与双端指纹一致性**：核对 `design.md`（Lines 111-114, 125-134, 182-187, 194, 208）与 `specs/gateway/{global-agent,agent-capabilities}.md`，白名单排除引擎默认或默认未知时强制显式指定白名单内 `default_model` 且运行时必透传防绕过；外部 CLI `ready` / `cached` / `unavailable` / `unprobed` 分态校验口径明确；`normalizeAgentWorkerPolicy()` 沉淀在 `packages/product-contracts/src/configuration.ts` 并与 `apps/im-server/src/control.ts` 共用，IM 静态校验/在线门禁与 Node `ConfigurationOperations.options.resolve` 权威校验边界清晰。
  - **专项设计模式：Agent Context Review（`agent-context-review`）**：**Pass**。`design.md`（Lines 136-138, 268-308）将动态 `worker-runtimes` 清单迁出静态 `systemPrompt.section`，改为非前缀动态 `runtime-context` 通道，静态 `delegate_worker` schema 与 `nano-global-mode`（`order: 800`）完全不变；给出紧凑的模型可见样例（每引擎 12 模型截断、`available: false` 省略模型清单）与固定结构化 JSON 拒绝返回形态，并纳入 M1 前缀字节不变性自动化测试。
  - **专项设计模式：Frontend Experience Review（`frontend-experience-review`）**：**Pass**。亲自查验更新后的 4 张实拍截图：
    - `05-node-multi-1280.png`：标题已收敛为通俗表达「开放的后台执行引擎」，双列卡片与模型发现摘要清晰；
    - `05b-node-zero-block-1280.png`：取消至仅剩 1 项触发清晰的红色内联阻断提示「至少保留一个已开放的执行引擎，才能保存节点设置。」；
    - `06-agent-offline-1280.png`：顶部琥珀色离线栏 + 后台执行引擎区离线禁存说明 + 右上角「保存修改」禁用状态完整直观；
    - `07-agent-power-390.png`：390px 窄屏单列无溢出，且底部未勾选 Claude Code 行已更新为「未启用（已发现 3 个可用模型）」，过期旧图 `06-agent-power-390.png` 已清除。
  - **Delta-spec 修订核验**：`specs/im/desktop-client.md` 已精确锚定 `origin/develop:docs/specs/im/desktop-client.md` Line 146 标题并完整保留全部 4 条 Scenario；`specs/gateway/global-agent.md` 与 `agent-capabilities.md` Requirement 数量未变，与 `specs/gateway/spec.md` 计数（26 / 71）继续一致。
- **未受影响项（`retained_from: Round 1`）**：
  - `spec.md` 原始需求与 Q1–Q6 澄清约束（未改动，`retained_from: Round 1`）；
  - `specs/gateway/spec.md`、`specs/im/agents-nodes.md`、`specs/im/ios-client.md`、`specs/im/spec.md`（未改动且 Requirement 计数已核实，`retained_from: Round 1`）；
  - 五端对齐矩阵格式与 `scripts/docs_check.py` / `scripts/check_platform_parity.py` 规则合规性（结构未变、文案更新仍合法，`retained_from: Round 1`）；
  - 既有 Work 视图渲染 `node.runtime` 与 `turn.model_id` 的源码核实，以及无需 `deployment-prompt.md` 的判定（未变，`retained_from: Round 1`）；
  - `01-agent-default-1280.png`、`02-agent-power-1280.png`、`03-agent-revoked-1280.png`、`04-agent-probe-missing-1280.png` 视觉体验结论（未改动，`retained_from: Round 1`）。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮独立核验证据 | 状态 |
|---|---|---|---|
| `R1-C1` | `accepted`：修正 `specs/im/desktop-client.md` 锚点标题并保留全部 4 条 Scenario | 逐行对照 `origin/develop:docs/specs/im/desktop-client.md` Lines 146-162 与更新后的 `specs/im/desktop-client.md` Lines 5-22，标题完全匹配，日志、Chrome 配对与失败回滚 3 条既有 Scenario 完整保留 | `closed` |
| `R1-C2` | `accepted`：对齐 `host_server.rs` `/desktop/v1/local-node/refresh-workers` → `cli.ts local-admin` → `local-bridge.ts` 委托常驻节点刷新并广播 IM | 核对 `design.md` Lines 16, 25, 60-74, 119, 195-200, 226-233, 315, 417 与 `specs/im/desktop-client.md` Line 14，与 `origin/develop` 真实宿主路由及短进程架构完全一致 | `closed` |
| `R1-C3` | `accepted`：补齐 Node ↔ 多分区 `runtime-rpc` 双向同步、`agent-config.ts` 更新及 DSH `pinnedModelRoute` 跨 revision 冻结 | 核对 `design.md` Lines 44, 121, 140-142, 201-205, 417 与 `specs/gateway/global-agent.md` Line 26，唯一写者、多分区扇出、繁忙期收紧与 DSH `modelRouteFrozen: true` + `modelFallbacks: []` 闭环完整 | `closed` |
| `R1-C4` | `accepted`：常规能力读秒回缓存，解耦新增 `POST /im/v1/nodes/:node_id/workers/refresh` → `node.workers.refresh`（20s 超时 + 失效缓存） | 核对 `design.md` Lines 116-123, 209-210, 237-248, 403, 417-418 与 `specs/gateway/agent-capabilities.md` Lines 7, 13, 17-18，彻底消除 10s > 8s/9s 超时与 5 分钟缓存拦截冲突 | `closed` |
| `R1-W1` | `accepted`：补齐收紧白名单与默认模型耦合校验及外部 CLI 各探测状态显式模型口径 | 核对 `design.md` Lines 125-134 与 `specs/gateway/{global-agent,agent-capabilities}.md`，白名单防绕过规则与 5 类显式模型校验口径明确无歧义 | `closed` |
| `R1-W2` | `accepted`：共用 `normalizeAgentWorkerPolicy()` 保双端 fingerprint 一致，明确 IM 静态门禁与 Node 权威校验边界 | 核对 `design.md` Lines 12, 19, 33, 111-114, 182-186, 194, 208, 392, 417 与 `specs/gateway/agent-capabilities.md` Lines 29, 33-34，双端同步文件落点齐全 | `closed` |
| `R1-W3` | `accepted`：动态引擎清单迁出静态 `systemPrompt.section` 改走 `runtime-context`，补充样例、容量/可用性护栏与固定 JSON 拒绝 | 核对 `design.md` Lines 136-138, 268-308, 417 与 `specs/gateway/global-agent.md` Lines 7, 31，Prefix 保护、12 模型截断、`available: false` 处理及固定 JSON 拒绝形态全部落地 | `closed` |
| `R1-W4` | `accepted`：Desktop 标题去除内部术语「（Worker）」，补拍 `05b`/`06`/`07` 最新截图并删除过期旧图 | 亲自打开查验 `05`/`05b`/`06`/`07` 四张 PNG 实拍图并核对 `ls` 目录与 `design.md` Lines 355-366，全部 8 个关键状态与视口画面准确且一致 | `closed` |
| `R1-R1` & `R1-R2` | `accepted`：补记 `scripts/generate-client-contracts.ts` 及 `gateway/global-agent.md` 既有场景承接说明 | 核对 `design.md` Lines 13, 187, 315-317, 417 与 `specs/gateway/global-agent.md` Line 9，均已采纳落地 | `closed` |

### Issues

无（`0 CRITICAL` / `0 WARNING`）。

### Recommendations

无新增建议。
