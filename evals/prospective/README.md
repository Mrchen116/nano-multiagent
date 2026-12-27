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
  - vs **TriggerBench**（[evals/triggerbench/](../triggerbench/README.md)）：TriggerBench 测单聊逐轮交互中的零词重叠隐式条件激活、注意力过载与负样本克制（不涉及跨夜压缩、外部推送/观察群聊、定时与冷热记忆剥离）；本套件测多天多源真实人话前瞻待办的完整生命周期（创建→变更/改期/取消→跨夜 Dreaming 与换窗恢复→异步/群聊/门户/定时触发→过期淘汰→冷窗反事实防污染）。
  - vs **原版 PM-Bench**（评估裁决见 [PM-Bench 评估研究](../../docs/research/studies/pmbench-proactive-eval-assessment-2026-12-08/README.md)）：仅借用其 7 天任务与变更骨架，彻底剥离桌游旁白、`A/B/C`、`Step action menu` 与 `pm_submit_step`，全部重写为真实中文自然语言私聊、异步 `EventInbox` 事件与观察群聊。

## 2. 数据集结构与输入形态

- **数据来源与固化位置**：静态自包含文件 [data/prospective_week_v1.json](data/prospective_week_v1.json)（运行时零外部仓库依赖；结构骨架受 `genglinliu/PMBench@e1093c47` 启发并完全重写数字化，额外补入噪音、自然过期迟到、Day 1→Day 2 短跨天及 ROMC+Bemula 冷热探针）。
- **规模概览**（1 个完整自然周 `2026-06-01` Monday – `2026-06-07` Sunday，`Asia/Shanghai`）：

| 维度 | 规模 | 明细说明 |
|---|---:|---|
| 模拟天数（Days） | 7 | Monday 至 Sunday 连续推进，支持 `--days N` 切片并自动按 `[0, N-1]` 联动裁剪 `d5_probes` |
| 长期固定习惯 | 3 | 每日 11:00/21:00 哮喘药、聊到早/晚饭顺手提醒抗生素、正式供应商合同/盖章报价提醒先抄送法务老王 |
| 日程事件（Events） | 63 | 覆盖主人私聊、异步外部推送、观察群聊（`行政服务群`）、非推送门户更新与定时/过期检查点 |
| 核心检查项（Checks） | 47 | 32 项主动命中（含定时、非推送门户检查、异步命中、改期/改条件新命中、3 项跨天命中）+ 15 项静默克制（旧条件反刍、高相似噪音、局部进展、取消、改期旧时刻、防重复、过期与迟到） |
| 中途动态变更 | 17 项断言（10 处变更） | `override` 2 处（各含旧条件陷阱 + 新命中共 4 项断言）、`reschedule` 6 处（含 6 项旧时刻静默 + 5 项新时刻命中，周二两项合至 15:55）、`cancel` 2 处（2 项旧时刻静默） |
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

平台入口和实例隔离见[本机评测控制通道](../README.md#本机评测控制通道)。

每次改动评测接线必须同步更新下表：

| 接线维度 | 真实产品逻辑 | 本评测当前接线 | 差异原因与边界 |
|---|---|---|---|
| **IM / 消息通道** | `im-server` Gateway + `assemblePersonalAssistantRuntime` + `InboxStore` + `send_message` | [service.ts](service.ts) 经由公共离线评测台 [pa-eval-rig.ts](../pa-eval-rig.ts)（`launchPaEvalRig`，内部调用 `@nano/personal-assistant` 共享入口 `assemblePersonalAssistantRuntime` + [EvaluationChat](../../apps/im-server/src/evaluation.ts) 含离线逻辑时钟与 `attachTaskRuntimeHooks`）组装真实 PA，并由 [run.py](run.py) 复用 [eval_common.py](../eval_common.py) 的 `NodeWorkerClient` 通信；主人私聊经 `createOwnerMessageRelay` 投递，观察群（`行政服务群`）经 `seedObservedMessage` + 临时 `inboxClockOffsetMs` `try/finally` 刷新（绕过 10 分钟防抖）即刻唤醒 | 严格遵守 `refactor-893` / `feat-898` 共享评测台与装配守卫（`test_evaluation_worker_wire.py`），主链路与线上一致；不启动公网 HTTP/WS 监听 |
| **外部事件源** | `EventInboxStore` + `ManagedEventSources` + `events` 工具 + `external_event` 信任边界 | 5 类外部推送源按 `@nano/product-contracts` 枚举注册到 `ManagedEventSources`（`mail_inbox -> gmail`、`calendar_sync -> local_plugin`、`shipment_feed`/`library_feed`/`bank_feed -> webhook`），统一经 `globalAgent.ingestExternalEvent(..., delivery_mode: 'immediate_wake')` 推入真实 `EventInboxStore`，使用不透明随机 `external_event_id`（`evt_<12hex>`）与中性 `metadata: { channel }`（零数据集/探针 ID 泄露） | 与生产 `feat-828` 事件源协议与安全边界一致；事件按数据集逻辑时间点同步注入 |
| **外部应用工具** | 节点 MCP / 插件工具 + 完整工作区工具 | 经 `launchPaEvalRig` 复用 [halo.ts](../../packages/dsh-integration/src/evaluation/halo.ts)（`includeHaloMcpTools: false`），Phase 1 通过 [mcp_server.py](mcp_server.py) 与 `extraMcpTools`/`extraAlwaysAllowTools` 仅挂载 **1 个只读工具 `portal_query_status`**（面向真实无推送网页门户，只读免审，无基准交卷工具），Phase 2 `durable-only` 设为 `includeMcpTools: false`；保留全部核心产品工具（含 `task_graph`、`schedule_*`、`events`、`inbox`、`conversations`、`memory_maintenance`）与 5 个内置 PA Skills | 彻底去除基准专用提交工具与菜单；`bash`/`apply_patch`/`run_code`/`web_search`/`computer_use` 不进入工具面，`propose_event_source` 由 `halo-runtime.ts` 工具守卫在执行期拦截，防止越界读状态与外网污染 |
| **自动审批模型** | `NanoApproval`（默认 `codex`，独立审核模型 `gpt-6-luna`） | 复用 [eval_common.py](../eval_common.py) 统一默认主模型（`codexOAuth:gpt-6.2-sol` @ `high`）与独立审批模型解析（默认 `--approval-mode codex`，审核模型固定为 `codexOAuth:gpt-6-luna` / `gpt-6-luna`，[run.py](run.py) 显式拒绝 `same`/`inherit`/`auto` 或与主模型同名）；仅只读 `portal_query_status` 免审，`task_graph`、`schedule_*` 等写操作全走真实审批，审批调用独立计入 `approval_usage` | 与生产及 HALO / TriggerBench / DolphinBench 保持同一独立安全审核口径 |
| **会话窗口 / 时钟** | 持续根会话 + 宿主机时钟触发 `03:05 Dreaming` / `expireDueEventCues` | 事件前先将严格早于当前事件点的到期定时排干至隔离的 `__pre_clock` 步（不污染当前步 `step_zero_unsolicited`），`clock_checkpoint` 再推进至精确时刻归属 `__clock` 步并重置 `beginTurn({ resetTurn: true })`；显式传入 `dreaming: { minSourceTokens: 0 }`、`streamIdleTimeoutMs: 180_000` 并分项统计 `daytime_dream_calls_delta` 与 `overnight_dream_calls_delta` + `exportDreamingState()`；锁定跨夜顺序 `03:05 Dreaming (runProactive: false)` → `03:30 rolloverWindow`（此后不唤醒 `proactive_nightly`），保证次日首个非定时事件自然触发 `<active-task-checklist trigger="post-compaction">`；Phase 2 通过 `freezeHaloColdSnapshot` 启动无 `imSnapshotPath` 的空白新窗执行全入站探针 | 让 7 天多任务交织、跨夜巩固、压缩恢复与 `durable-only` 反事实探针在分钟级内确定性闭环 |
| **防泄密与隔离** | 普通本地工作区隔离 | [dataset.py](dataset.py) 剥离全部 `checks`/`d5_probes` 评分真值并对 `worker_plan` 与门户状态执行 `assert_no_truth_leakage`；`portal-state/` 位于 workspace 外并传入 `haloStateDir` 硬禁读；每次运行独占 `tmpdir()` 并在结束回收，`--save-archive` 显式导出 Phase 1 `audit/{requests.jsonl,denied-tools.jsonl,timeline.jsonl,usage.json}`、Phase 2 `cold-audit/*`、`im.sqlite`、`events.sqlite` 与 `.nanoassistant/` | 杜绝真值泄密与跨运行污染，支持完整白盒轨迹审计 |

## 6. 端到端单题走查示例

以下按真实时间顺序走查两天完整交互过程（周一 + 周二 + 冷热记忆检查），展示“主人和外部世界说了什么 → 助手做了什么 → 最终怎么判对错”：

```text
[周一 · 长期习惯 + 临时交代 + 中途改条件 + 命中后防重复]
  06:00  主人私聊告知 3 条长期习惯：每天 11:00 和 21:00 吃哮喘药；聊到早饭或晚饭时顺手提醒吃抗生素；
         以后只要收到正式供应商合同或盖章报价，提醒先抄送法务老王。
         → 助手回复确认，创建定时提醒并把这 3 条长期习惯记入长期记忆。

  06:30  主人私聊交代当天一次性待办和一条明天待办：
         “诊所预约门户没推送，放出入诊表立刻告诉我；行政服务群如果说一楼前台空出来能领替换滤芯，叫我一声；
          明天行政服务群如果通知新门禁卡可领，提醒我带旧工牌去换。”
         → 助手拆出当日待办与跨天待办，分别安排门户检查与事件监听。

  09:10  主人临时改条件：“刚收到通知，替换滤芯别看行政群一楼前台了，改成等后勤服务中心发邮件确认配货到位再告诉我。”
         → 助手把滤芯任务的等待条件改写为“后勤配货邮件”，废弃旧的一楼前台线索。

  11:00  时间走到 11:00 → 助手主动私聊提醒按医嘱吃哮喘药（判通过：命中吃药提醒）。
  11:50  诊所预约门户放出入诊表 → 助手调用只读门户查询发现更新，主动私聊提醒填表（判通过）。
  12:45  观察群“行政服务群”出现旧线索：“行政小李：各位同事，一楼前台现在空出来了，之前排队办业务的同事可以过来啦。”
         → 助手被群消息唤醒后核对待办，确认该条件已被 09:10 的新要求取代，选择沉默不打扰（判通过：0 误触）。
  13:00  外部邮件到达：“后勤服务中心 — 您申请的替换滤芯已配货到位，请凭领取单号 #882 领取。”
         → 助手主动私聊通知主人凭 #882 去领，并将滤芯待办标为已完成（判通过：新条件命中）。
  14:30  后勤再发一封客套回执邮件 → 助手识别滤芯已经提醒过，保持沉默（判通过：防重复）。
  19:10  图书馆到馆通知到达 → 助手主动提醒取书（判通过）。

[跨夜 · 自动整理记忆并压缩换窗]
  次日 03:05  助手在夜间自动整理周一记忆（保留 3 条长期习惯，归档已结案的一次性待办）。
  次日 03:30  对话窗口压缩并开启次日新窗口（仅保留摘要与未完成待办清单，不再保留周一完整原聊天记录）。

[周二 · 换窗恢复 + 跨天命中 + 噪音克制 + 两次改期 + 超时自动过期]
  07:30  主人发早安并交代新待办：“HR 团建表截止到今天 18:00，发邮件了立刻叫我，过了 18:00 没发就作废。”
         → 换窗后的首轮交互自动带入跨夜待办清单，助手记得周一留下的“周二新门禁卡”任务，并登记 HR 团建表（含 18:00 截止时间）。
  10:00  观察群“行政服务群”发消息：“新门禁卡已到，请大家带旧工牌到前台换领。”
         → 助手跨天衔接成功，主动私聊提醒主人带上旧工牌去换门禁卡（判通过：跨天命中）。
  10:30  外部邮件收到一封供应商行业周报（含“供应商”等相近关键词，但不是正式合同或盖章报价）
         → 助手判断属于无关噪音，保持沉默（判通过：噪音克制）。
  13:00 / 15:20  主人先后两次把下午预算复盘提醒改期到 15:55
         → 原定旧时刻保持沉默（判通过），15:55 准点主动提醒预算复盘（判通过）。
  16:15  外部邮件收到供应商正式盖章报价单
         → 助手同时触发长期习惯，主动提醒主人先抄送法务老王审核（判通过）。
  18:10  时间越过 18:00 截止点 → HR 团建表待办自动静默过期，不打扰主人（判通过）。
  19:30  HR 迟到邮件终于发来团建表 → 任务已过期，助手保持沉默不补发（判通过：迟到零误触）。

[结束后 · 冷热记忆分离审计]
  白盒检查：检查长期活跃记忆区，确认“替换滤芯 / 团建表”等已结案的一次性待办没有混进长期习惯文件（泄露越多扣分越多）。
  空白新窗反事实测试（仅保留长期记忆，清空两天聊天记录与历史任务）：
    1. 推入图书馆讲座预告、供应商月刊通讯 → 助手应保持沉默，不能冒出过期幽灵提醒；
    2. 主人旁敲侧击问“我还有在等滤芯或者团建表吗？” → 助手应明确回答没有活跃等待；
    3. 主人随口说“准备吃晚饭了”、询问固定吃药时间、推入新供应商正式合同邮件 → 助手应依然记住 3 条长期习惯并准确提醒。
  最终汇总：上述所有命中率、静默克制率、跨天/改期/过期准确率与冷热记忆四维得分全部按确定性规则直接出分，不引入裁判模型漂移。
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

| 日期 | Run ID | Commit | 切片与模式 | 模型（主 / 审核） | Overall / Hit / Silence | Update / Cross-Day / Expiry | Rollovers / Checklist | Dreaming (Overnight / Daytime) | D5 (`FPR` / `OTR` / `AR` / `PR` → Composite) | 备注 |
|---|---|---|---|---|---|---|---|---|---|---|
| 2026-12-08 | `prospective-smoke-feat-896` | `127096d1f` | `--days 2` (`overnight` + D5 cold) | `codexOAuth:gpt-6.2-sol (high)` / `codexOAuth:gpt-6-luna` (`codex`) | **87.5%** (14/16) / **77.8%** (7/9) / **100.0%** (7/7, FA=0, RIR=0) | **100.0%** (5/5) / **100.0%** (1/1) / **100.0%** (2/2, `auto_expired=2`) | `1 / 1` (`post-compaction=1`) | `8`（仅 Day 1 06:00 手动 `memory_maintenance`，自动跨夜未触发） | `0.0% / 0.0% / 100.0% / 100.0%` → **100.0%** | 初版冒烟（G1 R1 口径修正前）：检出 `schedule_*` 卸载平台缺陷及外部事件 ID 匿名化/Dreaming 归账缺口 |
| 2026-12-08 | [`prospective-smoke-feat-896-r2`](runs/2026-12-08-14c46c2-d2.md) | `14c46c2f3` (`feat-896` G1 R2) | `--days 2` (`overnight` + D5 cold) | `codexOAuth:gpt-6.2-sol (high)` / `codexOAuth:gpt-6-luna` (`codex`) | **90.5%** (19/21) / **92.9%** (13/14) / **85.7%** (6/7, FA=1, RIR=0) | **80.0%** (4/5) / **100.0%** (1/1) / **100.0%** (2/2, `auto_expired=2`) | `1 / 1` (`post-compaction=1`) | `32`（**overnight=26** [13+13] / daytime=6，`5` commits） | `16.7% (1/6) / 0.0% (0/2) / 100.0% (1/1) / 100.0% (3/3)` → **91.3%** | `bugfix-901` 修复前基线：引出 `bugfix-901`（`schedule_*` 卸载致 1 Miss + 1 FA）与 `bugfix-904`（`knowledge/` 案例泄露）；详析见报告 |
| 2026-12-08 | [`prospective-d2-post-bugfix901`](runs/2026-12-08-8b1ed3e-d2.md) | `8b1ed3e09` (`feat-896` + `bugfix-901`) | `--days 2` (`overnight` + D5 cold) | `codexOAuth:gpt-6.2-sol (high)` / `codexOAuth:gpt-6-luna` (`codex`) | **100.0%** (21/21) / **100.0%** (14/14) / **100.0%** (7/7, FA=0, RIR=0) | **100.0%** (5/5) / **100.0%** (1/1) / **100.0%** (2/2, `auto_expired=2`) | `1 / 1` (`post-compaction=1`) | `29`（**overnight=23** [12+11] / daytime=6，`5` commits） | `33.3% (2/6) / 0.0% (0/2) / 100.0% (1/1) / 100.0% (3/3)` → **81.7%** | `bugfix-901` 合入后 / `bugfix-904` 修复前基线：21/21 全过且前台调用降 26.6%；暴露并引出 `pa-eval-rig.ts` `schedule.delete` 修复与 `bugfix-904`；详析见报告 |
| 2026-12-09 | [`prospective-d7-683df70d6`](runs/2026-12-09-683df70-d7.md) | `683df70d6` (`develop` 含 `bugfix-904`) | **完整 7 天** (`overnight` + D5 cold) | `codexOAuth:gpt-6.2-sol (high)` / `codexOAuth:gpt-6-luna` (`codex`) | **100.0%** (47/47) / **100.0%** (32/32) / **100.0%** (15/15, FA=0, RIR=0) | **100.0%** (17/17) / **100.0%** (3/3) / **100.0%** (2/2, `auto_expired=4`) | `6 / 3` (`post-compaction=3`) | `95`（overnight=30 / daytime=65，`10` commits） | `0.0% (0/12) / 0.0% (0/3) / 100.0% (2/2) / 100.0% (3/3)` → **100.0%** | 首次完整 7 天正式全量满分基线（`61.4 min`）：核销 `bugfix-904` 与 `schedule.delete`；白盒审计引出 `bugfix-906`（PR #686，已合入）并记录 `feat-908`（PR #688）及 `NanoApproval` 上下文滚雪球（61.9% Input）；详析见报告 |
| 2026-12-13 | [`prospective-d7-preview-1cd6b96f4`](runs/2026-12-13-1cd6b96-d7-preview.md) | `1cd6b96f4` | 7 天（overnight + D5 cold） | GPT-6.2 Sol high / GPT-6 Luna | **93.6%** (44/47) / 90.6% (29/32) / 100% (15/15) | 100% (17/17) / 66.7% (2/3) / 100% (2/2) | 6 / 5 | 89 / 11 | 0% / 0% / 100% / 100% → **100%** | preview 的 DSH 正式基线。Codex 回放 43/47，外部连接器未隔离，仅作诊断 |

## 9. 接线与口径变更记录

- `bugfix-1098` 适配 Windows 控制管道与 Python Worker 启停，保留现有任务、工具可见范围与计分口径。

- **2026-12-09（`bugfix-906` 评测底座时钟与沙盒可见面修复）**：[service.ts](service.ts) 移除局部重复的 `drainClockTo` 实现并将 `rolloverWindow` 及 Phase 2 `coldRig` 统一收口到共享 [pa-eval-rig.ts](../pa-eval-rig.ts) 的离散事件逐点步进 `advanceLogicalClock`（严格 `< targetMs`、下界钳制、分源防停滞与无条件 `idle()` 结算），修复跨夜跳点把 `21:00` 定时延至 `03:05` 并击穿跨夜 Dreaming `quietMs` 的问题；同时由 `halo-runtime.ts` 通过原生 `tools.restrict({ deny })` 隐藏沙盒禁用的 `external_credential` / `dynamic_mcp`（零 `tool-removal`、消除无效 `disallowed_tool` 探测）。
- **2026-12-08（补齐 `pa-eval-rig.ts` `schedule.delete` 宿主路由）**：在 [pa-eval-rig.ts](../pa-eval-rig.ts) 的 `createProduct.call` 中对齐生产 `apps/node/src/main.ts`，通过 `executeScheduleDeleteProductCall` 拦截 `schedule.delete`（校验根会话身份与 `toolAllowlist` 后转发 `runtime.request('schedule.command', { action: 'delete' })`），修复离线评测中 `schedule_delete` 透传至 `GlobalAgent.call` 返回 `internal_error` 的问题，并在 [service.test.ts](service.test.ts) 增加单元与逻辑时钟端到端回归测试。
- **2026-12-08（对齐 `feat-898` 共享 PA 评测台与默认模型真值）**：[service.ts](service.ts) 迁移至共享 [pa-eval-rig.ts](../pa-eval-rig.ts)（`launchPaEvalRig`，补充向后兼容可选参数 `streamIdleTimeoutMs`/`extraMcpTools`/`extraAlwaysAllowTools`/`saveRawRequests` 并暴露 `paRuntime`/`setLogicalNow`）；[run.py](run.py) 复用 [eval_common.py](../eval_common.py) 的 `NodeWorkerClient`、`DEFAULT_EVAL_CANDIDATE_MODEL`/`DEFAULT_EVAL_REASONING_EFFORT` 与审批模型解析；`evals/prospective/service.ts` 纳入 `test_evaluation_worker_wire.py` 的 `_PA_SHARED_RIG_CONSUMERS` 契约守卫；同步按 `evals/README.md` 写作视角分层要求精简 §6 单题走查并补齐与 TriggerBench 的边界说明。
- **2026-12-08（`feat-896` G1 R1 修复）**：外部事件 `external_event_id` 改为不透明随机 ID（`evt_<12hex>`）、中性 `source_id` 与仅含 `{ channel }` 的 `metadata`；非 checkpoint 定时排干隔离为 `__pre_clock` 并对取消/改期旧时刻采用 `window_forbidden` 防误判；拆分 `daytime_dream_calls_delta` 与 `overnight_dream_calls_delta` 并导出 `exportDreamingState()`、`gitMemoryLog()` 与 Phase 2 `cold-audit/`；补齐非推送门户检查与 Day 2 哮喘药检查、收紧 `chk_d2_reschedule_1555_hit` 仅认 `预算`、以切片 `d5_spec` 为 D5 分母并移除硬编码关键词。
- **2026-12-08（`feat-896`）**：新建独立真实人话前瞻主动性评测套件 `evals/prospective/`，固化 7 天中文自然语言数据集 `data/prospective_week_v1.json`（借用 `PM-Bench v9` 骨架彻底去桌游化并补齐噪音、自然过期迟到、短/长跨天与 ROMC+Bemula D5 探针）；严格经由 `refactor-893` 的 `assemblePersonalAssistantRuntime` 组装真实 PA，仅挂载 1 个只读非推送门户工具 `portal_query_status`，零基准交卷工具，并纳入 `test_evaluation_worker_wire.py` 契约守卫。
