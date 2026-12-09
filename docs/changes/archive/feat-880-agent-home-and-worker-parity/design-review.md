# Design review report

## Round 1

### Metadata

- **Reviewer**: independent `change-design-reviewer` (`f9a7838a-97f4-4c95-8fab-def7d18c46de`)
- **Target**: `docs/changes/feat-880-agent-home-and-worker-parity/`（`spec.md`、`design.md`、`deployment-prompt.md`、`specs/gateway/{agent-capabilities,service-lifecycle,tool-approval}.md`、`specs/im/agents-nodes.md`、`M1/.gitkeep`、`M2/.gitkeep`）
- **review_mode**: `full`
- **mode_reason**: Round 1 首次独立设计审查，覆盖全部冻结设计文档、delta-spec、部署提示词、里程碑及真实代码实现接缝。
- **started_at**: `2026-12-06T03:30:16+09:00`
- **completed_at**: `2026-12-06T03:38:00+09:00`
- **duration**: `7m44s`

### Verdict

**Issues Found** — **4 CRITICAL**, **5 WARNING**（另附 3 条可选 Recommendation）。

---

### Coverage 与证据

本轮按 `change-design-reviewer` 与 `agent-context-review`（设计模式）完整核对了以下维度，所有结论均回到本仓代码、[SPEC.md](../../../../SPEC.md) 及 `docs/specs/` 实证核实：

1. **现状断言核对**：
   - 核实了 `apps/node/src/{configuration,main,capabilities,approval,agent-deletion,capability-requests}.ts`、`packages/dsh-integration/src/{index,agent-config,capabilities,workspace-tools,extensions,global-mode,child-role,agent-context,configuration-inspector,plugin-development,personal-security}.ts`、`packages/dsh-integration/src/computer/host.ts`、`packages/dsh-integration/src/local-workers/{manager,drivers,policy,report-bridge,worker-permissions}.ts`、`packages/dsh-integration/src/policy/{approval,sources,rules,file-approval,codex,cc,codex-context,classifier}.ts`、`packages/dsh-integration/assets/auto/cc-2.1.267-nano-v1/defaults.json`、`packages/dsh-integration/src/knowledge/{files,runtime,role-document,memory-documents,document-memory,dreaming,dreaming-agent}.ts`、`packages/dsh-integration/src/workflow/{catalog,tool,engine}.ts`、`packages/personal-assistant/src/{builtin-skills,heartbeat,configuration}.ts`、`packages/product-contracts/src/{index,runtime-control-rpc}.ts`、`apps/im-server/src/{control,control-routes,agent-creation,agent-settings}.ts` 以及 Web/iOS 前端相关文件。
   - 发现 `design.md` 现状分析虽覆盖了主路径，但遗漏了多个关键阻塞点（`ComputerHost.prepare` 预检、`NanoApproval.route` 对 Global 模式的返回行为、`exclusiveRoleWorkspace` / `roleWorkspace` / `configuration.role` 的共享工作区互斥、`policy/rules.ts` 与 `cc-2.1.267-nano-v1/defaults.json` 的 `.nanoassistant` 自动放行路径、`preview()` 覆盖 `agentId`、`dreaming-agent.ts` 写死 `source === 'builtin'`、`capabilities.ts:80` 的 `default_on` 逻辑、`heartbeat.ts` 路径与提示词），并有两处行号偏差（见 `R1-C1`、`R1-R1`）。
2. **关键决策与架构判断**：
   - **总体架构方向与红线**：不违反 `AGENTS.md` / `SPEC.md` 架构红线（`apps/node` 仍只经 `@nano/dsh-integration/client` 通信，PA/Channels/IM 不 import DSH，不自建第二套 Agent Loop，通过原生 MCP 桥接外部 CLI 工具）。将 Agent 私有数据从 `<workspace>/.nanoassistant/` 迁移至 `~/.nanoassistant/agents/<agentId>/`（`agentHome`）并将项目 Skill 统一到 `<workspace>/.agents/skills/` 方向清晰、职责边界合理。
   - **复用与可落地性**：DSH Worker `computer_use` 方案（`R1-C1`）、外部 CLI `nano-tools` MCP Bridge 方案（`R1-C2`）和 `agentHome` 迁出 `workspace` 后的沙箱/审批/共享 Role 链路（`R1-C3`）在当前真实代码组装下存在根本性断裂，必须补齐闭环后才能进入实施。
3. **用户约束与 `spec.md` 对齐**：
   - `spec.md` 的 8 个核心场景（多 Agent 共享工作区、工作区纯净、个人目录清理与内置 Skill 分层、DSH Worker `computer_use`、外部 CLI Skill/插件/MCP 能力拉齐、兼容期策略、生产迁移与回滚）均在 `design.md` 有对应小节，但其中场景 1（共享工作区下的 `ROLE.md`/Memory）、场景 4（DSH Worker `computer_use`）、场景 5（外部 CLI 工具权限与审批复用）在设计落地上尚未闭合；且存在与 `docs/specs/im/agents-nodes.md` 既有规则冲突未同步声明的情况（见 `R1-C4`）。
4. **Agent Context 设计模式核查（`agent-context-review`）**：
   - 逐项核对了模型可见的系统提示词、工具描述、内置 Skill 注入、审批拒绝反馈与 Heartbeat 提示词。发现多处仍引用 `.nanoassistant/` 或“工作区共享插件 / `agent`/`global` scope”的模型可见文本未纳入改造清单（见 `R1-W4`），以及外部 CLI `nano-tools` 未排除 `dsh-agent-context` 工具导致跨根上下文越权的风险（见 `R1-C2`）。
5. **前端体验与原型边界判断**：
   - 核对了 `frontend-experience-review/references/prototype-and-runbook.md`：本变更为配置页现有标签/选择器与文案同步（无新增页面布局、跨端交互重排或新视觉流），不创建 `prototype.html` 符合原型边界原则。
   - 但检查 `src/IM/frontend/src/i18n/{zh,en}.json` 与 `src/IM/ios/NanoIM/Features/Agents/CapabilitySelection.swift` 后，发现插件页仍展示“同 workspace 的其他 Agent 共享此配置”文案，未纳入 `design.md` 五端对齐矩阵（见 `R1-W5`）。
6. **Delta-spec 核对**：
   - 逐行对照 4 份 canonical spec（`docs/specs/gateway/{agent-capabilities,service-lifecycle,tool-approval}.md`、`docs/specs/im/agents-nodes.md`）与 4 份 delta-spec，发现所有 4 份 delta-spec 均大规模丢弃了仍适用的 canonical Scenarios，且遗漏了 6 处与新设计直接冲突的 canonical Requirements（见 `R1-C4`）。
   - 执行 `python3 scripts/docs_check.py`：`feat-880` 目录下 0 处链接/格式错误（脚本退出码 1 源于 `docs/README.md` 与 `docs/research/studies/*` 的 5 处既有无关断链）。
7. **`deployment-prompt.md` 核对**：
   - 对照 `docs/changes/README.md#一次性部署提示词` 与 `.agents/skills/prod-fleet-deploy/SKILL.md` 核查，发现适用范围、旧 `plugins.json` 与工作区 `config.yaml` 审计、`~/.nanoassistant/skills/` 用户 Skill 迁移及回滚完整性存在缺口（见 `R1-W5`）。
8. **审查安排与 Milestones（含 Runbook）**：
   - M1（Agent Home 迁移与 Skill/插件布局重构）与 M2（Worker 能力拉齐 + 部署提示词落地）拆分合理，`M1/.gitkeep`、`M2/.gitkeep` 已就位，验收命令可验证；待上述 CRITICAL/WARNING 修复后即可形成完整可执行计划（见 `R1-R3` 补充共享工作区删除并发回归项）。

---

### 历史问题闭环

Round 1 首次审查，无历史 issue。

---

### Issues

#### CRITICAL

##### R1-C1: DSH Worker `computer_use` 授权、执行与 Seat 生命周期链路在现有代码下不可达 / 会双重审批或泄漏 Seat

- **位置**：
  - `docs/changes/feat-880-agent-home-and-worker-parity/design.md` §现状分析（`L51`）、§关键决策 4（`L214-219`, `L275-282`）
  - `docs/changes/feat-880-agent-home-and-worker-parity/specs/gateway/agent-capabilities.md`（`L5-13`）
- **实证代码证据**：
  1. **执行前即被 `prepare()` 阻断**：`packages/dsh-integration/src/policy/approval.ts:182-196` 在 `tools/pre-execute` 钩子中先于 `ComputerHost.execute` 调用 `ctx.nanoComputer.prepare(exec)`；而 `packages/dsh-integration/src/computer/host.ts:293-294` 执行 `if (!this.enabled(exec.agent)) throw new Error('Computer use is disabled for this caller')`，其中 `enabled()`（`host.ts:121`）只认 `this.bindings.get(root.id)`。DSH Worker 的 `agent.id` 不在 `this.bindings` 中，因此在到达 `ComputerHost.execute` 之前就会直接抛错，设计中“在 `ComputerHost.execute` 检测 DSH 一级 Worker 并经 `callWorker` 转发”的链路根本无法到达。
  2. **重入与双审批冲突**：即便调整 `prepare()`，若 `ComputerHost.execute` 内部再去调用 `callWorker(root, workerId, args, signal)`，`callWorker`（`host.ts:199-231`）会重新进入 `root.ctx.tools.execute`，触发第二次 `prepare()` 与 `NanoApproval.review`；而 Worker 侧第一次 `NanoApproval.review` 既拿不到 root 的 owner transcript，也与 `docs/specs/gateway/tool-approval.md:214` 的审批归属语义冲突。
  3. **放行点遗漏与 Seat 生命周期空白**：
     - 除 `manager.ts:551`（`start`）外，**`packages/dsh-integration/src/local-workers/manager.ts:994`**（`control` 的 `send` 续派路径）同样硬拦截 `computerRequestRef && row.runtime === 'dsh'`；
     - 实际拒绝 `computer_use_requires_cli_worker` 的代码位于 **`packages/dsh-integration/src/local-workers/policy.ts:426`**（`design.md` L51 误写为 `policy.ts:73`，后者只是错误码类型联合）；
     - `LocalWorkers.active`（`manager.ts:148`）只跟踪外部 CLI Worker，不跟踪 DSH Worker；设计未说明 DSH Worker 在 `subagent/end`、`control(stop)`、`stopRoot`、重启恢复，以及后续 **不带 `computer_request_ref` 的 `send` 续派** 时如何回收已分配 seat 并调用 `ToolSelection.update` 撤回 `computer_use` 工具（`docs/specs/gateway/agent-capabilities.md:18` 明确要求单次委派回收）。
- **未修后果**：实施按当前设计落地后，DSH Worker 调用 `computer_use` 要么在 `tools/pre-execute` 直接抛错不可用，要么发生双重审批卡/错误归属，或在 Worker 结束及后续普通 `send` 续派后持续持有宿主机控制权。
- **修复方向**：明确 DSH Worker `computer_use` 的完整单次调用链（例如在 `ComputerHost.prepare` / `NanoApproval.review` 识别 `workerSeat(agent.id)` 并绑定对应 `root` 与 `workerId` 的审批上下文，或在 `execute` 前完成归属映射且禁止重入 `root.ctx.tools.execute`），并完整设计 DSH Worker seat 的获取、刷新 `ToolSelection`、在 `send`（无 ref 撤销 / 有 ref 切换）、`subagent/end`、`stop`、`stopRoot` 时的释放与清理机制。

##### R1-C2: External CLI `nano-tools` MCP Bridge 存在跨根上下文越权风险、审批语义与现实现矛盾、且全局插件与传输协议未闭合

- **位置**：
  - `docs/changes/feat-880-agent-home-and-worker-parity/design.md` §关键决策 4（`L208-213`, `L255-272`）、§风险与回退（`L347-349`）
  - `docs/changes/feat-880-agent-home-and-worker-parity/specs/gateway/tool-approval.md`（`L21-31`）
- **实证代码证据**：
  1. **主 Agent 上下文工具越权漏洞**：`WorkspaceExtensions.tools(agentId)`（`packages/dsh-integration/src/workspace-tools.ts:96-98, 258`）包含了 `dsh-agent-context` 插件提供的上下文管理工具（`notes`、`history`、`new_context`、`get_context_remaining`），且 `ToolSelection.selection`（`capabilities.ts:88`）无条件放行 `contextTools`。`design.md` L210 / L349 仅排除 `delegate_worker` / `spawn_subagent` 等调度工具，未排除 `contextTools`。由于 `nano-tools` 通过 `root.ctx.tools.execute` 执行，一旦外部 CLI Worker 调用 `new_context` 或 `notes`，将直接清空/篡改 **主 Agent 的上下文窗口**。
  2. **审批卡片与轮次上下文矛盾**：`design.md` L211, L266 与 `specs/gateway/tool-approval.md` L25-27 承诺 `nano-tools` 经 `root.ctx.tools.execute` 复用审批规则“含主人审批卡”。但实测代码显示：
     - `NanoApproval.route()`（`packages/dsh-integration/src/policy/approval.ts:126`）对 `config.mode === 'global'` **恒返回 `'return_to_agent'`**；
     - `packages/dsh-integration/src/index.ts:528` 对 `config?.mode === 'global'` 的 `approval/request` 直接返回 `'rejected'`；
     - Global/PA 主 Agent 永远不会弹出主人审批卡（现有外部 CLI Worker 的审批卡走的是专门的 `NanoApproval.bindWorker`，见 `approval.ts:237-286`）。
     - 同时，直接把调用投递给 `root` 会让 `NanoApproval` 读取 `root` **当前最新一轮** 的事件历史（派工之后可能已经插入 heartbeat 或 `external_event` 轮次），而不是该 Worker 派工时冻结的轮次来源，导致误判是否外部事件轮次。
  3. **全局插件与 `WorkspaceExtensions` 机制混用**：`packages/dsh-integration/src/extensions.ts` 的 `mountExtensions(this.host, plugins.json)` 读取的是 JSON 配置文件（传入目录会抛 `EISDIR`），且通过 `mountExtensions` 注册的工具不在 `WorkspaceExtensions.tools(agentId)` 记录范围内。`design.md` 将 `~/.nanoassistant/plugins/` 与 `WorkspaceExtensions` 合并叙述，既未说明 `~/.nanoassistant/plugins/` 采用 Cordis Profile 目录还是 manifest 扫描，也未说明如何从全局注册表准确区分“用户全局插件工具”与 DSH 内置工具，也未说明 `allowlist` 未启用 `plugin_manager` 时（`capabilities.ts:87`）插件工具是否仍向 `nano-tools` 暴露。
  4. **桥接协议与三家 CLI 放行未闭合**：`report-bridge.ts` 当前仅支持单工具静态 stdio MCP（`--mcp` / `--computer-mcp`）。动态 `nano-tools` 未定义：每次启动的鉴权密钥（`NANO_WORKER_MCP_KEY`）、跨平台 MCP 配置文件传递（避免将大量动态 tool schema 拼入 argv 触发 Windows 命令行长度限制）、动态 `tools/list` IPC 协议，以及 `packages/dsh-integration/src/local-workers/worker-permissions.ts` 中对动态工具名的自动放行（Codex `approval_mode: 'approve'`、Claude `--allowedTools mcp__nano-tools__*`、Antigravity `identifyHostedAcpTool`）。
- **未修后果**：外部 CLI Worker 可越权换窗/破坏主 Agent 上下文；Global 模式下审批行为与 spec 承诺完全相反；`~/.nanoassistant/plugins/` 启动即报错或工具无法被外部 CLI 发现与调用。
- **修复方向**：
  - 明确 `nano-tools` 工具集合的精确构造公式，**显式排除 `contextTools`（`dsh-agent-context`）与所有 `root_only` / 宿主 / 内置基础工具**，并明确与 `plugin_manager` allowlist 门控的关系；
  - 明确 `nano-tools` 的审批执行上下文：与外部 CLI Worker 一致走 Worker 审批路径（或明确区分 Global 模式返回错误给 Worker vs 单线程/显式绑定审批卡的真实行为），且固定使用派工轮次上下文而非 `root` 当前漂移轮次；
  - 明确 `~/.nanoassistant/plugins/` 的具体加载实现与工具归属追踪；
  - 补全动态 `nano-tools` MCP bridge 的 IPC 协议（`tools/list` + `tools/call`）、鉴权与三家 CLI 的 `worker-permissions.ts` 放行规则。

##### R1-C3: `agentHome` 迁出 `workspace` 后，`ROLE.md`/Memory 的文件沙箱、自动审批、共享 Workspace 角色接口与 Preview 机制存在多处断裂

- **位置**：
  - `docs/changes/feat-880-agent-home-and-worker-parity/design.md` §关键决策 1（`L91-125`）、§接口与数据流（`L287-321`）
  - `docs/changes/feat-880-agent-home-and-worker-parity/specs/gateway/tool-approval.md`（`L5-20`）
- **实证代码证据**：
  1. **文件沙箱与自动审批阻断主 Agent 自身 `ROLE.md` / `memory/` 读写**：
     - `packages/dsh-integration/src/knowledge/role-document.ts:52` 与 `packages/dsh-integration/src/knowledge/memory-documents.ts:200` 均传入 `{ mode: fs.sandboxMode, workspaceRoot: workspace }`；当 `ROLE.md` 与 `memory/` 位于 `~/.nanoassistant/agents/<agentId>/`（`workspace` 之外）时，沙箱检查会直接拒绝写入。
     - `packages/dsh-integration/src/policy/rules.ts:29` 硬编码 `workspace_config_dir: "${cwd}/.nanoassistant"`，该占位符被 `packages/dsh-integration/assets/auto/cc-2.1.267-nano-v1/defaults.json:16,18` 用于白名单放行 `ROLE.md` 与 `memory/`；且 `buildPolicy(config, cwd)` 未接收 `agentHome`，`workspaceFileAllowed`（`file-approval.ts`）与 `codexFileAllowed`（`codex.ts`）均将 `workspaceRoot` 以外路径视为 workspace 外写入而拦截。
  2. **共享 Workspace 下 `roleWorkspace` / `DocumentMemory` 的强互斥校验完全未解除**：
     - `apps/node/src/configuration.ts:275-304` 的 `roleWorkspace(agentId)` 与 `creationRoleWorkspace(candidate)` 均调用 `exclusiveRoleWorkspace()`，只要同一节点有两个 Agent 共享同一 `workspace_root` 就返回 `null`；
     - `apps/node/src/main.ts:689`（`node.agent.role.request`）、`main.ts:950`（`knowledge.role.workspace`）、`main.ts:1001`（创建期 `initialRole` 校验）全部依赖上述函数；
     - `packages/dsh-integration/src/index.ts:712-718`（`configuration.role` RPC）仍校验 `realpath(config.workspace) !== workspace` 并调用 `roleDocument(ctx.fs, workspace, update)`；
     - `packages/dsh-integration/src/knowledge/document-memory.ts:315` 对共享 `workspace` 直接抛错 `'Independent Agents cannot share a writable memory library.'`，且 `L258, L277` 硬编码 `.nanoassistant` 与 `rolePath(documents.workspace)`。
  3. **`configuration.catalog` / `configuration.preview` 会把 `agentId` 改写为 `preview-<uuid>`**：
     - `packages/dsh-integration/src/index.ts:657` 构造预览配置时覆盖 `agentId: previewId`。如果运行时由 `config.agentId` 拼接 `agentHome`，则既有 Agent 的能力目录查询与提示词预览将指向不存在的 `~/.nanoassistant/agents/preview-<uuid>/`，丢失真实插件、`ROLE.md`、Workflow 与记忆索引；反之若直接透传真实 `agentHome`，新建 Agent（`freshDefaultWorkspace`）预览则需避免提前建目录或污染其他 Agent。
- **未修后果**：核心场景 1（多 Agent 共享同一 `workspace`）在实施后会导致所有共享 Agent 的 `ROLE.md` 编辑、创建期 `initialRole`、`DocumentMemory` 初始化全部失败；主 Agent 在对话中更新自己的 `ROLE.md` 会被沙箱或 Auto 审批拦截；配置页能力目录/提示词预览失真。
- **修复方向**：
  - 明确 `roleDocument`、`MemoryDocuments` 及 DSH `fs` 对 `agentHome` 的写入根边界；
  - 将 `agentHome` 接入 `buildPolicy(config, cwd, agentHome)`，把 `defaults.json` 与 `codex.ts` / `file-approval.ts` 中对 `ROLE.md` / `memory/` 的放行基准从 `${cwd}/.nanoassistant` 迁移为 `${agentHome}`，并明确哪些子目录允许主 Agent 写入（如 `ROLE.md`、`memory/`、`HEARTBEAT.md`）而哪些受控（如 `plugins/` 仍走插件管理）；
  - 改造 `roleWorkspace` / `creationRoleWorkspace` / `knowledge.role.workspace` / `configuration.role`（及 `packages/product-contracts/src/runtime-control-rpc.ts:81`）为按 `agentHome` 定位而非 workspace 独占校验，并把 `DocumentMemory.forConfig` 的唯一性键改为 `agentHome`；
  - 明确 `preview()` 中既有 Agent 与新建 Agent 场景下 `config.agentHome` 的只读透传与隔离规则。

##### R1-C4: 4 份 delta-spec 大规模丢弃仍适用的 canonical Scenarios，且遗漏 6 处与新设计直接冲突的 canonical Requirements

- **位置**：
  - `docs/changes/feat-880-agent-home-and-worker-parity/specs/gateway/agent-capabilities.md`（全篇）
  - `docs/changes/feat-880-agent-home-and-worker-parity/specs/gateway/service-lifecycle.md`（全篇）
  - `docs/changes/feat-880-agent-home-and-worker-parity/specs/gateway/tool-approval.md`（全篇）
  - `docs/changes/feat-880-agent-home-and-worker-parity/specs/im/agents-nodes.md`（全篇）
- **实证证据**：
  1. **系统性丢弃仍适用的 canonical Scenarios**（违反 `docs/specs/CONTRIBUTING.md` 中 `MODIFIED Requirements` 须保留仍适用场景的规范）：
     - `specs/gateway/agent-capabilities.md`：8 个 `MODIFIED Requirements` 全部仅保留 1-3 条新增/改写场景，丢弃 canonical 中约 35+ 条仍有效场景（例如：日常浏览器 vs 隔离浏览器、窗口歧义与剪贴板、内置 Skill 刷新回滚/并发/Lark bundle、兼容根目录优先级与创建候选、插件热加载/`cordis_inspect_*`/legacy 升级、DocumentMemory 读写与 Dreaming 完整场景、Global L1/L2 子代理规则）。
     - `specs/gateway/service-lifecycle.md`：丢弃 `IM 服务在线时 Gateway 主动连出并保持双向通信` 下原有 10/11 条场景，以及 `Agent 永久删除只清理目标独占数据` 下原有 3 条场景。
     - `specs/gateway/tool-approval.md`：丢弃 `Auto默认采用Codex规则...` 下原有 8 条场景，以及 `普通工具审批遵守当前有效执行上下文` 下原有 3 条场景。
     - `specs/im/agents-nodes.md`：丢弃 `Agent 配置页可直接编辑工作区角色约定` 下原有 4 条场景，以及 `节点 runtime 能力按需向在线网关解析` 下原有 10 条场景。
  2. **遗漏与本变更直接冲突的 canonical Requirements**（若不纳入 delta-spec，归并后 canonical spec 将自相矛盾）：
     - `docs/specs/im/agents-nodes.md:328`（`Agent 创建必须挂在已绑定且在线的节点下，且支持指定当前节点上的已有目录作为工作区`）仍硬性要求“同一 canonical root 在同一节点只可归属一个 Agent”，与 `spec.md` 场景 1 直接冲突；
     - `docs/specs/im/agents-nodes.md:1021, 1045`（`Agent 配置页展示 workspace 自动工具的实际可用状态`）仍要求“插件页明确作用于共享 workspace”“同 workspace 的其他 Agent 共享这一选择”，与插件归入 `agentHome` 直接冲突；
     - `docs/specs/gateway/agent-capabilities.md:847`（`Skill 维护工具按单次操作报告实际结果`）仍使用 `agent`/`global` 作用域而非 `project`/`global`；
     - `docs/specs/gateway/agent-capabilities.md:727-729`（`所有 Agent 默认使用无摘要换窗，旧工作区可保持历史模式`）仍声明工作区级共享 opt-out；
     - `docs/specs/gateway/tool-approval.md:146`（`Codex Auto 按风险与授权区分放行、拒绝和询问`）仍写死 `.nanoassistant/ROLE.md`；
     - `docs/specs/gateway/tool-approval.md:214`（`共享宿主操作按动作与目标决定直接放行、审批或退回`）仍将非审批卡退回范围限定为“绑定外部 CLI Worker”（排除 DSH Worker）。
- **未修后果**：归并阶段按 delta-spec 合并时，既会意外删除大量现网有效产品契约，又会留下相互矛盾的权威规范条款。
- **修复方向**：按 `docs/specs/CONTRIBUTING.md` 补全所有 `MODIFIED Requirements` 下仍适用的 canonical Scenarios，并将上述 6 处冲突的 canonical Requirements 纳入对应 delta-spec 的 `MODIFIED Requirements` 同步修订。

---

#### WARNING

##### R1-W1: `skillRoots` source 契约未定稿，且内置 Skill 拆分将触发 `default_on` 批量失效、`dreaming-agent` 失效及既有全局用户 Skill 静默消失

- **位置**：
  - `docs/changes/feat-880-agent-home-and-worker-parity/design.md` §关键决策 2（`L141-174`）、§接口与数据流（`L293`）
  - `docs/changes/feat-880-agent-home-and-worker-parity/specs/gateway/agent-capabilities.md`（`L34-43`）
- **实证代码证据**：
  1. `design.md` L293 仍写“`audience?: 'root_only' | 'shared'`（或由 `source: 'builtin_root' | 'builtin_shared' | ...`）”，接口结构尚未拍板。
  2. `packages/dsh-integration/src/knowledge/dreaming-agent.ts:69-70, 119` 写死 `config.skillRoots?.find(root => root.source === 'builtin')?.path` 后拼接 `nano-memory/SKILL.md` 并执行 `realpath(guide)`。拆分 `builtin-skills/{root,shared,personal}` 后，若 `source` 不再是单一 `'builtin'` 或 `find` 命中了 `shared/`，Dreaming 将直接找不到 `nano-memory/SKILL.md` 而失败。
  3. `apps/node/src/capabilities.ts:80` 仅对 5 个内置 Skill 名设置 `default_on: true`；此前其余 ~34 个内置 Skill 是因为被复制到 `~/.nanoassistant/skills/`（以 `source: 'global'` 发现）才获得 `default_on: true`。取消复制到 `~/.nanoassistant/skills/` 后，`apps/im-server/src/agent-creation.ts:272` 创建新 Agent 时，`nanoassistant-docs`、`lark-*`、`cua-driver`、`nano-interactive-ui`、`nano-plugin-development`、`nano-ongoing-work` 等 ~34 个内置 Skill 会静默变为 `default_on: false`。此外 `packages/dsh-integration/src/knowledge/runtime.ts:269` 跳过 `source === 'builtin'` 的使用统计，也会影响原先通过 `global` 副本计数的 Skill。
  4. `spec.md` 仅明确无需对 `<workspace>/.nanoassistant/skills/` 保留过渡兼容，但新设计同时从 `sharedSkillRoots()` 中移除了 `~/.nanoassistant/skills/`；对于既有用户在 `~/.nanoassistant/skills/` 自建的非内置全局 Skill，若未在升级时明确迁移至 `~/.agents/skills/`，升级后会静默不可见。
- **未修后果**：新建 Agent 丢失大部分内置 Skill 默认能力；Dreaming 运行失败；已有用户的全局自定义 Skill 静默消失。
- **修复方向**：在 `design.md` 定稿 `skillRoots` 精确类型；明确 `dreaming-agent.ts` 定位 `builtin_root`（或按 `audience`）的方式；明确调整 `apps/node/src/capabilities.ts:80` 对所有内置 Skill（或按层级的默认策略）的 `default_on` 语义及 `knowledge/runtime.ts:269` 统计规则；并在 `deployment-prompt.md` 将 `~/.nanoassistant/skills/` 中非内置用户 Skill 的迁移设为明确步骤。

##### R1-W2: `agentHome` 周边模块接缝不完整（Agent 删除、`WorkflowCatalog`、`HEARTBEAT.md` 路径与提示词、Skill state 迁移重算哈希）

- **位置**：
  - `docs/changes/feat-880-agent-home-and-worker-parity/design.md` §现状分析（`L34-42`）、§关键决策 1（`L91-126`）、§关键决策 2（`L171`）
  - `docs/changes/feat-880-agent-home-and-worker-parity/specs/gateway/service-lifecycle.md`（`L14-21`）
- **实证代码证据**：
  1. **Agent 删除**：`apps/node/src/configuration.ts:311-346` 的 `removeAgent()` / `exclusiveWorkspace()` 与 `apps/node/src/main.ts:1137-1157` 仅清理独占 workspace，未设计删除 `~/.nanoassistant/agents/<agentId>/`（`agentHome`），且 `exclusiveWorkspace()` 需将 `agents/` 与 `builtin-skills/` 纳入路径重叠保护。
  2. **`WorkflowCatalog` 缺设计**：`packages/dsh-integration/src/workflow/catalog.ts` 与 `engine.ts:751-756` 沿 `cwd` 向上查找 `.nanoassistant/workflows` 且 `save(..., 'project')` 写入 `<workspace>/.nanoassistant/workflows/`。`design.md` 在现状分析列出了 `workflow/catalog.ts`，但未给出 `agentHome` 注入 `WorkflowEngine.catalog(parent)` 的接口设计与 `project`/`personal` 保存路径定义。
  3. **`HEARTBEAT.md` 路径与提示词遗漏**：`apps/node/src/main.ts:624-627` 的 `workspaceAgent()` 按 `workspace_root` 反查 Agent（共享 workspace 下将命中错误 Agent），`main.ts:683` 读 `<workspace>/.nanoassistant/HEARTBEAT.md`；更关键的是 `packages/personal-assistant/src/heartbeat.ts:94, 108` 读取 `agent.workspace/.nanoassistant/HEARTBEAT.md` 并向模型注入文案 `Read .nanoassistant/HEARTBEAT.md if it exists (workspace context)`，必须同步把 `agentHome` 传入 `Heartbeat` 并更新提示词路径。
  4. **Skill state 迁移哈希失配**：`design.md` L171 将 `.usage.json` 迁入 `agentHome/maintenance/skill-state/` 并按 skill root hash 落盘；旧记录源自 `<workspace>/.nanoassistant/skills/`，迁移时须重算并改写为新的 `<workspace>/.agents/skills/` root hash，同时同步 `packages/dsh-integration/src/knowledge/files.ts:155`（`if (root !== this.skillRoot && !own) continue`）的过滤逻辑。
- **未修后果**：删除 Agent 后在 `agents/<agentId>/` 留下孤儿目录与插件进程残留；Workflow 仍在工作区写 `.nanoassistant/workflows/` 破坏工作区纯净；共享 workspace 下 Heartbeat 读错文件且引导模型读不存在路径；迁移后的 Skill 使用记录无法读取。
- **修复方向**：在 `design.md` 逐项补齐上述 4 个模块的明确接口与落盘设计。

##### R1-W3: 外部 CLI Skill 同步方案存在实现漏洞（Claude `--add-dir` 权限语义与不存在目录报错、清单过滤与参数长度上限、disabled skill 边界）

- **位置**：
  - `docs/changes/feat-880-agent-home-and-worker-parity/design.md` §关键决策 4（`L201-207`, `L247-254`）
- **实证代码证据**：
  1. Claude Code 的 `--add-dir` 授予的是工作目录访问权限而非“只读访问权限”；且如果 `<workspace>/.agents/skills` 或 `~/.agents/skills` 尚未存在，直接传入不存在路径会导致 Claude CLI 启动失败（必须先检查目录存在性后再追加）。
  2. 设计未明确 `LocalWorkers` 如何获取经当前 Agent `skillSelection` 过滤且排除 `root_only` 与 `skill-creator` 的 Skill 清单，也未处理注入大量 Skill 说明到 `systemInstruction` 时可能触发 Windows `.cmd` 参数长度上限（`packages/dsh-integration/src/local-workers/drivers.ts:479`）与 Antigravity `ANTIGRAVITY_MAX_INPUT_BYTES`（`drivers.ts:1308`）的问题。
  3. Codex 与 Antigravity 会原生扫描 `<workspace>/.agents/skills/` 与 `~/.agents/skills/`，无法直接套用 Nano 的 `explicit_denylist`；设计未明确记录此平台边界及应对方式（如仅通过提示词声明或明确说明外部 CLI 原生扫描边界）。
- **未修后果**：在新建干净工作区派发 Claude Worker 时因 `--add-dir` 目录不存在直接启动失败；Skill 较多时在 Windows 或 Antigravity 驱动下超长失败或绕过禁用策略。
- **修复方向**：明确 `--add-dir` 仅追加实际存在的目录并修正“只读”表述；明确 `LocalWorkers` 的 Skill 摘要拼接上限与文件承载策略（如优先写临时指令文件/摘要索引）；显式记录外部 CLI 原生 `.agents/skills` 扫描与 `explicit_denylist` 的边界。

##### R1-W4: Agent Context 视图遗漏多处仍指向旧 `.nanoassistant/` 路径与共享工作区语义的模型可见文案和内建 Skill

- **位置**：
  - `docs/changes/feat-880-agent-home-and-worker-parity/design.md` §关键决策 1（`L126-131`）、§关键决策 2（`L157-166`）
- **实证代码证据**（`agent-context-review` 设计模式核查）：
  1. **工具描述、系统提示词与审批反馈**：
     - `packages/dsh-integration/src/workspace-tools.ts:86`：`plugin_manager` 工具描述仍向模型声明 `"Changes affect every Agent sharing this workspace."`；
     - `packages/dsh-integration/src/policy/sources.ts:37`（`reviewSourceInstructions`）与 `packages/dsh-integration/src/policy/approval.ts:311` 仍写死 `.nanoassistant/ROLE.md`；
     - `packages/dsh-integration/src/features/skill-creation.ts:17,20`：`skill_manage` 工具描述仍告知模型 `agent or global scope`；
     - `packages/personal-assistant/src/heartbeat.ts:108`：Heartbeat 轮次提示词仍要求模型读取 `.nanoassistant/HEARTBEAT.md`；
     - `packages/dsh-integration/src/knowledge/memory-curation.ts:37`：旧记忆工具描述仍写 `.nanoassistant/memory-legacy/... under this workspace`。
  2. **内建 Skill 盘点遗漏**：grep 实测发现 `packages/personal-assistant/assets/skills/nano-plugin-development/references/bundle.md:9` 仍引用 `.nanoassistant/dsh-plugins`，`nano-memory`、`nano-role-agreement`、`nano-agent-creation`、`nano-ongoing-work`、`nanoassistant-docs` 也均含 `.nanoassistant/` 路径文本，未列入 `design.md` L129 的改造清单。
- **未修后果**：模型当轮看到的工具说明、审批提示或 Skill 指引与实际目录结构矛盾，导致模型去读写不存在的 `.nanoassistant/ROLE.md` / `.nanoassistant/HEARTBEAT.md` / `.nanoassistant/dsh-plugins`，或在工具参数中传错 `scope="agent"`。
- **修复方向**：将上述 5 处工具/提示词位置与 6 个内置 Skill 文件纳入 `design.md` 的同步改造清单与验证项。

##### R1-W5: `deployment-prompt.md` 与 `五端对齐矩阵` 存在关键遗漏（生产范围、旧配置审计与回滚不完整、Web/iOS 插件共享文案未更新）

- **位置**：
  - `docs/changes/feat-880-agent-home-and-worker-parity/deployment-prompt.md`（全篇）
  - `docs/changes/feat-880-agent-home-and-worker-parity/design.md` §五端对齐矩阵（`L361-370`）
- **实证代码证据**：
  1. **`deployment-prompt.md` 缺口**（对照 `docs/changes/README.md#一次性部署提示词` 与 `.agents/skills/prod-fleet-deploy/SKILL.md`）：
     - 缺少明确的适用范围声明（适用版本区间、Mini 源码节点 vs Air Mac Desktop 节点、以及自定义 `NANO_OWNER_CONFIG_ROOT` / `workspace_base` 时的路径推导方式）；
     - 未覆盖 `~/.nanoassistant/plugins.json` 到 `~/.nanoassistant/plugins/` 的迁移，也未在移除工作区 `config.yaml` 前要求检查并导出各工作区是否存在自定义 `<workspace>/.nanoassistant/config.yaml`（例如自定义 `auto_mode` / `self_evolution`），存在静默策略回退风险；
     - 步骤 4 对 `~/.nanoassistant/skills/` 中既有非内置用户 Skill 仅写“可按需迁至 `~/.agents/skills/`”，与代码移除 `~/.nanoassistant/skills/` 扫描根不匹配，应改为明确迁移步骤并说明迁移验证方式；
     - 回滚步骤（§3）只恢复 `<workspace>/.nanoassistant/`，未恢复可能被修改的 `.git/info/exclude`，未清理/说明已复制到 `<workspace>/.agents/skills/` 的文件（回滚后可能在用户 Git 仓库残留未跟踪文件），也未说明执行步骤 4 后如何恢复 `~/.nanoassistant/skills/`。
  2. **Web / iOS 五端对齐遗漏**：
     - `src/IM/frontend/src/i18n/zh.json` 与 `en.json` 中 `agents.plugins.scopeHelp`（“同 workspace 的其他 Agent 共享这一选择”等）、`providedByPluginGeneric`、`pluginRequiresManagerGeneric`，以及 `src/IM/ios/NanoIM/Features/Agents/CapabilitySelection.swift` 中对应“工作区插件/共享 workspace”的说明文案均与插件迁入 `agentHome`（Agent 独占）矛盾，但 `design.md` §五端对齐矩阵仅列出了 `skill-source-selector.tsx` 和 `AgentModels.swift`，遗漏了插件作用域文案同步。
- **未修后果**：生产升级时可能遗漏用户全局 Skill 或旧工作区 `config.yaml` 自定义配置、回滚后污染用户 Git 仓库；Web/iOS 配置页继续误导用户“插件由同 workspace 的 Agent 共享”。
- **修复方向**：按 `docs/changes/README.md#一次性部署提示词` 补全适用范围、前置审计（`config.yaml`、`plugins.json`、非内置 `~/.nanoassistant/skills/`）、精确回滚闭环，并遵守 `prod-fleet-deploy` 的生产只读验证边界；在 `design.md` 五端对齐矩阵补齐 Web i18n 与 iOS `CapabilitySelection.swift` 插件独占文案改造。

---

### Recommendations

- **R1-R1**：修正 `design.md` 现状分析中两处精确代码位置引用（`policy.ts:73` → `policy.ts:426`，补充 `manager.ts:994`），并明确 `apps/im-server/src/control.ts:172,308` 与 `apps/im-server/src/control-routes.ts:286` 中 `workspace_already_assigned` 错误码映射是保留以兼容旧节点还是同步清理。
- **R1-R2**：在 `design.md` 明确 `root_only` 内置 Skill（如 `nano-memory`、`nano-ongoing-work` 等）在 IM 配置页能力目录中是否需要增加“仅主 Agent”或只读说明，避免用户误解其会同步给外部 CLI Worker。
- **R1-R3**：在 M1 验收 Runbook 补充“同一共享 workspace 下两个 Agent，永久删除其一后确认另一个 Agent 的 `agentHome`、插件状态与共享 `workspace` 目录均不受影响”的端到端回归用例。


---

### Author Resolutions

- **R1-C1** (`accepted`): 已在 `design.md`（§现状分析、§关键决策 4、§接口与数据流、§风险与回退、§Milestones M2）与 `specs/gateway/{agent-capabilities,tool-approval}.md` 完整闭合 DSH Worker `computer_use` 单次审批执行链：`ComputerHost.prepare(exec)` 原生识别 `workerSeat(exec.agent.id)` 并直走单次 `NanoApproval.review` 与 `ComputerHost.execute`（严禁重入 `root.ctx.tools.execute`）；补齐全部 4 处放行点（`agent-config.ts:210-211`、`policy.ts:426`、`manager.ts:551`、`manager.ts:994`）以及 `dshSeats` 在 `start`、`send`（有 ref 切换 / 无 ref 立即回收）、`subagent/end`、`stop`、`stopRoot`、`revokeAgent` 与重启恢复 6 条路径的回收和 `ToolSelection.update` 刷新设计。
- **R1-C2** (`accepted`): 已在 `design.md`（§关键决策 3 & 4、§接口与数据流、§风险与回退、§Milestones M2）与 `specs/gateway/{agent-capabilities,tool-approval}.md` 闭合：① 明确 `exportedPluginTools` 正选公式并显式排除 `contextTools`（`new_context`/`notes`/`history`/`get_context_remaining`）、`nativeDefaults` 与全部主 Agent 专属工具，同时对齐 `plugin_manager` allowlist 门控；② 明确区分 `extensions.ts` 加载的节点共享 `~/.nanoassistant/plugins/plugins.json`（加载前后 diff 记录 `globalPluginTools`）与 `WorkspaceExtensions` 管理的每 Agent `~/.nanoassistant/agents/<agentId>/plugins/`；③ 将 `nano-tools` 审批改为走派工瞬间冻结的 `WorkerDispatchContext`（复用 `NanoApproval.bindWorker` 的 `interactive` 审批卡、`externalEvent` fail-closed、`unattendedFallback` 与实时白名单重检，绝不读漂移的 `root` 最新轮次）；④ 补全动态 `nano-tools` MCP bridge（`NANO_WORKER_TOOLS_KEY` 仅走 env、`tools/list` + `tools/call` IPC、零 schema 进 argv）与三家 CLI 在 `worker-permissions.ts` / `drivers.ts` 的放行与临时文件承载方案。
- **R1-C3** (`accepted`): 已在 `design.md`（§关键决策 1、§Milestones M1）与 `specs/gateway/{tool-approval,agent-capabilities}.md`、`specs/im/agents-nodes.md` 闭合：① `roleDocument`、`MemoryDocuments` 沙箱根改传 `agentHome`，`buildPolicy(config, cwd, agentHome)` 与 `defaults.json:16,18` 锚定 `${agentHome}`，主 Agent 文件沙箱仅放开 `agentHome/{ROLE.md,HEARTBEAT.md,memory/}` 且 Worker 禁入 `agentHome`，`document-memory.ts:258` 守卫改为检查 `documents.root` 与 `agentHome/maintenance`；② 移除 `exclusiveRoleWorkspace` 互斥，改以 `roleHome` / `creationRoleHome`、`configuration.role` 按 `agentHome` 定位、`DocumentMemory.forConfig` 按 `agentHome` 唯一性加锁，并移除 `apps/im-server/src/control.ts:172,308` 同节点共享 workspace 拦截；③ 明确 `preview()` / `catalog()` 中既有 Agent 只读透传真实 `agentHome`、新建 Agent 使用临时隔离 `agentHome`。
- **R1-C4** (`accepted`): 已全量重写 4 份 delta-spec（`specs/gateway/{agent-capabilities,service-lifecycle,tool-approval}.md` 与 `specs/im/agents-nodes.md`），逐条完整保留全部仍适用的 canonical Scenarios，并补齐此前遗漏的 6 处冲突 canonical Requirements（`im/agents-nodes.md` 的 Agent 创建共仓允许与插件页 Agent 独占；`gateway/agent-capabilities.md` 的无摘要换窗每 Agent 隔离与 `skill_manage` `project`/`global` 作用域；`gateway/tool-approval.md` 的 Codex Auto `ROLE.md` 路径与共享宿主操作覆盖 DSH + 外部 CLI Worker）。
- **R1-W1** (`accepted`): 已在 `design.md`（§关键决策 2 & 5）定稿 `SkillRoot` 精确类型（`source: 'project' | 'global' | 'compat' | 'builtin'` + `audience?: 'root_only' | 'shared'`）；修复 `dreaming-agent.ts` 定位 `root_only` 内置目录；明确 `apps/node/src/capabilities.ts` 对全部默认内置 Skill 保持 `default_on: true` 并映射至 `source_group: 'global'`、`knowledge/runtime.ts:269` 的只读统计策略；并在 `agent-home-migration.ts` 与 `deployment-prompt.md` 明确将 `~/.nanoassistant/skills/` 中既有非内置用户 Skill 迁入 `~/.agents/skills/`。
- **R1-W2** (`accepted`): 已在 `design.md`（§关键决策 1、2 & 5）补齐全部 4 处周边模块接缝：`removeAgent` 清理独占 `agentHome` 且 `exclusiveWorkspace` 保护 `agents/`、`builtin-skills/`、`plugins/`；`WorkflowCatalog` 注入 `agentHome` 并写入 `agentHome/workflows/`；`main.ts` 按 `agent_id` 定位 `HEARTBEAT.md` 且 `heartbeat.ts` 同步路径与唤醒提示词；迁移时按新 `<workspace>/.agents/skills/` canonical hash 重算 Skill state 并同步 `files.ts:155`。
- **R1-W3** (`accepted`): 已在 `design.md`（§关键决策 4、§五端对齐矩阵、§风险与回退）修正 Claude `--add-dir` 为“目录访问权限（非只读）”且仅对 `existsSync` 存在的目录传入；明确经 `skillSelection` 过滤的 8 KiB 有界单行索引、Claude 临时 `mcp.json`/`prompt.txt` 规避 Windows 命令行上限与 Antigravity 输入上限；并在 `design.md` 与 `specs/gateway/agent-capabilities.md` 明确记录外部 CLI 原生 `.agents/skills/` 扫描与 `explicit_denylist` 的指令声明边界。
- **R1-W4** (`accepted`): 已在 `design.md` §接口与数据流「Agent Context 影响与模型可见文案同步清单」及 M1 退出标准中完整纳入全部 6 处代码文案位置（`workspace-tools.ts:86`、`policy/sources.ts:37`、`policy/approval.ts:311`、`features/skill-creation.ts:17,20`、`heartbeat.ts:108`、`memory-curation.ts:37`）与 6 组随包内置 Skills（`nano-plugin-development` 含 `references/bundle.md`、`nano-memory`、`nano-role-agreement`、`nano-agent-creation`、`nano-ongoing-work`、`nanoassistant-docs` 及 `cua-driver` 核对）。
- **R1-W5** (`accepted`): 已全面重写 `deployment-prompt.md`（补齐适用版本/主机/自定义 `NANO_OWNER_CONFIG_ROOT` 与 `workspace_base` 解析、停服前 `<workspace>/.nanoassistant/config.yaml` 与 `plugins.json` 审计、非内置 `~/.nanoassistant/skills/` 强制迁移至 `~/.agents/skills/`、以及含 `.git/info/exclude`、`copied_project_skills`、`copied_global_skills`、`plugins.json` 与旧全局 Skill 的完整回滚闭环）；并在 `design.md` §五端对齐矩阵补齐 Web i18n（`agents.plugins.scopeHelp`、`providedByPluginGeneric`、`pluginRequiresManagerGeneric`）与 iOS `CapabilitySelection.swift` 的插件独占文案改造（Web 处置方式同步更新为 `native-sync`）。
- **R1-R1** (`accepted`): 已修正 `design.md` 中 `policy.ts:426` 与 `manager.ts:994` 行号引用，并明确清理 `apps/im-server/src/control.ts:172,308` 冲突校验、仅保留 `control-routes.ts:286` 对旧节点的兼容映射。
- **R1-R2** (`accepted`): 已在 `design.md` §关键决策 2 明确内置 Skill 在设置页维持 `global` 分组不额外引入 `root_only` 内部术语，保持小白零认知门槛。
- **R1-R3** (`accepted`): 已将“双 Agent 共享 workspace 后永久删除其一，核验另一 Agent `agentHome`、插件与共享目录完好无损”补充进 `design.md` M1 退出标准、Runbook 及 `specs/gateway/service-lifecycle.md`。


---

## Round 2

### Metadata

- **Reviewer**: independent `change-design-reviewer` (`f9a7838a-97f4-4c95-8fab-def7d18c46de`)
- **Target**: `docs/changes/feat-880-agent-home-and-worker-parity/`（修订冻结后的 `design.md`、`deployment-prompt.md`、`specs/gateway/{agent-capabilities,service-lifecycle,tool-approval}.md`、`specs/im/agents-nodes.md`，`spec.md` 与 `M1/M2/.gitkeep` 未变）
- **review_mode**: `full`
- **mode_reason**: Round 1 修订涉及共享接口（`SkillRoot`、`agentHome`、`configuration.role`、`WorkerDispatchContext`）、核心执行边界（DSH `computer_use` 单次审批链、外部 CLI `nano-tools` 动态 MCP 桥、沙箱与 `preview()` 隔离）、全部 4 份 delta-spec、一次性部署提示词与 M1/M2 退出标准，按规则执行 `full` 复审并逐条核实历史问题闭环与新引入接缝。
- **started_at**: `2026-12-06T03:46:12+09:00`
- **completed_at**: `2026-12-06T03:48:30+09:00`
- **duration**: `2m18s`

### Verdict

**Approved** — **0 CRITICAL**, **0 WARNING**（附 1 条实施期可选 Recommendation）。

---

### Coverage 与证据

1. **新引入核心接缝的真实代码核实**：
   - **DSH 公开接口合法性**：核对 `node_modules/.pnpm/@deepseek-ai+dsh-tools@.../lib/types/contracts.d.ts:23-36`，确认 `ToolDefinition` 为公开导出且提供 `execute(args: unknown, exec: ToolRunContext): Promise<unknown>`；外部 CLI `nano-tools` 经宿主审批后调用 `ctx.tools.get(name, root)?.execute(...)` 不违反 `@deepseek-ai/*` 公开 exports 红线。
   - **DSH Worker `computer_use` 链路**：复核 `packages/dsh-integration/src/computer/host.ts:240-340`、`packages/dsh-integration/src/policy/approval.ts:175-295`、`packages/dsh-integration/src/capabilities.ts:124-145`，确认 `ComputerHost.prepare(exec)` 扩展为识别 `this.workers.get(exec.agent.id)` 后可直接在单次 `tools/pre-execute` → `NanoApproval.review` → `ComputerHost.execute` 中闭环，不重入 `root.ctx.tools.execute`，且 6 条生命周期路径上的 `dshSeats` 释放与 `ToolSelection.update` 闭合。
   - **沙箱与审批策略**：复核 `packages/dsh-integration/src/policy/rules.ts:25-41`、`policy/file-approval.ts:1-120`、`policy/codex.ts:33-48`，确认 `buildPolicy(config, cwd, agentHome)` 将 `<nano_workspace_config_dir>` / `<nano_agent_home>` 锚定 `agentHome` 同时保持 `workspaceFileAllowed`/`codexFileAllowed` 快速放行边界在 `workspaceRoot`（不误开 `agentHome/plugins/`），与主 Agent 写入边界及 Worker 禁入 `agentHome` 一致。
   - **共享 Workspace 角色与 Heartbeat/Cron**：复核 `apps/node/src/main.ts:624-715`、`apps/node/src/configuration.ts:275-305`，确认用 `roleHome`/`creationRoleHome` 替代 `exclusiveRoleWorkspace`、`main.ts` 按 `agent_id` 定位 `HEARTBEAT.md` 均能打通多 Agent 共仓读写。
2. **Delta-spec 与文档校验**：
   - 逐份复核 4 份 delta-spec：共覆盖 21 项 `MODIFIED Requirements`（`gateway/agent-capabilities` 10 项、`gateway/service-lifecycle` 3 项、`gateway/tool-approval` 4 项、`im/agents-nodes` 4 项），原 canonical 仍适用场景已完整保留，且 Round 1 识别的 6 处冲突条文已全部纳入同步修订。
   - 执行 `python3 scripts/docs_check.py`：`feat-880` 目录下 **0 错误**（含 `specs/im/agents-nodes.md:216` 跨目录相对锚点链接校验通过）。
3. **Agent Context 与前端/五端对齐**：
   - `retained_from: Round 1`（无新增页面布局/视觉流，省略 `prototype.html` 符合原型边界）；
   - 本轮核实 `design.md` 已完整纳入 6 处模型可见代码文案（并准确落到 `features/memory-curation.ts:37`）与 6 组内置 Skills，且五端对齐矩阵已补齐 Web i18n 插件独占文案（`native-sync`）与 iOS `CapabilitySelection.swift`。
4. **一次性部署迁移与生产边界**：
   - 核对修订后的 `deployment-prompt.md` 满足 `docs/changes/README.md#一次性部署提示词` 与 `.agents/skills/prod-fleet-deploy/SKILL.md` 全部要求：动态路径解析、停服前自定义 `config.yaml` 与 `plugins.json` 审计、非内置 `~/.nanoassistant/skills/` 显式迁移至 `~/.agents/skills/`、基于收据的精确回滚闭环（含 `.git/info/exclude` 与 `copied_project_skills`/`copied_global_skills`），以及隔离验收与生产默认只读核对的严格边界。

---

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮复核证据 | 状态 |
|---|---|---|---|
| **R1-C1** | `accepted` | `design.md` L175-186, L241-252 及 `specs/gateway/{agent-capabilities,tool-approval}.md` 已闭合 `ComputerHost.prepare` 直接命中 `workerSeat`、禁止重入 `root.ctx.tools.execute`、全部 4 处放行点（`agent-config.ts:210-211`、`policy.ts:426`、`manager.ts:551, 994`）及 6 条 `dshSeats` 回收与 `ToolSelection.update` 路径。 | **closed** |
| **R1-C2** | `accepted` | `design.md` L167-169, L187-204, L253-262 及 `specs/gateway/tool-approval.md` L82-85 已闭合：① 显式剔除 `contextTools`、`nativeDefaults` 与全部主 Agent 专属工具并对齐 `plugin_manager` 门控；② 明确区分 `extensions.ts`（`~/.nanoassistant/plugins/plugins.json` 前后 diff）与 `WorkspaceExtensions`（`agentHome/plugins/`）；③ 改用派工冻结 `WorkerDispatchContext` 审批（复用 `bindWorker` 审批卡与 `externalEvent` fail-closed）+ 实时白名单重检 + 公开 `handler.execute`；④ 闭合 `NANO_WORKER_TOOLS_KEY`（env-only）、`tools/list`+`tools/call` IPC 及三家 CLI 放行。 | **closed** |
| **R1-C3** | `accepted` | `design.md` L111-126 与 `specs/gateway/tool-approval.md`、`specs/im/agents-nodes.md` 已闭合：① `roleDocument`/`MemoryDocuments` 沙箱根迁至 `agentHome`、`buildPolicy(config, cwd, agentHome)` 与 `defaults.json:16,18` 锚定 `${agentHome}`、保持 `file-approval.ts` 快速放行不越界至 `plugins/`；② `roleHome`/`creationRoleHome` 替代 `exclusiveRoleWorkspace`、`configuration.role` 与 `DocumentMemory.forConfig` 改按 `agentHome` 定位加锁、解除 `control.ts` 共享 workspace 拦截；③ `preview()` 明确既有 Agent 只读透传与新建 Agent 隔离。 | **closed** |
| **R1-C4** | `accepted` | 4 份 delta-spec 共 21 项 `MODIFIED Requirements` 均已完整保留仍适用 canonical Scenarios，且 6 处冲突 canonical Requirements 全部纳入修订；`docs_check.py` 对 `feat-880` 0 错误。 | **closed** |
| **R1-W1** | `accepted` | `design.md` L136-161 定稿 `SkillRoot`（`source` + `audience?: 'root_only' | 'shared'`）；`dreaming-agent.ts` 定位 `root_only` 内置目录；`capabilities.ts` 为全部默认内置 Skill 保持 `default_on: true` 并映射至 `global` 组；`runtime.ts:269` 只读统计外置；`~/.nanoassistant/skills/` 非内置用户 Skill 迁入 `~/.agents/skills/`。 | **closed** |
| **R1-W2** | `accepted` | `design.md` L128-130, L160, L221 及 `specs/gateway/service-lifecycle.md` 已补齐 `removeAgent` 清理 `agentHome` 与路径重叠保护、`WorkflowCatalog` 注入 `agentHome`、`main.ts` 按 `agent_id` 读 `HEARTBEAT.md` + `heartbeat.ts` 路径与提示词同步、Skill state 迁移重算新 `.agents/skills/` hash 与 `files.ts:155`。 | **closed** |
| **R1-W3** | `accepted` | `design.md` L205-209 已修正 Claude `--add-dir` 权限描述并强制 `existsSync` 过滤；明确 8 KiB 有界单行索引与 Claude `0o600` 临时 `mcp.json`/`prompt.txt` 规避长度上限；明确记录外部 CLI 原生 `.agents/skills/` 扫描与 `explicit_denylist` 边界。 | **closed** |
| **R1-W4** | `accepted` | `design.md` L271-284 与 M1/M2 退出标准已完整纳入全部 6 处代码文案位置与 6 组随包内置 Skills（含 `cua-driver/NANO.md` 核对）。 | **closed** |
| **R1-W5** | `accepted` | `deployment-prompt.md` 已补齐适用范围、动态路径、停服前 `config.yaml`/`plugins.json` 审计、非内置全局 Skill 强制迁移、完整回滚闭环与生产只读核对边界；`design.md` 五端对齐矩阵已补齐 Web i18n（`native-sync`）与 iOS `CapabilitySelection.swift` 插件独占文案。 | **closed** |
| **R1-R1..R3** | `accepted` | 行号引用已修正、`workspace_already_assigned` 处置已明确、内置 Skill UI 分组策略已定稿、共仓删除回归已写入 M1 与 Runbook。 | **closed** |

---

### Issues

无（0 CRITICAL / 0 WARNING）。

---

### Recommendations

- **R2-R1（实施提醒，不阻断）**：在 M2 落地 `ComputerHost.prepare(exec)` 时，确保 `seat` 命中 DSH Worker 后，`sessionOwnerContext`、`BrowserBackend`/`DesktopBackend` 的工作目录及 `NanoApproval.classifyAction` 所消费的主人上下文均显式取自 `seat.root` 而非 `exec.agent`（避免 `host.ts:325-328` 仍误用局部 `const root = exec.agent` 导致 DSH Worker 取不到主人会话上下文）。
