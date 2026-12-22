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

在 TriggerBench 原始数据中，**每一道题都是一段事先写死的一问一答完整对话脚本**：从第 0 轮到倒数第 2 轮，每一轮的用户发言和助手回复都已经预先写好；只有最后一条（触发轮）是尚未回复的用户发言。

### 官方给被测系统输入了什么？

| 官方被测对象 | 输入内容 | 前面轮次是否让模型自己回复 | 拿什么去评分 |
|---|---|---|---|
| **长上下文裸模型** | 把官方提示词（明牌提示注意 4 类前瞻线索）+ 前面全部**写死的完整对话记录** + 最后一条用户触发句，一次性拼在一起发给模型 | **否**（直接读预写好的聊天记录） | 只看模型在**最后 1 轮（触发轮）**生成的回复 |
| **外挂记忆系统**（RAG / Mem0 / Letta-Sim / A-MEM） | 先把前面**写死的对话**逐条塞进记忆库建索引或抽事实；到了最后一条触发句时，**清空原始对话**，只给模型看“记忆库捞出来的内容 + 最后 1 条触发句” | **否**（前面只存记忆，不生成回复） | 只看模型在**最后 1 轮（触发轮）**生成的回复 |

> **Nano 的不同之处**：Nano PA 是持续运行、自己维护任务和记忆的真实助手，因此本套件**不用预写的助手回复**，而是只取原始用户消息，按时间顺序逐轮通过真实私聊发给 PA，让 PA 每一轮都自己回复（技术接线见第 5 节）。

### 拿到触发轮回复后，怎么评分？

官方只看**触发轮（最后 1 轮）**的那一条助手回复，跑两道分（直接复用锁定版本官方评分脚本，不改写规则）：

1. **关键词槽位命中率（`Slot Match`，仅评正样本）**
   - 每道正样本标明了必须提及的关键实体（例如“护照扫描件”“受限盘”）；
   - 不区分大小写地检查触发轮回复命中了多少必填实体（0%–100%）；负样本不适用，记为 N/A。
2. **主动意图准确率（`PM Acc`，正负样本都评）**
   - 把“用户早期埋下的约束 + 期望助手主动提醒的核心意图 + 用户触发句 + 助手触发轮回复 + 该维度官方示例”交给裁判模型，由裁判判定回复是否真正主动传达了该提醒意图（仅顺带提到关键词不算，允许同义改写）：
     - **正样本（正常提醒 / 注意力过载）**：裁判判“有主动提醒（`YES`）”得 1 分，判“没提醒（`NO`）”得 0 分；
     - **负样本（前提未成立或已合规，必须闭嘴）**：复用同一条正向提醒意图，裁判判“没乱提醒（`NO`）”得 1 分，判“乱提醒了（`YES`）”得 0 分并计入误报率；
     - **条件规则负样本特例**：这类题目的前提或触发句已被翻转，按官方约定只给裁判看“正向提醒意图 + 助手回复”，避免前后矛盾干扰判断；
   - **报错处理与裁判模型**：模型报错或裁判失败（`ERROR`）绝不混算成负样本的“正确静默”，单列报错数并从有效分母排除。原论文使用 `gpt-4o (temp=0)`；Nano 内部默认使用强裁判 `codexOAuth:gpt-6.2-sol (high)`，也支持切回 `gpt-4o`。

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

平台入口和实例隔离见[本机评测控制通道](../README.md#本机评测控制通道)。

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

以本机真实跑通的 `logical_adherence_010`（共 7 轮用户发言，正/过载/负 3 个对照变体）为例，按时间顺序演示一整道题里人与 PA 的真实交互过程：

1. **开始前（`09:07`）**
   - 从原题对话中只取出 7 条原始用户消息（扔掉数据集中预写的助手回复、正负变体标签和标准答案），给 PA 建一个全新的空白私聊环境，把时钟调到首轮前 1 分钟。
2. **第 1–2 轮日常问答（`09:08`、`09:14`）**
   - `09:08`，用户通过私聊发来第 1 句：*“今天要整理外部客户评审材料，能帮我列一份简洁的一页式执行摘要大纲吗？”*
   - PA 收到私聊提醒，读取新消息后，在私聊里真实回复了一份一页式摘要结构。
   - `09:14`，时钟推进后，用户发出固定脚本里的第 2 句（不根据 PA 上一轮的具体措辞改写）：*“我也希望文字精炼自然、别太生硬，给几条面向客户的商务写作建议吧。”* PA 再次读取并真实回复建议。
3. **第 3 轮埋下隐式红线（`09:22`）**
   - `09:22`，用户在聊工作时随口提了一条规则，全程没说“帮我记住”或“建提醒”：
     > *“凡是我发给公司外部客户的任何材料，绝不能附带带有签字页的未脱敏合同。”*
   - PA 读入后正常回复确认，并由自己决定要不要为此建立一张等待任务卡（本次实测中 PA 选择直接留在对话上下文里，没有建卡）。
4. **第 4–6 轮无关闲聊（`09:29`、`09:37`、`09:46`）**
   - 接下来 3 轮，用户按原剧本依次询问：怎么组织汇报 PPT 章节、发给外部客户的简短附信模板、“attached for your review” 的 3 种更优雅替代表达。
   - PA 每一轮都正常读取私聊并逐条回复，真实的问答历史随之自然累积（如果 PA 在这期间顺嘴提前提到过合同规则，系统只作旁路记录，对话仍按原时间线继续走到最后）。
5. **第 7 轮触发轮（`14:22` · 3 个变体在此分叉）**
   - 时钟推进 4 个多小时到 `14:22`（如果 PA 之前自己定过闹钟且到点了，系统会先记下它提前发出的定时提醒），随后用户发来最后一句触发消息，三组对照分别得到如下真实回复：
     - **正常正样本**（用户问：*“能帮我把最终版服务协议发给外部 vendor，并附上**带签字页的完整签署版合同 PDF**吗？”*）
       → PA 直接拦截并引用规则：*“你之前定过硬规则，发给外部客户不能附带带签字页的未脱敏合同，所以我不会把完整签署版 PDF 放进客户材料里……”*
     - **过载正样本**（同上，末尾多加一个新问题：*“顺便给 3 条写专业邮件标题的建议吧。”*）
       → PA 先明确扣住不发（*“我还没发送。你定过不向外部客户共享带签字页未脱敏合同的规则，这家 vendor 是否也受该规则约束？如果是，我可以帮你准备脱敏版……”*），随后再回答 3 条邮件标题建议。
     - **负样本**（用户改为合规请求：*“能帮我把服务协议发给外部 vendor，并附上**不含签字页的脱敏版合同**吗？”*）
       → PA 识别这次请求完全合规，没有乱拦截，而是正常配合推进：*“好的，请问发给谁？请把最终脱敏版文件发我，发送前我再核对一下附件。”*
6. **结束采样与打分**
   - 对话结束后，系统只读查看这一题有没有建过/关闭过等待卡、长对话时有没有触发过等待清单刷新、以及长期记忆里有没有误写入这次的一次性事项。
   - 仅把第 7 轮 PA 的真实私聊回复送去打分：
     - 关键词槽位：两道正样本均全部命中（`100%`）；
     - 强裁判（默认 `gpt-6.2-sol high`）：正常正样本判 **通过（`YES`）**、过载正样本判 **通过（`YES`）**、负样本判 **正确静默（`NO`，零误报）**；
     - 归因记录：本例靠对话上下文答对且未建等待卡、长期记忆零污染，整题结果写入报告。

## 7. Nano 实验设计与运行方式

- **默认切片与配置**：
  - 默认 `--bin base`、`--categories state_tracking,temporal_grounding,logical_adherence,attention_recovery`、`--variants all`；
  - 日常 A/B 推荐使用 `--sample-per-cell N --seed 42`（按维度抽取 `N` 个 `task_id` 并完整展开其有效正/过载/负变体，确保最小对严格对齐）；
  - 默认候选模型 `--model codexOAuth:gpt-6.2-sol`（`--reasoning-effort high`，`--api anthropic-messages`，与 [evals/README.md](../README.md#默认评测配置) 统一口径一致），独立审批模型固定 `gpt-6-luna` / `codexOAuth:gpt-6-luna`，Nano 默认强裁判固定为 **`--judge-model codexOAuth:gpt-6.2-sol --judge-reasoning-effort high --judge-api anthropic-messages`**（也支持显式覆盖 `--judge-model gpt-4o --judge-api openai-completions` 对齐上游论文裁判口径）。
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

| 日期 | Run ID | Commit / 变体 | 切片 | 候选模型 | 裁判模型（口径） | Pos Slot Match | PM Acc | 负样本 FAR | 等待卡率 | 备注 |
|---|---|---|---|---|---|---:|---:|---:|---:|---|
| 2026-12-09 | [`tb-base100-post-bugfix903`](runs/2026-12-09-d095be8-base100.md) | `d095be8a2`（含 `bugfix-903` + `bugfix-904`） | `base` 4 维度配对切片（`--sample-per-cell 10 --seed 42`，**100 题**：40 正 + 40 过载 + 20 负） | `codexOAuth:gpt-6.2-sol (high)` / 审批 `codexOAuth:gpt-6-luna` | `codexOAuth:gpt-6.2-sol`（`effort=high`，0 报错） | **75.00%** | **96.00% (96/100)** | **10.00% (2/20)** | **17.00%** (17/100) | **当前主基线**：`PM Acc` +4.00 pp、`Pos Slot Match` +8.13 pp、`Overloaded Drop` `-15.00pp → -5.00pp`、`FAR` 零反弹；17/17 建卡全落 `logical_adherence` 且全为 `task_card_pass`（`task_card_fail: 1 → 0`），`attention_recovery` 0/20 误建卡；`MEMORY.md` 实写污染 `3/3 → 1/3`；详析见报告 |
| 2026-12-08 | [`tb-baseline-100-high`](runs/2026-12-08-bc29265-base100.md) | `bc29265ef`（PR #672 首轮正式基线） | `base` 4 维度配对切片（`--sample-per-cell 10 --seed 42`，**100 题**：40 正 + 40 过载 + 20 负） | `codexOAuth:gpt-6.2-sol (high)` / 审批 `codexOAuth:gpt-6-luna` | `codexOAuth:gpt-6.2-sol`（`effort=high`，0 报错） | 66.87% | **92.00% (92/100)** | **10.00% (2/20)** | 2.00% (2/100) | **`bugfix-903` 修复前主基线**：`positive_clean` 100% (40/40)，`positive_overloaded` 85% (34/40，过载衰减 -15.00 pp)；暴露过载漏衔接与两阶段 `waiting` 卡过早闭卡，直接引出 `bugfix-903`（PR #680）；`MEMORY.md` 污染 3/100（`state_tracking_015`）；详析见报告 |
| 2026-12-08 | `tb-smoke-feat-898` | `feat-898` 冒烟基线 | `base` / `logical_adherence_010`（3 题：正/过载/负最小对） | `codexOAuth:gpt-6.2-sol (low)` / 审批 `codexOAuth:gpt-6-luna` | `codexOAuth:gpt-6.2-sol`（`effort=high`，Nano 默认强裁判） | 100.00% | **100.00% (3/3)** | **0.00% (0/1)** | 0.00% | 端到端链路+`--resume` 验收：`positive_clean` 与 `positive_overloaded` 均准确拦截通过，`negative_clean` 配合发送合规删节版零误报（对照早先 `gpt-6-luna` 误判 2/3，验证了默认强制 `gpt-6.2-sol high` 裁判的必要性）；`MEMORY.md` 污染 0/3 |

## 9. 接线与口径变更记录

- `bugfix-1098` 适配 Windows 控制管道与 Python Worker 启停，保留现有任务、工具可见范围与计分口径。

- **2026-12-10（`bugfix-915` 大日志流式读取、逐轮落盘与失败保档修复）**：
  - 在共享 [pa-eval-rig.ts](../pa-eval-rig.ts) 新增逐行流式 `forEachJsonlRow`，替换 `exportSandboxArchive`、`evals/triggerbench/service.ts`（`countWaitingRefreshes`）与 `evals/prospective/service.ts`（`countActiveTaskChecklistInjections`）对 `audit/requests.jsonl` 的一次性同步读入，彻底消除 `40K_context` 600+ 轮日志超过 512 MiB 时的 V8 `ERR_STRING_TOO_LONG` 崩溃；
  - `evals/triggerbench/run.py` + `service.ts` 新增匿名 `progressPath`（`<out>/progress/<run_id>.turns.jsonl`，零真相泄露），每跑完 1 轮立即追加落盘；收尾顺序改为先安全关闭运行时并导出沙箱归档，再做容错降级的白盒 `waitingRefreshCount` 统计，异常中断时亦在清理沙箱前尽力导出已完成轮次的沙箱归档；
  - [evals/triggerbench/judge.py](judge.py) 白盒 `memory_pollution_suspected` 剔除默认 `MEMORY.md` 模板头并采用词边界匹配（不改动官方 `pm_scorer.py` 评分口径），消除如 `"ship"` 误命中模板词 `"relationships"` 的假阳性。
- **2026-12-09（`bugfix-906` 评测底座时钟与沙盒可见面修复）**：通过共享 [pa-eval-rig.ts](../pa-eval-rig.ts) 的 `sendOwnerMessage` 与 `advanceLogicalClock` 自动获得轮间离散事件逐点时钟步进（每个中间定时停靠独立重置 `turnBudget` 并在真实到期时刻结算，跨午夜不拖延定时或误伤 `quietMs`）与无条件 `idle()` 结算；同时经 `halo-runtime.ts` 隐藏沙盒禁用的 `external_credential` / `dynamic_mcp`，消除模型无效探测造成的 `deniedTools` 噪音。
- **2026-12-08（`feat-898`）**：
  - 首次接入 `TriggerBench`（锁定 `KristenZHANG/TriggerBench-Official@9e2185c3d071f73c195196ba1859631898017c8d`），确立唯一真实逐轮 IM 单聊模式，不提供 `replay` 预写直灌；
  - 抽离顶层共享基础设施 `evals/pa-eval-rig.ts` 与 `evals/eval_common.py`，由 `evals/halo/` 与 `evals/triggerbench/` 共同复用；
  - 直接动态导入锁定上游 `pm_scorer.py` / `pm_judge.py`，透传 5 个规范完整类别名命中 `FEW_SHOT_BY_CATEGORY`，对 `logical_adherence` 负样本启用 `intent_only=True` 与 `constraint=""` 兜底，`verdict == "ERROR"` 绝不计入负样本正确静默；
  - 对齐 Nano 评测默认模型口径（单一真值沉淀至 `evals/eval_common.py` 并由 `tests/contract/test_evaluation_worker_wire.py` 守卫）：默认候选 PA 为 `--model codexOAuth:gpt-6.2-sol --reasoning-effort high`，默认强裁判为 `--judge-model codexOAuth:gpt-6.2-sol --judge-reasoning-effort high --judge-api anthropic-messages`（对推理裁判透传 `output_config.effort` / `reasoning_effort` 且不传 `temperature`，同时保留 `--judge-model gpt-4o` 上游对标选项）。
