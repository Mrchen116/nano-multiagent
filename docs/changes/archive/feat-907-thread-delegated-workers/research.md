# feat-907 调研与架构思考：多 Agent 协作竞品、Raft `worker_v1` 拆解与三节点六条边模型

本文记录 [feat-907 首文档](spec.md) 立项前的系统性问题归因、10 个竞品/参考仓源码调研、Raft `v1.45.0` 深度拆解、三节点双向六条边上下文损益分析，以及落回 Nano（Global / PA）时的关键架构取舍，作为后续 `design.md` 与长期演进的依据。

---

## 一、问题原点：为什么两跳中转会导致沟通体验崩塌？

在真实长周期研发与架构对齐场景中，Nano 现有的「主 Agent 独占全部用户对话 + 后台 Worker 执行汇报」模式暴露出 4 个互相放大的系统性问题（独立于具体模型强弱）：

1. **强执行者在后台、前台做有损二次转述（Telephone Game）**：掌握一手源码、调研对比与探针实验事实的后台 Worker 产出完整结构化结论与多条待确认决策后，经过未细读源码、上下文已高度臃肿的主 Agent 二次改写，关键对比矩阵、论据背景与多数待拍板项被裁切，用户只看到干瘪的反问或残缺摘要。
2. **OpenUI 交互卡片被错误用成「静态文字缩略卡」**：回顾 [feat-617](../archive/feat-617-agent-interactive-responses/spec.md) 与 [bugfix-699](../archive/bugfix-699-openui-native-visuals/incident.md)，OpenUI 的初衷是**降低理解负担、支持本地探索、比较和直接点选拍板**（`Table`、`SegmentedControl` 分层展开、`RadioGroup(cards)`、`Svg`、`Popover`），绝不是为了塞进卡片而删减信息。当没看一手事实的外部中转层硬画静态小卡时，反而把富交互能力退化成了有损压缩。
3. **主 Agent 单窗上下文膨胀与串行行政开销**：私聊主时间线混杂多个独立任务与系统状态播报，单窗上下文迅速膨胀到 200k+ tokens，每轮都要串行执行 `inbox` / `read` / `send_message` / `delegate_worker` / `task_graph` / `notes` 工具链，导致高带宽来回对齐的单轮等待时间拉长至 1–3 分钟。
4. **关键架构形态在后台闭环中被隐蔽**：当设计方案在后台 Worker 内部演进、主 Agent 仅摘要转述且不做架构全貌直呈时，用户直到验收试用才发现底层引入了不符合预期的封装层。

---

## 二、竞品全景源码调研（10 个参考项目对照）

调研覆盖 5 类共 10 个竞品与参考项目的一手源码及公开实践（`dsh-superagent-prototype@6337fc8`、`t3code`、`raft-source@v1.45.0`、`claude-code`、`codex`、`opencode`、`oh-my-opencode`、`openclaw`、`hermes-agent`、`clowder-ai`、`jiuwenswarm`，并对照 Anthropic Multi-Agent Research、Cognition Devin 与 LangGraph `interrupt()`）。

**跨竞品核心共识**：几乎没有成熟系统指望靠「给中转 LLM 写更长的 Prompt」来解决两跳有损压缩与过度过滤；所有成熟方案都在**架构层按信息类型分流**——用结构化旁路、产物直出、线程直绑或一键下钻绕开或硬约束第二跳 LLM。

### 2.1 竞品机制总览

| 类别 | 代表项目 | 解决「两跳有损压缩」 | 解决「提问/决策被父级过滤」 | 解决「呈现退化 / 黑盒」 |
|---|---|---|---|---|
| **Coding Super Agent** | **DSH Super Agent** (`6337fc8`) | 不可变用户原话（`Trigger`）直注 Worker；路由备注 Zod **硬限 30 词**（`src/infra/text.ts:4`）；IM 强制 `<=100` 词只选材导读（*Select, don't compress*），详版直写 PR / `ticket/<id>/result` | `orchestrator_report` 独立结构化字段 `human_action` 落库为 `ticket.attention`；Panel **绕过主 Agent 原文展示**；人类回复直灌 Worker（`src/core/intake.ts:38-59`） | Web Panel 提供 `SessionButton` 一键直接接管 `worker-<ticketId>` 会话 |
| **Coding Orchestrator** | **T3 Code** | `subagentResultForRun` 原文提取（16 KB 内联 + 分页读）；`outputSchema` + `t3_submit_output` 强类型回传；`send_to_user` 原文直出防压缩 | **审批与 `request_secret` 绝对绕过父 LLM 直达 UI**；结构化提问采用混合制：唤醒父级但硬禁乱代答，同时子 Thread 保持可由用户直接回答 | `html_preview`（无头浏览器自检）→ `html_render`；子任务是一等可点开、带完整输入框的侧栏 Thread（`sideThread.ts:37-47`） |
| **Coding CLI / Teams** | **Claude Code / Codex / OpenCode / oh-my-opencode** | `fork` 继承上下文替代摘要复述；父级只留紧凑预览，**强制配一键下钻查看完整子会话原文**（`Ctrl+O` / `/subagents` / 点 Task 行 / tmux 分屏） | `claude-code` / `codex` 锁死 Root 才能提问，但审批全部绕过父 LLM 冒泡至 UI；**`opencode` 最彻底**：UI 递归 BFS 扫描子孙会话树，把子 `QuestionRequest` 直接冒泡到父输入框，答复直回子 `sessionID` | `claude-code` Agent Teams 支持 `Shift+Up/Down` 直接与任意 teammate 对话；`opencode` 折叠预览 + 导航条 |
| **Personal Agent** | **OpenClaw / Hermes-Agent** | **OpenClaw 分双拓扑**：一次性后台活（`mode:"run"`）走父级转述但配**防吞原文直发保底 `direct-fallback`**；持续对话走**线程直绑（`mode:"session"` + `thread:true`，零中转）**；Hermes 用 `output_schema` + 75/25 截断落盘 | Hermes 工具说明直接声明：**需要与用户交互的任务不要委派给子 Agent**（`delegate_tool.py:633-636`）；OpenClaw 强交互场景直接把 Thread 绑给 Worker | OpenClaw 线程直绑时 Worker 直接发聊天；Hermes 实时流式推送子文本到观察窗 |
| **Peer / Swarm Workspace** | **Raft / Clowder AI / JiuwenSwarm** | **Raft 铁律**：*「谁干活谁汇报，别人别替它总结」*；Clowder 零框架派发 + **Contributor Check（让子 Agent 审父级汇总）**；JiuwenSwarm 共享 `artifacts/` 目录 + 原始节点查看器 | Raft 由 Worker 直发服务端校验 `question:ask` 交互卡；JiuwenSwarm 提供一等 `human()` 算子绕开 Leader；Clowder 按**可逆性**分诊（不可逆/价值决策强制带 Decision Packet 升级） | Raft 提供版本化 HTML Artifact（自动桌面+手机双端截屏自检 + Porthole 回调）与无损 Markdown 映射卡片；Clowder 直发 `RichBlock` |

### 2.2 提炼出的 4 条跨竞品通用模式

1. **模式 1：结构化提问与审批原生冒泡 / 直通，不经父 LLM 自由改写**（DSH Super Agent `human_action`、OpenCode `sessionTreeRequest`、T3 Code `pendingApproval`/`request_secret`、Raft `question:ask`、JiuwenSwarm `human()`）。
2. **模式 2：重内容/富呈现走产物直出旁路，聊天只做导读或交互分层**（Raft Artifact + Message Card、T3 Code `html_render` + `send_to_user`、Anthropic Filesystem Artifact Bypass、DSH Super Agent *Select, don't compress*）。
3. **模式 3：高频多轮对齐场景直接把「专属 Thread / Task」绑定给 Worker，彻底消灭第二跳**（Raft `worker_v1`、OpenClaw `mode:"session"` 线程直绑、DSH Super Agent 订阅直通、T3 Code 子 Thread 侧栏直聊）。
4. **模式 4：治理去程失真**（DSH Super Agent 不可变 `Trigger` + 30 词路由备注上限、Clowder 零框架原话派发、Codex/OpenClaw `fork` 上下文继承）。

---

## 三、Raft（`v1.45.0-source.1`, `8a89bcc6`）深度拆解

Raft 与 Nano 同属「IM 频道/私聊/Thread + 本机多运行时节点代理 + 卡片/交互呈现」形态，其 `v1.33` → `v1.45` 演进出的 `worker_v1` 体系对 Nano 借鉴价值最高。

### 3.1 四种协作实体的清晰分层

| 实体 | 身份与可见性 | 运行宿主机与记忆 | 权限与边界 |
|---|---|---|---|
| **Peer Agent** | Workspace 一等成员（独立 `@handle`） | 独立持久进程、独立 `cwd` 与 `MEMORY.md` | 独立凭据，通过 `raft` CLI 在频道/DM/任务直接对话 |
| **Runtime 本地 Subagent** | 无 Raft 身份，对外完全隐身 | 父 Agent 底层 Runtime 原生子工具（如 Claude `Agent`） | 禁止直接发言/改任务/设提醒，仅向父 Agent 汇报（`systemPrompt.ts:86-94`） |
| **Daemon 托管 Worker (`worker_v1`)** | `@parent` 的第二分身会话（`w1`, `w2`…），人类看到的消息仍是 `@parent` | 同机 Daemon 拉起，独立临时 `cwd`，**无 `MEMORY.md`**，可选不同 Runtime/Model/Effort（`ComputerWorkerRuntimes`） | 本地 Proxy 按专属 `sap_` Token 做编译期穷举 `WORKER_ROUTE_SCOPE` default-deny 隔离（`workerScope.ts:128-321`） |
| **Personal Assistant ("Ottie")** | 绑定单个真人的云端助理，仅驻留主人私聊（不进群） | 云端托管 + 固定不可改写指令 | 严格白名单（5 条 Agent API + 三级 Owner Web Route + 服务端确定性预筛选） |

### 3.2 `worker_v1` 会话直交核心机制

1. **移交粒度严守底线**（`packages/daemon/src/worker/delegationTable.ts:99-135`）：
   - **允许移交**：群频道 Thread（`#ch:abcd1234`）、DM Thread（`dm:@peer:abcd1234`）、Task 工作间（`#ch:#7`、`dm:@peer:#7`）。
   - **硬拒绝移交**：整个群频道顶层（`#ch`）与私聊主时间线（`dm:@peer`）（`top_level` 拒绝），主时间线永远归主 Agent。
   - 一个 Worker 支持动态持有最多 5 个全权会话 + 5 个只写会话（`raft worker delegate` / `undelegate`），并可通过 `--runtime` / `--model` / `--effort` 跨运行时运行更适合任务的模型。
2. **入站截流 + 双向互斥**（`workerHost.ts:2103-2197`，`workerScope.ts:667-786`）：
   - 命中被移交会话的消息在 Daemon `deliverDelegated` 直接截流进 Worker 队列，**不进入主 Agent 上下文，不产生主 Agent 未读**（主 Agent `inbox check` 仅见 `unread: 0, delegated: { worker, progress }`）。
   - 移交期间本地 Proxy **拒绝主 Agent 往该会话写消息、发卡片或改任务**，只保留只读权限与 `send` / `undelegate` / `stop` 管控权，彻底杜绝抢话。
   - **群聊多人 Thread 原生支持**：按 Thread/Task 整体截流，所有人类、其他 Peer Agent、系统消息保留真实 `sender_name`/`sender_type` 进入 Worker；同一条群消息裂变出多个 Task 时，来源 Thread 始终留在主 Agent 手里，避免多 Worker 冲突。
3. **无 Memory + 精简常驻提示词（48 行）+ 结构化回传**（`workerPrompt.ts:19-47`，`workerCli.ts:1047-1168`）：
   - Worker **不读也不写主 Agent 长期记忆**，仅靠 `brief + 当前 Thread 对话 + 本地代码/工具` 专注干活。
   - 与主 Agent 的 4 类显式信号：
     - `progress`：1 行静默最新进展（覆盖旧行、**不唤醒主 Agent**）。黄金触发判据：*「如果此刻有人在别处问 `@parent` 这件事，它会答错吗？会（改方向/拍板/卡住）就报，普通来回不报。」*
     - `needs_parent`：缺只有主 Agent 掌握的东西（记忆、他处约定、凭据）→ 立刻唤醒主 Agent，主 Agent 用 `worker send` 喂回。
     - `out_of_scope`：用户提出本 Thread 范围外需求 → 原文转告主 Agent。
     - `needs_decision`：需不在 Thread 内的人或主 Agent 拍板 → 唤醒主 Agent。
   - 结束交还（`worker end --done`）：代码强校验必须包含 `Worth remembering:` 段，由主 Agent 决定是否写入长期记忆；挂起交还（`--waiting-on @x`）留下的交接笔记会在主 Agent 下次收到完整回复时自动注入一次。
4. **双道确定性护栏 + 保序回流**（`workerHost.ts:2164-2194`，`workerCli.ts:1189-1208`）：
   - **显式停词硬打断**：人类发送停词（`stop`, `cancel`, `never mind`, `停`, `停下`, `先停`, `别做了`, `不用了`, `算了`, `取消`，独立成句或紧跟标点开头）立即硬中止 Worker 当前回合，归还 Thread 给主 Agent；普通含词问句（如 `"stop the build?"`）不误触发。
   - **2 分钟未回复兜底**：人类非停词消息到达 2 分钟后，若 Worker 既未在会话发帖也未给表情回应，Daemon 自动将该消息退回主 Agent 并开放**一次性回复槽**，同时告知 Worker 不再重复回答该消息。
   - **异常/主动结束保序回流**：崩溃、重启、超时、停词或主 Agent 主动收回时，所有 Worker 未回答的人类消息按原序回流主 Agent，绝不静默丢失。

### 3.3 Raft 其余值得留作后续迭代参考的设计

- **呈现四分法**：短聊天气泡（1–2 句结论） / 一次性 Attachment / 版本化 Artifact（HTML+Markdown、自动桌面 `1280×800` + 手机 `390×844` 无头自检、`409 UNSEEN_CHANGES` 评论防漏读门禁、Porthole `porthole.use("comments")` 交互决策页回调） / 轻量 Message Card（`open: "beside"` 侧栏 + `renderMessageCardMarkdown` 无损双渲染）。
- **`question:ask` 反滥用教训（`#triage:#672`）**：线上遥测证实开放 1 选项确认卡会导致 Agent 无故停工暴涨 12 倍，因此服务端硬禁 1 选项确认卡与全纯文本卡，并配 `ToAnswer` / `TaskWaitingOnYou` 聚合收件箱与任务系统行对人类静默（`task_lines_quiet_for_people_v0`）。
- **防黑盒工具**：`Side Ask`（0-LLM 状态查询 + 只读 `--fork-session` 不打断主回合旁问）与 `View Context`（按消息反查本机脱敏后的精确模型上下文）。

---

## 四、核心抽象模型：三节点 × 双向六条边（U / M / W）

抽象到第一性原理，Global/PA 多 Agent 对话架构的本质是三个节点——**U（会话用户）**、**M（主 Agent）**、**W（Worker）**——之间 **6 条有向边**上的上下文损益权衡。

```text
          (A) 全局统一记忆 & 跨话题无缝一致（强 U ↔ M）
                       /\
                      /  \
                     /    \
   (B) 一手深度细节 &       (C) 主 Agent 上下文清爽、
       无损低延迟互动           不膨胀、可并发管多件事
       （强 U ↔ W）             （弱化过程刷屏进 M）
```

### 4.1 6 条有向边在两套方案下的逐边对照

| 有向边 | 承载的核心信息 | 方案一：原 Nano（M 居中枢纽 `U ↔ M ↔ W`） | 方案二：Raft Thread 直交（`U ↔ W` 直连，M 旁路） |
|---|---|---|---|
| **1. `U → M`** | 原始诉求、即时纠偏、跨话题指令、新偏好 | **无损直连**；代价是所有专项细节全灌进 M 单窗，膨胀至 200k+ 稀释注意力 | **Thread 内默认断开**（主时间线保持直连）；风险是 U 在 Thread 里顺口提跨任务新事时 M 不知情 |
| **2. `M → U`** | 结合全局记忆的回答、跨任务统筹、统一口径 | **无损直连**；数字人统一感最强 | **主时间线无损；已移交 Thread 内锁写**；防本尊与分身抢话 |
| **3. `M → W`** | 任务 Brief、全局记忆/偏好、跨会话约定、叫停指令 | **有损**；每轮靠 M 消化后重写派工单，易夹带脑补与冗长防御规则，多一跳延迟 | **启动时有损**（同样靠 Brief，W 无 M 全量记忆）；风险是 U 问到全局历史时 W 不知道 |
| **4. `W → M`** | 进度、关键拐点、结果、新沉淀记忆 | **表面全量、实际过载**；长汇报进 M 后常被截断阅读或淹没在海量笔记中 | **主动稀疏化**；过程不刷 M；风险是 W 漏报拐点导致 M 状态过时 |
| **5. `U → W`** | 专项连续追问、现场纠偏、对方案/卡片的点选 | **严重有损 + 高延迟（两跳）**；经 M 筛选/转述/代答，真实意图易失真 | **完全无损 + 零中转延迟（直连）**；原话、截图、附件、卡片选择直达 W |
| **6. `W → U`** | 一手源码/调研事实、对比矩阵、OpenUI 交互页、拍板选项 | **严重有损 + 呈现退化（两跳）**；经 M 二次压缩与二手画卡，丢结构、丢选项 | **完全无损 + 富交互直出（直连）**；一手执行者直接发人话、OpenUI 与详版附件 |

### 4.2 设计推导：锁死核心边，精准补齐变弱的 3 条边

在**「长周期专项 Thread 深度对齐与交付」**场景下，**`5. U → W` 与 `6. W → U` 的双向无损压倒一切**，因此应采用方案二拓扑，同时用最小、正交的机制精准补齐变弱的 3 条边：

1. **补 `3. M → W`**：启动 Brief 精炼本任务相关背景 + 运行中缺全局记忆/历史约定时走 `needs_parent` 暗问主 Agent。
2. **补 `4. W → M`**：关键拐点（改方向/拍板/阻塞）发 1 行不唤醒主 Agent 的静默 `progress` + 结束交还强制附 `worth_remembering` 反哺长期记忆 + 主 Agent 随时保留按需只读权限。
3. **补 `1. U → M`**：范围外需求走 `out_of_scope` 原话上抛主 Agent + 沿用 Raft 显式停词硬打断与 2 分钟未回复退回主 Agent + 异常/收回按序回流未答消息 + 主时间线永不移交。

最终形成**双模式共存**：日常跨话题与短平快问答留在主时间线（优先 `U ↔ M`）；长周期专项研究、对齐与研发开 Thread 直交 Worker（优先 `U ↔ W`）。

---

## 五、落回 Nano（Global + PA）的关键取舍记录

1. **复用 Nano 既有底座，不另造 CLI 代理**：
   - Nano 已有原生 Thread 目标（`<chat_id>:<root_message_id>`）、外部 CLI Worker 的私有本地 Socket MCP 桥（`packages/dsh-integration/src/local-workers/report-bridge.ts`）以及共享 builtin skills 注入机制（`cli-skills.ts`）。
   - 直接在 `GlobalAgent` 路由层维护持久化移交表，通过既有 MCP 桥（外部 CLI）与 DSH 工具注册（DSH Worker）向直交 Worker 暴露宿主写死 `thread_target` 的 4 个最小作用域工具（读 Thread / 回 Thread 含 OpenUI 与媒体 / 结构化上报主 Agent / 交还 Thread），并保障 `nano-interactive-ui` 在外部 CLI Worker 中高优先级可用，完全符合 `AGENTS.md` 架构红线。
2. **不向 Worker 注入 `ROLE.md` 与 `MEMORY.md`**：
   - 避免 Worker 读到主 Agent 的统筹职责与其他项目后产生角色膨胀（变成第二个主 Agent）或被旧记忆锚定，同时最小化隐私暴露面，让 Worker 聚焦干活与当前 Thread 对话。
3. **Global 与 PA 安全边界统一收口在宿主层**：
   - PA 的入站防注入审查（`PersonalAssistant.admit`）、高危专属能力（`send_user_message`、`personal_sources`、`agent_creation`、`incident_ref`）与 `WorkerApprovals` 均由宿主天然把关，无需向 PA Worker 复制一套冗长的 PA 提示词约束。
   - 由于 PA 往主人 1:1 私聊发送天然免独立出站防泄密审查，而往含外部成员的群 Thread 发送需跨「主 PA 授权证据 + Worker 轨迹」双作用域出站审查与 `needs_owner` 回主人私聊确认，首版先锁定 **Global 全部 Thread（私聊 + 群聊）+ PA 主人 1:1 私聊 Thread**，PA 外部群 Thread 留作后续独立迭代，保证首版安全零退化且变更收敛。
4. **首版不改前端专属 UI**：
   - 沿用现有 Web / Desktop / iOS Thread 界面、OpenUI 卡片渲染与 Work 面板轨迹查看，专属 Thread 顶栏状态条留作后续 UI 迭代。
