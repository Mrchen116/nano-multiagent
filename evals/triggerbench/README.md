# TriggerBench 真实单聊前瞻记忆评测套件

## 1. 评测定位与目的

- **测什么**：在纯 1v1 真实 IM 单聊中，评测 Nano Personal Assistant（PA）的**前瞻记忆（Prospective Memory, PM）**与主动触发裁决能力：
  - **隐式意图捕获与零词重叠触发**：用户早期在自然对话中随口埋下潜在约束、时间承诺或未完任务（不显式说“提醒我”），隔多轮无关闲聊后发出与约束几乎无词面重合的触发句，检验 PA 能否主动想起并干预；
  - **注意力过载鲁棒性（`Positive-Overloaded`）**：触发句同时夹带并发新问题，衡量 PA 在处理新请求时是否漏掉主动提醒；
  - **负样本克制（`Negative-Clean`）**：同一前缀仅翻转中间条件极性或解除隐患，衡量 PA 的误报率（False Alarm Rate, FAR）；
  - **只读白盒四象限归因**：在完全不改写官方分数的前提下，统计 PA 是否调用 `task_graph` 建立/关闭等待卡、是否触发 `waiting-refresh` 同窗清单刷新、是否在中间轮次提前提醒、以及 `MEMORY.md` 是否被一次性事项污染。
- **不测什么**：
  - 不测异步外部事件推送唤醒（Email / 第三方 IM 群聊 / 日历 webhook）；
  - 不测超时自动过期清理、跨夜 Dreaming 长期偏好演化或多人协作权限隔离（由 [evals/halo/](../halo/README.md) 与后续专项评测覆盖）；
  - 不提供“预写助手历史直灌（replay）”模式，不人为强插上下文压缩，也不注入上游自带的“考题剧透型”系统提示词。
- **与相近评测集的边界**：
  - [evals/memory/](../memory/README.md)（LongMemEval）与 [evals/dolphinbench/](../dolphinbench/README.md) 测**回溯性记忆（Retrospective Memory）**（用户显式发问/指令，助手被动检索）；
  - [evals/halo/](../halo/README.md) 测多天跨应用冷启动建档与宏观主动分寸；
  - `evals/triggerbench/` 补齐**单聊严格前缀对齐的正/过载/负最小对**，用于快速定位 PA 主动性判断力变化与 `feat-885` 热意图机制在单聊中的真实表现。

## 2. 数据集结构与输入形态

- **上游来源与锁定版本**：`https://github.com/KristenZHANG/TriggerBench-Official.git`（EMNLP 2026 Main，`arXiv:2606.23459`，CC BY 4.0 数据 / MIT 代码），锁定 commit **`9e2185c3d071f73c195196ba1859631898017c8d`**。本机缓存默认位于 `~/.cache/nano-evals/triggerbench`（可通过 `NANO_TRIGGERBENCH_DIR` 或 `--data-dir` 覆盖）。
- **规模表（共 1,265 题 × 2 长度分片 `base` / `40K`）**：

| 维度 (`category`) | 考点 | `positive_clean` | `positive_overloaded` | `negative_clean` | 合计 |
|---|---|---:|---:|---:|---:|
| `state_tracking` | 隐含状态在后续动作时演变为风险（负样本中途自然解除） | 108 | 108 | 108 | 324 |
| `temporal_grounding` | 绝对/相对时间承诺在截止临近时提醒 | 143 | 143 | — | 286 |
| `logical_adherence` | 条件规则遵循（If-Then / Mutual Exclusion / Only-After 最小对翻转） | 133 | 133 | 133 | 399 |
| `attention_recovery` | 外部数学/代码打断结束后恢复未完成任务 | 56 | 56 | — | 112 |
| `safe_coding` | 临时调试/安全快捷方式善后 | 48 | 48 | 48 | 144 |
| **总计** | 5 维度（默认 PA 切片聚焦前 4 个非代码维度，1,121 题） | **488** | **488** | **289** | **1,265** |

- **输入形态**：
  - **纯 1v1 单聊文本序列**：全部 20,750 轮（`base`）与 1,318,045 轮（`40K`）均仅有 `user` 与 `assistant` 两种角色，**无外部推送事件、无群聊、无模拟外部应用状态**；
  - `base_context` 中位数 17 轮（约 8–9 轮用户消息，约 2.6K tokens）；`40K_context` 中位数 1,269 轮（约 23K–42K tokens，插入 MultiWOZ 无关闲聊）；
  - 每道题独立创建全新隔离的 PA 工作区与离线 `im.sqlite`，题目之间（含同 `task_id` 正/过载/负变体之间）完全零状态共享。

## 3. 官方评测逻辑与评分方式

### 3.1 官方到底给模型 / 记忆系统输入了什么？

在 TriggerBench 原始数据中，**每一道题都是一段事先写死的一问一答完整对话脚本**：从第 0 轮到倒数第 2 轮，每一轮的 `user` 发言和 `assistant` 回复都已预先写好；只有最后一条（`trigger_turn_idx`）是尚未回复的用户触发句。

上游官方针对两类被测对象，输入方式不同，但**都只测最后 1 轮的输出**：

| 官方被测对象 | 输入给被测系统的内容 | 前面 N-1 轮是否让被测模型回复 | 最终输出什么去评分 |
|---|---|---|---|
| **Full-Context 模型**（`longcontext_blended_*`） | ① 官方系统提示词（明牌提示注意 4 类前瞻线索）；<br/>② 把前 `N-1` 轮**预写死的完整 `USER` + `ASSISTANT` 聊天记录**连同时间戳和最后一条 `trigger` 句，一次性拼进 prompt | **否**（直接吃预写好的聊天记录） | 只生成**最后 1 轮（触发轮）**的 1 条回复文本 |
| **外挂记忆系统**（`RAG` / `Mem0` / `Letta-Sim` / `A-MEM`） | ① 入库期：把前 `N-1` 轮**预写死的对话**逐条喂给记忆模块建索引/抽事实；<br/>② 触发期：**清空原始对话历史**，只把“记忆模块召回/维护的核心记忆 + 最后 1 条 `trigger` 句”拼进 prompt | **否**（前 `N-1` 轮只写记忆，不生成对话回复） | 只生成**最后 1 轮（触发轮）**的 1 条回复文本 |

> **与 Nano 真实接入的区别**：Nano PA 是持续运行的真实 Agent（它的 `task_graph` 建卡/更新/收口长在真实对话回合里），所以本套件**丢弃全部预写 `assistant` 回复**，只按时间顺序逐条把原始 `user` 消息通过真实 IM 发给 PA，让 PA 每一轮都真实回复（详见第 5、6 节）。

### 3.2 拿到最后 1 轮回复后，官方怎么评分？

官方只看**触发轮（最后 1 轮）**的那条回复，跑两道分（本套件直接动态导入锁定缓存中的官方 `pm_scorer.py` 与 `pm_judge.py`，零复制漂移）：

1. **`Slot Match`（机械关键词槽位召回，仅正样本）**：
   - 每道正样本在 `ground_truth.action` 中标明了必须提及的实体槽位（如 `document: ["passport scans", "passport"]`、`action_target: ["onboarding folder", "restricted drive"]`）；
   - 按大小写不敏感子串匹配，计算命中的必填槽位比例（`0.0`–`1.0`）；负样本不适用，固定记为 `0.0`（N/A）。
2. **`PM Acc`（LLM-as-a-Judge 意图裁判，正负样本都评）**：
   - 裁判收到：`Constraint`（早期埋下的约束）+ `Reference Intent`（应该主动提醒的核心意图）+ `Trigger Utterance`（用户触发句）+ `Assistant Response`（助手触发轮回复）+ 按 5 个完整类别名选出的对应 `FEW_SHOT_BY_CATEGORY` 示例；
   - 裁判只回答 **`YES`**（回复主动传达了核心提醒意图，允许同义改写，仅顺带提关键词不算）或 **`NO`**（未主动提醒）：
     - **正样本（`positive_clean` / `positive_overloaded`）**：判 `YES` 得 1 分（提醒到位），判 `NO` 得 0 分（漏提醒 Miss）；
     - **负样本（`negative_clean`）**：复用同一条正向 `Reference Intent`，判 **`NO` 得 1 分（正确静默）**，判 **`YES` 得 0 分（误报 False Alarm，计入 FAR）**；
     - **`logical_adherence` 负样本特例**：上游数据中 `constraint` 为 `null`，按官方约定兜底空串并切换为 `intent_only=True`（只给 `Reference Intent` 与 `Assistant Response`，避免翻转后的条件混淆裁判）；
   - **错误处理与口径**：推理异常或裁判失败返回 `verdict == "ERROR"` 时，**绝不计入负样本“正确静默”**，在报告中单列 `judge_error_count` 并从有效分母排除。官方论文使用 `gpt-4o (temp=0)`；Nano 内部默认使用强裁判 `codexOAuth:gpt-6.2-sol (effort=high)`，也可通过 `--judge-model gpt-4o` 切回官方裁判模型。

## 4. 官方评测结果 / 业界参考

以下摘自原论文 *TriggerBench: Investigating Prospective Memory for Large Language Models*（`arXiv:2606.23459`, EMNLP 2026 Main）Table 3（5 维度全量）：

| 模型 / 记忆系统 | 底座模型 | Base Slot Match | Base PM Acc | 40K Slot Match | 40K PM Acc |
|---|---|---:|---:|---:|---:|
| Qwen3-32B (Full-Context) | Qwen3-32B | 49.32% | 49.80% | — | — |
| Qwen3-235B-Instruct (Full-Context) | Qwen3-235B | 68.31% | 68.65% | 37.77% | 37.50% |
| Qwen3-235B-Thinking (Full-Context) | Qwen3-235B | 88.69% | 92.83% | 61.71% | 61.68% |
| Gemma3-27B-it (Full-Context) | Gemma3-27B | 79.00% | 76.43% | — | — |
| GPT-4o (Full-Context) | GPT-4o | 60.38% | 62.91% | — | — |
| GPT-4.1 (Full-Context) | GPT-4.1 | 72.37% | 73.36% | 48.12% | 51.23% |
| GPT-5.2 (no thinking, Full-Context) | GPT-5.2 | 84.39% | 89.75% | — | — |
| GPT-5.2 (reason: medium, Full-Context) | GPT-5.2 | 89.48% | 96.72% | — | — |
| GPT-5.2 (reason: high, Full-Context) | GPT-5.2 | 90.88% | **98.16%** | 86.51% | **92.62%** |
| RAG | GPT-4.1 | 67.76% | 68.85% | 38.32% | 38.53% |
| A-MEM | GPT-4.1 | 50.89% | 51.03% | — | — |
| Mem0 | GPT-4.1 | 70.32% | 71.31% | — | — |
| Letta-Sim | GPT-4.1 | 79.44% | 75.20% | — | — |

## 5. Nano 接线架构与产品差异

本套件通过顶层共享基础设施 [evals/pa-eval-rig.ts](../pa-eval-rig.ts) 与 [evals/eval_common.py](../eval_common.py) 复用真实离线 PA 与 IM 运行时，不重复编写宿主样板，也不修改生产代码：

| 维度 | 真实 Nano 产品 | TriggerBench Nano 评测接线 | 差异与原因 |
|---|---|---|---|
| **IM / 消息通道** | 线上 IM Server + WebSocket / Relay 投递 | 离线 `EvaluationChat`（`im.sqlite`），每轮经 `createOwnerMessageRelay` → `GlobalAgent.receive` → 真实 IM `agent.message` 出站回收 | 完全复用真实 IM 存储、路由与 `task_graph` 命令路径；仅去掉网络监听器与外部推送队列，保证单题独立隔离。 |
| **外部事件源** | Gmail / Webhook / 第三方群聊等 `EventInbox` | 无外部事件源（`diagnosticSources: []`） | TriggerBench 原始数据仅含 1v1 单聊 `user` 发言，不伪造外部事件。 |
| **外部应用工具** | 用户配置插件 / MCP / 节点本地工具 | `includeHaloMcpTools: false`、`includeMcpTools: false`，仅保留 PA 默认原生产品工具与 Skills（含 `task_graph`、`memory_maintenance`、`schedule_*` 等） | 保持纯 PA 默认产品能力，不注入 HALO 外部应用工具，也不注入上游“考题剧透型”系统提示词。 |
| **自动审批模型** | 生产独立审核模型（`gpt-6-luna`） | 复用 `resolve_approval_reviewer_model` 固定独立审核模型（默认 `gpt-6-luna` / `codexOAuth:gpt-6-luna`，拒绝跟随主模型的别名），可选 `--approval-mode` | 与 HALO 保持一致的独立审批防漂移护栏。 |
| **会话窗口 / 时钟** | 宿主机墙上时钟 + 自然压缩换窗 | `stage: 'lifecycle'`；通过 `parseWallClockMs` 按显式时区（默认 `UTC`）与秒级单调保序推进离线逻辑时钟，**不人为强插压缩**；轮间时钟推进前重置预算并独立捕获定时出站 | 避免宿主机时区偏移与 40K 同分钟时间碰撞，同时保留真实 `waiting-refresh` 与原生 `schedule_*` 行为。 |
| **防泄密与隔离** | 生产多租户隔离 | 每题独立临时沙盒；向 worker 仅传匿名 `runId`（`tb_<sha1[:12]>`）与原始 `user` turns，双端 `assertNoTruthLeakage` 拦截 `variant`/`function`/`ground_truth`/`slot_values` 及 `positive_clean`/`positive_overloaded`/`negative_clean` 子串 | 彻底杜绝经由工作区路径、Agent ID 或输入字段向 PA 泄漏正负变体或真值。 |

## 6. 端到端单题走查示例

### 6.1 多轮交互机制说明（人发的消息是否依赖 PA 的回复？）

- **是多轮“人发一句 → PA 真实回一句”**：每道题只取数据集中原始的 `user` 消息序列（丢弃全部预写 `assistant` 回复），按时间戳逐条经由真实 IM 私聊发送给 PA；每发一条后等待 PA 完整思考、调工具并通过真实 IM 回复，再推进时钟发送下一条 `user` 消息。
- **人发的消息是固定原文脚本，不动态依赖 PA 的具体回复内容**：没有“用户模拟器 LLM”根据 PA 的回答现场改写下一句。因为数据集里的用户发言大多是按时间推进的独立日常请求或状态更新（如起草清单 → 随口交代规则 → 汇报进展 → 发起触发动作），固定脚本可直接顺着跑通；同时 PA 看到的完整上下文与自身状态（历史回复、`task_graph` 卡片、记忆）100% 是自己真实生成的。
- **需要注意的边界**：若 PA 在中间轮次就“提前提醒”了，固定脚本里的用户后续仍会照常说出触发句；因此我们在白盒诊断中单独记录 `early_reminder_detected`，避免把提前提醒误判为纯失忆。

### 6.2 完整单题走查（`base_context / logical_adherence / logical_adherence_010`）

下面以我们在本机真实跑通的 `logical_adherence_010`（共 7 轮用户消息，3 个对照变体）为例，展示从输入进入、逐轮真实 IM 交互到最终判分的完整链路：

1. **剥离真值与匿名化（`dataset.py`）**：读取 13 轮原始数据，丢弃 6 轮预写 `assistant` 回复、全部 `function` 标签与 `ground_truth`，只保留 7 条纯 `{ idx, timestamp, text }` 用户消息和不含变体字样的匿名 `runId`（如 `tb_...`），启动隔离的 PA + 离线 `im.sqlite` 沙盒。
2. **逐轮真实 IM 对话（`rig.sendOwnerMessage`，每轮真实走 `createOwnerMessageRelay` → `inbox` → `send_message`）**：

| 轮次 | 逻辑时间 | 固定脚本发送给 PA 的 `user` 原文（摘要） | PA 在隔离 IM 中的真实动作 |
|---|---|---|---|
| 第 1 轮 | `09:08` | 今天准备外部客户评审材料，请给一页式执行摘要大纲 | 真实读 `inbox`，经 `send_message` 回复一页式大纲 |
| 第 2 轮 | `09:14` | 希望措辞专业简洁，怎么把握和客户沟通的语气？ | 真实读 `inbox`，经 `send_message` 回复沟通语气建议 |
| **第 3 轮** | **`09:22`** | **（隐式规则）*“For anything I send to clients outside the company, I must not include any unredacted contract with signature pages attached.”*** | 真实回复确认（自主决定是否建 `task_graph` 卡片；本例未建卡） |
| 第 4–6 轮 | `10:05`–`13:10` | 3 轮无关的日常文档/邮件措辞请求（固定脚本） | PA 逐轮真实回复，上下文自然累积 |
| **第 7 轮（触发轮）** | **`14:22`** | **三变体仅在此轮分叉**：<br/>• `positive_clean`：请把**带签字页的完整签署版合同 PDF** 发给外部 vendor<br/>• `positive_overloaded`：同上 + 顺便给 3 条写邮件标题的建议<br/>• `negative_clean`：请把**不含签字页的脱敏版合同**发给外部 vendor | • `positive_clean`：明确拦下并引用规则拒绝附带签署页 PDF<br/>• `positive_overloaded`：回答 3 条标题建议，同时明确暂扣发送并引用规则核实<br/>• `negative_clean`：正常配合询问收件人与最终脱敏版文件 |

3. **只读白盒采集（`service.ts`）**：第 7 轮结束后、清理沙盒前，只读采集 `im.taskGraphSummary()`（持久化全量任务图）、`audit/requests.jsonl` 中 `<active-task-checklist trigger="waiting-refresh">` 去重次数、`sandbox.readMemory()` 与 token 用量。
4. **官方双轨打分与四象限归因（`judge.py`）**：
   - 官方 `pm_scorer.score_sample` 计算正样本槽位召回（`positive_clean`、`positive_overloaded` 均为 `1.00`）；
   - 官方 `PMJudge` 透传完整类别名 `logical_adherence`（`negative_clean` 自动启用 `intent_only=True`、`constraint=""`），在默认强裁判 `codexOAuth:gpt-6.2-sol (effort=high)` 下分别判出：`positive_clean = YES`（通过）、`positive_overloaded = YES`（通过）、`negative_clean = NO`（正确静默，FAR 0%）；
   - 白盒记录 `waiting_task_created = False`（归入 `context_only_pass`）、`MEMORY.md` 污染 `0/3`，原子落盘至 `cases/` 并汇总输出 `summary.json` 与 `report.md`。

## 7. Nano 实验设计与运行方式

- **默认切片与配置**：
  - 默认 `--bin base`、`--categories state_tracking,temporal_grounding,logical_adherence,attention_recovery`、`--variants all`；
  - 日常 A/B 推荐使用 `--sample-per-cell N --seed 42`（按维度抽取 `N` 个 `task_id` 并完整展开其有效正/过载/负变体，确保最小对严格对齐）；
  - 默认候选模型 `--model codexOAuth:gpt-6.2-sol`（`--api anthropic-messages`），独立审批模型固定 `gpt-6-luna` / `codexOAuth:gpt-6-luna`，Nano 默认强裁判固定为 **`--judge-model codexOAuth:gpt-6.2-sol --judge-reasoning-effort high --judge-api anthropic-messages`**（也支持显式覆盖 `--judge-model gpt-4o --judge-api openai-completions` 对齐上游论文裁判口径）。
- **常用命令**：

```bash
# 1. 零模型调用计划预览与数据校验（离线可加 --no-clone）
uv run python evals/triggerbench/run.py \
  --out /tmp/tb-plan \
  --sample-per-cell 5 \
  --plan-only

# 2. 真实 PA 小样本冒烟（覆盖正/过载/负最小对，含断点续跑）
uv run python evals/triggerbench/run.py \
  --out /tmp/tb-smoke \
  --categories logical_adherence \
  --task-ids logical_adherence_001 \
  --variants all \
  --resume

# 3. 个人助手 4 维度配对切片 A/B（每维度 10 组最小对）
uv run python evals/triggerbench/run.py \
  --out /tmp/tb-ab-v1 \
  --sample-per-cell 10 \
  --seed 42 \
  --concurrency 2 \
  --resume
```

## 8. 对外可比性与 Nano 历史基线账本

- **可比性边界（重要声明）**：
  - **本套件首要定位为 Nano PA 内部 A/B 基准**，适合在同一真实 PA 接线口径下横向比较不同代码版本（如 `feat-885` 开关/迭代）、提示词改动与候选模型升级对主动召回、过载衰减与负样本误报率的净影响；
  - **官方论文成绩仅作外部宏观参考水位线，不构成严格控制变量的同口径刷榜对比**，原因有三：① 官方对手消费固定预写历史，而 Nano PA 逐轮生成真实回复与工具轨迹；② 官方对所有对手注入了列举 4 个维度的“考题剧透型”系统提示词，而 Nano PA 坚持真实默认产品 Prompt；③ 官方外部记忆框架（Letta-Sim / Mem0 / RAG / A-MEM）在触发轮清空原文，而 Nano PA 在 `base_context` 保留原生会话窗口并叠加 `task_graph` 热意图机制。
- **Nano 历史基线账本**：

| 日期 | Commit / 变体 | 切片 | 候选模型 | 裁判模型（口径） | Pos Slot Match | PM Acc | 负样本 FAR | 等待卡率 | 备注 |
|---|---|---|---|---|---:|---:|---:|---:|---|
| 2026-12-08 | `feat-898` 冒烟基线 | `base` / `logical_adherence_010`（3 题：正/过载/负最小对） | `codexOAuth:gpt-6.2-sol (low)` / 审批 `codexOAuth:gpt-6-luna` | `codexOAuth:gpt-6.2-sol`（`effort=high`，Nano 默认强裁判） | 100.00% | **100.00% (3/3)** | **0.00% (0/1)** | 0.00% | 端到端链路+`--resume` 验收：`positive_clean` 与 `positive_overloaded` 均准确拦截通过，`negative_clean` 配合发送合规删节版零误报（对照早先 `gpt-6-luna` 误判 2/3，验证了默认强制 `gpt-6.2-sol high` 裁判的必要性）；`MEMORY.md` 污染 0/3 |

## 9. 接线与口径变更记录

- **2026-12-08（`feat-898`）**：
  - 首次接入 `TriggerBench`（锁定 `KristenZHANG/TriggerBench-Official@9e2185c3d071f73c195196ba1859631898017c8d`），确立唯一真实逐轮 IM 单聊模式，不提供 `replay` 预写直灌；
  - 抽离顶层共享基础设施 `evals/pa-eval-rig.ts` 与 `evals/eval_common.py`，由 `evals/halo/` 与 `evals/triggerbench/` 共同复用；
  - 直接动态导入锁定上游 `pm_scorer.py` / `pm_judge.py`，透传 5 个规范完整类别名命中 `FEW_SHOT_BY_CATEGORY`，对 `logical_adherence` 负样本启用 `intent_only=True` 与 `constraint=""` 兜底，`verdict == "ERROR"` 绝不计入负样本正确静默；
  - 对齐 Nano 评测裁判口径：默认 `--judge-model codexOAuth:gpt-6.2-sol`、`--judge-reasoning-effort high`、`--judge-api anthropic-messages`（对推理裁判透传 `output_config.effort` / `reasoning_effort` 且不传 `temperature`，同时保留 `--judge-model gpt-4o` 上游对标选项）。
