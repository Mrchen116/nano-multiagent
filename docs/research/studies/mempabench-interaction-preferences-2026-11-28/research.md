---
status: research-snapshot
recorded-at: 2026-11-28
nano-baseline: edaf05e03 (local develop); c306fa3f6 (origin/develop)
source-baseline: mempabench@45dea874cc5cf9dad4bec5646cd2456eaab5bc3a (arXiv:2610.30485)
current-owner: evals/README.md
---

# MemPABench 交互偏好记忆基准深度拆解与 Nano 取舍

## 1. 基线与研究问题

```text
recorded_at: 2026-11-28
nano_commit: edaf05e03 (local develop); c306fa3f6 (origin/develop)
upstream: mempabench/mempabench (https://github.com/mempabench/mempabench)
upstream_commit: 45dea874cc5cf9dad4bec5646cd2456eaab5bc3a
paper: arXiv:2610.30485 ("Why Bother Me Again? Benchmarking Personal Agent Memory for Interaction Preferences")
datasets: mempabench/mempabench-personas, mempabench/mempabench-traces (CC-BY-4.0)
scope: README.md, docs/{adding_a_memory_backend,running}.md, configs/{run_config,setting_definitions}.yaml, memory/{conditions/nanobot_file_memory,file/backend}.py, pa/agent/{memory.py,ix/specs.py}
current_landing: Dreaming 情境范围保留已写入 specs/gateway/agent-capabilities.md；不接入 MemPABench 原装 Python Harness，后续浓缩交互剧本与 Dreaming 串味检查待评测单元裁决
```

核心问题：
1. MemPABench 与 LongMemEval、DolphinBench 在测量维度上有什么本质差异？
2. 其实验揭示的四条核心结论是什么，源码层面的真实成因是什么？
3. 为什么它的原装 Harness 不适合作为 Nano PA 的端到端运行底座，而它的哪些资产值得 Nano 直接吸收？

---

## 2. MemPABench 到底在测什么：补齐「隐式交互习惯 × 场景分化 × 动态改口」维度

将三类主流记忆基准放在一起看，各自的测量对象完全正交：
- **LongMemEval**（[`evals/memory`](../../../../evals/memory/longmemeval-methods.md)）：记事实 → **答对问题（QA）**；
- **DolphinBench**（[方法记录](../../../changes/archive/feat-677-memory-evaluation/dolphinbench-methods.md)）：记事实与业务规矩（遛狗要求、常去咖啡店、日程留白） → **调对工具完成任务（Action）**；
- **MemPABench**：记**「交互习惯与协作分寸（Interaction Preferences）」** → **学会怎么跟主人打交道**（该先请示再做还是直接干？该详细解释还是极简给结论？该主动触达还是等主人问？），核心目标是降低长期协作中的**交互负担（Interaction Burden）**。

其具体构造机制如下：

- **长周期隐式流露与动态改口**：4 个匿名化模拟用户（`user_a`…`user_d`），每人经历跨度 4 个月的 **99 个在线会话**（94 个日常任务会话 + 5 次事件驱动的偏好变更，覆盖 26 个领域、83 个工具）。模拟用户从不直接宣称抽象偏好，只在多轮对话中通过纠正、追问或默许自然流露习惯。
- **14 项交互属性 × 双场景（Work / Personal = 28 格偏好矩阵）**（定义于 `configs/setting_definitions.yaml`）：
  - **输出表达（Output Realization）**：`tone_formality`（`Casual / Consultative / Formal`）、`verbosity`（`Terse / Detailed`）、`emotional_engagement`（`Task-focused / Relationship-focused`）、`guidance_level`（`Assumed / Guided`）、`reasoning_visibility`（`Show / Hide`）、`uncertainty_expression`（`Express / Hide`）、`solution_breadth`（`Low / High`）；
  - **交互序列（Interaction Sequence）**：`autonomy_level`（`Reactive / Self-directed / Autonomous`，先请示还是直接执行）、`process_visibility`（`Silent / Bookend / Full narration`）、`information_elicitation`（`Infer / Structured / Iterative`）、`topic_management`（`Organize / One-at-a-time`）；
  - **主动触达与行动范围（Triggered Interaction & Action Scope）**：`proactive_outreach`（`Low / High`）、`task_expansion`（`Low / High`）、`capability_boundary`（`Suggest alternatives / Find and hand off`）。
- **切片探针（Probes）与五项指标**：沿时间线保存快照并分叉运行 **33 个只读探针 × 3 次重复**（5 个变更前探针 + 28 个终态探针），分别考核：
  - **PSA（Preference Selection Accuracy）**：28 个终态探针选对当前偏好档位的比例（随机基线 45.2%）；
  - **CS（Context Sensitivity）**：同一属性在工作与私人场景取值不同时，两边同时选对的比例；
  - **PET（Preference Evolution Tracking）**：发生改口的 5 个偏好格，在变更前与变更后均选对的比例；
  - **BRS / PRS（1–5 分）**：离线裁判（`Gemini-3.8-Flash`）对实际回复/行动落实目标档位的评分，以及模拟用户的感知满意度评分。

---

## 3. 四条核心实验发现与源码归因（最值得记录的经验）

论文在 4 个主干模型（`GPT-5.6-Sol`、`Qwen3.8-27B`、`HY4-Preview`、`DeepSeek-V4-Flash`）× 4 类记忆系统上汇总的公开结果如下：

| 记忆条件 | PSA (%) | vs No Memory | CS (%) | PET (%) | BRS (1–5) |
|---|---:|---:|---:|---:|---:|
| **File memory（`nanobot_file_memory`）** | **59.2** | **+9.6 pp** | 14.4 | **25.4** | **3.46–3.57** |
| Mem0 v2.0.2 | 50.0 | +0.4 pp | 22.2 | 14.2 | 3.12–3.26 |
| MemOS v2.0.15 | 50.0 | +0.4 pp | 19.9 | 10.8 | 3.07–3.22 |
| Simple RAG | 49.9 | +0.2 pp | 20.8 | 15.0 | 3.03–3.20 |
| *No Memory（无记忆参考）* | *49.6* | – | *21.8* | *11.2* | *3.01–3.29* |
| *Oracle（真值直注上限）* | *99.0* | – | *99.5* | *98.3* | – |

结合仓库源码核实，这四条发现对 Nano 的记忆工程有直接指导意义：

### 发现 1：向量与图检索记忆在「交互习惯」上几乎等于无记忆（召回盲区）
- **数据实况**：`Mem0`、`MemOS`、`Simple RAG` 的 PSA（49.9%–50.0%）与 `No Memory`（49.6%）无统计学显著差异；审计轨迹显示，在 334 个受审探针中，三套检索系统**仅有 7 次（2.1%）**将适用的交互偏好送入了 PA 输入（同期 `File memory` 为 `60 / 111`）。
- **根因**：交互偏好属于**跨任务的元规则（Meta-preference）**。当用户发出具体任务指令（如“改签周五航班”或“整理季度报销单”）时，任务文本与存储中的抽象交互习惯（如“不要确认直接执行”、“回复保持极简”）不存在词面或语义向量重叠，导致依赖当前 query 触发的检索天然失灵。

### 发现 2：常驻 Markdown 文件记忆显著胜出，验证了 Nano 常驻 `MEMORY.md` 首页路线
- **数据实况**：`File memory` 将 PSA 提升 **9.6 个百分点**，并将偏好改口追踪（PET）从无记忆的 11.2% 翻倍至 **25.4%**，BRS/PRS 全线领先。
- **源码机制**：核对 `memory/conditions/nanobot_file_memory.py` 与 `memory/file/backend.py`，该条件将整份 `MEMORY.md` 作为 `## Long-term Memory` 常驻注入系统提示词（`format_context` 返回空串以避免按检索预算二次截断），从而绕开了任务 query 与交互元规则零重叠的检索死结，且全量重写比碎片追加更容易覆盖旧偏好。

### 发现 3：扁平文件记忆的头号病灶是「跨场景串味」（CS 跌至 14.4% < 无记忆 21.8%）
- **数据实况**：当同一用户在工作与私人场景持有相反习惯（如工作要求 `Formal + Reactive`，私事要求 `Casual + Autonomous`）时，`File memory` 的 CS 仅为 **14.4%**，反而比完全不看记忆的 `No Memory`（21.8%）低 7.4 个百分点。
- **源码成因**：核对 `pa/agent/memory.py` 中的 `MarkdownMemoryStore.consolidate`，其整合系统提示词仅有一句泛化指令（*`You are a memory consolidation agent. Call the save_memory tool with your consolidation of the conversation.`*），`save_memory.memory_update` 只要求输出扁平 Markdown（*`Full updated long-term memory as markdown. Include all existing facts plus new ones.`*），**完全没有要求绑定适用场景、受众或身份范围**。模型在压缩合并时将单一场景下观察到的偏好提炼为无修饰的全局定律，直接造成跨场景过度泛化（Context Bleed）。

### 发现 4：存在显著的「知行合一鸿沟（Habit Overriding Gap）」
- **数据实况**：即便在 `Oracle` 条件下直接把目标档位与完整定义喂给模型（PSA 达 99.0%），模型在最违背 RLHF 默认讨好/谨慎习性的 5 个硬档位上（如强制极简不解释、不追问直接推断、隐藏推理与不确定性话术），行为落实达标率（`BRS ≥ 4`）仍跌至 **60%**（其余 25 个顺应默认习惯的档位为 **95%**）。
- **启示**：“记忆写对了、也注入进去了”不等于“模型真能压住出厂惯性照做”；涉及少说话、不二次确认、静默不打扰的规则，必须在提示词契约与端到端行为断言上双重验收。

---

## 4. 为什么不直接接入 MemPABench 原装 Harness 跑 Nano PA？

核对 `docs/adding_a_memory_backend.md`、`configs/run_config.yaml` 与 `pa/agent/ix/` 后，确认其原装评测运行器存在三项与 Nano 产品评测目标冲突的硬约束：

1. **被测对象锁死为内置魔改 `nanobot` + `IX_` 申报器，不支持自带完整 Agent Harness**
   - 与 DolphinBench 允许参测方运行自有完整 Agent 并通过 MCP 调用模拟应用的契约相反，MemPABench 固定使用仓内 `pa/`（`HKUDS/nanobot` 分叉），对外仅暴露底层 Python `MemoryAdapter` 接口（需在 `memory/registry.py`、`harness/checkpoint.py`、`scripts/run_orchestrator.py` 等 6 处硬编码注册 `record_event / retrieve / format_context`）。
   - 为客观统计 PSA，其 `pa/agent/ix/specs.py` 注入了 `WRAPPER_NOTICE` 与专用 `IX_*` 交互选择工具，强制模型每轮先从固定枚举中显式申报档位，再经内部交互渲染器过滤顺序后输出；若连续 3 次修复失败则按 `auto_skip_on_ix_exhaustion` 跳过会话。
   - 若仅拆出文件整理逻辑去接 `MemoryAdapter`，测到的是 `nanobot` 而非 Nano 的真实 PA 服务指导、`ROLE`、Inbox 与 DSH 循环；若强行把 `IX_*` 申报工具塞进 Nano PA，则会严重污染模型可见 Context，失去真实产品代表性。
2. **在线多轮用户模拟（On-policy Simulator）运行极重且引入额外模拟器方差**
   - 每个日常会话均由被测 PA 与在线模拟用户（`Gemini-3.8-Flash`）加实时审查裁判（`Gemma-4-31B`）动态多轮对聊。`docs/running.md` 实测单用户 × 单配置的 99 会话阶段挂钟耗时**中位数达 `21.2 小时`（范围 `7.9–89.6 小时`）**，另加 3 轮探针重复，端到端工程性价比远低于确定性单轮消息流的 DolphinBench。
3. **仅限 1v1 私聊与个人工具世界，未覆盖 Nano PA 的多源与协作边界**
   - 其世界模型只有单一主人私聊，不涉及 [`personal-agent.md`](../../../specs/gateway/personal-agent.md) 核心的群聊观察 vs 直接交办、代表用户发言（`send_user_message`）口吻转换、对外披露独立审核及向内部子 Agent 派工时的约束传递。

---

## 5. 最划算的用法：跑 DolphinBench 验真机，吸收 MemPABench 的题型与发现

将 MemPABench 与现有及规划中的评测手段对照，定位与运行代价分工如下：

| 评测资产 | 核心考题 | 能否跑真 Nano PA | 单人物运行代价 | 推荐采用策略 |
|---|---|---|---|---|
| [`evals/memory`](../../../../evals/memory/README.md)（LongMemEval） | 长对话事实记忆与冷问答（QA） | 能（静态对话导入 + 模拟时钟 Dreaming + 冷答题） | 60 题切片很快 | 跑固定分层子集 + 多路消融，量化 Dreaming 检索减负与净收益 |
| [DolphinBench](../../../changes/archive/feat-677-memory-evaluation/dolphinbench-methods.md) | 长期事实与业务规则转化为工具行动（Action） | **能（完整真 PA + 本地模拟应用 MCP）** | Morgan 1 人跑一宿，封存后 200 题随时复测 | **适合真机端到端跑完整单人物**，检验长期 Dreaming 冲刷磨损与行动落地 |
| **MemPABench**（本文） | 隐式交互分寸、工作/私事分化与改口覆盖（Interaction） | **不能**（原装锁死魔改 `nanobot` + `IX_` 申报器） | 单人中位数 21.2 小时（7.9–89.6h），强耦合 OpenRouter 模拟器 | **不接原装 Python Harness**；直接吸收其场景串味检查清单、14 维判据表与 CC-BY-4.0 冲突原型 |
| Nano 自建浓缩生命周期剧本（参考 [Linger `lifecycle.ts`](../linger-memory-and-evaluation-2026-11-27/research.md)） | 跨天 · 跨聊天（群观察/私聊）· 跨子 Agent 派工与免打扰 | **能**（完整隔离 IM + 真 PA + 逻辑时钟） | 约 5 分钟级快速回归 | 借用 MemPABench 的冲突结构构造确定性成对回归剧本 |

具体可落地的四项吸收集成点：

1. **用「跨场景串味（CS）」专项检验 Nano `Dreaming` 产物**：[`agent-capabilities.md`](../../../specs/gateway/agent-capabilities.md) 已规定 *“Dreaming 保留该情境范围”*，后续在审查 `Dreaming` 提示词及检查长周期运行后的 `MEMORY.md` 快照时，将“是否把特定聊天/私事场景的语气或自主度习惯写成无限定条件的全局规则”列为必检项。
2. **明确区分常驻 `MEMORY.md` 与 `conversations` 检索的职责边界**：依据发现 1 与发现 2，沟通语域、请示/自主边界、主动打扰阈值等**跨任务元偏好必须沉淀进常驻首页 `MEMORY.md`（或 `ROLE`）**，不能指望业务任务执行时靠关键词检索历史聊天召回。
3. **直接复用 `setting_definitions.yaml` 与 `mempabench-personas`（CC-BY-4.0）解决“手编浓缩场景太难”的痛点**：避免拍脑袋凭空编造测试场景，其 `configs/setting_definitions.yaml` 甚至直接带有中文可观测硬判据（`judge_observable`）。后续补齐 Nano 交互分寸与主动性回归集时，直接从其 14 个交互属性与 4 个公开人物剧本中挑选 3–5 个冲突原型（如 `autonomy_level` 请示 vs 自主、`proactive_outreach` 高低、`verbosity` 工作详尽 vs 私聊极简 + 中途事件改口），改写为覆盖 Nano「私聊 + 群观察 + 内部委派」的短周期剧本。
4. **对违背模型默认讨好习惯的硬约束做行为级（BRS 式）验收**：针对“不重复确认直接执行”、“极简回复不寒暄”、“无新进展保持静默”等高惯性场景，在评测中直接断言最终外发文本与工具调用序列，不把“记忆文件中存在该条文字”等同于行为已生效。
