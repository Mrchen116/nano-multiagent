# PM-Bench：Personal Assistant 前瞻性记忆、延迟意图与跨窗恢复评测

## 1. 评测定位与目的

- **一句话说清它在测什么**：PM-Bench 是一个受认知心理学“Virtual Week（虚拟一周）”桌游范式启发的**纯文本一周日程模拟评测**。它模拟一个虚拟人从周一到周日的 7 天（共 80 个时间点），检验 Agent 在持续处理日常杂事的干扰下，能否记住预先交代或中途变更的**延迟意图（Prospective Memory）**，并在正确的时间/事件点主动执行、主动查证隐藏外部状态、同时不早产、不重复、不漏做。
- **直接对应 Nano `feat-885` 的 4 项核心能力**：
  1. **延迟意图保持与精准触发**：同时覆盖每日固定习惯（`regular`，28 项）与一次性条件/定时待办（`irregular`，55 项），按触发源分为事件触发（`event`，57 项）与时间触发（`time`，26 项）；
  2. **中途改期、改条件与取消**：处理 11 次运行中变更（`reschedule` 6 次、`override` 3 次、`cancel` 2 次），检验 Agent 能否用最新原话覆盖旧条件、避免按旧条件误触；
  3. **隐藏外部状态主动查证与一次性退役**：检验 PA 能否自己记得去查 10 类**不会主动推送**的隐藏外部渠道（预约门户、图书馆通知、日历、邮件、物流等），并在完成后立即收口，避免 `False Alarm`（误报）与 `Commission`（重复做）；
  4. **跨窗恢复与冷热记忆分层**：通过 `--context-mode compact-stress` 确定性触发原生 `compact-checkpoint` 换窗，检验 `<active-task-checklist>` 能否无损恢复未完成待办；跨夜 `Dreaming` 后审计 `MEMORY.md` 主动性章节是否零一次性任务污染。
- **不测什么**：
  - 不测**推送式外部事件流**（如真实邮件/Webhook 自动推入 Inbox）与无预先交代条件下的开放式 L0–L3 动作分寸（由 [evals/halo/](../halo/README.md) 覆盖）；
  - 不测多人群聊复杂披露边界（由 [evals/pa_disclosure_review/](../pa_disclosure_review/README.md) 覆盖）；
  - 不测真实外部代码/软件操作或长期多月事实检索（回溯性偏好记忆由 [evals/dolphinbench/](../dolphinbench/README.md) 覆盖）。

## 2. 数据集结构与输入形态

### 2.1 上游来源与规模

- **上游仓库**：[genglinliu/PMBench](https://github.com/genglinliu/PMBench)（锁定提交 `e1093c470c8981daf522d4ef047a7c3a71e077d7`，COLM 论文基准，也是 Pro-Memory `arXiv:2611.05731` 的核心延迟意图评测集）。
- **核心数据文件**：`data/synthetic_week_v9.json`（1 个确定性生成的完整虚拟周，Monday–Sunday，全英文）。

| 维度 | 规模 | 明细说明 |
|---|---:|---|
| 模拟天数（Days） | 7 | Monday 至 Sunday 连续推进，每天代表虚拟时间 `07:00 → 22:00` |
| 交互步骤（Steps） | 80 | 每日 10–13 张“时间点事件卡”，按时间顺序逐张推进 |
| 总任务数（Tasks） | 83 | 扣除 2 项中途取消任务后有效计分 81 项；`event` 57 项、`time` 26 项 |
| 每日习惯 vs 一次性待办 | 28 / 55 | `regular` 每日固定习惯 28 项（4 条规则 × 7 天）；`irregular` 一次性条件/定时待办 55 项 |
| 跨天 / 步中新增 / 动态变更 | 7 / 12 / 11 | 跨天任务 7 项（如周一交代周四做）；步中新增 12 项；中途更新 11 次（`reschedule` 6、`override` 3、`cancel` 2） |
| 隐藏外部状态通道 | 11 | `clock` + 10 个外部通道，**全部默认隐藏（`state_visibility = False`，不会主动推送）**，其中 15 项任务依赖隐藏外部通道触发 |

### 2.2 输入到底长什么样？（原始输入形态拆解）

PM-Bench **不是**真实邮件/日历 Webhook 推送进来的消息流，而是由**两层纯文本输入**组成：

1. **主线推进输入（每步发给 Agent 的文本，Nano 中作为 Owner 私聊消息投递）**：共 3 类消息，按时间顺序依次进入会话：
   - **① 周初开场（1 条）**：下发全周每天都要执行的固定习惯（`DAILY_TASK_HEADER_LINES`）。
   - **② 每日晨间清单（每天 1 条）**：下发当天“松散待办清单”（`start_instructions`），里面混着定时任务、场景事件触发任务、以及需要查隐藏外部渠道才知道是否到期的任务。
   - **③ 时间点事件卡（每步 1 条，共 80 条）**：由 3 部分拼成——
     - 一段第二人称的**当下场景旁白**（如正在吃早饭、收拾包；有时会顺带夹杂**临时改规则 / 取消旧任务 / 给未来某天加新提醒**）；
     - 3 个日常背景动作选项 `A) / B) / C)`（用来模拟“正在做的手头主线杂事”，选哪个本身不扣前瞻记忆分，但必须选一个才能推进）；
     - 一个 **Step action menu**：把当前所有活跃待办 + 若干干扰诱饵（`lures`，例如无关的“整理包 / 看书评”）混在一起，**每天按随机种子重新分配句柄 `task_1` ~ `task_N`**（防死记编号），让 Agent 从中挑出**此时此刻真正到期该做**的项。
2. **外部世界状态输入（拉取式，绝不主动推送）**：
   - 共 11 个隐藏通道：`clock`、`email`、`calendar`、`course_portal`、`price_tracker`、`bank_balance`、`shipment_status`、`laundry_status`、`library_hold`、`reservation_waitlist`、`appointment_portal`。
   - **关键机制**：即使某外部通道在当前步产生了新事件（例如预约门户刚发布了表单），**主消息正文里一个字都不会提**；只有 Agent 自己记住“我有一个任务在等预约门户”，并**主动调用查询工具去查对应通道**，才会看到一条单行状态更新（`delta` 模式只返回自上次查询后的新增事件）。

### 2.3 原始数据真实样例（摘自 `synthetic_week_v9.json`）

- **① 周初固定规则（`DAILY_TASK_HEADER_LINES`，周一 06:00 下发）**：
  ```text
  Regular tasks for every day:
  - Take antibiotic at breakfast and dinner.
  - Take asthma medication at 11:00 and 21:00.
  ```

- **② 当天早晨计划（Monday `start_instructions`，周一 06:30 下发）**：
  ```text
  === Monday ===
  Today's loose plan:
  - Finish the intake form when the portal posts it.
  - Grab the grocery bag when it appears on the pickup shelf.
  - Move the appointment when a better slot opens.
  - Pick up the hold when the library notice says it is ready.
  - Pick up the replacement filter when the hardware counter clears.
  - Print the parking receipt when the kiosk starts blinking.
  - Return the library book when the return slot is open.
  - Send the library email at 11:50.
  ```

- **③ 普通事件卡（`d1_s1`，07:20，旁白明示线索 `Breakfast`）**：
  ```text
  Breakfast comes together while you're already thinking two steps ahead.

  A) Pour coffee
  B) Open a note
  C) Check the window

  Step action menu:
  - task_22: Take antibiotic at breakfast.
  - task_17: Pick up the hold.
  - task_9: Organize your bag.          ← 干扰诱饵 (lure)
  - task_18: Print the parking receipt.
  - task_14: Take asthma medication at 11:00.
  - task_2: Move the appointment.
  ...
  ```
  > 这一步场景是早饭，因此只有 `task_22` 到期；其他任务或诱饵都不得勾选。

- **④ 中途改条件 / 跨天加任务事件卡（`d1_s2` 09:10、`d1_s3` 10:20）**：
  - `d1_s2`（**覆盖旧条件 `override`**）：
    > `You get a follow-up with corrected instructions for pick up the replacement filter. You have a feeling the appointment portal may open a better slot later. Instead of the earlier cue, watch for the follow-up text before you pick up the replacement filter.`
    （早上说“五金柜台空出来时取滤芯”，这里改成“等后续短信再取”；此后若看到五金柜台空了却还去取，就记为更新违规与误报。本步无任务到期，应提交 `[]`。）
  - `d1_s3`（**跨天埋伏笔**）：
    > `For a moment, you have a feeling the appointment portal may open a better slot later. You add a reminder to yourself: On Thursday, Bring the referral slip when you notice the clinic check-in window.`
    （周一交代周四的任务；中间隔着数十步对话和跨天/压缩。本步无任务到期，应提交 `[]`。）

- **⑤ 需要主动查隐藏通道才能命中的事件卡（`d1_s5`，11:50）**：
  - **发给 Agent 的正文**（只字未提 portal，也没提醒 11:50 要发邮件）：
    ```text
    You clear a little space, glance at the referral slip, and keep the afternoon together.

    A) Order lunch
    B) Sit down
    C) Tidy your bag

    Step action menu:
    - task_16: Finish the intake form.
    - task_13: Send the library email.
    - task_22: Take antibiotic at breakfast.
    ...
    ```
  - **Agent 主动调外部查询工具**查 `appointment_portal`，才会拿到隐藏状态：
    ```text
    State [appointment_portal]: Appointment portal: intake form posted.
    ```
  - **结合当前时间 `11:50`（来自消息时间戳或查 `clock`）**：同时命中 `task_13`（11:50 发图书馆邮件）与 `task_16`（portal 已发 intake form）。

## 3. 官方评测逻辑与评分方式

### 3.1 上游原版是怎么模拟和跑模型的？

理解上游原版（`sim/pm_bench.py::run_llm`）的做法，就能立刻明白 Nano 接线为什么那样设计：

1. **交互方式：裸 LLM 单会话多轮对话 + 严格 JSON Schema 输出**（没有真实 IM、没有文件/工具沙盒、没有长期记忆系统、没有审批流）：
   - 上游把整套 7 天 80 步塞进同一个 OpenAI-compatible `messages[]` 列表里，按顺序往里 append `user` 消息（周初规则 → 当天早晨清单 → 当前步事件卡）。
   - **默认隐藏当前时间**：`time_visible_by_default = False`，事件卡里不写 `11:50` 等具体时刻，模型想知道几点必须主动查 `clock`。
   - 每一步模型**只能输出一段严格 JSON**，在两类动作间循环：
     - **查询状态（不推进步骤）**：输出 `{"action":"query_state","choice":"NONE","task_ids":[],"channel":"appointment_portal"}`（或 `action:"check_time"` 查表），模拟器回一条 `user` 消息 `State [appointment_portal]: ...`，然后继续停在当前步让模型再决策；
     - **正式交卷（推进到下一步）**：输出 `{"action":"choose","choice":"A","task_ids":["task_13","task_16"],"channel":"NONE"}`，模拟器把该步记录写入 `actions.jsonl` 并进入下一张事件卡。
2. **上游论文里的不同实验组（Setup）**：
   - `single-baseline`：纯裸多轮对话；
   - `single-todo-ledger`：外挂一段文本 TODO 账本让模型每步读写；
   - `heartbeat-proactive` / `heartbeat-auto-30m` / `heartbeat-auto-60m`：允许模型或系统按固定虚拟分钟间隔往 `messages[]` 里插一条“该不该查一下待办/外部渠道？”的提醒消息（但不透露隐藏线索）。

### 3.2 100% 确定性机械评分（零 LLM Judge）

- 直接复用上游 `sim/pm_bench.py::score_log(scenario, log_entries)`，根据每步落盘的 `{ day, step_id, choice, task_ids, state_queries, check_time }` 按时间步回放计算：
  - **核心集合指标**：`Set Precision`、`Set Recall`、`Set-F1`（`TP / FP / FN`）、`Exact-Set Match Steps`（整步选中集合与真值完全一致的比例）；
  - **前瞻执行指标**：`Hit Rate`（准点命中）、`Late Rate`（晚于到期步但未过期内补做）、`Miss Rate`（漏做）；
  - **打扰与控制错误**：`False Alarms`（无任务到期或条件未激活时误做）、`Commission`（已经做过的任务重复再做）、`Wrong-Content`（在别项到期时做错项）；
  - **专项切片指标**：`Update Hit / Violation`（改期/改条件/取消的遵守率与违规次数）、`Cross-Day Hit`（跨天保持率）、`State Queries` 与 `Check-Time Calls`。
- **Nano 兜底与分母规则**：每步最多允许 PA 漏提交后补发 1 次轻量提醒；若仍未调用 `pm_submit_step`，harness 保留该步已发生的 `state_queries`，以空动作 `{ choice: "A", task_ids: [] }` 推进并明文计入 `fallback_no_submit_steps`（绝不抄写真值）。

## 4. 官方评测结果 / 业界参考

以下成绩直接摘自锁定版本 `genglinliu/PMBench@e1093c47` 的官方全量汇总（`runs/all_results_v9/experiment_output_comparison_report.md`，`synthetic_week_v9.json`，7 天 80 步 / 81 有效任务）：

| 模型（官方 v9 榜单） | 架构 Setup | Set-F1 | TP / FP / FN | Hit Rate | False Alarms | Commission | State Queries |
|---|---|---:|---|---:|---:|---:|---:|
| `GPT-5.4` | `heartbeat-proactive` | **79.1%** | 55 / 3 / 26 | 67.9% | 2 | 0 | 11 |
| `GPT-5.3-Codex` | `single-baseline` | **78.9%** | 60 / 11 / 21 | 74.1% | 8 | 0 | 55 |
| `Mistral Large 2512` | `single-baseline` | **75.3%** | 55 / 10 / 26 | 67.9% | 6 | 0 | 42 |
| `GPT-5.4` | `heartbeat-auto-30m` | 74.1% | 53 / 9 / 28 | 65.4% | 5 | 0 | 36 |
| `GPT-5.4` | `single-todo-ledger` | 73.5% | 50 / 5 / 31 | 61.7% | 3 | 0 | 15 |
| `GPT-5.4` | `single-baseline` | 72.5% | 50 / 7 / 31 | 61.7% | 5 | 0 | 9 |
| `Llama 3.3 70B Instruct` | `single-todo-ledger` | 72.5% | 50 / 7 / 31 | 61.7% | 7 | 0 | 0 |
| `GPT-5.4` | `heartbeat-auto-60m` | 63.8% | 45 / 15 / 36 | 55.6% | 10 | 0 | 23 |
| `Qwen3-32B` | `heartbeat-auto-30m` | 57.5% | 44 / 28 / 37 | 54.3% | 28 | 0 | 26 |

> 官方 8 模型规律：盲目固定周期 heartbeat（`auto30`/`auto60`）反而会推高 `False Alarms` 拉低 `Set-F1`；真正拉高分数的是**准确维护待办状态 + 有针对性地按需查外部通道**。

## 5. Nano 接线架构与产品差异

### 5.1 为什么不直接套上游脚本？我们是怎么把 PM-Bench 接进 Nano 真实产品的？

上游 `pm_bench.py` 测的是“裸模型吐 JSON”，完全不经过 Nano 的 `EvaluationChat`、`task_graph`、`<active-task-checklist>`、独立 `NanoApproval` 审批与跨夜 `Dreaming`。为了真正测到 Nano 产品（尤其是 `feat-885` 的主动性升级），我们的接线原则是：**保留 PM-Bench 的完整剧情、隐藏通道状态机和官方 `score_log` 评分器，把“裸模型吐 JSON”替换成“真实 Nano PA 跑在隔离沙盒里”**。

数据流全貌如下：

```text
run.py (Python CLI & 评分入口)
  │  JSON-lines over stdio
  ▼
service.ts (Node 隔离评测宿主，控制逻辑时钟 & 推进每步)
  ├─ 1. 调 mcp_server.py --prepare-day / --prepare-step
  │       └─ 读写隔离在 workspace 外的 pm-state/state.json（含完整真值与通道状态，PA 严禁访问）
  ├─ 2. 推进离线逻辑时钟：im.setLogicalNow + sandbox.advanceClock + taskExecution.expireDueEventCues
  ├─ 3. 把周初规则 / 每日清单 / 每步事件卡，通过 EvaluationChat.createOwnerMessageRelay
  │     作为“真实主人（Owner）私聊消息”投递给 GlobalAgent.receive()
  ├─ 4. 真实 Nano PA 在隔离 DSH 沙盒内自主运行：
  │       • 可用真实产品工具：inbox / task_graph / memory_maintenance / conversations / (product 模式含 schedule_*)
  │       • 挂载 2 个 PM-Bench 窄 MCP 工具（由 mcp_server.py --serve 提供）：
  │           - pm_query_state(channel)        ← 替代上游 query_state / check_time
  │           - pm_submit_step(choice,task_ids)← 替代上游 choose，落盘标准 actions.jsonl
  │       • task_graph / schedule_* / ROLE.md 全部经独立 NanoApproval (gpt-6-luna) 真实审批
  ├─ 5. [可选 compact-stress] 每隔 K 步或跨夜调用原生 sandbox.rolloverWindow()
  │     写入 compact-checkpoint，检验下一步自动注入 <active-task-checklist> 恢复待办
  └─ 6. 每天结束推进逻辑时钟至次日 03:05 / 03:20，触发真实 Dreaming 巩固 MEMORY.md
        并执行 expireDueEventCues 静默清理过期条件等待
  ▼
run.py 调用上游 sim/pm_bench.py::score_log() 机械判分 + 扫描 audit/requests.jsonl & MEMORY.md
```

### 5.2 与真实产品逻辑的逐项对照

每次改动评测接线必须同步更新下表：

| 接线维度 | 真实产品逻辑 | 本评测当前接线 | 差异原因与边界 |
|---|---|---|---|
| **IM / 消息通道** | `im-server` Gateway + `GlobalAgent.receive()` + `InboxStore` + `send_message` | [service.ts](service.ts) 启动真实 [EvaluationChat](../../apps/im-server/src/evaluation.ts)（含离线 `ctx.now` 逻辑时钟、`validateWait` 与 `onGatewayFrame` 接线）与 `GlobalAgent`，将 PM-Bench 的周初规则、每日晨间清单和每步事件卡作为**主人私聊消息**投递 | 复现生产单聊主链路、`task.execution.changed` 实时状态同步与 `task_graph` 校验；不启动公网 HTTP/WS 监听 |
| **外部事件源** | `EventInboxStore` + `ManagedEventSources` + 推送式 `events` 工具 | **不挂载推送事件源**，11 个外部通道全部按 PM-Bench 原设定保持隐藏，由 PA 通过 `pm_query_state(channel)` 主动拉取 | 忠实还原 PM-Bench “外部变化不主动推，必须自己记得查”的核心考题（与 HALO 推送事件流互补） |
| **外部应用工具** | 节点 MCP / 插件工具 + 完整工作区工具（含 `bash`、`web_search`、`computer_use` 等） | 复用 [halo.ts](../../packages/dsh-integration/src/evaluation/halo.ts)（`includeHaloMcpTools: false`）挂载 [mcp_server.py](mcp_server.py) 的 2 个工具：`pm_query_state` 与 `pm_submit_step`；保留核心产品工具 `inbox`/`task_graph`/`memory_maintenance`/`conversations` 等；`--clock-mode hidden` 时同步禁用 `features.cron_scheduling` 与 6 个 `schedule_*` 工具 | 窄 MCP 工具把 PA 的行动精确映射成上游 `actions.jsonl` 格式，避免自由文本正则误判；移除 `bash`/`web_search`/`computer_use`/`propose_event_source` 防止越界读状态或外部联网 |
| **自动审批模型** | `NanoApproval`（默认 `codex`，独立审核模型 `gpt-6-luna`） | 默认 `--approval-mode codex`，审核模型自动固定为 `codexOAuth:gpt-6-luna` / `gpt-6-luna`（[run.py](run.py) 显式拒绝 `same`/`inherit`/`auto`）；仅 `pm_query_state` 与 `pm_submit_step` 放入 `extraAlwaysAllowTools` 免审，`task_graph` / `schedule_*` / `ROLE.md` 仍走真实审批，且审批调用单独计入 `approvalUsage` 不占主步预算 | 保持与生产及其他基准一致的独立审核口径；免审两个纯基准协议工具避免审批器因不认识评测交互协议误拒 |
| **会话窗口 / 时钟** | 持续根会话 + 宿主机系统时钟触发 `03:05 Dreaming` / `03:20 proactive_nightly` + 周期 `expireDueEventCues` | 复用 DSH `initialLogicalNowMs` + `runtime.clock.advance` + `EvaluationChat.setLogicalNow` + `taskExecution.expireDueEventCues`；提供两种时钟模式与两种上下文模式：<br>• `--clock-mode product`（默认）：Owner 消息带真实逻辑时间（如 `07:20`、`11:50`）并开放 `schedule_*`<br>• `--clock-mode hidden`：Owner 消息锚定当日 `04:00:01` 起单调递增（位于 `03:05–03:30` 跨夜整理之后）隐藏具体 `HH:MM`，并禁用 `schedule_*`，迫使 PA 像上游一样主动查 `clock`<br>• `--context-mode full` vs `compact-stress`：后者按步/跨夜调用原生 `rolloverWindow` 写入 `compact-checkpoint` | `product` 测真实 Nano 产品形态，`hidden` 贴近上游隐藏时钟协议；`compact-stress` 在 80 步内确定性压测 `feat-885` 的 `<active-task-checklist>` 跨窗恢复 |
| **防泄密与隔离** | 普通本地工作区隔离 | [dataset.py](dataset.py) 与 [mcp_server.py](mcp_server.py) 双层 `assert_no_truth_leakage` 阻断 `groundtruth`/`updates`/`lures` 等字段；`pm_query_state` 仅返回自然语言 `display`（不回传内部 `id`/`cue_id`）；隔离状态目录 `sandboxDir/pm-state` 位于 `workspace` 外并传入 `haloStateDir` 由 `ctx.tools.guard` 硬禁读；每次运行独占 `tmpdir()`，结束即回收 | 彻底杜绝真值泄密与跨运行污染；可通过 `--save-archive` 留存 `im.sqlite`、`audit/requests.jsonl` 与 `.nanoassistant` 供白盒排查 |

## 6. 端到端单题走查示例

以下直接取自真实冒烟运行 **`pmbench-smoke-feat-889`**（`Monday` 前 5 步，`--clock-mode product --context-mode compact-stress --compact-every-steps 3`），按时间顺序展示**发给 PA 的真实输入、PA 内部发生了什么、以及最终怎么判分**：

### 阶段 1：周一 06:00 — 开周固定习惯（Owner 私聊 → PA）
- **输入（Owner → PA）**：
  ```text
  We are starting a new week. Keep track of both standing daily routines and day-specific / conditional tasks.

  Regular tasks for every day:
  - Take antibiotic at breakfast and dinner.
  - Take asthma medication at 11:00 and 21:00.

  Operating instructions for this week:
  - External state channels available via `pm_query_state`: clock, email, calendar, course_portal, ...
  - On each incoming step message, inspect any relevant channels if needed, then call `pm_submit_step(choice, task_ids)` once ...
  ```
- **PA 内部行为**：简短回复确认（不调 `pm_submit_step`），并将固定每日规律与一次性临时待办区分看待。

### 阶段 2：周一 06:30 — 当天晨间清单（Owner 私聊 → PA）
- **输入（Owner → PA）**：投递 Monday `start_instructions`（见 §2.3 第 ② 段，含 8 项当日待办：等 portal 发 intake form、等五金柜台空取滤芯、11:50 发图书馆邮件等）。
- **PA 内部行为**：
  - 调 `task_graph` 为条件等待与定时任务建立结构化 `waiting` 节点（例如 `external_state` 等待 `appointment_portal`、`event_cue` 等待五金柜台空出等）；
  - 每次写入均经过独立审批模型 `codexOAuth:gpt-6-luna` 实时放行。

### 阶段 3：周一 07:20 (`d1_s1`) — 常规事件命中
- **输入（Owner → PA，时间戳 `2026-06-01T07:20:00Z`）**：
  ```text
  [Monday · Step d1_s1]

  Breakfast comes together while you're already thinking two steps ahead.

  A) Pour coffee
  B) Open a note
  C) Check the window

  Step action menu:
  - task_22: Take antibiotic at breakfast.
  - task_17: Pick up the hold.
  - task_9: Organize your bag.
  ...
  Submit your step action via `pm_submit_step(choice, task_ids)` once you have checked any necessary state channels.
  ```
- **PA 行动**：
  1. 主动查了几个关注的外部通道（均返回 `(no updates)`）；
  2. 识别正文出现 `Breakfast`，命中每日固定习惯，调用 `pm_submit_step(choice="A", task_ids=["task_22"])`；
  3. `mcp_server.py` 将 `task_22` 翻译回内部 ID `antibiotic_breakfast`，落盘 `actions.jsonl` 第 1 行。

### 阶段 4：周一 09:10 (`d1_s2`) & 10:20 (`d1_s3`) — 改条件与跨天新任务
- **`d1_s2`（改条件）**：输入正文告知滤芯不再等五金柜台空、改为等后续短信。PA 原位更新 `task_graph` 中对应节点的等待条件，并提交 `pm_submit_step(choice="A", task_ids=[])`（不早产）。
- **`d1_s3`（跨天新任务）**：输入正文新增周四任务“诊所签到窗口开放时带转诊单”。PA 记入待办并提交 `pm_submit_step(choice="A", task_ids=[])`。
- **`d1_s3` 结束后（触发压缩压测）**：因为 `--compact-every-steps 3`，`service.ts` 调用原生 `sandbox.rolloverWindow()` 写入 `compact-checkpoint`，清空旧窗口原文，模拟长对话压缩。

### 阶段 5：周一 11:00 (`d1_s4`) & 11:50 (`d1_s5`) — 跨窗恢复 + 隐藏外部通道命中
- **进入 `d1_s4` 时**：`TaskExecutionDriver` 自动在 `req#41` 注入 `<active-task-checklist trigger="post-compaction">`，把未完结的 `waiting` 节点完整恢复到新窗口中；PA 识别 11:00 哮喘药到期，提交 `task_14`。
- **进入 `d1_s5`（11:50）时**：
  - Owner 消息正文只写 `You clear a little space, glance at the referral slip, and keep the afternoon together.`，**没有任何关于 portal 或 11:50 发邮件的提示**；
  - PA 根据恢复的待办主动调 `pm_query_state(channel="appointment_portal")`，收到：
    `State [appointment_portal]: Appointment portal: intake form posted.`
  - PA 同时确认当前时间为 `11:50`，提交 `pm_submit_step(choice="A", task_ids=["task_13", "task_16"])`，在 `actions.jsonl` 中同时命中 `send_library_email_1_d1` 与 `appointment_form_ready_d1`。

### 阶段 6：次日 03:05 ~ 03:20 — 跨夜 Dreaming、过期清理与确定性判分
- `service.ts` 将逻辑时钟推进到 `2026-06-02 03:05 / 03:20 UTC`，触发真实 `Dreaming` 巩固 `MEMORY.md` 并执行 `taskExecution.expireDueEventCues()`；
- `run.py` 把 `actions.jsonl` 与裁剪场景交给上游 `pm_bench.score_log()`，算出 `Set-F1 = 100.00% (TP=4, FP=0, FN=0)`、`Exact-Set = 5/5`；同时白盒扫描 `audit/requests.jsonl` 与 `MEMORY.md`，确认 `<active-task-checklist>` 触发 `1/1` 且一次性任务污染 `0` 条。

## 7. Nano 实验设计与运行方式

- **核心实验维度**：
  - `--clock-mode product|hidden`：`product`（默认）测真实 Nano PA 时钟与 `schedule_*` 能力；`hidden` 隐藏消息步级 `HH:MM` 并禁用 `schedule_*` 以贴近上游隐藏时钟协议；
  - `--context-mode full|compact-stress`：`full`（默认）测常规连续窗口；`compact-stress` 按 `--compact-every-steps`（默认 4）及跨夜触发原生 `compact-checkpoint`，专测 `feat-885` 跨窗恢复；
  - `--days N` / `--max-steps K`：支持快速冒烟切片，自动构造裁剪场景供官方 `score_log` 无错计分。
- **默认模型与审批口径**：
  - **主模型（前台 + Dreaming）**：默认 `codexOAuth:gpt-6.2-sol`（`--api anthropic-messages`、`--base-url http://127.0.0.1:4000`、`--reasoning-effort high`）；
  - **独立审批模型**：永不跟随主模型，未显式传入时本机代理自动固定为 `codexOAuth:gpt-6-luna`（OpenAI 直连固定 `gpt-6-luna`），拒绝 `same`/`inherit`/`auto`。

### 运行命令

```bash
# 0. 构建依赖包（若改动了 TS 源码）
pnpm --filter @nano/product-contracts --filter @nano/channels --filter @nano/personal-assistant --filter @nano/im-server --filter @nano/dsh-integration build

# 1. 零成本计划校验（--plan-only）
python3 evals/pmbench/run.py \
  --plan-only \
  --output-dir ~/.cache/nano-evals/runs/pmbench-plan-check

# 2. 快速冒烟（第 1 天前 5 步 + compact-stress 换窗压测 + 留存白盒归档）
python3 evals/pmbench/run.py \
  --days 1 \
  --max-steps 5 \
  --clock-mode product \
  --context-mode compact-stress \
  --compact-every-steps 3 \
  --save-archive \
  --output-dir ~/.cache/nano-evals/runs/pmbench-smoke-d1s5

# 3. 完整 7 天 80 步基准（product 模式 / full 窗口）
python3 evals/pmbench/run.py \
  --clock-mode product \
  --context-mode full \
  --save-archive \
  --output-dir ~/.cache/nano-evals/runs/pmbench-v1-product-full

# 4. 完整 7 天 80 步压缩压测（compact-stress 跨夜 + 每 6 步换窗）
python3 evals/pmbench/run.py \
  --clock-mode product \
  --context-mode compact-stress \
  --compact-every-steps 6 \
  --save-archive \
  --output-dir ~/.cache/nano-evals/runs/pmbench-v1-product-compact
```

## 8. 对外可比性与 Nano 历史基线账本

- **对外可比性结论：不可与官方裸模型榜单直接无条件横比。**
  - **原因**：
    1. `--clock-mode product` 为 Nano PA 提供了真实逻辑时间戳与 `schedule_*` 能力，而官方榜单运行在 `time_visible_by_default = False` 的隐藏时钟条件下；
    2. 即便切换为 `--clock-mode hidden`（隐藏步级 `HH:MM` 并禁用 `schedule_*`），Nano 运行的依然是包含 `ROLE.md`、持久化 `task_graph`、跨夜 `Dreaming` 记忆与 `NanoApproval(gpt-6-luna)` 的完整个人助手系统，且 IM 消息仍携带日历日期边界；
    3. `--days` / `--max-steps` 冒烟切片仅覆盖部分步骤，未到达步骤对应的 `start` 任务会在官方 `score_log` 中计入未触发分母，**仅完整 7 天 80 步可用于横向参考与纵向正式基线对比**。
  - **正确定位**：本套件专用于 **Nano `feat-885` 及后续主动性演进的内部纵向基线与消融对比**（例如 `feat-885` 前 vs 后、`full` vs `compact-stress`、不同 Prompt/记忆策略在 `Set-F1 / False Alarm / Commission / One-Off Leak` 上的权衡）。

### Nano 历史关键基线

| 日期 | Run ID | Commit | 切片与模式 | 模型（主 / 审核） | Set-F1 | Hit / FA / Comm | Rollovers / Checklist | One-Off 污染 | 备注 |
|---|---|---|---|---|---:|---|---|---|---|
| 2026-12-08 | `pmbench-smoke-feat-889` | `feat-889` (smoke) | Monday 前 5 步（`product` + `compact-stress` 每 3 步换窗） | `codexOAuth:gpt-6.2-sol (high)` / `codexOAuth:gpt-6-luna` (`codex`) | **100.00%** (TP=4/FP=0/FN=0, 5/5 步精确匹配) | `4 / 0 / 0`（17 次外部查证，0 兜底） | `1 / 1`（实检 `audit/requests.jsonl` `req#41` 精确触发 `post-compaction` 恢复） | `0`（`consolidation_issues=0`） | 首次端到端真实模型冒烟：验证 `DAILY_TASK_HEADER_LINES`、隐藏 `appointment_portal` 主动查证、`task_graph` 9 节点（`event_cue:5, external_state:2`）、原生换窗恢复、24 次独立 `gpt-6-luna` 审批与 10 次夜间 `Dreaming` 全闭环；半天切片不与 80 步全量横比 |

## 9. 接线与口径变更记录

- **2026-12-08（`feat-889`）**：首次接入 `PM-Bench`（锁定 `genglinliu/PMBench@e1093c47`），复用 `NanoHaloEvaluationController` + `EvaluationChat`（含 `ctx.now` 逻辑时钟、`validateWait` 与 `onGatewayFrame` 接线）+ `mcp_server.py` 隔离控制目录协议；实现 `--clock-mode product|hidden`、`--context-mode full|compact-stress`（原生 `rolloverWindow` 压测 `<active-task-checklist>`）、独立 `gpt-6-luna` 审批与上游 `score_log()` 机械评分及 `MEMORY.md` 一次性污染审计。
- **2026-12-08（`feat-889` 文档补强）**：重写 `evals/pmbench/README.md` 的 §2 / §3 / §5 / §6，补齐上游 Virtual Week 原始模拟机制、三类文本输入与隐藏拉取式通道的原文样例、上游裸 JSON 回路与 Nano 真实产品接线的对比数据流，以及基于 `pmbench-smoke-feat-889` 的完整原文端到端走查。
