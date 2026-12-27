# Design Review — `feat-1020-unified-ecosystem-and-agent-skills`

## Round 1

### Metadata

- **reviewer_target**: `docs/changes/feat-1020-unified-ecosystem-and-agent-skills/{spec.md,design.md,specs/gateway/agent-capabilities.md,M1-unified-ecosystem-skills/.gitkeep}`（对照 `HEAD` `e1eeb4ff8`）
- **reviewer**: Independent Gate 2 Design Reviewer（`change-design-reviewer` + `agent-context-review` 设计模式）
- **review_mode**: `full`
- **mode_reason**: Round 1 首次全量独立设计审查
- **started_at**: `2026-12-19T03:13:25+09:00`
- **completed_at**: `2026-12-19T03:19:30+09:00`
- **duration**: `6m 05s`

### Verdict

**Issues Found** — `4 CRITICAL / 5 WARNING`

### Coverage 与证据

- **现状断言与产品组装入口核实**：已逐一对照 `HEAD` `e1eeb4ff8` 的真实生产组装代码核验：
  - `packages/product-contracts/src/{index.ts,capabilities.ts,runtime-control-rpc.ts}`
  - `packages/personal-assistant/src/{builtin-skills.ts,history.ts}` 及 `packages/personal-assistant/assets/{skills,personal-skills}/`（含 `nano-pa-ecosystem/{SKILL.md,references/*.md}`、`nano-agent-creation/SKILL.md`、`nanoassistant-docs/references/skills-tools-memory.md`、`skill-creator/SKILL.md`）
  - `apps/node/src/{configuration.ts,capabilities.ts,capability-requests.ts,main.ts}`
  - `apps/im-server/src/{agent-settings.ts,personal-agent-management.ts}`
  - `packages/dsh-integration/src/{capabilities.ts,agent-config.ts,resident-catalog.ts,child-role.ts,context-order.ts,global-mode.ts,index.ts}`、`packages/dsh-integration/src/knowledge/{document-memory.ts,files.ts}`、`packages/dsh-integration/src/credentials/{cli-runner.ts,guard.ts,tools.ts}`、`packages/dsh-integration/src/local-workers/manager.ts`
  - `packages/cli-runtime/src/drivers/cli-skills.ts`、`packages/cli-runtime/src/runtime/{catalog-inspector.ts,prompt-builder.ts,cli-main-runtime.ts}`、`packages/cli-runtime/src/credentials/target-binding.ts`
  - `scripts/{docs_check.py,check_platform_parity.py,ci_change_scope.py}`、`tests/contract/test_client_contract_parity.py`、`docs/specs/gateway/agent-capabilities.md`
- **设计决定与用户约束核对**：
  - 用户四项核心决定（Global 与 PA 统一单一生态入口、三层落点隔离、`nano-agent-creation` 移回 PA 专属、`conversation-skill-distiller` 仅对 Global 隐藏且 `skill-creator` 不变）总体方向与架构选型合理，复用 `syncBuiltinSkills()`、`Configuration.removeAgent()`、`external_credential`/`dynamic_mcp` 与现有 `source_group: 'workspace'` 三值协议避免了无谓跨端协议破坏。
  - 但在具体落地接口、升级兼容、Claude `--add-dir` 物理隔离、外部 CLI 主引擎预建目录与跨进程路径传递上发现 4 项阻断性缺陷与 5 项需收口问题（见下方 Issues）。
- **Agent Context Engineering（设计模式）**：
  - 正向亮点：移出 27 个随包 `lark-*` 后普通 Global 初始 `<available_skills>` 显著减负；`nano-agent-paths` 仅在根主 Agent 注入两行静态绝对路径，不影响 KV Cache 前缀稳定。
  - 发现的 Context 缺陷：
    1. `conversation-skill-distiller` 若留在 `builtin-skills/shared/`，会被 Claude `--add-dir` 物理暴露给 Global Claude 主 Agent 与后台 Worker（`R1-C3`）；
    2. 存量 PA 禁用 `nano-pa-ecosystem` 时，Claude `--add-dir` 的 `Disabled Skills` 未映射至 `nano-ecosystem`（`R1-C2`）；
    3. `nano-agent-paths` 漏掉 `!isWorkWorker` 门控与新建预览临时 `agentHome` 隔离，会向 Dreaming 等后台维护 Worker 或新建预览泄露无效路径（`R1-C4`）；
    4. `nano-ecosystem/SKILL.md` 及现有 6 家 `references/*.md` 仍带「PA 专属 / 主人 / PA 收到续办唤醒」口径，暴露给普通 Global Agent 时与角色边界冲突（`R1-W1`）；
    5. `buildCliSkillContext()` 若移除 `lark-*` 降权，按需安装 27 个 `lark-*` 到 `<agentHome>/skills/` 后会按字母序挤占 8 KiB 预算并截断核心 `nano-*` 内置技能（`R1-W2`）。
- **架构职责、依赖方向与复用判断**：
  - 跨包依赖方向符合 `AGENTS.md` 红线（PA/IM/Channels 不 import DSH，`SkillRoot` 经 `@nano/product-contracts` 共享）。
  - 职责纠偏：
    - `<agentHome>/skills/` 预建属于持久化 Agent 的节点级生命周期职责，不应仅放在 DSH 运行时插件 `packages/dsh-integration/src/capabilities.ts` 中（会导致外部 CLI 主引擎遗漏）；应下沉到 `apps/node/src/configuration.ts`（与既有 `mkdir(agent.workspace_root)` 对称）并由运行时按需兜底（`R1-C4`）。
    - `conversation-skill-distiller` 的模式隔离应复用 `builtin-skills/` 既有物理分区模式（类似 `personal/`、`computer/` 独立子目录），而非在 5 个发现入口重复堆叠条件过滤却仍被 Claude `--add-dir` 绕过（`R1-C3`）。
    - `<ownerRoot>/tools` 路径应由 `NodeConfiguration.runtime()` 显式写入契约字段（`AgentConfiguration` + `runtime-control-rpc.ts`），而不是让 `dsh-integration`/`cli-runtime` 从 `agentHome` 反向猜测父目录（`R1-C4`）。
- **五端对齐矩阵、审查安排、录屏与一次性迁移核对**：
  - `## 五端对齐矩阵` 的 5 个精确平台名与 `处置方式` 符合 `scripts/docs_check.py` / `scripts/check_platform_parity.py` 机械校验；但搬迁 `nano-agent-creation/SKILL.md` 会命中 `scripts/ci_change_scope.py:265` 的 `JOURNEYS["creation"]` 并触发 `check_platform_parity.py` 的 `creation/Web` 与 `creation/iOS` 校验，方案与 M1 尚未覆盖该联动（`R1-W3`）。
  - **关键旅程录屏**：标注“不录”与无前端页面/交互改动相称（不构成问题）。
  - **一次性部署迁移**：声明“无”本身合理，但前提是妥善解决存量 PA 携程 `external_credential` CLI 路径绑定失效与 `nano-pa-ecosystem` 禁用名单在设置页的兼容（`R1-C2`）。
  - **本次审查安排**：已选 `change-code-review` + `agent-context-review` 并要求真 DSH wire 抓包与本地 `127.0.0.1:4000` 真实模型证据，但真实模型与跨组件旅程验证范围仅覆盖“单轮飞书只读探测”，尚未闭合跨组件用户旅程（`product-journey-review` / 设置页投影 / 安装落位 / Worker 继承 / Agent B 隔离 / 删 Agent 清理 / 日常零触发对照）（`R1-W5`）。
- **Delta-Spec 与 Milestone 核对**：
  - `specs/gateway/agent-capabilities.md` 存在 `MODIFIED Requirements` 标题锚点不匹配以及无意删减保留 Scenario 的阻断问题（`R1-C1`）。
  - `M1-unified-ecosystem-skills` 退出标准拆分清晰，但需随上述问题补充 `apps/im-server`、`scripts/ci_change_scope.py`、`tests/contract/test_client_contract_parity.py`、携程存量凭据兼容及完整旅程验收项。

### 历史问题闭环

Round 1，无历史问题。

### Issues

#### `R1-C1` [CRITICAL] — Delta-spec `MODIFIED Requirements` 锚点标题不匹配，且无意删除了仍适用的规范条款与 Scenario

- **具体位置**：
  - `docs/changes/feat-1020-unified-ecosystem-and-agent-skills/specs/gateway/agent-capabilities.md:100-144`（对照 `docs/specs/gateway/agent-capabilities.md:406-438`）
  - `docs/changes/feat-1020-unified-ecosystem-and-agent-skills/specs/gateway/agent-capabilities.md:145-169`（对照 `docs/specs/gateway/agent-capabilities.md:1348-1380`）
- **证据**：
  1. 规范原文 `docs/specs/gateway/agent-capabilities.md:406` 的标题为 `### Requirement: PA Agent 从有序的工作区与用户级兼容根发现 Skill`；而 delta-spec 第 100 行在 `## MODIFIED Requirements` 下直接改写了标题为 `### Requirement: PA Agent 从有序的工作区、Agent 私有目录与用户级兼容根发现 Skill`，未能精确锚定 canonical Requirement 标题（也未使用 `REMOVED` + `ADDED` 或显式改名语法）。
  2. 规范原文 `docs/specs/gateway/agent-capabilities.md:1348-1361` 的 `### Requirement: Global 的一级执行者获得独立工作能力，二级沿用原生子 agent` 包含：
     - 导语段（第 1350 行）：“以下原生工具及子角色装配规则适用于 DSH 框架。外部 worker 使用本机 CLI 的账号、默认模型和原生 helper，消费委派内容与角色指引，只通过原 Global 对外沟通。”
     - `#### Scenario: 主会话工具选择不缩减完整事项执行能力`（第 1352–1356 行，保证一级以 DSH 默认工作能力为基础执行、不因主会话未勾选普通工作工具而失去原生 fork/子 agent/内部通信，且不反向开启主会话未选工具）
     - `#### Scenario: 二级无额外产品身份`（第 1358–1361 行）
     但 delta-spec 第 145–152 行丢弃了该导语段，并将前两个 Scenario 合并重写为 `#### Scenario: 一级与二级的职责边界`，直接遗失了 `主会话工具选择不缩减完整事项执行能力` 这一仍完全适用的核心保证。
- **未修后果**：归并 delta-spec 时无法精确匹配 canonical anchor，或把仍在生效的外部 Worker 导语与一级独立工作能力保证静默删掉。
- **修订方向**：
  1. 第 100 行保持与 canonical 一致的标题 `### Requirement: PA Agent 从有序的工作区与用户级兼容根发现 Skill`（或在 `REMOVED`/`ADDED` 中显式替换）；
  2. 第 145–169 行原样保留 canonical 第 1350 行导语段及 `主会话工具选择不缩减完整事项执行能力`、`二级无额外产品身份` 两个原有 Scenario，只修改实际发生变化的 `DSH 与外部 CLI Worker 产品能力完全对称且主 Agent 专属工具统一硬隔离` Scenario。

#### `R1-C2` [CRITICAL] — `nano-pa-ecosystem` 改名迁区会破坏存量 PA 已保存的携程 `external_credential` CLI 绑定，且设置页与 Claude `--add-dir` 存在旧禁用名单漏口

- **具体位置**：
  - `docs/changes/feat-1020-unified-ecosystem-and-agent-skills/design.md:83-86,135-145`
  - 对照现行代码：`packages/personal-assistant/assets/personal-skills/nano-pa-ecosystem/references/ctrip.md:44-50`、`packages/cli-runtime/src/credentials/target-binding.ts:158-182`、`apps/im-server/src/agent-settings.ts:131-137`、`packages/cli-runtime/src/drivers/cli-skills.ts:141-176`
- **证据**：
  1. **存量携程 `external_credential` CLI 绑定升级后硬失败**：现行 `references/ctrip.md:47` 将受保护卡片的不可变 `target_binding` 绑定为 `command: "node"`, `args_prefix: ["<ownerRoot>/builtin-skills/personal/nano-pa-ecosystem/scripts/ctrip-query.mjs"]`。升级后 `syncBuiltinSkills()` 会将脚本迁至 `builtin-skills/root/nano-ecosystem/scripts/ctrip-query.mjs` 并删除 `personal/nano-pa-ecosystem/`。`assertCliInvocationMatchesBinding()`（`target-binding.ts:171-175`）对 `args_prefix[0]` 做严格字符串相等校验；但 `external_credential(action="status", consumer_id="ctrip-wendao")` 仍返回 `configured: true`，导致存量 PA 按新版 `ctrip.md` 调用 `run_cli` 时必然报 `CLI argument[0] does not match bound args_prefix`，既无法复用旧路径（文件已删）也无法自动触发重绑。
  2. **IM 设置页旧禁用名单状态错乱且无法重新开启**：`design.md` 仅在 DSH / CLI 运行时检查旧名 `nano-pa-ecosystem`，漏掉了 `apps/im-server/src/agent-settings.ts:131-137`（`configurationDisplay`）。若存量 PA 的 `profile.skills_json` 含 `"nano-pa-ecosystem"`，Node 上报的目录名已是 `"nano-ecosystem"`，导致设置页同时显示 `nano-ecosystem` 为 `enabled: true`（与运行态禁用矛盾）与一条无描述/无分组的幽灵项 `nano-pa-ecosystem`（`enabled: false`）；用户即便在设置页开关 `nano-ecosystem`，也不会清掉 `skills_json` 中的旧名 `"nano-pa-ecosystem"`，导致该 PA 无法通过正常开关重新开启 `nano-ecosystem`。
  3. **Claude `--add-dir` 绕过旧名禁用**：`packages/cli-runtime/src/drivers/cli-skills.ts:141-149` 对 Claude 主引擎（`includeRootOnly: true`）会把 `builtin-skills/root` 传入 `--add-dir`，Claude 会从磁盘原生发现 `nano-ecosystem/SKILL.md`；但第 166–170 行生成 `Disabled Skills` 提示时直接输出原始 `config.skillSelection.names`（仅含 `nano-pa-ecosystem`），未展开映射为 `nano-ecosystem`，导致 Claude 主引擎无法识别禁用约束。
- **未修后果**：已配置携程凭据的存量 PA 升级后调用携程报错且无恢复路径；曾禁用 `nano-pa-ecosystem` 的存量 PA 在设置页出现假开启/幽灵项且无法正常恢复开启，Claude 主引擎则会直接绕过旧禁用选择。
- **修订方向**：
  1. 明确存量 `ctrip-wendao` CLI 绑定的兼容或恢复策略（例如：在宿主 `HostCredentialVault` / CLI 绑定校验中仅对受信任的受管内置脚本迁移对 `.../builtin-skills/personal/nano-pa-ecosystem/scripts/ctrip-query.mjs` → `.../builtin-skills/root/nano-ecosystem/scripts/ctrip-query.mjs` 做精确等价映射或只读迁移，**或**在 `references/ctrip.md` 与 `external_credential` 中明确检测旧绑定失效并引导用户经受保护卡片重新确认绑定，推荐前者零打扰且不弱化任意脚本安全边界）；
  2. 在 `apps/im-server/src/agent-settings.ts`（以及保存规范化入口，如 `apps/im-server/src/control.ts` 或 `packages/product-contracts/src/configuration.ts`）统一处理旧名 `nano-pa-ecosystem` → `nano-ecosystem` 的展示与保存归一化，消除幽灵项与无法重开陷阱；
  3. 在 `packages/cli-runtime/src/drivers/cli-skills.ts` 的 `disabledSection` 中同步将旧名 `nano-pa-ecosystem` 展开包含 `nano-ecosystem`。

#### `R1-C3` [CRITICAL] — `conversation-skill-distiller` 留在 `builtin-skills/shared/` 会通过 Claude `--add-dir` 物理泄漏给 Global 主 Agent 与后台 Worker

- **具体位置**：
  - `docs/changes/feat-1020-unified-ecosystem-and-agent-skills/design.md:57,103-105,136-145`
  - 对照现行代码：`packages/cli-runtime/src/drivers/cli-skills.ts:141-149`、`packages/personal-assistant/src/builtin-skills.ts:34-36`、`docs/specs/gateway/agent-capabilities.md:48`
- **证据**：
  - 方案将 `conversation-skill-distiller` 继续放在 `builtin-skills/shared/`，仅靠 `isCatalogSkillVisible`、`allowed`、`projectCapabilities`、`isSkillAllowed`、`CliCatalogInspector` 做软过滤。
  - 但在 `packages/cli-runtime/src/drivers/cli-skills.ts:141-149`，凡运行 Claude 主引擎或派出 Claude 后台 Worker，`buildCliSkillContext()` 会把 `builtin-skills/shared/` 直接作为 `--add-dir` 挂载给 Claude CLI。Claude CLI 会直接扫描 `--add-dir` 下的全部 `*/SKILL.md`，完全绕过 `isSkillAllowed` 的目录过滤，使 Global Claude 主 Agent 与所有 Global Claude Worker 依然发现并加载 `conversation-skill-distiller`。
  - 这正是本仓为 `nano-computer-use` 建立独立托管分区 `builtin-skills/computer/` 的根本原因（见 `builtin-skills.ts:34-36` 与 `docs/specs/gateway/agent-capabilities.md:48`）。
- **未修后果**：直接违反 `spec.md` 场景 4 与验收标准“Global 根 Agent、PA 根会话及 Global 派出的后台 Worker 的初始可用技能与设置能力列表中均不出现历史对话蒸馏 Skill”（所有 Claude 主引擎与 Claude Worker 均会漏出）。
- **修订方向**：
  - 在 `packages/personal-assistant/src/builtin-skills.ts` 中为仅遗留单线程可见的内置 Skill 建立独立托管分区（如 `SINGLE_THREAD_ONLY_BUILTIN_SKILLS = new Set(['conversation-skill-distiller'])` → `builtin-skills/legacy/` 或 `single-thread/`），在 `apps/node/src/configuration.ts::sharedSkillRoots()` 中**仅当 `mode === 'single_thread'` 时挂载该目录**；同时保留 `capabilities.ts` / `cli-skills.ts` / `catalog-inspector.ts` 的模式防御过滤以兼容直接指向 `assets/skills/` 的单测。同步更新 `design.md` 架构图与 `specs/gateway/agent-capabilities.md` 分区描述。

#### `R1-C4` [CRITICAL] — `<agentHome>/skills/` 预建与 `nano-agent-paths` 静态路径注入在外部 CLI 主引擎、跨进程路径契约与 `isWorkWorker`/预览隔离上存在断链

- **具体位置**：
  - `docs/changes/feat-1020-unified-ecosystem-and-agent-skills/design.md:96,98-101,111-125,139`
  - 对照现行代码：`packages/product-contracts/src/{index.ts:17-49,runtime-control-rpc.ts:29-39}`、`packages/dsh-integration/src/{capabilities.ts:263-341,agent-config.ts:320-373,index.ts:824-829}`、`packages/cli-runtime/src/runtime/{cli-main-runtime.ts:1957-1998,prompt-builder.ts:10-67,catalog-inspector.ts:259-279}`、`apps/node/src/{configuration.ts:148-158,1085-1088,main.ts:85}`
- **证据**：
  1. **外部 CLI 主引擎从未执行 `dsh-integration/capabilities.ts`，导致首次启动漏建 `<agentHome>/skills/`**：`design.md:139` 仅在 `packages/dsh-integration/src/capabilities.ts` 中幂等 `mkdir(<agentHome>/skills)`。当主 Agent 使用 `claude` / `codex` / `antigravity` / 自定义 ACP（`mainRuntime !== 'dsh'`）时，运行路径是 `CliMainRuntime` → `buildCliMainSystemPrompt()` → `buildCliSkillContext()`，完全不经过 DSH；而 `cli-skills.ts:145` 遇到 `!existsSync(root.path)` 会直接跳过 Claude `--add-dir`，导致外部 CLI Claude 主 Agent 首会话无法挂载 `<agentHome>/skills/`，当轮安装飞书/抖音 Skill 后无法被 Claude 原生目录挂载感知。
  2. **`<ownerRoot>/tools` 缺少跨包/跨进程契约字段**：`AgentConfiguration`（`packages/product-contracts/src/index.ts:17-49`）、`agentConfig` Zod schema（`runtime-control-rpc.ts:29-39`）与 `BuildCliMainPromptInput`（`prompt-builder.ts:10-17`）均无 `sharedToolsRoot`（或 `toolsRoot`）字段。若试图在运行时从 `agentHome` 反推 `dirname(dirname(agentHome))`，在新建预览（`dsh-integration/src/index.ts:824` 使用 `mkdtemp(tmpdir(), 'nano-preview-home-')`）、CLI 预览回退（`catalog-inspector.ts:269` 回退 `join(workspace, '.nanoassistant')`）及单测中都会拼出错误路径（如 `/tools`）；且 `apps/node/src/main.ts:85` 仅在 `gateway.environment.NANO_OWNER_CONFIG_ROOT` 显式配置时才透传该环境变量给 DSH 子进程。
  3. **`nano-agent-paths` 门控条件 `!internal && config.agentHome` 漏防 `isWorkWorker` 与新建预览**：在 `agent-config.ts:320-334`，Dreaming 等后台维护 Worker 的 `isWorkWorker === true` 而 `internal === false`，若不叠加 `!isWorkWorker` 会把根路径提示注入后台维护 Worker；同时 `dsh-integration/src/index.ts:824-829` 在新建 Agent 预览时会给 `config.agentHome` 填入临时目录 `/tmp/nano-preview-home-*`，若不识别非持久化预览（如无 `source === 'agent'` 的 `skillRoots` 时不注入），会把随机临时目录泄露到 Prompt Preview。
- **未修后果**：外部 CLI（尤其 Claude）主 Agent 首次接入生态时 `--add-dir` 缺失 `<agentHome>/skills/`；隔离 E2E、单测与预览中 `<ownerRoot>/tools` 路径不可靠或退回污染真实 `~/.nanoassistant/tools`；后台维护 Worker 与新建预览被注入错误路径上下文。
- **修订方向**：
  1. 在 `AgentConfiguration`（`packages/product-contracts/src/index.ts`）与 `agentConfig` schema（`packages/product-contracts/src/runtime-control-rpc.ts`）中显式新增可选字段 `sharedToolsRoot?: string`，由 `NodeConfiguration.runtime()` 统一填入 `this.sharedToolsRoot()`；`dsh-integration/src/agent-config.ts` 与 `cli-runtime/src/runtime/prompt-builder.ts` 均只消费 `config.skillRoots` 中的 `source === 'agent'` 路径与 `config.sharedToolsRoot`（不再猜测父目录）；
  2. `<agentHome>/skills/` 预建下沉至 `apps/node/src/configuration.ts`（`NodeConfiguration.read()` 与 `write()` 中对已持久化非删除 Agent 幂等创建，与 `mkdir(agent.workspace_root)` 对称），并在 `CliMainRuntime`（`cli-main-runtime.ts:1958` 邻近 `mkdirSync(cwd)`）及 `dsh-integration/capabilities.ts`（仅当 `!process.env.NANO_CONFIGURATION_INSPECTION_ID` 且存在 `source === 'agent'` 根时，用同步 `mkdirSync` 或明确声明 `async apply`）兜底；
  3. `agent-config.ts` 注入 `nano-agent-paths` 的条件收紧为 `!internal && !isWorkWorker && Boolean(agentSkillsRoot) && Boolean(config.sharedToolsRoot)`，确保对所有后台 Worker（含 Dreaming）与无 `source === 'agent'` 根的新建预览完全不注入。

---

#### `R1-W1` [WARNING] — `nano-ecosystem` 在遗留 `single_thread` 模式下的可见性与 `default_on` 未收口，且既有生态指引文档仍带 PA 专属口径

- **具体位置**：
  - `docs/changes/feat-1020-unified-ecosystem-and-agent-skills/design.md:127,135`
  - 对照现行代码：`apps/node/src/configuration.ts:293-303`、`apps/node/src/capabilities.ts:6-12,128-136`、`packages/personal-assistant/assets/personal-skills/nano-pa-ecosystem/{SKILL.md,references/*.md}`
- **证据**：
  1. `design.md:127` 写“ `nano-ecosystem` 为 `true`（或 `!agent || agent.mode === 'global'`，在 `root/` 分区默认开启）”，留下未收口的“或”分支。在 `apps/node/src/configuration.ts:298` 中，`builtin-skills/root` 会同时挂载给 `single_thread` Agent；若 `isDefaultOnBuiltinSkill` 对 `single_thread` 返回 `false` 但未在 `isCatalogSkillVisible`/`allowed`/`projectCapabilities` 中对 `single_thread` 隐藏它，则黑名单模式下 `single_thread` 仍会默认启用 `nano-ecosystem` 而 `default_on` 却上报 `false`，自相矛盾。
  2. 现有 `nano-pa-ecosystem/SKILL.md` 及 `references/{amap,didi,fliggy,ctrip,douyin,meituan-paotui}.md` 多处写死“本 Skill 是 PA 根会话专属”“主人”“PA 会收到系统续办唤醒”。迁为 Global 与 PA 共用的 `nano-ecosystem` 后，若仅改目录名和 `ctrip.md`/`douyin.md`/`meituan-paotui.md`，普通 Global Agent 读取后会收到 PA 专属称谓与角色描述，违反 `docs/specs/gateway/agent-capabilities.md:1370` 的角色隔离规则。
- **未修后果**：`single_thread` 能力投影与实际运行不一致；普通 Global Agent 读取生态指引时出现角色认知混淆。
- **修订方向**：
  1. 在 `design.md` 中明确收口 `single_thread` 策略（建议二选一并全链路一致：要么 `root/` 下 `nano-ecosystem` 对所有根主 Agent 均为 `default_on: true`，与 `external_credential`/`dynamic_mcp` 全模式根固定工具一致；要么像 `nano-proactive-care` 一样在 `single_thread` 下跨目录与运行态统一隐藏）；
  2. 明确将 `nano-ecosystem/SKILL.md` 与全部 6 份原有 `references/*.md` 中的 PA 专属称谓统一调整为面向 Global 与 PA 根 Agent 的中性表述（如“用户/主人”“当前根 Agent”）。

#### `R1-W2` [WARNING] — `buildCliSkillContext()` 若取消 `lark-*` 降权，按需安装 27 个 `lark-*` 会挤占外部 CLI 8 KiB 目录预算并截断核心 `nano-*` 技能

- **具体位置**：
  - `docs/changes/feat-1020-unified-ecosystem-and-agent-skills/design.md:145`
  - 对照现行代码：`packages/cli-runtime/src/drivers/cli-skills.ts:181-235`
- **证据**：
  - `design.md:145` 提出“优先级排序清理掉旧的 `lark-*` 特判或将其保留为普通用户/Agent 安装技能处理”，同时第 144 行将 `entry.source === 'agent'` 纳入外部 CLI 8 KiB 有界技能目录（`MAX_SKILL_CATALOG_BYTES = 8192`）。
  - 一旦用户在某个外部 CLI 主 Agent（`includeRootOnly: true`）或派发外部 CLI Worker 的 Agent 中按需将 27 个 `lark-*` 装入 `<agentHome>/skills/`，27 条目录项约占 ~6.7 KiB；由于字母序 `l` 排在 `n` 之前，取消 `lark-*` 的低优先级后，`lark-*` 会直接把 `nano-ecosystem`、`nano-memory`、`nano-ongoing-work`、`nano-proactive-care`、`nano-role-agreement`、`nano-plugin-development`、`nanoassistant-docs` 等核心内置技能挤出 8 KiB 预算被截断！
  - 此外，`cli-skills.ts:204` 对 Codex/Antigravity 的标题仍写 `Additional shared builtin Skills`，纳入 `source === 'agent'` 后应同步更新文案以免误导模型以为都是共享内置 Skill。
- **未修后果**：已按需接入飞书的外部 CLI 主 Agent 与 Worker 在 8 KiB 预算内丢失核心 `nano-*` 内置技能发现入口。
- **修订方向**：在 `cli-skills.ts` 中保留 `lark-*` 的低优先级（`priority = 2`，或将 `builtin` 置于 `priority = 1`、批量 `lark-*` 置于 `priority = 2`），确保核心 `nano-*` 内置技能永不被 27 个 `lark-*` 截断；同步更新第 204 行目录标题说明包含 Agent-installed 与 shared builtin skills。

#### `R1-W3` [WARNING] — 搬迁 `nano-agent-creation` 会触发 CI `JOURNEYS["creation"]` 路径断链与五端门禁报错，但未纳入方案与 M1 范围

- **具体位置**：
  - `docs/changes/feat-1020-unified-ecosystem-and-agent-skills/design.md:164-173,217-221`
  - 对照现行代码：`scripts/ci_change_scope.py:265`、`scripts/check_platform_parity.py:104-120,216`、`tests/contract/test_client_contract_parity.py:344-349`
- **证据**：
  - `scripts/ci_change_scope.py:265` 在 `JOURNEYS["creation"].shared` 中硬编码了 `SKILLS + "skills/nano-agent-creation/SKILL.md"`，`tests/contract/test_client_contract_parity.py:347` 也对该精确路径做契约断言。
  - 将 `nano-agent-creation` 从 `assets/skills/` 迁至 `assets/personal-skills/` 时：
    1. 若不更新 `scripts/ci_change_scope.py:265` 与 `tests/contract/test_client_contract_parity.py:347`，不仅该契约测试直接失败，后续 `JOURNEYS["creation"]` 也会指向已删除的死路径；
    2. PR diff 触及 `packages/personal-assistant/assets/skills/nano-agent-creation/SKILL.md`（删除/重命名）会直接命中 `check_platform_parity.py::_journey_errors()`，即使 `## 五端对齐矩阵` 中 Web/iOS 填了 `shared`，CI 仍会以 `[JOURNEY_MISSING] creation/Web` 与 `[JOURNEY_MISSING] creation/iOS` 报错，除非在 `review.md` 中按 `docs/development/change-workflow.md#关键场景复核` 补齐 `场景/端 | 判断 | 测试 | 理由` retained 表。
- **未修后果**：实施阶段 CI 契约测试与 `check_platform_parity.py` 必败，触发返工。
- **修订方向**：在 `design.md`（涉及范围、五端对齐矩阵、M1 范围与退出标准）中显式纳入 `scripts/ci_change_scope.py:265` 与 `tests/contract/test_client_contract_parity.py:347` 的路径同步，并注明收尾 `review.md` 需包含 `creation/Web`、`creation/iOS` 的 retained 核对行。

#### `R1-W4` [WARNING] — `CapabilityRequests.preview()` 漏提 `!agent` 过滤 `source === 'agent'`，且 `CliCatalogInspector.listSkills()` 缺少完整过滤与首根覆盖契约说明

- **具体位置**：
  - `docs/changes/feat-1020-unified-ecosystem-and-agent-skills/design.md:122-124,140-141`
  - 对照现行代码：`apps/node/src/capability-requests.ts:102-105,116-121,176-179`、`packages/cli-runtime/src/runtime/catalog-inspector.ts:13-15,170-241`
- **证据**：
  1. `apps/node/src/capability-requests.ts` 在 `catalog()`（第 102–105 行）与 `preview()`（第 176–179 行）**两处**都对 `!agent` 剥离了 `candidate.agentHome` 与 `candidate.extensions.agent`。`design.md:123` 未明确覆盖 `preview()`，存在漏改 `preview()` 导致新建 Agent 提示词预览仍带 `agents/preview/skills` 根的风险。
  2. `packages/cli-runtime/src/runtime/catalog-inspector.ts:13-15,170-241` 当前 `CatalogSkillItem` 仅有 `{ name }`（无 `description`、`path`、`source`），且 `listSkills()` 仅过滤 `DSH_ONLY_CLI_SKILLS`，既未按 `skillRoots` 优先顺序保留首次命中的 `source`/`path`/`description`，也未对齐 DSH `isCatalogSkillVisible()` 对 `nano-proactive-care`/`nano-event-source-development`（`mode === 'global'` 且 `source === 'builtin'`）和 `nano-computer-use`（`source === 'builtin'`）的可见性规则；同时 `apps/node/src/capability-requests.ts:119` 也需同步保留 `description`/`path`/`source`。
- **未修后果**：新建 Agent 提示词预览残留无效 `preview` 私有目录；外部 CLI 主引擎设置页技能描述、本地/全局分组及模式过滤与 DSH 不一致。
- **修订方向**：在 `design.md` 接口与数据流中明确：
  1. `CapabilityRequests.catalog()` 与 `CapabilityRequests.preview()` 两处在 `!agent` 时同步过滤 `source !== 'agent'`；
  2. `CliCatalogInspector.listSkills()` 扩展 `CatalogSkillItem` 为 `{ name, description, path, source }`，按 `config.skillRoots` 顺序采用首次命中，并补齐与 DSH `isCatalogSkillVisible()` 一致的可见性规则。

#### `R1-W5` [WARNING] — `references/douyin.md` 落点收口需防止破坏用户既有全局 Skill，且 `## 本次审查安排` 需补足跨组件用户旅程与非飞书对照验证

- **具体位置**：
  - `docs/changes/feat-1020-unified-ecosystem-and-agent-skills/design.md:135,174-180,210-216`
  - 对照 `spec.md:110-158,190` 与 `packages/personal-assistant/assets/personal-skills/nano-pa-ecosystem/references/douyin.md:26-46`
- **证据**：
  1. 抖音官方安装脚本（`install.sh` / `install.ps1`）默认将官方 Skill 写入 `~/.agents/skills/douyin-open-cli/`（Windows 为 `%USERPROFILE%\.agents\skills\douyin-open-cli\`）。若 `references/douyin.md` 简单执行 `mv` 移至 `<agentHome>/skills/`，当用户此前已自行在 `~/.agents/skills/douyin-open-cli/` 维护了全局 Skill 时会将其删除，违反 `spec.md:190`（“不改动用户的全局自建 Skill 目录”）。指引必须先记录安装前 `~/.agents/skills/douyin-open-cli` 是否已存在：仅当本次安装新创建时才移至 `<agentHome>/skills/douyin-open-cli/`，若用户原本已有则改为复制（保留用户全局目录不动）。
  2. `## 本次审查安排`（第 178 行）仅选 `change-code-review` + `agent-context-review`，且真实模型验证仅安排“端到端飞书探测回合”（单一只读探测），尚未覆盖：
     - 普通日常对话/未覆盖领域（如通用外卖/大众点评）的真实模型零误触发与诚实边界对照；
     - 跨组件用户旅程（`product-journey-review` 视角，可与 Group 1 合并在同一独立审查者内，不增 Agent/Gate）：包括升级启动清理 27 个旧 `lark-*` → IM 设置页能力投影与旧 `nano-pa-ecosystem` 禁用名单交互 → 隔离环境中按 `references/lark.md` 暂存并落位至 `<agentHome>/skills/` → DSH/外部 CLI Worker 继承与同机 Agent B 零污染 → Git 工作区洁净与删除 Agent 回收 `<agentHome>/skills/`。
- **未修后果**：抖音安装指引可能误删用户既有全局 Skill；Gate 4 审查只验到飞书只读探测，漏验落盘、跨 Agent 隔离、日常零打扰及设置页存量兼容等核心用户承诺。
- **修订方向**：
  1. 在 `design.md` 中明确 `references/douyin.md` 的先探测后移动/复制规则，保护既有 `~/.agents/skills/douyin-open-cli/`；
  2. 在 `## 本次审查安排` Group 1 中纳入 `product-journey-review`（或将其与 `change-code-review` + `agent-context-review` 合并于单一独立审查者，不增 Agent/Gate），并在证据方法中补齐“日常零误触发对照 + 隔离环境 `<agentHome>/skills/` 落位/Worker 继承/Agent B 隔离/Git 洁净/删 Agent 回收 + 设置页与旧禁用名单投影”可复核证据。

### Recommendations

- **`R1-R1`**：`packages/personal-assistant/assets/skills/skill-creator/SKILL.md:153` 当前写有 `For explicit historical JSONL distillation, use the available conversation-skill-distiller instructions;`。鉴于 `skill-creator` 在 Global 模式下固定可用而 `conversation-skill-distiller` 对 Global 隐藏，可选在后续微调该句为“（when available in legacy single-thread mode）”，避免 Global Agent 误寻不可见 Skill（不改变 `skill-creator` 的固定内置或设置页策略）。
- **`R1-R2`**：`evals/pa_disclosure_review/cases.ts:16` 与 `packages/dsh-integration/tests/{agent-management-context,personal-security}.test.ts` 中存在对 `assets/skills/nano-agent-creation`、`assets/personal-skills/nano-pa-ecosystem` 的硬编码路径，建议在 M1 测试更新清单中一并列出以减少实施摸排耗时。
- **`R1-R3`**：`packages/dsh-integration/src/capabilities.ts` 的 `apply()` 当前为同步函数，若在其中增加 `<agentHome>/skills/` 兜底创建，建议直接使用 `mkdirSync(root.path, { recursive: true })`（且仅在 `!process.env.NANO_CONFIGURATION_INSPECTION_ID` 时执行），避免改变 Cordis 插件同步生命周期语义。

### Author Resolutions (Round 1)

- `R1-C1`（已修）：`specs/gateway/agent-capabilities.md` 恢复精确 canonical 锚点标题 `### Requirement: PA Agent 从有序的工作区与用户级兼容根发现 Skill`；`### Requirement: Global 的一级执行者获得独立工作能力，二级沿用原生子 agent` 原样保留 canonical 导语段与 `主会话工具选择不缩减完整事项执行能力`、`二级无额外产品身份` 两个原有 Scenario。
- `R1-C2`（已修）：
  1. 在 `design.md` 明确 `packages/cli-runtime/src/credentials/target-binding.ts::assertCliInvocationMatchesBinding()` 仅对同根前缀下的旧内置携程脚本路径（`builtin-skills/personal/nano-pa-ecosystem/scripts/ctrip-query.mjs` → `builtin-skills/root/nano-ecosystem/scripts/ctrip-query.mjs`）提供精确等价兼容；
  2. 在 `@nano/product-contracts/src/configuration.ts` 提供统一 `normalizeSkillDenylist()`，于 `canonicalAgentConfiguration()`、`apps/im-server/src/{agent-settings.ts,control.ts}`、DSH `capabilities.ts` 及 CLI `cli-skills.ts`（含 `Disabled Skills` 提示段）/`catalog-inspector.ts` 全链路归一化 `nano-pa-ecosystem` → `nano-ecosystem`。
- `R1-C3`（已修）：在 `builtin-skills.ts` 新增 `SINGLE_THREAD_ONLY_BUILTIN_SKILLS` 对应的第 5 个物理分区 `builtin-skills/single-thread/`，仅在 `workMode === 'single_thread'` 时挂载，从物理层面杜绝 Claude `--add-dir` 向 Global 主引擎与后台 Worker 泄露 `conversation-skill-distiller`。
- `R1-C4`（已修）：
  1. 在 `AgentConfiguration` 与 `runtime-control-rpc.ts` 显式新增 `sharedToolsRoot?: string`，由 `NodeConfiguration.runtime()` 注入，杜绝反推父目录；
  2. `<agentHome>/skills/` 预建下沉至 `apps/node/src/configuration.ts` 并在 `CliMainRuntime` 与 `dsh-integration/src/capabilities.ts::apply()`（同步 `mkdirSync`）兜底；
  3. `nano-agent-paths` 门控收紧为 `!internal && !isWorkWorker && Boolean(agentSkillsRoot) && Boolean(config.sharedToolsRoot)`。
- `R1-W1`（已修）：收口 `nano-ecosystem` 仅对 `mode === 'global'` 根主 Agent 启用（`single_thread` 统一隐藏），并明确重写 `SKILL.md` 及全部 6 份原有 `references/*.md` 为面向 Global 与 PA 根 Agent 的角色中性口径。
- `R1-W2`（已修）：在 `buildCliSkillContext()` 保留 `lark-*` 低优先级 `priority = 2`，确保按需安装 27 个 `lark-*` 不挤断核心 `nano-*` 内置技能，并同步更新目录标题文案。
- `R1-W3`（已修）：将 `scripts/ci_change_scope.py:265`、`tests/contract/test_client_contract_parity.py:347`、`evals/pa_disclosure_review/cases.ts:16` 及 `review.md` 的 `creation/Web`、`creation/iOS` retained 核对纳入 `design.md` 与 M1。
- `R1-W4`（已修）：明确 `CapabilityRequests.catalog()` 与 `CapabilityRequests.preview()` 两处 `!agent` 同步过滤 `source !== 'agent'`；扩展 `CliCatalogInspector.listSkills()` 返回 `{ name, description, path, source }`、首根覆盖顺序并对齐 DSH 可见性过滤。
- `R1-W5`（已修）：`references/douyin.md` 增加安装前存在性探测保护既有 `~/.agents/skills/douyin-open-cli/`（原有则复制、新建才移动）；`## 本次审查安排` Group 1 纳入 `product-journey-review` 并补齐日常零误触发对照与完整跨组件隔离/落位/继承/删除/设置页旅程验证。

---

## Round 2

### Metadata

- **reviewer_target**: `docs/changes/feat-1020-unified-ecosystem-and-agent-skills/{spec.md,design.md,specs/gateway/agent-capabilities.md,M1-unified-ecosystem-skills/.gitkeep}`（对照 `HEAD` `e1eeb4ff8`）
- **reviewer**: Independent Gate 2 Design Reviewer（`change-design-reviewer` + `agent-context-review` 设计模式，与 Round 1 同源复审）
- **review_mode**: `delta`
- **mode_reason**: 本轮修订针对 Round 1 的 4 CRITICAL / 5 WARNING 引入了有界设计扩展（第 5 物理分区 `builtin-skills/single-thread/`、跨包契约字段 `sharedToolsRoot?: string`、`@nano/product-contracts/src/configuration.ts` 的 `normalizeSkillDenylist()` 及 `apps/im-server/src/control.ts` 同步归一化、`target-binding.ts` 旧携程内置脚本精确等价兼容），需逐项复核历史问题闭环并验证新增契约接缝；未变化部分延续 Round 1 证据。
- **started_at**: `2026-12-19T03:23:09+09:00`
- **completed_at**: `2026-12-19T03:24:15+09:00`
- **duration**: `1m 06s`

### Verdict

**Approved** — `0 CRITICAL / 0 WARNING`

### Coverage 与证据

- **新增设计与波及范围核验（对照 `HEAD` `e1eeb4ff8`）**：
  - **`normalizeSkillDenylist()` 与指纹对称性**：核实 `packages/product-contracts/src/configuration.ts:17`、`apps/im-server/src/control.ts:116,265`、`apps/im-server/src/agent-settings.ts:57` 三处现行均使用同一内联 `.filter(name => name !== 'skill-creator')`；统一替换为 `normalizeSkillDenylist()`（映射 `'nano-pa-ecosystem' -> 'nano-ecosystem'`、去 `'skill-creator'`、保序去重）后，IM 侧 `candidateFingerprint()` 与 Node 侧 `agentConfigurationFingerprint()` 保持完全对称，设置页展示与保存归一化无幽灵项、可正常重开，DSH 与外部 CLI（含 Claude `--add-dir` `Disabled Skills`）一致生效。
  - **第 5 物理分区 `builtin-skills/single-thread/`**：核实 `apps/node/src/configuration.ts:293-303,615`（`exclusiveWorkspace()` 已保护整个 `join(this.ownerRoot, 'builtin-skills')`）及 `packages/cli-runtime/src/drivers/cli-skills.ts:141-149`；仅在 `workMode === 'single_thread'` 时挂载 `single-thread/`，从物理层面杜绝 Claude `--add-dir` 向 Global 主引擎与后台 Worker 暴露 `conversation-skill-distiller`，同时保留单测防穿过滤。
  - **`sharedToolsRoot` 契约字段与全运行时 `<agentHome>/skills/` 预建**：核实 `packages/product-contracts/src/{index.ts,runtime-control-rpc.ts}`、`apps/node/src/configuration.ts:153,614-622,1086`、`packages/dsh-integration/src/agent-config.ts:320-373` 与 `packages/cli-runtime/src/runtime/{cli-main-runtime.ts,prompt-builder.ts}`；显式字段 + 节点级预建 + `!internal && !isWorkWorker && Boolean(agentSkillsRoot) && Boolean(config.sharedToolsRoot)` 门控完全闭合了外部 CLI 首会话挂载、隔离 E2E 路径隔离、Dreaming Worker 与新建预览防泄露四条路径。
  - **存量携程 `target-binding.ts` 等价兼容**：核实 `packages/cli-runtime/src/credentials/target-binding.ts:158-182`；限定仅对 `command === 'node'` 且同根前缀的 `builtin-skills/personal/nano-pa-ecosystem/scripts/ctrip-query.mjs` → `builtin-skills/root/nano-ecosystem/scripts/ctrip-query.mjs` 做精确等价校验（含路径分隔符归一化），不放宽任何非受管脚本路径边界。
  - **`projectCapabilities()` 模式过滤与 `default_on` 布尔逻辑**：核实 `design.md:149-151` 对 `!agent`（新建默认 Global）、`global` 与 `single_thread` 三种输入下 `nano-ecosystem` 与 `conversation-skill-distiller` 的可见性与 `default_on` 均严格一致。
  - **Delta-Spec 逐条核对**：对照 `docs/specs/gateway/agent-capabilities.md:56,327,406,1348-1380`，`REMOVED` 与三处 `MODIFIED` 标题均精确锚定 canonical Requirement，原导语段与仍适用的 `主会话工具选择不缩减完整事项执行能力`、`二级无额外产品身份` 等全部保留 Scenario 原样保留。
  - **五端对齐矩阵与本次审查安排**：5 平台行与处置方式合法，`JOURNEYS["creation"]` 的路径更新与 `creation/Web`、`creation/iOS` retained 核对已纳入设计及 M1；Group 1 已合并 `change-code-review` + `agent-context-review` + `product-journey-review`（单一独立审查者，不增 Agent/Gate），具备双对照真实模型轨迹、真 DSH wire 抓包与完整跨组件隔离旅程证据计划。
- **未受影响范围**：`retained_from: Round 1`（整体三层落点架构、`syncBuiltinSkills()` 原子刷新与锁语义、`Configuration.removeAgent()` 回收复用、`skill-creator` 现行策略、`source_group` 三值契约复用及“不录关键旅程录屏”判断均未改变，沿用 Round 1 核验结论）。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核验证据 | 状态 |
|---|---|---|---|
| `R1-C1` | 恢复 canonical 锚点标题并原样保留导语段及原有 Scenario | `specs/gateway/agent-capabilities.md:100` 与 canonical `docs/specs/gateway/agent-capabilities.md:406` 完全一致；第 145–176 行原样保留第 1350 行导语及 `主会话工具选择不缩减完整事项执行能力`、`二级无额外产品身份` 等全部适用 Scenario | `closed` |
| `R1-C2` | `target-binding.ts` 同根携程旧路径精确等价；`@nano/product-contracts/src/configuration.ts` 提供 `normalizeSkillDenylist()` 并在 IM 设置/保存、DSH、CLI（含 `Disabled Skills`）全链路归一化 | `design.md:96-97,132,152-153,162,166,170` 与 `specs/gateway/agent-capabilities.md:17,21,27,32` 完整闭合；对照 `configuration.ts:17`、`control.ts:116,265`、`agent-settings.ts:57` 指纹与展示对称 | `closed` |
| `R1-C3` | 新增第 5 物理分区 `builtin-skills/single-thread/` 仅在 `single_thread` 挂载 | `design.md:57,65,79,115-117,135,159` 与 `specs/gateway/agent-capabilities.md:43,94-98,176` 已切换为物理分区隔离并保留防御过滤，彻底消除 Claude `--add-dir` 泄漏 | `closed` |
| `R1-C4` | 显式新增 `sharedToolsRoot?: string` 契约字段；节点级与 CLI/DSH 预建 `<agentHome>/skills/`；收紧 `nano-agent-paths` 门控至 `!internal && !isWorkWorker` 且双路径存在 | `design.md:17-18,110-112,128-130,134,136,142,163-164,168-169` 完整闭合跨进程契约、外部 CLI 预建目录、Dreaming Worker 与新建预览隔离 | `closed` |
| `R1-W1` | 明确 `nano-ecosystem` 仅对 `mode === 'global'` 启用、`single_thread` 隐藏，并改写 `SKILL.md` 与全部 6 份原有 references 为角色中性口径 | `design.md:94-95,149-150,160,162,166` 与 `specs/gateway/agent-capabilities.md:16-17,24-27,43` 决定完全收口且全链路一致 | `closed` |
| `R1-W2` | `buildCliSkillContext()` 保留 `lark-*` 低优先级 `priority = 2` 并更新目录标题 | `design.md:113,166,183` 与 `specs/gateway/agent-capabilities.md:175` 明确保留 `priority = 2` 防止核心 `nano-*` 被 27 个 `lark-*` 截断 | `closed` |
| `R1-W3` | 将 `scripts/ci_change_scope.py:265`、`tests/contract/test_client_contract_parity.py:347`、`evals/pa_disclosure_review/cases.ts:16` 与 `review.md` retained 表纳入方案与 M1 | `design.md:32,119-120,189,192-193,199,215-216,242` 全链路覆盖 CI 选路、契约测试与 `creation/Web`、`creation/iOS` retained 核对 | `closed` |
| `R1-W4` | 明确 `CapabilityRequests.catalog()` 与 `preview()` 两处 `!agent` 同步过滤，并扩展 `CliCatalogInspector.listSkills()` 返回完整元信息与对齐过滤 | `design.md:22,143-146,167` 与 `specs/gateway/agent-capabilities.md:104,134-137` 均已补齐 | `closed` |
| `R1-W5` | `references/douyin.md` 增加安装前存在性探测保护既有全局 Skill；Group 1 并入 `product-journey-review` 与双对照真实模型及完整跨组件隔离旅程证据 | `design.md:39,103,199,233-234,242` 与 `specs/gateway/agent-capabilities.md:19,32` 完整落实 | `closed` |

### Issues

无。

### Recommendations

- 沿用 Round 1 的可选建议 `R1-R1`（`skill-creator/SKILL.md:153` 措辞可选微调，不阻断实施与验收）。
