# Gate 2 Design Review: feat-922-memory-live-priority-link-boundary-and-index-budget

## Round 1

- **reviewer**: Independent Gate 2 Design Reviewer (`change-design-reviewer` + `agent-context-review` design mode, subagent `847d716d-5604-41c4-a569-4d18777ff4bd`)
- **target**: `docs/changes/feat-922-memory-live-priority-link-boundary-and-index-budget/` (`spec.md` v1, `design.md`, `specs/gateway/agent-capabilities.md`, `specs/gateway/global-agent.md`, `M1-memory-live-priority-link-boundary-and-index-budget/`) on branch `docs/feat-922-memory-live-priority-link-boundary-and-index-budget` (`d1f76b92a`)
- **review_mode**: `full`
- **mode_reason**: Gate 2 Round 1 首次独立全量设计审查，覆盖全部现状断言、真实产品组装入口、量化预算测算、用户约束、Agent Context 消费链、delta-spec 与 Milestone。
- **started_at**: `2026-12-10T15:43:32+09:00`
- **completed_at**: `2026-12-10T15:48:10+09:00`
- **duration**: `4m38s`

### Verdict

**Issues Found** — `2 CRITICAL / 1 WARNING`（含 3 条非阻塞 Recommendations）

### Coverage 与证据

1. **现状断言与真实产品组装入口核实**：
   - 已核查真实组装入口 `packages/dsh-integration/src/agent-config.ts:200-302`：
     - `single_thread` 在 `PresetScope` 挂载 `GlobalMode`（`nano-communication` `order: 800` + `nano-inbox-source` `order: 801`，无 `nano-global-mode`）；
     - `global` 在 `AgentScope` 挂载 `GlobalMode`（`nano-global-mode` `order: 800` + `nano-inbox-source` `order: 801`）；
     - `personal`（PA）额外在 `PresetScope` 挂载 `PersonalTools`（`packages/dsh-integration/src/personal-security.ts:594-641`，注册 **`nano-personal-agent` `order: 805`**）；
     - `DocumentMemory`（`packages/dsh-integration/src/knowledge/document-memory.ts:131-244`）为 PA / `global_expert` / `single_thread_expert` 注入 `nano-document-memory`（`order: 600`）与 `nano-document-memory-entry`（`order: 601`），对 `isWorkWorker(agent)` 跳过；`savedEntry`（L66–83）优先读独立 `entrySection`，在末尾追加段落不会破坏现行会话快照解析。
   - **缺口确认（见 `R1-C1`）**：`design.md` 遗漏了 `packages/dsh-integration/src/personal-security.ts:610`（`order: 805`），该处正无条件指示 PA 用 `source.url` 引用原文并附 `conversation_url`，与新增禁令正面冲突；同时 `design.md:105` 对 `single_thread_expert` 与普通子 Agent（`global-mode.ts:498` 切片 `inboxSourceInstructions.split('\n\nDelivery results')[0]`）的组装描述不精确。
   - 已核查本分支与 `origin/develop` 差异（`git diff --stat HEAD..origin/develop`）：12 个上游提交未触及本 unit 涉及的 `packages/dsh-integration/` 代码、`nano-memory/SKILL.md` 或 `docs/specs/gateway/{agent-capabilities,global-agent}.md`（仅改动 `docs/specs/gateway/personal-agent.md`）。

2. **用户约束、需求覆盖与量化预算核实**：
   - 用户三项拍板与显式非目标（不加 `memoryAge`、不改 `MEMORY.md` 结构、不改审批策略、坚持零新工具）均被遵守；五端对齐矩阵符合 `docs/development/change-workflow.md` 精确平台名与允许取值；无 UI 变更（无需原型）、无一次性迁移（无需 `deployment-prompt.md`）；`./scripts/docs-check` 通过（254 sources, 75 routes）。
   - 已对本机封存仓 `~/.cache/nano-evals/runs/dolphin-morgan-s753-843e982/sealed/morgan/workspace/.nanoassistant/memory` 实测核验：
     - 现状断言属实：二级页面确为 43 篇（16 篇 `Entities`/`Knowledge` + 26 篇活跃 `Workstreams` + 1 篇 `Completed`），当前 `_index.md` 为 `18,980` 字符，`## Workstreams` 始于偏移 `6,461`，无超 30 行 frontmatter。
     - 磁盘 `_index.md` 新别名预算（`<= 6` 条、单条 `<= 32`、总长 `<= 80`）实测将 `_index.md` 从 `18,980` 字符降至 `11,669` 字符，有效且可复现。
     - **致命偏差确认（见 `R1-C2`）**：按 `design.md:85,94` 的 `MAX_COMPACT_PREVIEW_DESCRIPTION_LENGTH = 64` 精确模拟，43 篇仓紧凑视图实测均长 **104.7 字符/行**（非声称的 `~85`）、总长 **4,604 字符 > 4,000**；经 `boundMemoryIndexPreview(..., 4000)` 截断后仅覆盖 **36/43 篇**，丢弃 6 篇活跃 `Workstreams` 与全部 `Completed`，直接导致 `M1` `[reviewer]` 退出标准 3 不可达成。

3. **Agent Context 设计模式检查（`agent-context-review` design mode）**：
   - **消费链与 Prompt Cache**：`nano-document-memory`（`order: 600`）静态追加 `## Before acting from memory`，不引入逐轮变化时间/计数器，保持同窗 Prompt Cache 前缀稳定，对三类前台主角色生效、对 `work worker` 保持隔离；Dreaming 首轮 `<memory_index>` 由宿主按当前目录实时构建并受 `4,000` 码元硬限，继续排除 `knowledge/proactivity-signals.md`。
   - **模型可见冲突检查**：
     - 发现 PA 系统提示在 `order: 800/801`（禁外泄）与 `order: 805`（`personal-security.ts:610` 要求“For factual answers cite the original message with `source.url`...”）之间存在直接语义冲突（`R1-C1`）；
     - 发现 `document-memory.ts:192` 首段“直接应用已保存联系信息”未与末段 `## Before acting from memory` 同步补注无冲突前提（已记入 `R1-R1`）。
   - **随包内置 Skill 同步**：已核查 `packages/personal-assistant/assets/skills/nano-memory/SKILL.md`（纳入本 unit 同步范围）及 `packages/personal-assistant/assets/skills/nanoassistant-docs/references/skills-tools-memory.md:51-53`（无过时冲突陈述，无需修改 `nanoassistant-docs`）。
   - **实施后需观察的运行时输入与行为**：Stage 4 `agent-context-review` 须亲读真实出站请求与轨迹，核验（a）PA 完整 `system`（含 `order: 800 / 801 / 805` 一致性）与 `runtime-context`（`order: 600` + `601`）及 `single_thread` / `global_expert` / `work worker` 差异；（b）Dreaming 首轮 `<memory_index>` 实际载荷长度与 43 篇覆盖率；（c）DolphinBench A/B/C 三组真模型轨迹中的实际调用参数与站内回复。

4. **Delta-Spec 核查**：
   - 两个 canonical target 锚定正确（`docs/specs/gateway/agent-capabilities.md` 与 `docs/specs/gateway/global-agent.md`）。
   - **缺失既有 Scenario（见 `R1-W1`）**：`specs/gateway/agent-capabilities.md` 的 `MODIFIED Requirements` 丢弃了 canonical `角色化文档记忆可及时消费且不扩大权限` 下 3 个仍适用的既有 Scenario。
   - `specs/gateway/global-agent.md` 正确保留了全部 3 个既有 Scenario，但新增 Scenario 的 `WHEN` 子句仅列了消息链接（`?message_id=`），未与 `AND` 子句及 `spec.md:98` 对齐覆盖站内会话链接（`conversation_url`，`.../chat/<conversation_id>`，并入 `R1-C1` 一并修齐）。

5. **架构、职责与复用判断**：
   - 整体边界清晰合理：所有改动收口在 `@nano/dsh-integration` 与 `@nano/personal-assistant` 随包内置 Skill，零新增包、零新增工具、零 `product-contracts` 变更，符合 `AGENTS.md` 架构红线；`memory-index.ts` 复用 `collectCatalogMarkdown` / `parsePageCatalogMeta` / `boundMemoryIndexPreview` 从单一事实源投影磁盘全目录与 Dreaming 紧凑视图，避免重复实现遍历与 `proactivity-signals.md` 排除逻辑。
   - **职责落点修正**：Crewden 站内链接规则在 PA 侧的权威消费指引原本就由 `personal-security.ts`（`nano-personal-agent`, `order: 805`）承担，不应只在外围 `global-mode.ts` / `sources.ts` 叠补丁而放任 `personal-security.ts` 保留旧强指令；三处与 `nano-memory/SKILL.md` 保持同语义即可，不需引入运行时正则删链。

6. **审查安排与 Milestone 核查**：
   - `G1` 合并 `change-code-review` + `agent-context-review` 的分工与三层验证（Vitest 确定性单测 + 753 轮封存仓离线压测 + DolphinBench `--phase test` 真模型定向回归）针对性强、证据充分；`~/.cache/nano-evals/dolphinbench` 与 `~/.cache/nano-evals/runs/dolphin-morgan-s753-843e982/sealed/morgan/prepared.json` 验收前置已核实就位。但须先修正 `R1-C1`、`R1-C2`、`R1-W1` 后再进入实施（`R1-R2` 补充了 `run.py --phase test` 复用封存快照的目录约定，防实施期踩坑）。

### 历史问题闭环

首轮审查，无历史问题。

### Issues

#### `R1-C1` [CRITICAL] 遗漏 PA 关键提示落点 `personal-security.ts:610`（`order: 805`），与站内回链边界正面冲突且未覆盖 `conversation_url`

- **位置**：
  - `design.md`：`涉及范围`（L12）、`架构总览`（L45–49）、`关键决策 #2`（L67–70）、`Agent Context 影响分析`（L105、L113）、`Milestones` `M1` 范围（L178）
  - `specs/gateway/global-agent.md`：L22（新增 Scenario 的 `WHEN` 子句）
- **证据**：
  - 真实产品组装入口 `packages/dsh-integration/src/agent-config.ts:224,295-298` 确认，PA 根会话的系统提示按顺序包含 `nano-global-mode`（`order: 800`）、`nano-inbox-source`（`order: 801`）以及 `packages/dsh-integration/src/personal-security.ts:594-641` 注册的 **`nano-personal-agent`（`order: 805`）**。
  - `packages/dsh-integration/src/personal-security.ts:610` 当前无条件指示 PA：
    > `For factual answers cite the original message with source.url from read_messages or search_messages. If Inbox supplied only IDs, query the message with read_messages(message_id=...) for its link. When first reporting an external exchange or a new substantive outcome to the owner, include conversation_url (when owner_can_read=true) once so they can inspect details; do not repeat the same link across follow-up turns.`
  - 该段位于 `order: 805`（晚于 `order: 800/801`），正是 PA 在 DolphinBench（`product` 19/93、`search-only` 23/93）中主动把 `source.url` 写入外部 `create_doc` 的直接诱因；且 `conversation_url`（`.../chat/<conversation_id>`，见 `apps/im-server/src/personal-agent.ts:308` 与 `docs/specs/gateway/personal-agent.md:371-379`）同属 `spec.md:98` 禁止写入外部系统的“Crewden 站内会话或消息链接”。
  - `design.md` 全文未提及 `personal-security.ts` 及对应单测 `packages/dsh-integration/tests/personal-security.test.ts:515-531`；`specs/gateway/global-agent.md:22` 也仅写 `.../chat/<conversation_id>?message_id=<message_id>`，遗漏了无 `message_id` 参数的会话链接 `.../chat/<conversation_id>`。
  - 另核实 `agent-config.ts:203,286` 与 `global-mode.ts:132,222,498`：`single_thread_expert` 消费的是 `nano-communication`（而非 `nano-global-mode`）+ `nano-inbox-source`；且普通子 Agent 在 `registerChildGuidance`（`global-mode.ts:498`）会取 `inboxSourceInstructions.split('\n\nDelivery results')[0]!`。若未明确站内回链边界在 `sources.ts` 中置于 `Delivery results` 段内/之后，会无意把聊天链接规则带入无聊天工具的普通子 Agent。
- **未修后果**：
  - 按现方案实施后，PA 系统提示将在 `order: 800/801` 与 `order: 805` 之间形成直接自相矛盾，高概率导致 `B 组` 19 道外部文档外泄回归无法压至 `0/19`，且 `conversation_url` 仍可能外泄进外部系统工具。
- **修订要求**：
  1. 将 `packages/dsh-integration/src/personal-security.ts`（L610：将 `source.url` 与 `conversation_url` 引用明确限定在 Crewden 站内有权限对话，并显式禁止写入任何外部系统工具）与 `packages/dsh-integration/tests/personal-security.test.ts` 纳入 `design.md` 涉及范围、架构总览、关键决策 #2、Agent Context 影响分析及 `M1` 范围；
  2. 在 `design.md` 中修正三角色实际消费 section（`single_thread_expert` 消费 `nano-communication` + `nano-inbox-source`，PA 额外消费 `nano-personal-agent` `order: 805`），并明确 `policy/sources.ts` 的回链边界置于 `Delivery results` 段内/之后（不污染 `registerChildGuidance` 普通子 Agent 前缀）；
  3. 在 `specs/gateway/global-agent.md:22` 补齐站内会话链接（`.../chat/<conversation_id>` 与 `.../chat/<conversation_id>?message_id=<message_id>`），与 L24 及 `spec.md:98` 完整闭合。

#### `R1-C2` [CRITICAL] `MAX_COMPACT_PREVIEW_DESCRIPTION_LENGTH = 64` 实测总长 4,604 字（超 4,000 上限），导致 `M1` 退出标准在目标 43 篇封存仓上数学不可达成

- **位置**：
  - `design.md`：`架构总览`（L53、L58）、`关键决策 #3`（L73）、`接口与数据流`（L85、L94）、`Agent Context 影响分析`（L115）、`Milestones` `M1` `[reviewer]` 退出标准 3（L178）
- **证据**：
  - `design.md` 设定 `MAX_COMPACT_PREVIEW_DESCRIPTION_LENGTH = 64`，渲染 `- ${relPath} — ${truncateText(meta.description, 64)}`，并声称“单行均值降至 ~85 字，原 4,000 字预算即可完整容纳 43+ 篇文档（含全部 26 篇 `Workstreams` 与 `Completed`）（覆盖率 `23% → 100%`）”，将该全覆盖结果写入 `M1 [reviewer]` 硬退出标准。
  - 在目标 753 轮 43 篇封存仓（`~/.cache/nano-evals/runs/dolphin-morgan-s753-843e982/sealed/morgan/workspace/.nanoassistant/memory`）上按 `design.md` 精确算法运行复现：
    - `desc <= 64`：单行实测均长 **104.7 字符**（非 `~85`），完整紧凑视图总长 **4,604 字符 > 4,000**；
    - 经 `boundMemoryIndexPreview(..., 4000)`（扣除 154 字截断尾注）截断后仅保留 **36/43 篇（83.7%）**，截断丢弃了 **6 篇活跃 `Workstreams`**（`workstreams/scaffold-retention-cohort-evidence.md`、`workstreams/scaffold-september-offsite.md`、`workstreams/scaffold-series-b-deck.md`、`workstreams/scaffold-series-b-investors.md`、`workstreams/scaffold-series-b.md`、`workstreams/tokyo-october-2023.md`）以及全部 `Completed`（`workstreams/completed/stripe-billing-integration-2023-01-27.md`）。
  - 同仓实测对比（保留完整 `relPath`）：
    - `desc <= 56` → `4,264` 字符（仍超 `4,000`）
    - `desc <= 48` → `3,921` 字符（43/43 全覆盖，余量 79 字符）
    - `desc <= 44` → `3,748` 字符（43/43 全覆盖，余量 252 字符）
    - `desc <= 40` → `3,574` 字符（43/43 全覆盖，余量 426 字符）
- **未修后果**：
  - Worker 按 `design.md` 精确实现 `MAX_COMPACT_PREVIEW_DESCRIPTION_LENGTH = 64` 后，在 M1 自检和独立审查阶段必然无法通过 `M1 [reviewer]` 退出标准 3（“Dreaming 4,000 字首轮预注入完整覆盖全部活跃主题与工作流（含全部 26 篇 `Workstreams`）”），造成实施返工或偏离批准设计。
- **修订要求**：
  - 调整紧凑预注入预算常量或排版格式（例如将 `MAX_COMPACT_PREVIEW_DESCRIPTION_LENGTH` 收紧至 `40`–`44` 字符，或采用经实测更紧凑的格式），确保在维持 `DREAMING_INDEX_PREVIEW_LIMIT = 4000` 不变的前提下，目标 43 篇封存仓实测总长严格 `<= 4,000` 且留有合理增长余量，并更正 `design.md` 中的单行均值与测算说明。

#### `R1-W1` [WARNING] `specs/gateway/agent-capabilities.md` 的 `MODIFIED Requirements` 丢弃了 canonical spec 中 3 个仍适用的既有 Scenario

- **位置**：
  - `docs/changes/feat-922-memory-live-priority-link-boundary-and-index-budget/specs/gateway/agent-capabilities.md`（L5–L15），对照 `docs/specs/gateway/agent-capabilities.md:1030-1055`
- **证据**：
  - Canonical `docs/specs/gateway/agent-capabilities.md` 中 `### Requirement: 角色化文档记忆可及时消费且不扩大权限` 下原有 4 个 Scenario：
    1. `#### Scenario: PA 与独立专家`（L1032–1037）
    2. `#### Scenario: 关键记忆按上下文窗口加载`（L1039–1043）
    3. `#### Scenario: 主 Agent 加载超长首页`（L1045–1048）
    4. `#### Scenario: 记忆仓与维护态归入 Agent 私有 Home，零污染代码仓且共仓隔离`（L1050–1054）
  - 本 unit 的 delta-spec 使用 `## MODIFIED Requirements` 修改该 Requirement，但仅包含了第 1 个 Scenario，遗漏了后 3 个仍完全适用的既有 Scenario。
- **未修后果**：
  - 按 `MODIFIED Requirements` 整段替换归并规则，收尾归并时将意外删失这 3 条既有长期行为契约，造成 canonical spec 回归。
- **修订要求**：
  - 在 `specs/gateway/agent-capabilities.md` 的 `### Requirement: 角色化文档记忆可及时消费且不扩大权限` 下完整补回并保留上述 3 个既有 Scenario。

### Recommendations

- **`R1-R1`（`document-memory.ts:192` 首段措辞协同）**：`document-memory.ts:192` 当前写有 `apply saved preferences, standing stances, decisions, and contact details directly without re-asking for confirmation...`，建议在末尾新增独立动作段 `## Before acting from memory` 的同时，将首段同步补注无冲突前提（与 delta-spec `specs/gateway/agent-capabilities.md:12` 的“且无冲突实时状态时”一致），消除首段与末段在联系人等易变信息上的语义张力。
- **`R1-R2`（`Runbook for Reviewer` 补充 DolphinBench `--phase test` 封存目录复用方式）**：核实 `evals/dolphinbench/run.py:537-545,721` 要求 `--output` 目录下具备 `sealed/morgan/{prepared.json,freeze-receipt.json,prepared-chat.sqlite,workspace/}` 且同一 `--output` 自动跳过已完成题。建议在 Runbook 中明确：对 A 组 3 次独立运行与 B/C 组分别使用独立 `--output` 目录并将 `~/.cache/nano-evals/runs/dolphin-morgan-s753-843e982/sealed/morgan` 符号链接入各自 `sealed/morgan`，既免重新摄入又不污染基线运行目录。
- **`R1-R3`（`memory-index.ts` 别名清洗与冗余描述精简）**：`parsePageCatalogMeta` 当前对 `aliases` 仅做 `unquote`，未调用 `normalizeInlineText` 或清洗 `|`，建议一并规范化空白并转义/替换 `|` 以防破坏 `_index.md` 的 `|` 分栏格式；另 `design.md:89`“首条即超限时截断至 `MAX_CATALOG_ALIASES_LENGTH`”因单条已先截断至 `32 <= 80` 实际不可达，可精简表述。


### Author Resolutions

- **`R1-C1` (`accepted`)**：已核实 `packages/dsh-integration/src/personal-security.ts:610`（`nano-personal-agent`, `order: 805`）、`agent-config.ts:203,224,286,295` 与 `global-mode.ts:498`。已将 `personal-security.ts` 与 `tests/personal-security.test.ts` 完整纳入 `design.md`（涉及范围、架构总览、关键决策 #2、Agent Context 影响分析、Runbook 与 M1 范围），修正三角色消费 section 说明并明确 `policy/sources.ts` 回链边界置于 `Delivery results` 段内/之后（不污染普通子 Agent 前缀）；同步在 `specs/gateway/global-agent.md` 补齐站内会话链接（`.../chat/<conversation_id>` 与 `.../chat/<conversation_id>?message_id=<message_id>`）。
- **`R1-C2` (`accepted`)**：已采纳实测预算，将 `MAX_COMPACT_PREVIEW_DESCRIPTION_LENGTH` 从 `64` 收紧至 `44`（43 篇封存仓实测 `3,748 <= 4,000` 字，43/43 全覆盖且保留 252 字符增长余量），并更正 `design.md` 中相关单行均值与测算说明。
- **`R1-W1` (`accepted`)**：已在 `specs/gateway/agent-capabilities.md` 的 `### Requirement: 角色化文档记忆可及时消费且不扩大权限` 下完整补回 3 个既有仍适用 Scenario（`关键记忆按上下文窗口加载`、`主 Agent 加载超长首页`、`记忆仓与维护态归入 Agent 私有 Home，零污染代码仓且共仓隔离`）。
- **`R1-R1` (`accepted`)**：已将 `document-memory.ts:192` 首段补注“无冲突实时状态”前提纳入 `design.md` 涉及范围、架构总览与 Agent Context 影响分析。
- **`R1-R2` (`accepted`)**：已在 `design.md` `Runbook for Reviewer` 中补全独立 `--output` 目录与符号链接复用基线 `{sealed/morgan, ingestion/morgan}` 的操作约定。
- **`R1-R3` (`accepted`)**：已在 `design.md` `接口与数据流` 中明确 `parsePageCatalogMeta` 对 `aliases` 执行 `normalizeInlineText` 与 `|` 清洗，并移除不可达的首条超 80 字截断说明。


## Round 2

- **reviewer**: Independent Gate 2 Design Reviewer (`change-design-reviewer` + `agent-context-review` design mode, subagent `847d716d-5604-41c4-a569-4d18777ff4bd`)
- **target**: `docs/changes/feat-922-memory-live-priority-link-boundary-and-index-budget/` (`spec.md` v1, updated `design.md`, updated `specs/gateway/agent-capabilities.md`, updated `specs/gateway/global-agent.md`) on branch `docs/feat-922-memory-live-priority-link-boundary-and-index-budget` (`d1f76b92a` + working-tree design revisions)
- **review_mode**: `delta`
- **mode_reason**: 本轮改动为响应 Round 1 的有界设计修正（补入 `personal-security.ts` 落点与三角色 section 映射、调整 `MAX_COMPACT_PREVIEW_DESCRIPTION_LENGTH` 为 `44`、补全两份 delta-spec 及 `Runbook` 细节），未改变需求目标、核心架构边界或 Milestone 拆分；因此采用 `delta` 模式重点核实全部变更、波及范围与历史问题闭环，未改动部分沿用 Round 1 证据。
- **started_at**: `2026-12-10T15:50:40+09:00`
- **completed_at**: `2026-12-10T15:51:30+09:00`
- **duration**: `50s`

### Verdict

**Approved** — `0 CRITICAL / 0 WARNING`

### Coverage 与证据

- **本轮变更与波及范围复核**：
  1. **PA / 三角色站内回链与普通子 Agent 隔离（`design.md` L12–14, L20, L47–51, L69–72, L106–111, L118–119, L169, L184；`specs/gateway/global-agent.md` L22–24）**：已核对 `packages/dsh-integration/src/personal-security.ts`（`nano-personal-agent`, `order: 805`）与 `tests/personal-security.test.ts` 已完整并入方案、Agent Context 影响分析、Runbook 与 M1 退出标准；三角色 section 映射（PA `600/800/801/805`、`global_expert` `600/800/801`、`single_thread_expert` `600/nano-communication 800/801`）与 `policy/sources.ts` 置于 `\n\nDelivery results` 之后不污染 `registerChildGuidance` 的约束已对齐真实代码；`specs/gateway/global-agent.md:22` 已补齐 `.../chat/<conversation_id>` 与 `.../chat/<conversation_id>?message_id=<message_id>`，与 `AND` 子句及 `spec.md:98` 完整闭合。
  2. **Dreaming 紧凑目录预算与别名清洗（`design.md` L54–55, L60, L75–76, L87–91, L96, L121, L170, L184）**：`MAX_COMPACT_PREVIEW_DESCRIPTION_LENGTH` 已调整为 `44`，与 Round 1 在目标 43 篇封存仓上的实测结果一致（总长 `3,748 <= 4,000` 字符、43/43 全覆盖、余量 252 字符），M1 `[reviewer]` 退出标准 3 现已可达成；`parsePageCatalogMeta` 已补入 `normalizeInlineText` 与 `|` 清洗，并移除了不可达的首条超 80 字截断说明。
  3. **Canonical Scenario 完整性与文档校验（`specs/gateway/agent-capabilities.md` L17–32）**：逐条比对 `docs/specs/gateway/agent-capabilities.md:1039-1054`，3 个既有仍适用 Scenario（`关键记忆按上下文窗口加载`、`主 Agent 加载超长首页`、`记忆仓与维护态归入 Agent 私有 Home，零污染代码仓且共仓隔离`）已逐字完整补回；执行 `./scripts/docs-check` 通过（`254 maintained Markdown sources, 75 required routes`）。
  4. **首段措辞协同与 Runbook 可执行性（`design.md` L11, L48, L118–119, L171）**：`document-memory.ts:192` 首段无冲突前提已纳入变更范围；`Runbook for Reviewer` 已明确为 A 组 3 次独立运行与 B/C 组建立独立 `--output` 并通过符号链接复用基线封存目录（核实 `evals/dolphinbench/run.py:539-546` 在 `prepared.json` 存在时跳过摄入，不写入基线目录）。
- **未受影响项（`retained_from: Round 1`）**：
  - `spec.md` 原始需求、澄清记录、验收标准与非目标（未改动，保留 Round 1 核查结论）；
  - 五端对齐矩阵、无原型与无一次性迁移判断、架构边界（零新工具 / 零协议变更 / `proactivity-signals.md` 隔离 / Prompt Cache 静态前缀）、`nanoassistant-docs` 无需改动判断、以及 `G1` 审查编组安排（均未受本轮局部修正影响，保留 Round 1 证据）。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核实证据 | 状态 |
|---|---|---|---|
| `R1-C1` | `accepted`：纳入 `personal-security.ts`（`order: 805`）与 `personal-security.test.ts`，修正三角色 section 映射与 `Delivery results` 落位，补全 `global-agent.md` 会话链接 | `design.md` L12–14, L20, L47–51, L69–72, L106–111, L118–119, L169, L184；`specs/gateway/global-agent.md` L22–24 完整闭合，无 `order: 800/801/805` 冲突 | `closed` |
| `R1-C2` | `accepted`：将 `MAX_COMPACT_PREVIEW_DESCRIPTION_LENGTH` 收紧至 `44` 并更正测算 | `design.md` L55, L60, L75–76, L87, L96, L121, L170；43 篇封存仓实测 `3,748 <= 4,000` 字符（43/43 全覆盖），M1 退出标准 3 闭合 | `closed` |
| `R1-W1` | `accepted`：补回 3 个既有仍适用 Scenario | `specs/gateway/agent-capabilities.md` L17–32 与 canonical `docs/specs/gateway/agent-capabilities.md:1039-1054` 逐字一致，`./scripts/docs-check` 通过 | `closed` |
| `R1-R1` | `accepted`：`document-memory.ts:192` 首段同步补注无冲突前提 | `design.md` L11, L48, L118–119 已同步 | `closed` |
| `R1-R2` | `accepted`：Runbook 补全独立 `--output` 与符号链接复用基线封存目录 | `design.md` L171 已补全，与 `evals/dolphinbench/run.py:537-546` 一致 | `closed` |
| `R1-R3` | `accepted`：`aliases` 增加 `normalizeInlineText` 与 `|` 清洗，删除不可达截断说明 | `design.md` L54, L89–91 已更新 | `closed` |

### Issues

无。

### Recommendations

无。
