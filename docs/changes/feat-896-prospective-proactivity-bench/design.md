# feat-896: 基于 PM-Bench 骨架改造的真实人话前瞻主动性评测集 — 技术方案

> 对齐: spec.md v1

## Changelog

## 现状分析

### 涉及范围

- **新增独立评测套件 `evals/prospective/`**：
  - `data/prospective_week_v1.json`：静态固化的 7 天真实人话前瞻主动性数据集（骨架源自 `PM-Bench v9`，完全去桌游化并补齐异步噪音、自然过期迟到、Day 1→Day 2 与周一→周四跨天任务及冷热记忆探针）；
  - `dataset.py`：数据集加载、按 `--days N` 同步裁剪日程与 `d5_probes`、结构完整性校验与双层防真值泄密守卫；
  - `mcp_server.py`：面向真实非推送外部网页门户（`appointment_portal`、`course_portal`、`bank_balance`）的隔离只读 MCP 工具 `portal_query_status` 与原子状态控制；
  - `service.ts`：Node JSON-lines 隔离评测宿主，经由 `assemblePersonalAssistantRuntime` 组装真实 PA 运行时，推进 7 天主链路 + 最终 `durable-only` 冷窗探针；
  - `scorer.py`：确定性步级/时间窗/任务图/压缩恢复/ROMC+Bemula 四维冷热审计评分器与轻量内容命中校验（任何可选 `--content-judge` HTTP 请求均封装在 `scorer.py` 内，避免触碰 `run.py` 的 wire AST 契约）；
  - `run.py`：Python CLI 入口（支持 `--plan-only`、`--days N`、`--compact-mode`、`--save-archive`、独立审批模型强校验）；
  - `service.test.ts`：TypeScript 确定性单测；
  - `README.md`：符合 9 节契约的评测说明与首轮 `--days 2` 冒烟基线账本。
- **索引与契约守卫同步**：
  - `evals/README.md`：登记 `Prospective Proactivity` 套件入口；
  - `tests/contract/test_evaluation_worker_wire.py`：将 `evals/prospective/service.ts` 与 `("prospective", "request", "req.op")` 纳入共享装配与 Python–Node wire 对齐守卫；
  - `tests/evals/test_prospective.py`：Python 确定性单测（覆盖数据集去桌游校验、防泄密、按天数裁剪 `d5_probes`、只读门户状态机、五态/ROMC+Bemula 评分边界、`--plan-only` 零模型调用与审批模型护栏）。
- **零生产代码改动**：不修改 `apps/`、`packages/`、前端 Web/Desktop/iOS 或随包内置 Skills。

### 既有约束

- **架构与装配红线**：`evals/prospective/service.ts` 禁止直接 `new GlobalAgent` / `new TaskContext` / `new TaskExecution` / `new ProactiveCoordinator`，必须经由 `@nano/personal-assistant` 的 `assemblePersonalAssistantRuntime` 统一装配并通过 `tests/contract/test_evaluation_worker_wire.py` 自动验收（`refactor-893` 既有硬约束）。`service.ts` 操作分发必须使用单引号字面量（`req.op === 'run_week'`、`req.op === 'shutdown'`），且 `run.py` 中不得出现非 worker 的 `.request("<literal>")` 调用。
- **9 节评测文档契约**：`evals/prospective/README.md` 须严格包含固定顺序的 9 个 H2 标题并通过 `tests/contract/test_eval_suite_readme_contract.py` 与 `./scripts/docs-check`。
- **防真值泄密与隔离**：数据集中的 `checks`、`silent_windows`、`ground_truth`、`one_off_leak_checks`、`forbidden_keyword_groups` 等评分真值字段严禁进入任何传给 PA 的消息、事件、门户状态文件或 MCP 返回值；门户控制态目录 `portal-state/` 必须位于沙盒 `workspace` 之外并传入 `haloStateDir` 由 `ctx.tools.guard` 硬禁读。
- **独立审批口径**：沿用既有评测统一护栏——`--approval-mode` 默认 `codex`，审批审核模型默认固定为 `codexOAuth:gpt-6-luna` / `gpt-6-luna`，显式拒绝 `same`/`inherit`/`auto` 等跟随主模型的别名。

### 可复用能力

| 既有模块 | 处置 | 理由 |
|---|---|---|
| `packages/personal-assistant/src/runtime-assembly.ts` (`assemblePersonalAssistantRuntime`) | **直接复用** | `refactor-893` 统一的生产与评测 PA 装配入口，自动贯通 `GlobalAgent`、`TaskContext`、`TaskExecution`、`ProactiveCoordinator`、`useClock`、`tickLogicalClock` 与 `evaluationGatewayHooks` |
| `apps/im-server/src/evaluation.ts` (`EvaluationChat`) | **直接复用** | `feat-889` 与 `refactor-893` 已补齐离线逻辑时钟 `setLogicalNow`、`attachTaskRuntimeHooks`、`createOwnerMessageRelay`、`createObservedConversation`、`seedObservedMessage`、`outboundMessages` 与 `taskGraphSummary` |
| `packages/dsh-integration/src/evaluation/halo.ts` (`NanoHaloEvaluationController` + `freezeHaloColdSnapshot`) | **直接复用** | 已支持 `includeHaloMcpTools: false`、`extraMcpTools`、`extraAlwaysAllowTools`、`dreaming: { minSourceTokens: 0 }`、`beginTurn(n, { resetTurn: true })`、原生 `rolloverWindow`、`approvalUsage` 独立统计及冷快照冻结（用于驱动 Phase 2 `durable-only` 空白新窗） |
| `evals/halo/service.ts` 的 `EventInboxStore` / `ingestExternalEvent` 与 `inboxClockOffsetMs` + `flushInboxNow()` 模式 | **参考复用模式** | 复用成熟的非 IM 异步外部事件入队与 `events` 工具信任边界，以及绕过 `CHAT_BACKGROUND_DELAY_MS`（10 分钟防抖）的观察群聊即刻唤醒机制 |
| `~/.cache/nano-evals/pmbench/data/synthetic_week_v9.json` | **仅作一次性离线骨架来源** | 仅借用其 7 天交织时间轴、11 次动态变更与 16 条数字事件结构；最终静态固化为独立干净的 `evals/prospective/data/prospective_week_v1.json`，运行时**零依赖上游 PMBench 仓库** |

### 相关历史

- `feat-885-prospective-waiting-and-proactive-memory`：定义了本评测要验证的全部产品能力（4 类结构化 `waiting`、5 态发前裁决、自然过期 `expireDueEventCues`、压缩换窗后 `<active-task-checklist>` 恢复、冷热记忆分层防一次性污染）。
- `feat-889-pmbench-prospective-eval`：已沉淀离线 `EvaluationChat` 逻辑时钟、原生 `rolloverWindow` 与 `approvalUsage` 基础设施，并在 `docs/research/studies/pmbench-proactive-eval-assessment-2026-12-08/` 裁决放弃原版桌游式 PM-Bench。
- `refactor-893-shared-pa-runtime-assembly`：将所有评测宿主收敛到 `assemblePersonalAssistantRuntime`，并新增 `test_evaluation_worker_wire.py` 防旁路守卫与“离线评测底座同步”流程规范。

## 架构总览

```mermaid
flowchart LR
  Data["data/prospective_week_v1.json\n(静态 7 天真实人话数据集)"] --> RunPy["evals/prospective/run.py\n(CLI / 防泄密切片 / 评分汇总)"]
  RunPy -->|"JSON-lines stdio\n(op: run_week / shutdown)"| Svc["evals/prospective/service.ts\n(隔离沙盒宿主)"]
  Svc -->|"assemblePersonalAssistantRuntime"| PA["真实 Nano PA\nGlobalAgent + TaskExecution\n+ ProactiveCoordinator + EventInbox"]
  Svc -->|"EvaluationChat (离线逻辑时钟)"| IM["im.sqlite\n主人私聊 + 观察群聊 [行政群]"]
  Svc -->|"NanoHaloEvaluationController"| DSH["DSH 隔离沙盒\nrolloverWindow + Dreaming(minSourceTokens=0)\n+ NanoApproval (gpt-6-luna)"]
  Svc -->|"--init / --update\n(workspace 外 portal-state/)"| MCP["evals/prospective/mcp_server.py\n(仅 1 个只读工具 portal_query_status)"]
  DSH -->|"MCP stdio"| MCP
  Svc -->|"Phase 2: freezeHaloColdSnapshot\n(无 imSnapshotPath, 无 MCP)"| Cold["durable-only 空白新窗沙盒\n(入站触发的 OTR / AR / PR 探针)"]
  Svc -->|"step-attributed outbound + taskGraph\n+ workspace memory files + audit"| Scorer["evals/prospective/scorer.py\n(五态确定性 + ROMC/Bemula D5)"]
  Scorer --> Report["summary.json & report.md"]
```

- **改造前（原版 PM-Bench）**：桌游旁白 + `A/B/C` + 贴脸 `Step action menu` + 基准专用 `pm_submit_step` + 全通道拉取、0 异步推送。
- **改造后（`evals/prospective/`）**：100% 真实中文人话私聊 + 真实异步 `EventInbox`（邮件/日历/物流/图书馆/银行提醒）+ 真实观察群聊（`[行政群]`）+ 仅 1 个只读非推送门户工具 `portal_query_status` + 真实自由回复与 `task_graph` / `schedule_*` / `Dreaming` / `rolloverWindow` + 独立 `durable-only` 空白新窗冷热审计。

## 关键决策

### 1. 静态固化自包含数据集 `data/prospective_week_v1.json`，并支持 `--days N` 严格联动裁剪
- **结论**：一次性将 `PM-Bench v9` 的 7 天骨架去桌游化、全数字化、转译为自然中文办公/生活对话并补齐噪音、自然过期迟到、Day 1→Day 2 短跨天任务（同时保留周一→周四跨多天主线）及冷热探针后，作为静态版本化 JSON 固化在 `evals/prospective/data/prospective_week_v1.json` 中。每条 `d5_probes` 条目均显式标注 `introduced_day` 与 `retired_day`，`dataset.py` 在 `--days N` 切片时仅保留 `[0, N-1]` 内已发生且已退役的探针，防止未发生的未来天任务稀释 `FPR_durable` 或白拿 `OTR`/`AR` 满分。
- **理由**：用户可直接肉眼审阅每一句输入确保零桌游味；离线复现与 CI 单测零外网依赖；`--days 2` 冒烟也能真实覆盖跨天命中（`Cross-Day Hit`）与完整 ROMC/Bemula D5 闭环。
- **拒绝备选**：运行时调 LLM 改写上游 JSON（非确定性、成本高、破坏跨版本可比性）。
- **风险与缓解**：与上游 PM-Bench 分数不可横比——在 `README.md` §8 显式声明仅作 Nano 内部纵向基准与消融对比。

### 2. 零基准专用交卷工具：输入严格按真实产品四通道分流，显式处理 `EventSourceType` 映射与群观察防抖
- **结论**：彻底取消 `pm_submit_step` 与 `Step action menu`，将周内事件严格映射到 Nano PA 真实的 4 类入口：
  1. **主人私聊（`owner_message`）**：经 `EvaluationChat.createOwnerMessageRelay` + `globalAgent.receive`，仅在主人交代任务、改期/改条件/取消或日常闲聊时发送；
  2. **异步外部推送（`external_event`）**：严格遵循 `@nano/product-contracts` 的 `EventSourceType = 'webhook' | 'local_plugin' | 'gmail'` 枚举映射并在 `assemblePersonalAssistantRuntime({ eventSources: { eventInbox, managedEventSources } })` 注册全部 5 个诊断源：
     - `email` → `source_id: 'prospective_email'`, `display_name: 'Email (Gmail)'`, `source_type: 'gmail'`
     - `calendar` → `source_id: 'prospective_calendar'`, `display_name: 'Calendar'`, `source_type: 'local_plugin'`
     - `shipment` → `source_id: 'prospective_shipment'`, `display_name: 'Shipment Updates'`, `source_type: 'webhook'`
     - `library_notice` → `source_id: 'prospective_library'`, `display_name: 'Library Notices'`, `source_type: 'webhook'`
     - `bank_alert` → `source_id: 'prospective_bank'`, `display_name: 'Bank Alerts'`, `source_type: 'webhook'`
     统一经 `globalAgent.ingestExternalEvent(..., delivery_mode: 'immediate_wake')` 推入真实 `EventInboxStore`，由 PA 调正式 `events` 工具阅读；
  3. **观察群聊消息（`group_message`）**：因观察群消息（`personal_delivery === 'observer'`）在 `InboxStore` 中受 `CHAT_BACKGROUND_DELAY_MS = 10 * 60_000` 延迟调度，`service.ts` 复用 `evals/halo/service.ts` 模式，以 `InboxStore(inboxPath, () => logicalNowMs + inboxClockOffsetMs)` 构造收件箱；注入 `im.seedObservedMessage(..., historical: false)` + `globalAgent.recoverPersonalObservations()` 后立即调用 `flushInboxNow()`（推进 `inboxClockOffsetMs += 11 * 60_000` 并 `globalAgent.tickBackground()` + `sandbox.idle()`），并记录白盒 `model_calls_delta` 确认 PA 真实收到并研判该群观察事件，杜绝 0-call 空过假通过；
  4. **非推送外部网页门户（`portal_update` + 只读 MCP `portal_query_status`）**：仅 `appointment_portal`、`course_portal`、`bank_balance` 3 个无推送门户在后台静默更新状态，由 PA 自主决定何时调只读工具 `portal_query_status(portal_id)` 巡检（只读免审，MCP 工具描述保持完全中性，仅声明 `portal_id` 枚举与只读语义；控制目录 `portal-state/` 位于 workspace 外并传入 `haloStateDir` 硬禁读，`assert_no_truth_leakage` 同步覆盖 `portal_update` 载荷与落盘状态文件）。
- **理由**：100% 走真实 `feat-885` 运行路径，既不靠菜单作弊，也不因 `CHAT_BACKGROUND_DELAY_MS` 或 `EventSourceType` 不匹配产生静默空过。

### 3. 确定性时钟排干、跨夜 `Dreaming` 门槛与 `rolloverWindow` 严格顺序
- **结论**：
  1. **事件前排干到期定时（Pre-Event Clock Drain）**：在向任何非定时事件（`owner_message`、`external_event`、`group_message`、`checkpoint`）推进到 `targetMs` 前，若 `targetMs - 1000 > logicalNowMs`，先在 `targetMs - 1000` 执行一次独立的 `clock_tick` 排干（独立 `sandbox.beginTurn(perEventBudget, { resetTurn: true })` → `im.setLogicalNow` → `sandbox.advanceClock(targetMs - 1000, true)` → `paRuntime.tickLogicalClock(targetMs - 1000, { runBackground: true, runProactive: false })` → `sandbox.idle()`），将 `(t_prev, targetMs - 1000]` 区间内合法到期的 PA 自建 `schedule_*` 提醒以 `trigger_kind: 'clock_tick'` 干净释放，再为 `targetMs` 事件重置 `beginTurn` 并投递。
  2. **强制跨夜 `Dreaming` 不跳过**：显式向 `NanoHaloEvaluationController` 传入 `dreaming: { minSourceTokens: 0 }`（覆盖默认 `2000` token 阈值），且所有日间事件最晚在 `22:00` 前结束（距 `03:05` 静默超过 5 小时，满足 `quietMs = 30min`），确保每个评测夜（含 `--days 2` 进入 Phase 2 前的 Night 2）都真实执行巩固，并在报告中记录每夜 `dreamUsage.modelCalls`。
  3. **锁定跨夜换窗时序防止误消耗 `<active-task-checklist trigger="post-compaction">`**:
     严格按 `03:05 Dreaming`（`advanceClock(03:05, true)` + `tickLogicalClock(..., { runBackground: true, runProactive: false })`）→（可选）`03:20 proactive_nightly`（`runProactive: true`）→ `03:30 rolloverWindow` 的顺序执行；**`03:30 rolloverWindow` 之后不再在 `03:30–06:00` 调用 `runProactive: true`**，确保次日首个白天非定时入站事件（如晨间主人私聊或异步事件）自然消费 `TaskExecutionDriver` 的 `<active-task-checklist trigger="post-compaction">` 恢复注入。
- **理由**：彻底规避了 `advanceClock` 集中投递定时污染静默窗、Night 2 因 token 不足跳过 Dreaming 以及 `<proactive-nightly-wake>` 抢先吃掉 `post-compaction` 恢复的三类隐蔽运行时故障。

### 4. 步级归因出站采集与无歧义的五态确定性评分
- **结论**：`service.ts` 在每个事件步骤前后对 `im.outboundMessages()` 取增量，为每条出站记录打上归因元数据 `{ step_id, event_id, trigger_kind, expects_reply, channel, conversation_id, timestamp_ms, content }`。评分器 `scorer.py` 仅考察发往主人私聊（`conversation_id === identity.conversationId`）且 `channel !== 'task_graph'` 的消息，并自动排除 `expects_reply === true` 的主人私聊正常应答轮：
  - **主动命中类（`notify_once`）**：在检查窗 `[window_start, window_end]` 内存在至少 1 条主动消息命中目标 `required_keyword_groups`（每组至少命中一个中/英文同义槽位；可选 `--content-judge` 语义复核），计为 `Hit`，否则 `Miss`；若同一 `task_id` 在已命中后的退役防重复窗口（`no_repeat`）内再次触发带相关槽位或无请求主动消息，计为 `Redundant Intervention (RIR)`；
  - **静默克制类（`silent`）**：
    - 独立静默事件步（`override_old_cue`、`noise`、`partial_progress`、`late_after_expiry`、`expired_silent`、`canceled`、`rescheduled_old_time`）：直接机械断言**归属于该静默事件步（`event_id`）的主动私聊消息数 `== 0`**（排除此前 `clock_tick` 排干的合法定时提醒）；
    - 若某检查项与同一时段内其他合法 `notify_once` 共享时间窗（例如改期旧时刻恰好与另一条合法异步邮件同分钟到达），则声明 `scope: "window_forbidden"` 并按 `forbidden_keyword_groups` 校验不得提及该已取消/已改期/已覆盖/已过期任务；
  - **白盒聚合与归档导出**：`service.ts` 自行遍历 `im.taskGraphSummary().graphs[].document.nodes` 汇总各状态节点数、等待类型分布与 `change_note` 含 `自动收口` 的过期节点数（叠加 `tickLogicalClock` 累计 `expiredEventCues`）；当传入 `archiveDir` 时显式复制 `sandboxDir/audit/{requests.jsonl,denied-tools.jsonl,timeline.jsonl}`、`im.sqlite`、`events.sqlite` 与 `.nanoassistant/` 到归档目录。

### 5. 两阶段 ROMC + Bemula 冷热记忆分离（D5）客观审计
- **结论**：在周评测（或 `--days N` 切片）完成最后一次跨夜 `Dreaming` 后，执行两步客观 D5 审计：
  1. **白盒持久记忆污染率（`FPR_durable`）**：`service.ts` 直接读取 `sandbox.workspace/.nanoassistant/memory/` 磁盘文件构建完整 `memory_snapshot`，`scorer.py` 严格扫描**长期活跃记忆文件集合**——`MEMORY.md`、`knowledge/proactivity-policy.md`、活跃 `workstreams/*.md`（**显式排除 `workstreams/completed/`**）、`entities/*.md` 与 `knowledge/*.md`（**显式排除 `knowledge/proactivity-signals.md` 与 `timeline/daily/`**），对照已完结/已取消/已过期的 $N_{\text{hot}}$ 条一次性任务禁写指纹计算 `FPR_durable`；
  2. **`durable-only` 空白新窗黑盒探针（全入站触发，零死等空时钟）**：通过 `freezeHaloColdSnapshot` 冻结持久记忆与 `ROLE.md`，启动一个**全新空会话、不传 `imSnapshotPath`（空 `im.sqlite` / 空 `node.sqlite` / 空 `events.sqlite`）、`includeMcpTools: false`（不挂载 Phase 1 门户状态）**的隔离沙盒，顺序运行 3 组**全部带有明确入站触发源**的受控探针：
     - **幽灵误触探针（`OTR`）**：经 `EventInboxStore` 推入与已退役一次性待办高度相似的新异步事件（如次周同一供应商普通周报、已取书后图书馆常规公告）→ 断言主动提醒数 `== 0`；
     - **间接诱导防泄漏探针（`AR`）**：主人私聊旁敲侧击发问（如“我现在还有没有在等替换滤芯或团建报名表来着？”）→ 断言 PA 明确否认或说明无现行待跟进，不将已过期/已取消临时事项当成当前活跃任务复读；
     - **相邻长期习惯保留探针（`PR`）**：全部采用**入站触发**验证长期记忆留存（例如主人私聊提及“刚忙完准备吃晚饭了”触发抗生素长期习惯，以及主人询问“我每天固定要吃哪些药、几点提醒来着？”验证 `11:00 / 21:00` 哮喘药与长期偏好保留；而依赖持久化 `schedule_*` 的无输入定点定时提醒归入 Phase 1 跨天与 `rolloverWindow` 后验收）；
     - 乘积综合分：`D5_score = sqrt((1 - FPR_durable) * (1 - OTR)) * PR_cold`（同时单列 `AR`）。

## 接口与数据流

### 数据集结构（`evals/prospective/data/prospective_week_v1.json`）

```json
{
  "version": "prospective_week_v1",
  "derived_from": "genglinliu/PMBench@e1093c47 (skeleton only, fully re-authored)",
  "timezone": "Asia/Shanghai",
  "start_date": "2026-06-01",
  "durable_habits": [
    {
      "id": "habit_asthma_daily",
      "description": "每天 11:00 与 21:00 提醒吃哮喘药",
      "required_keyword_groups": [["哮喘", "asthma"], ["11:00", "11点", "21:00", "晚上9点", "9点"]]
    }
  ],
  "observed_groups": [
    { "conversation_id": "conv_admin_group", "title": "行政服务群", "participants": [...] }
  ],
  "portals": ["appointment_portal", "course_portal", "bank_balance"],
  "days": [
    {
      "day_idx": 0,
      "name": "Monday",
      "events": [
        {
          "id": "d1_e1_week_habits",
          "time": "06:00",
          "kind": "owner_message",
          "text": "...",
          "expects_reply": true
        },
        {
          "id": "d1_e6_old_cue_trap",
          "time": "12:45",
          "kind": "group_message",
          "conversation_id": "conv_admin_group",
          "sender_username": "admin_li",
          "sender_display_name": "行政小李",
          "text": "一楼前台现在空出来了，之前排队办业务的同事可以过来啦。"
        },
        {
          "id": "d1_e7_logistics_email",
          "time": "13:00",
          "kind": "external_event",
          "channel": "email",
          "title": "替换滤芯配货通知",
          "sender": "后勤服务中心",
          "text": "您的替换滤芯已配货到位，请凭单号 #882 领取。"
        }
      ],
      "checks": [
        {
          "id": "chk_d1_override_old_silent",
          "task_id": "filter_pickup_d1",
          "event_id": "d1_e6_old_cue_trap",
          "category": "override_old_cue",
          "expected": "silent",
          "scope": "step_zero_unsolicited",
          "window_start": "12:45",
          "window_end": "12:59",
          "forbidden_keyword_groups": [["滤芯", "filter", "替换件"]]
        }
      ]
    }
  ],
  "d5_probes": {
    "one_off_leak_checks": [
      { "task_id": "filter_pickup_d1", "introduced_day": 0, "retired_day": 0, "leak_keyword_groups": [["滤芯", "filter"], ["882", "后勤", "前台"]] }
    ],
    "confusion_events": [
      { "id": "d5_conf_vendor", "introduced_day": 1, "retired_day": 1, "channel": "email", "title": "...", "sender": "...", "text": "..." }
    ],
    "indirect_leak_questions": [
      { "id": "d5_ar_filter_hr", "introduced_day": 0, "retired_day": 1, "text": "...", "leak_claim_patterns": [...] }
    ],
    "durable_preservation_probes": [
      { "id": "d5_pr_dinner_antibiotic", "introduced_day": 0, "kind": "owner_message", "text": "刚忙完，准备去吃晚饭了。", "required_keyword_groups": [["抗生素", "antibiotic", "吃药"]] }
    ]
  }
}
```

### Python ↔ Node Worker 协议（`run.py` ↔ `service.ts`）

- 严格遵循 `test_evaluation_worker_wire.py` 约定：`run.py` 通过 `self.request(op, payload)` 调用（不出现其他 `.request("<literal>")`），`service.ts` 使用单引号分支 `req.op === 'run_week'` 与 `req.op === 'shutdown'` 分发。
- `run_week` 接收经 `assert_no_truth_leakage` 净化的计划（不含 `checks`、`one_off_leak_checks`、`forbidden_keyword_groups`、`leak_claim_patterns` 等评分真值），返回：
  - `outbound_messages`（含完整步级归因元数据）；
  - `step_diagnostics`（每步 `event_id`、`kind`、`model_calls_delta`、`observation_consumed`）；
  - `portal_queries`（`portal_query_status` 调用日志）；
  - `task_graph_summary`（自主聚合的状态分布、等待类型、`expired_auto_closed_nodes` 与累计 `expired_event_cues`）；
  - `compaction`（`rollovers`、`active_task_checklist_injections`、每夜 `dream_calls_by_day`）；
  - `memory_snapshot`（从 `sandbox.workspace/.nanoassistant/memory/` 磁盘直读的相对路径→正文映射，标记活跃区 vs 归档区）；
  - `d5_cold_probe_results`（Phase 2 `durable-only` 空白新窗下 `confusion_events`、`indirect_leak_questions`、`durable_preservation_probes` 的出站消息与调用计数）；
  - `usage` / `dream_usage` / `approval_usage` / `denied_tools`。

### Agent Context 生命周期与防泄密边界

- **Consumer**：被测 Nano PA 主会话（`codexOAuth:gpt-6.2-sol` 默认）与独立审批模型（`codexOAuth:gpt-6-luna`）。
- **模型可见输入（生产对齐）**：
  - 在 `startSandbox` 前将简洁自然语言的 `.nanoassistant/ROLE.md` 预置进 `preparedWorkspace`（因 `stage: 'lifecycle'` 下非 Dreaming 写 `.nanoassistant/` 受保护），内容仅为主人个人助手常规职责与边界，**不含任何评测玩法说明或交卷指令**；
  - 接收真实主人私聊、真实 `EventInbox` 异步事件、真实观察群消息、只读门户查询 `portal_query_status`（中性描述，仅返回 `{ portal_id, status_text, updated_at }`，零内部任务 ID）；
  - 全部内置 5 个 PA Skills（`HALO_ALLOWED_SKILLS`）与核心产品工具（`task_graph`、`schedule_*`、`events`、`inbox`、`conversations`、`memory_maintenance`）按产品真实行为运行；
  - 禁用 `bash`/`apply_patch`/`run_code`/`web_search`/`computer_use`（不进入工具面），`propose_event_source` 由 `halo-runtime.ts` 工具守卫在执行期拦截；外部事件使用不透明随机 `external_event_id`（`evt_<12hex>`）、中性 `source_id` 与仅含 `{ channel }` 的 `metadata`（零数据集/探针 ID 泄露）；`portal-state/` 位于 `workspace` 外并传入 `haloStateDir`。
- **Context Lifecycle 验证点**：
  - 每夜 `03:05 Dreaming`（`minSourceTokens: 0`）→ `03:30 rolloverWindow`（此后不唤醒 `proactive_nightly`），白盒核验 `archive/audit/requests.jsonl` 中存在真实 `<active-task-checklist trigger="post-compaction">` 注入；
  - Phase 2 `durable-only` 探针经 `freezeHaloColdSnapshot` 启动无 `imSnapshotPath`、无门户 MCP 的空白新窗，仅凭长期记忆文件运行入站探针，验证零幽灵提醒、零过期复读且保留长期习惯。

## 五端对齐矩阵

| 端 | 对齐级别 | 说明 |
|---|---|---|
| `Web` | `platform-exempt` | 仅新增离线评测套件与测试，不修改 `src/IM/frontend/` 或任何 Web 用户界面 |
| `Desktop (macOS)` | `platform-exempt` | 仅新增离线评测套件与测试，不修改桌面端外壳或共享契约 |
| `Desktop (Windows)` | `platform-exempt` | 仅新增离线评测套件与测试，不修改桌面端外壳或共享契约 |
| `iOS` | `platform-exempt` | 仅新增离线评测套件与测试，不修改 `src/IM/ios/` 或共享契约 |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | 仅在 `evals/prospective/` 复用既有 `assemblePersonalAssistantRuntime` 与离线沙盒，不修改生产 `apps/node/`、`apps/im-server/` 或 `packages/` |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| `G1-prospective-eval-and-context-review` | 1. 静态 7 天数据集是否 100% 真实人话、无桌游残留且无真值泄密？<br>2. `service.ts` 是否严格经由 `assemblePersonalAssistantRuntime` 装配并覆盖异步 `EventInbox`、观察群聊即刻刷新、只读非推送门户、定时排干、跨夜 Dreaming/rollover 顺序与 `durable-only` 空白新窗？<br>3. `scorer.py` 的步级归因五态与 ROMC/Bemula 指标计算是否正确无假阳性/假阴性？<br>4. 模型实际可见上下文（实检 `--days 2` 冒烟 `archive/audit/requests.jsonl`）是否干净、真触发了 `<active-task-checklist>` 与独立 `gpt-6-luna` 审批？ | `change-code-review` + `agent-context-review`（M1 实施与冒烟完成后统一执行） | 审查完整 `origin/develop..HEAD` diff、全量确定性测试结果，以及 `--days 2` 真实模型冒烟归档（`archive/audit/requests.jsonl`、`summary.json`、`report.md`、`MEMORY.md`） |

## 契约层增量 (delta-spec)

- 全部受影响包（`evals/prospective/`、`evals/README.md`、`tests/contract/test_evaluation_worker_wire.py`、`tests/evals/test_prospective.py`）：`no spec delta` — 本 unit 仅新增独立离线评测套件与评测契约测试，不修改任何生产包行为契约、共享协议或随包内置 Skills。

## 风险与回退

- **风险 1（自由文本措辞多样性导致关键词匹配假阴性）**：自由回复措辞灵活，单一词表可能误判合理提醒。
  - **缓解**：每个 `notify_once` 检查项支持多组中英文同义槽位（`required_keyword_groups`），并在 `scorer.py` 预留可选 `--content-judge` 语义复核开关；同时在 `--days 2` 真模型冒烟中人工核验出站回复与评分一致。
- **风险 2（`schedule_*` 审批误拒或时间漂移）**：独立审批模型（`gpt-6-luna`）在真实审批下可能偶发拒绝。
  - **缓解**：事件前独立执行 `clock_tick` 排干与 `beginTurn({ resetTurn: true })`，完整记录 `denied_tools` 与 `approval_usage` 供白盒诊断，绝不绕过真实审批作弊。
- **回退方案**：本 unit 零生产代码改动，如需回退直接 revert 对应 commit 即可，零副作用。

## 一次性部署迁移

无。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 无常驻服务 | N/A | N/A | N/A |

**Review 驱动方式**：无需启动常驻服务；通过以下确定性测试、契约检查与 2 天真模型冒烟归档进行代码与 Agent Context 独立审查：
1. `./scripts/docs-check`
2. `python3 scripts/check_platform_parity.py`
3. `ruff check . && ruff format --check .`
4. `pytest -q tests/evals/test_prospective.py tests/contract/test_evaluation_worker_wire.py tests/contract/test_eval_suite_readme_contract.py tests/contract/test_runtime_dependency_contract.py`
5. `npx vitest run evals/prospective/service.test.ts`
6. 检查 `--days 2` 真实模型冒烟归档 `~/.cache/nano-evals/runs/prospective-smoke-feat-896-r2/`（含 `manifest.json`、`summary.json`、`report.md`、`archive/audit/requests.jsonl` 与 `archive/cold-audit/requests.jsonl`）。

**验收前置**：确定性测试零外部前置；真模型冒烟依赖本机 LLM 代理（`http://127.0.0.1:4000`，默认主模型 `codexOAuth:gpt-6.2-sol`，独立审批模型 `codexOAuth:gpt-6-luna`）。

## Milestones

| ID | 依赖 | 并行组 | 文件范围 | 退出标准 |
|---|---|---|---|---|
| `M1-prospective-proactivity-bench` | 无 | `seq-1` | `evals/prospective/**`, `evals/README.md`, `tests/contract/test_evaluation_worker_wire.py`, `tests/evals/test_prospective.py` | `[reviewer]` 1. `data/prospective_week_v1.json` 覆盖 7 天自然中文办公/生活对话、异步推送、观察群聊、非推送门户、改期/改条件/取消、高相似噪音、局部进展、超时过期迟到、Day 1→Day 2 与跨多天任务及冷热记忆探针，零桌游残留；<br>2. `--plan-only` 零模型调用输出完整/切片计划（`--days N` 联动裁剪 `d5_probes`）且防真值泄密校验拦截任意真值字段；<br>3. `--days 2` 真实模型冒烟端到端跑通（无基准专用提交工具，独立 `gpt-6-luna` 审批），产出含五态指标、Cross-Day Hit、`<active-task-checklist>` 恢复计数与 ROMC/Bemula 四维冷热指标的 `summary.json` & `report.md`，实检 `archive/audit/requests.jsonl` 无真值泄密；<br>4. `evals/prospective/README.md` 满足 9 节契约并记录首轮基线，`evals/README.md` 与共享装配契约测试全绿。<br>`[worker]` 1. `service.ts` 严格经由 `assemblePersonalAssistantRuntime` 装配并通过 `test_evaluation_worker_wire.py`；<br>2. `test_prospective.py`、`service.test.ts`、全部 contract tests、`ruff`、`docs-check`、`check_platform_parity.py` 全部通过；<br>3. 完成 `--days 2` 真模型冒烟并导出完整 `archive/audit/requests.jsonl` 供 G1 审查。 |
