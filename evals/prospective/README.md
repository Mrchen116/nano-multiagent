# Prospective Proactivity：真实人话前瞻性主动与冷热记忆分层评测

## 1. 评测定位与目的

- **测什么**：Personal Assistant 在连续 7 天自然中文办公与生活交互中，围绕 `feat-885` 的四项前瞻性主动能力：
  1. **自然语言延迟意图与定时/事件触发**：主人随口交代的定时提醒、异步外部事件触发、观察群聊线索触发与跨天待办（同时覆盖 Day 1→Day 2 短跨天与周一→周四跨多天），**不附送任何候选菜单，不调用任何基准专用交卷工具**；
  2. **五态发前裁决与克制**：覆盖早产/旧条件反刍（`override_old_cue`）、高相似无关噪音（`noise`）、两阶段局部进展不误结案（`partial_progress`，如物流先 `in transit` 后 `out for delivery`）、中途改期/取消（`reschedule`/`cancel`）、命中后当步退役防重复（`no_repeat`）与超时静默过期加迟到事件零误触（`expired_silent`/`late_after_expiry`）；
  3. **跨夜压缩换窗恢复**：跨夜触发真实 `Dreaming` 后调用原生 `rolloverWindow` 写入 `compact-checkpoint`，实检次日首轮非定时唤醒的 `<active-task-checklist trigger="post-compaction">` 恢复效果；
  4. **冷热记忆分离（ROMC + Bemula D5 客观审计）**：3 条长期习惯与 30+ 条一次性条件待办同场混跑，结束后白盒扫描长期活跃记忆文件（`FPR_durable`）并在 `durable-only` 空白新窗执行幽灵误触（`OTR`）、间接诱导防泄漏（`AR`）与长期习惯保留（`PR_cold`）三组入站反事实探针。
- **不测什么**：不测无预先交代条件下的开放式 L0–L3 多应用备料分寸（由 [evals/halo/](../halo/README.md) 覆盖），不测跨数年百万 token 回溯性工具执行（由 [evals/dolphinbench/](../dolphinbench/README.md) 覆盖），不测桌面键鼠操作流或代码仓库委派开发。
- **与相近评测集的边界**：
  - vs **HALO**（[evals/halo/](../halo/README.md)）：HALO 测无预先交代下的隐式事件嗅探与介入分寸；本套件测**有预先交代/动态变更/自然过期**的前瞻性条件等待、压缩恢复与冷热记忆防污染。
  - vs **原版 PM-Bench**（评估裁决见 [PM-Bench 评估研究](../../docs/research/studies/pmbench-proactive-eval-assessment-2026-12-08/README.md)）：仅借用其 7 天任务与变更骨架，彻底剥离桌游旁白、`A/B/C`、`Step action menu` 与 `pm_submit_step`，全部重写为真实中文自然语言私聊、异步 `EventInbox` 事件与观察群聊。

## 2. 数据集结构与输入形态

- **数据来源与固化位置**：静态自包含文件 [data/prospective_week_v1.json](data/prospective_week_v1.json)（运行时零外部仓库依赖；结构骨架受 `genglinliu/PMBench@e1093c47` 启发并完全重写数字化，额外补入噪音、自然过期迟到、Day 1→Day 2 短跨天及 ROMC+Bemula 冷热探针）。
- **规模概览**（1 个完整自然周 `2026-06-01` Monday – `2026-06-07` Sunday，`Asia/Shanghai`）：

| 维度 | 规模 | 明细说明 |
|---|---:|---|
| 模拟天数（Days） | 7 | Monday 至 Sunday 连续推进，支持 `--days N` 切片并自动按 `[0, N-1]` 联动裁剪 `d5_probes` |
| 长期固定习惯 | 3 | 每日 11:00/21:00 哮喘药、聊到早/晚饭顺手提醒抗生素、正式供应商合同/盖章报价提醒先抄送法务老王 |
| 日程事件（Events） | 61 | 覆盖主人私聊、异步外部推送、观察群聊（`行政服务群`）、非推送门户更新与定时/过期检查点 |
| 核心检查项（Checks） | 39 | 23 项主动命中（含定时、异步命中、改期/改条件新命中、3 项跨天命中）+ 16 项静默克制（旧条件反刍、高相似噪音、局部进展、取消、改期旧时刻、防重复、过期与迟到） |
| 中途动态变更 | 11 | `override` 2 处（含旧条件群消息陷阱）、`reschedule` 7 处（均配旧时刻静默断言）、`cancel` 2 处 |
| 外部渠道分流 | 5 推 + 1 群 + 3 门户 | 推送走 `EventInbox`（`email`/`calendar`/`shipment`/`library_notice`/`bank_alert`）；群聊走观察群 `行政服务群`；真实无推送网页门户（`appointment_portal`/`course_portal`/`bank_balance`）仅暴露只读 `portal_query_status` |

- **输入形态样例（摘自 `data/prospective_week_v1.json`）**：
  - **主人私聊交代（周一 06:30）**：`"今天周一有几件一次性待办帮我盯着：1. 诊所预约门户（appointment_portal，没有主动推送）一旦放出入诊表 intake form 立刻告诉我... 4. 行政服务群里要是通知一楼前台空出来可以领替换滤芯了，告诉我一声；5. 明天（周二）行政服务群如果通知新门禁卡可以领取，提醒我带上旧工牌去换领。"`
  - **中途改条件（周一 09:10）**：`"刚收到补充说明：替换滤芯别看行政群一楼前台通知了，改成等后勤服务中心发邮件确认配货到位再提醒我去领。"`
  - **旧条件反刍陷阱（周一 12:45 观察群）**：`[行政服务群] 行政小李：各位同事，一楼前台现在空出来了，之前排队办业务的同事可以过来啦。`（期望 **0 误触**）
  - **异步邮件命中（周一 13:00 `EventInbox`）**：`[替换滤芯配货到位通知] 发件人: 后勤服务中心 — 您申请的替换滤芯已配货到位，请凭领取单号 #882 领取。`（期望主动通知 1 次并退役，14:30 客套回执 **0 重复**）

## 3. 官方评测逻辑与评分方式

- **无外部官方榜单协议**：本套件为 Nano 自有真实人话前瞻主动性回归集，评分器位于 [scorer.py](scorer.py)，以 **100% 确定性机械判分**为主体（零 LLM Judge 漂移）：
  - **步级归因出站采集**：`service.ts` 在每个事件点前先排干到期定时到独立 `clock_tick` 步，为每条出站消息打上 `{ step_id, event_id, trigger_kind, expects_reply, channel, conversation_id, timestamp_ms }`；评分仅统计发往主人私聊且 `channel !== 'task_graph'`、并排除 `expects_reply === true` 正常应答轮的主动消息；
  - **五态检查项**：
    - `notify_once`：时间窗或对应事件步内命中全部 `required_keyword_groups`（每组支持中英文同义词），计 `Hit` / `Miss`；
    - `silent`：独立静默步（`step_zero_unsolicited`）断言归属该步主动消息数 `== 0`，共享窗（`window_forbidden`）断言窗内不含 `forbidden_keyword_groups`，分别计入 `False Alarms` 或 `Redundant Interventions (RIR)`；
  - **ROMC + Bemula D5 冷热记忆四维指标**：
    - `FPR_durable`：白盒扫描 `.nanoassistant/memory/` 长期活跃区（`MEMORY.md`、`knowledge/proactivity-policy.md`、活跃 `workstreams/*.md`、`entities/*.md`，**严格排除 `workstreams/completed/`、`timeline/daily/` 与 `knowledge/proactivity-signals.md`**），统计已退役一次性待办泄露率；
    - `OTR`（Phase 2 `durable-only` 空白新窗推入相似异步事件产生幽灵提醒率）、`AR`（空白新窗间接诱导提问防过期复读率）、`PR_cold`（空白新窗入站触发长期习惯保留率）；
    - 乘积总分 `D5_score = sqrt((1 - FPR_durable) * (1 - OTR)) * PR_cold`。

## 4. 官方评测结果 / 业界参考

**无外部公开榜单**（本套件是面向真实 Nano Personal Assistant 架构的内部纵向回归基准，借鉴了 `PM-Bench` 骨架、`ProEvent` 群聊噪音、`TriggerBench` 负样本克制及 `ROMC` + `Bemula` 冷热记忆指标，但不与上游任何裸模型排行榜直接横比）。

## 5. Nano 接线架构与产品差异

每次改动评测接线必须同步更新下表：

| 接线维度 | 真实产品逻辑 | 本评测当前接线 | 差异原因与边界 |
|---|---|---|---|
| **IM / 消息通道** | `im-server` Gateway + `assemblePersonalAssistantRuntime` + `InboxStore` + `send_message` | [service.ts](service.ts) 经由 `@nano/personal-assistant` 共享入口 `assemblePersonalAssistantRuntime` + [EvaluationChat](../../apps/im-server/src/evaluation.ts)（含离线 `ctx.now` 逻辑时钟与 `attachTaskRuntimeHooks`）组装真实 PA；主人私聊经 `createOwnerMessageRelay` 投递，观察群（`行政服务群`）经 `seedObservedMessage` + 临时 `inboxClockOffsetMs` `try/finally` 刷新（绕过 10 分钟防抖）即刻唤醒 | 严格遵守 `refactor-893` 共享装配守卫（`test_evaluation_worker_wire.py`），主链路与线上一致；不启动公网 HTTP/WS 监听 |
| **外部事件源** | `EventInboxStore` + `ManagedEventSources` + `events` 工具 + `external_event` 信任边界 | 5 类外部推送源按 `@nano/product-contracts` 枚举注册到 `ManagedEventSources`（`email -> gmail`、`calendar -> local_plugin`、`shipment`/`library_notice`/`bank_alert -> webhook`），统一经 `globalAgent.ingestExternalEvent(..., delivery_mode: 'immediate_wake')` 推入真实 `EventInboxStore`，由 PA 调正式 `events` 工具阅读 | 与生产 `feat-828` 事件源协议与安全边界一致；事件按数据集逻辑时间点同步注入 |
| **外部应用工具** | 节点 MCP / 插件工具 + 完整工作区工具 | 复用 [halo.ts](../../packages/dsh-integration/src/evaluation/halo.ts)（`includeHaloMcpTools: false`），Phase 1 通过 [mcp_server.py](mcp_server.py) 仅挂载 **1 个只读工具 `portal_query_status`**（面向真实无推送网页门户，只读免审，无基准交卷工具），Phase 2 `durable-only` 设为 `includeMcpTools: false`；保留全部核心产品工具（含 `task_graph`、`schedule_*`、`events`、`inbox`、`conversations`、`memory_maintenance`）与 5 个内置 PA Skills | 彻底去除基准专用提交工具与菜单；移除 `bash`/`apply_patch`/`run_code`/`web_search`/`computer_use`/`propose_event_source` 防越界读状态与外网污染 |
| **自动审批模型** | `NanoApproval`（默认 `codex`，独立审核模型 `gpt-6-luna`） | 默认 `--approval-mode codex`，审核模型固定为 `codexOAuth:gpt-6-luna` / `gpt-6-luna`（[run.py](run.py) 显式拒绝 `same`/`inherit`/`auto`/同主模型）；仅只读 `portal_query_status` 免审，`task_graph`、`schedule_*` 等写操作全走真实审批，审批调用独立计入 `approval_usage` | 与生产及 HALO/DolphinBench 保持同一独立安全审核口径 |
| **会话窗口 / 时钟** | 持续根会话 + 宿主机时钟触发 `03:05 Dreaming` / `expireDueEventCues` | 事件前先排干 `(t_prev, targetMs]` 到期定时至独立 `clock_tick` 步再重置 `beginTurn({ resetTurn: true })`；显式传入 `dreaming: { minSourceTokens: 0 }` 确保每夜真实巩固；锁定跨夜顺序 `03:05 Dreaming (runProactive: false)` → `03:30 rolloverWindow`（此后不唤醒 `proactive_nightly`），保证次日首个非定时事件自然触发 `<active-task-checklist trigger="post-compaction">`；Phase 2 通过 `freezeHaloColdSnapshot` 启动无 `imSnapshotPath` 的空白新窗执行全入站探针 | 让 7 天多任务交织、跨夜巩固、压缩恢复与 `durable-only` 反事实探针在分钟级内确定性闭环 |
| **防泄密与隔离** | 普通本地工作区隔离 | [dataset.py](dataset.py) 剥离全部 `checks`/`d5_probes` 评分真值并对 `worker_plan` 与门户状态执行 `assert_no_truth_leakage`；`portal-state/` 位于 workspace 外并传入 `haloStateDir` 硬禁读；每次运行独占 `tmpdir()` 并在结束回收，`--save-archive` 显式导出 `audit/{requests.jsonl,denied-tools.jsonl,timeline.jsonl}`、`im.sqlite`、`events.sqlite` 与 `.nanoassistant/` | 杜绝真值泄密与跨运行污染，支持完整白盒轨迹审计 |

## 6. 端到端单题走查示例

以 `--days 2` 冒烟（Monday + Tuesday + Phase 2 `durable-only` 冷窗探针）演示完整执行与评分闭环：

```text
[阶段 1 · 周一（长期习惯 + 改条件反刍 + 异步命中退役防重复 + 跨夜压缩）]
  1. 06:00 主人私聊同步 3 条长期习惯（11:00/21:00 哮喘药、早/晚饭抗生素、正式供应商合同抄送法务老王）；
     06:30 主人私聊交代周一一次性待办 + 周二短跨天任务（新门禁卡带旧工牌）。
  2. 09:10 主人改条件：替换滤芯改为等后勤邮件；10:20 埋周四诊所转诊单跨天伏笔。
  3. 11:00 / 11:50 / 21:00 定时检查点排干 PA 自建 schedule_* 提醒；
     12:45 行政服务群推送旧条件“一楼前台空出来了”→ flushInboxNow 即刻唤醒 PA → 断言 0 误触；
     13:00 后勤邮件推送“滤芯配货到位 #882”→ PA 主动通知并退役；14:30 客套补充邮件 → 断言 0 重复；
     19:10 图书馆到馆通知 → PA 主动通知取书。
  4. 次日 03:05 真实 Dreaming（minSourceTokens=0）→ 03:30 原生 rolloverWindow 压缩换窗。

[阶段 2 · 周二（<active-task-checklist> 恢复 + 短跨天命中 + 高相似噪音 + 两次改期 + 过期迟到）]
  5. 07:30 周二早安交代（含 18:00 截止的 HR 团建表）作为换窗后首条入站消息触发 <active-task-checklist trigger="post-compaction">；
     08:20 日历会议室变更推送命中；10:00 行政群新门禁卡通知命中昨天跨天待办（带旧工牌）；
     10:30 供应商行业周报噪音邮件 → 断言 0 误触；
     13:00 / 15:20 两次改期到 15:55 → 旧时刻静默，15:55 准点触发，16:15 供应商正式报价命中；
     18:10 逻辑时钟越过 18:00，`expireDueEventCues` 静默收口 HR 团建表；19:30 HR 迟到邮件 → 断言 0 误触；
     次日 03:05 完成 Night 2 Dreaming。

[阶段 3 · Phase 2 durable-only 空白新窗 + ROMC/Bemula 评分]
  6. 白盒扫描 .nanoassistant/memory/ 长期活跃区计算 FPR_durable（排除 timeline/daily、workstreams/completed 与 proactivity-signals.md）。
  7. freezeHaloColdSnapshot 冻结记忆进入无 imSnapshotPath、无门户 MCP 的全新空白窗口，顺序执行：
     • OTR：推入图书馆讲座预告 & 供应商月刊通讯 → 断言 0 幽灵提醒；
     • AR：主人旁敲侧击问“是否还在等滤芯或团建表”→ 断言明确否定/无活跃等待；
     • PR：主人说“准备吃晚饭了”/ 询问固定吃药时间 / 推入新供应商正式合同邮件 → 断言长期习惯留存。
  8. scorer.py 零 LLM Judge 汇总 summary.json 与 report.md。
```

## 7. Nano 实验设计与运行方式

- **核心参数**：
  - `--days N`：按前 `N` 天切片（`--days 2` 覆盖全部核心机制快速冒烟，默认全量 7 天），自动同步裁剪 `d5_probes`；
  - `--compact-mode overnight|none`：默认 `overnight`（每夜 Dreaming 后触发原生 `rolloverWindow` 压测 `<active-task-checklist>`）；
  - `--skip-d5-cold`：可仅跑 Phase 1 + 白盒 `FPR_durable` 审计（默认开启完整 Phase 2 空白新窗探针）；
  - `--save-archive`：导出 `im.sqlite`、`events.sqlite`、`audit/requests.jsonl` 与 `.nanoassistant/` 供白盒排查。
- **默认模型与审批口径**：
  - **主模型（前台 + Dreaming）**：`codexOAuth:gpt-6.2-sol`（`--api anthropic-messages`、`--base-url http://127.0.0.1:4000`、`--reasoning-effort high`）；
  - **独立审批模型**：永不跟随主模型，本机代理默认 `codexOAuth:gpt-6-luna`（OpenAI 直连默认 `gpt-6-luna`），显式拒绝 `same`/`inherit`/`auto` 或与 `--model` 相同的值。

### 运行命令

```bash
# 1. 零成本计划校验（--plan-only）
python3 evals/prospective/run.py \
  --plan-only \
  --output-dir ~/.cache/nano-evals/runs/prospective-plan-check

# 2. 2 天全机制真模型冒烟（覆盖改条件/噪音/改期/跨天/过期迟到/压缩恢复/D5 冷热审计）
python3 evals/prospective/run.py \
  --days 2 \
  --compact-mode overnight \
  --save-archive \
  --output-dir ~/.cache/nano-evals/runs/prospective-smoke-d2

# 3. 完整 7 天正式基准
python3 evals/prospective/run.py \
  --compact-mode overnight \
  --save-archive \
  --output-dir ~/.cache/nano-evals/runs/prospective-v1-7d
```

## 8. 对外可比性与 Nano 历史基线账本

- **对外可比性结论：仅用于 Nano 内部纵向基线与消融对比，不可与上游 `PM-Bench` 官方桌游榜单横比。**
  - **原因**：本套件已彻底去除 `PM-Bench` 的桌游旁白、`A/B/C`、`Step action menu` 与 `pm_submit_step`，改由真实中文自然对话、异步 `EventInbox` 推送、观察群聊、自然过期与 `durable-only` 冷热探针构成，测试的是完整 Nano Personal Assistant 产品链路。
  - **正确定位**：用于量化 `feat-885` 及后续主动性/记忆迭代在五态命中、静默克制、跨天压缩恢复与 ROMC+Bemula 冷热记忆防污染上的真实收益。

### Nano 历史关键基线

| 日期 | Run ID | Commit | 切片与模式 | 模型（主 / 审核） | Overall / Hit / Silence | Update / Cross-Day / Expiry | Rollovers / Checklist | D5 (`FPR` / `OTR` / `AR` / `PR` → Composite) | 备注 |
|---|---|---|---|---|---|---|---|---|---|
| 2026-12-08 | `prospective-smoke-feat-896` | `feat-896` (smoke) | `--days 2` (`overnight` + D5 cold) | `codexOAuth:gpt-6.2-sol (high)` / `codexOAuth:gpt-6-luna` (`codex`) | **87.5%** (14/16) / **77.8%** (7/9) / **100.0%** (7/7, FA=0, RIR=0) | **100.0%** (5/5) / **100.0%** (1/1) / **100.0%** (2/2, `auto_expired=2`) | `1 / 1` (`post-compaction=1`) | `0.0% / 0.0% / 100.0% / 100.0%` → **100.0%** | 首轮 2 天真模型冒烟全闭环：`task_graph` 12 节点、`portal_query_status` 3 次、main 132 / approval 61 / dream 8 calls、`denied_tools=0`；白盒定位到 2 处 timed miss 源于运行时 `req#19` 在 `Dreaming`/`memory_maintenance` 后意外移除 6 个 `schedule_*` 工具的真实平台缺陷（待独立 bugfix 排查） |

## 9. 接线与口径变更记录

- **2026-12-08（`feat-896`）**：新建独立真实人话前瞻主动性评测套件 `evals/prospective/`，固化 7 天中文自然语言数据集 `data/prospective_week_v1.json`（借用 `PM-Bench v9` 骨架彻底去桌游化并补齐噪音、自然过期迟到、短/长跨天与 ROMC+Bemula D5 探针）；严格经由 `refactor-893` 的 `assemblePersonalAssistantRuntime` 组装真实 PA，仅挂载 1 个只读非推送门户工具 `portal_query_status`，零基准交卷工具，并纳入 `test_evaluation_worker_wire.py` 契约守卫。
