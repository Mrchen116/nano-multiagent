# feat-880: Agent 目录解耦、标准 Skill 布局与 Worker 能力对齐

## 原始需求

> 帮我看看生产上的agent，禅。你看他的工作派工worker，和我沟通。有没有什么问题。我看到的问题是，设计审核似乎被主agent派发？而不是worker内部自己，这个肯定有问题。还有就是聊着聊着不知道为啥从thread变成主对话了

> 可能有其他问题我还没发现

> （针对“收窄主 Agent 看到的开发/审查 Skill 配置”建议的批注）这个我觉得有点头疼，你得考虑到普通小白用户，他们搞不通我们的系统的设计，所以不太可能精准的做这些配置。是否应该区分下我们的内置skill分开是给主agent的还是worker的，用户的skill就默认给worker？agent创建skill的时候也应该做区分？I dont know。有点复杂。
> 之前还有一个问题，就是我让我的pa给我做某个事情，他派了worker去做，但是worker好像没有足够的工具做，我忘了，反正很奇怪。你可以看看。
> 所以这个问题是关于主agent和worker的协作的问题。我们先聚焦这个问题

> 我同意你的大部分观点。但是这个问题太大了，我们先拆解一点一点来。我们先说这个目录结构的问题，我们现在的Skill确实放在那个地方是不合理的，不符合通常的标准。./.agents/skills/<skill-name>/SKILL.md，通常是这里。我们也应该这里。然后我们是不是还会在workspace内写一些什么东西，别的东西，那些东西也要审慎思考放哪里，如果workspace是个代码仓，可能记忆什么的，不适合放在里面，还会出现两个agent无法共用workspace，冲突的问题。可以参考codex，linger等产品的做法看是咋样。我们先把这个目录结构的问题给理顺。

> （针对目录结构方案的逐条批注）
> - 过渡期只读兼容旧 `<workspace>/.nanoassistant/skills/`：无需
> - 内置 Builtin Skills 不再拷贝进 `~/.nanoassistant/skills`：这么复杂吗，有项目这么玩的？
> - `agent` 私有 Skill 层（`~/.nanoassistant/agents/<agentId>/skills/`）：我不清楚是否有意义搞这个
> - Plugins（`dsh-plugins`）迁至每 Agent 私有目录 + 节点共享目录：这没问题。
> - 移除 Workspace 局部 `config.yaml`：没问题
> - 内置 Skill 按 `root_only / shared` 自动隔离、用户/自建 Skill 默认共享：我觉得你得考虑上这个一并分析

> （针对内置 Skill 直接从包目录读的追问）这个所以不是以文件形式放吗，比如skill的可执行脚本之类的，不会有问题吗
> 我是觉得你可以不跟其他的混在一起，但是你还是同意（注：统一）放在一个地方会比较好

> 首先，我们不应该区分DSH worker的能力和外部CLI worker的能力，两者应该完全一致。哪怕你希望区分功能也应该是通过派worker的参数，因为用户是否有第三方CLI worker不确定。不同worker主要价值在于用户买了他们的套餐，或者喜欢某个模型，某个harness的能力。

> （针对主 Agent 专属工具边界）我觉得这些都先设计成都不给worker用。也不能参数选择。先这样设计。

> 我觉得先不聊这个。先把前面那些弄成一个unit。要把我遇到的问题，你当时的分析，以及我跟你对齐的完整逻辑链路，再unit下文档记录下来，后面要可追述

> “最后一块协作收口：主 Agent 的派工纪律”这块聊上就乱了，而且worker是不是真的不能选能力，这个也得后面一起研究，先不着急。

## 现状与问题证据

以下为 Agent 针对用户反馈在生产环境（`mac-mini`、`macbook-air`）、本仓源码与行业参考仓中核实的事实与分析（与用户原话分开标注）。

### 1. 生产现象与实据

1. **PA 派出的 Worker 撞上“没有足够工具 / 能力不对口”**：
   - **案例 A（`computer_use` 对 DSH Worker 不可用）**：生产 `mac-mini` 上用户在飞书问 PA「你能computer use吗，帮我安装」（安装本地下载的 DMG）。PA 派出 DSH 一级 Worker（`ed8104d1-dea8-43ee-a000-bad0b7cbadc2`），但系统在 [capabilities.ts](../../../../packages/dsh-integration/src/capabilities.ts) 和 [manager.ts](../../../../packages/dsh-integration/src/local-workers/manager.ts) 中对 DSH Worker 显式禁用 `computer_use`，写死 `Computer assignment requires a CLI worker`；而该节点未启用外部 CLI Worker，导致 Worker 拿不到 `computer_use` 工具，只能退回用 `bash` 裸跑 `cua-driver` 并卡在 macOS 权限。
   - **案例 B（主 Agent 专属工具在 Worker 侧全禁）**：生产 `mac-mini` 上用户询问创建长期 Agent 授权失败原因，PA 派出 Worker（`worker-bc3d72953ae500ade242e95362b73833`）只读诊断；因 IM 消息查询（`read_messages`、`search_messages`、`conversations`）与 `agent_creation` 在 Worker 侧全部禁用，Worker 无法读取真实聊天证据，只能在磁盘盲目扫描。
   - **案例 C（Skill 路径与记忆访问割裂）**：历史轨迹中 PA Worker 曾出现 Skill 不可见，且由于所有 Worker 无法读取正式记忆，主 PA 需要在派工消息中重复搬运大量背景。
2. **主 Agent 越权拆双 Worker 与微管理（背景触发点，本 unit 仅作起因留痕）**：
   - 生产 `macbook-air` 上“禅”（`nano-manager`）推进 `feat-873` 时，在主会话加载了用户本机全部开发流程 Skill（`dev-workflow`、`change-spec-author`、`change-design-author`、`change-design-reviewer`），将本可由单 Worker 内部子 Agent 闭环的 Gate 2 审查拆成作者 Worker 与审阅 Worker 两个平行一级 Worker，自己在主会话充当二传手并消耗超过 52M tokens。该现象引出了“内置 Skill 与用户 Skill 如何面向小白零配置分层”以及“主 Agent 与 Worker 职责边界”的讨论。

### 2. 代码层根因：目录混杂与两类 Worker 能力倒挂

1. **Workspace 与 Agent Home 混为一体，导致代码仓污染与多 Agent 共仓冲突**：
   - 现行实现将所有属于单个 Agent 的私有状态与运行态全部写入 `<workspace>/.nanoassistant/`：
     - `ROLE.md`（[role-document.ts](../../../../packages/dsh-integration/src/knowledge/role-document.ts)）：因放在 workspace 内，[configuration.ts](../../../../apps/node/src/configuration.ts) 被迫通过 `exclusiveRoleWorkspace` 在多个 Agent 共用同一 workspace 时**直接禁用角色编辑**；
     - `memory/`（自带内嵌 `.git` 仓库）、`memory-backups/`、`memory-legacy/`（[memory-documents.ts](../../../../packages/dsh-integration/src/knowledge/memory-documents.ts)）：为了避开外层代码仓，初始化时甚至自动修改宿主仓库的 `.git/info/exclude` 写入 `.nanoassistant/`；两 Agent 共用代码仓时记忆直接写串；
     - `maintenance/`（`documents.json`、`dreaming-state.json`、`dreaming/`、`task-summaries/`，见 [dreaming.ts](../../../../packages/dsh-integration/src/knowledge/dreaming.ts)）：纯运行态落入用户业务/代码目录；
     - `HEARTBEAT.md`（[heartbeat.ts](../../../../packages/personal-assistant/src/heartbeat.ts)）：共仓时互相覆盖；
     - `dsh-plugins/`（含 `node_modules/`、`package.json`、`cordis.patch.yml`）与 `plugins.json`（[workspace-tools.ts](../../../../packages/dsh-integration/src/workspace-tools.ts)）：往代码仓写入大体积插件依赖，且共仓 Agent 插件互相牵连；
     - `config.yaml`（[approval.ts](../../../../apps/node/src/approval.ts)、[configuration.ts](../../../../apps/node/src/configuration.ts)）与 `workflows/`（[catalog.ts](../../../../packages/dsh-integration/src/workflow/catalog.ts)）：非标准隐藏目录。
2. **Skill 路径违背跨工具标准，且内置 Skill 污染用户全局目录**：
   - 现行契约 [agent-capabilities.md](../../../specs/gateway/agent-capabilities.md) 明确规定只扫描 `<workspace>/.nanoassistant/skills/`、`.claude/skills/`、`.codex/skills/`，**显式排除 `<workspace>/.agents/skills/`**；而 `skill_manage` 写入 `<workspace>/.nanoassistant/skills/` 并在同一目录混入 `.usage.json`、`.curator_state.json`、`.archive/`（[files.ts](../../../../packages/dsh-integration/src/knowledge/files.ts)）。
   - 启动时 [builtin-skills.ts](../../../../packages/personal-assistant/src/builtin-skills.ts)（由 [main.ts](../../../../apps/node/src/main.ts) 调用）把 39 个随包内置 Skill 拷贝进用户全局 `~/.nanoassistant/skills/`，与用户自装 Skill 混在同一目录；由于该目录优先级高于 `builtinSkillsRoot`，内置 Skill 在运行时被当成 `source: 'global'`，被迫在 [capabilities.ts](../../../../packages/dsh-integration/src/capabilities.ts) 写多处特判。
   - 现行只对 Worker 隐藏了 3 个内置 Skill（`nano-memory`、`nano-proactive-care`、`nano-event-source-development`），遗漏了同样属于主 Agent 管家的 `nano-role-agreement`、`nano-agent-creation`、`nano-ongoing-work`、`nanoassistant-docs`。
3. **DSH Worker 与外部 CLI Worker 能力严重不对称**：
   - DSH Worker 有 Nano 插件工具与内置业务 Skill，却被禁用 `computer_use`；
   - 外部 CLI Worker（Codex / Claude / Antigravity）可通过 [report-bridge.ts](../../../../packages/dsh-integration/src/local-workers/report-bridge.ts) 经本地 MCP 桥获得 `computer_use`，却拿不到当前 Agent 已启用的 Nano 插件工具，也看不到 `.nanoassistant/skills/` 与 Nano 内置业务 Skill（如 `lark-*`、`tripai-skill`、`cua-driver`）。

### 3. 行业参考对照（Codex / Linger / Claude Code / OpenClaw / Hermes-agent / DSH）

| 参考项目 | 关键做法 | 对 Nano 的核心启发 |
|---|---|---|
| **Codex** | `$CODEX_HOME` 承接全部运行态（含记忆、会话、插件、甚至仓外 worktree）；项目仓只读 `AGENTS.md` 与 `.agents/skills/`；内置系统 Skill 独立于 `$CODEX_HOME/skills/.system/` | 零污染用户代码仓；`.agents/skills/` 与 `~/.agents/skills/` 为跨工具事实标准；系统内置 Skill 不混入用户目录 |
| **Linger** | 用户本地目录仅作为 Workspace Grant，不写入系统状态；本机守护进程按 `(tenant, owner, agent, scope, provider)` 维护隔离运行态与独立 `agent-memory/` | 多个 Agent 指向同一用户目录时，个体状态必须彻底外置并按 Agent 隔离 |
| **Claude Code** | 运行态与自动记忆按 canonical git root 外置至 `~/.claude/projects/<key>/`，项目内仅留适合随仓库共享的约定文件 | 区分“随项目共享的约定”与“Agent/机器私有运行态” |
| **Hermes-agent** | `Profile`（`~/.hermes/profiles/<name>/` 存 `SOUL.md`、`memories/`、`plugins/`、`cron/`、`state.db`）与 `cwd`（workspace）彻底解耦；项目仓只读 `AGENTS.md` 与 `.agents/skills/` | Nano 早期沿袭了 OpenClaw 的“Workspace = Agent Home”假设；支持代码仓与多 Agent 共仓必须转向 Profile/Agent Home 与 Workspace 解耦 |
| **DSH** | 运行态全在 `$DSH_HOME`，内置 Skill 从包目录直读不拷贝；原生发现 `<projectRoot>/.agents/skills/` 与 `~/.agents/skills/` | 直接与底层运行时的目录约定对齐 |
| **OpenClaw** | Workspace 即 Agent Home（含 `SOUL.md`、`MEMORY.md`、`memory/`），默认 1 Agent = 1 私有仓 | 印证了“把 Agent 私有状态放进 workspace”只适合独占私有目录，不适合共享代码仓 |

### 4. 与现行 Spec 的差异声明

- 现行 [agent-capabilities.md](../../../specs/gateway/agent-capabilities.md) 约定：① 启动时将内置 Skill 刷新拷贝到用户全局 skill root；② 不新增 `<workspace>/.agents/skills/`，工作区 Skill 走 `<workspace>/.nanoassistant/skills/`；③ `ROLE.md` 位于 `<workspace>/.nanoassistant/ROLE.md` 且多 Agent 共享 workspace 时禁用角色编辑；④ 插件安装在 `<workspace>/.nanoassistant/dsh-plugins/`；⑤ `computer_use` 仅面向外部 CLI Worker 开放。
- 本 unit 明确变更上述五项产品契约，使目录结构、内置 Skill 托管边界与多 runtime Worker 能力进入新的权威目标状态。

## 澄清记录与对齐链路

按实际讨论推进顺序记录每一轮分歧、分析权衡与用户拍板结果，便于后续设计、实施与回顾追溯。

- **链路 1：拆解大问题，先理顺目录结构与多 Agent 共仓冲突**
  - **背景**：从生产“禅代管 Gate 2”与“PA 派出的 Worker 缺工具”切入，发现底层同时缠绕目录结构、Skill 分层、Worker 工具能力与主 Agent 派工行为四件事。用户决定先拆解，从目录结构入手。
  - **用户拍板**：
    - 标准项目 Skill 目录采用 `<workspace>/.agents/skills/<skill-name>/SKILL.md`；
    - 不再在 `<workspace>` 内堆放 `memory/`、`ROLE.md` 等个体状态，避免污染 Git 代码仓以及两个 Agent 共用同一 workspace 时冲突；
    - 无需对旧 `<workspace>/.nanoassistant/skills/` 保留过渡期只读兼容。

- **链路 2：Agent 私有 Home 边界、Plugins 与 Workspace 局部配置去留**
  - **分析**：将原 `<workspace>/.nanoassistant/` 下属于个体与运行态的资产整体外置至 `~/.nanoassistant/agents/<agentId>/`（`ROLE.md`、`HEARTBEAT.md`、`memory/`、`memory-backups/`、`maintenance/`、`plugins/`、`workflows/`），节点共享插件归入 `~/.nanoassistant/plugins/`；未绑定外部目录的 Agent（如 PA）继续使用 `~/.nanoassistant/workspaces/<agentId>/` 作为纯产出工作台。
  - **用户拍板**：
    - `dsh-plugins` 改为每 Agent 私有（`~/.nanoassistant/agents/<agentId>/plugins/`）+ 节点共享（`~/.nanoassistant/plugins/`），不再按 workspace 共享——确认通过；
    - 移除 `<workspace>/.nanoassistant/config.yaml`，审批/演化配置统一走节点与 Agent 配置——确认通过。

- **链路 3：要不要 `agent` 私有 Skill 层？与“主/从 Skill 分层”合并评估**
  - **初始提议与质疑**：Agent 曾提议在 `<workspace>/.agents/skills/` 与 `~/.agents/skills/` 之外增加第三层 `~/.nanoassistant/agents/<agentId>/skills/`；用户质疑其必要性，并要求将“内置 Skill 按主/从隔离、用户 Skill 默认共享”合并分析。
  - **合并推演与收敛结论**：
    - 去掉 `agent` 私有 Skill 层后，可写 Skill 只保留 **2 层行业标准目录**：项目级 `<workspace>/.agents/skills/` 与用户全局 `~/.agents/skills/`（均保持纯净，运行态统计如原 `.usage.json` 迁入 `~/.nanoassistant/agents/<agentId>/maintenance/`）；
    - 独立 PA 的默认 workspace 本身就是专属目录，其项目 Skill 落在 `<PA workspace>/.agents/skills/` 天然隔离且外部 CLI Worker 可直接读取；代码仓项目的 Skill 本就应共享给共仓 Agent 与外部 CLI；单个 Agent 需隐藏某 Skill 时用既有禁用名单控制即可，无需第三层物理目录，避免破坏与外部 CLI 的天然互通，也避免给小白增加“选 `project / agent / global`”的认知负担；
    - 内置 Skill 按静态角色分流为 `root_only`（7 个管家/治理类，仅主 Agent 可见）和 `shared`（领域/执行类，主 Agent 与所有 Worker 共享）；用户安装与自建 Skill 默认主从共享，零配置门槛。

- **链路 4：内置 Builtin Skills 的落地形态**
  - **讨论**：Agent 提出不再将内置 Skill 拷贝进用户 `~/.nanoassistant/skills/`，改为直读安装包 `builtinSkillsRoot`。用户追问两点：① 这样是否过于复杂、业界有无先例；② 若不是文件形式放，Skill 里的可执行脚本（如 `lark-*/scripts/*.py`）会不会出问题，并指出“不跟其他 Skill 混在一起，但统一放在一个固定地方比较好”。
  - **核实与收敛结论**：
    - 安装包里的 `builtinSkillsRoot` 本身就是真实磁盘目录，脚本可直接执行；但桌面端安装路径（如 macOS `Application Support`）含空格且随版本变化；
    - **最终定稿**：内置 Skill **绝不混入用户 Skill 目录**，但统一由节点托管在一个固定、短路径、无空格的独立目录 **`~/.nanoassistant/builtin-skills/`**（随版本对齐，含 PA 专属内置能力），既保证脚本/引用路径稳定清晰，又保证 `builtin` 来源绝对独立，支撑 `root_only / shared` 静态分流。

- **链路 5：DSH Worker 与外部 CLI Worker 能力必须完全一致（核心产品原则）**
  - **初始偏差与用户纠偏**：Agent 曾提出将 DSH Worker 定位为“全能业务 Worker”、将外部 CLI Worker 定位为“专业代码 Worker（不挂 Nano 插件与内置业务 Skill）”。用户明确否决该分工并确立原则：
    - **不应按 runtime 区分能力，DSH Worker 与外部 CLI Worker 的产品能力必须完全一致**；
    - 用户电脑上不一定装有第三方 CLI，不同 runtime 的主要价值在于用户购买了不同套餐、偏好特定模型或特定 harness；
    - 即使未来要按任务区分能力，也应通过 `delegate_worker` 的派工参数控制，对所有 runtime 一视同仁。
  - **能力对齐收口**：
    - `computer_use`：解除对 DSH Worker 的禁止，所有 runtime 统一按派工参数 `computer_request_ref` 按需授予；
    - Nano 插件工具：外部 CLI Worker 通过现有本地 MCP 桥获得当前 Agent 已启用的插件工具，走同一套审批链路；
    - Skills：所有 Worker 统一可见 `<workspace>/.agents/skills/`、`~/.agents/skills/` 及 `~/.nanoassistant/builtin-skills/` 的 `shared` 子集（对 Claude Code CLI 等不原生扫 `.agents/skills/` 的外部工具，由对应 driver 补齐发现对齐）。

- **链路 6：主 Agent 专属工具的硬边界与本期切分**
  - **用户拍板**：
    - 主 Agent 专属的三类工具——① IM 聊天查询与公开发言（`inbox`、`conversations`、`read_messages`、`search_messages`、`threads`、`download_attachment`、`send_message`）；② 长期正式记忆与角色（`memory`、`memory_maintenance`、`ROLE.md`）；③ 高权主人授权管理（`agent_creation`、`events`、`propose_event_source`、`plugin_manager`、`workflow`）——**本期统一不给任何 Worker，也不开放参数按需选择**；
    - **范围止损**：① “主 Agent 的派工纪律”（防拆双 Worker / 微管理 / 禅代管 Gate 2 提示词调整）、② “Worker 未来是否允许按参数选择特定能力”以及 ③ “禅从 thread 退回主对话”均**不纳入本 unit**，待本 unit 打牢目录与能力一致性地基后再专题研究。

## 用户场景

### 场景 1：多 Agent 共用同一个 Git 代码仓，互不冲突且零污染
用户将“开发助手”和“代码审阅助手”两个数字员工的 workspace 同时指向本机代码仓 `~/Repos/my-app`。
- 两个数字员工分别维护各自的 `ROLE.md`、长期记忆、巡检清单和专属插件，都能在设置中正常编辑各自的角色约定，彼此不会覆盖或被系统锁定；
- 在代码仓执行 `git status`，仓库内不会出现 `.nanoassistant/` 目录，用户的 `.git/info/exclude` 也不会被系统静默篡改；
- 仓库内的 `AGENTS.md` 与 `<repo>/.agents/skills/` 作为项目共享约定，被两个数字员工以及它们派出的 DSH / Codex / Claude / Antigravity Worker 共同发现和使用；当 Agent 沉淀一个项目级 Skill 到 `<repo>/.agents/skills/` 时，该目录只包含干净的 Skill 文档与配套文件，不夹带运行态统计文件。

### 场景 2：普通小白用户的独立 PA，零配置门槛且目录清晰
普通用户使用默认配置的个人助手（PA），不关心什么是“主 Agent vs Worker”，也不做手工 Skill 分组配置。
- PA 的默认工作台（`~/.nanoassistant/workspaces/<agentId>/`）只存放用户文档产出和工作区 `.agents/skills/`；其角色、记忆、维护态与插件全部安静存放于私有 Home（`~/.nanoassistant/agents/<agentId>/`）；
- 系统内置的管家类技能（如记忆整理、长期 Agent 创建、主动关怀、角色约定等）只对主 PA 生效，不会干扰后台干活的 Worker；系统内置的领域技能（如飞书套件、电脑操作指引、携程问道等）统一托管在 `~/.nanoassistant/builtin-skills/`，不与用户自己安装或创建的 `~/.agents/skills/` 混在一起；
- 用户安装的全局 Skill（`~/.agents/skills/`）或 PA 在工作区自建的 Skill（`<workspace>/.agents/skills/`），默认对主 PA 和后台 Worker 全部可用，且脚本与参考文档均可正常读取执行。

### 场景 3：自由切换 Worker 引擎，业务能力与电脑操作完全一致
用户在节点上可能只启用了内置 DSH，也可能因为购买了 Codex / Claude / Antigravity 套餐或偏好其模型/harness 而启用了外部 CLI Worker。
- 当用户让 PA 帮忙操作浏览器或桌面软件安装应用时，即便该节点没有配置任何外部 CLI，PA 派出的 DSH Worker 同样能按主人本轮授权获得 `computer_use` 完成操作，不再报“必须使用 CLI Worker”；
- 当用户指定或默认使用 Codex / Claude / Antigravity Worker 处理结合了 Nano 插件工具（如小红书/抖音/X 等自定义工具）或内置业务 Skill（如飞书文档/表格脚本）的任务时，外部 CLI Worker 与 DSH Worker 一样能够调用这些插件工具并遵循同一套审批规则、读取同一份共享内置 Skill；
- 无论选择哪种 Worker 引擎，Worker 都不能越权翻看 IM 聊天记录、代发公开消息、修改 Agent 正式记忆/角色，也不能自行创建长期 Agent、管理事件源或安装插件。

## 验收标准

### Requirement: Agent 私有状态与 Workspace 解耦，代码仓零污染且支持多 Agent 共仓

#### Scenario: 绑定现有 Git 代码仓不产生仓内系统目录或 Git 侵入
- **GIVEN** 本机存在一个干净的 Git 仓库作为目标 workspace
- **WHEN** 用户将数字员工绑定到该仓库，完成初始化、角色设定、记忆写入、Dreaming 维护与插件安装
- **THEN** 该仓库根目录下不生成 `.nanoassistant/` 目录，宿主仓库的 `.git/info/exclude` 不被修改，`git status` 保持干净
- **AND** 该 Agent 的角色约定、正式记忆（含其独立版本历史）、巡检配置、运行维护状态与专属插件均保存在 `~/.nanoassistant/agents/<agentId>/` 下

#### Scenario: 两个 Agent 共用同一 Workspace 时各自角色、记忆与插件互不干扰
- **GIVEN** Agent A 与 Agent B 的 workspace 指向同一个目录
- **WHEN** 用户分别为 Agent A 和 Agent B 编辑并保存不同的角色约定，各自积累不同记忆并安装不同的插件
- **THEN** 两者的角色编辑均可正常保存生效，不再因共享目录被禁用角色编辑
- **AND** Agent A 的记忆、巡检与插件不会出现在或覆盖 Agent B 的运行环境中

#### Scenario: 删除 Agent 不伤及共享或外部代码仓
- **GIVEN** 某 Agent 绑定在用户已有的外部目录或与其他 Agent 共享的目录
- **WHEN** 用户永久删除该 Agent
- **THEN** 仅清理该 Agent 在 `~/.nanoassistant/agents/<agentId>/` 下的私有目录及相关运行数据，用户的外部目录与其他共享该目录的 Agent 状态完好无损

### Requirement: 标准化两层可写 Skill 目录与独立托管的内置 Skill 目录

#### Scenario: 发现并写入标准 `.agents/skills/` 目录且保持纯净
- **GIVEN** 工作区包含 `<workspace>/.agents/skills/<project-skill>/SKILL.md`，用户主目录包含 `~/.agents/skills/<global-skill>/SKILL.md`
- **WHEN** Agent 刷新能力目录、加载 Skill，或通过 Skill 管理工具在 `project` / `global` 作用域创建或更新 Skill
- **THEN** Agent 正常发现并加载两处标准目录中的 Skill（同时兼容只读 `.claude/skills/` 与 `.codex/skills/`，不再扫描 `<workspace>/.nanoassistant/skills/`）
- **AND** 写入后 `<workspace>/.agents/skills/` 与 `~/.agents/skills/` 内只包含 Skill 自身文件与支持资源，不包含 `.usage.json`、`.curator_state.json` 或 `.archive/` 等系统运行态元数据

#### Scenario: 内置 Skill 统一独立托管且不混入用户 Skill 目录
- **WHEN** Node 启动或升级到新版本
- **THEN** 随包内置 Skill 统一托管在 `~/.nanoassistant/builtin-skills/` 独立目录中，不再复制写入 `~/.nanoassistant/skills/` 或 `~/.agents/skills/`
- **AND** 内置 Skill 附带的参考文档与可执行脚本均可从该固定目录正常读取与执行，用户自装的全局 Skill 不受影响

#### Scenario: 内置 Skill 自动按角色隔离，用户与项目 Skill 默认主从共享
- **GIVEN** 一个 Global 模式的主 Agent（含 PA）以及由其派出的任意类型 Worker
- **WHEN** 分别检查主 Agent 与 Worker 可见的 Skill 列表
- **THEN** 系统内置的 7 个管家/治理类 Skill（`nano-memory`、`nano-proactive-care`、`nano-role-agreement`、`nano-agent-creation`、`nano-event-source-development`、`nano-ongoing-work`、`nanoassistant-docs`）仅对主 Agent 可见，对所有 Worker 不可见
- **AND** 系统内置的领域/执行类 Skill（如 `lark-*`、`tripai-skill`、`cua-driver`、`nano-interactive-ui`、`skill-creator` 等）以及用户全局 `~/.agents/skills/`、项目 `<workspace>/.agents/skills/` 中的 Skill 默认同时对主 Agent 与 Worker 可见，无需用户手工区分主从归属

### Requirement: 去除 Workspace 局部配置文件，插件归属按 Agent 与节点两层生效

#### Scenario: 插件按 Agent 私有与节点共享两层隔离
- **GIVEN** 节点共享插件目录 `~/.nanoassistant/plugins/` 安装了共享插件，Agent A 在自身私有插件目录 `~/.nanoassistant/agents/<agentA>/plugins/` 安装了专属插件
- **WHEN** Agent A 与 Agent B（即使共用同一 workspace）分别启动并查看可用工具
- **THEN** 两者都能使用节点共享插件提供的工具，Agent A 的专属插件工具仅对 Agent A 生效，不会泄漏到 Agent B

#### Scenario: Workspace 内不再维护局部 `config.yaml`
- **GIVEN** 用户目录中存在或不存在 `<workspace>/.nanoassistant/config.yaml`
- **WHEN** 节点加载 Agent 的审批与知识配置
- **THEN** 审批与知识配置统一以节点配置与该 Agent 自身配置为准，不再依赖或创建 `<workspace>/.nanoassistant/config.yaml`

### Requirement: DSH Worker 与外部 CLI Worker 产品能力完全一致

#### Scenario: 仅配置 DSH 时 Worker 也可按主人授权使用 `computer_use`
- **GIVEN** 节点仅启用 `dsh` Worker（未安装或未启用任何外部 CLI），且已开启宿主 Computer Use 能力
- **WHEN** 主人在直接对话中请求浏览器或桌面操作，主 Agent 携带本次主人消息引用派出 DSH Worker
- **THEN** DSH Worker 正常获得受控的 `computer_use` 能力并完成授权范围内的操作，不再报“需要外部 CLI Worker”错误
- **AND** 未携带有效主人消息引用时，DSH Worker 与外部 CLI Worker 一致，均不可获得 `computer_use`

#### Scenario: 外部 CLI Worker 与 DSH Worker 获得同一套 Nano 插件工具与审批约束
- **GIVEN** 当前 Agent 已启用某项 Nano 插件工具，且节点允许外部 CLI Worker（Codex / Claude / Antigravity）
- **WHEN** 主 Agent 将需要调用该插件工具的任务分别派给 DSH Worker 与已启用的外部 CLI Worker
- **THEN** 两种 Worker 均能发现并调用该插件工具完成任务，且同样受当前 Agent 的工具白名单与宿主审批策略约束

#### Scenario: 所有 Worker 均能发现并使用同一套标准与内置共享 Skill
- **GIVEN** 存在项目级 `<workspace>/.agents/skills/`、用户全局 `~/.agents/skills/` 与内置共享 `~/.nanoassistant/builtin-skills/` 中的 Skill
- **WHEN** 主 Agent 将任务分别派给 DSH Worker 与已启用的外部 CLI Worker（Codex / Claude / Antigravity）
- **THEN** 各类 Worker 均能发现并读取这些 Skill 及其脚本/参考资料，不因切换 runtime 出现“Skill 找不到”

### Requirement: 主 Agent 专属工具对所有 Worker 统一硬隔离

#### Scenario: 任意 Worker 均无法调用主 Agent 专属工具且不能通过派工参数开启
- **GIVEN** 主 Agent 已拥有 IM 聊天工具、正式记忆与角色维护、`agent_creation`、`events`、`propose_event_source`、`plugin_manager`、`workflow`
- **WHEN** 主 Agent 派出任意 runtime（DSH / Codex / Claude / Antigravity）的 Worker
- **THEN** 该 Worker 的可用能力中不包含上述任何主 Agent 专属工具，且派工入口不提供将这些工具下放给 Worker 的参数开关

### Requirement: 既有本地 Agent 数据平滑迁移至新目录布局

#### Scenario: 升级后存量 Agent 的角色、记忆、插件与工作区 Skill 保持连续可用
- **GIVEN** 升级前某节点已有运行中的 Agent，其角色约定、正式记忆、巡检清单、插件和旧工作区 Skill 位于 `<workspace>/.nanoassistant/` 下
- **WHEN** 按新版本完成升级迁移并启动节点
- **THEN** 原有角色约定、记忆内容与历史、巡检清单、插件和工作区 Skill 完整迁移至新位置（私有资产进入 `~/.nanoassistant/agents/<agentId>/`，工作区 Skill 进入 `<workspace>/.agents/skills/`），用户原有对话与能力继续正常使用，且重复启动或重试迁移不会覆盖或丢失数据

## 范围与非目标

- **在范围**：
  - 将 Agent 个体资产与运行态从 `<workspace>/.nanoassistant/` 彻底迁出至 `~/.nanoassistant/agents/<agentId>/`，解除共仓角色编辑限制，消除对用户仓库的 `.nanoassistant/` 污染与 `.git/info/exclude` 改写；
  - 统一两层可写标准 Skill 目录（`<workspace>/.agents/skills/` 与 `~/.agents/skills/`），停止扫描 `<workspace>/.nanoassistant/skills/`，剥离 Skill 目录内的运行态统计文件，不设立单独的 `agent` 私有 Skill 目录；
  - 将随包内置 Skill 统一独立托管于 `~/.nanoassistant/builtin-skills/`，不再拷贝进用户 Skill 目录，并对内置 Skill 实施 `root_only`（7 个管家/治理类）与 `shared`（领域/执行类）自动角色隔离；
  - 插件目录收拢为 `~/.nanoassistant/agents/<agentId>/plugins/`（每 Agent 私有）与 `~/.nanoassistant/plugins/`（节点共享），移除 `<workspace>/.nanoassistant/config.yaml`；
  - 将 DSH Worker 与外部 CLI Worker（Codex / Claude / Antigravity）的产品能力拉至 100% 对齐：`computer_use` 解除对 DSH 的禁用、外部 CLI 通过统一桥接获得 Nano 插件工具与审批、所有 Worker 统一可见标准用户/项目 Skills 与内置共享 Skills；
  - 锁定主 Agent 专属三类工具（IM 聊天与发言、正式记忆与角色、高权主人授权管理）对所有 Worker 硬隔离且本期不开放参数选择；
  - 存量数据从旧 `<workspace>/.nanoassistant/` 到新布局的迁移能力与幂等保护（具体落地细节与一次性部署指引归 `design.md` 及必要的 `deployment-prompt.md`）。
- **非目标（留待后续专题研究，不纳入本 unit）**：
  - 主 Agent 派工纪律提示词与编排行为重构（例如防“禅代管 Gate 2 / 拆双 Worker 微管理”的 `Internal coordination` 规则修订）——待本 unit 打牢基础后单独讨论；
  - Worker 是否及如何通过派工参数按需选择特定能力（含任务级只读/可写权限档位，或对主 Agent 专属工具的受控只读放开）——留待后续与派工纪律一并研究；
  - 多个 Agent/Worker 并发修改同一代码仓源码文件时的 Git worktree 隔离；
  - 生产中“禅从 thread 切回主对话”的路由与任务图问题。
