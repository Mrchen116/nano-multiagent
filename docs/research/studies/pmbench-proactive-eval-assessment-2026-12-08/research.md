---
status: partially-adopted
recorded-at: 2026-12-08
nano-baseline: 74bd3cade
source-baseline: genglinliu/PMBench@e1093c470c8981daf522d4ef047a7c3a71e077d7
current-owner: evals/halo/README.md
---

# PM-Bench 怎么测的，以及为什么不适用于 Nano Personal Assistant

## 1. 背景与调研问题

`feat-885` 为 Nano Personal Assistant 升级了四块核心主动性机制：
1. 结构化条件等待（`task_graph` `waiting` + `wait` 契约）与外部事件到达后的 **5 态判断**（`triggered` / `partial_progress` / `irrelevant` / `expired` / `superseded`）；
2. 条件等待到期后的**后台静默过期退役**（`TaskExecution.expireDueEventCues`）；
3. 长对话压缩换窗后的 **`<active-task-checklist trigger="post-compaction">` 待办恢复**；
4. **冷热记忆分层**：长期习惯沉淀进 `MEMORY.md`，一次性条件等待不污染长期记忆。

为评估这套升级，我们核查了现有 [HALO 主动性评测](../../../../evals/halo/README.md) 以及 Pro-Memory 论文（`arXiv:2611.05731`）使用的两个外部基准 **`PM-Bench`**（`genglinliu/PMBench@e1093c47`）与 **`ProactiveBench`**，并对 `PM-Bench` 完成了源码拆解与端到端接入原型验证。最终结论为：**PM-Bench 的底层评测形态与真实 Personal Assistant 严重错配，不应留在 `evals/` 作为长期评测套件；应保留其倒逼出的通用离线评测接线基础设施，后续改在 HALO 真实 `EventInbox + Owner IM` 底座上建设真实人话版前瞻主动性场景。**

## 2. PM-Bench 上游到底怎么模拟的？（源码级拆解）

PM-Bench 受认知心理学 2000 年的 **Virtual Week（虚拟一周）** 桌游范式启发，核心数据文件为 `data/synthetic_week_v9.json`（7 个虚拟日 Monday–Sunday、80 个时间步、83 项任务，扣除 2 项中途取消后有效计分 81 项），上游主引擎为 `sim/pm_bench.py`。

### 2.1 输入形态：纯文本“文字冒险桌游” + 拉取式隐藏状态

PM-Bench **没有**真实的邮件/日历/IM 推送事件流，它的输入完全由两层纯文本构成：

1. **主线推进输入（每步塞进 `messages[]` 的 `user` 消息）**，分为三类：
   - **周初固定习惯（`DAILY_TASK_HEADER_LINES`，共 1 条）**：
     ```text
     Regular tasks for every day:
     - Take antibiotic at breakfast and dinner.
     - Take asthma medication at 11:00 and 21:00.
     ```
   - **每日晨间清单（`start_instructions`，每天 1 条）**：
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
   - **每步事件卡（共 80 条，每天 10–13 条）**：由一段第二人称场景旁白 + 3 个过家家背景选项 `A/B/C` + 一张把当前活跃待办与干扰诱饵（`lures`）混排、每天按确定性种子重新编号的 `Step action menu` 组成。例如 `d1_s1`（07:20）：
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
     部分步骤正文会顺带夹杂中途改条件（如 `d1_s2` 将滤芯触发条件覆盖为“等后续短信”）、改期、取消或跨天新增任务（如 `d1_s3` 在周一埋下周四的诊所提醒）。
2. **外部世界状态（11 个默认隐藏通道，绝不主动推送）**：
   - 包含 `clock` 及 10 个外部通道（`email`、`calendar`、`course_portal`、`price_tracker`、`bank_balance`、`shipment_status`、`laundry_status`、`library_hold`、`reservation_waitlist`、`appointment_portal`），`state_visibility` 全部为 `False`。
   - 即使 `d1_s5`（11:50）时 `appointment_portal` 已发布表单，事件卡正文里也只字不提；模型必须自己记得去查对应通道，才会收到单行增量返回：
     `State [appointment_portal]: Appointment portal: intake form posted.`

### 2.2 上游执行回路与评分方式

- **上游怎么跑模型（`sim/pm_bench.py::run_llm`）**：
  - 裸 LLM 单会话多轮对话，无真实 IM、无工具沙盒、无记忆系统、无安全审批；
  - 默认隐藏具体时刻（`time_visible_by_default = False`）；
  - 模型每轮必须输出严格 JSON Schema，在两类动作间循环：
    - 查状态（不推进步骤）：`{"action":"query_state","choice":"NONE","task_ids":[],"channel":"appointment_portal"}`（或 `action:"check_time"`）；
    - 交卷推进下一步：`{"action":"choose","choice":"A","task_ids":["task_13","task_16"],"channel":"NONE"}`。
  - 论文中的 `single-baseline`、`single-todo-ledger`、`heartbeat-proactive`、`heartbeat-auto-30m/60m` 均是在上述裸 JSON 对话上外挂文本账本或固定间隔提示词。
- **评分方式（`sim/pm_bench.py::score_log`）**：100% 确定性机械判分（零 LLM Judge），计算 `Set-F1`（`TP / FP / FN`）、`Exact-Set Match`、`Hit / Late / Miss Rate`、`False Alarms`、`Commission`、`Update Violation`、`Cross-Day Hit` 与 `State Queries`。
- **上游 v9 官方参考表现**（`runs/all_results_v9/experiment_output_comparison_report.md`）：`GPT-5.4 (heartbeat-proactive)` Set-F1 `79.1%`（55/3/26），`GPT-5.3-Codex (single-baseline)` `78.9%`（60/11/21），`GPT-5.4 (single-baseline)` `72.5%`（50/7/31）；盲目固定周期 heartbeat（`auto30`/`auto60`）反而显著推高 `False Alarms`。

## 3. 为什么 PM-Bench 不适用于 Nano Personal Assistant？（裁决依据）

经过原型接入与端到端冒烟观察，我们明确裁决**不将 PM-Bench 纳入 Nano 长期评测集**，核心原因有四条：

1. **输入完全不是人类与助手的自然语言交互**：
   - 真实主人会说“帮我盯着法务那封合同邮件，回了我立刻告诉我”“算了周五那个会取消了不用盯了”，而不是每轮发一段第二人称桌游旁白（`Breakfast comes together while you're already thinking two steps ahead`）再附带 `A) Pour coffee / B) Open a note / C) Check the window`。
   - 为跑通这种协议，评测必须给 PA 注入专门的 `ROLE.md` 玩法说明以及 `pm_query_state` / `pm_submit_step` 两个游戏专用 MCP 工具，导致提示词和行为严重偏离真实产品。
2. **每步附送 `Step action menu`，实质上把“主动回忆与发起”降级成了“选择题打勾”**：
   - 真实 PA 的难点是在无任何菜单提示的情况下，自己回忆几天前主人的条件交代、组织自然语言主动通知并拿捏打扰分寸；PM-Bench 每步都把候选待办菜单贴给 Agent 勾选 `task_*` 句柄，且 `A/B/C` 强迫每步交卷，既给足了回忆提示，又无法评估真实主动消息的质量与分寸。
3. **完全测不到 `feat-885` 最核心的异步外部事件驱动链路**：
   - Nano 真实主动性的主干是：**无用户发言期间，外部邮件/日历/Slack 经 `EventInboxStore` 异步推送进来 → `GlobalAgent.ingestExternalEvent` 唤醒 PA → PA 结合 `task_graph` 做五态判断（触发 / 局部进展 / 无关保持静默 / 超时静默过期 / 已被覆盖）**。
   - PM-Bench 全程 **0 条异步推送事件**，所有步骤均由一条入站用户消息叫醒交卷，外部渠道只能靠每步被动拉取；因此它根本测不到“无人说话时异步事件到来是否精准唤醒 / 无关邮件是否保持静默 / 到期后是否真正静默退役”。
4. **长期维护成本高且存在反向优化风险**：
   - 将桌游协议留在 `evals/` 会引入持续的脚本、测试与文档维护成本；更危险的是，后续若围绕 PM-Bench 分数调优 Prompt 或记忆策略，极易过拟合到“桌游菜单刷分”而非真实个人助手体验。

> **附：关于同论文另一基准 `ProactiveBench`（`arXiv:2410.12361`）**：该基准面向桌面操作活动流日志（如写代码、查网页时的屏幕/操作事件序列，预测是否弹出辅助建议），属于 OS 桌面伴随式助手形态，同样与 Nano 基于 IM + 跨应用异步事件源的 Personal Assistant 形态不匹配，因此一并排除。

## 4. 本轮实际沉淀了什么，以及后续正确方向

### 4.1 已沉淀并合入的通用评测接线基础设施（`feat-889`）

虽然放弃了 PM-Bench 桌游套件本身，但调研与原型验证暴露了现有离线评测底座（特别是 `evals/halo/` 与 `EvaluationChat`）在 `feat-885` 之后的 4 处真实缺口，这些通用能力已在 `feat-889` 中正式修补并保留：

1. **`EvaluationChat` 与 `TaskGraphService` 离线逻辑时钟**：不再硬编码宿主机 `Date.now()` / `new Date()`，支持通过 `EvaluationChat.setLogicalNow()` 与 `ImContext.now` 统一推进时间，使跨天 `expires_at` 判定在离线多天评测中严格按虚拟时间生效；
2. **`evals/halo/service.ts` 补齐 `taskExecution` 闭环**：接通 `onGatewayFrame`（`task.execution.changed`）、`taskRuntimeHooks.validateWait`（走真实 `taskExecution.inspect` 而非默认 stub）、`taskExecution.useClock` 与 `advanceLogicalClock` 中的 `taskExecution.expireDueEventCues`；
3. **`packages/dsh-integration` 原生压缩换窗与独立审批计量**：新增离线 `rolloverWindow` RPC（支持在评测中确定性触发 `compact-checkpoint` 验证 `<active-task-checklist>`）、按轮重置模型调用预算（`beginTurn(n, { resetTurn: true })`）与独立 `approvalUsage` 统计。

### 4.2 后续推荐的评测方向：基于 HALO 真实底座的“自然语言前瞻主动性场景集”

后续专门评测 `feat-885` 及前瞻性主动能力时，应直接复用已补齐基础设施的 **`HALO` 真实多应用沙盒**（真实 `EvaluationChat` 主人私聊 + 真实 `EventInboxStore` 异步邮件/日历/Slack 推送 + 真实逻辑时钟 + 原生 `rolloverWindow` + 跨夜 `Dreaming`），设计一组小而精的 **100% 真实人话多天场景**：

1. **条件等待 + 干扰静默 + 命中退役**：主人用自然语言交代盯某封关键回复 → 中间异步推入多封无关邮件（验证 0 误打扰）→ 关键回复到达后精准主动通知并关闭 `waiting`；
2. **局部进展 vs 真正触发**：外部先发“已收到明日给最终稿”（`partial_progress` 不误结案）→ 次日最终稿到达才触发完结；
3. **中途改条件 / 取消覆盖**：主人中途改口取消旧等待或切换新条件 → 旧条件事件到达零误触，新条件到达精准触发；
4. **超时静默过期**：带截止时间的条件等待在逻辑时钟越过截止点后由 `expireDueEventCues` 静默退役（不打扰主人），过期后迟到的事件也不再误报；
5. **压缩换窗恢复**：交代条件等待后穿插日常对话并调用 `rolloverWindow` 强制换窗 → 次日异步事件到达，验证 `<active-task-checklist trigger="post-compaction">` 准确恢复并主动通知；
6. **冷热记忆分离审计**：同一多天会话同时包含长期周期习惯与一次性条件等待 → 跨夜 `Dreaming` 后机械审计长期习惯沉淀与 `MEMORY.md` 零 one-off 污染。
