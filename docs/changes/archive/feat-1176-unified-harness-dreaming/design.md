# feat-1176: 全 Harness 统一可靠的 Dreaming 记忆整理 — 技术方案

> 对齐: [spec.md](spec.md)（已收口）

## Changelog

## 现状分析

### 涉及范围

基于最新基线 `origin/develop`（`dd9f9c1a6`），本次改动落在以下核心模块：

- **`packages/product-contracts/src/runtime-control-rpc.ts`**（节点与运行时内部控制契约）：
  - 新增 `knowledge.dreaming.handoff.export` 与 `knowledge.dreaming.handoff.import` 内部 stdio 控制 RPC 的 Zod 输入/输出定义（仅节点↔运行时私有控制面，不涉及 IM 客户端协议）。
- **`packages/cli-runtime/src/knowledge/`**（共享无 DSH 依赖知识层 + 外部 CLI Dreaming 执行器）：
  - 新增 `dreaming-schedule.ts`：统一 Dreaming 调度、时区槽位、指数退避、最小增量攒批延后、初始空记忆判别与 `proactive_nightly` 前置门控的纯 TypeScript 控制面，供 DSH 与外部 CLI/ACP 共用。
  - 修改 `cli-dreaming-runner.ts`：接入共享调度控制面与持久化周期状态、PA 来源自动刷新与宿主权威任务读取信号（`pendingTaskContext` + `taskReads`）、多批次连续整理、主动性观察池（`knowledge/proactivity-signals.md`）沙箱维护与清空写回、`ROLE.md` `<role_content>` 注入、全沙箱路径锚定、启动前阻断与故障的 Work 失败记录落盘，以及结构化 `status()` 查询。
  - 修改 `packages/cli-runtime/src/index.ts`：导出共享调度控制面与热切换辅助接口。
- **`packages/cli-runtime/src/ledger/`**：
  - 修改 `event-ledger.ts`：在 `<agentHome>/cli-ledger.sqlite3` 中新增 `dreaming_state` 表（持久化调度状态、已整合任务上下文去重 ID、`proactivity_signals_md` 私有观察池正文），并在 `sessions` 表按幂等 `ALTER TABLE` 增补主动唤醒同窗去重列（`last_wake_memory_hash`、`last_wake_policy_hash`、`last_wake_cli_session_id`）及提供最近业务事件时间查询 `latestBusinessEventTime(agentId)`。
  - 修改 `dreaming-sources.ts`：补齐 `send_message` / `send_user_message` 纯交互卡片（`interactive`）与纯附件交付的文本投影，支持读取持久化后的 `task-context` 系统事件与采集 `read_messages`/`task_graph` 工具调用引用（`taskReads`），以及实质 token 估算。
- **`packages/cli-runtime/src/runtime/`**：
  - 修改 `cli-main-runtime.ts`：在 `session.submit` 中接入 `proactive_nightly` 的 Dreaming 前置门控与主动唤醒增量 `<updated-formal-memory>` / `<proactive-policy>` 持久化去重注入；将消费时的 `passive_task_context` 持久化写入 `events` 表避免白天已见拍板丢失；暴露持久化 `lastActivityAt`、前台忙碌判定、结构化 `memory_maintenance(action="status")`、以及热切换 Dreaming 状态交接与 `proactivity-signals.md` 隔离收口。
  - 修改 `prompt-builder.ts`：为全局/PA 前台主会话明确禁止读取 `proactivity-signals.md`（与物理隔离互为纵深防线）。
- **`packages/personal-assistant/src/global-agent.ts`**：
  - 修复 `memory.sources.refresh` 在 `personalConfig && includePendingTaskContext === true` 分支使用 `this.personalAllowedSources.get(...) ?? await this.refreshPersonalSources(...)` 缓存短路的既有缺陷：改为**无条件先执行 `await this.refreshPersonalSources(personalConfig)`**（拉取最新 `pa.sources` 并同步 `knowledge.sources.sync`，刷新失败即 fail-closed 抛错），同时修复 DSH 与外部 CLI 版 PA 在来源变更后缓存过期及 `sourcesPending` 不清零的问题。
- **`packages/dsh-integration/src/knowledge/`、`packages/dsh-integration/src/descendants.ts` 与 `packages/dsh-integration/src/index.ts`**：
  - 修改 `memory-source-view.ts` 与 `memory-sources.ts`：在 `memory-source-view.ts` 抽取单一纯辅助状态机供 `safeBoundary()`、`qualifiedEvents()`、`MemorySources.freeze()` 与 `MemorySources.children()` 共用；识别 `assistant/message` 已声明但未触发 `tool/call` 的官方中断工具结果（`TOOL_NOT_STARTED`），处理已关闭历史轮次的未闭合工具调用异常，并消除“存在后续已完结步骤却静默返回 `no_eligible_increment`”的假绿灯。
  - 修改 `dreaming.ts` 与 `dreaming-state.ts`：复用 `@nano/cli-runtime` 的共享调度与门控函数；在启动前失败（来源刷新失败、`sourcesPending`、源流阻断、模型容量不可用等）时持久化并发布带 `childSessionId = dreaming-<runId>`、可读原因 `summary` 与 `identityRecorded: false` 的失败 `DreamingRun` 到 Work；接入 `knowledge.dreaming.handoff.export` / `import` 与冷启动 `maintenance/dreaming-handoff.json` 兜底合并，支撑 `DSH ↔ CLI` 往返热切换连续性。
  - 修改 `descendants.ts` 与 `index.ts`：`MaintenanceChildInfo` 增补 `prelaunchFailed?: boolean`，在 `eventPage` 遇到无持久会话文件的预启动失败 `DreamingRun` 时直接返回合法空持久页（避免 `observeSession` 抛 `SESSION_QUERY_SESSION_NOT_FOUND`），使 `knowledge.ts` 正常落盘回执与 `turn_end`；原生轨迹入口对无持久会话文件的预启动失败条目按既有“尚无可查看执行”温和降级，不抛未处理错误。
- **`apps/node/src/`**：
  - 修改 `runtime-product-bridge.ts`：为 `CliDreamingRunner` 接入 `ownerTimezone`、前台忙碌与跨重启活跃时间源、`refreshSources` 与 `queryTaskReadSignals`（通过可信 `SessionBinding`、`ownerId` 与唯一 `operationId`/`callId` 复用 `globalProduct` 的 `memory.sources.refresh`）、`pausedReason`（替代静默跳过），并将轮询间隔从 10 分钟对齐为 1 分钟（未到窗口零 LLM 开销）。
  - 修改 `runtime-partitions.ts`：路由 `knowledge.dreaming.handoff.export` 与 `knowledge.dreaming.handoff.import` 到对应 agent 分区。
  - 修改 `agent-configuration-service.ts`：在 `!transition` 与 `transition` 两条热切换分支中统一执行两阶段 Dreaming Handoff（`configuration.apply` 前导出源状态、`configuration.apply` 后且在 `reclaimDormantOrdinary()` 前导入目标分区/兜底文件），协同搬运 `proactivity-signals.md` 与周期/去重状态。
- **随包内置说明（核对与同步）**：
  - 核对并同步 `packages/personal-assistant/assets/skills/nano-memory/SKILL.md` 与 `packages/personal-assistant/assets/skills/nanoassistant-docs/references/{skills-tools-memory.md,troubleshooting.md,web-im-and-agents.md}`：确保全引擎统一的 `memory_maintenance(status)`、观察池边界与外部引擎限流/失败口径无漂移。

### 既有约束

1. **包依赖红线（`SPEC.md` & `tests/contract/test_runtime_dependency_contract.py`）**：
   - `packages/cli-runtime` 仅依赖 `@nano/product-contracts` 与纯 Node/第三方非 DSH 库，严禁 import `@deepseek-ai/*`、PA、Channels、IM 或 Node。
   - 仅 `packages/dsh-integration` 通过已声明的公开 exports 接入 DSH，并允许直接复用 `@nano/cli-runtime` 公开导出（当前 `packages/dsh-integration/src/knowledge/memory-documents.ts` 已直接 `export * from '@nano/cli-runtime'`）。
   - 不新增第二套 Agent Loop，不新增内核 HTTP 服务。
2. **用户明确的产品范围与 UI 边界（`spec.md` Q1–Q3）**：
   - 不向任何聊天发送 Dreaming 异常告警或提醒。
   - 不在 Work 页新增固定常驻的“上次 Dreaming 失败/状态”横幅或独立状态面板；仅复用既有 Work Dreaming 执行记录条目呈现失败/部分完成状态与可读原因。
   - 本 unit 不处理禅记忆短引用身份分裂、单晚 Dreaming token 预算上限策略，也不修改用户生产数据目录。
3. **Work 投影现有契约与 `single_thread` 边界（`packages/personal-assistant/src/knowledge.ts`）**：
   - `knowledge.ts:43-46` 限定 Work Dreaming 投影面向既有拥有 Work 视图的 `global` 模式（含 PA）助手，且要求每条 `review` 均存在 `review.childSessionId`，先调用 `session.work.child`（经 `descendants.ts` `eventPage`）返回 `childSynced === true` 后才追加 `host_receipt` 与 `turn_end`（含 `status`、`summary`、`workMetrics`）。
   - `single_thread` 助手在产品契约中不拥有 Global Work 视图（见 `nanoassistant-docs/references/web-im-and-agents.md`）；其 Dreaming 同样遵循源流韧性、禁假绿灯与统一调度/退避，失败记录持久化于运行时存储并通过 `memory_maintenance(action="status")` 可查，不越界改动 `knowledge.ts` 或为 `single_thread` 新造 Work 视图。
4. **物理隔离约束（`docs/specs/gateway/agent-capabilities.md`）**：
   - 全局/PA 前台主会话与工作子会话不可读取或通过命令行/搜索发现 `knowledge/proactivity-signals.md`；`_index.md` 与 `MEMORY.md` 严禁链接该文件；`single_thread` 主体禁止存在该文件。

### 可复用能力

| 已有模块 | 当前能力 | 处置 | 理由 |
|---|---|---|---|
| `packages/cli-runtime/src/knowledge/memory-documents.ts` | 完整实现正式记忆读写、Git 提交、`consolidationIssues()`（含 `proactivity-signals.md` 4,000 码元/20 条/顶层列表/禁止 H3+/禁止 `MEMORY.md` 链接校验）与 `syncMemoryIndex()` | **直接复用** | DSH 与 CLI 已共享同一实现，无需重复校验逻辑 |
| `packages/cli-runtime/src/knowledge/dreaming-prompts.ts` | 角色化提取与整合提示词（含快慢双速 `proactivity-signals.md` 规则） | **直接复用** | 提示词本身已完整覆盖观察池规则，仅需解除 `CliDreamingRunner` 沙箱覆写禁令并补齐沙箱路径锚定 |
| `packages/cli-runtime/src/knowledge/memory-index.ts` | 0-LLM `_index.md` 生成与 `buildCompactDreamingIndexPreview()` | **直接复用** | 补充注入 CLI Dreaming 首轮 `<memory_index>` |
| `packages/cli-runtime/src/knowledge/role-document.ts` | `roleDocument()` 读取 `<agentHome>/ROLE.md` 并受 `roleLimit` 约束 | **直接复用** | 补齐外部 CLI Dreaming 的 `<role_content>` 注入 |
| `packages/product-contracts` (`DEFAULT_DREAMING_SCHEDULE`, `isHumanProposalDecision`) | 统一默认参数（`nightlyHour=3`, `quietMs=30m`, `minSourceTokens=2000`, `maxDeferDays=3`）与人类拍板判别 | **直接复用** | 避免在多处硬编码阈值 |
| `packages/personal-assistant/src/global-agent.ts` (`memory.sources.refresh`) | PA 来源刷新、待审核刷盘、`taskContext.peekPendingForDreaming` 与 `inbox.taskReadSignals` | **修复后复用** | 修复 `includePendingTaskContext: true` 分支的 `personalAllowedSources` 缓存短路缺陷后，供 DSH 与外部 CLI 共用 |
| `packages/dsh-integration/src/knowledge/dreaming.ts` 中的时区槽位/延后/退避纯函数 | 已被 DSH 生产验证的 `03:00` 锚点、休眠补跑与攒批逻辑 | **抽取共享** | 上移至 `@nano/cli-runtime` 的 `dreaming-schedule.ts`，由 DSH 与 CLI 共同调用 |
| `packages/personal-assistant/src/knowledge.ts` 与 `apps/im-server/src/work-records.ts` | 既有的 Global/PA Dreaming Work 记录投影与前端展示 | **直接复用** | 无需新增任何前端组件或 IM 接口即可在既有 Dreaming 记录中呈现失败与原因 |

### 相关历史

- `feat-948`（`c9638eff6` / `1f584e512`）：建立外部 CLI Dreaming 来源账本校验与分页去重，当时为快速隔离将 `knowledge/proactivity-signals.md` 放入 `FORBIDDEN_STAGE_FILES` 且使用内存 `lastRunCycle` + UTC 日期触发。
- `bugfix-1082`（`d1040208c` / `d31ac2f72`）：统一 DSH 与外部 CLI 的 Dreaming Work 详情投影（`dreaming-receipt`、工具调用、校验修复反馈）并加入 1 小时总超时 watchdog。
- `bugfix-1172`（PR #960）：修复节点工作记录清理与 Dreaming 历史回填问题，与本单互补。

## 架构总览

将分散在 DSH 与外部 CLI 两套实现中的 Dreaming 调度、退避、攒批、门控与状态语义收敛为**一层共享控制面 + 两个薄适配器**，同时在 DSH 源流扫描器中以单一状态机修复中断/坏步边界，修复 PA 来源刷新缓存旁路，并在外部 CLI 账本层补齐任务拍板持久化、观察池物理隔离与失败落盘。

```mermaid
flowchart TB
  subgraph Node["apps/node（宿主桥接）"]
    RPB["runtime-product-bridge.ts\n1min tick / ownerTimezone / refreshSources & taskReads / pausedReason"]
    ACS["agent-configuration-service.ts\n两阶段 DSH ↔ CLI 热切换交接（含 transition）"]
    PA["packages/personal-assistant\nGlobalAgent (修复缓存旁路的 memory.sources.refresh)\nKnowledgeSync -> Work 投影"]
  end

  subgraph Shared["packages/cli-runtime（无 DSH 依赖共享层）"]
    SCHED["dreaming-schedule.ts（新增共享控制面）\n03:00 时区锚点 / 补跑 / 30m 安静门禁\n2000t·3d 攒批 / 指数退避 / nightlyStatus"]
    DOCS["memory-documents.ts & memory-index.ts & role-document.ts\n正式记忆 Git 原子读写 & 校验 & _index.md & ROLE.md"]
    PROMPTS["dreaming-prompts.ts\n统一提取/整合提示词"]
  end

  subgraph CLI["packages/cli-runtime（外部主引擎适配器）"]
    CLIRUN["cli-dreaming-runner.ts\n多批次沙箱整理 / 观察池暂存与清空回写 / 失败落盘 / status()"]
    LEDGER["event-ledger.ts (cli-ledger.sqlite3)\ndreaming_state + proactivity_signals_md + wake hashes + events(task-context)"]
    CLISRC["dreaming-sources.ts\n文本 + 交互卡片 + 附件 + task-context + taskReads"]
    CLIMAIN["cli-main-runtime.ts\nproactive_nightly 门控 & 持久化唤醒增量记忆 & passive_task_context 落盘"]
  end

  subgraph DSH["packages/dsh-integration（内置主引擎适配器）"]
    DSHRUN["dreaming.ts\n复用共享控制面 / 启动前失败 Work 发布 / handoff RPC"]
    DSHSRC["memory-source-view.ts & memory-sources.ts\n单一边界状态机：TOOL_NOT_STARTED / 已关轮容错 / 禁假绿灯"]
    DSHDESC["descendants.ts & index.ts\nproactive_nightly 门控 / prelaunchFailed work.child 空页"]
  end

  RPB --> CLIRUN
  RPB --> PA
  ACS --> CLIMAIN
  ACS --> DSHRUN
  CLIRUN --> SCHED
  CLIRUN --> DOCS
  CLIRUN --> PROMPTS
  CLIRUN --> LEDGER
  CLIRUN --> CLISRC
  CLIMAIN --> CLIRUN
  DSHRUN --> SCHED
  DSHRUN --> DOCS
  DSHRUN --> PROMPTS
  DSHRUN --> DSHSRC
  DSHDESC --> DSHRUN
  CLIMAIN -.-> PA
  DSHDESC -.-> PA
```

**Before / After 变化**：
- **Before**：DSH 独享完整调度与观察池，但 `safeBoundary` 遇 `TOOL_NOT_STARTED` 即永久冻结且对启动前/阻断故障静默吞掉；PA `memory.sources.refresh({ includePendingTaskContext: true })` 存在缓存短路；外部 CLI 使用内存 UTC 日期 + 10 分钟盲轮询，无时区锚点/安静门禁/攒批/退避/`proactive_nightly` 门控，物理封禁 `proactivity-signals.md` 且与整合提示自相矛盾，消费即删除 `passive_task_context`、缺失 `taskReads` 宿主核验与 `ROLE.md` 注入，丢弃纯卡片/附件发送。
- **After**：DSH 与全部外部 Harness（`codex`、`claude`、`antigravity`、`acp:<slug>`）共用 `dreaming-schedule.ts` 同一套调度、攒批、退避与门控状态机；PA 来源刷新无条件同步最新 `pa.sources`；DSH 通过单一边界状态机正确跨越官方中断工具结果与已关闭轮异常，任何真阻断或启动前失败均在既有 Work Dreaming 记录中留下可读失败状态；外部 CLI 在不暴露磁盘观察池文件的前提下完成 `proactivity-signals.md` 后台自进化、全来源覆盖与宿主权威去重，并与 DSH 实现两阶段热切换无缝衔接。

## 关键决策

### 1. 将 Dreaming 调度、攒批、退避与 `nightlyStatus` 抽取到 `@nano/cli-runtime` 共享模块
**决定**：在 `packages/cli-runtime/src/knowledge/dreaming-schedule.ts` 建立唯一权威的纯 TypeScript 调度控制面，由 `packages/dsh-integration/src/knowledge/dreaming.ts` 与 `packages/cli-runtime/src/knowledge/cli-dreaming-runner.ts` 共同调用。
- **理由**：`packages/dsh-integration` 已合法依赖并重导出 `@nano/cli-runtime`（零反向依赖，完全满足 `SPEC.md` 架构红线），消除两处复制粘贴导致的时区、补跑、攒批与退避语义漂移。
- **拒绝备选**：在 `packages/product-contracts` 中实现复杂状态逻辑（违背契约包仅放类型/常量的职责）；或在 `apps/node` 中新建统一调度器接管 DSH 内部定时（会破坏 DSH 进程内既有 `owners` 存储域与逻辑时钟单测隔离）。
- **风险**：DSH 与 CLI 的底层状态存储介质不同（DSH 为 `dsh-storage-domain`，CLI 为 `cli-ledger.sqlite3`），通过统一的纯数据结构 `DreamingScheduleState` 映射隔离，避免存储耦合。

### 2. DSH 源流边界通过单一纯状态机区分“官方中断未启动工具结果”“已关闭轮未闭合调用”与“真实孤立异常”
**决定**：在 `packages/dsh-integration/src/knowledge/memory-source-view.ts` 抽取单一纯辅助状态机（追踪 `assistant/message` 中的 `tool-call` 声明 `block.id`/`block.name`、`tool/call` 实发集合 `pending` 以及 `turn/start`/`turn/end` 轮次边界），供 `safeBoundary()`、`qualifiedEvents()`、`MemorySources.freeze()` 与 `MemorySources.children()` 四处共用，从结构上保证 `freezeTarget()` 算出的 `through` 与 `freeze()` 实际推进的 `through` 严格一致。
- **理由**：
  1. DSH 官方协议允许并行发出多个 `tool-call` 块后在部分未执行时中断并补写 `tool/result`（`TOOL_NOT_STARTED` / `interrupted-tool-result-*`）。当 `toolCallId` 存在于当前轮次 `assistant/message` 声明的 `declaredCalls` 中时，属于合法中断结果：状态机消费该声明而不中断扫描，`freeze()` 将其作为受控中断工具结果（复用声明的 `toolName`）纳入材料，不报 `Unpaired result`。
  2. 当早先已终结的历史轮次（遇到 `turn/end` 或后续新 `turn/start`）中残留未闭合的 `tool/call` 时，该轮已永久结束：状态机记录 `closed_turn_unclosed_call` 显式缺口并重置该已关闭轮的 `pending`/`declaredCalls`，`freeze()` 输出显式未闭合缺口注记，使后续已完结对话轮次正常进入整理；位于末尾尚未 `turn/end` 的在途轮次仍保持等待不提前切片。
  3. 仅对既不在 `pending` 也不在 `declaredCalls` 中的真正未知孤立 `tool/result` 停止推进，强制写入 `blocked` 并传递至 `target.blocked`；同时在 `freezeTarget()` 强制执行不变量检查：**若流中在 `cursor` 之后且 `<= cutoff` 存在已完结 `step/end`，而 `through <= cursor`，必须记录 `target.blocked` 报错**，彻底消灭“有积压却静默返回 `no_eligible_increment` 并清零 `failures`”的假绿灯。
- **拒绝备选**：各处继续各自维护局部 `pending`/`calls` 副本（极易再次出现 `freezeTarget` 放行而 `freeze` 仍报 `Unpaired result` 的内部不一致）；或一律跳过所有未配对 `tool/result`（会掩盖真实日志截断/损坏）。
- **风险**：极少数历史损坏日志可能首次暴露真实 `target.blocked` 而不再静默吞掉；结合决策 3 的 Work 失败记录呈现，这正是期望的可诊断行为。

### 3. 启动前阻断与故障统一在既有 Work Dreaming 记录中呈现（Global/PA），零聊天告警、零新增常驻栏
**决定**：DSH 与外部 CLI 在真实失败或源流阻断（含 PA `refreshSources` 失败、`sources_pending` 刷新后仍未就绪、`target.blocked`、外部引擎未登录/限流/自定义 ACP 未配置、握手超时、校验失败或写回失败）时，即使尚未启动子模型/子进程，也统一生成一条 `childSessionId = dreaming-<runId>`、`status = 'failed'`（或已有页落盘时 `'partial'`）、`workMetrics = { tool_count: 0, model_request_state: 'none' }` 且带可读原因 `summary` 的 `DreamingRun` 持久化并发布；正常的无新增量、低信息量攒批延后、未到窗口/忙碌跳过则保持静默，不写 Work 记录。
- **理由**：严格满足用户 Q1 与 Q3（不打扰聊天、不在 Work 页新增固定常驻状态栏），并复用既有 Global/PA Work 投影链路，零前端/IM 协议改动。
- **关键衔接细节**：
  - **PA 来源刷新修复**：修复 `packages/personal-assistant/src/global-agent.ts:1659` 在 `memory.sources.refresh({ includePendingTaskContext: true })` 中的缓存短路，改为无条件先执行 `await this.refreshPersonalSources(personalConfig)`，使最新 `pa.sources` 与 `knowledge.sources.sync` 真实生效、失败即 fail-closed 暴露。
  - **DSH 预启动失败投影**：为预启动失败 `DreamingRun` 固定赋值 `childSessionId = dreaming-<runId>`、`identityRecorded = false`；在 `Dreaming.maintenanceChild` 返回 `prelaunchFailed: true`；在 `packages/dsh-integration/src/descendants.ts` 的 `eventPage()` 中当 `maintenance.prelaunchFailed` 且无持久 DSH 会话文件时直接返回空持久页（`{ durable: true, events: [], modelRuns: [], modelVersion: '0', throughSeq: -1, more: false }`），确保 `knowledge.ts` `childSynced === true` 并顺利落盘 `host_receipt` 与 `turn_end`；用户若对无持久文件的该条目点击「查看 Dreaming 轨迹」，按既有“尚无可查看执行”温和降级，不抛 500。
  - **外部 CLI 认证/限流阻断**：由 `CliDreamingRunner` 接收 `pausedReason` 替代 `runtime-product-bridge.ts` 对 `isCliPausedDegraded` 的静默跳过；仅当到达窗口且存在真实合格积压时记录失败 Dreaming 记录并进入指数退避（`5m -> 30m -> 2h`，单夜受限于 `DREAMING_MAX_NIGHTLY_RETRIES = 3` 不刷屏），无积压保持静默。
  - **`single_thread` 边界**：`single_thread` 助手本无 Global Work 视图，其失败 `DreamingRun` 与退避状态持久化于运行时并通过 `memory_maintenance(action="status")` 返回，不越界改动 `knowledge.ts` 权限过滤。

### 4. 外部 CLI 主动性观察池（`proactivity-signals.md`）采用“SQLite 托管 + 仅后台沙箱物化 + 显式清空写回”物理隔离方案
**决定**：外部 CLI 主 Agent 的 `knowledge/proactivity-signals.md` 不以明文文件常驻于 `<agentHome>/memory/` 目录，而是持久化保存在 `<agentHome>/cli-ledger.sqlite3` 的 `dreaming_state.proactivity_signals_md` 字段中；仅在后台 `CliDreamingRunner` 运行 `personal` / `global_expert` 整合阶段时，临时物化到隔离沙箱 `<tmpdir>/nano-cli-dream-*/memory/knowledge/proactivity-signals.md` 供模型读写与 `MemoryDocuments.consolidationIssues()` 全量校验，写回时同步回 SQLite（若模型在沙箱中删空或清空了该文件，显式将 `proactivity_signals_md` 置 `null`，防止已晋升/过期信号幽灵复活；绝不写入正式 `memory/` 目录，也不产生 `knowledge.facts`），随后立即销毁临时沙箱目录。
- **理由**：外部 CLI 前台主会话与工作子会话使用引擎自带原生文件与 Shell 工具（无 DSH `tools/execute` 进程内拦截钩子）。物理不落盘于 `<agentHome>/memory/` 使得前台 `ls`/`grep`/`Read`/`cat` 无论使用哪套外部引擎都物理无法发现或读取该文件，同时完整复用 `MemoryDocuments.consolidationIssues()` 与 `_index.md` / `MEMORY.md` 禁链防线。
- **沙箱路径硬约束**：外部 CLI 整合 prompt 中所有文件引用（`MEMORY.md`、`knowledge/proactivity-signals.md`、`knowledge/proactivity-policy.md`、`<memory_index>`）均严格使用相对路径或 `stageMemoryDir` 路径，绝不泄露 `<agentHome>/memory/...` 绝对路径，防止模型绕过沙箱直接写入正式目录。
- **拒绝备选**：将 `proactivity-signals.md` 留在 `<agentHome>/memory/` 仅靠提示词软约束外部 CLI 不读（任何目录遍历或 `rg` 都会泄露观察池）。

### 5. 外部 CLI 任务面板人类拍板持久落盘 + 宿主权威 `taskReads` 统一 `messageId` 去重
**决定**：补齐外部 CLI 任务面板人类拍板的双路径闭环：
1. `CliMainRuntime` 在 `passive_task_context` 消费（`cli-main-runtime.ts:1784` `removePendingContext` 之前）时，同步将其以可信系统事件写入 `cli-ledger.sqlite3` `events` 表（`type: 'user/message'`、`source: { kind: 'nano-system', channel: 'task-context', messageId: item.inputId, conversationId: item.conversationId }`），彻底消除白天已见任务决定在夜间 Dreaming 前被删除丢失的缺陷（撤销未消费的条目不入 `events`）。
2. `dreaming-sources.ts` 扫描持久化 `task-context` 事件及 `read_messages`/`task_graph` 工具调用引用 `taskReads`，`CliDreamingRunner` 通过 `runtime-product-bridge.ts` 调用宿主 `globalProduct` 的 `memory.sources.refresh({ taskReads })` 获取宿主权威 `{ messageId, ref, human }[]`（与 DSH `dreaming.ts:529-535` 同源），统一按原始 `messageId` UUID 与 `pendingTaskContext`、`dreaming_state.integrated_task_context_ids_json` 去重——**严禁从普通聊天正文伪造或推断 `human` 拍板身份**。
- **理由**：对齐 canonical 契约“历史可信任务上下文和当前聊天采用同一去重边界，操作者身份依据宿主证据，不能据正文冒充”，防止同一拍板被二次计数误晋升，也防止漏采白天已读的人类拍板。

### 6. 主引擎热切换采用两阶段 Dreaming Handoff，统一覆盖 `!transition` 与 `transition` 路径及往返合并
**决定**：在 `apps/node/src/agent-configuration-service.ts` 的主引擎跨边界热切换（同时覆盖 `runtimeChanged && !transition` 与 `transition` 两条分支）中，执行严格两阶段交接：
- **Phase 1（`configuration.apply` 前，且在 `unregisterAgent` 与回收 DSH 之前）**：
  - `DSH → CLI`：若旧 DSH 分区可用，经 `knowledge.dreaming.handoff.export` 导出周期与去重快照（不可用时降级尝试读取 `<agentHome>/maintenance/dreaming-state.json`，不阻断配置保存），并读取磁盘 `<agentHome>/memory/knowledge/proactivity-signals.md`（若存在）。
  - `CLI → DSH`：在 `unregisterAgent` 关闭账本前，从 `cliMainRuntime.exportDreamingHandoff(agentId)` 导出 `dreaming_state` 与 `proactivity_signals_md`。
- **Phase 2（`configuration.apply` 成功后、且在 `reclaimDormantOrdinary()` 之前）**：
  - `DSH → CLI`：调用 `cliMainRuntime.importDreamingHandoff(agentId, snapshot)` 将快照合并写入 `cli-ledger.sqlite3` 并经 `MemoryDocuments.remove()` 从 `<agentHome>/memory/` 干净删除 `knowledge/proactivity-signals.md`（Git 提交）；同时在 `CliMainRuntime.prepareAgent` 与 `CliDreamingRunner` 启动保留幂等防御迁移。
  - `CLI → DSH`：若 `proactivity_signals_md` 非空，经 `MemoryDocuments.apply()` 写回 `<agentHome>/memory/knowledge/proactivity-signals.md`（受 DSH `tools/execute` 守卫保护）并清空 SQLite 副本；随后若目标 DSH 分区已在线，直接调用 `knowledge.dreaming.handoff.import`；若目标 DSH 分区尚未启动（例如全 CLI 节点首个切回 DSH），原子写入 `<agentHome>/maintenance/dreaming-handoff.json`（`0600`），由 DSH `Dreaming.owner()` 首次初始化时幂等消费合并并删除。
- **往返合并规则（`DSH → CLI → DSH`）**：导入既有 `protocol: 2` `DreamingOwner` 时，**严禁覆盖或重置 `protocol`、`streams`、`rotation`、`integrated`**；仅取更晚的 `lastCompletedCycle` / `lastConsolidatedCycle` / `lastSuccessAutomatic`，对 `integratedTaskContextIds` 取并集并截断最新 512 条；仅当导入槽位严格晚于现有槽位时清零 `failures` 与 `retryAt`。
- **`CLI ↔ CLI`**：天然共享同一 `<agentHome>/cli-ledger.sqlite3` 与 `<agentHome>/memory/` Git 仓，按 `[messageRef, part]` 跨会话去重，零丢零重。

## 接口与数据流

### 1. 共享控制面契约（`packages/cli-runtime/src/knowledge/dreaming-schedule.ts`）

```ts
export const DREAMING_RETRY_DELAYS_MS = [5 * 60_000, 30 * 60_000, 120 * 60_000] as const;
export const DREAMING_MAX_NIGHTLY_RETRIES = 3;

export interface DreamingScheduleState {
  activationAt: number;
  lastAttempt?: number;
  lastSuccessAutomatic?: number;
  lastCompletedCycle?: string;     // 本地时区 YYYY-MM-DD（锚定 nightlyHour）
  lastConsolidatedCycle?: string;  // 最近一次实际完成巩固的槽位
  retryAt?: number;
  failures: number;
}

export interface DreamingNightlyStatus {
  completed: boolean;
  failures: number;
  retryAt?: number;
  nightWindowEndAt: number;
}

export interface DreamingHandoffSnapshot {
  lastSuccessAutomatic?: number;
  lastCompletedCycle?: string;
  lastConsolidatedCycle?: string;
  integratedTaskContextIds?: string[];
  proactivitySignalsMd?: string | null;
}

export function evaluateDreamingTiming(input: {
  settings?: AgentDreamingSettings;
  state: DreamingScheduleState;
  lastActivityAt?: number;
  nowMs: number;
  timeZone: string;
}): { dueAt: number; quietAt: number; explicitInterval: boolean; currentSlot: string };

export function shouldDeferLowVolumeCycle(input: {
  settings?: AgentDreamingSettings;
  state: DreamingScheduleState;
  nowMs: number;
  timeZone: string;
  substantiveTokens: number;
  hasHumanTaskDecision: boolean;
  isInitialSeed: boolean;
  hasContinuation: boolean;
  hasRepoIssues: boolean;
  hasPendingChildMaterial: boolean;
  importPending: boolean;
  isAutomatic: boolean;
  completedInThisCycle: number;
}): { defer: boolean; currentSlot: string; minSourceTokens: number; maxDeferDays: number };

export function computeDreamingNightlyStatus(input: {
  enabled: boolean;
  active: boolean;
  settings?: AgentDreamingSettings;
  state: DreamingScheduleState;
  nowMs: number;
  timeZone: string;
}): DreamingNightlyStatus;

export function shouldDeferProactiveNightly(status: DreamingNightlyStatus): boolean;
export function nextDreamingRetryAt(nowMs: number, failures: number): number;
export function mergeDreamingScheduleHandoff(
  current: DreamingScheduleState & { integratedTaskContextIds?: string[] },
  incoming: DreamingHandoffSnapshot,
): DreamingScheduleState & { integratedTaskContextIds: string[] };
```

### 2. 新增内部控制 RPC（`packages/product-contracts/src/runtime-control-rpc.ts` & `apps/node/src/runtime-partitions.ts`）

- `knowledge.dreaming.handoff.export`：入参 `{ agentId: string }` -> 出参 `{ snapshot: DreamingHandoffSnapshot | null }`（幂等只读，不修改源状态；按 `agentId` 路由至对应分区）。
- `knowledge.dreaming.handoff.import`：入参 `{ agentId: string; snapshot: DreamingHandoffSnapshot }` -> 出参 `{ merged: boolean }`（幂等合并，按 `mergeDreamingScheduleHandoff` 规则执行；若目标分区不可用由调用方原子写 `maintenance/dreaming-handoff.json` 兜底）。

### 3. SQLite 账本持久化表与唤醒去重列（`packages/cli-runtime/src/ledger/event-ledger.ts`）

在 `<agentHome>/cli-ledger.sqlite3` 中幂等建表与增列：

```sql
CREATE TABLE IF NOT EXISTS dreaming_state (
  agent_id TEXT PRIMARY KEY,
  activation_at INTEGER NOT NULL,
  last_attempt INTEGER,
  last_success_automatic INTEGER,
  last_completed_cycle TEXT,
  last_consolidated_cycle TEXT,
  retry_at INTEGER,
  failures INTEGER NOT NULL DEFAULT 0,
  integrated_task_context_ids_json TEXT NOT NULL DEFAULT '[]',
  proactivity_signals_md TEXT,
  last_error TEXT,
  updated_at INTEGER NOT NULL
);
```

- `sessions` 表按 `PRAGMA table_info(sessions)` 幂等增列：`last_wake_memory_hash TEXT`、`last_wake_policy_hash TEXT`、`last_wake_cli_session_id TEXT`。
  - **主动唤醒去重规则**：在 `proactive_review` / `proactive_nightly` 提交时，计算当前有界 `MEMORY.md` 与 `knowledge/proactivity-policy.md`（`<= 6,000` 码元）的 SHA-256。仅当 `cliSessionId` 发生变化（如 15 分钟休眠重建、节点重启或新 provider session）或摘要与上次已注入值不同时，才附加 `<updated-formal-memory>` / `<proactive-policy>` 并写回最新哈希与 `cliSessionId`；若附带了 `<updated-formal-memory>`，同步清空 `slot.memoryNotice` 避免重复提醒（普通非主动轮次继续使用既有轻量 `<memory_update>` 提示）。
- **跨重启 `lastActivityAt` 与前台忙碌口径**：
  - `lastActivityAt` = `Math.max(inMemorySlotLastActivityAt ?? 0, store.proactiveState(agentId).lastActivityAt ?? 0, ledger.latestBusinessEventTime(agentId) ?? 0, state.activationAt)`，冷启动/节点重启后可立即恢复最近真实对话时间，不会绕过 30 分钟安静门禁。
  - **前台忙碌判定**：按单 Agent 隔离（该 `agentId` 下任意会话存在 `state === 'running'`、`activeTurn`、非空 `queuedInputs` 或活跃 `workers` 即判忙碌），避免单个繁忙助手阻塞其他空闲助手，同时保证本助手有前台在途请求时不并发触发自动 Dreaming。

### 4. DSH 单一源流边界状态机（`packages/dsh-integration/src/knowledge/memory-source-view.ts`）

```ts
export interface SafeBoundaryAnomaly {
  seq: number;
  kind: 'tool_not_started_result' | 'closed_turn_unclosed_call' | 'unpaired_result';
  toolCallId?: string;
  toolName?: string;
}

export interface SafeBoundaryResult {
  through: number;
  time: number;
  anomalies: SafeBoundaryAnomaly[];
  blocked?: { seq: number; reason: string };
}
```

由共享状态机 `createBoundaryTracker()` 统一处理 `assistant/message`（登记 `declaredCalls`）、`tool/call`（登记 `pending`）、`tool/result`（优先配对 `pending`，次选消费 `declaredCalls` 记 `tool_not_started_result`，均未命中记 `unpaired_result` 并阻断）、`turn/end` 与新 `turn/start`（若旧轮 `pending` 非空，记 `closed_turn_unclosed_call` 并清空旧轮未决集合）、`step/end`（当 `pending.size === 0` 时推进 `through`）。

### 5. 外部 CLI 多批次循环与 `memory_maintenance(status)` 契约

- **自动夜间多批次循环**：当 `batch.more === true` 且未取消/未超时时，在同一夜间周期内连续拉取下一批；每批验证并提交 Git 后即刻推进该批 `dreaming_consumed`、`integrated_task_context_ids` 与 `lastConsolidatedCycle`（保存部分成果）。若后续批次失败/超时：**绝不推进 `lastCompletedCycle`**，`failures++`，写入 `retryAt` 与 `last_error`，并记录 `failed`/`partial` `DreamingRun` 到 Work 后终止循环，待退避到期续跑剩余积压。
- **手动触发（`memory_maintenance run`）**：当 `batch.requestPending === true` 时续跑至包含该显式请求的批次为止（受总 watchdog 与取消信号约束），如实返回 `status`、`changedPaths`、`more`、`requestPending` 与 `reason`。
- **结构化 `memory_maintenance(action="status")`**：外部 CLI 对齐 DSH 与随包说明，返回 `{ status: 'busy' | 'ready', agent_id, automatic, maintenance: { backlog, failures, retry_at, last_completed_cycle, last_consolidated_cycle, last_error } }`，使模型与排障工具可准确判读积压与阻断态。

### 6. 主流程时序图：统一夜间 Dreaming 与 `proactive_nightly` 门控（外部 CLI / ACP 视角）

```mermaid
sequenceDiagram
  participant Watch as Node 1min Watch / proactive_nightly
  participant RT as CliMainRuntime
  participant Runner as CliDreamingRunner
  participant Sched as dreaming-schedule.ts
  participant PA as GlobalAgent (memory.sources.refresh)
  participant Ledger as cli-ledger.sqlite3
  participant Stage as Ephemeral Sandbox (stage/)
  participant Work as KnowledgeSync -> Work

  Watch->>RT: session.submit(proactive_nightly) 或 1min tick
  RT->>Runner: nightlyStatus(agentId, nowMs)
  Runner->>Sched: computeDreamingNightlyStatus(state, tz)
  alt 当夜 Dreaming 尚未完成且未耗尽退避
    RT-->>Watch: { accepted: false, busy: true } 并触发 Runner.tick()
  end

  Runner->>Ledger: 读取 dreaming_state & 跨重启 lastActivityAt
  Runner->>Sched: evaluateDreamingTiming(state, lastActivityAt, tz)
  Note over Runner,Sched: 未到 03:00 锚点 / 未安静满 30m / 本 Agent 前台忙碌 -> 静默返回

  Runner->>PA: memory.sources.refresh({ includePendingTaskContext: true })（可信 binding）
  Note over PA: PA 无条件先执行 refreshPersonalSources -> knowledge.sources.sync
  alt PA 刷新失败 或 sourcesPending 仍为 true
    Runner->>Ledger: failures++, retryAt, last_error, 写入 failed dreaming_run
    Runner->>Work: onMemoryUpdated -> 投影失败 Dreaming 记录与原因
  else 刷新成功
    Runner->>Ledger: selectDreamingBatch(含卡片/附件/task-context)
    Runner->>PA: memory.sources.refresh({ taskReads }) 获取宿主权威 {messageId,ref,human}
    Runner->>Sched: shouldDeferLowVolumeCycle(substantiveTokens, hasHumanTaskDecision, ...)
    alt < 2000 tokens 且 < 3天 且无人类拍板 且非初始记忆
      Runner->>Ledger: failures=0, lastCompletedCycle=currentSlot（不动游标与 lastConsolidatedCycle）
      Note over Runner: 静默延后，不写 Work 记录，放行 proactive_nightly
    else 满足巩固条件
      alt 引擎未登录/限流/自定义 ACP 未配置
        Runner->>Ledger: failures++, retryAt, last_error, 写入 failed dreaming_run
        Runner->>Work: 投影失败 Dreaming 记录与原因
      else 正常启动多批次两阶段整理
        Runner->>Stage: 复制 memory/（剔除 _index.md）+ 仅向沙箱物化 proactivity_signals_md
        Runner->>Stage: Stage 1 (extract) -> Stage 2 (consolidate 含 ROLE.md/沙箱路径 + <=2 repair)
        Runner->>Stage: MemoryDocuments.consolidationIssues() 全量校验 & HEAD 乐观并发校验
        Runner->>Ledger: 原子回写正式 memory/ + syncMemoryIndex() + 回写/置空 proactivity_signals_md + 确认 batch.keys & integratedTaskContextIds
        Runner->>Stage: 销毁临时沙箱目录
        Runner->>Work: 投影 completed Dreaming 记录 + 通知主会话内存变更
      end
    end
  end
```

### 7. 模型可见上下文影响（Context Impact）

本改动涉及模型可见信息与消费生命周期，按 [Agent Context Engineering](../../development/agent-context-engineering.md) 说明如下：

- **Consumer（消费者）**：
  1. 外部 CLI / ACP 后台 Dreaming 提取与整合会话（`personal`、`global_expert` 与 `single_thread_expert` 角色）；
  2. 外部 CLI / ACP 前台全局/PA 主会话（`proactive_review` / `proactive_nightly` 主动唤醒、`memory_maintenance(status)` 与常规系统提示）。
- **Context Lifecycle（上下文生命周期）**：
  - 后台 Dreaming 整合首轮：由宿主构造一次性无状态上下文（静态系统提示词 + 动态用户输入）；`proactivity-signals.md` 仅在本次后台整合沙箱存续期间可见，整合结束立即回写（或置空）SQLite 并销毁沙箱。
  - 前台主动唤醒：按 `sessions` 表持久化的 `(last_wake_cli_session_id, last_wake_memory_hash, last_wake_policy_hash)` 实现跨休眠/重启准确的同窗去重注入 `<updated-formal-memory>` 与 `<proactive-policy>`，绝不附带 `proactivity-signals.md`。
- **Before / After（关键差异）**：
  - **外部 CLI Dreaming 整合系统提示**：
    - *Before*：`SANDBOX RULES` 硬写 `- NEVER create or edit _index.md or knowledge/proactivity-signals.md (those are host-managed).`，与 `consolidationPrompt(role)` 中维护观察池的指令自相矛盾。
    - *After*：对 `personal` / `global_expert` 仅保留 `- NEVER create or edit _index.md (host-managed).`，消除自相矛盾；对 `single_thread_expert` 仍禁止 `knowledge/proactivity-signals.md`。
  - **外部 CLI Dreaming 整合用户输入**：
    - *Before*：`<main_agent_background>` 缺失 `ROLE.md` `<role_content>`；用户输入缺少 `<memory_index>`、`<proactivity_signals>`、`<proactivity_policy>`、未消费任务拍板动态与已整合去重提醒。
    - *After*：对齐 DSH，在 `<main_agent_background>` 注入有界 `ROLE.md` `<role_content>`；在动态用户输入注入紧凑 `<memory_index>`（`<= 4,000` 码元）、当前 `<proactivity_signals>`（仅 `personal`/`global_expert`，**路径严格锚定为沙箱内 `knowledge/proactivity-signals.md`**）、合规长度内 `<proactivity_policy>`（路径严格锚定沙箱内）、`## Unconsumed task context updates` 以及宿主认证已整合任务决定的去重提示（`Task decisions already consolidated (message refs): ... Do not count these decisions again`）。
  - **外部 CLI 前台系统提示（`prompt-builder.ts`）与 `memory_maintenance(status)`**：
    - *After*：前台记忆段补一句与 DSH 一致的 `proactivity-signals.md` 禁读规则（配合磁盘物理不存在形成纵深防线）；`memory_maintenance(action="status")` 返回与随包说明书一致的 `maintenance` 积压/失败/退避字段。
- **Interactions（交互与缓存影响）**：
  - 外部 CLI Dreaming 为无状态单次调用，动态状态全部置于 user prompt，不破坏静态 system prompt；前台常规对话首轮仅增 1 句静态规则，保持稳定前缀不变，增量 `<updated-formal-memory>` 仅在记忆变化后的主动唤醒动态消息中附加。
- **Validation（验证投影）**：
  - 投影至 `M1` 退出标准与 `agent-context-review`：核实真实发往外部引擎的整合上下文含 `ROLE.md`、沙箱路径锚定且无指令矛盾、前台物理不可读 `proactivity-signals.md`、真实模型两次同类人类拍板完成观察池写入与晋升并清空已晋升项、以及 `memory_maintenance(status)` 返回与随包说明一致。

## 五端对齐矩阵

| 平台 | 处置方式 | 说明与验证投影 |
|---|---|---|
| Web | `shared` | 复用既有设置页工作记录与聊天右侧栏 Work 视图中的 Global/PA Dreaming 条目渲染（已原生支持 `failed` / `partial` / `completed` 与 `summary` 展开查看）；按用户 Q3 明确不新增固定常驻失败横幅或独立状态面板。投影至 M1 `[reviewer]` Work 记录验证。 |
| Desktop (macOS) | `shared` | 主窗口 WebView 共享 Web Work UI；节点侧 Dreaming 逻辑归入 `Node (macOS / Windows / Linux)`。 |
| Desktop (Windows) | `shared` | 主窗口 WebView 共享 Web Work UI；Windows 路径归一化（`toMemoryRelativePath`）与子进程无窗执行（`windowsHide: true`）归入 `Node (macOS / Windows / Linux)`。 |
| iOS | `platform-exempt` | Dreaming 调度、源流处理与外部 Harness 执行完全运行在用户节点（`apps/node`）端；新增的 `knowledge.dreaming.handoff.*` 仅属于节点↔运行时内部 stdio 控制 RPC，不触及任何客户端 API、推送提醒或 UI 组件，故 iOS 无需同步代码改动。 |
| Node (macOS / Windows / Linux) | `native-sync` | 核心改动落点：`packages/product-contracts`（内部控制 RPC）、`packages/cli-runtime`、`packages/dsh-integration`、`packages/personal-assistant`（`global-agent.ts` 与随包内置说明同步）、`apps/node`。投影至 M1 `[worker]` 与 `[reviewer]` 全量测试及真实隔离栈验证。 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| **Group 1：代码架构、依赖红线与上下文审查** | 1. 共享调度控制面、PA 刷新修复、两阶段热切换 Handoff 与包边界是否严守 `SPEC.md` 红线？<br>2. DSH 单一边界状态机对 `TOOL_NOT_STARTED`、已关闭轮异常与真实孤立异常是否无假绿灯、`descendants.ts` 预启动失败页是否完整闭合？<br>3. 外部 CLI Dreaming 整合 prompt（含 `ROLE.md`、沙箱路径锚定、去重提示）、前台持久化去重唤醒、`memory_maintenance(status)`、随包内置 Skill 及 `proactivity-signals.md` 物理隔离/清空写回是否无矛盾无泄露？<br>4. 最终 delta-spec 与实现是否完全对齐？ | `change-code-review` + `agent-context-review`（M1 实施完成后、进入最终收口前同组联合审查） | 核对完整 diff、`tests/contract/test_runtime_dependency_contract.py`、实际发往 DSH 与外部 CLI Dreaming 的模型请求原文（落盘轨迹/日志）及随包 Skill 文本；对照 `docs/changes/feat-1176-unified-harness-dreaming/specs/` 逐条校验。 |
| **Group 2：真实产品旅程与跨 Harness 端到端验收** | 1. DSH 历史含 `TOOL_NOT_STARTED` 并行中断事件与已关闭轮异常时，真实节点自动/手动 Dreaming 能否跨越中断并更新正式记忆？真实源流阻断或 PA 来源刷新失败时，既有 Global/PA Work Dreaming 记录是否清晰标示失败与原因且零聊天提醒、无新增固定状态栏？<br>2. 真实外部 CLI 主引擎（至少使用本机已登录的真实 CLI 如 `codex` 或 `claude` 跑真实模型整合，并在隔离测试中覆盖自定义 ACP 与 `antigravity` 适配路径）是否按用户时区 `03:00` 锚点、休眠补跑不漂移、30m 安静门禁、重启恢复 `lastActivityAt`、攒批延后/人类拍板例外、指数退避、`proactive_nightly` 门控运转？<br>3. 外部 CLI 版 PA 在来源变更后自动刷新生效，纳入纯交互卡片、附件与白天已消费/未消费任务面板人类拍板（不重复计数）；经真实模型两次同类拍板写入并晋升 `proactivity-signals.md` -> `MEMORY.md` 并清空已晋升项，且前台主会话/Worker 物理无法读取该观察池？<br>4. `DSH ↔ CLI`（含 `!transition`、`transition` 与 `DSH → CLI → DSH` 往返）及 `CLI ↔ CLI` 热切换后继续 Dreaming 是否不丢不重？ | `product-journey-review`（M1 完成后在同一隔离 E2E 现场执行，独立于 worker） | 在隔离 worktree 运行 `./scripts/e2e-up.sh` + 逻辑时钟 / 真实外部 CLI 与真实模型完成端到端旅程，核验 IM Work API / Web Work 页面中 Dreaming 记录的成功与失败呈现、`MEMORY.md` & Git 提交、`cli-ledger.sqlite3` 及实时日志（禁止仅用纯单测或纯 mock 替代真实模型整合与跨进程 Work 链路）。 |

**关键旅程录屏**: 不录。依据：用户 Q3 明确要求不新增或修改任何前端页面组件、布局或固定常驻失败状态栏，仅复用既有 Work Dreaming 执行记录条目呈现成败与原因；本次变更全部位于节点运行时与持久化/投影逻辑，无新视觉界面或交互路径变更。

## 契约层增量 (delta-spec)

- **gateway (`docs/specs/gateway/agent-capabilities.md`)**：存在实质消费者保证演进，见 [specs/gateway/agent-capabilities.md](specs/gateway/agent-capabilities.md)：
  - 修改 `Dreaming 按交流与任务经历组织记忆`（保留原全部既有 Scenario，增补源流韧性与禁假绿灯 Scenario）：明确 DSH 源流边界对官方中断未启动工具结果（`TOOL_NOT_STARTED`）与已关闭历史轮未闭合调用的韧性处理，以及“存在已完成积压却无法推进时绝不静默报无新增量/成功”的不变量与失败呈现边界（Global/PA 进既有 Work Dreaming 记录，`single_thread` 持久化并通过 `memory_maintenance(status)` 可查）。
  - 修改 `外部 CLI 与自定义 ACP 主 Agent 通过隔离沙箱版 Dreaming 自动整理正式记忆`：废弃原“物理剔除 `proactivity-signals.md`”过渡条款并完整保留原乐观并发冲突保护与 2 轮有界自动纠错/清理沙箱保证；升级为全 Harness 统一调度契约（用户时区 `03:00` 锚点、休眠补跑不漂移、30 分钟安静与空闲门禁、重启持久化、2,000 tokens / 3 天攒批与人类拍板例外、指数退避、`proactive_nightly` 门控）、PA 来源无条件自动刷新、完整交互卡片/附件与宿主权威任务拍板来源、`ROLE.md` 注入、后台观察池维护与前台物理隔离，以及 `DSH ↔ CLI` / `CLI ↔ CLI` 热切换连续性。
- **im (`docs/specs/im/agent-work.md`)**：存在增量保证，见 [specs/im/agent-work.md](specs/im/agent-work.md)：
  - 修改 `系统维护保留独立可回溯轨迹`（完整保留既有 3 个 Scenario，扩展 `从 Work 辨认 Dreaming 阶段`）：明确 Global/PA 助手在 DSH 与外部 CLI/ACP 上遭遇启动前阻断或源流/认证/刷新失败时，均在既有 Work Dreaming 列表记录中留下明确的 `failed`（或 `partial`）条目与可读原因，且不发聊天告警、不在 Work 页新增固定常驻失败状态栏；对无持久会话文件的预启动失败 DSH 条目，原生轨迹入口温和降级不报错。

## 风险与回退

1. **风险：生产 PA 积压 21 天（27,538 条事件）上线首次自动补齐的批次耗时与稳定性**
   - 缓解：DSH 既有 `while(true)` 逐批预算切片（70% 上下文上限）与每批成功即提交 Git + 推进游标机制、以及 1 小时总超时 watchdog 均保持不变；若首晚超出 1 小时 watchdog，已完成批次的记忆与游标已持久保留，剩余批次次日自动续跑，绝不回滚已成功页面。
2. **风险：外部 CLI 在 `DSH → CLI` 切换前若正式仓已存在 `knowledge/proactivity-signals.md` 且发生中途崩溃**
   - 缓解：除 `agent-configuration-service.ts` 两阶段切换钩子（覆盖 `!transition` 与 `transition`）外，`CliMainRuntime.prepareAgent` 与 `CliDreamingRunner` 启动均做幂等防御性迁移（导入 SQLite 并从 `memory/` 干净移除）；`CLI → DSH` 目标分区冷启动时通过 `maintenance/dreaming-handoff.json` 兜底消费。
3. **风险：外部 CLI 在认证失效/限流状态下按分钟轮询反复写失败 Work 记录造成刷屏**
   - 缓解：指数退避（`5m -> 30m -> 2h`）与单夜重试上限（`DREAMING_MAX_NIGHTLY_RETRIES = 3` 后不再本夜重撞，直至次日新周期或用户显式手动触发/重新登录恢复），且无待整理积压时不触发、不写失败记录。
4. **回退方案**：
   - 本单仅在 `cli-ledger.sqlite3` 中新增独立 `dreaming_state` 表与 `sessions` 可空列（均采用幂等 `IF NOT EXISTS` / `ALTER TABLE`），不破坏既有表结构与 `<agentHome>/memory/` Git 仓格式；若需回退，直接回滚本次提交并重启节点即可，已提交的正式记忆与历史 Work 记录均保持兼容无损。

## 一次性部署迁移

无。
- 生产环境 PA 积压的 21 天未整理历史无需任何一次性迁移脚本或手工侵入生产目录：新版本部署并重启节点后，DSH `safeBoundary` 立即正常跨越 `2026-12-05` 的 `TOOL_NOT_STARTED` 中断轮次并按既有分批预算自动完成补齐；外部 CLI 助手（如「单禅」）在首次启动时自动创建 `dreaming_state` 表并以当前/最近对话时刻初始化基准。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 E2E 全栈（IM Server + Node + Web IM） | `./scripts/e2e-down.sh`（须在 worktree 根目录执行；**仅待全部独立审查者完成观察后执行**） | `./scripts/e2e-up.sh --profile daily`（隔离端口、独立 SQLite/工作区/node identity，不接触 `~/.nanoassistant`） | `curl -sf http://127.0.0.1:<im_port>/health` 返回 200 且 `.e2e-daily.json` 中节点在线 |

**Review 驱动方式**：
- **Group 1（代码与上下文审查）**：直接读取受审提交 diff、运行 `pnpm test` 对应窄测试与 `pytest tests/contract/test_runtime_dependency_contract.py`，并审阅隔离运行产生的真实 Dreaming 请求轨迹与 `MEMORY.md` / `cli-ledger.sqlite3` 状态。
- **Group 2（产品旅程验收）**：复用 worker 交付的隔离 worktree 现场（含 `.e2e-daily.json`、运行日志与隔离端口），通过真实 IM API / 逻辑时钟接口驱动 DSH 历史中断恢复、外部 CLI 夜间定时/补跑/攒批/退避/`proactive_nightly` 门控、真实模型观察池写入与晋升、前台不可读验证、`DSH ↔ CLI` 热切换与 Work Dreaming 失败记录查询；审查收口前不得提前执行 `e2e-down.sh`。

**验收前置**：
- 本机需具备至少一个已登录可用的真实外部 CLI（如 `codex` 或 `claude`，执行 `codex --version` / `claude --version` 及节点 `probeRuntimeAuth` 核验）与可用 LLM API（用于 DSH 侧真实模型整合验证，来自本机隔离环境变量，不触碰生产目录）。若某类外部 CLI 本机未登录，需明确标记该特定驱动实调缺口，不得以纯 mock 冒充真实模型整合。

## Milestones

> 保持单 M1：共享调度控制面、PA 刷新修复、`DSH ↔ CLI` 两阶段热切换交接、DSH 源流修复与外部 CLI 能力对齐高度耦合于同一统一契约，且需在同一隔离端到端现场联合验收，无横切拆分的独立交付价值。

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 全 Harness 统一可靠的 Dreaming 与失败记录可见性 | - | - | `packages/product-contracts/src/runtime-control-rpc.ts`、`packages/cli-runtime/src/knowledge/{dreaming-schedule.ts,cli-dreaming-runner.ts}`、`packages/cli-runtime/src/ledger/{event-ledger.ts,dreaming-sources.ts}`、`packages/cli-runtime/src/runtime/{cli-main-runtime.ts,prompt-builder.ts}`、`packages/cli-runtime/src/index.ts`、`packages/personal-assistant/src/global-agent.ts`、`packages/dsh-integration/src/knowledge/{memory-source-view.ts,memory-sources.ts,dreaming.ts,dreaming-state.ts}`、`packages/dsh-integration/src/{descendants.ts,index.ts}`、`apps/node/src/{runtime-product-bridge.ts,runtime-partitions.ts,agent-configuration-service.ts}`、随包内置 Skill 核对与对应单测/集成测试 | **`[reviewer]`**<br>1. **DSH 源流韧性与禁假绿灯**：复现生产同型 `TOOL_NOT_STARTED` 并行中断事件与已关闭历史轮未闭合调用后，DSH Dreaming 正常跨越并整合后续全部对话更新 `MEMORY.md` 与 Work 成功记录；制造无法恢复的源流阻断或 PA 刷新失败时，绝不报 `no_eligible_increment` 或清零 `failures`，且在既有 Global/PA Work Dreaming 列表中呈现带可读原因的失败记录（零聊天告警、无新增固定状态栏；预启动失败条目点击原生轨迹温和降级不报错）；`single_thread` 助手持久化失败与退避状态并通过 `memory_maintenance(status)` 可查。<br>2. **全 Harness 统一调度与门控**：外部 CLI / ACP 主 Agent 按用户时区 `03:00` 锚点、30 分钟安静门禁（重启后自账本恢复 `lastActivityAt`）、单 Agent 前台空闲避让与重启持久化运行；错过夜间窗口后白天空闲补跑一次且次日锁回 `03:00` 不漂移；低信息量（`< 2,000` tokens 且 `< 3` 天、无人类拍板）静默延后，满 3 天或出现人类任务拍板即正常触发；失败按指数退避重试并在 Work 呈现失败记录；`proactive_nightly` 等待当夜 Dreaming 收口后再执行且主动唤醒按持久哈希去重附带 `<updated-formal-memory>` / `<proactive-policy>`。<br>3. **外部 CLI 能力对齐、上下文一致与前台隔离**：外部 CLI 版 PA 在 Dreaming 前无条件刷新最新来源资格（缓存不短路）并纳入纯交互卡片、附件以及白天已消费/未消费的任务面板人类拍板动态（按宿主权威 `messageId` 去重、不凭正文伪造）；通过真实模型运行两次同类人类拍板后，后台 Dreaming 经观察池完成向 `MEMORY.md`「主动性与介入偏好」的晋升并在删空观察池后同步置空 SQLite；前台主会话与工作子会话物理无法读取或搜到 `proactivity-signals.md`（`_index.md` 与 `MEMORY.md` 亦无链接）；整合上下文含 `ROLE.md` `<role_content>`、严格沙箱路径锚定且无指令矛盾，`memory_maintenance(status)` 返回结构化状态与随包说明一致。<br>4. **热切换连续性**：`DSH ↔ CLI`（覆盖 `!transition`、`transition` 与 `DSH → CLI → DSH` 往返）及 `CLI ↔ CLI` 热切换后继续 Dreaming，原有记忆、Git 历史、周期槽位、任务决定去重与观察池无损衔接，不重复整理切换前旧对话。<br>**`[worker]`**<br>1. 对应包全量单测与新增定向测试（覆盖 DSH 单一边界状态机 `TOOL_NOT_STARTED`/已关闭轮/真阻断、`descendants.ts` 预启动失败页、PA `global-agent.ts` 无缓存短路刷新、共享调度控制面、外部 CLI 调度/跨重启 `lastActivityAt`/攒批/退避/多批次部分失败/`proactive_nightly` 门控/唤醒持久去重、纯卡片与附件投影、已消费 `passive_task_context` 落盘与 `taskReads` 宿主去重、观察池 SQLite 物理隔离与清空回写、`ROLE.md` 注入与沙箱路径锚定、`memory_maintenance(status)`、`DSH ↔ CLI` 两阶段与往返热切换）全部通过。<br>2. `pytest tests/contract/test_runtime_dependency_contract.py`、`./scripts/docs-check` 及受影响包构建/类型检查通过。<br>3. 交付隔离 E2E 现场与真实模型（DSH + 至少一个真实外部 CLI）跑通的原始运行证据（Work Dreaming 成功与失败记录、实际发往模型的上下文原文、`MEMORY.md` Git diff、`cli-ledger.sqlite3` 状态与前台不可读实测结果），且保留现场直至独立审查收口。 |
