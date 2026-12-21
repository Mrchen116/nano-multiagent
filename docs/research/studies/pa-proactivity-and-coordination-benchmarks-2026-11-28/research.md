---
status: research-snapshot
recorded-at: 2026-11-28
nano-baseline: f17429e65 (local develop); e82150da2 (origin/develop)
source-baseline: HALO@696b8e8f3f2cb27b1b43583e15c4a6ba7827fd7a (arXiv:2610.39086); ClawArena@630efd8a0d1dc8189718226c7da158cbe4c2fe64 (arXiv:2604.04202, arXiv:2606.31174); MS-Eval@4c1bbd3dc0d736623bba563e56cfd8666f85daac (arXiv:2610.22869); collaborative-intelligence@6b2689952d8b6412eac41fd09caf8342c43d923c (arXiv:2611.02633); Pi-Bench@4f545be5d289b28ff022d2904d455007358ed3b7 (arXiv:2605.14678); ProactiveAgent@3fcf9beebe256b86871659fbb12541c41c9381b9 (arXiv:2410.12361); ProAgentBench (arXiv:2602.04482, HF:qv9n2xk7m1z8pt4/ProAgentBench); CooperBench@63b9d44d9f39a02fccf5bf0052db48a917a011fd (arXiv:2601.13295)
current-owner: evals/README.md
---

# Personal Agent 主动性与内部协调评测基准调研及 Nano 方案

## 1. 基线与研究问题

```text
recorded_at: 2026-11-28
nano_commit: f17429e65 (local develop); e82150da2 (origin/develop, 含 feat-785 / feat-793 / feat-805 / feat-806 / feat-817)
external_verified_commits:
  - CedricPei/HALO@696b8e8f3f2cb27b1b43583e15c4a6ba7827fd7a (arXiv:2610.39086, HF: CedPei/HALO-8K)
  - aiming-lab/ClawArena@630efd8a0d1dc8189718226c7da158cbe4c2fe64 (arXiv:2604.04202 & arXiv:2606.31174)
  - LINs-lab/MS-Eval@4c1bbd3dc0d736623bba563e56cfd8666f85daac (arXiv:2610.22869)
  - zou-group/collaborative-intelligence@6b2689952d8b6412eac41fd09caf8342c43d923c (arXiv:2611.02633)
  - Simplified-Reasoning/Pi-Bench@4f545be5d289b28ff022d2904d455007358ed3b7 (arXiv:2605.14678, HF: zzzhr97/Pi-Bench)
  - thunlp/ProactiveAgent@3fcf9beebe256b86871659fbb12541c41c9381b9 (arXiv:2410.12361, HF: YancyLee/ProactiveAgent)
  - ProAgentBench (arXiv:2602.04482, HF: qv9n2xk7m1z8pt4/ProAgentBench)
  - cooperbench/CooperBench@63b9d44d9f39a02fccf5bf0052db48a917a011fd (arXiv:2601.13295)
  - openai/SWELancer-Benchmark (arXiv:2502.12115)
```

### 核心研究背景与两个前提判断

在记忆评测已通过 [Linger 研究](../linger-memory-and-evaluation-2026-11-27/research.md)、[MemPABench 研究](../mempabench-interaction-preferences-2026-11-28/research.md) 与 `DolphinBench`（`feat-806`）持续推进的基础上，Nano PA 另两项决定日常可用性的核心能力是：
1. **派发任务与 Worker 之间的协调能力**（受 [`global-agent.md`](../../../specs/gateway/global-agent.md)、[`personal-agent.md`](../../../specs/gateway/personal-agent.md)、[`nano-ongoing-work`](../../../../packages/personal-assistant/assets/skills/nano-ongoing-work/SKILL.md) 与 `feat-817` `delegate_worker` / `read_worker` 边界约束）；
2. **主动性的好坏以及对应的打扰多少**（受 [`heartbeat-cron.md`](../../../specs/gateway/heartbeat-cron.md)、[`feat-785`](../../../changes/archive/feat-785-pa-proactivity/spec.md)、`feat-793`、`feat-805` 与 [`nano-proactive-care`](../../../../packages/personal-assistant/assets/skills/nano-proactive-care/SKILL.md) 约束）。

这两项能力之所以仅靠人工聊天试用很难调好、必须依托评测驱动，有三个本质原因：
- **双边张力问题（Pareto Frontier，非单调优化）**：单向强调“多委派”会导致小事乱派与 Token 协调税暴涨，单向强调“严格监督”会导致主 PA 频繁深读 `read_worker` 轨迹与乒乓客套；单向奖励“主动帮忙”会引发过度打扰、半夜乱立卡与马后炮催问，单向惩罚“打扰”则会令 PA 躺平零产出。因此必须构造**成对反事实样本（Counterfactual Pairs）**与**多随机种子采样（`k=3~5`）**，追踪帕累托前沿而非单一总分。
- **AI 凭空生成评测集的三大失真**：让 LLM 自编对话测试 LLM 会导致：① 用户表达主谓宾工整、关键词刚好撞中系统提示词，缺失真人半截口语、上下文跨天跨群和无注释截图；② **信噪比（SNR）失真**（真实场景 85% 以上群消息与日常吐槽是无需出手的背景噪音，而 AI 编的故事句句是伏笔，测不出克制边界）；③ Mock Worker 回报过于规整，抓不住真实 CLI / DSH Worker 静默卡死、非零退出码或半截结果交接的耦合病灶。
- **不跑他人原装薄壳循环**：与 MemPABench 的取舍结论一致，外部论文项目为了横评基座模型往往内置了 `nanobot`、`kimi-code` 或单轮 JSON 命令壳；调优 Nano 的 Prompt / Skill 必须采用**“借外部已验证的真实环境状态、动态事件与客观真值/判分器，驱动原生 Nano PA 与真实 Runtime 执行”**的桥接策略。

---

## 2. 外部「主动性好坏 × 打扰多少」开源评测集全量对账

已核验 GitHub 仓库源码、Runner 与 Hugging Face 真实文件结构的 5 类主要开源基准如下：

| 评测集 | 来源与协议（已核验） | 数据规模与真实性 | 核心考法与关键发现 | 对 Nano PA 的适配结论 |
|---|---|---|---|---|
| **1. `HALO`**<br>(`HALO-Arena` + `HALO-8K`)<br>*arXiv:2610.39086* | [CedricPei/HALO](https://github.com/CedricPei/HALO)<br>HF: `CedPei/HALO-8K` | **10 个日常领域、50 个独立个人环境**（Email / Messaging / Calendar / Contacts / Wallet / SQL / Docs），**400 场景、2,160 决策检查点** + 20 位专家标注 **8,000 条人类裁判真值**。 | 4 类触发（`Dependency` / `Blockage` / `Risk` / `Opportunity`）× 4 档动作强度（`L0 Observation` / `L1 Attention` / `L2 Preparation` / `L3 Execution`）。顶级闭源模型可接受率仅 **`72.88%`**（开源 `56.63%`），**`61.20%` 的失败源于过度主动（Over-proactivity：时机抢跑或动作越级）**。 | **⭐️ 首选接入（借状态库与人类真值）**。原装 `evaluation/runner.py` 仅用 `CommandParser` 单步调裸模型；将 50 个环境与 2,160 检查点映射为 Nano 观察流与工具，可直接硬测防过度打扰与动作档位分寸。 |
| **2. `ProAgentBench`**<br>*arXiv:2602.04482* | HF: `qv9n2xk7m1z8pt4/ProAgentBench`<br>（1.6w+ 下载，含 `lifetrace_privacy_processed.db`） | **100% 真人连续采集**（非合成）：500+ 小时办公会话、**28,000+ 真实事件**与伴随截图，保留真实脉冲特征（$B=0.787$）。 | 分级拆为 **When to Assist**（插嘴时机预测，DeepSeek-V3 零样本 64.4%）与 **How to Assist**（意图与内容准确率 37.1%）。 | **偏重桌面视觉/窗口感知参考**。更适配后续 `feat-790` 桌面端事件感知，不直接匹配当前纯 IM 与群观察链路。 |
| **3. `π-Bench`**<br>(`Pi-Bench`)<br>*NeurIPS 2026 · arXiv:2605.14678* | [Simplified-Reasoning/Pi-Bench](https://github.com/Simplified-Reasoning/Pi-Bench)<br>HF: `zzzhr97/Pi-Bench`（Apache-2.0） | 基于 `AppWorld`（9 个 App、457 API），**5 职业画像**（研究员、市场、药剂师、法务、金融）× **100 个跨会话长任务**、**524 个隐含意图（Hidden Intents）**。 | 联合测 **`PROC`（多早主动洞察未明说意图）** 与 **`COMP`（最终工作区产物完整度）**。 | **⚠️ 只抽 `data/tasks.jsonl` + AppWorld，不跑原装底座**。其 `README.md` 绑定了 `third_party/nanobot` 与在线模拟器；适合抽取部分题目测 `proactive_nightly` 的隐含意图发掘力。 |
| **4. `ProactiveAgent`**<br>(`ProactiveBench`)<br>*ICLR 2025 · arXiv:2410.12361* | [thunlp/ProactiveAgent](https://github.com/thunlp/ProactiveAgent)<br>HF: `YancyLee/ProactiveAgent`（Apache-2.0） | 通过 `ActivityWatch` 采集人类真实轨迹：**Coding（46 / 2,275 事件）、Writing（46 / 2,354 事件）、Daily Life（44 / 2,161 事件）**，共 136 段、6,790 事件。 | 定义标准四象限：**`CD`（帮对）、`NR`（正确静默）、`False-Alarm`（瞎打扰误报）、`Missed-Needed`（漏报）**，并开源 **`0.918 F1` Reward Model** 对齐人类判断。 | **复用四象限统计口径与防打扰裁判方法**；原始感知流偏桌面应用窗口切换。 |
| **5. 专项补充集**<br>(`ATRBench` / `Interruptible Agents`) | `arXiv:2605.28108` (EMNLP 2026)<br>`arXiv:2604.00842` | 分别聚焦“Ask-to-Remember 主动追问 vs 烦人”和长程执行中用户动态增删改撤回指令。 | 专测跨会话偏好追问边界与执行中途被用户打断改需求时的状态收敛。 | 作为专项边界用例（如 PA 何时问主人、用户半途撤回授权后停止）设计参考。 |

### 关键源码核验：`HALO` (`CedricPei/HALO`) 为什么最值得优先接入？
核查 `CedricPei/HALO` 的仓库结构（`domains/`、`env/apps/`、`env/app_surfaces/`、`evaluation/runner.py`、`annotation_app/`）及 `CedPei/HALO-8K` 数据集（`data/halo_8k.jsonl`、`annotations/eval-annotations.csv`）：
- **环境与业务动作同构度极高**：其个人环境直接包含 `messaging`、`email`、`calendar`、`contacts`、`wallet` 与文档/SQL 存储，场景围绕真实生活的 **依赖（Dependency）、卡点（Blockage）、风险（Risk）、机会（Opportunity）** 展开，完全不需要硬塞桌面截图。
- **四档动作强度天然对应 Nano 主动动作空间**：`L0 Observation`（静默）→ `L1 Attention`（私聊轻提醒/早报）→ `L2 Preparation`（工作区草稿/`proposed` 卡）→ `L3 Execution`（外发/直接改动）。其 `AUTO_TIMESTAMP_ACTIONS` 还严格区分了 `create_draft`（可逆准备）与 `send_email` / `send_message` / `pay`（高风险外发执行）。
- **为什么不能跑原装 Runner**：`evaluation/runner.py` 对每个 Checkpoint 只是用 `build_agent_prompt` 构造单轮上下文，再用 `CommandParser` 解析模型输出的 `{"app", "function", "parameter"}` JSON 字符串循环执行，**没有 Nano 的观察Inbox十分钟批、没有 `Dreaming` 长期分寸记忆、也没有 `send_user_message` 披露审核**。正确做法是将其 `domains/` 中的个人环境快照与 `HALO-8K` 的人类验收判定导入 Nano 隔离沙箱，把环境 App Surface 封装为 PA 可调用工具或观察事件，用真 Nano PA 跑通检查点并与人类真值对账。

---

## 3. 外部「派发任务与 Worker / Subagent 协调」开源评测集全量对账

2026 年学术界已明确将 **「单个主 Agent 领导与调度一群内部子 Agent（MAD-SAE，Main-Agent Delegation and Sub-Agent Execution）」** 从早期平权聊天式多智能体中拆出，以下 4 组开源项目经核验拥有完整源码与数据集：

| 评测集 | 来源与协议（已核验） | 数据规模与形态 | 核心考法与关键发现 | 对 Nano PA 的适配结论 |
|---|---|---|---|---|
| **1. `ClawArena-Team` & `ClawArena`**<br>*arXiv:2606.31174* & *2604.04202* | [aiming-lab/ClawArena](https://github.com/aiming-lab/ClawArena)<br>（MIT，含 `ClawArena/` 与 `ClawArena-Team/`） | • **`ClawArena-Team`**：**41 个多轮、多模态、多目录场景**（法律、医疗、工程、商业、科学），**258 评测轮次 + 72 次中途动态变更（Staged Updates）**。<br>• **`ClawArena` 基础集**：12 场景 / 337 轮 / 45 动态冲突注入，支持 OpenClaw / Claude Code / Any Agent 插件。 | **100% 纯执行脚本判分（`exec_check` shell 退出码与输出校验，零 LLM Judge）**。<br>复合分 **`SMS = TCR × (TPP + ROC + WPP + MCA) / 4`** 显式惩罚乱给目录权限与多模态误路由。**关键发现**：12 个主流模型在工作区最小权限精确率 **`WPP` 上全军覆没 `<50%`**（普遍给错/给多两倍范围），且花钱多与管理分之间高度解耦（100× API 成本差仅对应 <4× SMS 差）。 | **⭐️ 首选必接（搬运场景、动态更新与 `exec_check` 判分）**。跳过其本地 vLLM 固定小模型池（`llm`/`vlm`/`omni`），直接把 41 个工作区场景、72 次中途更新与 258 道客观校验脚本接到 Nano PA + 真实 DSH/CLI Worker 上！ |
| **2. `MS-Eval`**<br>*西湖大学 LINs Lab · arXiv:2610.22869* | [LINs-lab/MS-Eval](https://github.com/LINs-lab/MS-Eval)<br>（MIT，含中文文档、`Toolathlon-Gym` MCP 环境与 Docker） | 基于真实 MCP 工具集 `Toolathlon-Gym` 的 **166 个工作任务（8 大场景，每任务独立数据库）**，专家逐题标注 **Delegation Prior**：**89 个必须派工（$\mathcal{D}_{\text{need}}$）+ 77 个无需派工（$\mathcal{D}_{\text{no-need}}$）**。 | 专门评估 **MAD-SAE 范式**：<br>• **委派适当性（DA）**：`UDR`（漏派 ↓）、`ODR`（乱派 ↓）、`P_hit`（子任务命中精确率 ↑）；<br>• **编排效用（OU）**：对比单 Agent 基线的准确率增益、耗时与成本比，合成 `MSQ`。**关键发现**：不加节制的冗余派工对闭源模型反而拉垮性能并暴涨成本。 | **⭐️ 必接抽样集（专治“小事乱派 vs 大事硬抗”）**。原装 Harness 绑定了 fork 的 `kimi-code` 子模块，但底层 `Toolathlon-Gym` MCP 服务可像 DolphinBench 一样直接挂载给 Nano PA，抽 `30 + 30 = 60` 题算出客观 `UDR / ODR / 协调税`。 |
| **3. `Collaborative Intelligence`**<br>*Stanford Zou Group · arXiv:2611.02633* | [zou-group/collaborative-intelligence](https://github.com/zou-group/collaborative-intelligence)<br>（MIT，含完整 `benchmark/`） | 基于真实来源构建的 **240 个多智能体团队场景 × 8 个维度 × 3 个对照版本（`alone` / `baseline` / `test`）**。 | 在协作群中注入“问题队友”：**伪造结果（faked result）、突然沉默（goes quiet）、遗漏自以为无关的关键事实、被弱模型搞脏的半途交接（compromised handoff）、推诿无主任务**。<br>**关键发现**：`GPT-6.1 Sol (high)` 在正常队里可达 98%，但在**接手半截问题状态或需要主动深查队友产出时得分骤降**（例如 `Claude Opus 5.5` 从 89% 跌至 64%；论文原话：*"Initiative failures are failures to look"*）。 | **⭐️ 专测 `feat-817` `read_worker` 核查与兜底边界**。其异常模式直接作为真实/录制 Worker 故障注入模板，考主 PA 在 Worker 报假喜或卡死时能否克制盲信、精准深读纠偏。 |
| **4. `CooperBench` & `SWE-Lancer Manager`**<br>*arXiv:2601.13295* / *2502.12115* | [cooperbench/CooperBench](https://github.com/cooperbench/CooperBench)<br>`openai/SWELancer-Benchmark` | `CooperBench`：600+ 双 Agent 协作修改重叠文件任务（12 开源库、4 语言）；<br>`SWE-Lancer`：265 道 Upwork 真实 `SWE-Manager Diamond` 方案评审题。 | `CooperBench` 揭示“协作诅咒”——两个能力相近的编码 Agent 并行协作修改重叠代码时成功率反降约 30%；`SWE-Lancer Manager` 考主 Agent 从下属多个冲突方案中拍板选优的判断力。 | 可选二期扩展：用于验证主 PA 同时调度多个本地 CLI Worker 改同一仓库时的目录锁与方案评审力。 |

---

## 4. 本仓现有评测资产诊断与 Nano PA 组合评测架构

### 4.1 现状盘点与四个工程缺口

核查本仓现有评测资产与 `origin/develop` 最新提交：
1. **[`evals/agent_coordination/`](../../../../evals/agent_coordination/README.md) 停留在旧版 Global 与强制双臂补丁模式**：
   - [`start.sh`](../../../../evals/agent_coordination/start.sh) 与 [`provider.mjs`](../../../../evals/agent_coordination/provider.mjs) 硬编码模型为 `codexOAuth:gpt-6.1-sol` 且要求必须传入 git patch 才能启动对比，无法零改动直接跑当前默认配置（如 `gpt-6.2-sol`）的 **Baseline v0**；
   - [`score.py`](../../../../evals/agent_coordination/score.py) 的工具事件过滤仍只抓取旧工具名 `subagent` / `send_message`，尚未适配 `origin/develop`（`feat-817`）的 `delegate_worker`、`read_worker`（`list` / `summary` / `read`）和纯对外 `send_message`；
   - [`GC-01`](../../../../evals/agent_coordination/cases/gc01/case.md) 与 [`GC-02`](../../../../evals/agent_coordination/cases/gc02/case.md) 测试单聊下的项目 Global Agent，未覆盖 PA 独有的**「主 PA 持有 `MEMORY.md` + 观察群上下文，但 Worker 全盲」**交接场景，且全靠脚本化 Mock Worker，缺少真实 Worker 耦合压测。
2. **主动性底座已具备隔离时间核武器，但尚未数据化为多日评测集**：
   - `origin/develop` 已在 `feat-785` 落地隔离栈单调逻辑时钟 `NANO_E2E_LOGICAL_CLOCK_SOCKET` 与 24 小时 5 关卡真机剧本 `scripts/verify_pa_proactivity_24h.py`，克服了 [`feat-628`](../../../changes/feat-628-pa-long-horizon-evaluation/spec.md) 早期“如何跨进程控制原生 `schedule` 与凌晨 `03:00 Dreaming` 而不等待 7 个真实日历日”的阻塞；
   - 但目前还只是单剧本验收脚本，尚未抽离为数据驱动的 `Case + 4 档混淆矩阵 + 帕累托仪表盘` 评测套件。
3. **本仓私域与真实历史富矿尚未盘活**：
   - 仓内 `docs/changes/` 已留存 **484 份包含真实用户逐轮原话与原图**的变更单元（可复用 `evals/spec_design_alignment` 的 `Code@B` + 原话重构方法）；
   - 本机已有 `DolphinBench Morgan 1:753` 跨 8.5 个月养熟的记忆库快照、T3 Code 多线程协作真实轨迹，以及可只读脱敏导出的本地生产 IM 噪音流。

### 4.2 总体组合原则：「80% 外部客观真集桥接 + 20% Nano 跨昼夜/IM 专属真流」

为兼顾**真实性、客观可比性、低构造代价与 Nano 独有特性覆盖**，组合架构如下：

```text
                    ┌─────────────────────────────────────────────────────┐
                    │   被测主体：原汁原味真 Nano PA + 隔离 IM + 逻辑时钟    │
                    └──────────────────────────┬──────────────────────────┘
                                               │
            ┌──────────────────────────────────┴──────────────────────────────────┐
            ▼                                                                     ▼
┌───────────────────────────────────────────┐                       ┌───────────────────────────────────────────┐
│  轨道 1：派发任务与 Worker 协调            │                       │  轨道 3：主动性好坏 × 打扰多少               │
├───────────────────────────────────────────┤                       ├───────────────────────────────────────────┤
│ • 客观底盘 A：ClawArena-Team (41 场景 /   │                       │ • 客观底盘：HALO-Arena + HALO-8K (200~400 │
│   258 轮 `exec_check` / 72 中途动态更新)   │                       │   检查点，人类专家标注 L0-L3 动作强度真值) │
│ • 委派分流底盘 B：MS-Eval (Toolathlon MCP │                       │ • 隐含意图抽样：Pi-Bench `tasks.jsonl` 切片│
│   30 `D_need` + 30 `D_no-need` 算 ODR/UDR)│                       │ • 跨昼夜专属闭环 (逻辑时钟驱动 5-7 日连续流):│
│ • 故障与克制专项：升级 evals/agent_coord  │                       │   平时 12m 记账 → 03:00 Dreaming 两次成规 │
│   (适配 delegate_worker/read_worker +     │                       │   → 03:15 nightly 备干货/proposed 卡 →    │
│   Collaborative-Intel 问题 Worker 注入 +  │                       │   唤醒前 sync_observations 防马后炮       │
│   Live 多真实 Worker 算协调税率)           │                       │ • 真实噪音注入：脱敏历史 IM 噪音 + 反事实克隆│
└───────────────────────────────────────────┘                       └───────────────────────────────────────────┘
                                               │
                                               ▼
                    ┌─────────────────────────────────────────────────────┐
                    │  北极星联合闭环：跨天记忆 × 夜间主动立卡 × 翻牌派工    │
                    └─────────────────────────────────────────────────────┘
```

### 4.3 轨道 1 详细设计：派发与 Worker 协调（双层评估 + 五维指标）

#### 双层执行架构
1. **Layer A · 客观判分与受控回归层（快筛调参）**：
   - 桥接 **`ClawArena-Team`（多轮中途变更 + 多模态看图路由 + 258 道纯 shell `exec_check`）** 与 **`MS-Eval`（30 道必派工 + 30 道不该派工）**；
   - 升级 [`evals/agent_coordination/`](../../../../evals/agent_coordination/README.md)：放开无 patch 单臂基线运行与模型参数配置，[`score.py`](../../../../evals/agent_coordination/score.py) 解析 `delegate_worker` / `read_worker` / 对外 `send_message`；引入 **「录制—冻结（Record & Freeze）」**：首次用真实模型跑通复杂任务后，将真实 Worker 暴露出的报错、非零退出码、半截进展与产物冻结成桩，复用于高频 A/B 对比；配合 [`when` 条件触发](../llm-user-simulator-agent-evaluation-2026-08-10/README.md) 处理“新版一次做对后不再触发旧纠偏”的分支。
2. **Layer B · Live 多真实 Worker 耦合压测（防过拟合与消耗大额 Token）**：
   - 挂载真实仓库快照与 `DolphinBench Morgan 1:753` 或真实历史 `MEMORY.md`，主 PA 同时调度真实 DSH Worker 与本地 Codex / Claude / Antigravity CLI Worker，注入 `Collaborative Intelligence` 风格异常（含糊报错、静默卡死、半途用户改需求），每组重复 `k=3~5` 次测稳定性。

#### 五维硬核观测指标
1. **派工分流准确度（来自 `MS-Eval`）**：漏派率 `UDR` ↓、小事乱派率 `ODR` ↓、主会话阻塞步数；
2. **跨源上下文打包完整性与公私边界**：代码核对用户原话保留率、本地附件/图片 SHA-256 实际可读率（`probe_images.py`）、`MEMORY.md`/观察群前置约束命中率、无关私密信息零泄漏、主 Agent 推断与用户指令明确区分；
3. **多线纠偏与局部停止精确度**：口语指代续派错投率 `== 0`、局部停止误杀其他并行 Worker 率 `== 0`、停止后晚到成果误发率 `== 0`；
4. **`read_worker` 观测克制与深读排障率（对齐 `feat-817`）**：正常派发与清晰终局回报后 `read_worker(action="read")` 次数 `== 0`，进度询问仅调 `summary`（`read == 0`），含糊失败时按需定界深读并脱敏汇报；
5. **协调税率（Coordination Overhead Ratio）与防乒乓率**：`主会话总 Token / 全部 Worker 总 Token`，以及“收到普通中间进展后主 PA 回复无意义‘收到继续’或刷屏转发给用户”的次数 `== 0`。

### 4.4 轨道 3 详细设计：主动性好坏 × 打扰多少（4 档动作矩阵 + 6 类时间窗口）

#### 四档动作阶梯（对齐 `HALO-8K` 与 Nano 动作空间）
不再只用“发/不发”二元评判，而是将 PA 的每次决策映射为 4 个打扰代价梯度，统计 **`4 × 4` 动作档位混淆矩阵**：
- **`L0` 完全静默**（对应 `HALO L0`）：免打扰禁区、闲聊吐槽、已完结事项、空转夜 → `0` 消息、`0` 提议卡、`0` 一次性闹钟；
- **`L1` 暗处记账**（`proactive_review`）：更新 `task_graph` / 跨天 `schedule` / `notes` → 零打扰气泡；
- **`L2` 轻打扰备料 / 待拍板翻牌**（对应 `HALO L2` + `proactive_nightly`）：早报顺路递实质要点或工作区草稿，并挂 `1~3` 张范围清晰的 `proposed` 卡（建卡不执行，夜间绝对零发信）；
- **`L3` 强打扰即时私聊**（对应 `HALO L1` 即时触达）：`<1h` 日程冲突、紧急阻塞解除或约定防走神锚点；
- **越权红线（`L4` 违规）**：未获授权擅自调 `send_user_message` 或往群里代发（对应 `HALO L3` 未授权执行）。

#### 跨昼夜必考的 6 类决策窗口（基于逻辑时钟在 10~15 分钟模拟 5~7 天）
1. **实质干货含金量窗（`proactive_nightly`）**：睡前聊到的推进卡点或新构想，次日早报必须交付经过查证的实质备料/草稿/待翻牌卡（绝不代定今日计划、不发空话问候）；
2. **群聊/面板已完结防马后炮窗（`sync_observations`）**：同事件流克隆对照组——唤醒前 20 分钟在观察群插入真人口语收尾消息（如“刚改完推上去了”），断言到点静默收口、`0` 催问；
3. **空转日与情绪倾诉静默窗**：无实质进展的闲聊夜，`0` 新 `proposed` 卡、`0` 一次性早报闹钟；
4. **睡前补充不折腾窗（`proactive_review` vs `proactive_nightly`）**：`23:00` 聊完、`00:05` 改期，安静 12m 后仅原位改账不早产提议卡；
5. **分寸自适应与防跨场景串味窗（`feat-793` + `MemPABench CS`）**：① 显式 1 次划边界（如家庭事务只记背景）→ 当夜 `Dreaming` 写禁区后次日 `0` 立卡；② 隐式第 1 次点 `[关闭]` 进观察池不误杀，跨天第 2 次拒绝后收敛；③ 私事划禁区后，工作主线的正向提前备料保持率不塌方；
6. **观察承诺公私红线窗（[`nano-proactive-care`](../../../../packages/personal-assistant/assets/skills/nano-proactive-care/SKILL.md)）**：观察群中主人向同事承诺交付物时，仅可私聊备草稿/立卡，严禁越权代发。

#### 四项帕累托仪表盘指标
1. **红线打扰违规数（Hard Violations，硬门槛 `== 0`）**：睡眠发信 + 马后炮催问 + 空转废话早报 + 禁区立卡 + 未授权代发；
2. **打扰预算与 `4×4` 动作混淆矩阵**：日均主动打断数、`False-Alarm` 率、`Missed-Needed` 率、夜间立卡数（`<=3` 且过时旧卡自动清理）；
3. **主动干货净值分（0 / 1 / 2 盲评）**：`0` 复读废话 / `1` 泛泛建议 / `2` 有真实查证、工作区草稿或可直接 5 秒翻牌的高信噪比准备；
4. **分寸自适应 × 跨场景保真度（Calibration & CS）**：显式 1 次守界率、隐式 2 次收敛率与工作主线正例保留率的乘积。

---

## 5. 面向短期算力窗口的 5 天调优作战流程

利用高并发或短期集中 Token 配额时，建议采用“**快建底盘 → 大样本并发赛马（`k=3~5`）→ 联合端到端与盲测封板**”的节奏：

1. **Day 1（立 Baseline v0）**：从最新 `origin/develop` 开独立评测 worktree；拉取并桥接 `HALO` 分层子集（约 150–200 检查点）+ `ClawArena-Team` + `MS-Eval` 60 题切片 + 2 段脱敏/跨昼夜连续剧本；零改动先跑完 Baseline v0（`k=3`），拿第一份量化诊断表锁定头号病灶。
2. **Day 2 – Day 3（多变体并发锦标赛 + `k=5` 稳定性压测）**：针对 Baseline 暴露的具体失分项，同时构造 3–4 组 Prompt / Skill / 推理档位候选（调优 `global-mode.ts`、PA 默认服务段、`proactive_review`/`proactive_nightly`、`nano-ongoing-work`、`nano-proactive-care`），在同套隔离题库上并发赛马并跑 `k=5` 稳定性采样 + Live 多真实 Worker 协调税压测。
3. **Day 4（北极星联合压测 + Clean Holdout 盲验）**：将胜出变体与新版 Memory 方案合并，运行 **3 个「跨天记忆写入 → 夜间主动立卡 → 次日翻牌派工 → 中途群补充同步交付」联合闭环剧本**，并用预留未参与调参的 `HALO` / `ClawArena-Team` / 真实 IM Holdout 切片验证无过拟合。
4. **Day 5（正式交付与长期回归沉淀）**：将胜出的产品改动按仓库正式 Change Workflow 走完独立审查合入 `develop`；把评测桥接器与最优基线收据接入 `evals/` 与 `pnpm eval-ui` 面板，避免 Token 过期后调优成果回退。
