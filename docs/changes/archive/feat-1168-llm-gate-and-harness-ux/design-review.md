# Design Review: feat-1168-llm-gate-and-harness-ux

## Round 1

### Metadata
- **Reviewer**: independent Gate 2 Design Reviewer (`subagent:f9422a63-50d8-44aa-91f3-d11e0bb49ada`)
- **Target**: `docs/changes/feat-1168-llm-gate-and-harness-ux/`（`spec.md`、`design.md`、`prototype.html`、`specs/{gateway/personal-agent,gateway/tool-approval,gateway/global-agent,im/agents-nodes,im/personal-agent}.md`、`M1-*` / `M2-*`）
- **review_mode**: `full`
- **mode_reason**: 首轮 Gate 2 独立设计审查（R1），完整核对现状断言、运行时装配入口、共享契约与数据流、5 份 delta-spec、前端原型与渲染截图、五端对齐、Agent Context 影响、审查安排、Runbook 与 Milestone 退出标准。
- **started_at**: `2026-12-26T02:17:52+09:00`
- **completed_at**: `2026-12-26T02:23:30+09:00`
- **duration**: `~5m 38s`

### Verdict
**Issues Found** — **5 CRITICAL / 4 WARNING**（2 Recommendations）

---

### Coverage 与证据

1. **需求覆盖与用户约束核对**
   - 核对 `spec.md` 中 Q1（`computer_use` 有 LLM Gate 审、无则与普通工具拉平）、Q2（四类第三方 Harness 统一权限模型，不再拆分两类；自定义 ACP 表单轻量提示 `auto` / 帮我审批模式）、Q3（低阻力 + 按协作面分级显著知情；补配 LLM API 自动开启审核且保留主引擎）及全部 5 个用户场景。
   - 核心产品方向与用户约束一致，但存在实现链未闭合与关键边界漏洞（见 `R1-C1`、`R1-C2`、`R1-C3`、`R1-W1`、`R1-W2`）。
2. **实际产品组装入口与代码现状核对**
   - 实读 `apps/node/src/{configuration.ts,runtime-partitions.ts,runtime-hosts.ts,main.ts,model-setup.ts,capabilities.ts,worker-catalog-service.ts,node-command-handlers.ts,local-node-service.ts,local-admin.ts}`；
   - 实读 `packages/dsh-integration/src/{index.ts,personal-security.ts,policy/approval.ts,policy/codex.ts,policy/codex-context.ts,policy/review-session.ts,computer/host.ts}`；
   - 实读 `packages/cli-runtime/src/{mcp/security-gate.ts,mcp/host-gateway.ts,computer/backend.ts,computer/host-computer-executor.ts,computer/browser.ts,computer/desktop.ts,runtime/cli-main-runtime.ts,runtime/cli-workers.ts,runtime/prompt-builder.ts}`；
   - 实读 `packages/personal-assistant/src/{personal-assistant.ts,global-agent.ts,runtime-assembly.ts}` 及随包资产 `packages/personal-assistant/assets/`；
   - 实读 `apps/im-server/src/{onboarding.ts,control.ts,control-routes.ts,node-control-helpers.ts,agent-settings.ts,personal-node-management.ts}`；
   - 实读 `src/IM/frontend/src/features/`、`src/IM/frontend/src/desktop/desktop-local-computer-card.tsx`、`packages/product-contracts/src/desktop-local-wire.ts`、`src/IM/ios/NanoIM/Features/{Agents,Me}/`。
   - 核实 `docs_check.py` 当前通过（264 maintained Markdown sources, 77 required routes），`M1-runtime-guardrail-and-harness-unification/.gitkeep` 与 `M2-ux-journeys-and-skills-sync/.gitkeep` 就绪，且确认本变更无需一次性部署迁移。
3. **架构职责、依赖方向与已有能力复用判断**
   - **架构方向合理**：由 `apps/node` 的 `NodeGuardrailService` 桥接 `PersonalAssistant` / `CliMainRuntime` 与 `ordinary` DSH，按需唤醒 `ordinary` DSH 复用 `llm-pi-ai` / 凭据体系而非在 `apps/node` 或 `packages/cli-runtime` 另造第二套 LLM HTTP 客户端，严格守住 `SPEC.md` 依赖红线（仅 `dsh-integration` 导入 `@deepseek-ai/*`）且保住零 API 节点 `ordinary` 休眠特性。
   - **但现有复用边界尚未闭合**：`guardrail.review.disclosure` 的审图机制与“无 Agent 会话依赖”假设直接冲突（`R1-C1`）；`RuntimePartitions` 对 `pa.review` 的路由重定向及移除最后 API 后的 `reclaimDormantOrdinary()` 未接线（`R1-C2`）；`HostComputerService` 单例无调用上下文且 `cli-workers.ts` 绕过门禁（`R1-C3`）。
4. **契约层增量（delta-spec）核对**
   - 逐份对照 5 份 canonical 规范（`docs/specs/gateway/{personal-agent,tool-approval,global-agent}.md`、`docs/specs/im/{agents-nodes,personal-agent}.md`），发现 5 份 `MODIFIED Requirements` 均存在仍适用 Scenario 被大面积省略、保留条款残留 `main_runtime = "dsh"` 冲突、以及 `specs/im/agents-nodes.md` 锚点错位问题（`R1-C4`）。
5. **前端原型与五端对齐核对**
   - 直接阅读 `prototype.html` 源码并逐图目视检查全部 5 张渲染截图（`proto-1`~`proto-5`），对比真实前端组件（`onboarding-page.tsx`、`agent-summary-panels.tsx`、`node-runtime-settings-section.tsx`、`desktop-local-computer-card.tsx`、`custom-acp-worker-modal.tsx`、`models-page.tsx`）与 iOS Swift 视图（`PersonalAssistantSetup.swift`、`NodeRuntimeSettingsView.swift`、`ModelServicesView.swift`、`AgentOverview.swift`、`PersonalAgentManagementView.swift`），发现 3 处原型/布局偏差与多处漏改面（`R1-W1`、`R1-W2`、`R1-W3`、`R1-W4`）。
6. **Agent Context 与审查安排核对**
   - 加载 `agent-context-review` 设计模式核对 `prompt-builder.ts`、`nano-node-management`、`nanoassistant-docs`、`nano-computer-use` 与 `node_management` 返回体：发现审查安排将 `agent-context-review` 证据降级为静态快照（`R1-C5`），且遗漏 `node_management` 权威 `guardrail` 字段与多处随包文档旧表述（`R1-W1`、`R1-W4`）。
   - 核对关键旅程录屏计划：有跨页可见旅程且已安排 1280×860 关键旅程录屏，与可见影响相称。

---

### Issues

#### `R1-C1` [CRITICAL] `guardrail.review.disclosure` 声称“无 Agent 会话依赖”与复用 `materializeReviewImages()` / `personalReviewPolicy('action')` 存在根本矛盾

- **位置**：
  - `design.md` §"关键决策 #1"、§"接口与数据流 #2"（`guardrail.review.disclosure`）
  - `specs/gateway/personal-agent.md` Scenario 1
- **证据**：
  - `packages/dsh-integration/src/personal-security.ts:104-118, 163-196, 318-322`：`personalReviewAction(evidence, materialized.paths)` 会剥离 `base64` 仅保留 `content_review: 'on_demand_image'` 与 `review_image_path`，而 `personalReviewPolicy('action')` 强制要求审核模型在非主人原发图片或存在疑点时主动调用只读 `read_image(file_path=attachment.review_image_path)` 核实像素。
  - `packages/dsh-integration/src/index.ts:1834-1865`、`packages/dsh-integration/src/policy/codex.ts:188-199` 与 `packages/dsh-integration/src/policy/review-session.ts:154-275`：现有 `codex.reviewDisclosure` 依赖 `ReviewSession` 在 DSH 内创建带 `inspectionTools(this.ctx)`（`read`/`read_image`/`glob`/`grep`）的审核 `Agent`，且 `ReviewPlan.parent` 硬要求存在一个宿主 DSH `Agent` 实例（提供 `parent.id`、`parent.session.header.cwd`、`retainInstructions(parent, ...)`）。
  - 对于运行在 `cli-main` 分区的外部 CLI PA，`ordinary` DSH 中根本不存在对应的 `parent: Agent`。若 `guardrail.review.disclosure` 按方案所述做成无 `Agent`、无工具的单次 `ctx.llm.stream` 调用，却仍直接复用 `personalReviewAction()` + `materializeReviewImages()` + `personalReviewPolicy('action')`，模型没有 `read_image` 工具可调；且 `requireImageCapability` 模型模态校验、`reviewEnvelope`/`retainedEnvelope` 3k/8k 预算裁剪与超窗收缩如何脱离 `ReviewSession` 执行亦未设计。
- **未修后果**：M1 实施者会在 `dsh-integration` 遇到接口无法闭合，或强行用无工具单次流式请求运行 `on_demand_image` 提示词，导致外部 CLI PA 外发图片（截图、工作区图片等）审核失效、幻觉放行或持续报错 `unavailable`。
- **修订要求**：明确 `guardrail.review.disclosure` 的审图与执行模型二选一并闭合契约：（A）在 `ordinary` DSH 中为外部 CLI PA 提供无持久化 parent 依赖的轻量只读审核执行器（挂载 `inspectionTools` 并复用 `reviewEnvelope` + `retainedEnvelope` + `materializeReviewImages` + `requireImageCapability`，明确 `cwd` 锚定到目标 `agentHome`/workspace 与执行完毕清理）；或（B）在 `guardrail.review.disclosure` 无工具单次调用路径下，明确当存在待审图片时经 `personalReviewImages(ctx, evidence)` 预内联图片块（带 `requireImageCapability` 校验与预算限制）并配套不指示调用 `read_image` 的策略片段，同时明确 `historyRows` 与 `ROLE.md` 的预算裁剪算法。

#### `R1-C2` [CRITICAL] `packages/personal-assistant` 改动点定位错位，且跨分区 `pa.review` 路由与零 API 回收 `ordinary` 链路未闭合

- **位置**：
  - `design.md` §"现状分析 #5"（`global-agent.ts` 第 794、931、2691 行）、§"架构总览"、§"接口与数据流 #3"
- **证据**：
  1. **`global-agent.ts:931` 误归类**：实查 `packages/personal-assistant/src/global-agent.ts:931` 位于 `recoverInterruptedWake()` 内（`if (isExternalCliMainRuntime(config) || this.options.inbox.unreadAttention(config.agentId) === undefined) return;`），用于跳过 DSH 专用的 `inbox-wake:...` 冷重启 `session.lookup` 逻辑，与 PA 批量待审暂存队列毫无关系。若误将其改为 `!hasIndependentGuardrail(config)`，会在有 LLM API 的外部 CLI 节点上破坏中断唤醒恢复。
  2. **`global-agent.ts:2691`（`thread_delegation.rebind`）无配套出站审核器**：实查 `packages/personal-assistant/src/global-agent.ts:2691` 拦截外部 CLI 主 Agent 恢复非主人会话话题直交，是因为 `packages/cli-runtime/src/runtime/cli-workers.ts:385-415` 中直交 Worker 的 `thread_reply` 直接通过 `worker.thread.reply` 投递，**并没有**类似 DSH `approval.ts` 的 `threadReplyEvidence` 出站 LLM 分类审核。`design.md` 未给 `cli-workers` 的 `thread_reply` 增加 LLM Gate 审核，却把 2691 行列为按 `isExternalCliMainRuntime` 跳过的待解耦点——直接解除该拦截会导致外部 CLI 群聊直交回复绕过出站审核。
  3. **跨分区 `pa.review` 路由与热更新 / 回收未接线**：
     - `packages/personal-assistant/src/personal-assistant.ts:86-93` 经 `this.options.runtime.request('pa.review', ...)` 发起审核，而 `apps/node/src/runtime-partitions.ts:448-555` 的 `route()` 通过 `this.resolve(value)` 将 `cli-main` 下的 `agentId` 路由给 `cli-main` 分区（不会路由到 `NodeGuardrailService` 或 `ordinary` DSH）。方案未定义 `RuntimePartitions.route`（或 `NodeGuardrailService` 拦截层）如何把 `cli-main` Agent 的 `pa.review` 重定向到 `ordinary` DSH 并合并 `HostEventLedger` / `ROLE.md` 证据。
     - 实查 `apps/node/src/worker-catalog-service.ts:305` 与 `apps/node/src/model-setup.ts:487-504`，当前 `configuration.onModelsChanged` 不会刷新 `projectedAgents()` 上的 `guardrailEnabled`、不会通知 `CliMainRuntime` 更新审核回调，也**从未调用** `reclaimDormantOrdinary()`（目前只有 `agent-configuration-service.ts:553` 和 `agent-lifecycle-host.ts:201` 调用）。在纯 CLI 节点移除最后一个 LLM API 时，由于 `model.setup.stage` 唤醒了 `ordinary` DSH，若不在提交完成后回收，`ordinary` DSH 将常驻不退出，违背“移除最后一个 API 后回落 `dormant`”约束。
- **未修后果**：实施将引入外部 CLI 唤醒恢复回归、非主人群聊话题直交未审外发漏洞、`pa.review` 仍打到 `cli-main` 静默返回 `external_cli_self_governed`，以及移除最后一个 API 后 `ordinary` 进程泄漏不休眠。
- **修订要求**：
  - 纠正 `global-agent.ts` 改动范围：明确只改第 794 行（入站批量暂存），保留第 931 行（`recoverInterruptedWake`）；对第 2691 行明确决策——要么保留外部 CLI 非主人话题直交重绑限制（并在设计中说明原因），要么补齐 `cli-workers` `thread_reply` 经 `NodeGuardrailService` 的独立审核设计。
  - 在 `design.md` 明确 `RuntimePartitions` 拦截 `cli-main` 的 `pa.review` 路由、`onModelsChanged` + `applyNodeRuntimeSettings` 同步刷新 `projectedAgents()` / `CliMainRuntime` guardrail 状态，以及移除最后一个 LLM API 且无 DSH Agent 时调用 `reclaimDormantOrdinary()` 的回收闭环（含进行中 `guardrail.review.*` 的忙碌保护）。

#### `R1-C3` [CRITICAL] `cli-runtime` 的 `computer_use` 安全门禁存在 `system_clipboard` 放空风险与 `HostComputerService` / `cli-workers` 调用链断链

- **位置**：
  - `design.md` §"现状分析 #4"、§"架构总览"、§"关键决策 #3"、§"接口与数据流 #3"
  - `specs/gateway/tool-approval.md`、`specs/gateway/global-agent.md`
- **证据**：
  1. **`desktop:read_clipboard`（`access: 'system_clipboard'`）边界漏保护**：实查 `packages/cli-runtime/src/computer/desktop.ts:163-167`，`read_clipboard` 返回 `access: 'system_clipboard'`，DSH 侧（`packages/dsh-integration/src/computer/host.ts:717, 778`）强制校验主人当轮明确剪贴板请求并单次消费。当前 `packages/cli-runtime/src/mcp/security-gate.ts:62-71, 217-256` 中 `read_clipboard` 不在 `READ_ONLY_COMPUTER_ACTIONS` 中，原先依赖 `!isReadOnly` 强弹人工审批卡兜底。方案与 delta-spec 仅讨论 `access: 'review'` 写操作；若在零 API 主人交互轮次将 `!isReadOnly` 统一拉平为直通，会顺带把系统剪贴板读取也无确认直通。
  2. **`HostMcpGateway` 执行顺序与 `HostComputerService` 共享单例无上下文**：实查 `packages/cli-runtime/src/mcp/host-gateway.ts:806-812`，目前是先执行 `this.gate.enforce()` 再调用 `this.options.computer.execute()`；而 `design.md` 要求在 `backend.prepare()` 拿到 `host_observation` 证据后再走 `guardrail.review.computer_use`。同时 `apps/node/src/runtime-hosts.ts:75` 中 `HostComputerService` 是全节点单一实例，不持有 `agentId`、`sessionId`、`mode`（`single_thread` vs `global`）、`ActiveTurnContext` 或人工审批回调。
  3. **`cli-workers.ts` 后台 Worker 绕过 `HostToolSecurityGate`**：实查 `packages/cli-runtime/src/runtime/cli-workers.ts:422-434`，外部 CLI 主 Agent 派发的 Worker 直接调用 `this.options.computer!.execute(parsed, computerSignal)`，**完全绕过 `HostToolSecurityGate`**，也没有传入 `agentId`/冻结 `ActiveTurnContext`。
- **未修后果**：零 API 下静默放行 `read_clipboard` 破坏剪贴板隐私硬边界；有 API 下外部 CLI 主 Agent 与 Worker 无法按上下文把 `host_observation` 送入 `guardrail.review.computer_use`，且 Worker 路径缺少 `external_event`/`unattended`/审校拦截与 `single_thread` vs `global` 拒绝路由分流。
- **修订要求**：
  - 明确 `access === 'system_clipboard'`（`read_clipboard`）的独立硬边界（不随普通写操作拉平，保持严格的主人明确剪贴板请求校验或人工确认，并在 `design.md` 与 delta-spec 中写清）。
  - 明确重构 `computer_use` 调用时序：在带上下文（`agentId`, `sessionId`, `mode`, `personal`, `turn`）的 `HostComputerService.executeWithGate` 或 `HostMcpGateway` 中按「确定性硬边界 → 表面锁 → `backend.prepare()` → `access === 'observe'` 直接运行 / `access === 'system_clipboard'` 剪贴板硬边界 / `access === 'review'`（有 LLM Gate 则调 `guardrail.review.computer_use`，`deny`/`unavailable` 按 `single_thread` 交互弹卡、`global`/Worker 退回调用方；无 LLM Gate 则主人交互直接执行）」统一闭环，且 `cli-workers.ts` 复用同一带冻结派工上下文的电脑门禁入口。

#### `R1-C4` [CRITICAL] 5 份 delta-spec 在 `MODIFIED Requirements` 中大面积省略仍适用的 canonical Scenarios、未解除保留条款中的 `main_runtime = "dsh"` 冲突，且 `specs/im/agents-nodes.md` 存在锚点错位

- **位置**：
  - `specs/gateway/personal-agent.md`
  - `specs/gateway/tool-approval.md`
  - `specs/gateway/global-agent.md`
  - `specs/im/agents-nodes.md`
  - `specs/im/personal-agent.md`
- **证据**（逐条对照 `docs/specs/` 权威原文）：
  1. **`specs/gateway/personal-agent.md`**：
     - `MODIFIED Requirement: 独立披露检查限定于对外行为` 省略了 canonical 中 4 个仍适用的 Scenario（`纯主人私有域免审与跨圈强制审核`、`无主人授权时拦截向非主人交付工作成果，但放行零隐私礼貌边界回复`、`长期使用后继续已授权工作与高噪音上下文治理`、`换窗后证据不足与严格三态模型裁决`），且这 4 条在 canonical 中全部硬写着 “WHEN `main_runtime = "dsh"` 的 PA ...”——必须保留并同步解除 `main_runtime = "dsh"` 绑定，改为“所属节点已开启独立 AI 安全审核的 PA”。
     - `MODIFIED Requirement: PA 输入审核以消息为独立准入单位` 同样省略了 5 个仍适用的 canonical Scenario（`真实系统通知与相同文案`、`参与群背景消息按唤醒批次合并送审`、`入站附件不阻断准入与纯附件直通`、`单条拒绝和技术失败`、`自动重试恢复与节点重启恢复`），其中多条也硬写 `main_runtime = "dsh"`。
  2. **`specs/gateway/tool-approval.md`**：
     - `MODIFIED Requirement: Gateway 可统一选择自动工具权限分类模型` 省略了 4 个仍适用 Scenario（`不同 Agent 共用统一分类模型`、`省略字段时保持按 Agent 复用`、`配置未注册模型时拒绝启动`、`专用分类模型失败时不改用 Agent 模型`），且未显式修订/移除与之直接冲突的 canonical `Scenario: 修改选择后重启才生效`。
     - `MODIFIED Requirement: Auto默认采用Codex规则且可配置为CC或DSH规则` 省略了其余 8 个仍适用 Scenario；`MODIFIED Requirement: 共享宿主操作按动作与目标进行一次权限判定` 省略了其余 3 个仍适用 Scenario。
  3. **`specs/gateway/global-agent.md`**：
     - `MODIFIED Requirement: 外部 CLI 主 Agent 具备完整宿主产品工具...` 省略了同 Requirement 下其余 7 个仍适用 Scenario。
  4. **`specs/im/agents-nodes.md`**：
     - `MODIFIED Requirement: API 接入与日常模型服务管理共用电脑上下文` 省略了仍适用的 `编辑模型服务的验证反馈` 与 `未完成保存保留草稿`，且 `首次 API 接入` 遗漏原生 Codex 订阅登录、四类自定义协议免密留空、Anthropic `/v1` 提醒等仍适用细则。
     - `MODIFIED Requirement: Agent 创建与编辑支持选择及随时热切换主运行引擎...` 省略了原有 3 个仍适用 Scenario，且其中第 2 个 Scenario（`docs/specs/im/agents-nodes.md:1549`）仍写着“高危宿主动作走人工确认卡”需同步校准；同时，delta 在该 Requirement 下新增了 `Scenario: 电脑详情管理外部引擎、自定义 ACP 提示与全节点安全审核模型`，**锚点错位**——canonical 中电脑详情抽屉、自定义 ACP 弹窗与 Desktop 本机电脑卡片归属另一条 Requirement（见 `docs/specs/im/agents-nodes.md:1400-1420` 所在 Requirement）。
     - Canonical `docs/specs/im/agents-nodes.md:1495-1535` 的 `Requirement: 无 LLM API 的新用户可通过本机已就绪外部 CLI 或本地自定义 ACP v1 引擎完成首次引导并自由切换路径` 未纳入 delta 核对，其关于 Step 2 交互与默认状态的表述需要与本次双路径并存引导对齐。
  5. **`specs/im/personal-agent.md`**：
     - `MODIFIED Requirement: 固定个人助手保持原 IM 体验` 省略了其余 5 个仍适用 Scenario，且重写后的 `Scenario: 创建、改名和配置` 丢失了原有两档默认值（单人精简态默认私有）、放宽公开前提示、聊天配置直达、来源勾选立即生效与未完成创建恢复等仍适用条款。
- **未修后果**：下游归并 delta-spec 时要么误删大量现存契约条款，要么在 canonical 文件内同时遗留“仅 `main_runtime = "dsh"` 生效 / 修改后重启生效”与本变更的新规则，造成后续实施与回归判断自相矛盾。
- **修订要求**：按 `change-design-reviewer` 与 `docs/specs/CONTRIBUTING.md` 规范，为全部 5 份 `MODIFIED Requirements` 保留仍适用的 Scenarios、同步修改受新规则影响的旧前置条件（去除 `main_runtime = "dsh"` 绑定与“重启才生效”冲突条文），并将电脑详情/自定义 ACP/Desktop 本机卡片场景锚定到正确的 canonical Requirement。

#### `R1-C5` [CRITICAL] `design.md` 审查安排将 `agent-context-review` 证据方法降级为纯静态快照核对，违反强制证据底线

- **位置**：`design.md` §"本次审查安排"（组 1：代码正确性、安全边界与 Agent Context 审查）
- **证据**：
  - 本变更明确修改了模型行为引导 Skill（`nano-node-management`、`nanoassistant-docs`，及 `nano-computer-use` 核对）、外部 CLI 系统提示词决策边界（`packages/cli-runtime/src/runtime/prompt-builder.ts`），以及模型可读节点状态/工具返回语义（`node_management` 节点安全审核态与 `computer_use` 放行/拦截反馈）。
  - 然而 `design.md` §"本次审查安排" 组 1 对 `agent-context-review` 仅写：“核对随包内置 Skill 实际加载内容与外部 CLI 系统指令快照”，未要求取得代表性真实模型消费修订后 Skill / Prompt / 工具返回后的端到端请求正文与实际模型行为证据。
  - 按 `change-design-reviewer/SKILL.md` 与 `agent-context-review/SKILL.md` 强制规则：凡方案涉及修改工具语义或返回状态字段、模型可读状态与通知、行为引导 Skill 或 Prompt 决策逻辑，却将 `agent-context-review` 证据方法降级为纯静态读码、单测、受控桩或快照核对的，**必须作为 `CRITICAL` 阻断项打回修订**。
- **未修后果**：M2 终审按当前计划执行将缺少真实模型消费新 Skill 与新 Prompt 的端到端运行证据，触发 `agent-context-review` 的 `Blocked (Inconclusive)` 阻断返工。
- **修订要求**：在 `design.md` §"本次审查安排" 组 1（及 M2 退出标准 / Runbook）中明确：`agent-context-review` 须结合组 2 共享的隔离运行现场，使用代表性真实模型执行至少覆盖（a）主 PA 通过 `node_management` + `nano-node-management` / `nanoassistant-docs` 回答外部引擎安全审核状态与自定义 ACP 权限建议，（b）外部 CLI PA 在零 API 与补配 API 两种状态下实际加载的 system prompt 及模型行为，亲自读取实际模型请求/轨迹原件核验理解与行动。

---

#### `R1-W1` [WARNING] 遗漏三处强耦合真实产品面：Desktop 本机电脑卡片、离线 `last_known` 持久快照与主 PA `node_management` 返回体

- **位置**：`design.md` §"现状分析 #1/#6"、§"接口与数据流 #1"、§"五端对齐矩阵"、§"Milestones"
- **证据**：
  1. **Desktop 本机电脑卡片**：实查 `src/IM/frontend/src/desktop/desktop-local-computer-card.tsx:58,244,1136,1176`、`packages/product-contracts/src/desktop-local-wire.ts:75,80,242,280` 与 `apps/node/src/local-admin.ts` / `local-node-service.ts`，Desktop 本机电脑卡片通过独立本地 IPC 通道（`inspect` / `local.runtime_settings.update`）管理 `tool_approval_model`。`design.md` 将 Desktop 标为 `shared` 但完全遗漏了 `desktop-local-computer-card.tsx` 与 `desktop-local-wire.ts` 中的 `guardrail` 透传与「安全审核模型」零 API 引导改造。
  2. **离线 `last_known` 持久化快照**：实查 `apps/im-server/src/control-routes.ts:364-415` 与 `apps/im-server/src/agent-settings.ts:53-140`，电脑离线时 `GET /im/v1/agents/:id/settings` 返回 `live_capabilities: null` 和 `live_models: null`，客户端唯一能拿到的上次已知信息来自 `display`（`readSettingsSnapshot(ctx, profile, 'configuration')` ← `configurationDisplay(profile, live)`）。`design.md` §"接口与数据流 #1" 未把 `guardrail` 写入 `configurationDisplay` / `agent_settings_snapshots`，导致离线时无法保留“上次已知安全状态”。
  3. **主 PA `node_management` 返回体**：实查 `apps/im-server/src/personal-node-management.ts:195-210, 267-274`，`node_management(action="get"|"update_runtime_settings")` 仅返回 `tool_approval_model`（未显式指定时为 `null`），不返回权威 `guardrail` 状态。若不把 `guardrail` 加入 `node_management` 返回结构，主 PA 在用户提问“我的外部引擎助手现在有没有独立安全审核、用的是哪个模型”时无法从工具结果准确判断。
- **未修后果**：Desktop 本机卡片残留旧“工具审批模型”与空下拉框；离线时 PA 概览/设置缺失上次已知安全态；主 PA 查询电脑安全审核状态信息不闭合。
- **修订要求**：将 `desktop-local-wire.ts` / `local-admin.ts` / `desktop-local-computer-card.tsx`、`agent-settings.ts`（`configurationDisplay` 持久化 `guardrail`）与 `personal-node-management.ts`（透传 `guardrail`）补入 `design.md` 现状分析、契约增量与 M1/M2 范围。

#### `R1-W2` [WARNING] 跨页“配置轻量 LLM API（保留当前外部引擎）”的真实路由、返回闭环与 Onboarding 引擎防覆写机制未定稿

- **位置**：`design.md` §"前端原型"（交互边界）、§"关键决策"、M2 退出标准
- **证据**：
  - `spec.md` 场景 2 明确要求：在首次设置 Step 3、PA 概览/设置页或电脑详情页点击“配置轻量 LLM API 开启审核（保留当前外部引擎）”后，完成 API 添加并返回原流程，**主引擎仍保持原外部引擎**。
  - 实查 `src/IM/frontend/src/features/onboarding/onboarding-page.tsx:277`：`const activeStep2Tab: 'cli' | 'api' = step2Tab ?? (editingModel || hasApiModel ? 'api' : ...)`，且 Step 3 的 `effectiveMainRuntime` 依赖 Step 2 当前 Tab 与 `hasApiModel`！若用户从 Step 3 切回 Step 2 配置 API，现有逻辑会在 API 保存成功后默认选中内置引擎 `dsh`，覆盖用户原本选择的外部 CLI！
  - `design.md` 仅在“交互边界”中笼统写“真实产品中跳转或唤起节点模型配置流程并在保存后返回原页保留原主引擎”，未明确 3 个入口（Onboarding Step 3、PA 概览/设置页、电脑详情抽屉）各自采用何种真实导航/返回契约（例如 Onboarding 内增加“为外部引擎补配安全审核 API”子状态保存后自动回 Step 3 并锁定原 `cliRuntime`；PA 概览/设置与电脑详情跳 `/settings/models?node=<id>&returnTo=<path>` 并在保存后提供返回原页入口或自动回跳）。
- **未修后果**：实施阶段容易出现 Onboarding 补配 API 后把主引擎静默改成内置 DSH，或从 PA/电脑页跳到 `/settings/models` 后找不到原电脑（未带 `node` query 参数，实查 `models-page.tsx:31` 当前不支持从 URL query 预选 `nodeId`！）且配完无清晰回跳路径。
- **修订要求**：在 `design.md` 明确补配 API 的跨页状态与路由设计：（1）Onboarding Step 3 补配 API 的局部状态锁（保存后自动回 Step 3 且保持原 `cliRuntime`）；（2）`/settings/models` 支持 `node` 与 `returnTo`（或同页受控弹层），保证 PA 概览/设置与电脑详情直达目标电脑并可一步返回原页。

#### `R1-W3` [WARNING] `prototype.html` 与 `proto-3` 截图存在 3 处可观察偏差，部分布局/交互决定仍无法通过原型判断

- **位置**：`prototype.html`、`design.md` §"前端原型" & §"原型走查"、`scratch/proto-3-node-models-zero-api.png`
- **证据**：
  1. **截图与走查记录不符**：`design.md` 声称已修正切换场景残留 toast 并复拍确认，但实际查看 `scratch/proto-3-node-models-zero-api.png`，右下角仍残留黑色 Toast“已添加轻量 LLM API（DeepSeek Chat），主引擎保留不变，独立 AI 安全审核已自动开启”，与画面正中“零 LLM API / 未启用”直接矛盾。
  2. **场景 2（PA 概览与设置）偏离真实产品容器，无法判断核心布局位置**：实查 `src/IM/frontend/src/features/settings/agents/agent-summary-panels.tsx:148-200`，真实 Web 助手概览页顶部是 `WorkPulse`（「当前工作」），事实格收在折叠 `<details class="agent-technical">`（「助手资料与技术详情」）内。原型场景 2 省略了 `WorkPulse` 且将事实格平铺常驻，导致无法通过原型判断：（a）团队公开 PA 零 API 时的醒目风险卡放在 `WorkPulse` 上方还是下方；（b）已开启独立 AI 安全审核时，是常驻一块绿色大卡片在概览顶部，还是收敛为紧凑状态行/折叠详情中的事实格，避免日常视觉噪音。
  3. **场景 4（自定义 ACP 弹窗）缺失真实字段上下文且条件切换无分支**：实查 `src/IM/frontend/src/features/settings/nodes/custom-acp-worker-modal.tsx:58-70`，真实弹窗有「引擎标识（`acp:<slug>`）」与动态增删的「环境变量」输入行列表。原型场景 4 既无引擎标识也无环境变量输入区，把“密文环境变量说明”悬空放在“会话权限模式”下面，无法判断该说明在真实环境变量区附近的视觉密度与阅读顺序；且顶栏条件切换只有一个静态按钮，缺少新增态/编辑态（含已保存掩码 env 行）对照。
- **未修后果**：M2 实施者在真实 `AgentOverviewPanel` 与 `CustomAcpWorkerModal` 中需要二次猜测布局层级，且 `must-match` 对照缺乏真实容器参照。
- **修订要求**：更新 `prototype.html`（场景 2 还原 `WorkPulse` + 折叠技术详情背景并明确风险态 vs 绿态占位策略；场景 4 补齐 `slug` 与环境变量区上下文并支持新增/编辑态切换），复拍清除残留 Toast 后的干净截图并在 `design.md` 更新走查结论。

#### `R1-W4` [WARNING] 随包内置 Skill 影响清单、Runbook 健康检查端点与 iOS 路径/视图范围存在多处偏差

- **位置**：`design.md` §"现状分析 #5/#6"、§"接口与数据流 #4"、§"五端对齐矩阵"、§"Runbook for Reviewer"
- **证据**：
  1. **随包内置 Skill 遗漏具体旧文与口径**：
     - `packages/personal-assistant/assets/skills/nanoassistant-docs/references/web-im-and-agents.md:77` 仍写“外部 CLI 主 Agent 沿用各 CLI 原生审批模式，并由 Nano 宿主机强制执行外部事件/无人值守门禁与人工审批卡”（未体现 `computer_use` 拉平与有 Gate 时独立审核）；
     - `packages/personal-assistant/assets/skills/nanoassistant-docs/references/getting-started.md:52` 仍写“`llm` 必填”；
     - `packages/personal-assistant/assets/personal-skills/nano-node-management/SKILL.md:3` 的 frontmatter `description` 仍写“工具审批审核模型”；
     - `design.md` §"现状分析 #5" 列出 `assets/skills/nano-computer-use/SKILL.md`，但在 §"接口与数据流 #4" 中未交代它是否需要修改（经读全文，该文件当前未提 LLM API / 人工审批卡，若无需改动应显式说明，避免实施歧义）。
  2. **Runbook 健康检查路径错误**：`design.md` Runbook 写 `curl -fsS "$IM_URL/healthz"`，但实查 `scripts/e2e-up.sh:352` 与 `apps/im-server/src/docker-migration-export.ts:287`，真实健康检查端点为 **`/health`**（非 `/healthz`）。
  3. **iOS 文件路径与受影响视图不全**：`design.md` §"现状分析 #6" 写 `src/IM/ios/Features/...`，真实路径为 `src/IM/ios/NanoIM/Features/...`；且 `src/IM/ios/NanoIM/Features/Agents/` 中还存在 `AgentOverview.swift` 与 `PersonalAgentManagementView.swift`（后者直接承载 PA 管理设置与 `PersonalSavedRuntimeSettings`），需在五端对齐矩阵中明确是否同步展示权威安全审核状态或说明归属。
- **未修后果**：Runbook 健康检查命令直接 404 失败；随包文档残留相互矛盾的旧说明；iOS 实施者漏查 PA 管理视图。
- **修订要求**：修正 Runbook 端点为 `/health`，补全随包 Skill 核对清单及 `nano-computer-use` 明确结论，修正 iOS 文件路径并核实 `PersonalAgentManagementView.swift` / `AgentOverview.swift` 处置。

---

### Recommendations

- **`R1-R1`**：在 `design.md` 中补充 `ordinary` DSH 空载回收与活跃审核调用的并发保护细节——例如 `reclaimDormantOrdinary()` 除检查 `runningSessionsByPartition.get('ordinary')?.size` 与 `modelSetup.busy` 外，还须检查 `NodeGuardrailService` 是否有在途 `guardrail.review.*` 请求，避免回收过程中途打断外部 CLI 正在进行的入站/出站或电脑操作审核。
- **`R1-R2`**：由于本变更同时触及 `packages/product-contracts/src/`、`apps/im-server/src/`、`src/IM/frontend/src/` 与 `src/IM/ios/NanoIM/`，收尾会触发 `scripts/check_platform_parity.py` 与 `scripts/ci_change_scope.py` 的 `JOURNEYS` 核验；建议在 M2 退出标准中显式纳入 `python3 scripts/check_platform_parity.py` 校验，减少收尾 PR 门禁返工。


### Author Resolutions (Round 1)

- `R1-C1`: **accepted** — 在 `design.md` §"关键决策 #1" 与 §"接口与数据流 #2" 明确 `guardrail.review.disclosure` 在 `ordinary` DSH 内采用无持久化 `parent: Agent` 依赖的**临时只读审校 `Agent`**（挂载 `inspectionTools(ctx)`、`approval=never`、`cwd` 锚定到 `agentHome`/workspace，结束即销毁），完整闭合 `materializeReviewImages` + `personalReviewAction` + `read_image` 审图、`requireImageCapability` 与 3k/8k 预算裁剪。
- `R1-C2`: **accepted** — 修正 `design.md` §"现状分析 #5"、§"架构总览" 与 §"关键决策 #2/#3"：精准限定 `global-agent.ts` 仅改第 794 行（保留第 931 行 `recoverInterruptedWake` 与第 2691 行 `thread_delegation.rebind` 限制并说明理由）；明确 `RuntimePartitions` 拦截 `cli-main` 的 `pa.review` 转交 `NodeGuardrailService`、`onModelsChanged` 热同步 `guardrailEnabled` 与 `CliMainRuntime`，以及移除最后 LLM API 后经 `inFlightCount === 0` 保护调用 `reclaimDormantOrdinary()`。
- `R1-C3`: **accepted** — 在 `design.md` §"关键决策 #3"、§"接口与数据流 #3" 及 `specs/gateway/{tool-approval,global-agent}.md` 明确 `desktop:read_clipboard`（`access: 'system_clipboard'`）不随普通写操作拉平，始终严守剪贴板隐私硬边界；新增统一的上下文绑定 `HostComputerGateExecutor` 供 `HostMcpGateway`（主 CLI）与 `LocalCliWorkers`（`cli-workers.ts` 后台 Worker 携带冻结派工上下文）共用，彻底消除绕过与单例缺上下文问题。
- `R1-C4`: **accepted** — 重写全部 5 份 delta-spec（`specs/gateway/{personal-agent,tool-approval,global-agent}.md`、`specs/im/{agents-nodes,personal-agent}.md`），完整保留各 `MODIFIED Requirement` 下全部仍适用的 canonical Scenarios、同步解除旧条文中的 `main_runtime = "dsh"` 与“重启才生效”冲突，并将节点详情/Desktop 本机卡片/自定义 ACP 场景锚定至正确 canonical Requirement，同时对齐 `无 LLM API 的新用户...` 首次引导 Requirement。
- `R1-C5`: **accepted** — 升级 `design.md` §"本次审查安排" 组 1、§"Runbook for Reviewer" 与 M2 退出标准（新增 R6），要求 `agent-context-review` 在与组 2 共享的隔离运行现场使用代表性真实模型执行端到端实测（覆盖主 PA `node_management` + 随包 Skill 回答及外部 CLI PA 零 API/补配 API 实际 system prompt 与模型行为）。
- `R1-W1`: **accepted** — 在 `design.md` §"现状分析"、§"关键决策 #4"、§"接口与数据流 #1"、§"五端对齐矩阵" 与 M1/M2 范围补齐 Desktop 本机卡片（`desktop-local-wire.ts` / `local-admin.ts` / `desktop-local-computer-card.tsx`）、离线 `last_known` 快照持久化（`agent-settings.ts` `configurationDisplay` / `agent_settings_snapshots`）与主 PA `node_management` 返回体（`personal-node-management.ts`）的 `guardrail` 透传。
- `R1-W2`: **accepted** — 在 `design.md` §"关键决策 #5" 与 `specs/im/agents-nodes.md` 明确跨页补配契约：Onboarding Step 3 新增 `addingGuardrailApi` + `preservedCli` 锁定保存后回 Step 3 保留原外部引擎；PA 概览/设置与电脑详情携带 `?node=<id>&returnTo=<path>&purpose=guardrail` 跳 `/settings/models`，`ModelsPage` 预选目标电脑并提供站内安全回跳。
- `R1-W3`: **accepted** — 修订 `prototype.html`：场景 2 还原 `WorkPulse` + 折叠技术详情（零 API 醒目卡置于 `WorkPulse` 下方，已开启态收敛为紧凑单行绿条）；场景 4 补齐 `acp:<slug>`、环境变量行与新增/编辑态切换；清除场景/条件切换残留 Toast 并复拍全部 6 张干净截图（含 `proto-2b-pa-overview-enabled.png` 与无 Toast 残留的 `proto-3-node-models-zero-api.png`）并同步更新 `design.md` §"前端原型"。
- `R1-W4`: **accepted** — 修正 Runbook 健康检查端点为 `/health`，补全随包内置 Skill 精确改动点（含 `nano-node-management/SKILL.md:3`、`web-im-and-agents.md:77`、`getting-started.md:52` 及 `nano-computer-use/SKILL.md` 明确不改），修正 iOS 路径为 `src/IM/ios/NanoIM/Features/...` 并纳入 `AgentOverview.swift` 与 `PersonalAgentManagementView.swift`。
- `R1-R1`: **accepted** — 在 `design.md` §"关键决策 #1"、§"风险与回退" 与 M1 退出标准纳入 `NodeGuardrailService.inFlightCount === 0` 保护 `reclaimDormantOrdinary()` 及终结延后回收。
- `R1-R2`: **accepted** — 在 `design.md` §"本次审查安排"、§"Runbook for Reviewer" 与 M2 退出标准 W3 显式纳入 `python3 scripts/check_platform_parity.py`。


---

## Round 2

### Metadata
- **Reviewer**: independent Gate 2 Design Reviewer (`subagent:f9422a63-50d8-44aa-91f3-d11e0bb49ada`)
- **Target**: `docs/changes/feat-1168-llm-gate-and-harness-ux/`（`design.md`、`prototype.html`、`specs/{gateway/personal-agent,gateway/tool-approval,gateway/global-agent,im/agents-nodes,im/personal-agent}.md`、6 张更新原型截图）
- **review_mode**: `full`
- **mode_reason**: 本轮修订触及核心共享接口（`guardrail.review.disclosure` 临时只读审校 `Agent`、`HostComputerGateExecutor`、`desktop-local-wire`、`configurationDisplay` 离线快照、`personal-node-management`）、Desktop 平台对齐处置（`shared` → `native-sync`）、全部 5 份 delta-spec 及 M1/M2 Milestone 退出标准；按评审规范执行 `full` 复审，对未受影响的 `spec.md`、一次性迁移判定与 Milestone 骨架引用 Round 1 证据。
- **started_at**: `2026-12-26T02:30:58+09:00`
- **completed_at**: `2026-12-26T02:32:40+09:00`
- **duration**: `~1m 42s`

### Verdict
**Approved** — **0 CRITICAL / 0 WARNING**（0 Recommendations）

---

### Coverage 与证据

1. **未受影响基线（`retained_from: Round 1`）**：`spec.md` 原始需求/澄清裁决/用户场景、一次性部署迁移判定（无）、关键旅程录屏必要性判定（需要录制 1280×860 跨页旅程）、`M1-*` / `M2-*` 骨架目录均未变化，沿用 Round 1 核验结论。
2. **共享接口与运行时装配入口复核**：
   - 核实 `packages/dsh-integration/src/policy/review-session.ts:413-485`：`ctx.agents.create` 创建带 `inspectionTools(ctx)` 与 `approval=never` 的只读审校 `Agent` 仅需 `cwd` 与模型路由，不强制存在持久化 `parent: Agent`，`guardrail.review.disclosure` 临时只读审校执行器方案在现有 DSH 公开 API 上完全闭合。
   - 核实 `apps/node` 侧 `RuntimePartitions` 拦截 `cli-main` 的 `pa.review` 转交 `NodeGuardrailService`、`onModelsChanged` / `applyNodeRuntimeSettings` 热刷新与 `inFlightCount === 0` 保护的 `reclaimDormantOrdinary()`、`packages/personal-assistant/src/global-agent.ts` 仅改第 794 行并保留第 931 / 2691 行、`packages/cli-runtime` 统一 `HostComputerGateExecutor` 覆盖主 CLI 与 `cli-workers.ts` 且严守 `desktop:read_clipboard`（`access: 'system_clipboard'`）边界，职责划分清晰且不破坏 `SPEC.md` 架构红线。
   - 核实 Desktop 本机契约路径 `apps/desktop/src/generated_desktop_local.rs` 存在，对照 `scripts/check_platform_parity.py:39-48,194-205` 确认 `Desktop (macOS)` 与 `Desktop (Windows)` 声明 `native-sync` 并同步 `apps/desktop/src/generated_desktop_local.rs` 满足双向五端门禁。
3. **5 份 delta-spec 核对**：逐份对照 `docs/specs/` 原文核实全部 `MODIFIED Requirements` 标题精确匹配 canonical 锚点（含 `docs/specs/im/agents-nodes.md:1391` 节点详情 Requirement 与 `:1495` 无 LLM API 首次引导 Requirement），仍适用 Scenarios 完整保留，旧 `main_runtime = "dsh"` 与“重启才生效”冲突条款均已消除。`python3 scripts/docs_check.py` 执行通过（264 maintained Markdown sources, 77 required routes）。
4. **前端原型与截图复核**：重读修订后 `prototype.html` 并逐图目视检查全部 6 张新截图（`proto-1-onboarding-team-warn.png`、`proto-2-pa-overview-clean.png`、`proto-2b-pa-overview-enabled.png`、`proto-3-node-models-zero-api.png`、`proto-4-acp-modal.png`、`proto-5-mobile-onboarding.png`）：`proto-3` 无残留 Toast；场景 2 真实还原 `WorkPulse` + 折叠技术详情层级且清晰区分零 API 醒目告警与已开启紧凑绿条；场景 4 补齐 `acp:<slug>`、环境变量区与新增/编辑态切换，密文边界说明就近置于环境变量区块内，1280×860 与 390×844 均无布局截断或遮挡。
5. **审查安排、Agent Context、Runbook 与 Milestone 复核**：组 1 已升级为与组 2 共享隔离运行现场的真实模型端到端 `agent-context-review`（投影至 M2 `R6`）；Runbook 健康检查已修正为 `$IM_URL/health`；M1/M2 范围与退出标准已覆盖 Desktop 本地卡片、离线 `last_known` 快照、PA `node_management`、iOS 完整视图清单与 `scripts/check_platform_parity.py`。

---

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核实证据 | 状态 |
|---|---|---|---|
| `R1-C1` | accepted — `guardrail.review.disclosure` 改用 `ordinary` 内临时只读审校 `Agent`（挂载 `inspectionTools(ctx)`） | `design.md` §"关键决策 #1"、§"接口与数据流 #2" 及 M1 `W2` 明确临时审校 `Agent`、审图、`requireImageCapability`、3k/8k 裁剪与即用即毁；核对 `review-session.ts:413-485` 可行 | **closed** |
| `R1-C2` | accepted — 精准限定 `global-agent.ts:794`，保留 `:931`/`:2691`，补齐 `RuntimePartitions` 拦截、`onModelsChanged` 热同步与 `reclaimDormantOrdinary()` | `design.md` §"现状分析 #5"、§"架构总览"、§"关键决策 #2/#3"、§"接口与数据流 #3" 及 M1 `R1`/`W2` 全部闭合 | **closed** |
| `R1-C3` | accepted — 严守 `system_clipboard` 硬边界，新增上下文绑定 `HostComputerGateExecutor` 统一主 CLI 与 `cli-workers.ts` | `design.md` §"关键决策 #3"、§"接口与数据流 #3"、`specs/gateway/tool-approval.md`、`specs/gateway/global-agent.md` 与 M1 `R2`/`W2` 完整闭合 | **closed** |
| `R1-C4` | accepted — 重写 5 份 delta-spec 保留仍适用 Scenarios、解除 `main_runtime="dsh"` / 重启冲突并修正 `im/agents-nodes.md` 锚点 | 逐份核对 5 份 `specs/**/*.md` 与 `docs/specs/` 原文，锚点精确（含 `agents-nodes.md:1391` 与 `:1495`），保留条款完整无矛盾 | **closed** |
| `R1-C5` | accepted — 组 1 `agent-context-review` 升级为共享隔离现场真实模型端到端实测并投影至 M2 `R6` | `design.md` §"本次审查安排" 组 1、§"Runbook for Reviewer" 与 M2 `R6` 均明确真实模型请求与轨迹原件核验 | **closed** |
| `R1-W1` | accepted — 补齐 Desktop 本地卡片/桥接、离线 `configurationDisplay` 快照与 PA `node_management` `guardrail` 透传 | `design.md` §"现状分析"、§"关键决策 #4"、§"接口与数据流 #1"、§"五端对齐矩阵" 与 M1/M2 均已纳入并核实 `generated_desktop_local.rs` 路径 | **closed** |
| `R1-W2` | accepted — 明确 Onboarding `addingGuardrailApi`/`preservedCli` 锁与 `/settings/models?node=&returnTo=&purpose=guardrail` 跨页契约 | `design.md` §"关键决策 #5"、`specs/im/agents-nodes.md` 与 M2 `R3`/`R4`/`R5` 明确防覆写与防开放跳转约束 | **closed** |
| `R1-W3` | accepted — 修订 `prototype.html` 场景 2/4、清除残留 Toast 并复拍 6 张截图 | 亲阅 `prototype.html` 及全部 6 张新截图（`proto-1`、`proto-2`、`proto-2b`、`proto-3`、`proto-4`、`proto-5`），确认无残留 Toast 且容器与交互完整 | **closed** |
| `R1-W4` | accepted — 修正 `/health`、补全随包 Skill 精确清单与 `nano-computer-use` 不改结论、修正 iOS 路径并纳入 `AgentOverview.swift` / `PersonalAgentManagementView.swift` | `design.md` §"现状分析 #5/#6"、§"接口与数据流 #4"、§"五端对齐矩阵"、§"Runbook for Reviewer" 与 M2 `R5`/`W4` 均已对齐 | **closed** |
| `R1-R1` | accepted — `reclaimDormantOrdinary()` 增加 `inFlightCount === 0` 保护及 `finally` 延迟回收 | `design.md` §"关键决策 #1"、§"风险与回退 #2" 与 M1 `W2` 已落实 | **closed** |
| `R1-R2` | accepted — M2 与审查安排纳入 `scripts/check_platform_parity.py` | `design.md` §"本次审查安排"、§"Runbook for Reviewer" 与 M2 `W3` 已落实 | **closed** |

---

### Issues

无。

### Recommendations

无。
