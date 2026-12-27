# feat-1020: 统一生态入口（含飞书按需接入）、分层安装落点与内置 Skill 边界收口 — 技术方案

> 对齐: spec.md v1

## Changelog

## 现状分析

### 涉及范围

- **随包内置 Skills 与同步**：
  - `packages/personal-assistant/assets/skills/`：当前静态囤积 27 个 `lark-*` 目录，且 `nano-agent-creation`（面向“仅主 PA”）误放在普通内置目录，`conversation-skill-distiller` 留在 `shared/` 导致 Claude `--add-dir` 会向 Global 主引擎与后台 Worker 物理暴露。
  - `packages/personal-assistant/assets/personal-skills/`：当前存放 `nano-pa-ecosystem`、`nano-agent-management`、`nano-node-management`。
  - `packages/personal-assistant/src/builtin-skills.ts`：`ROOT_ONLY_BUILTIN_SKILLS`、`COMPUTER_USE_BUILTIN_SKILLS` 与 `syncBuiltinSkills()` 负责启动时原子同步 `~/.nanoassistant/builtin-skills/{root,shared,personal,computer}/` 并自动清理退役名称。
  - `packages/personal-assistant/assets/skills/nanoassistant-docs/references/skills-tools-memory.md`：随包产品手册需同步最新内置 Skill 目录、物理分区与 Agent 私有 Skill 分层说明。
- **跨包契约、配置、能力投影与 IM 设置展示**：
  - `packages/product-contracts/src/index.ts`：`SkillRoot['source']` 需新增 `'agent'`，`AgentConfiguration` 需新增可选 `sharedToolsRoot?: string`。
  - `packages/product-contracts/src/runtime-control-rpc.ts`：`agentConfig` Zod schema 需同步声明 `sharedToolsRoot: text.optional()`。
  - `packages/product-contracts/src/configuration.ts`：`canonicalAgentConfiguration()` 规范化 `skills` 禁用名单。
  - `apps/node/src/configuration.ts`：`runtime()` 为 `dsh` 和外部 CLI 主引擎组装 `skillRoots` 与 `sharedToolsRoot`，`read()`/`write()` 维护持久化 Agent 目录，`exclusiveWorkspace()` 保护节点托管目录，`removeAgent()` 负责原子移除 `agentHome`。
  - `apps/node/src/capabilities.ts`：`projectSkillSourceGroup()` 与 `projectCapabilities()` 负责向设置页投影技能分组、默认开启态与模式过滤。
  - `apps/node/src/capability-requests.ts`：新建 Agent 预览（`catalog()` 与 `preview()` 两处 `!agent` 分支）剥离 `agentHome` 与私有目录，以及外部 CLI 主引擎 `cliInspector.catalog()` 结果映射。
  - `apps/im-server/src/agent-settings.ts` 与 `apps/im-server/src/control.ts`：`configurationDisplay()` 与保存归一化需处理旧禁用名 `nano-pa-ecosystem` → `nano-ecosystem` 映射，消除幽灵项并支持正常开关恢复。
- **DSH 与外部 CLI 运行时 Skill 发现、凭据绑定兼容与 Context 注入**：
  - `packages/dsh-integration/src/capabilities.ts`：`isCatalogSkillVisible()`、`discoverSkillCatalog()`、`skillCatalog()`、`apply()` 负责 DSH 常驻目录扫描、运行时发现与过滤。
  - `packages/dsh-integration/src/agent-config.ts`：为根主 Agent 装配 `systemPrompt` / `systemPrompt.context`，负责向根主 Agent 提供稳定路径上下文而不泄露给 Worker 或新建预览。
  - `packages/cli-runtime/src/credentials/target-binding.ts`：`assertCliInvocationMatchesBinding()` 需为存量 PA 已保存的携程内置脚本旧路径提供精确等价兼容，避免升级清理 `personal/nano-pa-ecosystem/` 后报错。
  - `packages/cli-runtime/src/drivers/cli-skills.ts`：`buildCliSkillContext()` 为 `codex` / `claude` / `antigravity` / 自定义 ACP 构造 `--add-dir`、8 KiB 有界技能目录与 `Disabled Skills`。
  - `packages/cli-runtime/src/runtime/catalog-inspector.ts`：`CliCatalogInspector.listSkills()` 为外部 CLI 主引擎生成设置页目录与选择列表。
  - `packages/cli-runtime/src/runtime/cli-main-runtime.ts` 与 `packages/cli-runtime/src/runtime/prompt-builder.ts`：外部 CLI 主引擎目录准备与系统提示词路径注入。
- **CI 选路与契约测试同步**：
  - `scripts/ci_change_scope.py:265` 与 `tests/contract/test_client_contract_parity.py:347`：同步 `nano-agent-creation/SKILL.md` 迁至 `personal-skills/` 后的真实路径，并在 `review.md` 补齐 `JOURNEYS["creation"]`（`creation/Web`、`creation/iOS`）retained 核对。

### 既有约束

- **架构边界（AGENTS.md）**：PA/Channels/IM 不 import DSH；跨包类型与禁用名归一化逻辑通过 `@nano/product-contracts` 共享；保持既有 `source_group` 跨端契约枚举（`'workspace' | 'global' | 'compatibility'`）不变。
- **物理隔离优于软过滤**：Claude CLI 会直接扫描 `--add-dir` 下的所有 `*/SKILL.md`，绕过目录字符串过滤；因此仅遗留 `single_thread` 可见的 `conversation-skill-distiller` 必须像 `nano-computer-use`（`computer/`）一样拥有独立物理分区，确保 Global 模式及所有 Global Worker 物理上绝不挂载它。
- **KV Cache 前缀稳定**：根主 Agent 的 `systemPrompt.context` 必须在同一上下文窗内静态不变，且严格仅对持久根主 Agent（`!internal && !isWorkWorker` 且持有真实 `source === 'agent'` 根与 `sharedToolsRoot`）注入，确保 `verify-context-cache-prefix` 与 Anthropic wire 复放零回归。
- **零预装与安全底线**：不预装第三方 CLI/仓库/MCP/共享凭据；凭据严格留在 `external_credential` 宿主密文区或 `0600` 受保护目录，绝不落入 Workspace；不改动用户既有的 `~/.agents/skills/`（如已存在 `douyin-open-cli` 只能复制不能 `mv` 删掉）；不引入第三方业务转发工具。
- **单向兼容保护**：保留 `skill-creator` 固定内置、设置页不展示开关的现行行为；保留 `conversation-skill-distiller` 在 `single_thread` 模式下的兼容发现；保留已显式禁用旧名 `nano-pa-ecosystem` 的存量 PA 设置页展示/开关归一化与运行时生效；保留存量 PA 已绑定的携程 `external_credential` CLI 路径平滑可用。

### 可复用能力

- **`syncBuiltinSkills()`（复用+扩展）**：`packages/personal-assistant/src/builtin-skills.ts` 已有 `pruneStaleManagedEntries()`，扩展新增 `single-thread/` 独立分区并移出 27 个 `lark-*`、迁入 `root/nano-ecosystem` 与 `personal/nano-agent-creation` 后，节点重启会自动原子清理旧副本，无需一次性部署脚本。
- **`Configuration.removeAgent()`（复用）**：`apps/node/src/configuration.ts` 已在删 Agent 时原子 stash 并递归删除整个 `agentHome`（`~/.nanoassistant/agents/<agentId>`），`<agentHome>/skills/` 自动随 Agent 删除回收。
- **`external_credential` 与 `dynamic_mcp`（复用）**：高德、滴滴远程 MCP 与携程受控 CLI 凭据继续沿用 `feat-892` 既有按 Agent 隔离底座，仅在 `target-binding.ts` 为已迁移内置携程脚本增加单点精确等价校验。
- **`source_group: 'workspace'`（复用）**：Web、Desktop 与 iOS 设置页已将 `source_group: 'workspace'` 渲染为“本地 / Local”分组；将 `SkillRoot.source = 'agent'` 投影为 `source_group: 'workspace'`，无需改动客户端界面结构。

### 相关历史

- `bugfix-499-lark-skill-bundle`：最初把 27 个 `lark-*` 打入随包内置集合，导致所有节点、所有 Agent 及全部后台 Worker 冷启动必背 ~1.5k tokens 的飞书目录。
- `feat-873-pa-ecosystem-entry`：确立“轻量单一目录 + 按需分层披露 + 官方原生执行”范式，将原随包 `tripai-skill` 收敛进 `nano-pa-ecosystem`。本 unit 延续同一范式，将目录升级为 Global 与 PA 共用的 `nano-ecosystem` 并收纳飞书 `lark-cli`。
- `refactor-1019-resident-capability-catalog`：常驻 DSH 运行时通过 `discoverSkillCatalog()` 直接按 `config.skillRoots` 零监听扫描磁盘，本 unit 需确保常驻扫描与运行态 `FileSystemSkillProvider` 及外部 CLI `CliCatalogInspector` 的过滤、优先级和来源规则完全一致。

## 架构总览

本方案围绕“**单一根生态入口 + 三层落点隔离 + 五分区内置物理隔离**”重构技能分发与发现链路：

```mermaid
flowchart LR
  subgraph Builtin["节点托管内置目录 (~/.nanoassistant/builtin-skills/)"]
    BRoot["root/ (仅 Global/PA 根主 Agent)<br/>nano-ecosystem, nano-memory, ..."]
    BPersonal["personal/ (仅 PA 根主 Agent)<br/>nano-agent-creation, nano-agent-management, nano-node-management"]
    BShared["shared/ (主 Agent + Worker)<br/>nano-interactive-ui, nano-plugin-development, skill-creator<br/>(移除 27 个 lark-*)"]
    BSingle["single-thread/ (仅 legacy single_thread)<br/>conversation-skill-distiller"]
    BComp["computer/ (Feature 门控)<br/>nano-computer-use"]
  end

  subgraph Layers["生态按需接入三层落点"]
    L1["1. Agent 私有 Skill<br/>~/.nanoassistant/agents/&lt;agentId&gt;/skills/<br/>(source='agent', audience='shared')"]
    L2["2. 共享 CLI / 工具目录<br/>~/.nanoassistant/tools/ 或系统 PATH<br/>(跨 Agent 复用, 不脏 $HOME 根)"]
    L3["3. 凭据与远程 MCP<br/>external_credential + dynamic_mcp<br/>(按 Agent 隔离, 不进 Workspace)"]
  end

  RootAgent["Global / PA 根主 Agent"] -->|读取目录并按需安装| Layers
  BRoot --> RootAgent
  BPersonal -.->|仅 PA| RootAgent
  BShared --> RootAgent
  BSingle -.->|仅 single_thread, Global 物理不挂载| LegacyST["Legacy SingleThread"]
  L1 -->|按 Agent 隔离发现| RootAgent
  L1 -->|同 Agent 后台 Worker 继承| Worker["该 Agent 派出的 DSH / 外部 CLI Worker"]
  BShared --> Worker
  BRoot -.->|对所有 Worker 隐藏| Worker
```

**Before / After 对比**：
- **Before**：所有 Global/PA 主 Agent 与 Worker 冷启动必带 27 个 `lark-*`（~1,525 tok）；`nano-pa-ecosystem` 仅 PA 可见且文案绑定 PA 口径；`nano-agent-creation` 误放 `root/` 暴露给普通 Global；`conversation-skill-distiller` 放 `shared/` 经 DSH 与 Claude `--add-dir` 暴露给 Global 与 Worker；生态安装的抖音 Skill 写进全局 `~/.agents/skills/`、美团跑腿直接 clone 到 `$HOME/MT-Paotui-For-Client`。
- **After**：所有 Global/PA 根主 Agent 默认仅见 1 条角色中性的 `nano-ecosystem` 目录（涵盖飞书 + 原有 6 家），零预装、对 Worker 与 `single_thread` 隐藏；随包移除 27 个 `lark-*`；按需安装的 Skill 落入 `<agentHome>/skills/`（同 Agent 的 DSH/CLI Worker 可继承、同机其他 Agent 0 污染、不脏 Git Workspace、删 Agent 自动清理）；外部 CLI/仓库落入 `<ownerRoot>/tools/` 或标准 PATH；`nano-agent-creation` 仅 PA 根可见；`conversation-skill-distiller` 独立物理分区 `single-thread/` 仅在 `single_thread` 挂载。

## 关键决策

1. **统一生态入口命名为 `nano-ecosystem`，置于 `builtin-skills/root/` 且仅对 `mode === 'global'` 根主 Agent 启用，全面改写为角色中性口径并全链路兼容旧名 `nano-pa-ecosystem` 与存量携程凭据**
   - **理由**：
     - **作用域收口**：明确 `nano-ecosystem` 面向 Global 与 PA 根主 Agent（`mode === 'global'`），在遗留 `single_thread` 下统一隐藏（与 `nano-proactive-care` / `nano-event-source-development` 一致），彻底消除 `default_on` 与实际可见性不一致。
     - **角色中性文案**：改写 `nano-ecosystem/SKILL.md` 及全部 6 份原有 `references/*.md`（高德、飞猪、携程、抖音、滴滴、美团跑腿），将“PA 专属”“主人”“PA 会收到系统续办唤醒”等 PA 专属口径统一调整为面向 Global 与 PA 根主 Agent 的中性表述（“用户/主人”“当前根 Agent”），不违反普通 Global 角色隔离规则。
     - **旧禁用名单全链路归一化**：在 `@nano/product-contracts` 提供 `normalizeSkillDenylistName()` / `normalizeSkillDenylist()`，将旧名 `nano-pa-ecosystem` 归一化为 `nano-ecosystem` 并去重；在 `canonicalAgentConfiguration()`、`apps/im-server/src/agent-settings.ts::configurationDisplay()`、`apps/im-server/src/control.ts`、DSH `capabilities.ts`、CLI `cli-skills.ts`（含 `Disabled Skills` 提示段）与 `catalog-inspector.ts` 统一使用，彻底消除设置页幽灵项、假开启与 Claude `--add-dir` 绕过问题。
     - **存量携程 `external_credential` 零打扰兼容**：在 `packages/cli-runtime/src/credentials/target-binding.ts::assertCliInvocationMatchesBinding()` 中，仅对已确认的 `command === 'node'` 且 `binding.args_prefix[0]` 为 `<prefix>/builtin-skills/personal/nano-pa-ecosystem/scripts/ctrip-query.mjs` 的存量绑定，允许与同 `<prefix>` 下的 `<prefix>/builtin-skills/root/nano-ecosystem/scripts/ctrip-query.mjs` 精确等价匹配（POSIX/Windows 分隔符归一化、严格校验同根前缀与完整尾路径，绝不放宽任意脚本路径校验），确保存量 PA 升级后调用携程无需重填 Key。
   - **拒绝备选**：保留旧名 `nano-pa-ecosystem` 开放给普通 Global（名称误导）；或只改运行时不改 IM 设置页（导致幽灵项与无法重新开启）。
   - **风险**：依赖旧路径 `nano-pa-ecosystem/scripts/ctrip-query.mjs` 的既有单测需同步更新为 `nano-ecosystem/scripts/ctrip-query.mjs`，并新增存量旧路径等价匹配单测。

2. **移出随包 27 个 `lark-*`，在 `nano-ecosystem/references/lark.md` 中按官方 `@larksuite/cli` + 暂存拉取落位至 `<agentHome>/skills/`；同时保护抖音既有用户全局 Skill**
   - **理由**：官方 `lark-cli` 对应包为 `@larksuite/cli`（`npm install -g @larksuite/cli` / `npx @larksuite/cli@latest install`），官方 AI Skills 仓库为 `larksuite/cli`（`npx skills add larksuite/cli -y`）。在临时 staging 目录执行拉取后将 `lark-*` 复制到 `<agentHome>/skills/`，严格走官方源且绝不触碰 `<workspace>` 与 `~/.agents/skills/`。老节点检测到 `lark-cli` 与既有登录态就绪时直接跳过 CLI 安装，只需落位官方 Skills 即可平滑恢复。
   - 对 `references/douyin.md`：执行官方 `install.sh` / `install.ps1` **之前**先探测 `~/.agents/skills/douyin-open-cli`（Windows `%USERPROFILE%\.agents\skills\douyin-open-cli`）是否已存在；若原本不存在，安装完成后移动至 `<agentHome>/skills/douyin-open-cli/`；若用户此前已自行维护了全局 `douyin-open-cli`，则仅复制到 `<agentHome>/skills/douyin-open-cli/`，绝不删除用户既有全局目录。
   - 对 `references/meituan-paotui.md`：默认克隆目标改为 `<sharedToolsRoot>/MT-Paotui-For-Client`（如 `~/.nanoassistant/tools/MT-Paotui-For-Client`），同时在只读探测中兼容检测既有 `$HOME/MT-Paotui-For-Client` 以平滑复用老环境。
   - **拒绝备选**：直接跑 `npx skills add larksuite/cli -y -g` 或对抖音无条件 `mv`（会污染或破坏用户全局 `~/.agents/skills/`）。

3. **新增 `SkillRoot.source = 'agent'` 指向 `<agentHome>/skills`（`audience: 'shared'`），节点级预建目录并显式传递 `sharedToolsRoot`，对外投影为 `source_group: 'workspace'`**
   - **理由**：
     - **优先级与隔离**：放在 `<workspace>/.agents/skills` 之后、兼容目录与全局目录之前；`audience: 'shared'` 让所属 Agent 的 DSH 与外部 CLI Worker 均可继承已装好的业务 Skill，而同机其他 Agent 完全不可见；`removeAgent()` 已原子删整个 `agentHome`，自动满足删除回收。
     - **全运行时目录预建**：在 `apps/node/src/configuration.ts`（`NodeConfiguration.read()` 与 `write()` 对已持久化 Agent 幂等 `mkdir(agentSkillsDir, { recursive: true })`，与 `workspace_root` 对称），并在 `CliMainRuntime`（邻近 `mkdirSync(cwd)`）及 `dsh-integration/src/capabilities.ts::apply()`（仅 `!process.env.NANO_CONFIGURATION_INSPECTION_ID` 且 `root.source === 'agent'` 时用 `mkdirSync(..., { recursive: true })`）兜底，确保 DSH watcher 与外部 CLI Claude `--add-dir` 在首会话即生效。
     - **显式契约字段 `sharedToolsRoot`**：在 `AgentConfiguration`（`packages/product-contracts/src/index.ts`）与 `agentConfig` schema（`packages/product-contracts/src/runtime-control-rpc.ts`）显式新增 `sharedToolsRoot?: string`，由 `NodeConfiguration.runtime()` 统一填入 `this.sharedToolsRoot()`（`resolve(this.ownerRoot, 'tools')`），并将 `sharedToolsRoot` 加入 `exclusiveWorkspace()` 保护列表。`agent-config.ts` 与 `prompt-builder.ts` 只消费显式 `source === 'agent'` 路径与 `config.sharedToolsRoot`，永不反推父目录。
     - **严控注入门控**：`agent-config.ts` 仅在 `!internal && !isWorkWorker && Boolean(agentSkillsRoot) && Boolean(config.sharedToolsRoot)` 时注入 `nano-agent-paths`（静态两行约 25 tok），确保 Dreaming 等后台维护 Worker、普通子 Agent、一级 Worker 以及新建预览（`CapabilityRequests.catalog()` 与 `CapabilityRequests.preview()` 在 `!agent` 时均过滤 `source !== 'agent'`）绝不被注入无效路径。
     - **外部 CLI 8 KiB 预算与目录对齐**：`buildCliSkillContext()` 将 `'agent'` 加入 Claude `--add-dir` 与 Codex/Antigravity 索引，**保留 `lark-*` 低优先级 `priority = 2`**（确保安装 27 个 `lark-*` 后仍不挤截核心 `nano-*` 内置技能），并将标题更新为 `Additional Agent-installed and shared builtin Skills`；`CliCatalogInspector.listSkills()` 扩展返回 `{ name, description, path, source }`、按 `skillRoots` 首根覆盖并对齐 DSH 可见性过滤。

4. **内置 Skill 分区物理隔离：`nano-agent-creation` 迁至 `personal/`，`conversation-skill-distiller` 迁至独立分区 `single-thread/`**
   - **理由**：`nano-agent-creation` 放入 `assets/personal-skills/`（`builtin-skills/personal/`）后与 `nano-agent-management`/`nano-node-management` 统一仅对 PA 根可见；`conversation-skill-distiller` 移入 `SINGLE_THREAD_ONLY_BUILTIN_SKILLS` 对应的独立托管分区 `builtin-skills/single-thread/`，在 `NodeConfiguration.sharedSkillRoots()` 中**仅当 `workMode === 'single_thread'` 时挂载**，从而在物理层面杜绝 Claude `--add-dir` 将其泄露给 Global 主引擎与 Global Worker；同时在 DSH/CLI/Node 保留模式防御过滤以覆盖直接指向 `assets/skills/` 的单测。`skill-creator` 保持现状不动。
   - **拒绝备选**：将 `conversation-skill-distiller` 留在 `shared/` 仅做软过滤（会被 Claude `--add-dir` 物理绕过）。

5. **同步 CI 关键旅程路径与五端契约测试**
   - **理由**：`scripts/ci_change_scope.py:265` 与 `tests/contract/test_client_contract_parity.py:347` 硬编码了旧路径 `packages/personal-assistant/assets/skills/nano-agent-creation/SKILL.md`；随搬迁同步更新为 `personal-skills/nano-agent-creation/SKILL.md`，并在 `review.md` 按 `docs/development/change-workflow.md#关键场景复核` 补齐 `creation/Web`、`creation/iOS` 的 retained 核对表。

## 接口与数据流

### 1. 跨包契约与配置边界

- `packages/product-contracts/src/index.ts`：
  - `SkillRoot.source`: `'project' | 'agent' | 'global' | 'compat' | 'builtin' | 'workspace'`。
  - `AgentConfiguration`: 新增可选 `sharedToolsRoot?: string`。
- `packages/product-contracts/src/runtime-control-rpc.ts`：
  - `agentConfig` schema 新增 `sharedToolsRoot: text.optional()`。
- `packages/product-contracts/src/configuration.ts`：
  - 导出 `normalizeSkillDenylistName(name: string): string`（`'nano-pa-ecosystem' -> 'nano-ecosystem'`）与 `normalizeSkillDenylist(names: readonly string[]): string[]`（映射旧名、去除 `'skill-creator'`、保序去重），在 `canonicalAgentConfiguration()` 中使用。
- `apps/node/src/configuration.ts`：
  - 新增 `sharedToolsRoot(): string`（`resolve(this.ownerRoot, 'tools')`）与 `agentSkillsDir(agentId: string): string`（`resolve(this.agentHome(agentId), 'skills')`）；将 `this.sharedToolsRoot()` 加入 `exclusiveWorkspace()` 保护列表。
  - `sharedSkillRoots(personal = false, workMode: 'global' | 'single_thread' = 'global')`：仅在 `workMode === 'single_thread'` 时包含 `{ path: join(builtinRoot, 'single-thread'), source: 'builtin', audience: 'shared' }`；仅在 `personal === true` 时包含 `personal/`。
  - `runtime()`（`dsh` 与外部 CLI 双路径）：写入 `sharedToolsRoot: this.sharedToolsRoot()`，有序 `skillRoots` 为：
    1. `<workspace>/.agents/skills`（`source: 'project'`, `audience: 'shared'`）
    2. `<agentHome>/skills`（`source: 'agent'`, `audience: 'shared'`）
    3. `<workspace>/.claude/skills`、`<workspace>/.codex/skills`（`source: 'compat'`, `audience: 'shared'`）
    4. `~/.agents/skills`（`source: 'global'`, `audience: 'shared'`）、`~/.claude/skills`、`~/.codex/skills`（`source: 'compat'`, `audience: 'shared'`）
    5. `builtin-skills/{root,shared,computer[,personal][,single-thread]}`（`source: 'builtin'`）
  - 持久化 Agent 生命周期（`read()` / `write()` / 初始化时）幂等创建 `<agentHome>/skills/`（仅对已配置 Agent，不影响预览）。
- `apps/node/src/capability-requests.ts`：
  - `catalog()`（第 102–105 行）与 `preview()`（第 176–179 行）**两处**在 `!agent` 时同步执行：
    `delete candidate.agentHome; if (candidate.extensions) delete candidate.extensions.agent; if (candidate.skillRoots) candidate.skillRoots = candidate.skillRoots.filter(r => r.source !== 'agent');`
  - `useCliInspector` 映射保留 `CliCatalogInspector.catalog()` 返回的 `{ name, description, path, source }`。
- `apps/node/src/capabilities.ts`：
  - `projectSkillSourceGroup('agent')` 返回 `'workspace'`。
  - `isDefaultOnBuiltinSkill()`：`nano-ecosystem`、`nano-proactive-care`、`nano-event-source-development` 均为 `!agent || agent.mode === 'global'`；`nano-agent-creation`、`nano-agent-management`、`nano-node-management` 均为 `!!agent?.personal`；`nano-computer-use` 为 `false`。
  - `projectCapabilities()` 过滤：`skill.name !== 'skill-creator'`、`!(['nano-ecosystem', 'nano-proactive-care', 'nano-event-source-development'].includes(skill.name) && agent && agent.mode !== 'global')`、`!(skill.name === 'conversation-skill-distiller' && (!agent || agent.mode === 'global'))`。
  - `default_on`：`skill.source === 'global' || skill.source === 'agent' || (skill.source === 'builtin' && isDefaultOnBuiltinSkill(skill.name, agent))`。
- `apps/im-server/src/agent-settings.ts` & `apps/im-server/src/control.ts`：
  - 读取 `profile.skills_json` 与保存配置时均调用 `normalizeSkillDenylist()`，确保旧禁用项 `nano-pa-ecosystem` 归一显示为 `nano-ecosystem`（`enabled: false`），用户切回开启时彻底清除，不产生幽灵项。

### 2. 随包目录、DSH 与外部 CLI 运行时

- `packages/personal-assistant/src/builtin-skills.ts`：
  - `ROOT_ONLY_BUILTIN_SKILLS`：`nano-ecosystem`、`nano-memory`、`nano-proactive-care`、`nano-role-agreement`、`nano-event-source-development`、`nano-ongoing-work`、`nanoassistant-docs`（移出 `nano-agent-creation`）。
  - `SINGLE_THREAD_ONLY_BUILTIN_SKILLS`：`new Set(['conversation-skill-distiller'])`，同步至 `join(destination, 'single-thread')` 并纳入 `SyncedBuiltinSkills` 与 stale pruning。
  - 删除 `assets/skills/lark-*`（27 个目录）；迁 `assets/skills/nano-agent-creation` → `assets/personal-skills/nano-agent-creation`；迁 `assets/personal-skills/nano-pa-ecosystem` → `assets/skills/nano-ecosystem` 并新增 `references/lark.md`、更新全部 6 份原有 references 为中性口径与新三层落点。
- `packages/dsh-integration/src/capabilities.ts` & `packages/dsh-integration/src/agent-config.ts`：
  - `isCatalogSkillVisible()` 与 `allowed()`：统一过滤 `nano-ecosystem`（仅 `source === 'builtin' && config.mode === 'global'`）与 `conversation-skill-distiller`（仅 `config.mode !== 'global'`）；禁用名单判断使用 `normalizeSkillDenylist(config.skillSelection?.names ?? [])`。
  - `apply()`：当 `!process.env.NANO_CONFIGURATION_INSPECTION_ID` 且 `root.source === 'agent'` 时同步幂等 `mkdirSync(root.path, { recursive: true })`。
  - `agent-config.ts::attachAgent()`：当 `!internal && !isWorkWorker` 且 `config.skillRoots` 存在 `source === 'agent'` 且存在 `config.sharedToolsRoot` 时注册静态 `systemPrompt.context({ name: 'nano-agent-paths', order: 195, interpolate: false })`。
- `packages/cli-runtime/src/{drivers/cli-skills.ts,runtime/catalog-inspector.ts,runtime/cli-main-runtime.ts,runtime/prompt-builder.ts,credentials/target-binding.ts}`：
  - `cli-skills.ts`：`isSkillAllowed()` 与 `disabledSection` 使用 `normalizeSkillDenylist()`，统一执行 `nano-ecosystem`（仅 Global）与 `conversation-skill-distiller`（仅 SingleThread）防御过滤；Claude `--add-dir` 增加 `'agent'`；Codex/Antigravity 目录纳入 `entry.source === 'agent'` 并保留 `lark-*` 低优先级 `priority = 2` 与更新标题文案。
  - `catalog-inspector.ts`：扩展 `CatalogSkillItem` 为 `{ name, description, path, source }`，按 `skillRoots` 顺序首根命中并对齐 DSH `isCatalogSkillVisible()` 规则。
  - `cli-main-runtime.ts`：启动前同步 `mkdirSync` 预建存在的 `source === 'agent'` 目录。
  - `prompt-builder.ts`：向根主 Agent 注入静态 `Agent private skills directory` 与 `Shared ecosystem tools directory`（仅当 `source === 'agent'` 根与 `config.sharedToolsRoot` 均存在时）。
  - `target-binding.ts`：`assertCliInvocationMatchesBinding()` 为内置 `ctrip-query.mjs` 旧路径（`personal/nano-pa-ecosystem/scripts/ctrip-query.mjs` → `root/nano-ecosystem/scripts/ctrip-query.mjs`）提供精确同根等价兼容。

### 3. Agent Context Engineering 设计

- **Consumer**：Global 根主 Agent（DSH/CLI）、PA 根主 Agent（DSH/CLI）、其派出的 DSH/CLI 后台 Worker、Dreaming 维护 Worker，以及遗留 `single_thread` Agent。
- **Context Lifecycle**：
  - 节点启动原子同步 5 个内置分区 → 持久化 Agent 预建 `<agentHome>/skills/` → 首轮注入 `<available_skills>` 与静态两行 `nano-agent-paths`（仅持久根主 Agent，约 25 tok）→ 日常对话不触发不展开 → 命中生态诉求时按需加载 `nano-ecosystem` → 仅 `read` 命中的单家 `references/<provider>.md` → 按三层落点完成安装/复用/凭据隔离 → 后续轮次与同 Agent 新派 Worker 自动发现 `<agentHome>/skills/` 内技能，不改写既有历史前缀。
- **Model-Visible Before / After**：
  - 普通 Global（`super`）冷启动 `<available_skills>`：从 **38 个（~2,233 tok）** 降至 **10 个（~490 tok）**（移出 27 个 `lark-*`、`nano-agent-creation`、`conversation-skill-distiller`，新增 1 个 `nano-ecosystem`，叠加静态路径 ~25 tok，净减 **~1,700 tok**）。
  - PA（`super`）冷启动 `<available_skills>`：从 **41 个（~2,724 tok）** 降至 **13 个（~1,160 tok）**（移出 27 个 `lark-*`、`conversation-skill-distiller`，`nano-pa-ecosystem` 替换为角色中性的 `nano-ecosystem`，净减 **~1,540 tok**）。
  - 后台 Worker（DSH / 外部 CLI）与 Dreaming Worker：不再背负 27 个 `lark-*`、`conversation-skill-distiller`（物理不挂载）与 `nano-agent-paths`；所属主 Agent 安装业务 Skill 至 `<agentHome>/skills/` 后，该 Agent 派出的工作 Worker 自动继承，同机其他 Agent 0 污染。
- **Interactions & Cache Prefix**：
  - `nano-agent-paths` 仅含静态路径且仅对持久根主 Agent 注入，通过 `context-cache-prefix-provider.test.ts` 验证前缀 0 抖动。
  - `buildCliSkillContext()` 保留 `lark-*` 低优先级 `priority = 2`，确保按需安装 27 个 `lark-*` 后仍不截断核心 `nano-*` 内置技能。

## 五端对齐矩阵

| 平台名称 | 处置方式 | 适用条件与验证投影 |
|---|---|---|
| `Web` | `shared` | 设置页复用既有 `source_group: 'workspace' \| 'global' \| 'compatibility'` 三值协议（`agent` 映射为本地 `workspace`）；`nano-agent-creation` 搬迁命中 `JOURNEYS["creation"]`，收尾 `review.md` 补齐 `creation/Web` retained 核对行并跑关联前端测试 |
| `Desktop (macOS)` | `shared` | 共享 WebView 与本地 Node 运行时，自动继承统一生态目录、`agentHome/skills/` 与 `<ownerRoot>/tools/` 分层落点 |
| `Desktop (Windows)` | `shared` | 共享 WebView 与本地 Node 运行时；生态指引提供 PowerShell/Windows 路径兼容说明，`target-binding.ts` 等价校验归一化路径分隔符 |
| `iOS` | `shared` | 原生设置页与凭据卡片沿用既有能力协议无破坏；`nano-agent-creation` 搬迁命中 `JOURNEYS["creation"]`，收尾 `review.md` 补齐 `creation/iOS` retained 核对行并核对 Swift 测试夹具 |
| `Node (macOS / Windows / Linux)` | `native-sync` | 核心改动覆盖 `packages/product-contracts`、`packages/personal-assistant`、`packages/dsh-integration`、`packages/cli-runtime`、`apps/node`、`apps/im-server`、`scripts/ci_change_scope.py` 与契约测试 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| **Group 1：代码正确性 + Agent Context 与跨组件用户旅程综合审查** | 1. 27 个 `lark-*` 移除、五分区内置同步（含 `single-thread/` 物理隔离 `conversation-skill-distiller`、`personal/` 收口 `nano-agent-creation`）、`nano-ecosystem` 角色中性化、旧禁用名单归一化与存量携程 `target_binding` 兼容是否全链路闭合？<br/>2. Global/PA/SingleThread/Worker/Dreaming 实际发往模型的首轮请求（wire payload）与外部 CLI `--add-dir` / 8 KiB 目录中，技能清单、静态路径、token 净降与缓存前缀是否全部符合预期？<br/>3. 真实模型在隔离运行时中面对**飞书接入诉求**与**日常无关对话 / 未覆盖领域对照**时，能否准确按需加载 `nano-ecosystem` → `references/lark.md`、区分五类就绪态、遵守 `<agentHome>/skills/` 与 `<ownerRoot>/tools/` 落点且日常零误触发？<br/>4. 完整跨组件旅程是否闭合：升级清理旧 27 个 `lark-*` → IM 设置页能力投影与旧禁用名单恢复 → `<agentHome>/skills/` 落位 → DSH/CLI Worker 继承与 Agent B 零污染 → Git 工作区洁净与 `removeAgent()` 回收 → 随包手册 `nanoassistant-docs`、`specs/gateway/agent-capabilities.md` 与 `creation/Web`、`creation/iOS` retained 核对？ | `change-code-review` + `agent-context-review` + `product-journey-review`（合并单一独立审查者，Gate 4 执行，不增 Agent/Gate） | 1. 最终 diff + 构建与全量受影响测试（含新增单测/集成测试与 `context-cache-prefix-provider.test.ts`、`test_client_contract_parity.py`、`scripts/docs-check`、`scripts/check_platform_parity.py`）；<br/>2. 真 DSH 运行时 wire `/v1/messages` 首轮请求与隔离旅程证据（含升级清理、IM 设置页投影、`<agentHome>/skills/` 落位、Worker 继承、Agent B 隔离、Git 洁净与删 Agent 清理，原始捕获落盘至 scratch 路径供独立复核）；<br/>3. 本地 `http://127.0.0.1:4000` 真实模型在隔离运行时中的双对照轨迹（飞书接入探测回合 + 日常问答/未覆盖领域零误触发对照回合，不产生真实外部写副作用）。 |

**关键旅程录屏**: 不录：本次不改动任何前端页面布局、视觉样式或交互流程，设置页完全复用既有 `workspace / global / compatibility` 技能分组渲染，核心可观察变化为模型初始上下文载荷、命令行/目录安装落点、设置页能力投影与跨 Agent 技能隔离。

## 契约层增量 (delta-spec)

- `gateway`: `docs/specs/gateway/agent-capabilities.md` — 见 [specs/gateway/agent-capabilities.md](specs/gateway/agent-capabilities.md)（更新统一生态入口作用域与飞书收录、五分区内置 Skill 启动自举、`agentHome/skills/` 发现与优先级、以及 Worker 继承与隐藏边界）。
- `im`: `no spec delta`（设置页 `source_group` 枚举与展示语义不变，`skill-creator` 隐藏规则不变，旧名 `nano-pa-ecosystem` 归一化属于对既有显式禁用语义的平滑保持）。
- `desktop` / `ios`: `no spec delta`（沿用既有节点能力投影与凭据卡片契约）。

## 风险与回退

- **风险 1：老用户已绑定飞书渠道或存量 PA 已配置携程凭据 / 曾禁用 `nano-pa-ecosystem`**
  - 缓解：重启清理旧 `lark-*` 后通过 `nano-ecosystem` → `references/lark.md` 探测既有 `lark-cli` 免重装落位 Skills；`target-binding.ts` 精确兼容旧携程内置脚本路径；`normalizeSkillDenylist()` 在 IM 设置页、Node 与 DSH/CLI 全链路归一化 `nano-pa-ecosystem` → `nano-ecosystem`。
- **风险 2：外部 CLI（Codex/Antigravity/Claude）主引擎与 Worker 对 `<agentHome>/skills/` 及 8 KiB 预算的边界**
  - 缓解：持久化 Agent 在 Node 与 CLI 启动时预建空 `<agentHome>/skills/` 保证 Claude `--add-dir` 生效；`buildCliSkillContext()` 纳入 `source === 'agent'` 并保留 `lark-*` 低优先级 `priority = 2` 防止核心 `nano-*` 截断。
- **风险 3：搬迁 `nano-agent-creation` 触发 CI 选路与五端校验**
  - 缓解：同步更新 `scripts/ci_change_scope.py:265`、`tests/contract/test_client_contract_parity.py:347`、`evals/pa_disclosure_review/cases.ts:16` 及受影响测试，在 `review.md` 记录 `creation/Web`、`creation/iOS` retained 核对。
- **回退方案**：单 PR 内完成全部改动，若发现线上回归可直接 `git revert` 该 PR，重启节点后 `syncBuiltinSkills()` 自动恢复旧内置目录结构，不破坏任何用户数据。

## 一次性部署迁移

无（节点启动时 `syncBuiltinSkills()` 自动原子替换并清理 `builtin-skills/` 下的旧 `lark-*` 与 `nano-pa-ecosystem` 目录；存量携程凭据与旧禁用名单由运行时/IM 平滑兼容；`<agentHome>/skills/` 与 `<ownerRoot>/tools/` 自动按需创建，无需部署期手工迁移脚本）。

## Runbook for Reviewer

无常驻服务改动（真实模型与隔离旅程复核均使用临时隔离进程与临时根目录，运行完即回收，不启停常驻生产服务）。

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 无常驻服务 | — | — | — |

**Review 驱动方式**：
1. 在 unit worktree 执行 `pnpm build` 后运行受影响包单测、集成测试与契约检查（`packages/product-contracts`、`packages/personal-assistant`、`packages/dsh-integration`、`packages/cli-runtime`、`apps/node`、`apps/im-server`、`tests/contract`、`scripts/docs-check`、`scripts/check_platform_parity.py`）；
2. 运行隔离 DSH/CLI 旅程与 wire `/v1/messages` 抓包脚本，复核 Global/PA/SingleThread/Worker/Dreaming 上下文与隔离回收全链路；
3. 使用本机 `http://127.0.0.1:4000` 代理在临时隔离运行时目录执行真实模型双对照回合（飞书接入探测 + 日常/未覆盖领域零误触发）。

**验收前置**：本机 `127.0.0.1:4000/health` 可达（真实模型验证）；本机已安装 `lark-cli`（用于验证老环境已就绪探测路径）。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| `M1-unified-ecosystem-skills` | 统一生态入口、三层落点与内置 Skill 分区收口 | 无 | — | `packages/product-contracts`、`packages/personal-assistant`、`packages/dsh-integration`、`packages/cli-runtime`、`apps/node`、`apps/im-server`、`scripts/ci_change_scope.py`、`tests/contract`、相关测试、`evals/pa_disclosure_review/cases.ts` 与 `nanoassistant-docs` | **[reviewer]** 1. 普通 Global 与 PA 根 Agent 冷启动均默认可见角色中性的单一 `nano-ecosystem`（含飞书 + 原有 6 家），零预装、不打扰日常对话，所有后台 Worker 与 `single_thread` 不可见，显式禁用与存量 `nano-pa-ecosystem` 禁用归一化在设置页、DSH 与 Claude `--add-dir` 全链路一致生效，存量 PA 携程凭据无缝可用；<br/>2. 新装/升级启动后不再随包分发 27 个 `lark-*`，托管目录自动清除旧随包副本，普通 Global/PA/Worker 初始技能目录净减 ~1.5k+ tok，用户全局/工作区自建 Skill 不受影响；<br/>3. 真实模型在隔离运行时中面对飞书诉求能按需加载 `nano-ecosystem` → `references/lark.md`、区分五类就绪态并遵守 `<agentHome>/skills/` 与 `<ownerRoot>/tools/` 落点，且日常对话/未覆盖领域零误触发、抖音不破坏既有全局 Skill；<br/>4. 安装到 Agent A `agentHome/skills/` 的业务 Skill 可被 Agent A 及其 DSH/外部 CLI Worker 继承（且 27 个 `lark-*` 不截断外部 CLI 核心 `nano-*`），对同机 Agent B 完全不可见，不污染 Git 工作目录，删 Agent A 后随 `agentHome` 清理，共享 CLI 工具目录跨 Agent 复用且凭据/MCP 隔离；<br/>5. `nano-agent-creation` 仅 PA 根会话可见；`conversation-skill-distiller` 物理隔离在 `single-thread/` 分区、对 Global（含 PA 及 DSH/Claude Worker）彻底不可见而在 `single_thread` 保持兼容；`skill-creator` 维持固定内置且设置页不展示开关。<br/>**[worker]** 1. `pnpm build` 通过，全部受影响包单测/集成测试与契约测试全绿（含新增 `agentHome/skills/` 隔离/Worker 继承/删除回收/Git 洁净、旧禁用名归一化、存量携程路径等价、外部 CLI 8 KiB 优先级与 `single-thread/` 物理隔离、`nano-agent-paths` 门控及 `context-cache-prefix-provider.test.ts`）；<br/>2. 提供可独立复核的 DSH wire 首轮上下文捕获对比、跨组件隔离旅程证据与本地 `127.0.0.1:4000` 真实模型双对照轨迹；<br/>3. 同步更新 `nanoassistant-docs`、`scripts/ci_change_scope.py`、`tests/contract/test_client_contract_parity.py`，并在 `review.md` 补齐 `creation/Web`、`creation/iOS` retained 核对表，通过 `scripts/docs-check` 与 `scripts/check_platform_parity.py`。 |
