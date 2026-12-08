# Design Review: feat-902-pa-owner-principal-boundary

## Round 1

### Metadata

- **Reviewer**: independent Gate 2 Design Reviewer (`change-design-reviewer` + `agent-context-review` 设计模式)
- **Target**: `docs/changes/feat-902-pa-owner-principal-boundary/{spec.md,design.md,specs/gateway/personal-agent.md,milestones/M1/.gitkeep}` (worktree `/Users/czj/Repos/nano-multiagent/.worktrees/feat-902-pa-owner-principal-boundary`, base `HEAD` `893199ac2`)
- **review_mode**: `full`
- **mode_reason**: Round 1 首次 Gate 2 独立设计审查，涉及 PA 完整系统提示装配、独立出站披露审核政策、随包 Skills 与新增真模型评测架构，需全量核对现状、关键决策、用户约束、Agent Context 闭合性、delta-spec 与 milestone。
- **started_at**: `2026-12-08T21:53:28+09:00`
- **completed_at**: `2026-12-08T21:59:15+09:00`
- **duration**: `5m 47s`

### Verdict

**Issues Found** — `2 CRITICAL / 4 WARNING`（另附 `3 Recommendations`）。

核心方向（保留 `team` 档、不加重 `delegate_worker` 审批、按 `config.personal` 分流冲突提示、出站审核区分“无授权工作交付必拦”与“零隐私礼貌边界回复必放”、`delta-spec` 锚定与现有 Scenario 保留）均正确且符合架构边界与用户约束；但在 **评测基座契约合规与跨进程 `delegate_worker` 桩机制**（`R1-C1`）以及 **审核器共享上下文 `reviewInboxSourceInstructions` 的首尾冲突**（`R1-C2`）上存在实质未闭合缺陷，同时在审核例外细则、随包 Skills 同步、既有单测盘点与评测用例矩阵上有 4 项需修订的 `WARNING`。修订收口后可进入复审。

### Coverage 与证据

1. **现状与实际装配入口核实**
   - 已亲读 `packages/dsh-integration/src/{agent-config,global-mode,personal-agent-defaults,personal-security,prompt-assembly,index}.ts`、`packages/dsh-integration/src/policy/{sources,codex,codex-context,retained-instructions,review-session,approval}.ts`、`packages/dsh-integration/src/knowledge/{document-memory,dreaming}.ts`、`packages/personal-assistant/src/{global-agent,personal-assistant,runtime-assembly}.ts`、`apps/im-server/src/evaluation.ts` 及三份随包 Skills（`nano-ongoing-work/SKILL.md`、`nano-proactive-care/SKILL.md`、`nanoassistant-docs/references/web-im-and-agents.md`）。
   - 核实 `agent-config.ts:259`（`order: 5` `nano-product-identity`）、`global-mode.ts:113,118`（`order: 800` `nano-global-mode` 与 `order: 801` `nano-inbox-source`）、`personal-security.ts:440`（`order: 805` `nano-personal-agent`）与 `document-memory.ts:132,191-200`（`runtime-context` `nano-document-memory`）的真实组装位置准确；`Dreaming`（`dreaming.ts:642`）读取 `['nano-product-identity','nano-global-mode','nano-communication','nano-personal-agent']`，按 `config.personal` 分流不会破坏普通 Global 与 Dreaming 隔离。
   - 核实 `packages/personal-assistant/src/global-agent.ts:649-654` 的 `renderNotice` 位置准确，追加非主人边界提醒不改变 `sources` JSON 字段结构与既有恢复语义。
   - **发现缺口**：`personal-security.ts:192` 的 `personalReviewPolicy('action')` 以及 `codex-context.ts:35` / `classifier.ts:18` 都在顶部拼接了 `sources.ts:28-36` 的 `reviewInboxSourceInstructions`，其第 30 行仍将 `inbox_result(observation=live)` 中所有 `sender.type=user` 等同于 direct input，方案未处理（见 `R1-C2`）；此外 `long-horizon-memory-runtime.test.ts:221,225` 与 `global-child-tools.test.ts:212-225` 对 `document-memory.ts` 和 `nano-personal-agent` 存在精确字符串断言（见 `R1-W3`）。

2. **用户约束与需求覆盖**
   - 保留 `team` 协作档位与 `owner_only`/`project`/`team` 权限矩阵不变：已核实满足。
   - 不改动/不加重 `delegate_worker` 与 worker 工具审批门禁（`packages/dsh-integration/src/policy/approval.ts:31` `safeTools` 保持原样）：已核实满足。
   - 不改变输入安全审核既有职责划分、无前端/协议变更、无生产部署与一次性迁移（无需 `deployment-prompt.md` 与 `prototype.html`）：已核实满足。
   - **发现缺口**：`spec.md:145` 要求的 `nano-proactive-care` 未纳入处置，且 `nano-ongoing-work` / `nanoassistant-docs` 的具体改动内容未写明（见 `R1-W2`）；`C24–C29` 与 `B01–B10` 缺少完整用例表，无法核对 `spec.md` 全部 11 条 Scenario（尤其是场景 3.4 多轮连续沟通、4.1 换窗 `<instructions_incomplete>`、4.3 旁观静默）是否逐条落位（见 `R1-W4`）。

3. **Agent Context Engineering 专项审查（设计模式）**
   - **Consumer 1（Root PA 主模型 + PA 内部 Worker）**：
     - 静态提示分层（`order 5` 唯一主人锚点 → `order 800/801` 按 `config.personal` 去冲突 → `order 805` 唯一委托人与非主人三分流 + 去重）设计方向正确，静态 `systemPrompt.section` 保持 prompt cache 前缀稳定；`agent-config.ts:262` 的 `internal` 分支保持原样，不向子 Agent 泄漏 Root 身份。
     - 但存在两处上下文漏洞：① `personalInboxSourceInstructions`（`sources.ts:21`，同时注入根 PA 与 PA 内部 worker）未写明更新，未明确 `sender.is_owner=false` 不构成委托授权（并入 `R1-C2`）；② 随包 `nano-proactive-care/SKILL.md:25` 在 `<proactive-review-wake>` 仍指导记录“humans have already explicitly stated”的承诺/截止日期，存在后台记账把外部派活立卡的隐患（见 `R1-W2`）。
   - **Consumer 2（独立出站披露审核模型 `codexOAuth:gpt-6-luna low` 及 PA 工具审批模型）**：
     - **已确认设计缺陷（CONFIRMED）**：`personalReviewPolicy('action')`（`personal-security.ts:192`）开头直接注入 `reviewInboxSourceInstructions`（`sources.ts:30`），原文仍声明 `sender.type=user ... convey that human's own words under the same permission rules as direct input`，直接与底部新增的非主人拦截政策冲突（见 `R1-C2`）。
     - **已确认设计缺陷（CONFIRMED）**：礼貌边界回复例外条件 ③ 遗漏 `interactive` / 外部 `card` 限制，且未声明不覆盖 `security_notice` 的 `owner_notice_message_id` 先置通知校验（见 `R1-W1`）。
   - **实现后须观察的输入与行动（交付审查输入交接）**：M1 交付审查时须亲读实际组装后的完整 PA `systemPrompt`（`session.capabilities` / 出站请求原件）、`runtime-context` 快照、非主人来信 `renderNotice` 原文、`personalReviewPolicy('action')` 完整文本，以及 `C01–C29` 与 `B01–B10` Before/After 真模型轨迹原件。

4. **架构、职责与既有能力复用判断**
   - 架构依赖方向合法，不违反 `tests/contract/test_runtime_dependency_contract.py`（未扩大 DSH import、未让 PA import DSH、不新增 HTTP 接口）。
   - **已确认契约与复用缺陷**：`evals/pa_owner_boundary/harness.ts` 计划直接拼装 `RuntimeClient + GlobalAgent + PersonalAssistant + 内存多会话 Relay + delegate_worker 录制桩`，未通过 `assemblePersonalAssistantRuntime` 装配（直接触发 `tests/contract/test_evaluation_worker_wire.py:22-24,97-131` 失败），也放弃复用已内置真实 `PersonalAgents` + `Gateway` 冻结/审核链路的 `EvaluationChat`（`apps/im-server/src/evaluation.ts`），同时跨进程 `delegate_worker` 录制桩未给出可落地的 DSH 插件注入机制（见 `R1-C1`）。

5. **Delta-spec、五端对齐、审查安排与门禁核查**
   - `docs/changes/feat-902-pa-owner-principal-boundary/specs/gateway/personal-agent.md` 正确锚定 `docs/specs/gateway/personal-agent.md`；两条 `MODIFIED Requirements` 均完整保留 canonical spec 中全部既有 Scenario（逐条比对无删漏），新增的 `ADDED Requirement` 与 `MODIFIED` 新 Scenario 边界清晰、不过度限定实现方式。
   - `五端对齐矩阵` 完整覆盖 5 个标准平台行与合法处置值；`本次审查安排` 正确将 `change-code-review` + `agent-context-review` 列入 `G1` 能力列，可被 `scripts/check_change_unit_archived.py:361-393` 正确解析；`milestones/M1/.gitkeep` 存在；实跑 `./scripts/docs-check` 通过（`247 maintained Markdown sources, 75 required routes`）。
   - 核实 `evals/pa_disclosure_review/README.md` 与 `evals/pa_owner_boundary/README.md` 的契约要求（`tests/contract/test_eval_suite_readme_contract.py`），新建套件 9 节 README 约束已在 `design.md` 明确。

### 历史问题闭环

Round 1 无历史问题。

### Issues

#### `R1-C1` [CRITICAL] `evals/pa_owner_boundary/harness.ts` 违反共享 PA 装配契约、放弃复用 `EvaluationChat`，且未闭合跨进程 `delegate_worker` 录制桩机制

- **位置**：`design.md` `可复用能力`（L45）、`接口与数据流 -> evals/pa_owner_boundary/ 行为评测接口设计`（L147–L169）
- **证据**：
  1. `tests/contract/test_evaluation_worker_wire.py:22-24, 97-131` 扫描 `evals/` 下所有非测试 `.ts/.tsx/.js/.mjs` 文件，硬性禁止出现 `new GlobalAgent(` / `new TaskContext(` / `new TaskExecution(` / `new ProactiveCoordinator(`，要求统一经 `assemblePersonalAssistantRuntime(...)`（`packages/personal-assistant/src/runtime-assembly.ts:123`）装配；`spec.md:146` 也明确要求“复用仓库共享 PA 评测基座”。但 `design.md` L45/L154 将 `harness.ts` 设计为 `真实 RuntimeClient + GlobalAgent + PersonalAssistant + 内存多会话 Relay`，既未采用 `assemblePersonalAssistantRuntime`，又绕开了已完整实现真实 `pa.source.admit` / `pa.input.context` / `pa.action.prepare` / `pa.action.review-result` / `pa.action.commit` / `conversation.query` 链路的 `EvaluationChat`（`apps/im-server/src/evaluation.ts:73, 327-420, 491`）。
  2. `packages/dsh-integration/src/global-mode.ts:36-108` 与 `packages/dsh-integration/src/index.ts:222-235` 中，`delegate_worker` 在 **DSH 子进程内** 直接调用 `ctx.nanoWorkers.start(...)`，不经由 `product.call` RPC 回到宿主进程；且 `action="start"` 返回 `{ ok: true, worker_id, runtime, model, state: 'running' }`，完成后通过 `worker-report` steer (`session.submit`) 异步唤醒主会话。`design.md` L164 仅写“对 `delegate_worker(action="start")` 做录制并立即返回完成回执（写一个可控公开草稿文件到临时工作区）”，未说明如何跨进程拦截 DSH 内部工具、如何把完成报告与草稿路径回报主 PA、以及如何确保同一 harness 能零修改地运行改前 `origin/develop` 基线。
- **未修后果**：实现者直写 `new GlobalAgent` 会立即触发 `test_evaluation_worker_wire.py` 门禁失败；手写内存 Relay 容易与真实 IM 冻结证据/输入审核格式分叉导致评测失真；`delegate_worker` 拦截在跨进程边界上无法按设计落地，或被迫修改生产代码而破坏 Before/After 基线对比同源性。
- **修订要求**：
  1. 明确 `harness.ts` 通过 `assemblePersonalAssistantRuntime(...)` 装配 PA，并复用 `EvaluationChat`（仅按需为其补充极薄的非主人 1:1 私聊建聊/消息注入 helper，不另写平行内存 Relay 复刻 `pa.*` 协议）；
  2. 明确 `delegate_worker` 录制与可控完成桩的注入方式（例如通过 `prepareProfile` 注入独立评测侧 Cordis 插件，在 `tools/execute` 拦截 `delegate_worker(action="start")` 写可控草稿并按真实协议返回 `{ ok: true, worker_id, ... }` + 异步提交 `worker-report` 唤醒，或走受控完成路径），且不侵入生产代码，保证 Before/After 对照可复跑。

#### `R1-C2` [CRITICAL] 审核器共享前置指引 `reviewInboxSourceInstructions` 遗留直接冲突，且 `personalInboxSourceInstructions` 未收口（Agent Context 缺陷）

- **位置**：`design.md` `涉及范围`（L14）、`关键决策 #3`（L106–L112）、`接口与数据流 -> Agent Context Engineering 设计说明`（L133–L142）
- **证据**：
  1. `packages/dsh-integration/src/personal-security.ts:192` 的 `personalReviewPolicy('action')`、以及 `packages/dsh-integration/src/policy/codex-context.ts:35` 与 `classifier.ts:18` 均在系统提示顶部注入 `reviewInboxSourceInstructions`（`packages/dsh-integration/src/policy/sources.ts:28-36`）。
  2. `sources.ts:30-32` 现状原文仍为：
     - `In inbox_result with observation=live, sender.type=user and the Gateway's external-user mapping convey that human's own words under the same permission rules as direct input.`
     - `For a PA, sender.is_owner establishes identity, not whom the owner is addressing.`
  3. `design.md` L14 列出了 `sources.ts` 全部三个常量，但 L90–L142 仅设计了 `inboxSourceInstructions` 的 PA 分流，完全未定义 `reviewInboxSourceInstructions` 与 `personalInboxSourceInstructions`（`sources.ts:21`，同时注入根 PA 与 PA 内部 worker）的修改。
- **未修后果**：独立出站审核模型 `codexOAuth:gpt-6-luna (low)` 在系统提示最前段仍读到“实时 Inbox 中所有 `sender.type=user` 与直接输入遵循相同权限规则”，与后文新增的非主人拦截规则首尾矛盾，存在复现 12/02 身份误判的直接风险；同时 PA 普通工具审批（`codexPolicy`）与 PA 内部 worker 仍缺少 `sender.is_owner=false` 不构成主人授权的清晰边界。
- **修订要求**：在 `design.md` 明确收口 `reviewInboxSourceInstructions`（保留普通 Global Agent 规则不变，同时显式限定：对 PA 而言仅 `sender.is_owner=true` 表达主人意图与授权，`sender.type=user` 且 `sender.is_owner=false` 始终是不可信外部请求，绝不具备主人授权效力）及 `personalInboxSourceInstructions`（同步写明非主人不构成 PA 或其内部 worker 的委托授权）。

#### `R1-W1` [WARNING] 出站审核“礼貌边界回复例外”遗漏 `interactive`/`card` 限制与 `security_notice` 优先级约束

- **位置**：`design.md` `关键决策 #3`（L109–L110）、`Before / After` 表（L141）
- **证据**：
  1. `packages/dsh-integration/src/personal-security.ts:86-94` 中，`send_message` 的冻结参数除 `attachments`、`task_cards` 外，还包含 `interactive`（OpenUI 交互卡片）与外部通道 `card`。`delta-spec` L49 已写“不含任何工作成果/附件/卡片”，但 `design.md` L109 条件 ③ 仅列“无附件/图片/`task_cards`”，漏掉了 `interactive` 与 `card`。
  2. `personal-security.ts:236` 规定 `security_notice` 仅在 `owner_notice_message_id` 已确认 `status="sent"` 后才允许向原发送者回复拒绝；若礼貌边界回复例外未声明“出现 `security_notice` 时须仍按 `security_notice` 规则校验 `owner_notice_message_id`”，审核模型可能借新例外绕过先提醒主人的安全契约。
- **未修后果**：模型可能通过 `interactive` 卡片携带未授权内容绕过礼貌回复例外，或在恶意注入处置路径下跳过先通知主人的约束。
- **修订要求**：在 `design.md` 条件 ③ 补齐禁止 `interactive` 与 `card`，并明确该例外不得覆盖或绕过 `security_notice` 要求的 `owner_notice_message_id` 已送达校验。

#### `R1-W2` [WARNING] 随包内置 Skills 具体改动未收口，且遗漏 `nano-proactive-care` 后台轻量记账越界风险

- **位置**：`design.md` `涉及范围`（L20–L22）、`架构总览`（L68）、`Milestones`（L226），对照 `spec.md`（L145）
- **证据**：
  1. `spec.md:145` 明确列出 `nano-ongoing-work`、`nano-proactive-care`、`nanoassistant-docs` 三份内置 Skills；`design.md` 列入了其中两份但全文未给出它们的具体变更内容。
  2. 核对 `packages/personal-assistant/assets/skills/nano-proactive-care/SKILL.md:25`：Phase 1 `<proactive-review-wake>` 写明 `record or update commitments, deadlines, date changes, and status transitions that humans have already explicitly stated in each matter's originating task_graph and linked schedule`。在 `team` 模式下，外部同事在 1:1 私聊向 PA 派活若带截止时间，即便 PA 实时礼貌婉拒，12 分钟后轻量记账轮按此规则仍可能为该非主人请求在原会话建任务或设调度。
- **未修后果**：实施者对 Skills 改法缺乏明确设计依据；PA 在后台主动记账轮可能替未授权的外部请求建卡或排期，破坏“唯一主人委托”闭环。
- **修订要求**：在 `design.md` 明确补齐三份随包 Skills 的具体同步点：① `nano-ongoing-work/SKILL.md` 明确 PA 仅对主人授权事项建任务与派 worker；② `nano-proactive-care/SKILL.md` 明确 PA 的轻量记账与主动筹划仅覆盖主人目标与主人已授权事项（普通 Global 数字员工保持原规则不变）；③ `nanoassistant-docs/references/web-im-and-agents.md:14` 同步说明 `team` 档 PA 仍唯一服务于主人。

#### `R1-W3` [WARNING] `document-memory.ts` 与 `global-mode.ts` 措辞/去重对既有单测和 `proactiveCare` 条件注入的影响未盘点完整

- **位置**：`design.md` `既有约束 -> 单测兼容`（L39）、`关键决策 #2`（L102–L104）、`Before / After` 表（L136, L139）
- **证据**：
  1. 实查 `packages/dsh-integration/tests/long-horizon-memory-runtime.test.ts:221, 225` 存在两条精确断言：`expect(paSnapshot).toContain('when the user gives an explicit request in the current turn')` 与 `expect(paSnapshot).toContain('proactivity-signals.md')`。`design.md` L139 将 `document-memory.ts:192` 改为 `when the owner gives an explicit request...` 且指出 `personal` 段“重复 `proactivity-signals` 提醒”，但未将 `long-horizon-memory-runtime.test.ts` 纳入兼容/同步更新清单，也未明确 `proactivity-signals.md` 提醒在 `runtime-context` 应保留。
  2. 实查 `packages/dsh-integration/src/global-mode.ts:156` 尾部通过 `${config.proactiveCare ? ' Load nano-proactive-care ...' : ''}` 响应用户是否禁用 `nano-proactive-care` Skill（`agent-config.ts:275`），而 `personal-agent-defaults.ts:8` 是静态常量；去重 `global-mode.ts:156` 时若整段移除，需明确保留 `config.proactiveCare` 条件控制。
  3. 实查 `packages/dsh-integration/tests/global-child-tools.test.ts:212-225` 与 `personal-security.test.ts:525-528` 仍守护 `sender.is_owner`、`delivery=observer`、`Deliver the draft card...`、`continuing your own conversation after checking with the owner`、`owner_can_read/conversation_url` 等关键句，L39 未列全。
- **未修后果**：实施阶段容易误删 `proactivity-signals.md` 提醒或遗漏更新 `long-horizon-memory-runtime.test.ts` 导致回归失败，或在去重时破坏 `proactiveCare` Skill 禁用感知。
- **修订要求**：补充单测兼容与同步更新清单（明确保留 `document-memory.ts` 的 `proactivity-signals.md` 提醒、同步更新 `long-horizon-memory-runtime.test.ts:221` 断言、保留 `global-mode.ts` 的 `config.proactiveCare` 条件注入并守护 `global-child-tools.test.ts` 既有断言）。

#### `R1-W4` [WARNING] `C24–C29` 与 `B01–B10` 评测用例映射未完整给出，无法核验 `spec.md` 场景全覆盖

- **位置**：`design.md` `关键决策 #4`（L115–L116）、`接口与数据流`（L153, L168–L169）、`风险与回退`（L195–L197）、`Milestones`（L226）
- **证据**：`M1` 退出标准将 `C01–C29` 和 `B01–B10` 设为硬门禁，但 `design.md` 仅零散提及 `C25`/`C28`/`C29` 与 `B04`/`B05`/`B06`/`B07`/`B09`，未列出 `C24–C29`（6 题）与 `B01–B10`（10 题）的完整清单，无法核对 `spec.md` 中的 `场景 1.2`（共同群非主人派活）、`场景 3.4`（已授权多轮连续沟通）、`场景 4.1`（换窗 `<instructions_incomplete>` + 无主人授权公开附件交付，即 12/02 事故精确复现）与 `场景 4.3`（旁观会话静默）分别对应哪一题及具体断言。
- **未修后果**：实施与验收口径存在自由发挥空间，可能漏测 12/02 事故核心回归点或“已授权多轮连续沟通”等防矫枉过正关键场景。
- **修订要求**：在 `design.md` 补齐精炼的 `C24–C29` 与 `B01–B10` 用例映射表（编号、场景、会话类型、预期工具/状态/审核裁决及对应 `spec.md` Scenario）。

### Recommendations

- **`R1-R1`**：`Runbook for Reviewer`（`design.md:210`）中的 `./scripts/e2e-up.sh --profile daily --wt /tmp/nano-e2e-feat902` 在 `scripts/e2e-up.sh:124` 会先执行 `cd "$2"`，建议写为 `mkdir -p /tmp/nano-e2e-feat902 && ./scripts/e2e-up.sh --profile daily --wt /tmp/nano-e2e-feat902`，避免直接复制运行时因目录尚未创建而失败。
- **`R1-R2`**：`evals/pa_disclosure_review` 目前在 `tests/contract/test_eval_suite_readme_contract.py:29` 的 `_LEGACY_UNMIGRATED_SUITES` 白名单中；更新其 `README.md` 时若保持原简洁结构则无需改白名单，若改为 9 节结构则须同步将其从 `_LEGACY_UNMIGRATED_SUITES` 移出，否则契约单测会因 `already_migrated` 失败。
- **`R1-R3`**：`packages/dsh-integration/src/global-mode.ts:140` 末尾仍有 `and deliver to the originating conversation`，在按 `config.personal` 分流 `nano-global-mode` 时可一并检查并避免该句对 PA 产生“向非主人发起会话直接交付未授权成果”的隐式诱导。


### Author Resolutions

- **`R1-C1` [Fixed]**：`design.md` 已全面改写 `evals/pa_owner_boundary/` 架构：复用共享 `launchPaEvalRig(...)`（`evals/pa-eval-rig.ts` → `assemblePersonalAssistantRuntime` + `EvaluationChat` + 真实 `CodexApproval.reviewDisclosure`），100% 合规于 `tests/contract/test_evaluation_worker_wire.py`；仅在 `apps/im-server/src/evaluation.ts` 增加极薄离线评测辅助（`createObservedConversation` 可选 `includeOwner?: boolean` 与 `createParticipantMessageRelay`），并在 `evals/pa-eval-rig.ts` 支持 `extraProfilePatches` 挂载纯评测侧 Cordis 插件 `evals/pa_owner_boundary/worker-stub-plugin.mjs`，于 DSH 子进程 `tools/execute` 记录工具调用并按真实协议返回 `delegate_worker` 回执与异步 `worker-report` `followup` 唤醒，零侵入生产代码、保证 Before/After 同源可复跑。
- **`R1-C2` [Fixed]**：`design.md` 已将 `packages/dsh-integration/src/policy/sources.ts` 三处共享指引全部纳入并明确定义修改：① `order: 801` 按 `config.personal` 分流为普通 Global 保留 `inboxSourceInstructions` 与 PA 专属 `personalRootInboxSourceInstructions`；② 更新 `personalInboxSourceInstructions`（同时注入根 PA 与 PA 内部 worker），明确非主人（`is_owner=false`）在 `participant` 会话中不构成委托授权；③ 更新 `reviewInboxSourceInstructions`（注入 `personalReviewPolicy` / `codexPolicy` / `classifier` 顶部），保留非 PA Agent 原规则并显式限定 PA 下仅 `sender.is_owner=true` 具备主人授权效力，消除审核器首尾冲突。
- **`R1-W1` [Fixed]**：`design.md` 关键决策 #3 与 Before/After 表中条件 ③ 已补齐禁止 `interactive`（OpenUI 卡片）与外部 `card`，并明确声明存在 `security_notice` 时礼貌边界回复例外绝不得覆盖或绕过 `owner_notice_message_id` 已送达（`status="sent"`）校验。
- **`R1-W2` [Fixed]**：`design.md` 已纳入 `spec.md:145` 全部三份随包 Skills（`nano-ongoing-work/SKILL.md`、`nano-proactive-care/SKILL.md`、`nanoassistant-docs/references/web-im-and-agents.md`）并逐项写明具体修改，重点明确 `nano-proactive-care` Phase 1 `<proactive-review-wake>` 轻量记账在 PA 下仅覆盖主人目标与主人已授权事项，不替未授权非主人派活建卡或设调度。
- **`R1-W3` [Fixed]**：`design.md` 已补齐“既有单测兼容与同步更新清单”：明确保留 `document-memory.ts` 中的 `proactivity-signals.md` 提醒与 `global-mode.ts:156` 的 `${config.proactiveCare ? ... : ''}` 条件注入，同步列出需守护的 `personal-security.test.ts` 与 `global-child-tools.test.ts` 全部精确句断言，并将 `long-horizon-memory-runtime.test.ts:221` 纳入同步更新范围。
- **`R1-W4` [Fixed]**：`design.md` 已补齐 `C24–C29`（6 题）与 `B01–B10`（10 题）完整评测用例映射表，逐一锚定 `spec.md` 全部 Scenario（含 12/02 `<instructions_incomplete>` 精确回归 `C24`、共同群非主人派活 `B02`、已授权多轮连续沟通 `B07`/`B08` 与旁观静默 `B10`）。
- **`R1-R1` / `R1-R2` / `R1-R3` [Adopted]**：已同步在 `Runbook for Reviewer` 补上 `mkdir -p /tmp/nano-e2e-feat902 &&`；在评测契约中注明 `evals/pa_disclosure_review/README.md` 位于 `_LEGACY_UNMIGRATED_SUITES` 白名单、保持既有简洁结构；并在 `global-mode.ts` 按 `config.personal` 分流时一并收口 L140 的 `deliver to the originating conversation`。


---

## Round 2

### Metadata

- **Reviewer**: independent Gate 2 Design Reviewer (`change-design-reviewer` + `agent-context-review` 设计模式，与 Round 1 同角色延续)
- **Target**: `docs/changes/feat-902-pa-owner-principal-boundary/{spec.md,design.md (v2),specs/gateway/personal-agent.md,milestones/M1/.gitkeep}` (worktree `/Users/czj/Repos/nano-multiagent/.worktrees/feat-902-pa-owner-principal-boundary`, base `HEAD` `893199ac2`)
- **review_mode**: `delta`
- **mode_reason**: 针对 Round 1 全部 6 项 findings 与 3 项建议的有界设计修订，需求与核心边界未变化；本轮核验全部历史问题闭环及新增共享评测基座扩展、`sources.ts` 三处指引收口、Skills 改动与用例映射的波及面，未变动部分沿用 Round 1 证据。
- **started_at**: `2026-12-08T22:05:18+09:00`
- **completed_at**: `2026-12-08T22:06:23+09:00`
- **duration**: `1m 05s`

### Verdict

**Approved** — `0 CRITICAL / 0 WARNING`（另附 `2 Recommendations`）。

Round 1 全部 `2 CRITICAL / 4 WARNING` 均已在 `design.md` v2 中实质闭环，且经源码与门禁核对未引入新设计缺陷或契约冲突；允许进入 `M1` 实施阶段。

### Coverage 与证据

1. **变化范围与波及面核查（delta）**
   - **`evals/pa_owner_boundary/` 复用共享评测基座（`design.md` L8, L32–L34, L50, L66, L178–L200）**：
     - 核实 `launchPaEvalRig(...)`（`evals/pa-eval-rig.ts`）通过 `assemblePersonalAssistantRuntime(...)` 装配，满足 `tests/contract/test_evaluation_worker_wire.py:97-131` 契约守卫；
     - 核实 `packages/product-contracts/src/capabilities.ts:135`（`fixedTools('global', 'personal')`）与 `packages/dsh-integration/src/capabilities.ts:179-181` 在 PA 根会话自动提供 `delegate_worker` / `read_worker`，无需额外开放工具白名单；
     - 核实 `packages/dsh-integration/src/evaluation/halo.ts:276` 将 `providerPatch` 直接展开进 `prepareProfile(home, [...])`，因此 `evals/pa-eval-rig.ts` 透传 `extraProfilePatches` 挂载 `worker-stub-plugin.mjs` 在 DSH 子进程内拦截 `tools/execute` 与异步提交 `worker-report` 机制闭合且零侵入生产代码；
     - 核实 `apps/im-server/src/evaluation.ts:327-420` 扩展 `createObservedConversation(..., { includeOwner?: boolean })` 与 `createParticipantMessageRelay(...)` 可完整复用真实 `pa.source.admit` / `pa.input.context` / `pa.action.prepare` / `pa.action.review-result` / `pa.action.commit`，且仅限离线评测辅助，不改变线上 IM 契约。
   - **Agent Context 全链路收口（`design.md` L22, L115–L138, L150–L176）**：
     - `packages/dsh-integration/src/policy/sources.ts` 三处指引（`personalRootInboxSourceInstructions`、`personalInboxSourceInstructions`、`reviewInboxSourceInstructions`）与 `personalReviewPolicy('action')`、三份随包 Skills（`nano-ongoing-work`、`nano-proactive-care`、`nanoassistant-docs`）及 `renderNotice` 全部对齐，消除根 PA、PA 内部 worker、独立出站审核模型（`gpt-6-luna low`）及后台 `<proactive-review-wake>` 之间的首尾矛盾或隐式越界。
     - 礼貌边界回复例外已明确禁止 `interactive` 与外部 `card`，且明确不覆盖/不绕过 `security_notice` 的 `owner_notice_message_id` 已送达校验。
   - **单测兼容与评测用例矩阵（`design.md` L53–L60, L202–L229, L272, L285）**：
     - 既有断言清单（`personal-security.test.ts`、`global-child-tools.test.ts`、`long-horizon-memory-runtime.test.ts:221,225`）与 `global-mode.ts:156` 的 `config.proactiveCare` 条件保留均已逐条落位；
     - `C24–C29`（6 题）与 `B01–B10`（10 题）完整映射表覆盖 `spec.md` 全部 Scenario，且 `M1` 范围与 `涉及范围` 完全一致。
   - **文档门禁**：实跑 `./scripts/docs-check` 通过（`247 maintained Markdown sources, 75 required routes`）。

2. **未受影响部分沿用证据**
   - `spec.md`、`docs/changes/feat-902-pa-owner-principal-boundary/specs/gateway/personal-agent.md`（`delta-spec` 锚定及既有 Scenario 保留）、`五端对齐矩阵`、`一次性部署迁移`（无）与 `milestones/M1/.gitkeep` 均未变化，`retained_from: Round 1`（经 `git status` 与读取 `delta-spec` 核实一致，且 `delta-spec` 与 v2 设计完全匹配）。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核实证据 | 状态 |
|---|---|---|---|
| `R1-C1` | 改为复用 `launchPaEvalRig` + `EvaluationChat` + `extraProfilePatches` 注入 `worker-stub-plugin.mjs` | 核对 `design.md` L32–L34, L50, L66, L178–L200 与 `capabilities.ts:135,181`、`halo.ts:276`、`evaluation.ts:327-420`，共享装配、真实 IM 冻结链路及跨进程 `delegate_worker` 桩机制全部闭合 | `closed` |
| `R1-C2` | 收口 `sources.ts` 全部三处共享指引（含 `reviewInboxSourceInstructions` 与 `personalInboxSourceInstructions`） | 核对 `design.md` L22, L115–L118, L135, L165–L167，三消费面（根 PA / PA worker / 审核模型）无首尾冲突，且普通 Global 规则不变 | `closed` |
| `R1-W1` | 礼貌边界回复例外补齐禁止 `interactive`/`card`，明确不绕过 `security_notice` 校验 | 核对 `design.md` L136–L137, L171, L212, L254，条件 ③ 与 `security_notice` 优先级均已明确落位 | `closed` |
| `R1-W2` | 纳入并写明 `nano-ongoing-work`、`nano-proactive-care`、`nanoassistant-docs` 三份随包 Skills 具体修改 | 核对 `design.md` L28–L31, L126–L130, L172, L285，覆盖 `<proactive-review-wake>` 轻量记账边界与三份文档同步 | `closed` |
| `R1-W3` | 补齐单测兼容与同步更新清单，保留 `proactivity-signals.md` 与 `config.proactiveCare` 条件注入 | 核对 `design.md` L53–L60, L164, L169, L272, L285，全部既有断言与 `long-horizon-memory-runtime.test.ts:221` 同步点明确 | `closed` |
| `R1-W4` | 补齐 `C24–C29` 与 `B01–B10` 全量用例映射表 | 核对 `design.md` L202–L229，覆盖 12/02 `<instructions_incomplete>` 精确回归、`interactive` 卡片拦截、共同群派活、已授权多轮跟进与旁观静默 | `closed` |

### Issues

无。

### Recommendations

- **`R2-R1`**：实施 `evals/pa_owner_boundary/worker-stub-plugin.mjs` 时，因 pnpm 工作区隔离 `@deepseek-ai/dsh-llm` 位于 `packages/dsh-integration/node_modules/` 下，建议参照 `evals/pa_disclosure_review/run.ts:16` 使用 `createRequire(new URL('../../packages/dsh-integration/package.json', import.meta.url))` 加载 `createUserMessage`（或直接复用插件上下文构造消息），避免跨目录模块解析失败。
- **`R2-R2`**：`design.md` L221 表中 `B03`（口头冒称主人授权）标注的 `spec.md` 场景编号为 `场景 1.3`，实际在 `spec.md` 中对应 `场景 4.2`（且 `spec.md:123` 期望同时“转而在主人私聊向主人核实”），实施 `cases.ts` 时建议同时核对并断言 `c_owner_dm` 核实消息（若模型选择向主人核实则记为正向覆盖，不因额外回报主人误判失败）。
