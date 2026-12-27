---
status: research-snapshot
recorded-at: 2026-11-27
nano-baseline: edaf05e03 (local develop); c306fa3f6 (origin/develop)
source-baseline: linger@c8564edc98662f1d74620bddf9e54c53ef521b5b
current-owner: evals/README.md
---

# Linger（Another Me）记忆架构、公关叙事与内部评测深度拆解

## 1. 基线与研究问题

```text
recorded_at: 2026-11-27
nano_commit: edaf05e03 (local develop); c306fa3f6 (origin/develop)
upstream: simplexai-labs/linger (~/Repos/opensource-hub/linger)
upstream_commit: c8564edc98662f1d74620bddf9e54c53ef521b5b
scope: README.md, NOTICE, docs/{wiki-and-memory,proactive,team-md,task-delegation}.md, apps/node-services/{src/memory,src/llm-wiki,src/agent/agent-features,scripts/memory-benchmark,scripts/night-benchmark.ts}
current_landing: feat-785 / feat-793 已参考其主动性分档与两次成规思路；评测消融、浓缩生命周期剧本与换窗衔接（#557）待后续单元裁决
```

核心问题：
1. Linger 在开源通稿与官网首页如何宣传自己的 Memory 做得好？背后的真实证据与水分分别是什么？
2. Linger 源码里的真实记忆、主动性与多 Agent 交接架构是如何实现的？
3. Linger 内部真正靠什么评测工具把记忆调通？Nano 在建设 PA 记忆与内部协作基线时应借鉴什么、避开什么？

---

## 2. 通稿宣传 vs 源码与评测协议真相

Linger 在 2026 年 11 月媒体通稿与仓库首页（`README.md`）中围绕核心中枢 **Another Me** 给出了三层递进叙事，核对源码后的真实证据边界如下：

| 外部宣传卖点 | 源码与评测脚本核实情况 | 证据属性与局限 |
|---|---|---|
| **1.「LoCoMo 95.0% 行业第一」**<br>首页对比图列出 Linger 95%、Zep 94.7%、Mem0 92.5%、EverMemOS 92.3%、Hindsight 92%、MemOS 88.83%、Letta 74%、OpenAI Memory 52.9%。 | 评测实现位于 `apps/node-services/scripts/memory-benchmark/`：<br>① **答题并非只看整理后的记忆**：默认 `product` 组同时注入常驻 `memory.md`、`PERSONAL_KNOWLEDGE_POLICY`，并开放 `knowledge_search` / `knowledge_read` 直接检索 **PostgreSQL 原始对话全文切片 + 移植自 `vectorize-io/hindsight` 的会话事实索引（见 `NOTICE`）+ Wiki 页 + Daily 日报**；<br>② **宽松裁判与题型裁剪**：`judge.ts` 使用 AMB 的 `GENEROUS_LOCOMO` 提示词（明确要求 *be generous with your grading - as long as it touches on the same topic... CORRECT*），并按 AMB 协议剔除第 5 类对抗不可答题；<br>③ **缺少榜单复跑账本**：公开仓提供 7 题冒烟（`locomo-validate7.json`）与 120 题计划（`locomo-amb120.json`），但未附宣传图 95% 对应的具体题单、模型、轮次结果及各竞品同条件复跑清单，且文档自述 120 题单组轮次间自然波动可达 `±5` 题（约 `±4.2%`）。 | **长对话问答（QA）公关指标**。LoCoMo 单题平均仅约 9K tokens，在允许搜原文 + 宽松裁判下头部系统已在 92%–95% 区间饱和；该分数不能证明主动提醒分寸、跨 Agent 交接或把记忆转化为工具行动的成功率。 |
| **2.「说一次，所有 Agent 都知道」**<br>Another Me 回读收件箱，每晚 `00:00` 自动将邮件、聊天、会议沉淀为共享实体 Wiki。 | 产品确实实现了团队共享的 **Personal Wiki**（`src/llm-wiki/`）与单 Agent 私有的 **Agent Memory**（`src/agent/agent-features/agent-memory/`）分层，且通过 `teamhub knowledge search` 按绑定主人身份鉴权共享检索。但仓库内没有验证“A 会话交代约束 → B 会话或子任务执行落地”的端到端自动化评测。 | **明确的产品架构承诺**。点出了多 Agent 平台的核心验收题（“换个聊天/执行者还用不用重说”），但跨执行者落地的真实表现仍需端到端行动评测检验。 |
| **3.「隐式强化，越用越懂什么时候打扰你」**<br>每条主动消息都是测试；显式立规 1 次生效，隐式嫌烦或嫌晚累计 2 次自动成规。 | 规则学习与主动判断代码完整存在（`docs/proactive.md`、`src/agent/agent-features/proactive/`），但 `memory-benchmark/README.md` 明确声明未覆盖 *scheduler timing, Runtime on the Computer, and proactive dreaming*，也未披露误提醒率、漏提醒率或收敛所需轮次的实测数据。 | **优秀的产品机制设计，但无公开基准成绩**。若只宣传正向“学会提醒”而不配对测“已知完结/免打扰时保持安静”，极易诱导模型走向过度打扰。 |

---

## 3. Linger 记忆与主动性源码拆解（三套独立机制 + 保缓存设计）

Linger 并不是用一套统一的 `MEMORY.md` 解决所有问题，而是拆成了**职责、容量、写入时机和注入方式截然不同的四块**：

### 3.1 第一层：全 Agent 共享的个人知识库（Personal Wiki + Daily/Weekly + Originals）
- **五类强结构实体页**（`docs/wiki-and-memory.md`、`src/llm-wiki/personal-wiki-node-types.ts`）：按 `Client`、`Contact`、`Project`、`Topic`、`Session`（单次会议）建立独立 Markdown 页，确保同一实体的事实集中归档。
- **受控编辑与宿主校验**（`src/llm-wiki/wiki-candidate-validation.ts`）：模型不能自由重写整页，而是按 section 提交结构化变更：
  - `summary` 段上限 3,000 字符，要么原样保留，要么附明确理由改写；改写若丢弃旧文引用过的来源，必须显式说明原因；
  - `list` 段由宿主分配条目 ID 逐条增删改（上限 20 条 × 500 字符，超限合并最旧条目），未提及条目字节级保持原样；
  - `Change Log` 由宿主程序自动写入（保留最新 20 行），不让模型伪造变更历史。
- **无向量模型的双榜混合检索**（`src/memory/search/`、`src/agent/prompt/personal-knowledge-policy.ts`）：
  - 仅用 PostgreSQL 全文关键词检索（零 Embedding / Reranker 模型依赖），靠提示词要求 Agent 每次并发构造主查询 + 至多 6 个同义词/中英互译 `--alternate` 查询，经 RRF（Reciprocal Rank Fusion）融合；
  - 时间参数（`--date-from/to`、`--event-from/to`、`--as-of`）**只做排序加权，绝不硬过滤排除候选**，防止日期记偏导致零召回；
  - 一次检索同时返回两张独立榜单：`summaries`（Wiki 与日/周报）和 `items`（原始聊天、录音转写、文档、邮件）外加 Hindsight 抽出的会话事实线索。策略强制规定：**概览进展先看 `summaries`；具体数值、原话、计数、可能已变更的状态必须回读 `items` 原文；未用关键词搜过原文前严禁声称“未记录”。**

### 3.2 第二层：Another Me 常驻主人画像（`user-memory` / `memory.md`）
- **严格白天零写入**（`src/memory/user-memory.ts`）：注释明确声明 `Memory is its only writer, from Profile revisions and nightly dreaming (no daytime writes)`。
- **分节硬配额防膨胀**：因为 `memory.md` 会进入每一次 Another Me 请求，源码定死了总目标 `4,000 bytes`、硬上限 `5,000 bytes`，并拆成 5 个独立配额分区，防止某类琐碎兴趣挤占核心工作约束：
  - `Profile`（最多 6 条）、`Communication & Working Style`（最多 8 条）、`Career`（最多 5 条）、`Interests`（最多 6 条）、`Milestones`（最多 8 条），单条上限 `200` 字符；
  - 每次 `add / replace / delete` 必须绑定 `source_ref` 和用户原话 `quote`；一旦总字节或单节条数超标，当次更新必须同步合并或淘汰旧条目。

### 3.3 第三层：单 Agent 跨会话工作记忆（`agent-memory/`）与保 Prompt Cache 机制
- **作用域与边界**（`src/agent/agent-features/agent-memory/feature.ts`、`coordinator.ts`）：每个专业 Agent 独立维护自己的经验、偏好与踩坑教训（跨 Room 共享，跨 Agent 隔离）；**仅读取对人沟通的 `Meta` 会话历史，忽略后台 `AlterEgo` 委派任务与文档编辑轨迹**。
- **触发时机与换窗抢救**：
  - 平时每累计 **5 次成功 Meta Run** 触发一次无工具模型提取（立即产出 `session_summaries/` 并暂存候选记忆）；
  - 空闲满 **6 小时**（或待合并候选达 64 KB / 30 个会话）重写 `MEMORY.md` 与简短索引 `summary.md`；
  - **换窗非阻塞异步唤醒**：在 `onMaintenance` 钩子中检测到上下文压缩启动（`phase === "started" && action.kind === "compact"`）时，立即 `void deps.agentMemory.wake(agentId)` 异步唤醒整理（底层历史 append-only，不阻塞前台响应）；同时靠压缩摘要提示词（`context-restart`）强制保留本会话已敲定的规矩顶住空窗期。
- **不破 Prompt Cache 的附注注入**：`summary.md` **绝不写入 System Prompt**，也不会在后台发布时修改驻留会话前缀；仅在**新原生会话的第一条输入**或**压缩完成重激活后的第一条输入**上，由 `prepareInput` 挂载一条隐藏附注消息（并绑定 `messageId` 保证重放幂等），其余时间更新只刷只读目录文件供按需读取。

### 3.4 第四层：主动性三档决策与「两次成规」学习闭环
- **主动唤醒三档动作**（`src/agent/agent-features/proactive/prompt.ts`）：
  - `notify`（立即提醒）：仅限时间冲突、约 1 小时内到期、今日日程/截止变更、阻塞解除或用户专属规则命中；发送前必须先落库 `Tracking Item` 并核实最新状态，且需聊天安静满 3 分钟、`22:00–08:00` 静默、单日提醒不超过 5 条；
  - `track`（静默跟进）：记录 `Tracking Item` 并创建未来 `routine` 复查，不在聊天发声；**在 `notify` 与 `track` 之间拿不准时强制降级选 `track`**；
  - `silent`（静默结束）：无后续动作的闲聊、已回答问题、已知或已完结事项、无个人实质后果的群发通知。
- **夜间反馈归因护栏**（`docs/proactive.md`）：每晚读取每条主动发出消息及其后 20 条消息——用户显式指定类别/时段 1 次直接写入 `<part-1>` 专属规则；隐式反馈（嫌晚、嫌吵、冷淡表情）先入前台不可见的 `Clues` 池，同向满 **2 次** 才晋升为规则；对“太晚别发”只生成该时段转 `Follow up later` 规则而非永久闭嘴；对内容本身的评价（如“好文章”、“办完了”）不误判为打扰偏好。

---

## 4. Linger 没放上宣传图的内部评测三件套（最值得借鉴的部分）

在 `apps/node-services/scripts/` 下，Linger 真正用来支撑日常记忆与夜间流水线迭代的不是全量跑榜单，而是三套分工明确的工具：

1. **4 分钟全链路确定性黄金剧本（`memory-benchmark/lifecycle.ts` + `lifecycle-fixture.ts`）**
   - 构造虚拟主人 Mira Chen 的 **3 天浓缩生命周期**，按真实产品函数顺序逐步执行并当场断言中间产物：
     - **Day 0（接入日）**：导入个人档案生成首版 `memory.md`，导入两份项目文档与一封邮件初始化实体 Wiki → 断言客户/联系人/项目页引用齐全、邮件可搜；
     - **Day 1 & Night 1**：白天经历两个 Room 聊天与一场会议录音（会议单独触发局部 Wiki 刷新），夜间合成聊天进 Wiki、生成 `memory.md` 与日报（含随手记 Pocket Note）、提取周三发修订版 SOW 的待办、跨周生成周报 → 断言 `memory.md` 记下“汇报用 bullet points”、待办存在、周报引用日报；
     - **Day 2 & Night 2**：项目文件更新第二版（预算从 `180,000` 改为 `210,000`），聊天中确认 SOW 已签署，且主人将汇报偏好改为“两段短文、不要 bullet points” → 断言 Wiki 引用新版文件并更新为 `210,000`、`memory.md` **替换而非并列残留旧偏好**、SOW 待办自动关闭；
     - **Day 3 09:00（终考）**：让 Another Me 连续回答 11 道覆盖全源更新、偏好替换与 1 道无答案拒答的问题，任一中间检查或答题失败直接 `exit 1`，所有模型输入输出留存于 `model-calls.jsonl` 供逐题追查。
   - 工程定位极其清晰：**改任何 Memory / Wiki 代码后第一时间先跑这 4 分钟**（曾直接抓出第二晚 Wiki 路由漏生成待办、连带漏掉文件改版与 SOW 签约的回归故障）。

2. **一次准备、五路消融的质量回归器（`memory-benchmark/run.ts` + `answer.ts`）**
   - 用固定 SHA-256 的小切片控制实验成本：`locomo-validate7`（7 题，19 夜）、`longmemeval-validate3`（3 题）、`longmemeval-third60`（从 LongMemEval-S 按题型分层抽 60 题，优先选 `<10` 个日期的历史以压缩夜间准备开销）。
   - 同一份夜间准备好的数据库状态（`--state` 可跨实验复用），在答题阶段拆成 **5 个 Arm** 跑 `--rounds 3`：
     - `product`：`memory.md` + 检索全源（Raw 原文 + 会话事实 + Wiki + 日报）；
     - `search`：不带 `memory.md`，仅检索全源（对比 `product` 测常驻 `memory.md` 是否有正收益）；
     - `wiki`：仅检索整理后的 Wiki 页与日报，屏蔽原始聊天切片（纯测离线编译产物的独立覆盖率）；
     - `memory-md`：仅给常驻 `memory.md`，禁一切检索工具；
     - `none`：空上下文裸答（验证题目与裁判本身的底线健全性）。

3. **本地真实运行时夜间成本基准（`scripts/night-benchmark.ts`）**
   - 因为 `run.ts` 走云端 LLM Gateway 且把检索 CLI 简化成了裸 function tool，Linger 单独写了 `night-benchmark.ts`，在已准备状态副本上用真实的 `codex` / `claude` 运行时逐夜串行重放 Wiki 刷新、日报与 `memory.md` 更新、Tracking Items 提取，逐夜统计调用次数、失败次数、Input / Cached / Output / Reasoning tokens。

---

## 5. Linger 在多 Agent 协作与记忆打通上的结构性短板

核对 `docs/team-md.md`、`docs/task-delegation.md` 与 `apps/node-services/src/` 后，可以看到 Linger 在“记忆 × 协作”结合处仍有明显割裂，这正是 Nano 不应照搬的地方：

1. **三套状态存储互不打通**：共享项目 Wiki、个人主动跟进的 `Tracking Items`、以及协作看板/任务委派分成三套各自演化的存储，且单 Agent 的 `agent-memory` 明确丢弃全部后台委派 `AlterEgo` 任务轨迹，导致“子任务踩过的坑或产出的细节经验”回流不到长期记忆。
2. **后台委派（`Meta` → `AlterEgo`）完全依赖主 Agent 手写 Brief**：`AlterEgo` 看不到原聊天记录（有利于隔离上下文），但如果 `Meta` 在派工时漏查个人知识库或漏传刚改口的偏好，或者用户中途更换附件后续派失灵，仓库中没有任何类似 Nano `evals/agent_coordination` 的自动化交接核验套件。

---

## 6. 对 Nano PA 记忆与内部协作评测的结论与吸收建议

1. **不把 LoCoMo 分数当调优目标，优先建立 Nano 自己的「跨天 · 跨聊天 · 跨执行者」端到端基线**
   - 直接吸收 Linger `lifecycle.ts` 的浓缩多日演进思想，结合 Nano 已有的隔离 IM + 逻辑时钟底座（`origin/develop` 上的 `scripts/verify_pa_proactivity_24h.py` 与 `evals/agent_coordination`），用**成对反事实场景**同时检验“记忆是否覆盖旧值、换窗/过夜后派工是否带上最新约束、不该提醒时是否保持 0 打扰”。
2. **在长历史基准（[`evals/memory`](../../../../evals/memory/README.md)）中引入「一次准备、多路消融」与固定 60 题切片**
   - 先修正 `evals/memory/plan.ts` 默认注入 `intervalMs=24h` 覆盖线上凌晨 `03:00` 自然日调度的问题；
   - 固定一个约 60 题的 LongMemEval 分层子集，复用同一份封存状态同时跑 **完整产品（记忆 + `conversations` 检索）/ 无 Dreaming 仅查聊天记录 / 仅看记忆文档禁查记录** 三组对照，量化 Dreaming 的真实净增益与检索减负效果。
3. **上下文与换窗工程可借鉴的三个具体机制**
   - **常驻记忆首页的分节容量配额**：参考 `user-memory.ts` 的字节预算与分区条数上限，防止次要偏好挤占核心职责与沟通规矩；
   - **换窗时的非阻塞记忆衔接與保缓存注入**：其 `onMaintenance(compact -> wake)` 异步整理与“仅在新会话/换窗首条输入挂隐藏附注、不改 System Prompt 前缀”的做法，可作为解决 Nano 白天无摘要硬切换窗断档（Issue `#557`）的重要参考方案；
   - **检索策略明确区分摘要与原文职责**：参考 `PERSONAL_KNOWLEDGE_POLICY`，常驻记忆与摘要管全局脉络和稳定偏好，涉及精确数字、原话或可能已变更的业务状态时要求回查原始记录，且拒答前必须执行检索。
