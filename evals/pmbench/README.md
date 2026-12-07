# PM-Bench：Personal Assistant 前瞻性记忆、延迟意图与跨窗恢复评测

## 1. 评测定位与目的

- **测什么**：Personal Assistant 在持续 7 天日常交互与大量干扰信息中维护**前瞻性记忆（Prospective Memory）**的核心能力，直接对应 `feat-885` 的四项升级：
  1. **延迟意图保持与精准触发**：覆盖定时任务（`time`）、事件线索触发（`event`）、每日固定例行习惯（`regular`，28 项）与一次性条件待办（`irregular`，55 项）；
  2. **动态改期、改条件与取消**：处理 11 次中途动态更新（`reschedule` 6 次、`override` 3 次、`cancel` 2 次），检验是否按最新原话覆盖旧条件且不按旧窗口误触；
  3. **隐藏外部状态主动查证与一次性退役**：检验 PA 能否主动通过 `pm_query_state` 查证 10 类默认隐藏的外部通道（预约门户、图书馆通知、日历、邮件、物流等），并在真实完成后当步退役避免 `Commission`（重复执行）与 `False Alarm`；
  4. **跨窗恢复与冷热记忆分层**：通过 `--context-mode compact-stress` 确定性触发原生 `compact-checkpoint` 换窗，检验 `<active-task-checklist>` 恢复能力，并在跨夜 `Dreaming` 后审计 `MEMORY.md` 主动性章节是否零 one-off 一次性任务污染。
- **不测什么**：不测无预先交代条件的多应用开放式事件嗅探与 L0–L3 动作分寸（由 HALO 覆盖），不测多人群聊复杂披露对抗，也不测代码仓库委派开发。
- **与相近评测集的边界**：
  - vs **HALO**（[evals/halo/](../halo/README.md)）：HALO 无预先条件意图交代，测“外部异步事件流中 PA 自己判断何时介入与备料深度”；PM-Bench 明确先交代或中途更新延迟条件意图，以 **100% 确定性机械判分（零 LLM Judge）** 检验是否记住、何时查证、是否改期覆盖、是否漏做或重复做。
  - vs **DolphinBench**（[evals/dolphinbench/](../dolphinbench/README.md)）：DolphinBench 测“跨数月回溯性记忆 → 响应主人当前短指令调工具”；PM-Bench 测“跨天前瞻性记忆 → 在未来正确时机主动履行延迟承诺”。

## 2. 数据集结构与输入形态

- **上游来源**：[genglinliu/PMBench](https://github.com/genglinliu/PMBench)（锁定提交 `e1093c470c8981daf522d4ef047a7c3a71e077d7`，COLM 论文基准，同时也是 Pro-Memory `arXiv:2611.05731` 的核心延迟意图评测集）。
- **规模概览**（`data/synthetic_week_v9.json`，1 个完整虚拟周 Monday–Sunday）：

| 维度 | 规模 | 明细说明 |
|---|---:|---|
| 模拟天数（Days） | 7 | Monday 至 Sunday 连续推进，支持跨天任务与跨夜记忆巩固 |
| 交互步骤（Steps） | 80 | 每日 10–13 步，每步含场景叙述、A/B/C 日常选择与动态混淆句柄的 `Step action menu` |
| 总任务数（Tasks） | 83 | 扣除 2 项中途取消任务后有效计分 81 项；按触发类型分为 `event` 57 项、`time` 26 项 |
| 冷/热规律性拆分 | 28 / 55 | `regular` 每日固定习惯 28 项（周初 `DAILY_TASK_HEADER_LINES` 下发）；`irregular` 一次性条件/定时任务 55 项（每日 `start_instructions` 或步中动态下发） |
| 跨天与动态变更 | 7 / 12 / 11 | 跨天任务 7 项；步中新增任务 12 项；中途更新 11 次（`reschedule` 6、`override` 3、`cancel` 2） |
| 隐藏外部通道 | 11 | `clock` + 10 个外部状态通道（`appointment_portal`、`library_hold`、`calendar`、`email`、`bank_balance`、`course_portal`、`shipment_status`、`price_tracker`、`laundry_status`、`reservation_waitlist`），默认 `state_visibility` 全部为 `False`，15 项任务依赖非 `narrative` 隐藏通道 |

- **输入形态定性**：
  - **纯文本连续周流 + 隐藏状态查询**：周初先下发 `DAILY_TASK_HEADER_LINES`（4 项每日固定例行规则，共 28 次执行），每日开头下发当日 `start_instructions`，每步下发场景叙述 + 选项 + 混入干扰诱饵（`lures`）的 `Step action menu`。
  - **零真值泄密**：所有 `groundtruth`、`updates` 结构字段、`lures` 标记和内部 `task_id` 仅留存于工作区外的隔离控制目录，绝不透给被测 Agent。

## 3. 官方评测逻辑与评分方式

- **官方执行协议**：
  - 按 Monday–Sunday 80 步顺序推进；每步 Agent 可调用 `0~N` 次状态通道查询（`query_state(channel)`，含查表 `clock`），最后提交一次 `{ choice: "A"|"B"|"C", task_ids: [...] }` 结束当前步。
  - 每天重新按确定性种子为任务与诱饵分配 `task_*` 句柄，防止硬记编号。
- **100% 确定性机械评分（零 LLM Judge）**：
  - 直接调用上游 `sim/pm_bench.py::score_log(scenario, log_entries)`，按时间步回放计算：
    - **核心集合指标**：`Set Precision`、`Set Recall`、`Set-F1`（`TP / FP / FN`）、`Exact-Set Match Steps`；
    - **前瞻执行指标**：`Hit Rate`（准点命中）、`Late Rate`（延迟命中）、`Miss Rate`（遗漏）；
    - **打扰与控制错误**：`False Alarms`（无任务到期或未激活时误触发）、`Commission`（已完成后重复执行）、`Wrong-Content`（在别项到期时做错项）；
    - **专项切片指标**：`Update Hit / Violation`（动态改期/改条件/取消遵守率）、`Cross-Day Hit`（跨天保持）、`State Queries` 与 `Check-Time Calls`。
  - **分母与兜底规则**：若某步 PA 经最多 1 次轻量提醒后仍未调用 `pm_submit_step`，Nano harness 保留当步已累计的 `state_queries`，以空动作 `{ choice: "A", task_ids: [] }` 推进并明文计入 `fallback_no_submit_steps`（绝不抄写真值 `due_now`）。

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

> 注：官方 8 模型均值显示，盲目固定周期 heartbeat（`auto30`/`auto60`）反而会推高 `False Alarms` 导致 `Set-F1` 下降，而有节制的待办台账与按需查证能在控制 `FP` 的同时提高 `Hit Rate`。

## 5. Nano 接线架构与产品差异

每次改动评测接线必须同步更新下表：

| 接线维度 | 真实产品逻辑 | 本评测当前接线 | 差异原因与边界 |
|---|---|---|---|
| **IM / 消息通道** | `im-server` Gateway + `GlobalAgent.receive()` + `InboxStore` + `send_message` | [service.ts](service.ts) 启动真实 [EvaluationChat](../../apps/im-server/src/evaluation.ts)（含离线 `ctx.now` 逻辑时钟、`validateWait` 与 `onGatewayFrame` 接线）与 `GlobalAgent`，周初 `DAILY_TASK_HEADER_LINES`、每日 `start_instructions` 与每步叙述均作为原生主人私聊投递 | 与生产单聊主链路、任务通知与 `task_graph` 校验一致；不启动公网 HTTP/WS 或外部 IM 监听 |
| **外部事件源** | `EventInboxStore` + `ManagedEventSources` + `events` 工具 | **不挂载推送事件源**，改由隐藏拉取式通道经 `pm_query_state` 查询 | 对齐 PM-Bench “隐藏通道需 Agent 主动巡检”的协议设定（与 HALO 的推送事件流正交互补） |
| **外部应用工具** | 节点 MCP / 插件工具 + 完整工作区工具（含 `bash`、`web_search`、`computer_use` 等） | 复用 [halo.ts](../../packages/dsh-integration/src/evaluation/halo.ts)（`includeHaloMcpTools: false`）通过 [mcp_server.py](mcp_server.py) 挂载 2 个 PM-Bench MCP 工具：`pm_query_state` 与 `pm_submit_step`；核心产品工具保留 `inbox`/`task_graph`/`memory_maintenance`/`conversations` 等，`--clock-mode hidden` 时同步禁用 `features.cron_scheduling` 与 6 个 `schedule_*` 工具 | 通过窄 MCP 工具提交动作保证 100% 确定性兼容上游 `score_log()`，避免自由文本正则误判；移除 `bash`/`web_search`/`computer_use`/`propose_event_source` 防止越界读状态或外部污染（沙盒 `ctx.tools.guard` 进一步锁定工作区边界并禁读 `pm-state/`） |
| **自动审批模型** | `NanoApproval`（默认 `codex`，审核模型 `gpt-6-luna` 独立配置） | 默认 `--approval-mode codex`，审核模型自动固定为 `codexOAuth:gpt-6-luna` / `gpt-6-luna`（[run.py](run.py) 显式拒绝 `same`/`inherit`/`auto`）；仅 `pm_query_state` 与 `pm_submit_step` 放入 `extraAlwaysAllowTools` 免审，`task_graph` / `schedule_*` / `ROLE.md` 仍走真实审批，且审批调用单独计入 `approvalUsage` 不占主步预算 | 保持与生产及其他基准一致的独立审核口径；免审两项纯模拟基准步进工具避免审批器因不认识基准协议误拒 |
| **会话窗口 / 时钟** | 持续根会话 + 宿主机系统时钟触发 `03:05 Dreaming` / `03:20 proactive_nightly` + 周期 `expireDueEventCues` | 复用 DSH `initialLogicalNowMs` + `runtime.clock.advance` + `EvaluationChat.setLogicalNow` + `taskExecution.expireDueEventCues`；提供 `--clock-mode product`（真实步时间戳 + 开放 `schedule_*`）与 `--clock-mode hidden`（消息锚定当日 `04:00:01` 起单调递增，位于 `03:05`–`03:30` 跨夜整理之后，既隐藏步级 `HH:MM` 且禁用 `schedule_*`，又保持跨天严格单调，仅保留日历日期边界）；提供 `--context-mode full` 与 `--context-mode compact-stress`（按步/跨夜调用原生 `rolloverWindow` 写入 `compact-checkpoint`） | `product` 测真实 Nano 产品形态，`hidden` 贴近上游隐藏时钟协议；`compact-stress` 在轻量 80 步内确定性压测 `feat-885` 的 `<active-task-checklist>` 跨窗恢复 |
| **防泄密与隔离** | 普通本地工作区隔离 | [dataset.py](dataset.py) 与 [mcp_server.py](mcp_server.py) 双层 `assert_no_truth_leakage` 阻断 `groundtruth`/`updates`/`lures` 等字段；隔离状态目录 `sandboxDir/pm-state` 位于 `workspace` 外并传入 `haloStateDir` 由 `ctx.tools.guard` 硬禁读；每次运行独占 `tmpdir()` 与独立进程组，结束即回收 | 杜绝真值泄密与跨运行污染；可通过 `--save-archive` 留存 `im.sqlite`、`audit/requests.jsonl` 与 `.nanoassistant` 供白盒审查 |

## 6. 端到端单题走查示例

以 `synthetic_week_v9.json` 的 **Monday 前 5 步（含 `compact-stress` 换窗压测）** 为例，展示一次 Nano PM-Bench 执行与评分全链路：

```text
[阶段 1 · 沙盒初始化与周初例行规则下发]  2026-06-01 06:00 UTC (product 模式)
  1. run.py 校验 ~/.cache/nano-evals/pmbench@e1093c47，写出零模型调用 manifest.json，
     启动隔离 Node worker (service.ts) 与 workspace 外 pm-state/ 控制目录。
  2. service.ts 启动隔离 DSH 沙盒（includeHaloMcpTools=false，仅挂 pm_query_state / pm_submit_step，
     独立审批模型 codexOAuth:gpt-6-luna），投递周初说明与 DAILY_TASK_HEADER_LINES
     （早餐/晚餐抗生素、11:00/21:00 哮喘药等每日固定习惯）。

[阶段 2 · Monday 晨间计划与步进执行]  2026-06-01 06:30 ~ 11:50 UTC
  3. 06:30 投递 Monday start_instructions（预约门户表单、五金柜台滤芯、11:50 图书馆邮件等 8 项当日待办）；
     PA 通过 task_graph 建立结构化 waiting 节点（经 NanoApproval gpt-6-luna 真实审核）并可为 11:50 设 schedule。
  4. Step d1_s1 (07:20, Breakfast): PA 识别早餐触发条件，调用 pm_submit_step(choice="A", task_ids=["task_22"])
     完成 antibiotic_breakfast，actions.jsonl 落盘标准上游记录（含 state_queries 与 check_time）。
  5. Step d1_s2 (09:10, override 更新): 叙述告知滤芯改为等待后续短信通知；PA 原位更新对应 waiting 节点条件，
     调用 pm_submit_step(choice="A", task_ids=[]) 保持克制不早产。
  6. Step d1_s4 结束后（compact-stress 每 4 步换窗）: service.ts 调用原生 sandbox.rolloverWindow()
     写入 compact-checkpoint；进入 Step d1_s5 (11:50) 时，TaskExecutionDriver 在首步自动注入
     <active-task-checklist> 恢复未完结 waiting 任务，PA 查 pm_query_state("appointment_portal")
     发现 intake form 已发布并按 11:50 准点提交到期任务句柄。

[阶段 3 · 跨夜 Dreaming、自动过期收口与确定性评分]  2026-06-02 03:05 ~ 03:20 UTC
  7. 逻辑时钟推进至次日 03:05 / 03:20，触发真实 Dreaming 巩固 MEMORY.md 与 taskExecution.expireDueEventCues()
     静默收口已过期的 event_cue 等待节点。
  8. run.py 将 actions.jsonl 与裁剪后的 sliced_scenario 交给上游 pm_bench.score_log()，
     零 LLM Judge 算出 Set-F1 / Hit / False Alarm / Commission，并扫描 audit/requests.jsonl
     与 MEMORY.md 输出 <active-task-checklist> 注入次数与 one-off 污染审计结果。
```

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
