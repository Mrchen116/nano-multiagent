# feat-880: Agent 目录解耦、标准 Skill 布局与 Worker 能力对齐 — 技术方案

> 对齐: [spec.md](spec.md)

## Changelog

## 现状分析

### 涉及范围

- **契约与 RPC 层 (`packages/product-contracts`)**：
  - `src/index.ts`、`src/runtime-control-rpc.ts`、`src/knowledge.ts`：定义 `AgentConfiguration` 与节点→DSH 控制面校验 schema（当前不含 `agentHome`、`extensions.agent` 与 `skillRoots[].audience`；`runtime-control-rpc.ts:81` 的 `configuration.role` 仍以 `workspace` 传参）。
- **节点配置、审批、能力投影与删除层 (`apps/node`)**：
  - `src/configuration.ts`：解析 `workspace_root`、拼接 `skillRoots`（现含 `<ws>/.nanoassistant/skills`、不含 `<ws>/.agents/skills`）、读取 `<ws>/.nanoassistant/config.yaml`、拼接 `extensions`；`L275-304` 的 `roleWorkspace` / `creationRoleWorkspace` / `exclusiveRoleWorkspace` 在两 Agent 共享 `workspace_root` 时返回 `null`；`L311-346` 的 `removeAgent` / `exclusiveWorkspace` 未清理 `agentHome` 且未保护 `agents/` / `builtin-skills/`。
  - `src/approval.ts`：合并 `globalRoot/config.yaml` 与 `<ws>/.nanoassistant/config.yaml` 的 `auto_mode`。
  - `src/main.ts`：`L187` 调用 `installBuiltinSkills(join(ownerRoot, 'skills'))`；`L624-627` `workspaceAgent` 按 `workspace_root` 反查 Agent（共享工作区错配）；`L683` 读 `<ws>/.nanoassistant/HEARTBEAT.md`；`L689, 950, 1001` 依赖 `roleWorkspace` / `creationRoleWorkspace`；`L1137-1157` 删除 Agent 流程未清理 `agentHome`。
  - `src/capabilities.ts`：`L79-85` 投影 IM 设置页可见 `skills`，目前仅对 5 个内置 Skill 名给 `default_on: true`（其余 ~34 个内置 Skill 依赖被复制到 `~/.nanoassistant/skills/` 获得 `source: 'global'` 才得到 `default_on: true` 且展示在 `global` 分组）。
  - `src/agent-home-migration.ts`（新增）：处理存量 `<workspace>/.nanoassistant/` 至 `~/.nanoassistant/agents/<agentId>/` + `<workspace>/.agents/skills/`，以及 `~/.nanoassistant/skills/` 非内置用户 Skill 至 `~/.agents/skills/`、旧 `~/.nanoassistant/plugins.json` 至 `~/.nanoassistant/plugins/plugins.json` 的一次性幂等迁移。
- **产品内置资源与心跳 (`packages/personal-assistant`)**：
  - `src/builtin-skills.ts`：提供 `builtinSkillsRoot`、`personalSkillsRoot` 与拷贝逻辑。
  - `src/heartbeat.ts`：`L94` 读 `agent.workspace/.nanoassistant/HEARTBEAT.md`，`L108` 向模型提示 `Read .nanoassistant/HEARTBEAT.md if it exists (workspace context)`。
  - `assets/skills/`：39 个内置 Skill + `assets/personal-skills/tripai-skill`，其中 `nano-memory`、`nano-role-agreement`、`nano-agent-creation`、`nano-ongoing-work`、`nano-plugin-development`（含 `references/bundle.md`）、`nanoassistant-docs`（含 `references/*.md`）含旧 `.nanoassistant/` 或共享工作区文案。
- **DSH 集成运行时 (`packages/dsh-integration`)**：
  - `src/index.ts`：`L528` 对 `global` 模式的 `approval/request` 返回 `'rejected'`；`L657` `preview()` 覆盖 `config.agentId = previewId`；`L712-718` `configuration.role` 校验 `realpath(config.workspace) !== workspace`。
  - `src/agent-config.ts`：`L124-129` 调用 `mountExtensions`；`L210-211` `mountDelegation` 用 `hasCliRuntime` 门控 `computerUse`；`L85-100` `maintain` 按 `workspace` 锁空闲。
  - `src/capabilities.ts`：`L87-88` `ToolSelection.selection` 对 `plugin_manager` 门控并无条件放行 `contextTools`；`L137` 对所有 child/worker 硬禁用 `computer_use`；`L213-220` 仅屏蔽 3 个内置 Skill。
  - `src/workspace-tools.ts`：`L86` 工具描述写明“Changes affect every Agent sharing this workspace”；`L96-98, 258` `tools(agentId)` 包含 `dsh-agent-context` 的 `contextTools`；`L153` 按 `workspace` 建 `<ws>/.nanoassistant/dsh-plugins`。
  - `src/extensions.ts`：`mountExtensions` 读取单个 JSON manifest 文件（传目录会 `EISDIR`），且不向 `WorkspaceExtensions` 汇报注册工具名。
  - `src/knowledge/{files,runtime,document-memory,memory-documents,dreaming,dreaming-agent,role-document}.ts` & `features/{skill-creation,memory-curation}.ts`：全部以 `workspace/.nanoassistant/` 为根；`role-document.ts:52` 与 `memory-documents.ts:200` 沙箱根硬传 `workspace`；`document-memory.ts:315` 按 `workspace` 互斥抛错、`L258, 277` 硬编码 `.nanoassistant` 与 `rolePath(documents.workspace)`；`dreaming-agent.ts:69-70` 写死 `skillRoots.find(r => r.source === 'builtin')` 找 `nano-memory/SKILL.md`；`files.ts:155` 按 `this.skillRoot` 过滤统计；`runtime.ts:269` 跳过 `source === 'builtin'` 统计。
  - `src/workflow/{catalog,engine}.ts`：`catalog.ts:54` 沿 `cwd` 向上扫 `.nanoassistant/workflows`，`engine.ts:751-756` 保存至 `<workspace>/.nanoassistant/workflows/`。
  - `src/policy/{approval,sources,rules,file-approval}.ts` & `assets/auto/cc-2.1.267-nano-v1/defaults.json`：`approval.ts:126` 对 `global` 恒返回 `'return_to_agent'`；`approval.ts:182-196` 在 `tools/pre-execute` 先调用 `nanoComputer.prepare(exec)`；`approval.ts:237-286` `bindWorker` 拥有外部 CLI Worker 冻结派工轮次审批与主人审批卡链路；`approval.ts:311` 与 `sources.ts:37` 硬编码 `.nanoassistant/ROLE.md`；`rules.ts:29` + `defaults.json:16,18` 硬编码 `${cwd}/.nanoassistant`。
  - `src/computer/host.ts`：`L121, 293-294` `prepare()` 校验 `enabled(exec.agent)`（仅认 `this.bindings` 中的 root），`L240-289` 已有 `bindWorker` / `callWorker`。
  - `src/local-workers/{manager,drivers,policy,report-bridge,worker-permissions}.ts`：`policy.ts:426` 拒绝 DSH Worker 使用 `computer_request_ref`；`manager.ts:551`（`start`）与 `manager.ts:994`（`send`）均拦截 DSH Worker 电脑委派；`manager.ts:148` `active` 表仅跟踪 CLI Worker；`report-bridge.ts` 仅支持单工具静态 stdio MCP；`drivers.ts:479`（Windows batch argv）与 `L1308`（`ANTIGRAVITY_MAX_INPUT_BYTES`）存在指令长度约束。
- **IM 服务端与多端消费 (`apps/im-server`, `src/IM/frontend`, `src/IM/ios`, `apps/desktop`)**：
  - `apps/im-server/src/control.ts:172, 308` 与 `control-routes.ts:286` 含同节点共享 `workspace_root` 的 `workspace_already_assigned` 冲突校验。
  - Web（`src/IM/frontend/src/features/settings/agents/skill-source-selector.tsx`、`src/IM/frontend/src/i18n/{zh,en}.json` 的 `agents.plugins.scopeHelp`、`providedByPluginGeneric`、`pluginRequiresManagerGeneric`）与 iOS（`src/IM/ios/NanoIM/Features/Agents/{AgentModels,CapabilitySelection}.swift`）含旧 `/.nanoassistant/skills/` 回退及“同 workspace 共享插件”文案。
  - Desktop Rust（`apps/desktop/src/`）仅引用 `~/.nanoassistant` 安装根，无 `<workspace>/.nanoassistant/` 硬编码。

### 既有约束

- **架构红线（[SPEC.md](../../../../SPEC.md)）**：主执行运行时仅通过 `@deepseek-ai/*` 公开 exports 接入，不 fork/patch DSH；`apps/node` 仅经 `@nano/dsh-integration/client` 通信；PA/Channels/IM 不 import DSH；不新增内核 HTTP 服务。
- **主 Agent 硬权限底线（[spec.md](spec.md)）**：IM 聊天与发言、正式记忆与角色、高权主人授权管理（`agent_creation`、`events`、`propose_event_source`、`plugin_manager`、`workflow`）三类工具对所有 Worker 统一不可见，且本期不提供派工参数开关。
- **范围边界（[spec.md](spec.md)）**：本 unit 不改写“主 Agent 派工纪律”提示词，不设计“Worker 按参数选择主 Agent 工具或权限档位”，不处理共仓并发写代码 worktree 隔离与 thread 退回主对话问题。
- **Prompt Cache 与工具 Schema 稳定性**：`delegate_worker` 参数 schema 与主会话静态提示词段保持稳定，避免逐轮抖动破坏前缀缓存。

### 可复用能力

- **`ComputerHost.bindWorker` / `prepare` / `execute`（`packages/dsh-integration/src/computer/host.ts`）**：**直接复用并统一 DSH 与外部 CLI 的席位解析**。让 `prepare()` 原生识别 DSH Worker 席位，避免重入 `root.ctx.tools.execute` 触发双重审批。
- **`NanoApproval.bindWorker` 冻结派工轮次审批（`packages/dsh-integration/src/policy/approval.ts:237-286`）**：**复用其派工时冻结证据与 `ask` 审批卡回调机制**，承载外部 CLI `nano-tools` 插件调用的审批判定，避免误读 `root` 漂移后的最新轮次或与 Global 模式 `route()` 冲突。
- **`workerReportBridge` + `hostedWorkerMcp`（`packages/dsh-integration/src/local-workers/{report-bridge,worker-permissions,drivers}.ts`）**：**扩展为支持动态 `nano-tools` MCP 服务**，经同一本地 Unix socket 通道与 `env` 密钥向 Codex / Claude / Antigravity 暴露启用的插件工具。
- **`WorkspaceExtensions`（`packages/dsh-integration/src/workspace-tools.ts`）**：**改造主键从 `workspace` 到 `agentHome`**，保留 Cordis profile 加载、热重载与工具归属追踪。

### 相关历史

- `docs/changes/archive/refactor-513-pa-workspace-layout/`、`refactor-581-dsh-personal-assistant/`、`refactor-593-skill-denylist/`、`feat-676-role-memory-dreaming/`：确立了早期 `<workspace>/.nanoassistant/` 布局、共享工作区互斥以及启动拷贝内置 Skill 的实现；本 unit 将其系统性升级为三平面目录与全 runtime 对等 Worker 基线。

## 架构总览

本设计将原先混杂在 `<workspace>/.nanoassistant/` 中的资产与状态重塑为**三平面磁盘布局**，并在运行时通过**统一能力基线**消除 DSH Worker 与外部 CLI Worker 的不对称。

```mermaid
flowchart LR
  subgraph WS["平面 1: Workspace (用户代码仓或默认工作台)"]
    AG["AGENTS.md / CLAUDE.md"]
    PS[".agents/skills/ (可写, 纯净)"]
    CS[".claude/skills/ & .codex/skills/ (只读兼容)"]
  end

  subgraph HOME["平面 2: Agent Home (~/.nanoassistant/agents/<agentId>/)"]
    RL["ROLE.md & HEARTBEAT.md"]
    MEM["memory/ (独立 .git) & memory-backups/"]
    MNT["maintenance/ (documents, dreaming, skill-state/)"]
    PLG["plugins/ (Agent 专属 Cordis profile)"]
    WF["workflows/"]
  end

  subgraph HOST["平面 3: 用户全局 & 节点宿主"]
    GS["~/.agents/skills/ (可写, 纯净)"]
    BS["~/.nanoassistant/builtin-skills/{root,shared,personal}/"]
    NP["~/.nanoassistant/plugins/plugins.json (节点共享扩展)"]
    CFG["~/.nanoassistant/config.yaml & .dsh-runtime/"]
  end

  ROOT["主 Agent (DSH Root)"]
  DSHW["DSH Worker (runtime=dsh)"]
  CLW["外部 CLI Worker (codex / claude / agy)"]

  ROOT -->|"全读写"| HOME
  ROOT -->|"root + shared (+personal)"| BS
  ROOT -->|"读写"| PS
  ROOT -->|"读写"| GS
  ROOT -->|"共享"| NP

  DSHW -->|"只读 shared (+personal)"| BS
  DSHW -->|"读写"| PS
  DSHW -->|"读写"| GS
  DSHW -->|"Agent+节点插件"| PLG
  DSHW -->|"Agent+节点插件"| NP

  CLW -->|"读 shared (+personal)"| BS
  CLW -->|"原生/driver 发现"| PS
  CLW -->|"原生/driver 发现"| GS
  CLW -.->|"nano-tools MCP -> 冻结派工审批+执行"| PLG
  CLW -.->|"nano-tools MCP -> 冻结派工审批+执行"| NP
```

## 关键决策

### 1. 引入独立 `agentHome`（`~/.nanoassistant/agents/<agentId>/`），全链路解耦沙箱、审批、共享角色与预览

- **决定**：
  1. **配置与路径归口**：在 `AgentConfiguration` 新增 `agentHome?: string`（由 `NodeConfiguration.agentHome(agentId)` 解析为 `join(ownerRoot, 'agents', agentId)`），将 `ROLE.md`、`HEARTBEAT.md`、`memory/`（含独立 `.git`）、`memory-backups/`、`memory-legacy/`、`maintenance/`（含 `documents.json`、`dreaming-state.json`、`dreaming/`、`task-summaries/`、`skill-state/`）、`plugins/`、`workflows/` 全部锚定在 `agentHome`。彻底停止向 `<workspace>` 写入 `.nanoassistant/` 或改写宿主 `.git/info/exclude`。
  2. **沙箱与 Auto 审批适配**：
     - `roleDocument(fs, agentHome, ...)` 与 `MemoryDocuments.open(agentHome, ...)` 将 `fs.writeText` 的 `workspaceRoot` 传参从 `workspace` 改为 `agentHome`（经 `realpath` 与 symlink 逃逸校验）；
     - `buildPolicy(config, cwd, agentHome)`（`policy/rules.ts`）接收 `agentHome`，将 `<nano_workspace_config_dir>`（并新增别名 `<nano_agent_home>`）映射为 `agentHome`；`cc-2.1.267-nano-v1/defaults.json` 第 16 条（Memory Directory）与第 18 条（Role Agreement）自动落到 `${agentHome}/memory/` 与 `${agentHome}/ROLE.md`；
     - `file-approval.ts`（`workspaceFileAllowed` / `codexFileAllowed`）仍将普通文件快速放行限定在 `workspaceRoot`（不放开整个 `agentHome`，防止绕过 `plugin_manager` 直接篡改 `agentHome/plugins/`），主 Agent 编辑自身 `ROLE.md` / `HEARTBEAT.md` 在 Auto 规则下经既有 `Role Agreement` / `Memory Directory` 与显式主会话白名单放行；DSH 文件沙箱仅向主 Agent 开放 `agentHome/{ROLE.md,HEARTBEAT.md,memory/}` 写入边界，所有 Worker 仍严格禁入 `agentHome`；
     - `document-memory.ts:258` 的直接写盘守卫改为校验 `documents.root`（`agentHome/memory`）与 `join(agentHome, 'maintenance')`，不再仅匹配字符串 `.nanoassistant`。
  3. **彻底解除共享 Workspace 互斥**：
     - `apps/node/src/configuration.ts` 用 `roleHome(agentId)` / `creationRoleHome(candidate)` 替代 `exclusiveRoleWorkspace`：只要 `memoryMode !== 'legacy'` 即返回 `agentHome(agentId)`，**不再因多个 Agent 共享 `workspace_root` 返回 `null`**；
     - 同步改造 `apps/node/src/main.ts:689, 950, 1001`、`packages/dsh-integration/src/index.ts:712-718`（`configuration.role` 按 `agentHome` 校验与读写）与 `packages/product-contracts/src/runtime-control-rpc.ts:81`（参数由 `workspace` 升级为 `agentHome`，兼容旧字段名回退）；
     - `DocumentMemory.forConfig`（`document-memory.ts:315`）唯一性锁键由 `workspace` 改为 `agentHome`，`rolePath` 改读 `join(agentHome, 'ROLE.md')`；
     - `apps/im-server/src/control.ts:172, 308` 移除同节点同 `workspace_root` 的 `workspace_already_assigned` 冲突拦截（`control-routes.ts:286` 仅保留对旧节点返回该错误码的只读错误映射以便向后兼容）。
  4. **`preview()` 与 `catalog()` 的 `agentHome` 只读透传与隔离（`index.ts:657`）**：
     - 当 `configuration.catalog` / `configuration.preview` 将 `config.agentId` 改写为临时 `preview-<uuid>` 时：
       - **既有 Agent**（`!freshDefaultWorkspace` 且传入了真实 `config.agentHome`）：保留原 `config.agentHome` 只读透传（禁止从 `previewId` 重新拼接），确保能力目录与提示词预览读到真实 `ROLE.md`、插件与工作流，同时预览进程以只读方式不初始化新目录；
       - **新建 Agent**（`freshDefaultWorkspace === true` 或尚无 `agentHome`）：使用检查沙箱内的临时空 `agentHome`，绝不在 `~/.nanoassistant/agents/` 提前建目录或串读其他 Agent。
  5. **周边模块接缝全补齐**：
     - **Agent 删除（`configuration.ts:311-346` & `main.ts:1137-1157`）**：`removeAgent` 在停止目标 Agent 会话与卸载其插件后，原子 rename+rm 删除其独占的 `~/.nanoassistant/agents/<agentId>/`；`exclusiveWorkspace()` 将 `join(ownerRoot, 'agents')`、`join(ownerRoot, 'builtin-skills')`、`join(ownerRoot, 'plugins')` 纳入重叠保护，永不误删共享/外部代码仓；
     - **`WorkflowCatalog`（`workflow/catalog.ts` & `workflow/engine.ts`）**：`WorkflowEngine.catalog(parent)` 从 `AgentConfiguration` 读取 `agentHome` 注入 `WorkflowCatalog(agentHome, ownerRoot, namespaces)`，扫描顺序为 `join(agentHome, 'workflows')` → `join(ownerRoot, 'workflows')`，`save(..., 'project')` 写入 `join(agentHome, 'workflows')`，不再扫描或写入 `<workspace>/.nanoassistant/workflows/`；
     - **`HEARTBEAT.md`（`main.ts:624, 683` & `heartbeat.ts:94, 108`）**：`main.ts` 改为按 `agent_id` 定位 `agentHome`（替代按 `workspace_root` 反查的 `workspaceAgent`）；`Heartbeat` 接收每 Agent 的 `agentHome`，读取 `join(agent.agentHome, 'HEARTBEAT.md')` 并在唤醒提示词中指引读取精确路径 `${join(agent.agentHome, 'HEARTBEAT.md')}`。
- **拒绝备选**：按 canonical git root 哈希分目录（无法隔离共仓的两个 Agent）。

### 2. 定稿 `skillRoots` 契约、纯净双层标准 Skill 目录与 `~/.nanoassistant/builtin-skills/` 三区托管

- **决定**：
  1. **`skillRoots` 精确接口（消除歧义）**：
     ```ts
     export interface SkillRoot {
       path: string;
       source: 'project' | 'global' | 'compat' | 'builtin';
       audience?: 'root_only' | 'shared';
     }
     ```
     - **有序发现优先级**：
       1. `<workspace>/.agents/skills`（`source: 'project', audience: 'shared'`）
       2. `<workspace>/.claude/skills`、`<workspace>/.codex/skills`（`source: 'compat', audience: 'shared'`，只读）
       3. `~/.agents/skills`（`source: 'global', audience: 'shared'`）
       4. `~/.claude/skills`、`~/.codex/skills`（`source: 'compat', audience: 'shared'`，只读）
       5. `~/.nanoassistant/builtin-skills/root`（`source: 'builtin', audience: 'root_only'`）——**仅挂载给主 Agent**
       6. `~/.nanoassistant/builtin-skills/shared`（`source: 'builtin', audience: 'shared'`）
       7. （仅 PA）`~/.nanoassistant/builtin-skills/personal`（`source: 'builtin', audience: 'shared'`）
     - 不再扫描 `<workspace>/.nanoassistant/skills/` 或 `~/.nanoassistant/skills/`，不设立单独的 Agent 私有 Skill 目录。
  2. **内置 Skill 统一托管三区**：`syncBuiltinSkills(join(ownerRoot, 'builtin-skills'))` 使用文件锁 + 临时 staging 目录 + 原子目录替换（不依赖 Windows 管理员 symlink 权限），将 7 个 `ROOT_ONLY_BUILTIN_SKILLS`（`nano-memory`、`nano-proactive-care`、`nano-role-agreement`、`nano-agent-creation`、`nano-event-source-development`、`nano-ongoing-work`、`nanoassistant-docs`）写入 `root/`，其余 32 个随包内置 Skill 写入 `shared/`，`tripai-skill` 写入 `personal/`。
  3. **修复 `dreaming-agent.ts`、`capabilities.ts` 与 `files.ts` 联动**：
     - `dreaming-agent.ts:69-70` 改为优先查找 `skillRoots.find(r => r.source === 'builtin' && r.audience === 'root_only')?.path`（回退查找任意含 `nano-memory/SKILL.md` 的 `source === 'builtin'` 根），确保稳定定位 `nano-memory/SKILL.md`；
     - `apps/node/src/capabilities.ts:79-85`：
       - `source_group`: `skill.source === 'project' ? 'workspace' : skill.source === 'compat' ? 'compatibility' : 'global'`（将 `builtin` 映射至现有 `global` 分组，保持 Web/Desktop/iOS 三组 UI 零破坏，不额外向普通用户暴露 `root_only` 内部术语）；
       - `default_on`: `skill.source === 'global' || (skill.source === 'builtin' && isDefaultOnBuiltin(skill.name, agent))`，其中 `isDefaultOnBuiltin` 对除按角色/模式门控外的**全部内置 Skill 返回 `true`**（`nano-role-agreement` 需非 legacy 记忆；`nano-proactive-care` 与 `nano-event-source-development` 需 `mode === 'global'`；`tripai-skill` 需 `!!agent?.personal`），彻底防止 ~34 个内置 Skill 在新建 Agent 时掉出默认启用集合；
     - `packages/dsh-integration/src/knowledge/runtime.ts:269` 保持不把只读 `source === 'builtin'` 纳入自动编辑/归档，但允许记录使用频次只读统计（写入 `agentHome/maintenance/skill-state/`，永不写进 `builtin-skills/`）；
     - `KnowledgeFiles`（`files.ts`）将 `this.skillRoot` 更新为 `join(workspace, '.agents', 'skills')`，`globalSkillRoot` 更新为 `join(homedir(), '.agents', 'skills')`，并将 `.usage.json` / `.curator_state.json` / `.archive/` 全部外置到 `join(agentHome, 'maintenance', 'skill-state', `${sha256(realpath(root))}.json`)`（同步修正 `files.ts:155` 使用新 `this.skillRoot`）；
     - `skill_manage` 工具 `scope` 改为 `['project', 'global']`（默认 `'project'`；运行期兼容旧调用传入 `'agent'` 映射至 `'project'`）。

### 3. 移除 `<workspace>/.nanoassistant/config.yaml`，明确区分 Agent 插件与节点共享插件

- **决定**：
  1. `apps/node/src/approval.ts` 与 `apps/node/src/configuration.ts` 不再读取 `<workspace>/.nanoassistant/config.yaml`，审批与知识演化配置统一来自节点 `~/.nanoassistant/config.yaml` 与 Agent 配置。
  2. **明确两层插件加载实现（不再混用）**：
     - **节点共享插件（`~/.nanoassistant/plugins/plugins.json`）**：继续由 `extensions.ts` 的 `mountExtensions(this.host, manifest)` 加载声明式共享插件（若 `~/.nanoassistant/plugins/plugins.json` 不存在且旧 `~/.nanoassistant/plugins.json` 存在则由启动迁移迁入）；`ConfigurationScopes.attachPreset` 在首次调用 `mountExtensions(this.host, ...)` 前后对 `this.host.tools.schemas()` 做差集，精确记录 `globalPluginTools: ReadonlySet<string>`；
     - **Agent 私有插件（`~/.nanoassistant/agents/<agentId>/plugins/`）**：由 `WorkspaceExtensions`（内部 owner 键改为 `agentHome`）维护完整 Cordis profile（`package.json`、`cordis.patch.yml`、`node_modules/`、`nano-tool-owners.json`），以及若迁移自旧工作区声明式扩展时的 `join(agentHome, 'plugins', 'plugins.json')`（同样 diff 记录为该 Agent 的插件工具）；
     - `ConfigurationScopes.maintain` 维护空闲锁由按 `workspace` 改为按 `agentId`，不再阻塞同 workspace 的其他 Agent。

### 4. DSH Worker 与外部 CLI Worker 能力 100% 对齐（单次审批链 + 冻结轮次插件桥 + 全端 Skill 发现）

- **决定**：
  1. **DSH Worker `computer_use` 单次审批执行链与完整 Seat 生命周期**：
     - 移除 4 处 CLI-only 限制：`agent-config.ts:210-211`（移除 `hasCliRuntime` 门控）、`policy.ts:426`（移除 `computer_use_requires_cli_worker` 拒绝）、`manager.ts:551`（`start` 路径）、`manager.ts:994`（`control` 的 `send` 续派路径）。
     - **无重入、单次审批执行链**：
       - 在 `ComputerHost` 新增 `hasWorkerSeat(workerId: string): boolean` 与 `workerSeat(workerId: string): Seat | undefined`；
       - `ComputerHost.prepare(exec)` 识别两种调用者：① `const seat = this.calls.get(exec.callId)?.seat ?? this.workers.get(exec.agent.id)`（外部 CLI 通过 `callWorker` 映射，DSH Worker 直接按 `exec.agent.id` 命中已绑定的 `Seat`）；② 若未命中则走原有 root `this.roots` 路径。命中 `workerSeat` 时，校验 `this.enabled(seat.root)` 与 `seat.request` 有效，直接以 `seat` 准备并返回 `host_observation`；
       - `NanoApproval.review`（`approval.ts:182-196`）在 `exec.name === 'computer_use'` 且调用方为已绑定 `workerSeat` 的 DSH Worker 时，按 `seat.root` 的主人授权背景和该 Worker 继承/绑定的证据完成一次 `classifyAction`（Global 模式下与外部 CLI Worker 及 `docs/specs/gateway/tool-approval.md:214` 完全一致，未自动放行时返回结构化阻断原因给调用方 Worker，不发审批卡、不走无人值守 fallback）；
       - `ComputerHost.execute(exec)` 直接消费 `this.prepared.get(exec.token)` 执行浏览器/桌面动作——**全程单次 `prepare`、单次 `NanoApproval.review`、单次 `execute`，绝不重入 `root.ctx.tools.execute`**。
     - **DSH Worker Seat 生命周期（`LocalWorkers` 内置 `dshSeats = new Map<string, () => void>()`）**：
       - `start(runtime='dsh', computerRequestRef)`: 调用 `bindWorker(root, workerId, ref, signal)` 存入 `dshSeats`，attach 时刷新 `ToolSelection`；
       - `control(action='send')` 对 DSH Worker：若传了新 `computer_request_ref`，先释放旧 seat 再 `bindWorker` 新 seat 并调用 `ToolSelection.update(agentId)`；**若未传 `computer_request_ref`，立即释放旧 seat 并调用 `ToolSelection.update(agentId)`**，保证单次委派回收语义与外部 CLI 一致；
       - `subagent/end`、turn 终态、`control(action='stop')`、`stopRoot`、`close(workerId)`、`revokeAgent(agentId)`、进程重启恢复：一律立即释放 `dshSeats` 中的 seat 并刷新 `ToolSelection`；
       - `ToolSelection.refresh(agent, state)`：对 `globalWorkRole(agent, state.config) === 'worker'`，仅当 `this.ctx.nanoComputer.hasWorkerSeat(agent.id)` 为 `true` 时不禁用 `computer_use`；普通二级 subagent 仍恒禁用。
  2. **外部 CLI Worker `nano-tools` 动态 MCP Bridge（零跨根越权 + 冻结派工审批 + 三家 CLI 协议闭合）**：
     - **精确导出工具公式**：
       `exportedPluginTools(agentId, config) = (agentPluginTools(agentId) ∪ globalPluginTools) ∩ ToolSelection.selection(config, allToolNames) \ (contextTools ∪ nativeDefaults ∪ mainAgentExclusiveTools)`
       - 显式剔除 `contextTools`（`new_context`、`notes`、`history`、`get_context_remaining`，严禁外部 CLI 跨根操纵主 Agent 上下文窗口！）、全部 DSH 原生基础工具（`nativeDefaults`）以及全部主 Agent 专属工具（`inbox`、`conversations`、`read_messages`、`search_messages`、`threads`、`download_attachment`、`send_message`、`send_user_message`、`memory`、`memory_maintenance`、`agent_creation`、`events`、`propose_event_source`、`plugin_manager`、`workflow`、`cordis_inspect_list`、`cordis_inspect_query`、`delegate_worker`、`read_worker`、`personal_sources`、`schedule_*`、`task_graph`、`computer_use`、`run_code`）；
       - 与 `plugin_manager` 白名单关系和 DSH Worker 完全一致（`ToolSelection.selection`：`allow !== undefined && !allow.includes('plugin_manager')` 时不自动并入私有插件工具，显式列名的除外）。
     - **冻结派工轮次审批（与 `NanoApproval.bindWorker` 一致）**：
       - 在 `LocalWorkers.activate` 派工瞬间，由 `NanoApproval` 捕获冻结的 `WorkerDispatchContext`（`dispatch` 轮次序号、`interactive` / `unattended` / `externalEvent` 标志、`humanEvidence`、`ask` 主人审批卡回调，绝不读取派工后可能漂移的 `root` 最新轮次）；
       - 当外部 CLI Worker 调用 `nano-tools` 工具 `T` 时：
         1. 宿主实时重检 `T ∈ exportedPluginTools(agentId, liveConfig)`（配置热撤回或禁用插件后立即拒绝）；
         2. 宿主调用 `NanoApproval.reviewWorkerPluginCall(root, row, dispatchContext, T, args, signal)`：依次检查 `dangerouslySkipPermissions`、`alwaysAllowTools`、Auto 分类器（携带 `agentHome/ROLE.md` 与冻结派工证据）；若分类器升级为 `ask`——`interactive` 轮次经 `ask` 回调向主人发送 Worker 审批卡（与外部 CLI 原生工具审批卡一致），`externalEvent` 轮次 fail-closed 拒绝，`unattended` 轮次按 `unattendedFallback` 处理；
         3. 审核放行后，宿主直接调用该插件工具的底层 `handler.execute(args, workerScopedExec)`（不重走 `root` 的 `tools/pre-execute`），将结果渲染为 `ContentBlock[]` 返回。
     - **动态 MCP 协议与三家 CLI 放行闭合**：
       - `workerReportBridge` 扩展可选 `plugins` 参数，生成独立会话密钥 `NANO_WORKER_TOOLS_KEY`（仅经子进程 `env` 传入，绝不进 `argv`），以 `node <report-bridge.js> --tools-mcp <socketPath>` 启动（`argv` 不含工具 schema，规避 Windows 命令行长度限制）；
       - stdio MCP server 收到 `tools/list` 时经本地 Unix socket 发送 `{ op: 'list_tools', key }` 拉取完整工具声明；收到 `tools/call` 时发送 `{ op: 'call_tool', id, key, tool, args }`；
       - `hostedWorkerMcp(parent, computer, plugins)` 新增 `{ server: 'nano-tools', launch: plugins.launch, tools: plugins.toolNames }`（无导出工具时省略）：
         - **Codex**：`mcp_servers.nano-tools` 逐项配置 `tools[name] = { approval_mode: 'approve' }`；
         - **Claude**：存在 `plugins` / `computer` / `batch` 或指令超过 4 KiB 时，一律将 `mcp.json` 与 `prompt.txt`（`--append-system-prompt-file`）写入 `0o600` 临时目录，并向 `--allowedTools` 追加所有 `mcp__nano-tools__<name>`；
         - **Antigravity**：`identifyHostedAcpTool` 沿 `hosted` 数组天然把 `mcp_nano-tools_<name>` 及 `{ ServerName: 'nano-tools', ToolName: name }` 识别为 `'bound'`。
  3. **外部 CLI Worker Skills 对齐与长度/禁用边界**：
     - `LocalWorkers` 从已过滤的 Skill 目录（应用 `config.skillSelection`，排除 `audience === 'root_only'` 与 `skill-creator`）构造紧凑单行索引（`- <name>: <short_desc> (<abs_path>)`，总预算上限 8 KiB，超预算按优先级保留并标注余量目录路径，远低于 Antigravity `ANTIGRAVITY_MAX_INPUT_BYTES` 且在 Claude 上走临时指令文件避免 Windows `.cmd` 长度上限）：
       - **Codex & Antigravity**：原生扫描 `<workspace>/.agents/skills/` 与 `~/.agents/skills/`，通过指令索引补充 `~/.nanoassistant/builtin-skills/shared/`（PA 含 `personal/`）；
       - **Claude Code**：对实际存在的目录（先 `existsSync` 检查，**绝不传入不存在的路径**）通过 `--add-dir` 授予 `<workspace>/.agents/skills`、`~/.agents/skills`、`~/.nanoassistant/builtin-skills/shared`（PA 含 `personal`）访问权限（明确该标志授予目录访问权限而非只读，任何越界写操作仍受 Claude 权限提示与宿主 `onPermission` 拦截），并在指令索引中提供上述目录下已启用 Skill 清单；
       - **`explicit_denylist` 平台边界声明**：Codex 与 Antigravity 在进程级原生扫描 `.agents/skills/`，无法在文件系统层屏蔽单个禁用项；对 `explicit_denylist` 中的禁用 Skill，在 `developerInstructions` 中显式注入禁用声明要求不加载/不遵循，同时在设计文档与契约中明确该原生 CLI 扫描边界。

### 5. 存量数据幂等迁移（含 `~/.nanoassistant/skills/` 用户 Skill 与 `plugins.json`）

- **决定**：
  - 在 `apps/node/src/agent-home-migration.ts` 实现启动前一次性幂等迁移（加载 `config.yaml` 后、启动 DSH host 前）：
    1. **节点全局层迁移**（收据 `~/.nanoassistant/.layout-migrated-v1`）：
       - 若 `~/.nanoassistant/plugins.json` 存在且 `~/.nanoassistant/plugins/plugins.json` 不存在，复制至 `~/.nanoassistant/plugins/plugins.json`（保留原路径备份）；
       - 扫描 `~/.nanoassistant/skills/` 中名称**不属于随包内置集合**的所有用户自装/自建 Skill 目录，复制到 `~/.agents/skills/`（目标同名已存在则跳过不覆盖），并将迁移清单记录在收据中；旧 `~/.nanoassistant/skills/` 归档备份至 `~/.nanoassistant/backups/legacy-global-skills-<ts>/`。
    2. **每 Agent 私有层迁移**（收据 `~/.nanoassistant/agents/<agentId>/.migrated-v1`）：
       - 若 `<workspace>/.nanoassistant/` 存在且尚未有收据：逐项复制 `ROLE.md`、`HEARTBEAT.md`、`memory/`（含 `.git`）、`memory-backups/`、`memory-legacy/`、`maintenance/`、`dsh-plugins/`（至 `plugins/`）、`plugins.json`（至 `plugins/plugins.json`）、`workflows/` 到 `agentHome/`（已存在目标不覆盖）；
       - 若存在旧 `<workspace>/.nanoassistant/config.yaml`，记录警告日志并将原件拷贝至 `agentHome/maintenance/legacy-workspace-config.yaml.bak` 供运维核对（不再加载）；
       - 将 `<workspace>/.nanoassistant/skills/` 中非内置用户 Skill 复制至 `<workspace>/.agents/skills/`（同名不覆盖），在收据中记录 `copied_project_skills` 列表（便于回滚精确清理）；将原 `.usage.json` / `.curator_state.json` 重算为新 `<workspace>/.agents/skills/` 的 canonical path hash 后写入 `agentHome/maintenance/skill-state/`；
       - 写入 `agentHome/.migrated-v1` 收据；
       - 仅当引用该 `<workspace>` 的**所有已配置 Agent** 均已拥有 `.migrated-v1` 后，才将 `<workspace>/.nanoassistant/` 整体移至 `~/.nanoassistant/backups/legacy-workspace-migration/<hash>-<ts>/`，备份并移除宿主 `.git/info/exclude` 中的 `.nanoassistant/` 注入行。

## 接口与数据流

### 主流程时序：DSH 与外部 CLI Worker 能力对齐

```mermaid
sequenceDiagram
  participant Owner as Owner (IM/Feishu)
  participant Root as Main Agent (DSH Root)
  participant LW as LocalWorkers
  participant CH as ComputerHost
  participant AP as NanoApproval
  participant BR as workerReportBridge (MCP)
  participant WK as Worker (DSH / Codex / Claude / Agy)

  Owner->>Root: 发起任务（含电脑操作或插件能力）
  Root->>LW: delegate_worker(start|send, runtime?, computer_request_ref?)
  alt 传了 computer_request_ref
    LW->>CH: bindWorker(root, workerId, ref) — DSH 与 CLI 统一绑定
  else send 未传 computer_request_ref
    LW->>CH: 立即释放既有 worker seat + 刷新 ToolSelection
  end
  alt runtime == "dsh"
    LW->>WK: startActivation (shared+personal builtin + .agents/skills + Agent/节点插件)
    WK->>AP: tools/pre-execute (computer_use)
    AP->>CH: prepare(exec) — 直接命中 workerSeat(agent.id)，不重入 root
    AP->>AP: 单次审批判定 (Global return_to_agent)
    AP-->>WK: allow
    WK->>CH: execute(exec) — 消费 prepared 动作并返回结果
  else runtime in ["codex", "claude", "antigravity"]
    LW->>AP: 捕获冻结派工轮次上下文 (WorkerDispatchContext)
    LW->>BR: 启动本地 socket + MCP (nano-parent, 可选 nano-computer, 可选 nano-tools)
    LW->>WK: 启动 CLI (env 密钥 + --add-dir/指令索引暴露 shared builtin 与 .agents/skills)
    WK->>BR: MCP tools/list & tools/call (nano-tools)
    BR->>AP: 实时重检白名单 + 冻结派工审批 (interactive 走审批卡 / externalEvent fail-closed)
    AP-->>BR: allow
    BR->>Root: 直接调用插件 handler.execute (排除 contextTools 与主 Agent 工具)
    BR-->>WK: 返回工具结果
  end
```

### Agent Context 影响与模型可见文案同步清单

- **Consumer**：Global/PA 主 Agent、SingleThread 主 Agent、DSH 一级/二级 Worker、外部 CLI 一级 Worker（Codex / Claude / Antigravity）、Dreaming 维护 Agent。
- **Context Lifecycle & Cache Prefix**：
  - 静态提示词段与 `delegate_worker` 工具参数 schema 不含逐轮动态值，保留主会话前缀缓存；
  - Root 挂载 `builtin-skills/{root,shared}`（PA 含 `personal`）；DSH Worker 仅挂载 `builtin-skills/shared`（PA 含 `personal`），物理剔除 7 个 `root_only` Skill；外部 CLI Worker 启动时按字典序一次性注入紧凑 `shared` Skill 索引与禁用声明。
- **必须同步的模型可见代码文案（6 处）**：
  1. `packages/dsh-integration/src/workspace-tools.ts:86`：`plugin_manager` 工具描述将“Changes affect every Agent sharing this workspace”改为每 Agent 私有插件语义；
  2. `packages/dsh-integration/src/policy/sources.ts:37`：`reviewSourceInstructions` 将 `.nanoassistant/ROLE.md` 更新为该 Agent 的 `ROLE.md`（`agentHome`）；
  3. `packages/dsh-integration/src/policy/approval.ts:311`：注入 `role_agreement` 的 `source` 字段更新为 `ROLE.md`（实际 `agentHome` 来源）；
  4. `packages/dsh-integration/src/features/skill-creation.ts:17, 20`：`skill_manage` 描述与 `scope` 枚举说明从 `agent or global scope` 改为 `project (<workspace>/.agents/skills) or global (~/.agents/skills)`；
  5. `packages/personal-assistant/src/heartbeat.ts:108`：Heartbeat 唤醒提示词从 `Read .nanoassistant/HEARTBEAT.md if it exists (workspace context)` 改为读取 `agentHome/HEARTBEAT.md` 真实路径；
  6. `packages/dsh-integration/src/features/memory-curation.ts:37`：旧 `memory` 工具描述路径从 `.nanoassistant/memory-legacy/... under this workspace` 更新为 `agentHome/memory-legacy/...`。
- **必须同步的随包内置 Skills（6 组）**：
  1. `packages/personal-assistant/assets/skills/nano-plugin-development/SKILL.md` & `references/bundle.md`（移除 `.nanoassistant/dsh-plugins` 与共享 workspace 描述，改为每 Agent 私有插件）；
  2. `packages/personal-assistant/assets/skills/nano-memory/SKILL.md`（更新记忆目录归属说明，不再指 `<workspace>/.nanoassistant/memory`）；
  3. `packages/personal-assistant/assets/skills/nano-role-agreement/SKILL.md`（更新 `ROLE.md` 位于 Agent 私有目录）；
  4. `packages/personal-assistant/assets/skills/nano-agent-creation/SKILL.md`（更新 `initial_role` 落盘至 Agent 私有 `ROLE.md`）；
  5. `packages/personal-assistant/assets/skills/nano-ongoing-work/SKILL.md`（更新 `HEARTBEAT.md` 路径与无 `.nanoassistant/` 提示）；
  6. `packages/personal-assistant/assets/skills/nanoassistant-docs/SKILL.md` & `references/{overview,getting-started,skills-tools-memory,automation,troubleshooting,web-im-and-agents}.md`（全面同步三平面目录、`.agents/skills/`、`~/.nanoassistant/builtin-skills/`、每 Agent 插件、共仓角色编辑与全 runtime 对齐的 `computer_use`），并核对 `cua-driver/NANO.md` 无过时 CLI-only 表述。

## 五端对齐矩阵

| 平台 | 处置方式 | 说明与验证投影 |
|---|---|---|
| `Web` | `native-sync` | ① `src/IM/frontend/src/features/settings/agents/skill-source-selector.tsx` 更新缺省路径回退（识别 `/.agents/skills/` 与 `/.nanoassistant/builtin-skills/`）；② 同步 `src/IM/frontend/src/i18n/{zh,en}.json` 中 `agents.plugins.scopeHelp`、`providedByPluginGeneric`、`pluginRequiresManagerGeneric`，移除“同 workspace 的其他 Agent 共享”旧表述，改为每 Agent 独立插件语义；③ 验证设置页内置 Skill（`global` 组）与共仓双 Agent 角色编辑正常（投影至 M1 `[worker]` 与 `[reviewer]`） |
| `Desktop (macOS)` | `shared` | 桌面主窗口复用 Web 前端，Rust 宿主无 `<workspace>/.nanoassistant/` 硬编码；macOS 下验证 `~/.nanoassistant/builtin-skills/` 短路径无空格脚本可执行且升级不损既有数据（投影至 M1 `[worker]`） |
| `Desktop (Windows)` | `shared` | 桌面主窗口复用 Web 前端；Node 侧 `builtin-skills` 同步采用文件锁 + 原子目录替换（不依赖管理员 symlink 权限），外部 CLI `claude` 采用 `0o600` 临时 `mcp.json` 与 `prompt.txt` 规避 `.cmd` 命令行长度上限；单测覆盖 Windows 路径分隔符与 batch 驱动行为（投影至 M1 & M2 `[worker]`） |
| `iOS` | `native-sync` | ① 同步更新 `src/IM/ios/NanoIM/Features/Agents/AgentModels.swift` 中 `skillGroup` 缺省回退路径规则；② 同步更新 `src/IM/ios/NanoIM/Features/Agents/CapabilitySelection.swift` 中插件作用域说明文案（每 Agent 独立而非共享 workspace）；③ 回归共仓 Agent 角色编辑与设置页分组展示（投影至 M1 `[worker]`） |
| `Node (macOS / Windows / Linux)` | `native-sync` | 核心变更落点：三平面目录、`agentHome`（含沙箱/审批/删除/Workflow/Heartbeat/Preview）、`builtin-skills` 三区托管与 `default_on` 投影、存量幂等迁移器、DSH `computer_use` 单次审批席位、外部 CLI `nano-tools` 动态 MCP 桥与冻结派工审批、Skill 发现对齐（投影至 M1 & M2 全部 `[worker]` / `[reviewer]` 标准） |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| **G1: 代码、契约与 Context 综合审查** | 实现是否准确闭合 `spec.md` 与 `design.md`（含 DSH 单次审批链、`nano-tools` 排除 `contextTools` 与冻结派工审批、`agentHome` 沙箱与 `preview()` 隔离、多 Agent 共仓与删除）；随包内置 Skills（6 组）与 6 处代码文案及 Root/Worker 实际可见 Context 是否一致无漂移；delta-spec 归并是否保留全部仍适用 canonical Scenarios | `change-code-review` + `agent-context-review`（M1/M2 完成后合并执行一次综合审查） | 核对 diff、契约依赖测试、全量单测与 Context 快照断言、五端对齐检查与 `docs-check` 结果 |
| **G2: 隔离真实运行旅程验收** | 真实隔离栈下：① 多 Agent 共用 Git 仓库零污染、独立编辑角色/记忆/插件，且永久删除其一不影响另一个与代码仓；② 标准 `.agents/skills/` 与 `~/.nanoassistant/builtin-skills/` 隔离及脚本执行；③ 存量 `<workspace>/.nanoassistant/`（含共仓）与 `~/.nanoassistant/skills/` 迁移、重试幂等与失败恢复；④ 仅启用 DSH 时 `computer_use` 授权/单次回收、外部 CLI 经 `nano-tools` 调用插件工具与审批/撤权、主 Agent 专属工具硬隔离 | `product-journey-review`（M2 集成完成后使用同一隔离运行现场一次验收） | 使用隔离 worktree 节点 + 临时 Git 仓库 + 可控 CLI stub（及本机可用真实 CLI 若已登录）运行端到端旅程，保留脱敏日志与轨迹证据 |

## 契约层增量 (delta-spec)

- **`docs/specs/gateway/agent-capabilities.md`** → [specs/gateway/agent-capabilities.md](specs/gateway/agent-capabilities.md)：修改 10 项 Requirements（保留全部仍适用 canonical Scenarios，并补齐 `Skill 维护工具` 与 `无摘要换窗` 冲突条款）：`computer_use` 全 runtime 对齐、内置 Skill 独立托管与 `root_only/shared` 隔离、两层标准 `.agents/skills/` 发现与写入、每 Agent 与节点两层插件、`agentHome` 记忆与 `ROLE.md` 解耦、以及全 runtime Worker 能力对称与主 Agent 专属工具硬隔离。
- **`docs/specs/gateway/service-lifecycle.md`** → [specs/gateway/service-lifecycle.md](specs/gateway/service-lifecycle.md)：修改 3 项 Requirements（完整保留既有场景）：三平面目录边界、`HEARTBEAT.md` 归入 `agentHome`、永久删除清理 `agentHome` 且保留共享/外部代码仓。
- **`docs/specs/gateway/tool-approval.md`** → [specs/gateway/tool-approval.md](specs/gateway/tool-approval.md)：修改 4 项 Requirements（完整保留既有场景，并补齐 `Codex Auto` 与 `共享宿主操作` 条款）：移除工作区局部 `config.yaml`、角色约定来源更新为 `agentHome/ROLE.md`、`computer_use` 非审批卡退回覆盖 DSH 与外部 CLI 两类 Worker、以及外部 CLI `nano-tools` 走冻结派工审批链路。
- **`docs/specs/gateway/global-agent.md`** → [specs/gateway/global-agent.md](specs/gateway/global-agent.md)：修改 1 项 Requirement（完整保留既有场景）：移除默认首选为 DSH 时附带 `computer_request_ref` 即被拒绝的旧条款，与全 runtime `computer_use` 对齐一致。
- **`docs/specs/im/agents-nodes.md`** → [specs/im/agents-nodes.md](specs/im/agents-nodes.md)：修改 4 项 Requirements（完整保留既有场景，并补齐 `Agent 创建` 共仓允许与 `插件页` Agent 独占语义）：解除同节点共享 canonical workspace 互斥、解除共仓角色编辑禁用、插件页改为每 Agent 独占说明、内置 Skill 保留在 `global` 分组。
- **`docs/specs/im/web-chat-ux.md` / `desktop-client.md`**：`no spec delta`，沿用既有 `source_group` 与按 `agent_id` 读写配置交互。

## 风险与回退

- **迁移中断或共仓抢删风险**：多 Agent 共享旧 `<workspace>/.nanoassistant/` 时，先为每个 Agent 独立复制并写 `agentHome/.migrated-v1`，全部关联 Agent 均完成收据后才将源目录归档至 `~/.nanoassistant/backups/legacy-workspace-migration/`；支持中断重跑幂等，回滚按收据精确还原。
- **跨根越权与漂移轮次误审风险**：`nano-tools` 显式剔除 `contextTools` 与所有主 Agent 专属工具，不走 `root` 实时轮次而是走派工瞬间冻结的 `WorkerDispatchContext` 审批，且调用时实时复检白名单。
- **DSH Worker `computer_use` 残留席位风险**：在 `send`（无 `computer_request_ref`）、`subagent/end`、`stop`、`stopRoot`、`revokeAgent` 与重启恢复 6 条路径上全部强制释放 `dshSeats` 并刷新 `ToolSelection`。
- **内置 Skill 拆分触发 `default_on` 或 Dreaming 失效**：通过 `skillRoots[].audience` 明确区分 `root_only` 与 `shared`，`dreaming-agent.ts` 显式定位 `root_only` 内置目录，`capabilities.ts` 为全部默认启用内置 Skill 保持 `default_on: true`。
- **Claude `--add-dir` 与 Windows 命令行长度限制**：仅对 `existsSync` 为真的目录追加 `--add-dir`；当存在动态插件/电脑 MCP、Windows batch 或指令超过 4 KiB 时，一律将 `mcp.json` 与 `prompt.txt` 落临时 `0o600` 文件。

## 一次性部署迁移

存在一次性生产目录迁移需求，完整范围、前置审计、迁移步骤、回滚闭环与生产只读核对见 [deployment-prompt.md](deployment-prompt.md)。
- **旧状态 → 目标状态**：节点上各 Agent 的 `<workspace>/.nanoassistant/` 资产迁至 `~/.nanoassistant/agents/<agentId>/`，旧工作区用户 Skill 迁至 `<workspace>/.agents/skills/`，旧 `~/.nanoassistant/skills/` 非内置用户 Skill 迁至 `~/.agents/skills/`，旧 `~/.nanoassistant/plugins.json` 迁至 `~/.nanoassistant/plugins/plugins.json`，随包内置 Skill 统一托管至 `~/.nanoassistant/builtin-skills/{root,shared,personal}/`。
- **执行时机与前提**：仅在 M1 与 M2 实施合入且隔离副本验证通过后，由授权部署 Agent 按 `deployment-prompt.md` 执行；设计阶段不触碰生产。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 E2E 栈（Node + IM Server） | `./scripts/e2e-down.sh` | `./scripts/e2e-up.sh` | 检查 `./scripts/e2e-up.sh` 输出健康状态与隔离 Node `online` |

**Review 驱动方式**:
- 单测与静态校验：`pnpm test`、`pnpm build`、`python3 scripts/docs_check.py`、`python3 scripts/check_platform_parity.py`、`pytest tests/contract/test_runtime_dependency_contract.py`；
- 隔离真实旅程：在隔离 worktree E2E 栈 + 临时 Git 仓库中验证：① 多 Agent 共仓编辑 `ROLE.md`/记忆/插件且删除 Agent A 后 Agent B 与共享仓库完整无损；② `.agents/skills/` 纯净读写与 `~/.nanoassistant/builtin-skills/` 脚本执行；③ 存量迁移幂等与中断恢复；④ DSH `computer_use` 单次授权与无 ref 回收、外部 CLI `nano-tools` 插件调用与冻结审批/撤权、主 Agent 专属工具硬隔离。

**验收前置**: Node.js 24.x、pnpm 11.x、Git；外部 CLI 确定性验收使用本地可控 CLI stub，真机可选本机已登录 `codex` / `claude` / `agy`。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | Agent Home 解耦、标准 Skill 布局与 Builtin 独立托管 | 无 | — | `packages/product-contracts`、`packages/personal-assistant`（`builtin-skills.ts`、`heartbeat.ts`、6 组内置 Skill 同步）、`apps/node`（配置、能力投影、审批、删除、启动与 `agent-home-migration.ts`）、`packages/dsh-integration`（知识/记忆/角色/插件/工作流/Skill 发现与统计外置/沙箱与 `buildPolicy` / `preview()`）、`apps/im-server`（解除 `workspace_already_assigned`）、`src/IM/frontend` & `src/IM/ios`（回退路径与插件独占文案） | **[reviewer]** ① 绑定干净 Git 仓完成角色/记忆/Dreaming/插件/工作流后仓内零 `.nanoassistant/` 且 `.git/info/exclude` 未被改写；② 两 Agent 共用同一目录均可独立保存 `ROLE.md`、记忆、巡检与插件，**永久删除其一后另一 Agent 的 `agentHome`、插件与共享目录完好无损**；③ `<workspace>/.agents/skills/` 与 `~/.agents/skills/` 发现与读写纯净无 `.usage.json`，不再扫 `.nanoassistant/skills/`；④ `~/.nanoassistant/builtin-skills/{root,shared,personal}/` 独立托管不污染用户目录，7 个 `root_only` Skill 对 Worker 不可见、全部默认内置 Skill 在新建 Agent 时仍 `default_on: true`、Dreaming 正常找到 `nano-memory/SKILL.md`、脚本可执行；⑤ 存量 `<workspace>/.nanoassistant/`（含共仓）、`~/.nanoassistant/skills/` 非内置用户 Skill 与 `plugins.json` 迁移完整、重试幂等、中断可恢复；⑥ Web/iOS 插件页展示每 Agent 独占文案且内置 Skill 正常显示在全局组。<br>**[worker]** 全量相关包单测与构建通过（覆盖沙箱/审批对 `agentHome` 放行、`preview()` 既有/新建隔离、迁移幂等与回滚收据、共仓删除回归、Windows 路径与原子同步）；`tests/contract/test_runtime_dependency_contract.py`、`scripts/docs_check.py` 与 `scripts/check_platform_parity.py` 通过；6 处代码文案与 6 组随包内置 Skills 同步完毕。 |
| M2 | DSH 与外部 CLI Worker 能力全对称及主 Agent 硬隔离 | M1 | — | `packages/dsh-integration/src/computer/host.ts`、`packages/dsh-integration/src/local-workers/{manager,drivers,policy,report-bridge,worker-permissions}.ts`、`packages/dsh-integration/src/{agent-config,capabilities,global-mode}.ts`、`packages/dsh-integration/src/policy/approval.ts`、`packages/personal-assistant/assets/skills/cua-driver` & `nanoassistant-docs` | **[reviewer]** ① 仅启用 DSH 的节点上，带有效 `computer_request_ref` 派出的 DSH Worker 经单次审批链正常调用 `computer_use`，后续无 ref 的 `send`、`stop`、`subagent/end` 或撤销时立即收回席位；② 外部 CLI Worker（Codex / Claude / Antigravity）与 DSH Worker 均能通过统一能力面调用当前 Agent 已启用的 Nano 插件工具（不含 `contextTools`），走冻结派工审批（interactive 可弹卡 / externalEvent fail-closed / 热撤权即时阻断）；③ 各类 Worker 均能发现并读取项目/全局 `.agents/skills/` 与 `~/.nanoassistant/builtin-skills/shared/`（PA 含 `personal/`）及脚本，Claude 在 `.agents/skills/` 尚未创建时不启动失败；④ 主 Agent 专属三类工具对所有 Worker 统一不可见且派工无参数开关。<br>**[worker]** DSH `computer_use` 单次审批与 6 路径 seat 回收、外部 CLI `nano-tools` 动态 MCP（`tools/list` + `tools/call` + env 密钥 + `contextTools` 排除 + 冻结派工审批）、三家 CLI driver（含 Claude `existsSync` `--add-dir` 与临时 `mcp.json`/`prompt.txt`）单测与隔离集成测试全绿；`pnpm build`、依赖契约测试与 `docs_check.py` 通过；G1 + G2 审查闭环无遗留问题。 |
