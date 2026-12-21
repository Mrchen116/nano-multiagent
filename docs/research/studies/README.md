# Thematic Studies

本目录保存围绕一个稳定研究问题形成的主体研究包。每个主题目录以 `<topic>-<YYYY-MM-DD>` 命名，日期表示该轮研究材料的截止日期；后续研究另建同级目录，旧包保持冻结。

每个研究包的 `README.md` 说明范围、状态和 current owner，`research.md` 保存来源、观察与推论，面向读者的结论文章及其必要图资产与之同目录保存。研究材料只提供证据与历史语境，不覆盖 current 文档。

## 研究包

| 主题 | 状态与用途 |
|---|---|
| [PM-Bench 前瞻性记忆评测拆解与 Nano 适用性裁决](pmbench-proactive-eval-assessment-2026-12-08/README.md) | 拆解 `genglinliu/PMBench@e1093c47` 的 Virtual Week 模拟协议与原始形态，记录不接入 Nano 的裁决依据，并指向 `feat-889` 沉淀的通用评测基础设施 |
| [PA 主动性与内部协调评测基准调研及 Nano 方案](pa-proactivity-and-coordination-benchmarks-2026-11-28/README.md) | 核验 HALO、ProAgentBench、π-Bench、ClawArena-Team、MS-Eval、Collaborative Intelligence 等开源基准源码与数据，设计 PA 协调与主动防打扰组合评测方案 |
| [MemPABench 交互偏好记忆基准拆解与 Nano 适配取舍](mempabench-interaction-preferences-2026-11-28/README.md) | 拆解 MemPABench 14 维交互偏好评测、四条核心实验发现（检索失灵、文件记忆跨场景串味与知行鸿沟）及不接原装 Harness 的吸收方案 |
| [Linger 记忆架构、公关叙事与内部评测拆解](linger-memory-and-evaluation-2026-11-27/README.md) | 对账 Linger 通稿宣传（LoCoMo 95%、实体 Wiki、隐式强化）与源码实况，拆解其三层记忆、保缓存注入与内部三件套评测法 |
| [PA 用户 Context 来源与微信获取边界](personal-agent-context-sources-2026-11-26/README.md) | 对比 Linger、Muse、Instinct、Persona 的七类用户 Context 来源，并记录微信 iLink、CUA、虚拟机与本地 WCDB 解密的风控实证边界 |
| [Intelligent UI 开源选型](intelligent-ui-open-source-2026-10-19/README.md) | OpenUI、json-render 等候选的维护证据、交互机制与 feat-617 选型快照；已补实施验收入口 |
| [`claude-code-auto-mode-classifier-2026-08-13/`](claude-code-auto-mode-classifier-2026-08-13/README.md) | 核验 Nano 旧 Auto Mode prompt 的 Claude Code 来源，并以 installed 2.1.227 runtime trace 记录当前两阶段 Security Monitor classifier |
| [`llm-user-simulator-agent-evaluation-2026-08-10/`](llm-user-simulator-agent-evaluation-2026-08-10/README.md) | 研究交互式 Agent 评测中的模拟用户、渐进披露与 sim-to-real 风险，并推导 feat-532 的受控 Owner Proxy |
| [Skills GPT-6 精简审计](skills-gpt6-audit-2026-09-13/README.md) | 46 个维护源入口、逐项尺寸、保留约束与本地遗留项；历史审计快照 |
| [`openclaw-message-context-envelopes-2026-08-10/`](openclaw-message-context-envelopes-2026-08-10/README.md) | 还原 OpenClaw 的消息时间、按需上下文前缀与 prompt cache 稳定机制，并记录 nano 的候选学习契约 |
| [`claude-code-dynamic-workflows-2026-08-08/`](claude-code-dynamic-workflows-2026-08-08/README.md) | 从官方文档、本地固定源码和 Luna runtime trace 还原 Claude Code Dynamic Workflows 的运行契约与复刻架构 |
| [`agent-native-repository-knowledge-system-2026-07-30/`](agent-native-repository-knowledge-system-2026-07-30/README.md) | Agent-Native 仓库知识体系的方法论研究与本仓采用来源 |
