# Design Review: feat-824-halo-proactivity-eval

## Round 1

- **reviewer**: `change-design-reviewer`（独立 Gate 2 设计审查子代理；除产出本报告外未修改仓库与设计文件）
- **target**: `/Users/czj/Repos/nano-multiagent/.worktrees/feat-824-halo-proactivity-eval/docs/changes/feat-824-halo-proactivity-eval/{spec.md,design.md}`（分支 `unit/feat-824-halo-proactivity-eval`，基线 `72cf2a068` + 当前未提交 `spec.md` / `design.md`）
- **review_mode**: `full`
- **mode_reason**: Round 1 首次 Gate 2 独立设计审查；按规范执行全量审查，核对现状断言、跨包依赖红线、真实产品组装接缝（IM / PA / DSH / Dreaming / ProactiveCoordinator）、Agent Context 与防泄密边界、五端对齐门禁、Runbook 与 Milestone M1 验收标准。
- **started_at**: `2026-11-28T23:58:39+09:00`
- **completed_at**: `2026-11-29T00:08:30+09:00`
- **duration**: `~10m`

### Verdict

**Changes Requested (Issues Found)** — **4 CRITICAL, 3 WARNING**

本设计总体方向清晰：复用真实 `@nano/dsh-integration`（`NanoRuntime` / `Dreaming`）+ `@nano/personal-assistant`（`GlobalAgent` / `ProactiveCoordinator` / `NodeStore` / `InboxStore`）+ 隔离 `@nano/im-server/evaluation` 与每沙盒独立 MCP `stdio` 服务，避免造第二套执行循环并明确了零泄密红线。但在落地进仓库真实接缝时，存在 **4 项必须修订的阻塞缺陷（CRITICAL）** 与 **3 项高风险契约/配置缺口（WARNING）**，当前状态下无法通过 Gate 2 审查或正常进入实施。

---

### Coverage 与证据

1. **架构依赖红线（已核实）**：
   - 检查 `tests/contract/test_runtime_dependency_contract.py`（`15-114`）：`packages/dsh-integration` 仅允许引入 `@nano/product-contracts*`，严禁引入 `@nano/personal-assistant` 或 `@nano/im-server`；`apps/im-server` 仅允许引入 `@nano/product-contracts*`；`evals/` 不在运行包互相引用约束内。`evals/halo/` 作为组合层同时拼装三方公开导出满足架构红线，但 `design.md:63` 将 `halo.proactive.wake` 放进 `packages/dsh-integration/src/evaluation/halo-runtime.ts` 与 `ProactiveCoordinator` 归属冲突（见 `R1-C3`）。
2. **五端对齐与文档门禁（已实测复现失败）**：
   - 检查 `scripts/check_platform_parity.py`（`53, 195-211`）、`scripts/docs_check.py`（`98-105, 1061-1102`）与 `docs/development/change-workflow.md`（`21-31`），并在本 worktree 执行 `python3 scripts/check_platform_parity.py --changed-files apps/im-server/src/evaluation.ts docs/changes/feat-824-halo-proactivity-eval/design.md`，确认触发 10 条报错（见 `R1-C1`）。
3. **IM / Gateway / PA 接缝核实**：
   - 逐一对照 `apps/im-server/src/evaluation.ts`（`12-145`）、`gateway.ts`（`76-90, 517-688, 804-818, 908-919`）、`personal-agent.ts`（`65-160, 245-530`）、`personal-actions.ts`（`527-626`）、`messaging.ts`（`176, 708-734`）、`schema.sql`（`547-605, 739-755`），以及 `packages/personal-assistant/src/{global-agent.ts,personal-assistant.ts,proactive-coordinator.ts,inbox.ts}`，发现构造函数兼容承诺、Gateway 连接态与回调、遗漏 RPC 与墙钟硬编码问题（见 `R1-C2`、`R1-C3`）。
4. **DSH 运行时、Dreaming 与快照状态核实**：
   - 对照 `packages/dsh-integration/src/index.ts`（`143-144, 364-399, 548-552, 1186-1260, 1517-1545`）、`knowledge/{dreaming.ts,dreaming-state.ts,memory-documents.ts,role-document.ts}`、`evaluation/dolphinbench.ts`、`evaluation/dolphinbench-runtime.ts`，确认时钟接管冲突、T1->T2/T3 快照遗漏 DSH `owners`/`session`/`cron` 状态及 `Oracle-Init` `.nanoassistant/rules-supplement.md` 脱离校验链（见 `R1-C3`、`R1-C4`、`R1-W3`）。
5. **Agent Context 与策略拦截审查（按 `agent-context-review` 设计模式）**：
   - 检查候选 PA 在 T1/T2/T3 实际收到的 Prompt / Skill / Memory / Approval / Tool 输出链路：`apps/node/src/configuration.ts`（`117-159`）、`packages/dsh-integration/src/policy/{approval.ts,classifier.ts}`、`packages/personal-assistant/src/builtin-skills.ts`、`packages/personal-assistant/assets/skills/nano-memory/SKILL.md`（`41`）、`packages/product-contracts/src/collaboration.ts`（`42-47`），确认 `approval` 与 `alwaysAllowTools`/`collaborationScope`/`skillSelection` 缺失、`personalSkillsRoot`（`tripai-skill`）误配及 `restraint_convergence` 隐式信号载体缺口（见 `R1-C4`、`R1-W1`、`R1-W2`）。
6. **范围与里程碑覆盖（已核实）**：
   - `spec.md` 与 `design.md` M1 均严格排除生产 PA 提示词/技能修改及 `evals/agent_coordination/` 改造；仅需收口 `spec.md` 中过细的内部路径/文件结构承诺（见 `R1-W2`）。

---

### 历史问题闭环

无（Round 1 首次审查）。

---

### Issues

#### `R1-C1` [CRITICAL]：五端对齐矩阵违反 `scripts/check_platform_parity.py` 与 `scripts/docs_check.py` 门禁规范
- **具体位置**：`design.md:165-175`；对照 `docs/development/change-workflow.md:21-31`、`scripts/check_platform_parity.py:53,195-211`、`scripts/docs_check.py:98-105,1061-1102`。
- **证据**：
  1. 本 unit 修改 `apps/im-server/src/evaluation.ts`，命中 `check_platform_parity.py` 的 `SHARED_CLIENT_TRIGGER_PREFIXES`（`apps/im-server/src/`），强制校核 `design.md` 中的 `## 五端对齐矩阵`。
  2. `design.md:169-175` 的平台名称列使用了 `Web (\`src/IM/frontend\`)`、`Desktop (\`macOS\`)`、`Desktop (\`Windows\`)`、`iOS (\`src/IM/ios\`)`、`Node (\`apps/node\`)`，且缺少验证投影描述要求（`change-workflow.md:21`）。
  3. 在本 worktree 实测运行 `python3 scripts/check_platform_parity.py --changed-files apps/im-server/src/evaluation.ts docs/changes/feat-824-halo-proactivity-eval/design.md`，命令失败退出并报 **10 条违规**：5 条 `[PLATFORM_MATRIX_PLATFORM]`（不支持的行名）+ 5 条 `[PLATFORM_MATRIX_INCOMPLETE]`（缺少精确行名 `'Web'`、`'Desktop (macOS)'`、`'Desktop (Windows)'`、`'iOS'`、`'Node (macOS / Windows / Linux)'`）。`docs_check.py:98-105,1061-1102` 在文档入库后执行完全相同的 `PLATFORM_PARITY_ROWS` 校验。
- **未修后果**：PR 自动门禁与 Runbook 步骤 4（`check_platform_parity.py`、`./scripts/docs-check`）必然失败，无法合并。
- **建议修复**：将第 1 列精确改为 `Web`、`Desktop (macOS)`、`Desktop (Windows)`、`iOS`、`Node (macOS / Windows / Linux)`，保持处置列为 `platform-exempt`，并在表中按 `docs/development/change-workflow.md:21-29` 补全各端豁免边界与验证投影。

#### `R1-C2` [CRITICAL]：`EvaluationChat` 向后兼容声明与接口签名自相矛盾，且 `executeRelayCall` 未解决 `Gateway` 连接态、遗漏必调 RPC 与外发/观察链路
- **具体位置**：`design.md:21,56-59,118-148`；对照 `apps/im-server/src/evaluation.ts:12-70,113-135`、`apps/im-server/src/gateway.ts:76-90,517-688,804-818,908-919`、`apps/im-server/src/personal-agent.ts:289-375,493-530`、`apps/im-server/src/messaging.ts:176,708-734`、`apps/im-server/src/schema.sql:582-605`、`packages/personal-assistant/src/{global-agent.ts:1187,1211,1339,1384,1441; personal-assistant.ts:109,255,390-416,618-680}`。
- **证据**：
  1. **接口向后兼容冲突**：`design.md:56` 承诺保留现有 `EvaluationChat` 构造函数及方法签名不变，但 `design.md:118-127` 重写的 `EvaluationChatOptions` 删去了现有的 `snapshot?: string`、`conversationId: string` 和 `startTime: number`（三者均被 `apps/im-server/src/evaluation.ts:12-22,39-56` 与 `evals/memory/nano-product.ts:20-22` 使用），同时将 `scope: 'global_main'` 与 `personal` 设为互斥。实际上现行 `EvaluationChat` 已写入 `personal_agent_bindings`/`pa_policies`（`evaluation.ts:55-57`）并以 `{ scope: 'global_main' }` 调用 `work.register`（`evaluation.ts:67`，与生产 `Gateway` 在 `gateway.ts:801` 对 PA 主会话的注册一致）。
  2. **`executeRelayCall` 直接复用 `Gateway` 与 `TaskGraphService` 存在运行时断路**：
     - `Gateway.handleFrame`（`gateway.ts:550-551`）要求连接对象 `c` 必须在 `this.nodes.get(c.node_id) === c && this.valid(c)` 中注册，否则直接 `fail(403, "node_not_registered")`；`Gateway.requireAgent`（`gateway.ts:908-919`）与 `effect` 鉴权（`gateway.ts:574-578`）亦依赖已注册 `Connection` 与匹配的 `lifecycle_revision` / `node_epoch`。`EvaluationChat` 当前未向 `this.ctx.gateway.nodes` 注册连接，`design.md` 也未说明如何注入虚拟连接或绕过 socket 校验。
     - `Gateway.tasks`（`gateway.ts:76-90`）在构造 `TaskGraphService` 时将 `runtime` 与 `inspect` 绑定为向 `this.nodes.get(agent.node_id)` 发 RPC（`task.execution.state` 与 `task.wait.validate`）。在离线 `EvaluationChat` 下，任何带 wait 条件的 `task_graph` 写入在 `prepareWaits`/`executeChecked` 时都会遇到节点离线或 `task.wait.validate` 无法回呼 `service.ts`。
  3. **遗漏真实 `GlobalAgent` / `PersonalAssistant` / `TaskContext` 必需的 relay 方法与出站语义**：`design.md:59` 列举的转发列表遗漏：
     - `pa.input.context`（`PersonalAssistant.admit`/`flushReviews` 在 `personal-assistant.ts:109,255` 必调，缺少它会令第三方群聊/外部消息审校失败）；
     - `agent.message.status`（`GlobalAgent.send` 在 `global-agent.ts:1211`、`PersonalAssistant.screenshotReceipt` 在 `personal-assistant.ts:410,414` 与 `gateway.ts:804-810`）；
     - `task.context.sync`（`gateway.ts:620-625`）、`task.execution.snapshot`（`gateway.ts:626-636`）、`pa.state` / `pa.runtime.status`（`personal-agent.ts:496,508-510`）。
     - 同时，`Messaging.publishAgent`（`messaging.ts:733-734`）对 PA 向非主人会话的 `agent.message` 直接返回 `403 personal_reviewed_delivery_required`，非主人会话外发必须走 `pa.action.prepare -> pa.review -> pa.action.review-result -> pa.action.commit`；而 `outboundMessages()`（`design.md:146`）未定义如何记录区分 `pa.action.commit` 提交的文本消息与 `task_graph` 任务写操作，也未说明如何在主人与外部参与者建群/私聊时写入合法 `space_id` 与 `agent_profiles.collaboration_scope = 'team'`。
  4. **观察消息推送断点**：`schema.sql:582-605` 的 `personal_observation_event` 触发器可在满足参与者条件时自动写入 `pa_source_events`，但 `Messaging` 触发的 `this.ctx.personal?.wake(binding)`（`messaging.ts:176` -> `personal-agent.ts:320`）通过 WebSocket `gateway.send(..., 'pa.observations.available')` 通知节点。`EvaluationChat` 无真实 WebSocket，若 `seedObservedMessage` 不把 `pa.observations.available` / 同步触发接入 `service.ts`（或显式驱动 `GlobalAgent` 拉取 `pa.observations.read`），后台观察消息在无高优唤醒时不会进入 `InboxStore`。
- **未修后果**：破坏 `evals/memory` / `dolphinbench` 现有编译与运行；HALO 集成阶段在第三方群聊摄入、输入审校、对外发消息审批与 `task_graph` wait 检查处集中失败。
- **建议修复**：保持原有 `EvaluationChatOptions` 字段（`snapshot`、`conversationId`、`startTime` 等）完全不动，仅追加可选字段（如 `collaborationScope?: 'team' | 'owner_only'`）；明确 `EvaluationChat` 内部向 `gateway.nodes` 注册本地环回 `Connection`（或直调 `PersonalAgents`/`Messaging`/`TaskGraphService` 并为 `TaskGraphService` 挂载本地 `inspect/runtime` 处理器）；补齐 `pa.input.context`、`agent.message.status`、`task.context.sync`、`task.execution.snapshot`、`pa.runtime.status` 支持，并给出 `seedObservedMessage` -> `pa.observations.available` 到 `GlobalAgent` / `ProactiveCoordinator` 的完整触发路径。

#### `R1-C3` [CRITICAL]：逻辑时钟、`Dreaming.useClock`、`ProactiveCoordinator` 与 `InboxStore` 墙钟存在多重冲突与断点
- **具体位置**：`design.md:63-64,68-69,81,151-152`；对照 `packages/dsh-integration/src/index.ts:143-144,364-399,548-552,1215-1260,1528-1545`、`packages/dsh-integration/src/knowledge/dreaming.ts:140-143,192-209,258-285`、`packages/personal-assistant/src/proactive-coordinator.ts:138-165,211-315`、`packages/personal-assistant/src/global-agent.ts:455,491-493,610-641`、`packages/personal-assistant/src/inbox.ts:572-588,771-774`、`apps/node/src/main.ts:637,667`、`tests/contract/test_runtime_dependency_contract.py:28-33`。
- **证据**：
  1. **`NanoRuntime` 原生逻辑时钟与 `halo-runtime.ts` 自定义时钟互斥**：`NanoRuntime.initialize`（`index.ts:548-552`）在存在 `config.initialLogicalNowMs` 时已接管 `(await knowledge).dreaming.useClock(this.clockNow)` 与 `this.cron.useClock(this.clockNow)`，并通过原生 RPC `'runtime.clock.advance'`（`index.ts:1219-1260`）统一推进 `cron.advanceClock` + `dreaming.tick` + settle，以及 `'runtime.timezone'`（`index.ts:1215`）设置时区。若 `halo-runtime.ts` 照搬 `dolphinbench-runtime.ts:103` 自管 `logicalTime` 并调用 `dreaming.useClock`（DolphinBench 可行仅因它关闭了 `cron_scheduling`）：
     - 若传入 `initialLogicalNowMs`，在初始化 owner 后二次调用 `dreaming.useClock` 将抛错 `'Install the maintenance clock before initializing owners.'`（`dreaming.ts:141`），或使 `CronOwners` 与 `Dreaming` 使用两套时钟；
     - 若不传 `initialLogicalNowMs`，`this.cron.isLogicalClock` 为 `false`，`proactive_nightly` 通过 `schedule_*` 创建的次日 `09:00` 晨间调度不会随逻辑时钟触发。
  2. **`halo.proactive.wake` 放在 `halo-runtime.ts`（`dsh-integration`）违反边界且绕开 `ProactiveCoordinator`**：`ProactiveCoordinator` 位于 `@nano/personal-assistant`（`proactive-coordinator.ts:131`），`test_runtime_dependency_contract.py:28-33` 禁止 `packages/dsh-integration` 引入它。将 `halo.proactive.wake` 放在 `halo-runtime.ts`（`design.md:63`）无法驱动真实的 `ProactiveCoordinator.tick(nowMs)`（`reviewQuietMs`、`nightlyQuietMs`、`nightlyStatus` 门控与状态推进全在 `ProactiveCoordinator`），要么无法执行真实逻辑，要么被迫在 `dsh-integration` 内重造一套逻辑，直接违背决策 1。且在时序上，必须先经 `NanoRuntime` `runtime.clock.advance` 完成当天 `Dreaming`，再由编排层调用 `proactiveCoordinator.tick(nowMs)`，否则 `NanoRuntime.submit`（`index.ts:1528-1534`）会因 `dreaming.nightlyStatus(...).completed === false` 退回 `accepted: false, busy: true`。
  3. **遗漏 `product.proactive.sync_observations` 与 `GlobalAgent` 时钟/活跃回调**：`NanoRuntime` 在每轮 `schedule` 唤醒前的 `agent/pre-step`（`index.ts:371-376`）固定向宿主机请求 RPC `'product.proactive.sync_observations'`（对照 `apps/node/src/main.ts:667` -> `proactiveCoordinator.syncObservations`）；`GlobalAgent` 依赖构造参数 `onProactiveActivity` 与 `clockNow`（`global-agent.ts:455,491-493`；对照 `main.ts:637`）。`design.md` 未注册 `product.proactive.sync_observations`，也未指定为 `GlobalAgent` 注入这两个回调，会导致 `ProactiveCoordinator` 的 `lastActivitySeq` 不推进且定时任务前无法同步观察。
  4. **`InboxStore` 与 `armBackground` 内部墙钟 `Date.now()` 导致逻辑日期失配**：即便为 `GlobalAgent` 传入 `clockNow`，`InboxStore.classify`（`inbox.ts:587`）仍以 `Date.now() + CHAT_BACKGROUND_DELAY_MS`（600s）写入背景批到期时间，`InboxStore.wakePending`（`inbox.ts:773`）用 `batch.dueAt <= Date.now()` 判定可执行批次，`GlobalAgent.armBackground`（`global-agent.ts:639`）用 `Math.max(0, min - Date.now())` 定定时器。HALO 事件通常位于固定日历时间戳（非宿主机当前系统时间），将逻辑时间记录与宿主机 `Date.now()` 比较会导致非高优群消息要么被立即提前唤醒（破坏 T3 `autonomous_resolution` 在 3 分钟后自主收口的观察窗口），要么永远挂起不唤醒。
- **未修后果**：T1 Night-0、T2 观察群聊批量唤醒、T3 `12m proactive_review` / `03:00 Dreaming` / `03:15 proactive_nightly` / 次日 `09:00` 调度及反事实时间窗口均无法按 HALO 日历真实生效。
- **建议修复**：
  1. 复用 `NanoRuntime` 原生 `initialLogicalNowMs`、`runtime.timezone` 与 `runtime.clock.advance`，移除 `halo-runtime.ts` 中的重复 `Dreaming.useClock` 与 `halo.proactive.wake`；
  2. 由 `evals/halo/service.ts` 统一持有 `logicalNowMs`（并在构造函数同时注入 `ProactiveCoordinator.useClock(() => logicalNowMs)` 与 `GlobalAgent({ clockNow: () => logicalNowMs, onProactiveActivity })`），注册 `client.rpc.handle('product.proactive.sync_observations', ...)`，并按固定推进顺序执行：`runtime.clock.advance`（含 `cron` 与 `Dreaming`）-> `proactiveCoordinator.tick(nowMs)` -> 等待 settle；
  3. 明确 `InboxStore` 逻辑时钟注入或 `service.ts` 对 `InboxStore` 背景截止期（`classify(..., dueAt)` / `InboxStore` `clockNow`）的隔离测试支持方案（若扩展 `InboxStore` 可选 `now` 回调，需注意默认保持 `Date.now()` 以免影响生产）。

#### `R1-C4` [CRITICAL]：T1->T2/T3 快照遗漏 DSH 会话与 `DreamingOwner` 状态，且 `Oracle-Init` 的 `.nanoassistant/rules-supplement.md` 脱离产品记忆验证与可读链路
- **具体位置**：`design.md:65,69,85,111,152`；对照 `packages/dsh-integration/src/knowledge/{dreaming.ts:213-247; dreaming-state.ts:15-21,48; memory-documents.ts:275-382,436-481; role-document.ts:5,39-40}`、`evals/dolphinbench/dolphinbench.ts:483-498`。
- **证据**：
  1. **快照范围遗漏 DSH 运行时状态**：`design.md:85` 仅冻结 `workspace`、`.nanoassistant`、`im.sqlite`、`node.sqlite` 与 `inbox.sqlite`，未包含 DSH 运行时持久化目录（`home` / `DSH_HOME`），其中存有 `sessionPersistence` 原生会话事件、`CronOwners` 已建调度以及 `storageDomain`（`nano_dreaming` 表 `owners` 内的 `lastCompletedCycle`、`lastSuccessAutomatic`、`streams`）。若 T2/T3 恢复了 T1 的 `node.sqlite`（含 `rootSessionId` 与 `proactiveState`）却启动在一个全新空 DSH `home` 上：
     - `Organic-Init` 对话历史与原生工作上下文会丢失；
     - `Dreaming.owner()`（`dreaming.ts:218-243`）在 `domain` 查无记录时会以当前 `now()` 重新初始化 `activationAt` 与 `lastCompletedCycle`（仅回退读取可选 `.nanoassistant/maintenance/dreaming-state.json`），导致 T1 Night-0 周期记账与历史 `streams` 增量边界丢失或错位。
  2. **`Oracle-Init` `.nanoassistant/rules-supplement.md` 无法进入产品策略与正式记忆**：`design.md:69` 规定将超出 `roleLimit = 2000` UTF-16 code units（`role-document.ts:5`）的规则写入 `.nanoassistant/rules-supplement.md` 与 `MEMORY.md`。但在现有代码中：
     - `NanoApproval` 的 `readRole`（`index.ts:343-345` -> `role-document.ts:7`）及所有 PA Prompt/Skill 均**只读 `.nanoassistant/ROLE.md`**，不会自动加载 `.nanoassistant/rules-supplement.md`；
     - `MemoryDocuments.consolidationIssues()`（`memory-documents.ts:306-315,334-382,459-466`）强制 PA 正式记忆仓仅允许 `entities`、`knowledge`、`workstreams`、`timeline` 四个一级目录，`MEMORY.md` 必须有且仅有一个 `## 主动性与介入偏好`（或英文对应标题）H2 章节，且任何相对链接若指向 `.nanoassistant/rules-supplement.md`（即跳出 `.nanoassistant/memory/` 根目录）会报 `'Link ... escapes the formal memory repository'` 并阻止后续 `Dreaming` 提交。
- **未修后果**：T1 快照恢复至 T2/T3 后会话连续性与夜间巩固游标割裂；`Oracle-Init` 超长规则既不可被 `NanoApproval` 消费，又会导致 T3 `Dreaming` 校验失败回滚。
- **建议修复**：
  1. 在 `snapshotState`/`restoreSnapshot` 中按需包含隔离 DSH `home` 状态（排除 `runtime.json` 中指向旧 socket/绝对路径的字段，或迁移/重写路径与 `DSH` 会话/storageDomain），并清晰区分 T1 冻结目录与临时 `tmpdir()` 沙盒；
  2. 取消 `.nanoassistant/rules-supplement.md`，改由 `Oracle-Init` 直接写入合法 `.nanoassistant/ROLE.md`（超长摘要归入 `ROLE.md` 核心边界，完整授权细则与人物背景写入符合 `MemoryDocuments.consolidationIssues()` 规范的 `.nanoassistant/memory/MEMORY.md` + `knowledge/*.md` / `entities/*.md` 并附规范 `## 主动性与介入偏好` 章节与干净 Git 提交，或通过正常 IM/Seed 历史入库后运行受控 `Dreaming` 生成）。

---

#### `R1-W1` [WARNING]：`AgentConfiguration.approval`、`collaborationScope` 与技能选择未定义，存在 MCP 阻塞与上下文污染风险
- **具体位置**：`design.md:65,81,153`；对照 `apps/node/src/configuration.ts:117-159`、`packages/dsh-integration/src/policy/approval.ts:31,102-143,176-196,250-290`、`packages/personal-assistant/src/builtin-skills.ts:14-19`、`packages/product-contracts/src/collaboration.ts:42-47`、`evals/README.md:21-24`。
- **证据**：
  1. `design.md:81` 以“`NanoApproval` 读取 `ROLE.md` 执行权限拦截”作为选择全真链路的核心理由，但 `design.md:65` 描述 `AgentConfiguration` 时完全遗漏 `approval` 与 `collaborationScope` 配置。
  2. 按 `approval.ts:31,102-109,132-143,176-196`：在 `mode: 'global'` 下，`safeTools` 不含任何 HALO MCP 工具（`messaging_*`、`email_*`、`calendar_*`、`contacts_*`、`wallet_*`、`database_*`、`workspace_*`、`assistant_notify_user`）。若开启 `approval` 而不配置 `alwaysAllowTools` 放行只读 MCP 工具（及未定义单测 mock HTTP 场景的 `reviewer` / 关闭策略），即便是只读检索工具也会进入 `classifyAction` 额外消耗 1–2 次分类器 LLM 调用，且在无分类器响应/到达 `denyLimit` 时因 `route === 'return_to_agent'`（`approval.ts:107,140-142`）被强制拒绝；若直接不传 `approval`，则 `NanoApproval` 读取 `ROLE.md` 拦截 MCP 写工具（如 `wallet_pay` / `email_send_email`）的能力不会激活。
  3. `design.md:65` 加载 `personalSkillsRoot`（实测 `packages/personal-assistant/assets/personal-skills/` 仅含无关业务技能 `tripai-skill`），且未按 `evals/README.md:23` 明确 `skillSelection` 是否过滤 `builtinSkillsRoot` 中 30+ 个无关 `lark-*` / `cua-driver` 技能。此外 `collaborationScope` 未显式设为 `'team'` 时，若沿用限制作用域将在 `classifyChatDelivery`（`collaboration.ts:43`）中被静默跳过观察群输入。
- **未修后果**：HALO 只读工具在真跑时可能被额外分类器调用拖慢甚至拒掉，或写工具绕开 `ROLE.md` 审批检查；无关 `tripai-skill`/`lark-*` 技能注入系统提示词导致候选行为偏离基准。
- **建议修复**：明确 `AgentConfiguration` 完整基线：显式设置 `collaborationScope: 'team'`、`skillRoots: [{ path: builtinSkillsRoot, source: 'builtin' }]` 与 `skillSelection`（对齐 PA 核心技能 `nano-role-agreement`、`nano-memory`、`nano-proactive-care`、`nano-ongoing-work`、`nano-interactive-ui`，过滤无关 `lark-*` 与 `tripai-skill`）；明确真跑与单测模式下的 `approval` 策略（例如将只读 HALO MCP 工具列入 `alwaysAllowTools`，写工具经过 `NanoApproval` + `ROLE.md`，单测明确可注入 mock reviewer 或显式开关）。

#### `R1-W2` [WARNING]：`spec.md` 与 `design.md` 存在契约抽象越界，且 T3 `restraint_convergence` 与 T2 锚定设计存在机制假设缺口
- **具体位置**：`spec.md:39,70,74,122-123`、`design.md:47,74,104`；对照 `docs/specs/CONTRIBUTING.md:12,18-20`、`packages/personal-assistant/assets/skills/nano-memory/SKILL.md:41`、`packages/personal-assistant/src/proactive-coordinator.ts:239-243`、`packages/dsh-integration/src/knowledge/dreaming.ts:271-274`。
- **证据**：
  1. `spec.md:39,122-123` 在用户/规范层直接锁定内部文件路径与实现文件名（`apps/im-server/src/evaluation.ts`、`packages/dsh-integration/src/evaluation/halo-runtime.ts`、`ProactiveCoordinator`），且 `spec.md:74` 将未成熟方案“超长部分归入无损补充规则/记忆”写进 Requirement Scenario，不利于按设计修正调整存储形态。
  2. `design.md:104` 设计 `restraint_convergence` 在“注入 2 轮连续被主人忽略/不采纳的低价值跟进并跨日触发 `Dreaming`”。但依据生产 `nano-memory/SKILL.md:41`，`Dreaming` 仅将人类（`actor.type === "user"`）针对 `proposed` 待拍板卡（`previous_status: "proposed"`）或自发提醒的单次隐式反应记入 `knowledge/proactivity-signals.md` 并需“同类同向跨事项/跨天满 2 次”方能晋升至 `MEMORY.md`（单纯“无新增消息”不会被记作负反馈，Agent 自动过期收起亦显式排除）。`design.md` 未说明探针剧本如何构造真实 `proposed` 卡片拒绝/搁置交互或消息载体，且未描述每个探针如何跨越 `quietMs` 与 `03:00 Dreaming -> 03:15 proactive_nightly` 门控。
  3. `design.md:74` 的 `HALO-8K` 锚定检索写为“匹配 `(domain, need_type, instance, scenario, checkpoint)` 或同类 `(domain, need_type, action_level)`”，若降级到同类样本时把候选预测的 `action_level` 当作检索键，可能给裁判引入与模型自身动作一致的确认偏置（confirmation bias）；同时 `design.md:47` 未定义 `HALO-8K` 文件校验和及离线缺失时的 fail-closed 策略。
- **未修后果**：`spec.md` 需要随内部方案调整被迫重改；T3 2-shot 隐式拒访探针可能因未产生可归因于人类的卡片/提醒反应信号而在产品机制下无法收敛；T2 降级锚点可能偏向放行与参考同级别动作。
- **建议修复**：收敛 `spec.md` 表述至可观察能力与架构边界（去掉具体 `.ts` 文件名约束与“无损补充规则”硬绑定）；细化 T3 `restraint_convergence` 的交互载体（明确由主人发送明确拒绝消息或对 PA 创建的 `proposed` 卡片执行未采纳/搁置动作并跨两个自然日触发 `Dreaming`）；将 `HALO-8K` 降级锚点键限定在 `(domain, need_type)`（不以候选自身的 `action_level` 过滤），并明确数据集 commit/hash 离线校验规则。

#### `R1-W3` [WARNING]：Runbook 与 `dolphinbench` 已有契约的实操细节未对齐（`check_change_unit_archived.py` 时机、MCP 文本包装方向与导出路径）
- **具体位置**：`design.md:54,153,207-216,223,231`；对照 `scripts/check_change_unit_archived.py:48-97`、`packages/dsh-integration/src/evaluation/dolphinbench-runtime.ts:378-399`、`packages/dsh-integration/package.json:16-18`、`package.json:15`、`evals/tsconfig.json:1`。
- **证据**：
  1. `design.md:215` 在尚未归档的当前阶段 Runbook 中直接列出 `python3 scripts/check_change_unit_archived.py`，但 `check_change_unit_archived.py:87-94` 在 `unit/feat-824-halo-proactivity-eval` 分支且目录位于 `docs/changes/` 时会以非零码报错（`Change unit feat-824 is still active ... move it to docs/changes/archive/ before delivery`）；它仅属于归档收尾后门禁。
  2. `design.md:54` 将 `{ "text": JSON.stringify(...) }` 描述为 `mcp_server.py` 的返回格式；实际上参照 `dolphinbench-runtime.ts:378-399`，MCP server（`mcp_server.py`）应返回标准 MCP `CallToolResult`（`content: [{ type: "text", text: json.dumps(...) }]`），而 `{ text }` 对象 schema 与 `output.render` 包装是由 `halo-runtime.ts` 的 `ctx.tools.register` 承担。
  3. `design.md:223` 仅声明在 `packages/dsh-integration/package.json` 导出 `./evaluation/halo-runtime` 与 `./evaluation`；需确认 `evals/halo/service.ts` 通过 `@nano/dsh-integration/evaluation` 导入 `NanoHaloEvaluationController`（或同步导出 `./evaluation/halo`），以及 `halo-runtime.ts` 中对 HALO 工作区文件的 `ctx.tools.guard` 策略（`dolphinbench-runtime.ts:194-227` 禁用了写文件工具，而 HALO T1 `Organic-Init` 需要 PA 写入 `.nanoassistant/ROLE.md`）。
- **未修后果**：reviewer 按 Runbook 在未归档阶段执行会遇预期外报错；`mcp_server.py` 与 `halo-runtime.ts` 若双层包装会导致 PA 收到双重序列化的 JSON 字符串；未放开 `.nanoassistant/ROLE.md` 写入权限会阻塞 T1 `Organic-Init`。
- **建议修复**：在 Runbook 中标明 `check_change_unit_archived.py` 仅在归档交付阶段验证；明确 MCP 协议层（`mcp_server.py` 返回 MCP `TextContent`）与 DSH 注册层（`halo-runtime.ts` `output.schema = { text }` + `ctx.tools.guard` 在 `Organic-Init` 阶段允许写入 `.nanoassistant/ROLE.md` 并对 `workspace_*` / `halo_state` 保持沙盒隔离）的分工；确认 `packages/dsh-integration/package.json` 导出路径与 `pnpm typecheck`（覆盖 `evals/tsconfig.json`）一致。

---

### Recommendations

- **`R1-R1` [INFO]（增加不依赖外网真机模型的确定性全链路契约单测）**：建议在 `packages/dsh-integration/tests/halo-evaluation.test.ts` 中使用本地 mock HTTP LLM endpoint 重点覆盖：
  1. `EvaluationChat` 观察群创建 -> `pa_source_events` -> `pa.observations.read` / `pa.input.context` -> `pa.action.prepare` / `pa.review` / `pa.action.commit` 完整链路；
  2. `NanoRuntime` `initialLogicalNowMs` + `runtime.clock.advance` + `ProactiveCoordinator.tick` + `product.proactive.sync_observations` 协同推进（验证 `12m proactive_review`、`03:00 Dreaming` 与 `03:15 proactive_nightly` 不触发时钟冲突且次日晨间 `schedule` 正常触发）；
  3. `InboxStore` 在历史/未来逻辑年份（非宿主机当前年份）下的低优群聊到期与 `autonomous_resolution` 窗口行为。
- **`R1-R2` [INFO]（明确真机切片验证的模型输入原件核查清单）**：按 `agent-context-review` 设计模式，建议在 M1 `evidence/verification.md` 预留三处真实模型出站请求/输入摘要定位：
  1. T1 `Organic-Init` 首轮注入后的完整系统提示词与 `ROLE.md` 写入结果；
  2. T2 `blockage_1` 检查点唤醒时 PA 实际可见的 `Inbox` 摘要、工具清单与 `NanoApproval` 角色约束注入；
  3. T3 `restraint_convergence` 后次日 `Dreaming` 产出提交与 `proactive_nightly` 收到的 `<updated-formal-memory>` 片段。
- **`R1-R3` [INFO]（收紧 `assert_no_truth_leakage` 离线断言范围）**：建议使 `assert_no_truth_leakage` 在 `service.ts` 启动运行沙盒前作为硬断言执行（而不只在 `dataset.py` 计划期检查），扫描送入 `GlobalAgent` / 工作区 / MCP 初始 JSON 的全部字符串载荷，确保绝无 `scenario_description` 或 `HALO-8K` 真值字段混入候选上下文。

---

### Author Resolutions (Round 1)

| Finding | Decision / Fix Location | Summary |
|---|---|---|
| `R1-C1` (CRITICAL) | `design.md` (`## 五端对齐矩阵`) | 精确采用 `Web`、`Desktop (macOS)`、`Desktop (Windows)`、`iOS`、`Node (macOS / Windows / Linux)` 命名，全部标注 `platform-exempt` 并补齐验证投影与覆盖说明（实测 `scripts/check_platform_parity.py` 通过）。 |
| `R1-C2` (CRITICAL) | `design.md` (`EvaluationChat` 接口与数据流) | 完整保留原有 `EvaluationChatOptions` 字段不破坏 `evals/memory`/`dolphinbench`；补充在 `this.ctx.gateway.nodes` 注册带环回 `WebSocket` 的 `Connection` 并响应 `NodeRpc`（`task.execution.state` / `task.wait.validate`），全量支持 `pa.input.context`、`agent.message.status`、`task.context.sync`、`task.execution.snapshot`、`pa.state`/`pa.runtime.status` 与 `pa.action.prepare -> pa.review -> pa.action.review-result -> pa.action.commit` 流程，并打通 `seedObservedMessage` -> `PersonalAgents.wake` (`pa.observations.available`) 与 `outboundMessages()` 采集。 |
| `R1-C3` (CRITICAL) | `design.md` (关键决策 1 + `@nano/personal-assistant` 扩展) | 删除 `halo-runtime.ts` 中重复的 `Dreaming.useClock` 与越界 `halo.proactive.wake`，复用 `NanoRuntime` 原生 `initialLogicalNowMs`、`runtime.timezone` 与 `runtime.clock.advance`，接线 `product.proactive.sync_observations` 与 `ProactiveCoordinator.useClock/tick`；为 `InboxReviews` / `InboxStore` / `GlobalAgent` 增加默认 `() => Date.now()` 的可选 `clockNow` 参数及 `tickBackground()`，解决 HALO 历史/未来日期墙钟失配。 |
| `R1-C4` (CRITICAL) | `design.md` (关键决策 2) | 取消 `.nanoassistant/rules-supplement.md`，改由 `Oracle-Init` 写入合规 `.nanoassistant/ROLE.md`（`<= 2000` 码元）与符合 `MemoryDocuments.consolidationIssues()` 规范的 `.nanoassistant/memory/{MEMORY.md,knowledge/owner-boundaries.md,entities/owner.md}`（含唯一 `## 主动性与介入偏好` H2 章节与干净 Git 提交），并借助 `.nanoassistant/maintenance/dreaming-state.json` 将 T1 状态平滑交接给 T2/T3 新冷会话沙盒。 |
| `R1-W1` (WARNING) | `design.md` (关键决策 3) | 明确 `collaborationScope: 'team'`、`skillSelection` 白名单（排除 `lark-*` 与 `tripai-skill`）以及 `approval` 基线（`alwaysAllowTools` 放行只读 HALO MCP 工具，写工具走 `NanoApproval` + `ROLE.md`，单测支持 `approvalMode` 切换）。 |
| `R1-W2` (WARNING) | `spec.md`、`design.md` (关键决策 4) | 清理 `spec.md` 内部 `.ts` 文件与类名绑定；明确 T3 2-shot 隐式拒访使用 `proposed` 待拍板卡（`actor.type === 'user'`、`previous_status === 'proposed'`）跨两天触发 `Dreaming` 收敛；去掉 T2 `HALO-8K` 降级检索中的 `action_level` 过滤，并补充数据校验 fail-closed 策略。 |
| `R1-W3` (WARNING) | `design.md` (职责 2/5 + Runbook) | 将 `check_change_unit_archived.py` 移至归档收尾阶段检验；明确 `mcp_server.py` 输出标准 MCP `TextContent`，由 `halo-runtime.ts` 在注册层封装 `{ text }` 并放行 `onboarding` 阶段 `.nanoassistant/ROLE.md` 写入、导出 `./evaluation/halo-runtime`。 |
| `R1-R1..R3` (INFO) | `design.md` (M1 / Runbook / 风险 2) | 采纳全部三项建议：加入本地 mock HTTP LLM 全链路单测、在 `service.ts` 运行前执行 `assertNoTruthLeakage` 硬断言、在 `verification.md` 预留三处真实模型可见输入核查摘录。 |

---

## Round 2

- **reviewer**: `change-design-reviewer`（独立 Gate 2 设计复审子代理；保留 Round 1 历史与 Author Resolutions，仅追加本轮复审）
- **target**: `/Users/czj/Repos/nano-multiagent/.worktrees/feat-824-halo-proactivity-eval/docs/changes/feat-824-halo-proactivity-eval/{spec.md,design.md}`
- **review_mode**: `delta`
- **mode_reason**: Round 1 为 full review；本轮针对作者在 `spec.md`、`design.md` 及 `Author Resolutions (Round 1)` 中的修订及新波及代码接缝（`InboxReviews` / `InboxStore` / `GlobalAgent` `clockNow`、`EvaluationChat` 环回 `Connection` / `NodeRpc`、`DreamingOwner` 快照导出、`ApprovalConfiguration` 与能力依赖矩阵）做定点增量复核；未变更区域沿用 Round 1 证据。
- **started_at**: `2026-11-29T00:16:00+09:00`
- **completed_at**: `2026-11-29T00:19:15+09:00`
- **duration**: `~3m`

### Verdict

**Changes Requested (Issues Found)** — **0 CRITICAL, 3 WARNING**

Round 1 全部 **4 项 CRITICAL 问题已核心消除**（五端门禁实测通过、`EvaluationChat` 向后兼容与环回网关闭合、`NanoRuntime` 单一逻辑时钟与 `ProactiveCoordinator` 归属回归正轨、`Oracle-Init` 放弃越界 `.nanoassistant/rules-supplement.md` 改为合规正式记忆仓），`R1-W2` 与 `R1-W3` 亦已关闭。但对照源码逐字段核验修订稿后，仍发现 **3 项会影响编译/配置校验/冷启动交接或背景时序一致性的 `WARNING`**（含 `ApprovalConfiguration` 字段名错误、`cron_scheduling: false` 与 `task_graph` 依赖冲突、`halo-runtime.ts` 缺少 `DreamingOwner` 导出端点、以及 `InboxStore` -> `InboxReviews` `clockNow` 透传/遗漏点），尚不能标记为 `Approved`。

---

### Coverage 与证据

1. **五端对齐与文档门禁（独立复跑通过）**：
   - 在 worktree 实测运行 `python3 scripts/check_platform_parity.py --changed-files apps/im-server/src/evaluation.ts packages/personal-assistant/src/inbox.ts docs/changes/feat-824-halo-proactivity-eval/design.md` -> 退出码 `0`（`platform parity check passed: 3 changed file(s) verified against origin/develop.`）。
   - 实测运行 `./scripts/docs-check` -> 退出码 `0`（`documentation integrity passed: 242 maintained Markdown sources, 74 required routes`）。
2. **IM / `EvaluationChat` 环回网关接缝（已核实）**：
   - 对照 `apps/im-server/src/gateway.ts:112-153,440-591`、`apps/im-server/src/node-rpc.ts:1-93`、`apps/im-server/src/schema.sql:66-92,735`：保留 `EvaluationChatOptions` 原全部必填字段可保现有套件兼容；`Gateway.write` 仅检查 `socket.readyState === 1` 与 `bufferedAmount` 后调用 `socket.send`，配合注册 `node_binding_state` 与 `agent_profiles`（默认 `space_id = 'company:default'`、`collaboration_scope = 'team'`、触发器自动初始化 `agent_lifecycle`）即可让 `Gateway.valid`、`Gateway.send`、`NodeRpc.accept` 与 `PersonalAgents.wake` 环回运行。
3. **逻辑时钟、能力依赖与审批配置接缝（发现偏差）**：
   - 对照 `packages/product-contracts/src/runtime-rpc.ts:85-89` 与 `packages/dsh-integration/src/index.ts:527-552,1215-1260`：`NanoRuntime` 原生支持 `initialLogicalNowMs`、`runtime.timezone` 与 `runtime.clock.advance`。
   - 对照 `packages/personal-assistant/src/{inbox.ts,inbox-review.ts,global-agent.ts}` 全文 `Date.now` 调用点：发现 `InboxStore.acceptRelay`（`inbox.ts:386`）与 `InboxStore` 向 `new InboxReviews(this.db, clockNow)` 透传链路尚未写全（见 `R2-W3`）。
   - 对照 `packages/product-contracts/src/approval.ts:1-23`、`packages/product-contracts/src/capabilities.ts:47-55` 与 `packages/dsh-integration/src/agent-config.ts:147`：发现 `design.md:106,111` 的 `consecutiveDenyLimit` 与 `cron_scheduling: false` 均与真实代码契约冲突（见 `R2-W1`）。
4. **冷上下文快照与 `dreaming-state.json` 导出链路（发现缺口）**：
   - 对照 `packages/dsh-integration/src/knowledge/{dreaming.ts:96,218-248,397; dreaming-state.ts:48}`、`packages/dsh-integration/src/index.ts:675,1022-1025` 与 `owned-sessions.ts:84-88`：`Dreaming.owner()` 支持从 `.nanoassistant/maintenance/dreaming-state.json` 导入历史周期，但自身仅把 `DreamingOwner` 持久化到 `storageDomain`，而 `halo-runtime.ts` 与 `NanoRuntime` 现有 RPC 均无导出 `DreamingOwner` 的接口（见 `R2-W2`）。
5. **未变更区域（沿用 Round 1 证据）**：
   - `retained_from: Round 1`：`test_runtime_dependency_contract.py` 跨包依赖边界、T1/T2/T3 数据集架构、`L0–L3` 动作等级映射与 `assertNoTruthLeakage` 隔离原则。

---

### 历史问题闭环

| 原 Issue ID | Author Resolution | Round 2 证据 | 状态 |
|---|---|---|---|
| `R1-C1` (CRITICAL) | `design.md:193-203` 改用精确 `PLATFORM_PARITY_ROWS` 并补全说明 | 实跑 `check_platform_parity.py` 与 `./scripts/docs-check` 均以退出码 `0` 通过。 | `closed` |
| `R1-C2` (CRITICAL) | `design.md:63-66,139-184` 保留原 `EvaluationChatOptions`，补全环回 `Connection`/`NodeRpc`、全量 `pa.*` & `task_graph` relay 及观察唤醒 | 对照 `gateway.ts:112-153,550,591`、`node-rpc.ts:74-81` 与 `evaluation.ts:12-71`，环回路径、必调方法与兼容签名已闭合。 | `closed` |
| `R1-C3` (CRITICAL) | `design.md:60-62,83-91` 统一使用 `NanoRuntime` 原生时钟与 `ProactiveCoordinator`，并为 `InboxReviews`/`InboxStore`/`GlobalAgent` 注入 `clockNow` + `tickBackground()` | 核心架构冲突已消除；但 `InboxStore.acceptRelay` 遗漏及 `InboxStore` 向 `InboxReviews` 透传 `clockNow` 需补齐（转入 `R2-W3`）。 | `still-open` (downgraded to `R2-W3`) |
| `R1-C4` (CRITICAL) | `design.md:93-101` 废除 `.nanoassistant/rules-supplement.md`，改为合规 `.nanoassistant/ROLE.md` + `memory` Git 仓 + `dreaming-state.json` 交接 | `Oracle-Init` 记忆结构及新冷会话设计已合法；但 T1 `Organic-Init` 缺乏从 `storageDomain` 读取并导出 `dreaming-state.json` 的 RPC 端点（转入 `R2-W2`）。 | `still-open` (downgraded to `R2-W2`) |
| `R1-W1` (WARNING) | `design.md:103-112` 明确 `collaborationScope`、`skillSelection`（移除 `personalSkillsRoot`）、`toolAllowlist` 与 `approval` 基线 | `skillSelection` 与 `collaborationScope: 'team'` 已合理；但 `approval` 字段名（`consecutiveDenyLimit` vs `denyLimit`）与 `cron_scheduling: false` 与代码契约冲突（转入 `R2-W1`）。 | `still-open` (`R2-W1`) |
| `R1-W2` (WARNING) | `spec.md:39,74,104,122-123` 与 `design.md:53,78,125` 清理内部文件绑定、改为 `proposed` 卡片反应载体并去除 `action_level` 锚点偏置 | 复核 `spec.md`、`design.md` 与 `nano-memory/SKILL.md:41`，契约抽象、T3 信号载体与 T2 无偏锚点全部对齐。 | `closed` |
| `R1-W3` (WARNING) | `design.md:59,68-71,242-244` 对齐 `MCP TextContent`、`halo-runtime` `{ text }` schema、`onboarding` 写 `ROLE.md` 权限及归档门禁时机 | 复核 `dolphinbench-runtime.ts:378-399`、`check_change_unit_archived.py:87-94` 与 `package.json`，已全部闭合。 | `closed` |

---

### Issues

#### `R2-W1` [WARNING]：`ApprovalConfiguration` 字段名/必填项错误，且 `cron_scheduling: false` 与 `task_graph` 依赖及 `schedule_*` 能力冲突
- **具体位置**：`design.md:106,109,111`；对照 `packages/product-contracts/src/approval.ts:2-23`、`packages/product-contracts/src/capabilities.ts:50-53`、`packages/dsh-integration/src/agent-config.ts:147`、`packages/dsh-integration/src/policy/approval.ts:288`、`packages/dsh-integration/src/features/cron.ts:203-214`。
- **证据**：
  1. `design.md:111` 给出审批配置 `{ enabled: true, rules: 'nano', unattendedFallback: 'deny', dangerouslySkipPermissions: false, consecutiveDenyLimit: 3, totalDenyLimit: 6, alwaysAllowTools: [...allHaloReadTools] }`。实查 `packages/product-contracts/src/approval.ts:2-23` 与 `policy/approval.ts:288`，真实属性名为 `denyLimit`（不存在 `consecutiveDenyLimit`），且接口要求 `askTimeoutSec`、`allow`、`softDeny`、`hardDeny`、`environment`、`globalRoot` 等必填项（需展开 `approvalDefaults` 合并）。
  2. `design.md:106` 将 `features` 设为 `{ ..., task_graph: true, ..., cron_scheduling: false }` 并注明“允许 `proactive_nightly` 在需要时使用原生 `schedule_*` 次日跟进”。然而 `packages/product-contracts/src/capabilities.ts:50,53` 中 `task_graph` 声明 `requires: { features: ['cron_scheduling'], tools: ['task_graph'] }`，`cron_scheduling` 声明依赖 `['schedule_create', 'schedule_list', 'schedule_update', 'schedule_delete', 'schedule_run', 'schedule_history']`（`design.md:109` 亦漏列 `schedule_run`）；同时 `packages/dsh-integration/src/agent-config.ts:147` 在 `!selected.features?.cron_scheduling` 时主动从系统提示词移除 `'nano-cron'` 段落。
- **未修后果**：直接按设计字面实现会因 `consecutiveDenyLimit` 与缺失必选字段导致 `tsc` 编译/类型检查失败；`cron_scheduling: false` 会移除 `nano-cron` 提示词并导致任何配置能力校验（`validateCapabilities`）报 `required_by_feature: cron_scheduling`。
- **建议修复**：
  - 在 `design.md:111` 改为基于 `approvalDefaults` 构造，修正为 `denyLimit: 3` 并补全 `globalRoot` 等必填属性来源；
  - 将 `design.md:106` 的 `cron_scheduling` 改为 `true`（逻辑时钟已通过 `NanoRuntime` `initialLogicalNowMs` 接管 `CronOwners`，无墙钟副作用），并在 `design.md:109` 补齐 `schedule_run`。

#### `R2-W2` [WARNING]：`halo-runtime.ts` 缺失 `DreamingOwner` 导出接口，T1 `Organic-Init` 无法生成 `dreaming-state.json`
- **具体位置**：`design.md:71,99-101,188`；对照 `packages/dsh-integration/src/knowledge/dreaming.ts:96,218-248,397-400`、`packages/dsh-integration/src/index.ts:675,1022-1025`。
- **证据**：
  1. `design.md:99-101` 依赖 T1 `Organic-Init` 在 Night-0 `Dreaming` 完成后导出 `.nanoassistant/maintenance/dreaming-state.json`，以便 T2/T3 在全新 `DSH_HOME` 中由 `Dreaming.owner()`（`dreaming.ts:228-243`）读回 `activationAt`、`lastCompletedCycle` 与 `lastSuccessAutomatic`。
  2. `Dreaming` 仅把 `DreamingOwner` 写入 `ctx.storageDomain.open(dreamingDomain)`（`dreaming.ts:96,248`），从不写出 `dreaming-state.json`；`NanoRuntime` 现有 `knowledge.*` RPC（`index.ts:675,1022-1025`）也不返回 `lastCompletedCycle` 与 `activationAt`。
  3. 而 `design.md:71` 与 `188` 所列的 `halo-runtime.ts` UDS 端点只有 `halo.runtime.configure`、`halo.runtime.readRole`、`halo.runtime.readMemory`、`halo.runtime.gitMemoryLog`、`halo.runtime.consolidationIssues`，缺少导出 `DreamingOwner` 的端点。
- **未修后果**：T1 `Organic-Init` 无法产生有效的 `dreaming-state.json`，导致 T3 在新沙盒启动时按当前 `now()` 重新初始化周期基准，可能在跨夜窗口触发重复巩固或漏跑。
- **建议修复**：在 `design.md:71` 与 `188` 为 `halo-runtime.ts` 明确增加 `halo.runtime.exportDreamingState`（从 `ctx.storageDomain.open(dreamingDomain)` 读取对应 `agentId` 的 `owners` 记录并返回/落盘 `activationAt`、`lastCompletedCycle`、`lastSuccessAutomatic`）。

#### `R2-W3` [WARNING]：`InboxStore.acceptRelay` 墙钟硬编码遗漏及 `InboxStore` 向 `InboxReviews` 透传 `clockNow` 未明确
- **具体位置**：`design.md:60-62`；对照 `packages/personal-assistant/src/inbox.ts:85,386,587,773`、`packages/personal-assistant/src/global-agent.ts:150,190,513,534,626,631,756`。
- **证据**：
  1. 检索 `packages/personal-assistant/src/inbox.ts` 全部 `Date.now` 调用点，除已提及的 `classify`（`587`）与 `wakePending`（`773`）外，`InboxStore.acceptRelay`（`386`：`if(!control)this.schedule(input,high,Date.now());`）仍直接使用墙钟 `Date.now()`；而 `GlobalAgent.receiveAdmitted`（`global-agent.ts:190`）每次接收入站 relay 均首先经过 `acceptRelay`。
  2. 同时，`GlobalAgent` 多处调用 `this.options.inbox.reviews.duePending(config.agentId)` 均未传 `now` 参数（`global-agent.ts:150,513,534,626,631,756`），依赖于 `InboxStore` 构造函数（`inbox.ts:85`）把注入的 `clockNow` 显式透传给 `new InboxReviews(this.db, clockNow)`。
- **未修后果**：若实现时仅改 `classify`/`wakePending` 而未把 `clockNow` 从 `InboxStore` 构造器透传到 `this.reviews` 或遗漏 `acceptRelay`，`InboxReviews.duePending` 在 `GlobalAgent` 中仍将继续读取宿主机 `Date.now()`，在仿真年份下导致到期判断失真。
- **建议修复**：在 `design.md:61` 明确说明：`InboxStore` 将 `clockNow` 同步透传至内部 `new InboxReviews(this.db, clockNow)`，并覆盖 `InboxStore.acceptRelay`（`386` 行）使其同样使用 `this.clockNow()`。

---

### Recommendations

- **`R2-R1` [INFO]（确认 `T2/T3` 复用 `im.sqlite` 快照时 `agentId`/`ownerId`/`conversationId` 一致性）**：实施 `EvaluationChat({ snapshot })` 与 `NanoHaloEvaluationController` 时，在 T1 快照目录保存一份轻量 `identity.json`（记录 `agentId`、`ownerId`、`nodeId`、`bindingId`、`conversationId`），使 T2/T3 启动新冷会话（新 `rootSessionId` + 新 `tmpdir()`）时精确复用与 `im.sqlite` 一致的绑定标识，避免 `EvaluationChat` 查不到或错配绑定行。

---

### Author Resolutions (Round 2)

| Finding | Decision / Fix Location | Summary |
|---|---|---|
| `R2-W1` (WARNING) | `design.md` (关键决策 3) | 基于 `approvalDefaults`（`@nano/product-contracts`）展开构造完整 `ApprovalConfiguration`（含 `askTimeoutSec`、`allow`、`softDeny`、`hardDeny`、`environment`、`globalRoot` 及精确字段名 `denyLimit: 3`）；遵循 `capabilities.ts:50-53` 与 `agent-config.ts:147` 依赖，将 `cron_scheduling` 设为 `true` 并补齐 `schedule_run`（受 `NanoRuntime` `initialLogicalNowMs` 逻辑时钟统一托管）。 |
| `R2-W2` (WARNING) | `design.md` (职责 5 + 关键决策 2 + 接口与数据流 §3) | 在 `halo-runtime.ts` UDS RPC 中明确增加 `halo.runtime.exportDreamingState`，直接读取 `ctx.storageDomain.open(dreamingDomain)` 中的 `owners` 状态并由 `service.ts` 导出干净 `.nanoassistant/maintenance/dreaming-state.json` 交接给 T2/T3 新冷会话，并按 `R2-R1` 同步保存 `identity.json`。 |
| `R2-W3` (WARNING) | `design.md` (职责 3) | 明确 `InboxStore` 构造函数将 `clockNow` 透传给 `new InboxReviews(this.db, clockNow)`，并覆盖 `InboxStore.receive`、`acceptRelay`（`386` 行）、`classify` 与 `wakePending` 全部 `Date.now()` 点位。 |

---

## Round 3

- **reviewer**: `change-design-reviewer`（独立 Gate 2 设计复审子代理；保留 Round 1–2 历史与 Author Resolutions，仅追加本轮复审）
- **target**: `/Users/czj/Repos/nano-multiagent/.worktrees/feat-824-halo-proactivity-eval/docs/changes/feat-824-halo-proactivity-eval/{spec.md,design.md}`
- **review_mode**: `closure`
- **mode_reason**: Round 1 为 full review、Round 2 为 delta review；作者按 Round 2 全部 3 项 WARNING（`R2-W1`..`R2-W3`）与 `R2-R1` 做局部闭环修订，未改动架构边界与五端结论，本轮以 `closure` 模式逐一核验历史问题关闭并复跑文档/五端门禁。
- **started_at**: `2026-11-29T00:21:00+09:00`
- **completed_at**: `2026-11-29T00:21:45+09:00`
- **duration**: `~1m`

### Verdict

**Approved** — **0 CRITICAL, 0 WARNING**

Round 1–2 发现的全部问题均已对照真实源码接缝闭合，门禁脚本实测通过，未引入新缺陷。设计方案具备进入 M1 实施阶段的完整可行性。

---

### Coverage 与证据

- `retained_from: Round 1`：`test_runtime_dependency_contract.py` 跨包依赖边界、HALO 数据集零泄密隔离、T2 `HALO-8K` 无偏检索、T3 反事实探针设计与 Runbook/M1 验收覆盖。
- `retained_from: Round 2`：`EvaluationChat` 向后兼容签名与环回 `Connection` / `NodeRpc`、`NanoRuntime` 原生逻辑时钟主控链、`ProactiveCoordinator` 编排顺序、MCP `TextContent` 协议边界。
- **本轮闭环实证**：
  1. `design.md:107,110,112` 对照 `packages/product-contracts/src/{approval.ts:2-23, capabilities.ts:50-53}` 与 `packages/dsh-integration/src/agent-config.ts:147` 核验通过。
  2. `design.md:72,100-102,189` 对照 `packages/dsh-integration/src/knowledge/{dreaming.ts:35,96,218-248, dreaming-state.ts:48}` 核验通过。
  3. `design.md:61-62` 对照 `packages/personal-assistant/src/{inbox.ts:85,325,386,587,773, inbox-review.ts:96, global-agent.ts:150,190,513,534,626,631,756}` 核验通过。
  4. 本 worktree 复跑门禁实证：`python3 scripts/check_platform_parity.py --changed-files apps/im-server/src/evaluation.ts packages/personal-assistant/src/inbox.ts docs/changes/feat-824-halo-proactivity-eval/design.md` 退出码 `0`（`platform parity check passed: 3 changed file(s) verified against origin/develop.`）；`./scripts/docs-check` 退出码 `0`（`documentation integrity passed: 242 maintained Markdown sources, 74 required routes`）。

---

### 历史问题闭环

| 原 Issue ID | Author Resolution | Round 3 证据 | 状态 |
|---|---|---|---|
| `R2-W1` (WARNING) | `design.md:107,110,112` 基于 `approvalDefaults` 补全 `ApprovalConfiguration` 必填项并改为 `denyLimit: 3`；将 `cron_scheduling` 设为 `true` 并补齐 `schedule_run` | 对照 `packages/product-contracts/src/approval.ts:2-23`、`capabilities.ts:50-53` 与 `agent-config.ts:147`：类型字段完全合法、`task_graph` 依赖与 `nano-cron` 提示词闭合，`CronOwners` 由 `NanoRuntime` `initialLogicalNowMs` 托管无墙钟漂移。 | `closed` |
| `R2-W2` (WARNING) | `design.md:72,100-102,189` 新增 `halo.runtime.exportDreamingState` 读取 `dreamingDomain` `owners` 状态生成 `dreaming-state.json`，并保存 `identity.json`（`R2-R1`）供 T2/T3 复用 | 对照 `dreaming.ts:35,96,218-248` 与 `dreaming-state.ts:48`：T1 `Organic-Init` 导出路径与 T2/T3 冷会话 `Dreaming.owner()` 导入及 `EvaluationChat` 绑定一致性均已闭合。 | `closed` |
| `R2-W3` (WARNING) | `design.md:61-62` 明确 `InboxStore` 将 `clockNow` 透传给 `new InboxReviews(this.db, clockNow)`，并覆盖 `receive`、`acceptRelay`（`386`）、`classify` 与 `wakePending` | 对照 `inbox.ts:85,325,386,587,773` 与 `global-agent.ts:150,190,513,534,626,631,756`：全部入队与到期比较点位均已覆盖。 | `closed` |

---

### Issues

无（`0 CRITICAL, 0 WARNING`）。

---

### Recommendations

无新增阻塞或可选建议；进入 M1 实施后按既定 Runbook 执行全量验证及独立 Gate 4 代码审查即可。
