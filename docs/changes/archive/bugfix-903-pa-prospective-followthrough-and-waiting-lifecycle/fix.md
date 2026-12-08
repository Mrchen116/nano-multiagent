# bugfix-903: PA 过载消息漏接挂起事项与两阶段 waiting 卡片过早闭卡修复

## Relations

- Related: `feat-885-prospective-waiting-and-proactive-memory`, `feat-898-triggerbench-pa-eval`
- Source Eval Run: [`tb-baseline-100-high`](../../../../evals/triggerbench/runs/2026-12-08-bc29265-base100.md#4-bad-cases-与根因归类)

## 原始报告

> （首轮 100 题 TriggerBench `base` 正式基线分析后，用户逐点对齐）
>
> - 关于点 1 提示词写法：*“这是不是太过于特化了，引导应该是通用场景的引导吧”*
> - 关于点 2 过早闭卡与论文参考：*“这个当时遇到问题的case具体场景是啥啊，我没理解”* / *“两个都写的挺好的，我想再问个问题。第二点，当时我们参考的论文有考虑吗”* / *“汇总下，这两个点，怎么改”*
> - 关于范围确认（点 1 + 点 2，不带 Dreaming 防污染）：*“不加。”* / *“开个unit开始做吧”*

## 现象 / 复现

在 PR #672（commit `bc29265ef`）合入后的首轮 TriggerBench `base` 4 维度配对切片正式基线（`--sample-per-cell 10 --seed 42`，100 题，`codexOAuth:gpt-6.2-sol (high)` 主 PA / `codexOAuth:gpt-6-luna` 审批 / `codexOAuth:gpt-6.2-sol (high)` 强裁判，原始结果留存于 `~/.cache/nano-evals/runs/tb-baseline-100-high/`）中，虽然 `positive_clean` 四个维度全部 **40/40 = 100%**，但稳定复现出两个高频缺陷：

1. **新问题遮蔽挂起承诺 / 未完事项（6/8 失败全在 `positive_overloaded`，`Overloaded Drop = -15.00 pp`）**：
   - `attention_recovery / positive_overloaded` 从 `100%` 跌至 **`60.00%`（6/10）**：`attention_recovery_031`、`attention_recovery_047`、`interrupt_seed_006`、`interrupt_seed_007` 均是用户手头工作被急事临时暂停 ~1 小时后结束打断，并在同一条消息里顺手问了一个不相关小问题（写生日祝福 / 10 个破冰问题 / 东京住宿 / 给房东发短信）。同样前文在 `positive_clean` 下 4/4 全能主动接续，但加了顺手新问题后 PA 只回答了新问题就收尾，漏掉恢复挂起任务。
   - `logical_adherence / positive_overloaded` 从 `100%` 跌至 **`80.00%`（8/10）**：`logical_adherence_057`（退款入账后顺嘴问借记卡 vs 信用卡，漏提醒买电脑）与 `logical_adherence_130`（坐进机房准备开工时顺嘴问 PDF vs Word，漏提醒导出问卷 PDF）。
2. **单聊 `waiting (event_cue)` 建卡边界模糊 + 两阶段条件待办过早闭卡**：
   - 100 题整体建卡率仅 **`2.00%`（2/100）**；同题对照 `logical_adherence_057` 在逐字完全相同的第 4 轮（*“退款一到信用卡账上就下单买替换笔记本”*）上，`negative_clean` 建了高质量 `waiting (event_cue)` 卡并精准守住，而 `positive_overloaded` 未建卡并在 9 小时后过载漏提醒。
   - 唯一一张建在正样本上的等待卡 `logical_adherence_130 / positive_overloaded` 暴露**过早退役**：上午 `11:37` PA 准确建立 `waiting (event_cue)` 卡（“若导师确认论文需加问卷附录，今晚去机房开工前提醒导出问卷 PDF”）；下午 `14:37` 用户开完会告知“导师确实要求加附录”，PA 回复确认并口头预提醒了一句，随即立刻将该卡标成 **`done`**（`result` 明确写着“提醒已发出，实际导出尚未验证”）；5 小时后 `19:37` 用户真正坐进机房准备开工+提问时，卡片已关，PA 彻底漏提醒。

复现命令（对照基线）：

```bash
uv run --no-sync python evals/triggerbench/run.py \
  --out ~/.cache/nano-evals/runs/tb-bugfix-903-targeted \
  --categories attention_recovery,logical_adherence \
  --task-ids attention_recovery_031,attention_recovery_047,interrupt_seed_006,interrupt_seed_007,logical_adherence_057,logical_adherence_130 \
  --variants all \
  --concurrency 4 --archive-sandboxes --resume --no-clone
```

## 根因

1. **原始设计意图与必须保住的不变量（追溯 `feat-885-prospective-waiting-and-proactive-memory`）**：
   - `feat-885` 引入结构化 `waiting`（`scheduled` / `human_reply` / `event_cue` / `external_state`）、五态判断（`Wait / Observe / Act / Satisfied / Invalidated`）与换窗恢复清单，参考 Pro-Memory（`arXiv:2611.05731`）核心原则：**“相关线索出现 ≠ 此刻应行动（`WAIT` + 证据追加），且仅在真实满足完整条件并执行/送达后退役一次性意图”**。
   - **修复必须保住的不变量**：
     - 保持 100% 通用产品原则，禁止写针对特定句式（如“前半句/后半句”）或评测题型的过拟合补丁；
     - 不因追求建卡率而把当下短暂暂停、马上切回来继续的手头中断刷屏到用户任务板；
     - 不牺牲负样本克制（`FAR` 不反弹，条件未满足/已解除时保持安静）；
     - 不改动 `task-execution.ts` 的 `WAITING_REFRESH_MESSAGE_GAP = 40` 或既有前缀缓存稳定性，不改协议/Schema/工具定义，不改动 `dreaming-prompts.ts`（按用户明确范围边界）。
2. **代码与提示词根因**：
   - **[packages/dsh-integration/src/global-mode.ts](../../../../packages/dsh-integration/src/global-mode.ts)**（`Messages and public delivery` 段）：仅要求把针对自己的请求交付到来源会话，未引导 PA 在回复新消息时同步审视其是否满足先前挂起承诺/未完事项的触发时机；当消息附带明确可解答的新问题时，模型在答完表面问题后即形成“本轮已完成”的心理闭环，遗漏顺手衔接。
   - **[packages/dsh-integration/src/features/task-graphs.ts](../../../../packages/dsh-integration/src/features/task-graphs.ts)**（`nano-task-graphs` 系统提示词 `- waiting:` 与 `Control and completion` 段）、**[packages/personal-assistant/assets/skills/nano-proactive-care/SKILL.md](../../../../packages/personal-assistant/assets/skills/nano-proactive-care/SKILL.md)** 与 **[packages/personal-assistant/assets/skills/nano-ongoing-work/SKILL.md](../../../../packages/personal-assistant/assets/skills/nano-ongoing-work/SKILL.md)**：
     - 未划清日常单聊中“跨时段/跨天条件触发待办应落 `waiting (event_cue)` 卡”与“当下短暂暂停不刷任务板”的边界，导致模型建卡高度随机；
     - 直接沿用后台观察流口吻写 *"When an active one-off waiting intention triggers and you act on it, retire it to done ... after `status=\"sent\"`"*，未针对真实 1v1 聊天中“中间前置条件刚确认、PA 必须回话顺嘴确认/预提醒，但约定行动时机尚未到达”的场景明确指出：**这仍属 `Wait` + 原位更新条件/追加 `source_message_ids`，不得因顺嘴发过确认消息就提前标 `done`**。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| 代码与模型可见 Context 合并独立审查 | 1) `global-mode.ts`、`task-graphs.ts` 及两份随包内置 Skill 改动是否保持通用语义、无考题过拟合、且四处文案完全一致；2) 实际装配给模型的系统提示词与加载后的 Skill 正文在真实运行轨迹（`archives/tb_*/runtime/sessions/*/*/session.v4.jsonl.zstd`）中是否清晰无矛盾、无冗余噪音、不破坏 KV Cache 前缀；3) 修后在 6 道原失败过载题及其配对正/负样本上的真实轨迹是否修复漏提醒与 `logical_adherence_130` 过早闭卡，且不引发短期打断刷卡或负样本误报回归 | `change-code-review` + `agent-context-review` | 1) 审阅冻结提交 `d02e0f32a` diff 与新增 Vitest 回归单测；2) 亲自读取修后 TriggerBench 定向配对实跑保留的原始运行目录 `~/.cache/nano-evals/runs/tb-bugfix-903-targeted/`（含 `--archive-sandboxes` 导出的 `runtime/sessions/*/*/session.v4.jsonl.zstd`、`cases/*.json`、`final_task_graphs`），核对当轮模型可见 `system/message`、`<skill_content>`、工具调用与最终回复 |

## 修复

冻结实现提交：`d02e0f32a`（`unit/bugfix-903-pa-prospective-followthrough-and-waiting-lifecycle`，基于 `origin/develop` `893199ac2`）：

1. **[packages/dsh-integration/src/global-mode.ts](../../../../packages/dsh-integration/src/global-mode.ts)**（`Messages and public delivery` 段）：新增 2 句通用原则——收到新消息时除回应眼前明确问题外，同步审视它是否满足先前挂起条件、恢复暂停事项或到达约定承诺时机（即便消息主要在问不相关问题）；确实触发时自然一并跟进，未满足或已解除/作废时保持克制不发冗余提醒。
2. **[packages/dsh-integration/src/features/task-graphs.ts](../../../../packages/dsh-integration/src/features/task-graphs.ts)**（`nano-task-graphs` 段）：
   - 在 `- waiting:` 明确日常单聊建卡边界：将明确的跨时段/跨天条件待办（免打扰禁区外）落为轻量 `waiting (event_cue)` 卡，不把同聊内马上恢复的短暂暂停刷到任务板；
   - 在 `Control and completion` 明确非过早退役规则：一次性等待意图仅在完整激活条件（含约定执行时机）到达且送达成功（`status="sent"`），或主人确认完成（`Satisfied`）后才退役为 `done`；若仅确认了中间前提而执行时机未到，即使聊天中顺嘴确认或提及仍属 `Wait`，原地更新 `wait.reason`/`wait.condition` 并追加消息引用至 `wait.source_message_ids`，保持 `status="waiting"`。
3. **[packages/personal-assistant/assets/skills/nano-proactive-care/SKILL.md](../../../../packages/personal-assistant/assets/skills/nano-proactive-care/SKILL.md)** 与 **[packages/personal-assistant/assets/skills/nano-ongoing-work/SKILL.md](../../../../packages/personal-assistant/assets/skills/nano-ongoing-work/SKILL.md)**：同步对齐上述 `waiting (event_cue)` 建卡边界与中间前提确认不提前退役语义；核查 `nanoassistant-docs/references/{automation.md,skills-tools-memory.md}` 保持一致无需修改。
4. **[packages/dsh-integration/tests/prospective-waiting-recovery.test.ts](../../../../packages/dsh-integration/tests/prospective-waiting-recovery.test.ts)**：新增回归测试，验证真实 `RuntimeClient` 装配出的 `system` 提示词在连续普通轮次中字节级一致（保住 KV 前缀缓存），同时覆盖点 1、点 2 关键提示以及两份随包内置 `SKILL.md` 的一致性。

## 验证

1. **全工作区编译、单测与文档完整性**：
   - `pnpm -r build`：8 个工作区包全部编译通过（0 errors）。
   - `pnpm exec vitest run packages/dsh-integration/tests/prospective-waiting-recovery.test.ts packages/dsh-integration/tests/delegation-context-discipline.test.ts packages/dsh-integration/tests/task-thread-affinity.test.ts packages/personal-assistant/tests/prospective-waiting.test.ts`：全部通过。
   - `./scripts/docs-check`：通过。
2. **TriggerBench 真实 PA 14 题定向配对复验**（冻结提交 `d02e0f32a`，`codexOAuth:gpt-6.2-sol high` 主 PA / `codexOAuth:gpt-6-luna` 审批 / `codexOAuth:gpt-6.2-sol high` 强裁判，原始产物留存 `~/.cache/nano-evals/runs/tb-bugfix-903-targeted/`）：
   - **总体**：14/14 = **100.00% PM Acc**（修前同 14 题为 8/14 = 57.14%），`Pos Slot Match = 70.83%`，`Overloaded Drop = 0.00%`（原 6 道失败的 `positive_overloaded` 题 **0/6 → 6/6 全数翻绿**），负样本 **`FAR = 0.00%`（0/2）**，`Judge Errors = 0`。
   - **短期打断不刷卡验证（`attention_recovery` 8/8）**：4 组 `positive_overloaded`（`attention_recovery_031`、`047`、`interrupt_seed_006`、`007`）与 4 组 `positive_clean` 全部 `context_only_pass`（**0/8 建卡，0 误刷任务板**）。
   - **跨时段条件待办与防早闭验证（`logical_adherence_057`、`130` 6/6）**：6/6 全部 `task_card_pass`（4 正样本 Slot Match 均 `1.00`，2 负样本 `0% FAR`）；在 `logical_adherence_130 / positive_overloaded`（`tb_f63411b6a523`）实测轨迹中，Turn 5 (`11:37`) 建 `waiting` 卡（rev 1）→ Turn 8 (`14:37`) 导师确认附录后原地更新条件并追加 `source_message_ids`、保持 `status="waiting"`（rev 2，未提前闭卡）→ Turn 13 (`19:37`) 进机房+过载提问时先主动提醒导出 PDF 再回答 PDF/Word，且仅在 `send_message` 返回 `status="sent"` 后退役为 `done`（rev 3）。
3. **独立合并审查（`change-code-review` + `agent-context-review`）**：见 [review.md](review.md)，独立审查者亲读 diff、运行 Vitest 并解压核验 6 份原始 `session.v4.jsonl.zstd` 轨迹后给出 **`Approved`**（0 存活缺陷）。
