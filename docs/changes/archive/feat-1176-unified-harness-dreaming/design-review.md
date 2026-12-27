# Design Review: feat-1176-unified-harness-dreaming

## Round 1

### Metadata

- **reviewer**: Independent Design Reviewer (Gate 2 subagent `5f2d4e5b`)
- **reviewer target**: `docs/changes/feat-1176-unified-harness-dreaming/`（`spec.md`、`design.md`、`specs/gateway/agent-capabilities.md`、`specs/im/agent-work.md`、`M1/.gitkeep`；基线对照 `origin/develop` @ `dd9f9c1a6`）
- **review_mode**: `full`
- **mode_reason**: Round 1 首次 Gate 2 独立设计审查，完整核验现状断言、架构与包边界、关键决策、用户约束、模型可见上下文（并入 `agent-context-review` 设计模式）、delta-spec、五端对齐矩阵、审查安排、Runbook 与 Milestone 退出标准。
- **started_at**: `2026-12-26T18:01:15+09:00`
- **completed_at**: `2026-12-26T18:06:08+09:00`
- **duration**: `4m53s (293s)`

### Verdict

**Issues Found** — `4 CRITICAL / 3 WARNING`

整体方向正确（将调度控制面抽至零 DSH 依赖的 `@nano/cli-runtime`、DSH 源流边界区分 `TOOL_NOT_STARTED` 与真孤立损坏、外部 CLI 采用 SQLite 托管 + 仅后台沙箱物化实现 `proactivity-signals.md` 物理隔离、复用既有 Work Dreaming 条目呈现失败并零聊天告警），但在真实产品接线与契约核验中发现 4 项会直接导致实施走偏或需求无法兑现的阻断缺陷，以及 3 项需在进入实施前收口的边界缺口。

### Coverage 与证据

1. **现状断言与真实装配入口核验（`origin/develop` @ `dd9f9c1a6`）**：
   - 已核验 `packages/dsh-integration/src/knowledge/{memory-source-view.ts,memory-sources.ts,dreaming.ts,dreaming-state.ts,document-memory.ts}`、`packages/dsh-integration/src/{index.ts,descendants.ts}`：确认 P0 根因断言准确（`safeBoundary` 与 `freeze` 遇到未触发 `tool/call` 的中断 `tool/result` 直接 `break` / blocked；`dreaming.ts:874` 在 `!run` 时未创建失败 `DreamingRun` 直接返回），同时发现 `descendants.ts:283-310` 对无持久文件的启动前失败 `childSessionId` 会触发 `observeSession` 报错（见 `R1-W2`）。
   - 已核验 `packages/personal-assistant/src/{global-agent.ts,knowledge.ts,task-context.ts,proactive-coordinator.ts}`：发现 `global-agent.ts:1659` 在 `includePendingTaskContext: true` 分支使用缓存短路导致 PA 来源刷新失效（见 `R1-C1`）；发现 `knowledge.ts:45` 硬限定 `agent.mode === 'global'` 与文档对 `single_thread` 进 Work 列表的承诺矛盾（见 `R1-C3`）。
   - 已核验 `packages/cli-runtime/src/knowledge/{cli-dreaming-runner.ts,memory-documents.ts}`、`packages/cli-runtime/src/ledger/{event-ledger.ts,dreaming-sources.ts,pending-context.ts}`、`packages/cli-runtime/src/runtime/{cli-main-runtime.ts,prompt-builder.ts}`、`packages/cli-runtime/src/mcp/host-gateway.ts`：确认外部 CLI 当前使用内存 `lastRunCycle` + UTC 日期、`FORBIDDEN_STAGE_FILES` 封禁 `proactivity-signals.md` 且与 `consolidationPrompt` 自相矛盾、`send_message` 跳过无 `text` 的纯卡片/附件；但发现 `cli-main-runtime.ts:1784` 消费后直接删除 `passive_task_context` 且未入 `events` 表、缺少 `taskReads` 宿主信号核验（见 `R1-C4`），并缺少 `<updated-formal-memory>` 去重存储、`lastActivityAt` 跨重启口径及 `ROLE.md` 注入（见 `R1-W1`、`R1-W3`）。
   - 已核验 `apps/node/src/{runtime-product-bridge.ts,agent-configuration-service.ts,runtime-hosts.ts,runtime-partitions.ts}` 与 `packages/product-contracts/src/runtime-control-rpc.ts`：发现 `DSH ↔ CLI` 热切换存在分区启停时序与 `transition` 路径缺口，且新增 RPC 遗漏契约与路由落点（见 `R1-C2`）。
2. **架构、职责与依赖方向判断**：
   - 将统一调度控制面（`dreaming-schedule.ts`）放入 `packages/cli-runtime` 由 `packages/dsh-integration` 复用，严格符合 `SPEC.md` 依赖方向（`cli-runtime` 零 `@deepseek-ai/*` 依赖、`dsh-integration` 允许复用 `@nano/cli-runtime` 公开导出），避免了跨包重复维护，也未引入第二套 Agent Loop 或新内核 HTTP 服务。
   - 外部 CLI 观察池采用 `cli-ledger.sqlite3` 持久化 + 仅后台临时沙箱物化，相比靠提示词软约束外部 CLI 不读磁盘文件，是从物理层面兑现前台隔离的最合理架构选择。
   - 一次性部署迁移评估合理：生产 PA 21 天积压由新版本按既有分批预算与 1 小时 watchdog 自动补齐，无需侵入生产目录或编写一次性迁移脚本。
3. **用户约束与界面/原型/录屏边界核验**：
   - 严格核对 `spec.md` Q1–Q3：不发聊天告警、不新增 Work 固定常驻状态栏、不越界处理短引用分裂或单晚 token 预算上限，均已落实到方案边界。
   - 原型与录屏边界：本次无新增或改版前端页面/组件/交互路径，无需生成 prototype，录屏判定“不录”与可见影响相称。
   - 五端对齐矩阵：5 个精确平台名与处置方式齐全；补入 `packages/product-contracts/src/runtime-control-rpc.ts` 后，`iOS` 仍合法维持 `platform-exempt`（内部 Node↔DSH stdio 控制 RPC 不触及客户端协议），建议在说明中补注一句。
4. **审查安排与 `agent-context-review`（设计模式）核验**：
   - Group 1（`change-code-review` + `agent-context-review`）与 Group 2（`product-journey-review`）覆盖了全部高风险面，明确要求隔离 E2E 栈与真实模型/真实外部 CLI 实调，未降级为纯单测或纯 mock，符合防降级要求。
   - 按 `agent-context-review` 设计模式审查模型输入链路：已准确识别原 `SANDBOX RULES` 与 `consolidationPrompt` 的矛盾及前台隔离防线；但检出 `<proactivity_signals>` 沙箱路径锚点风险、`CliDreamingRunner` 缺失 `ROLE.md` `<role_content>` 注入、前台主动唤醒 `<updated-formal-memory>` 去重依据未定、以及 `memory_maintenance(status)` 与随包说明书口径不一致（见 `R1-W1`、`R1-W3`）。
5. **Delta-spec 与 Milestone 核验**：
   - 核验 `specs/im/agent-work.md` 与 `specs/gateway/agent-capabilities.md` 相对 `origin/develop` canonical specs，发现 Requirement 标题锚点错误与仍适用 Scenario 遗漏（见 `R1-C3`）。
   - M1 保持单 Milestone 合理（控制面、源流、外部 CLI 对齐与热切换耦合于同一统一契约与同一隔离验收现场），但 M1 范围需补全遗漏模块（`global-agent.ts`、`descendants.ts`、`runtime-control-rpc.ts` / `runtime-partitions.ts`）。

### 历史问题闭环

N/A（Round 1 首次审查）。

### Issues

#### `R1-C1` [CRITICAL] PA `memory.sources.refresh({ includePendingTaskContext: true })` 存在既有缓存旁路缺陷，设计未纳入 `global-agent.ts` 导致 PA 来源刷新失效

- **位置**：`design.md`（「现状分析 → 涉及范围」、「可复用能力」、「关键决策 3」、「接口与数据流 → 4. 主流程时序图」、「Milestones → M1 范围」）；对应基线代码 `packages/personal-assistant/src/global-agent.ts:1649-1666`。
- **证据**：
  - 基线 `packages/personal-assistant/src/global-agent.ts:1650-1665` 中，当 `personalConfig` 存在且 `call.args.includePendingTaskContext === true && this.taskContext` 时，第 1659–1660 行为：
    ```ts
    const allowed = this.personalAllowedSources.get(personalConfig.agentId)
      ?? await this.refreshPersonalSources(personalConfig);
    ```
  - 只要节点在启动（`restorePersonalInputs` 第 1132 行）或后台检查（`tickBackground` 第 1073 行）执行过一次 `refreshPersonalSources`，`this.personalAllowedSources` 已缓存旧集合，后续 Dreaming 携带 `includePendingTaskContext: true` 调用 `memory.sources.refresh` 时**不会**再调 `this.refreshPersonalSources(personalConfig)`，也就不会拉取最新 `pa.sources` 或调用 `knowledge.sources.sync`。
  - DSH `dreaming.ts:489` 在调用前会显式执行 `this.documents.sourcesPending(config.agentId)`，而外部 CLI `cli-main-runtime.ts:591` 打开 PA 文档库时默认执行 `owner.markSourcesPending()`；若 `refreshPersonalSources` 被缓存跳过，`sourcesPending` 永远不会清零。
- **未修后果**：
  1. PA 在 IM 端新增排除或重新允许某会话后，外部 CLI（以及同路径的 DSH）Dreaming 都无法拿到最新来源资格，直接违反 `spec.md`「外部 Harness 版 PA 在 Dreaming 前自动刷新来源资格」；
  2. 只要启动后曾初始化过缓存、且 Dreaming 前置标了 `sourcesPending`，`eligibility.sourcesPending` 会恒为 `true`，导致 PA 每晚必抛 `Source eligibility has not been refreshed.` 并持续阻断。
- **修订要求**：将 `packages/personal-assistant/src/global-agent.ts` 纳入改动范围，明确 `memory.sources.refresh({ includePendingTaskContext: true })` 对 PA 必须先无条件执行 `await this.refreshPersonalSources(personalConfig)`（刷新失败即 fail-closed 报错）；同时在 `design.md` 中明确 `runtime-product-bridge.ts` 调用 `globalProduct.call({ method: 'memory.sources.refresh', ... })` 时如何提供受信任的 `binding`（`sessionId`、`rootSessionId`、`ownerId`、`operationId`、`callId`）。

#### `R1-C2` [CRITICAL] `DSH ↔ CLI` 热切换 Dreaming Handoff 缺少跨分区生命周期时序、遗漏 `transition` 联合切换路径，且新增 RPC 遗漏契约与路由落点

- **位置**：`design.md`（「现状分析 → 涉及范围」、「关键决策 5」、「Milestones → M1 范围」）；对应基线代码 `apps/node/src/agent-configuration-service.ts:458-560`、`packages/product-contracts/src/runtime-control-rpc.ts`、`apps/node/src/runtime-partitions.ts:448-451`。
- **证据**：
  1. **跨分区启停时序未闭合**：按 `SPEC.md`，节点无任何 DSH 主 Agent 时不启动 DSH 进程。在 `agent-configuration-service.ts` 中：
     - `CLI → DSH` 切换时，第 476 行在 `configuration.apply` 之前就调用了 `hosts.cliMainRuntime.unregisterAgent(next.agentId)` 关闭 CLI ledger，而此时若是节点上首个切回 DSH 的 Agent，目标 DSH 分区尚未启动；
     - `DSH → CLI` 切换时，`configuration.apply` 之前 `cliMainRuntime` 尚未注册该 `agentId`，而 `configuration.apply` 之后第 556 行又立即调用 `reclaimDormantOrdinary()` 可能关闭最后一个 DSH 进程；
     - 往返切换（如 `DSH → CLI → DSH`）时，DSH `owners` 表中可能已存在该 `agentId` 的历史 `DreamingOwner`，设计未说明 `handoff.import` 如何合并（保留现有 `protocol: 2` 与未退出的流进度结构、仅合并周期槽位与已整合任务 ID，还是重置/覆盖）。
  2. **遗漏 `transition` 路径**：`agent-configuration-service.ts` 区分 `if (runtimeChanged && !transition)`（第 459 行）与 `if (transition)`（第 522 行，架构 + 引擎联合切换）。设计未覆盖 `transition` 路径上的 Dreaming 状态与 `proactivity-signals.md` 交接。
  3. **RPC 契约与路由遗漏**：设计声明新增 `knowledge.dreaming.handoff.export` / `knowledge.dreaming.handoff.import` 内部控制 RPC，但 `涉及范围` 与 `M1 范围` 均未列出 `packages/product-contracts/src/runtime-control-rpc.ts` 与 `apps/node/src/runtime-partitions.ts`，也未定义 payload schema、幂等语义及导出/导入失败时的降级或回滚策略。
- **未修后果**：在全 CLI 节点首个切回 DSH、最后 DSH 切到 CLI 或走 `transition` 路径切换时，会出现源分区已关闭或目标分区未就绪导致的 RPC 报错、交接丢失（同日误重跑或重复计数任务决定），甚至未及时从磁盘移除 `proactivity-signals.md`。
- **修订要求**：明确两阶段交接时序（**`configuration.apply` 前**在 `unregisterAgent` / 回收 DSH 之前从源分区导出内存快照 → **`configuration.apply` 后**、且在 `reclaimDormantOrdinary()` 之前或目标分区就绪后导入目标分区），统一覆盖 `!transition` 与 `transition` 两条分支，明确 `DSH → CLI → DSH` 往返合并规则，并将 RPC 契约/路由落点及 schema 补入 `design.md` 与 `M1 范围`。

#### `R1-C3` [CRITICAL] Delta-spec 锚点错误与仍适用场景缺失，且 `single_thread` 的 Work Dreaming 失败记录承诺与实际投影链路矛盾

- **位置**：`docs/changes/feat-1176-unified-harness-dreaming/specs/im/agent-work.md:7-15`、`specs/gateway/agent-capabilities.md:7-52`、`spec.md:52,66`、`design.md`（「既有约束 3」、「关键决策 3」、「契约层增量」）；对应基线 `docs/specs/im/agent-work.md:286-305`、`docs/specs/gateway/agent-capabilities.md:1611-1632`、`packages/personal-assistant/src/knowledge.ts:44-46`。
- **证据**：
  1. **Canonical 锚点错误**：`specs/im/agent-work.md` 在 `## MODIFIED Requirements` 下写了不存在的 Requirement 标题 `### Requirement: 维护记录保留真实上下文，并沿既有执行入口查看` 及改名后的 Scenario `从 Work 辨认 Dreaming 阶段与启动前阻断失败`；而在 `origin/develop:docs/specs/im/agent-work.md:286-305` 中，真实 canonical 标题是 `### Requirement: 系统维护保留独立可回溯轨迹`，且其下原有 3 个仍适用 Scenario（`维护效果不佳后回溯`、`Dreaming 部分完成与普通成功`、`从 Work 辨认 Dreaming 阶段`）。
  2. **MODIFIED 保留不全**：`specs/gateway/agent-capabilities.md` 中 `外部 CLI 与自定义 ACP 主 Agent 通过隔离沙箱版 Dreaming 自动整理正式记忆` 重写替换了原 3 个 Scenario，但遗漏了原条文中仍适用的“乐观并发版本检查（并发修改时放弃提交不覆盖正式仓）”与“校验失败最多 2 轮带精确错误原因的自动纠错、仍不合规则清理临时沙箱且不污染正式仓”两项保证；`Dreaming 按交流与任务经历组织记忆` 也应按 `CONTRIBUTING.md` 明确锚定方式（说明是增补 Scenario 还是完整保留原仍适用 Scenario，防止归并丢条款）。
  3. **`single_thread` Work 投影矛盾**：`spec.md`、`specs/gateway/agent-capabilities.md` 与 `design.md` 均将“PA 或普通全局/**单会话助手**”一并承诺为在“Work 的既有 Dreaming 记录列表中产生失败记录”。但真实代码 `packages/personal-assistant/src/knowledge.ts:44-46` 明确过滤为：
     ```ts
     const agent = this.options.agents.find(agent => agent.agentId === review.agentId && agent.mode === 'global');
     if (binding?.agentId !== review.agentId || !agent) continue;
     ```
     且 `nanoassistant-docs/references/web-im-and-agents.md:30` 也确认 Work 视图仅面向 `global` 模式（含 PA），`single_thread` 不进入 Work 视图。当前设计既未修改 `knowledge.ts`，也未说明 `single_thread` 失败记录的真实呈现位置。
- **未修后果**：delta-spec 归并时无法命中目标 Requirement 或造成既有契约静默回退；实施阶段对 `single_thread` 失败记录是否要改写 `knowledge.ts` / Work 视图权限存在直接冲突。
- **修订要求**：
  1. 修正 `specs/im/agent-work.md` 的 Requirement 标题为 `### Requirement: 系统维护保留独立可回溯轨迹`，并按 `CONTRIBUTING.md` 保留原仍适用 Scenario 语义；在 `specs/gateway/agent-capabilities.md` 中补回外部 CLI 乐观并发冲突保护与 2 轮有界自动纠错/清理沙箱保证；
  2. 在 `design.md`（及对应 delta-spec / `spec.md` 如需收口）中明确 `single_thread` 边界：明确 Work Dreaming 记录列表面向既有拥有 Work 视图的 `global` / PA 助手，而 `single_thread` 助手在运行时持久化失败 `DreamingRun` / 退避状态并通过 `memory_maintenance status` 暴露（或若确需在 Work 展示 `single_thread` Dreaming，则须补齐 `knowledge.ts`、IM Work 权限及前端入口设计）。

#### `R1-C4` [CRITICAL] 外部 CLI 任务面板人类拍板信号的持久来源、权威宿主身份与跨渠道去重边界未闭合

- **位置**：`design.md`（「现状分析 → 涉及范围」、「接口与数据流 → 4. 主流程时序图 & 5. 模型可见上下文影响」）；对应基线代码 `packages/cli-runtime/src/runtime/cli-main-runtime.ts:905-925, 1782-1785`、`packages/cli-runtime/src/ledger/dreaming-sources.ts:46-125`、`packages/dsh-integration/src/knowledge/dreaming.ts:511-535`、`docs/specs/gateway/agent-capabilities.md:1185-1193`。
- **证据**：
  1. **白天已消费 `passive_task_context` 永久丢失**：在 `cli-main-runtime.ts:905-925` 中，`task.context.passive` 将任务动态写入 `pending_context` 表（`kind: 'passive_task_context'`），但在主会话下一轮发送后第 1784 行直接 `ledger.removePendingContext(...)` 删除，**从未落盘到 `events` 表**。而用户通过聊天已读的同类通知也不再由 `taskContext.peekPendingForDreaming()` 返回（见 `pa-proactive-task-feedback.test.ts:299`）。
  2. **缺少宿主权威 `taskReads` 核验与统一 `messageId` 去重**：DSH 在 `dreaming.ts:511-535` 同时收集 `session.events` 中的 `task-context` 事件并调用 `memory.sources.refresh({ taskReads })` 从宿主 `inbox.taskReadSignals()` 获取带原始 `messageId` 和宿主认证 `human: boolean` 的信号，以兑现 canonical 契约“历史可信任务上下文和当前聊天采用同一去重边界，操作者身份依据宿主证据，不能据正文冒充”。而 `design.md` 仅在 `dreaming-sources.ts` 中笼统提及“任务上下文读取信号提取”，既未将已消费的 `passive_task_context` 持久记录进 `cli-ledger.sqlite3` `events` 表，也未打通 `CliDreamingRunner` 通过宿主 `memory.sources.refresh({ taskReads })` 获取权威 `{ messageId, ref, human }` 信号（`dreaming-sources.ts` 中的消息仅持短 `messageRef`，与 `pendingTaskContext.messageId` 原始 UUID 不同源）。
- **未修后果**：外部 CLI 主 Agent 在白天对话中见过的人类任务拍板动态在夜间 Dreaming 前静默消失，导致主动性观察池自进化漏采集；若仅凭对话正文解析“已批准/未采纳”判断 `human`，既违背宿主权威边界（可被普通聊天文本伪造触发晋升），又无法用统一 `messageId` 对 `pendingTaskContext` 与聊天读入去重，导致同一拍板被二次计数误晋升入 `MEMORY.md`。
- **修订要求**：补充外部 CLI 任务拍板信号的完整闭环设计：(1) `CliMainRuntime` 在 `passive_task_context` 交付或消费时将其作为可信系统事件持久化写入 `cli-ledger.sqlite3` `events`（携带原始 `messageId`、`conversationId` 与内容），使 `dreaming-sources.ts` 可按排除列表与 `integratedTaskContextIds` 稳定读取；(2) `runtime-product-bridge.ts` 同时向 `CliDreamingRunner` 暴露 `taskReads` 宿主查询能力（复用 `globalProduct.call({ method: 'memory.sources.refresh', args: { taskReads } })`），统一依据宿主权威 `messageId` 与 `human` 标志驱动低信息量例外、去重提示与 `integratedTaskContextIds` 落盘。

#### `R1-W1` [WARNING] 外部 CLI 前台主动唤醒 `<updated-formal-memory>` / `<proactive-policy>` 的去重持久化机制与 `lastActivityAt` / 忙碌判定口径未定义

- **位置**：`design.md`（「现状分析 → 涉及范围」、「接口与数据流 → 4. 主流程时序图 & 5. 模型可见上下文影响」）；对应基线 `packages/dsh-integration/src/knowledge/document-memory.ts:86-115`、`packages/cli-runtime/src/runtime/cli-main-runtime.ts:438-455, 1776-1779`。
- **证据**：
  - DSH 通过回扫原生 `session.deriveMessages()` 至最近 `compact-checkpoint` 实现同窗去重；外部 CLI 无原生 checkpoint 且存在 15 分钟休眠重建进程与节点重启场景。当前 `cli-main-runtime.ts` 仅有内存字段 `slot.memoryNotice`（且会被任意普通轮次在 `<nano-runtime-context>` 中消费清空）。`design.md` 未定义 `<updated-formal-memory>` 与 `<proactive-policy>` 的已注入指纹/哈希保存在何处（`sessions` 表还是 `dreaming_state`）、驱动进程休眠重建（新 provider session）或热切换后是否重置、以及与既有 `<memory_update>` 通知的关系。
  - 同时，`design.md` 未定义外部 CLI `lastActivityAt` 在节点重启后的持久化恢复来源（当前 `cli-main-runtime.ts:517` 仅读内存 `sessions.get(sid)?.lastActivityAt`），以及“前台忙碌”的判定范围（仅本 Agent 活跃/排队的运行轮次，还是跨 Agent 共享）。
- **未修后果**：可能导致每次 `proactive_review`/`proactive_nightly` 重复注入整份 `MEMORY.md` 造成上下文膨胀或休眠后漏注；节点重启后若 `lastActivityAt` 回退为 `undefined` / `activationAt`，刚结束对话重启就会绕过 30 分钟安静门禁。
- **修订要求**：明确外部 CLI 主动唤醒增量标签的持久化去重字段（如按 `sessionId` + `cliSessionId` 记录最近注入的 `memoryHash` / `policyHash`）、与 `<memory_update>` 的去重分工，并明确 `lastActivityAt` 在冷启动/重启后从 `cli-ledger.sqlite3` 最近真实用户/对话事件时间恢复以及前台忙碌判定口径。

#### `R1-W2` [WARNING] DSH 启动前失败 `DreamingRun` 未覆盖 `descendants.ts` 与原生轨迹入口边界，且外部 CLI 多批次失败与观察池清空写回语义未闭合

- **位置**：`design.md`（「现状分析 → 涉及范围」、「关键决策 3 & 4」、「接口与数据流 → 4. 主流程时序图」）；对应基线 `packages/dsh-integration/src/descendants.ts:174-200, 283-315`、`packages/dsh-integration/src/knowledge/dreaming.ts:874`、`packages/cli-runtime/src/knowledge/cli-dreaming-runner.ts:1240-1305`。
- **证据**：
  1. **DSH 启动前失败链路**：`packages/dsh-integration/src/index.ts:1760` 的 `session.work.child` 委托 `descendantReader.eventPage()`，而 `descendants.ts:292-298` 在 `persistence.stat(id)` 为空时会继续执行 `ctx.sessionQuery.observeSession(id)` 并抛出 `SESSION_QUERY_SESSION_NOT_FOUND`；仅改 `index.ts` 若未协调 `descendants.ts`（及 `targets` / `maintenanceChild` 标识预启动失败运行），`knowledge.ts` 的 `projectDreamingEvents` 会因 `childSynced === false` 拒写 `host_receipt` 与 `turn_end`。此外，对无持久 DSH 会话文件的启动前失败条目，还需明确用户若在 Web Work 点击「查看 Dreaming 轨迹」时的预期降级行为（与既有 `尚无可查看执行` 契约一致，不产生未处理错误）。
  2. **外部 CLI 多批次与观察池清空回写**：`design.md` 在涉及范围提及“多批次连续整理”，但未说明多批次循环在“首批已落盘、后续批次失败/超时”时的状态收口（不得推进 `lastCompletedCycle`，保留已提交批次与游标，`failures++` 并写失败/部分完成记录）及手动触发 `requestPending` 续跑边界；决策 4 也未明确模型在沙箱中将最后一条观察项晋升后**删除或清空** `stage/memory/knowledge/proactivity-signals.md` 时，须将 SQLite `proactivity_signals_md` 显式置空/更新为 `null`（避免旧值残留复活），且严禁将其写入正式 `memory/` 目录或产出 `knowledge.facts`。
- **未修后果**：DSH 启动前失败记录可能仍无法投影出回执与失败状态；外部 CLI 观察池晋升清空后会出现旧观察项幽灵复活并重复晋升，或多批次部分失败后误标当夜完成导致剩余积压丢失。
- **修订要求**：将 `packages/dsh-integration/src/descendants.ts` 纳入改动范围并写清预启动失败 `DreamingRun` 在 `eventPage`/`targets`/轨迹查看上的降级契约；补全外部 CLI 多批次循环状态机约束及 `proactivity_signals_md` 删除/清空回写不变量。

#### `R1-W3` [WARNING] 随包内置说明与 `memory_maintenance(status)` 一致性核对不足，且外部 CLI Dreaming 整合上下文存在路径锚点与缺失 `ROLE.md` 缺口

- **位置**：`design.md`（「现状分析 → 涉及范围」、「接口与数据流 → 5. 模型可见上下文影响」、「Milestones → M1 范围与退出标准」）；对应基线 `packages/cli-runtime/src/runtime/cli-main-runtime.ts:2193-2196`、`packages/cli-runtime/src/knowledge/cli-dreaming-runner.ts:986-993`、`packages/personal-assistant/assets/skills/nanoassistant-docs/references/{skills-tools-memory.md,troubleshooting.md}`、`docs/specs/gateway/agent-capabilities.md:1406-1437`。
- **证据**（含 `agent-context-review` 设计模式核验）：
  1. **缺失 `ROLE.md` 注入**：`docs/specs/gateway/agent-capabilities.md:1421` 明确要求“后续主 Agent 请求及新开始的 Dreaming 整合消费同一份已保存约定（`ROLE.md`）”。DSH `dreaming.ts:808-821` 会在 `<main_agent_background>` 中注入 `<role_content>`，但基线 `cli-dreaming-runner.ts:986-993` 仅传 `<agent_id>`、`<role>`、`<bound_administrator>`，完全未读取或注入 `ROLE.md`；`design.md` 第 5 节也漏掉了该项对齐。
  2. **观察池沙箱路径锚点风险**：DSH `dreaming.ts:1025` 将正式路径 `join(library.root, 'knowledge/proactivity-signals.md')` 写入提示，而外部 CLI 整合运行在临时沙箱 `stageMemoryDir` 下。`design.md` 未明确外部 CLI 注入 `<proactivity_signals>` / `<proactivity_policy>` 时必须使用沙箱路径（或相对路径 `knowledge/proactivity-signals.md`）而非 `<agentHome>/memory/...`，否则模型可能按绝对路径直接往正式 `<agentHome>/memory/` 写入观察池，破坏前台物理隔离或绕过沙箱校验。
  3. **`memory_maintenance(status)` 与随包说明书口径漂移**：基线 `nanoassistant-docs/references/skills-tools-memory.md:53` 与 `troubleshooting.md:27` 明确引导模型和用户通过 `memory_maintenance(action="status")` 的 `maintenance.backlog` 判断积压与阻断；但外部 CLI `cli-main-runtime.ts:2193-2196` 仅返回 `{ status: 'busy' | 'ready', agent_id, automatic }`，不含 `backlog` 或最近阻断/退避状态。
- **未修后果**：外部 CLI Dreaming 整理长期记忆时缺少用户确认的 `ROLE.md` 角色背景、或在提示路径引导下误写沙箱外路径；同时模型按随包说明书调用 `memory_maintenance(status)` 查询外部 CLI 助手积压/故障时得不到可用状态。
- **修订要求**：在 `design.md` 第 5 节与 `M1` 中补入：(1) 外部 CLI `CliDreamingRunner` 读取并向 `<main_agent_background>` 注入有界 `ROLE.md` `<role_content>`（与 DSH 对齐）；(2) 明确外部 CLI 整合上下文中全部记忆/观察池/策略路径均严格指向沙箱目录（相对路径或 `stageMemoryDir`）；(3) 对齐外部 CLI `memory_maintenance(action="status")` 的结构化积压/周期/阻断状态返回，并在实施时核对同步 `nanoassistant-docs/references/` 中外部 CLI 限流/失败口径。

### Recommendations

#### `R1-R1` [Recommendation] DSH 源流边界与冻结共享单一状态机

- **位置**：`design.md`（「关键决策 2」），`packages/dsh-integration/src/knowledge/{memory-source-view.ts,memory-sources.ts}`。
- **建议**：`safeBoundary()`、`qualifiedEvents()`、`MemorySources.freeze()` 与 `MemorySources.children()` 都需要识别 `assistant/message` 声明的 `tool-call` 集合（含 `toolName`）及 `turn/end` / 新 `turn/start` 已关闭轮边界。建议在 `memory-source-view.ts` 中抽取一个轻量纯辅助状态机供上述四处复用，确保 `freezeTarget()` 算出的 `through` 与 `freeze()` 实际推进的 `through` 在任何异常事件组合下严格一致，避免出现 `freezeTarget` 放行但 `freeze` 仍报 `Unpaired result` 的内部不一致。


### Author Resolutions

- `R1-C1` — **accepted**: 已核实 `origin/develop:packages/personal-assistant/src/global-agent.ts:1659` 确实存在 `this.personalAllowedSources.get(...) ?? await this.refreshPersonalSources(...)` 缓存短路缺陷。已将 `packages/personal-assistant/src/global-agent.ts` 纳入 `design.md`（涉及范围、可复用能力、关键决策 3、主流程时序图与 M1 范围/退出标准），要求 `includePendingTaskContext: true` 分支对 PA 无条件先执行 `await this.refreshPersonalSources(personalConfig)`；并明确 `runtime-product-bridge.ts` 携带可信 `SessionBinding`、`ownerId`、`operationId`/`callId` 调用 `globalProduct`。
- `R1-C2` — **accepted**: 已核实 `agent-configuration-service.ts` 跨分区启停时序与 `transition` 分支，以及 `runtime-control-rpc.ts`/`runtime-partitions.ts` 契约落点。已在 `design.md`（涉及范围、关键决策 6、接口与数据流 §1–2、五端对齐矩阵 iOS 说明、风险与 M1 范围/退出标准）及 `specs/gateway/agent-capabilities.md` 补全两阶段热切换时序（`apply` 前导出、`apply` 后且 `reclaimDormantOrdinary()` 前导入 + 冷启动 `maintenance/dreaming-handoff.json` 兜底）、统一覆盖 `!transition` 与 `transition`、`DSH → CLI → DSH` 往返合并规则（保留 `protocol: 2` / `streams`），并补入 RPC 契约与路由落点。
- `R1-C3` — **accepted**: 已核实 `origin/develop:docs/specs/im/agent-work.md:286-305` 与 `packages/personal-assistant/src/knowledge.ts:44-46`。已修正 `specs/im/agent-work.md` 锚定 canonical 标题 `系统维护保留独立可回溯轨迹` 并完整保留原有 3 个 Scenarios；已在 `specs/gateway/agent-capabilities.md` 补回外部 CLI 乐观并发冲突保护与 2 轮有界自动纠错/清理沙箱保证；并全文档对齐 `single_thread` 边界（Work Dreaming 列表面向既有拥有 Work 视图的 Global/PA 助手，`single_thread` 持久化失败/退避状态并通过 `memory_maintenance(action="status")` 可查，不越界改动 `knowledge.ts`）。
- `R1-C4` — **accepted**: 已核实 `cli-main-runtime.ts:1784` 消费后直接删除 `passive_task_context` 且未入 `events` 表。已在 `design.md`（涉及范围、关键决策 5、接口与数据流 §6、M1 范围/退出标准）及 `specs/gateway/agent-capabilities.md` 补全双路径闭环：消费 `passive_task_context` 时先持久化为可信 `task-context` 系统事件写入 `events` 表，且通过 `memory.sources.refresh({ taskReads })` 获取宿主权威 `{ messageId, ref, human }[]`，统一按原始 `messageId` UUID 去重、绝不凭聊天正文冒充人类拍板。
- `R1-W1` — **accepted**: 已在 `design.md` 接口与数据流 §3 与 §7 中明确 `cli-ledger.sqlite3` `sessions` 表新增幂等列（`last_wake_memory_hash`、`last_wake_policy_hash`、`last_wake_cli_session_id`）实现跨休眠/重启准确的同窗去重及与 `<memory_update>` 的分工；明确 `lastActivityAt` 跨重启自 `cli-ledger.sqlite3` 最近业务事件时间恢复，并明确单 Agent 粒度的前台忙碌判定口径。
- `R1-W2` — **accepted**: 已将 `packages/dsh-integration/src/descendants.ts` 纳入 `design.md`（涉及范围、关键决策 3、M1 范围/退出标准），明确 `MaintenanceChildInfo.prelaunchFailed` 与 `eventPage` 空持久页及原生轨迹温和降级；在接口与数据流 §5 与关键决策 4 中补全外部 CLI 多批次循环部分失败收口规则、手动 `requestPending` 边界及观察池删空时显式置空 SQLite `proactivity_signals_md = null`（不写正式 `memory/`、不发 `knowledge.facts`）的不变量。
- `R1-W3` — **accepted**: 已在 `design.md`（涉及范围、可复用能力、关键决策 4、接口与数据流 §5 & §7、M1 范围/退出标准）与 `specs/gateway/agent-capabilities.md` 中补齐外部 CLI Dreaming 注入 `ROLE.md` `<role_content>`、整合上下文全部记忆/观察池/策略路径严格锚定沙箱目录（绝不传 `<agentHome>/memory/...` 绝对路径）、对齐 `memory_maintenance(action="status")` 结构化积压/退避/错误返回字段，并同步核对随包说明书。
- `R1-R1` — **accepted**: 已采纳，在 `design.md`（涉及范围、架构总览、关键决策 2、接口与数据流 §4、M1 退出标准）明确于 `memory-source-view.ts` 抽取单一纯状态机 `createBoundaryTracker()` 供 `safeBoundary`、`qualifiedEvents`、`freeze` 与 `children` 共用。


---

## Round 2

### Metadata

- **reviewer**: Independent Design Reviewer (Gate 2 subagent `5f2d4e5b`)
- **reviewer target**: `docs/changes/feat-1176-unified-harness-dreaming/`（`design.md`、`specs/gateway/agent-capabilities.md`、`specs/im/agent-work.md` 及 Round 1 `Author Resolutions`；基线对照 `origin/develop` @ `dd9f9c1a6`）
- **review_mode**: `delta`
- **mode_reason**: 本轮基于 Round 1 的全部 `Author Resolutions` 对有界设计增补与两份 delta-spec 修订执行增量复审（涵盖 PA 来源刷新去缓存短路、两阶段热切换 Handoff 与新增内部控制 RPC、外部 CLI `passive_task_context` 落盘与 `taskReads` 宿主核验、预启动失败 `descendants.ts` 降级、主动唤醒去重与跨重启 `lastActivityAt`、以及 `ROLE.md`/沙箱路径锚定/`memory_maintenance(status)` 对齐），并核查所有波及面与 `./scripts/docs-check`。
- **started_at**: `2026-12-26T18:11:05+09:00`
- **completed_at**: `2026-12-26T18:12:10+09:00`
- **duration**: `1m05s (65s)`

### Verdict

**Approved** — `0 CRITICAL / 0 WARNING`

Round 1 全部 4 项 CRITICAL、3 项 WARNING 及 1 项 Recommendation 均已扎实闭环，新增改动与波及边界均已对照 `origin/develop` 真实代码接线及 canonical specs 核实无新缺陷，`./scripts/docs-check` 通过，方案具备进入实施阶段的条件。

### Coverage 与证据

1. **本轮变化与波及面核验（`origin/develop` @ `dd9f9c1a6`）**：
   - **PA 来源刷新链路**：核对 `design.md` 涉及范围、关键决策 3、时序图与 M1 范围，已纳入 `packages/personal-assistant/src/global-agent.ts` 消除 `includePendingTaskContext: true` 分支的 `personalAllowedSources` 缓存短路（无条件先执行 `refreshPersonalSources`，fail-closed 报错），并明确 `runtime-product-bridge.ts` 携带可信 `SessionBinding`/`ownerId`/`operationId`/`callId` 调用 `globalProduct`。
   - **两阶段热切换 Handoff 与新增 RPC**：核对 `design.md` 关键决策 6、接口 §1–2、五端对齐矩阵（iOS 说明）与 M1 范围，已补全 `packages/product-contracts/src/runtime-control-rpc.ts` 与 `apps/node/src/runtime-partitions.ts` 契约/路由，清晰区分 Phase 1（`apply` 前、`unregisterAgent` 与 DSH 回收前导出）与 Phase 2（`apply` 后、`reclaimDormantOrdinary()` 前导入 + 冷启动 `maintenance/dreaming-handoff.json` 兜底），覆盖 `!transition` 与 `transition` 两条路径及 `DSH → CLI → DSH` 往返合并（保留 `protocol: 2` / `streams`）。
   - **外部 CLI 任务拍板双路径与宿主权威去重**：核对 `packages/personal-assistant/src/inbox.ts:1021-1033` 与 `packages/cli-runtime/src/runtime/cli-main-runtime.ts:2553-2575`，确认 `cli-main-runtime` 传入 `product.call` 的 `sessionId`/`callId` 与账本记录同源，可直接对接 `inbox.taskReadSignals(agentId, calls)`；同时 `passive_task_context` 消费前落入 `events` 表，统一按原始 `messageId` 去重、禁正文冒充，设计闭环完整。
   - **外部 CLI 唤醒去重、跨重启活跃时间、多批次与观察池清空写回**：核对 `design.md` 关键决策 4 与接口 §3、§5、§7，`sessions` 表幂等增列 `(last_wake_memory_hash, last_wake_policy_hash, last_wake_cli_session_id)` 覆盖 15 分钟休眠重建与重启、`lastActivityAt` 跨重启自 `latestBusinessEventTime` 恢复、单 Agent 前台忙碌口径清晰、多批次部分失败不推进 `lastCompletedCycle`、删空观察池显式置 `proactivity_signals_md = null` 且不写正式 `memory/` 或 `knowledge.facts`。
   - **DSH 预启动失败与 `descendants.ts` 链路**：`packages/dsh-integration/src/descendants.ts` 已纳入改动，`MaintenanceChildInfo.prelaunchFailed` 与 `eventPage` 空持久页及原生轨迹温和降级闭合了 `knowledge.ts` `childSynced` 约束；`createBoundaryTracker()` 单一状态机统一了 `safeBoundary`/`qualifiedEvents`/`freeze`/`children`。
   - **模型可见上下文与随包说明（`agent-context-review` 设计模式）**：`ROLE.md` `<role_content>` 注入、整合上下文全沙箱路径锚定（不传 `<agentHome>/memory/...` 绝对路径）、`memory_maintenance(action="status")` 结构化返回与 `nano-memory` / `nanoassistant-docs` 同步均已闭环。
   - **Delta-spec 与完整性检查**：核对 `origin/develop:docs/specs/im/agent-work.md:286` 与 `docs/specs/gateway/agent-capabilities.md:1118`，两份 delta-spec 的 canonical Requirement 标题完全精确匹配，原仍适用 Scenarios 完整保留，Global/PA 与 `single_thread` 失败呈现边界在 `design.md` 与两份 delta-spec 之间完全一致；现场运行 `./scripts/docs-check` 通过（`documentation integrity passed: 264 maintained Markdown sources, 77 required routes`）。
2. **未受影响项沿用证据（`retained_from: Round 1`）**：
   - 跨包依赖方向与 `SPEC.md` 架构红线（`packages/cli-runtime` 零 DSH 依赖、`packages/dsh-integration` 单向复用 `@nano/cli-runtime`、`packages/product-contracts` 仅承载内部控制 RPC schema 未破坏客户端边界）：`retained_from: Round 1`，本轮新增模块未改变依赖方向。
   - 用户约束（Q1–Q3 零聊天告警、零 Work 常驻告警栏、不越界处理短引用分裂与单晚 token 预算上限）、原型与不录屏判定、无一次性部署迁移评估、以及 Group 1/Group 2 审查安排防降级要求：`retained_from: Round 1`，本轮修订均保持一致并在 M1 退出标准中进一步强化了可验性。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核验位置与证据 | 状态 |
|---|---|---|---|
| `R1-C1` | accepted | `design.md` 涉及范围、可复用能力、关键决策 3、时序图、M1 及 `specs/gateway/agent-capabilities.md`：已纳入 `packages/personal-assistant/src/global-agent.ts` 修复缓存短路并明确可信 `binding` 调用契约。 | **closed** |
| `R1-C2` | accepted | `design.md` 涉及范围、关键决策 6、接口 §1–2、五端对齐矩阵 iOS 说明、M1 及 `specs/gateway/agent-capabilities.md`：已补全两阶段热切换时序、冷启动 `dreaming-handoff.json` 兜底、`!transition`/`transition` 双分支、`DSH → CLI → DSH` 往返合并及 `runtime-control-rpc.ts`/`runtime-partitions.ts` 契约与路由。 | **closed** |
| `R1-C3` | accepted | `specs/im/agent-work.md` 已锚定 canonical 标题 `系统维护保留独立可回溯轨迹` 并保留原 3 个 Scenarios；`specs/gateway/agent-capabilities.md` 已补回乐观并发与 2 轮纠错/清理沙箱保证；全文档统一 `single_thread` 走 `memory_maintenance(status)`、Global/PA 走既有 Work Dreaming 记录；`./scripts/docs-check` 通过。 | **closed** |
| `R1-C4` | accepted | `design.md` 涉及范围、关键决策 5、时序图、M1 及 `specs/gateway/agent-capabilities.md`：已明确 `passive_task_context` 消费前落盘至 `events` 表，并经 `memory.sources.refresh({ taskReads })` 获取宿主权威 `{messageId,ref,human}` 统一按原始 `messageId` 去重、禁正文冒充（已核实 `inbox.ts:1021-1033` 与 `cli-main-runtime.ts:2553-2575` `callId` 同源）。 | **closed** |
| `R1-W1` | accepted | `design.md` 接口 §3、§7 与 M1：已明确 `sessions` 表 3 个幂等唤醒去重列与 `<memory_update>` 分工、`lastActivityAt` 跨重启自账本最近业务事件恢复及单 Agent 前台忙碌口径。 | **closed** |
| `R1-W2` | accepted | `design.md` 涉及范围、关键决策 3 & 4、接口 §5 与 M1：已纳入 `packages/dsh-integration/src/descendants.ts` 预启动失败空页与原生轨迹温和降级，补全外部 CLI 多批次部分失败收口规则及观察池删空置 `null` 不变量。 | **closed** |
| `R1-W3` | accepted | `design.md` 涉及范围、可复用能力、关键决策 4、接口 §5 & §7、M1 及 `specs/gateway/agent-capabilities.md`：已补齐 `ROLE.md` `<role_content>` 注入、全沙箱路径锚定、结构化 `memory_maintenance(status)` 及随包说明同步清单。 | **closed** |
| `R1-R1` | accepted | `design.md` 关键决策 2、接口 §4 与 M1：已明确在 `memory-source-view.ts` 抽取单一纯状态机 `createBoundaryTracker()` 供 4 处共用。 | **closed** |

### Issues

无（`0 CRITICAL / 0 WARNING`）。

### Recommendations

#### `R2-R1` [Recommendation] 外部 CLI `taskReads` 采集须同时覆盖 `inbox(action="read")` 与 `read_messages`

- **位置**：`design.md`（「关键决策 5」），`packages/cli-runtime/src/ledger/dreaming-sources.ts`。
- **建议**：核对 `packages/personal-assistant/src/inbox.ts:1021-1033` 可知，`inbox.taskReadSignals(agent, calls)` 同时关联 `reads`（来自 `inbox(action="read")`）与 `query_reads`（来自 `read_messages`）两张表。实施时在 `dreaming-sources.ts` 中请对齐 DSH `dreaming.ts:525` 的判定方式，对**同时包含 `inbox(action="read")` 与 `read_messages`** 且结果正文含 `task_graph` 的工具调用统一收集 `{ sessionId, callId }` 传入 `memory.sources.refresh({ taskReads })`，避免仅收集 `read_messages` 而漏掉经 `inbox` 读入的宿主权威任务信号。

#### `R2-R2` [Recommendation] `CLI → DSH` 切换清空 `proactivity_signals_md` 注意与 `unregisterAgent` 关闭账本的顺序

- **位置**：`design.md`（「关键决策 6」），`apps/node/src/agent-configuration-service.ts`。
- **建议**：在 `CLI → DSH` 切换流程中，若 Phase 1 已调用 `unregisterAgent(next.agentId)` 关闭了 `cliMainRuntime` 持有的 SQLite 句柄，Phase 2 在 `MemoryDocuments.apply()` 写回 `knowledge/proactivity-signals.md` 成功后清空 SQLite 副本时，注意采用受控短生命周期 `HostEventLedger` 更新或在写回成功后再关闭句柄，确保不触发“已关闭数据库句柄写入”异常且保持崩溃安全（先落盘正式文件，再清 SQLite 副本）。


### Author Resolutions

- `R2-R1` — **accepted**: 实施提示已记录，M1 实施 `dreaming-sources.ts` 采集 `taskReads` 时将同时覆盖 `inbox(action="read")` 与 `read_messages`（结果含 `task_graph`）两类调用的 `{ sessionId, callId }`，与 DSH `dreaming.ts:525` 和 `inbox.ts:1021-1033` 完全对齐。
- `R2-R2` — **accepted**: 实施提示已记录，M1 实施 `CLI → DSH` 切换清空 SQLite `proactivity_signals_md` 时将在正式 `MemoryDocuments.apply()` 落盘确认后、经受控短生命周期 `HostEventLedger` 或在关闭账本句柄前完成清空，保证崩溃安全且不触碰已关闭句柄。
