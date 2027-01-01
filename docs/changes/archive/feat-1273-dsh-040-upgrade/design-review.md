# Design Review: feat-1273-dsh-040-upgrade

## Round 1

### Metadata

- **Reviewer**: Independent Gate 2 Design Reviewer (Antigravity)
- **Target**: `docs/changes/feat-1273-dsh-040-upgrade/{spec.md, deferred-opportunities.md, design.md, M1/, M2/}`
- **review_mode**: `full`
- **mode_reason**: Gate 2 首次独立完整设计审查（覆盖现状断言、架构决定、用户约束、契约增量、五端对齐、专项能力设计模式、审查安排与 Milestone 退出标准）。
- **started_at**: `2027-01-01T01:54:32+09:00`
- **completed_at**: `2027-01-01T02:00:30+09:00`
- **duration**: `~6m`

### Verdict

**Issues Found** — `3 CRITICAL / 3 WARNING`

> 整体方向正确（复用 DSH 原生 `llm-deepseek` + `deepseek-auth`、隔离 React 19 于轨迹查看器 iframe、以确定性生成脚本替换手工静态模型目录、显式禁用 `session-environment` 等高风险插件、拆分 M1/M2 正交里程碑），但在沿实际产品组装入口逐层核验时，发现 3 处会导致下游实施直接失败或破坏存量兼容的阻断性设计断链，以及 3 处需补齐的契约/门禁/同步缺口。

### Coverage 与证据

- **现状断言核对**：核验了 `package.json`、`Dockerfile`、`packages/dsh-integration/{package.json,cordis.patch.yml,src/*}`、`packages/product-contracts/src/{node-rpc.ts,im-onboarding-http.ts,runtime-control-rpc.ts,trajectory.ts,builtin-model-catalog.ts}`、`apps/im-server/src/onboarding.ts`、`apps/node/src/{providers.ts,model-setup.ts,model-probe.ts,configuration.ts,capabilities.ts,capability-requests.ts,runtime-hosts.ts,runtime-partitions.ts,guardrail-service.ts,worker-models.ts,solo-bridge.ts,evaluation-archive.ts,main.ts}`、`packages/trajectory-ui/`、`packages/dsh-trajectory-viewer/`、`scripts/{build-desktop-archives.py,desktop_archive_graph.py,docs_check.py,check_platform_parity.py,ci_change_scope.py}`、`apps/desktop/src/local_node/{bundle.rs,tests.rs}`、`packaging/desktop/*`、`src/IM/frontend/src/features/settings/models/*`、`src/IM/ios/NanoIM/Features/Me/*` 与 `packages/personal-assistant/assets/skills/{nanoassistant-docs,nano-plugin-development}`。发现多处文件遗漏与运行期断链（见 `R1-C1`、`R1-C2`、`R1-C3`、`R1-W2`）。
- **需求覆盖与用户约束**：对齐 `spec.md` Q1–Q4 与 `deferred-opportunities.md`（不另建逐厂目录、DeepSeek 走原生 `llm-deepseek`、锁 `0.4.0-rc.2`、关闭会话搜索/辅助模型/多目录工作区/自动续跑/自带电脑操作与连接器、不做无授权付费实调）。存量 `deepseek` 无损兼容与过滤坏入口的“存量保护”在当前设计细节下未能闭环（见 `R1-C2`）。
- **架构与复用判断**：
  - 依赖边界符合 `AGENTS.md` / `SPEC.md` / `tests/contract/test_runtime_dependency_contract.py`：仅 `packages/dsh-integration`、`packages/trajectory-ui`、`packages/dsh-trajectory-viewer` 导入公开 `@deepseek-ai/*` exports；`apps/node` 经 `@nano/dsh-integration/client` 通信；IM/PA/Channels 不引入 DSH。
  - 复用合理：直接复用 `llm-deepseek`、`impliedReasoningLevel`、独立 iframe 轨迹查看器（避免牵连 `src/IM/frontend` React 18）、`NativeModelSetup` 事务模型与确定性生成脚本，未造冗余抽象。
  - 职责缺口：跨进程 Schema 边界（`product-contracts` + `apps/im-server/src/onboarding.ts`）与 Node 控制面多处 `provider` / `deepseek` 配置转发未在对应模块归口闭合（见 `R1-C1`、`R1-C2`、`R1-W2`）。
  - 一次性部署迁移：判断为「无」成立（不破坏性改写存量 `config.yaml` 与 `.credentials.yaml` 旧记录，保留回退安全），前提是 `R1-C1` 与 `R1-C2` 补齐运行时兼容闭环。
- **专项能力设计模式并入**：
  - **Frontend Experience Review（设计模式）**：模型服务页改动属于已有模型行与「模型能力」折叠区内的轻量只读信息补充，不改页面骨架或交互流程；遵循 `prototype-and-runbook.md#原型的判断范围`，无需生成独立 `prototype.html` 或 iOS 原型。信息组织清晰（可调 / 固定 / 不支持三态 + 切换入口提示），但须先打通 `R1-C1` 透传链及 `R1-C2` 存量 `deepseek` 目录查找。
  - **Agent Context Review（设计模式）**：已识别全部受影响 Consumer（Global/PA/SingleThread 根会话、子 Agent、Workflow 子执行、`review-session.ts`、加载 `nanoassistant-docs` 的 PA）及上下文生命周期（`prompt-assembly.ts`、禁用 `session-environment`/`session-search-sqlite`/`auxiliary-model`、`dsh-agent-context@0.4.x` 保持 4 个固定工具不变、压缩保留推理档位、DeepSeek 原生缓存优化与 `nanoassistant-docs` 更新）。仍缺 `getting-started.md` Node 版本同步（`R1-C3`）及 `nano-plugin-development` / 离线评测宿主核对（`R1-W3`）。
- **审查安排与录屏核对**：已完整勾选 `change-code-review`、`agent-context-review`、`frontend-experience-review`、`product-journey-review`，并明确基于隔离真栈 + 受控本地 Mock 上游（遵守 `spec.md` 禁止无授权付费实调约束）+ `verify-context-cache-prefix` + Web `1440×900` 关键旅程录屏，与可见影响相称、无降级违规。
- **Delta-spec 与 Milestone 核对**：canonical target 文件路径与 4 个目标 Requirement 标题均经实际文件核实存在（`docs/specs/gateway/agent-capabilities.md` 与 `docs/specs/im/agents-nodes.md:941`）；`M1/.gitkeep` 与 `M2/.gitkeep` 骨架完整，M1→M2 依赖清晰无并行冲突。M1/M2 文件范围与退出标准须补齐下述遗漏项。

### Issues

#### `R1-C1` [CRITICAL] 契约与透传链路断裂：`node.setup` 只读 `reasoning` 与 DSH 控制面 `deepseek`/`refs` 字段会在 Zod Schema 与 IM 路由层被静默剥离

- **位置**：
  - `design.md` §§「关键决策 3 & 5」「接口与数据流」「Milestones (M2)」
  - 实际代码组装链路：
    - `packages/product-contracts/src/node-rpc.ts:168-174`
    - `packages/product-contracts/src/im-onboarding-http.ts:13-22`
    - `apps/im-server/src/onboarding.ts:36-47`
    - `packages/product-contracts/src/runtime-control-rpc.ts:54-56, 75-85, 250-267`
    - `apps/node/src/runtime-partitions.ts:267-270`
- **证据**：
  1. `design.md` 计划由 `apps/node/src/model-setup.ts` 在 `services[].models[]` 和 `catalog[].models[]` 新增只读 `reasoning` 字段供 Web/Desktop/iOS 渲染，但全链路的三个强校验边界均未纳入设计与 M2 范围：
     - `packages/product-contracts/src/node-rpc.ts:169-174` 中 `setup` 的 `services[].models[]` 与 `catalog[].models[]` Zod schema 未定义 `reasoning`（Zod 默认 `strip` 未知字段）；
     - `packages/product-contracts/src/im-onboarding-http.ts:13-22` 复用上述 schema 构造 `ServiceModel`、`CatalogProvider` 及 Fastify 响应校验；
     - `apps/im-server/src/onboarding.ts:42, 47` 的 `setupStatus()` 显式字段白名单仅拷贝 `['name', 'id', 'display_name', 'context_window', 'max_tokens', 'input']` 和 `['id', 'name', 'contextWindow', 'maxTokens', 'inputModalities']`，会直接丢弃 `reasoning`。
  2. `design.md` 计划让 `providerProfiles()` 拆出 `deepseek` 配置通道，并让 `NativeModelSetup.snapshot()` / `sync()` 扩展携带 `refs`（受管 `DEEPSEEK_API_KEY`）与 `deepseek` 端点配置，但未更新 `packages/product-contracts/src/runtime-control-rpc.ts`：
     - `providerSnapshot`（54 行）、`setupCandidate`（55 行）、`initialize`（75 行）、`model.setup.restore`/`stage`/`test`（250-264 行）与 `configuration.inspect`（267 行）均未声明 `deepseek` 与 `refs`；
     - 更直接地，`apps/node/src/runtime-partitions.ts:270` 在启动独立 PA 分区时显式执行 `return modelControl['model.setup.snapshot'].result.parse(snapshot);`，Zod 会静默剥离 `refs` 与 `deepseek`，导致 PA 独立分区收不到原生 DeepSeek 密钥与端点配置。
- **未修后果**：按当前设计实施后，① Web/Desktop/iOS 模型服务页永远收不到内置模型的只读 `reasoning` 信息，且 TS 类型无法通过；② 独立 PA 分区冷启动或模型变更同步后无法使用 DeepSeek 原生直连。
- **修订要求**：将 `packages/product-contracts/src/{node-rpc.ts,im-onboarding-http.ts,runtime-control-rpc.ts}` 与 `apps/im-server/src/onboarding.ts` 纳入设计「接口与数据流」与 M2 范围，明确各边界对只读 `reasoning`、`deepseek` 配置与受管 `refs` 的精确 Schema 增量与向后兼容规则。

#### `R1-C2` [CRITICAL] 存量 `native: true, name: 'deepseek'`（及被过滤内置服务商）与 `effectiveDshProvider` 控制面闭环存在多处崩溃与断链

- **位置**：
  - `design.md` §§「关键决策 3 & 4」「接口与数据流」「Milestones (M2)」
  - 实际代码组装链路：
    - `apps/node/src/model-setup.ts:368-370, 463, 491, 497-500, 522`
    - `src/IM/frontend/src/features/settings/models/model-service-editor.tsx:379` 与 `src/IM/ios/NanoIM/Features/Me/ModelServicesView.swift:448`
    - `apps/node/src/configuration.ts:407, 412, 426`、`apps/node/src/guardrail-service.ts:67`、`apps/node/src/worker-models.ts:1047`、`apps/node/src/capabilities.ts:62, 93, 107`
    - `apps/node/src/capability-requests.ts:220, 259`、`packages/dsh-integration/src/configuration-inspector.ts:82-87, 378, 436`、`packages/dsh-integration/src/index.ts:879`
    - `apps/node/src/solo-bridge.ts:218, 1241-1295`
- **证据**：
  1. **编辑存量内置服务商必被拒 + 允许重复添加 DeepSeek**：
     - `apps/node/src/model-setup.ts:368-369` 校验 `if (source !== 'custom' && !catalog.some(item => item.provider === source && item.provider !== 'openai-codex')) invalid('Choose an installed API service')`。隐藏 `pi-ai` 的 `deepseek` 并过滤不适用单 API Key 表单的服务商后，老节点编辑存量 `deepseek` 或任何被过滤的既有内置服务商都会被直接拒绝，违背决策 3 与决策 4 的「存量保护」承诺。
     - `model-setup.ts:370` 与 Web/iOS `availableCatalog` 仅按 `item.name === source` 去重：老节点已有 `deepseek` 时仍可将 `deepseek-official` 作为未配置服务再次添加，导致两个服务商共享并冲突覆盖同一 `refs.DEEPSEEK_API_KEY`。
     - Web `model-service-editor.tsx:379` 与 iOS `ModelServicesView.swift:448` 按 `catalog.find(p => p.provider === draft.source)` 查找模型目录；编辑存量 `source === 'deepseek'` 时查不到 `deepseek-official`，模型选择下拉将变空。
  2. **`providerProfiles` 拆分 `deepseek` 导致空引用崩溃与 inspection 退化**：
     - `apps/node/src/model-setup.ts:463, 491, 497-500, 522` 假设 `profiles[provider.name]` 必存在并直接执行 `delete (profiles[provider.name] as Record<string, unknown>).apiKeyEnv`；将原生 DeepSeek 移出 `providers` 后直接抛 `TypeError`，且 `probe()`、`stage`、`rollback`/`restore` 均未透传 `deepseek` 配置。
     - `apps/node/src/capability-requests.ts:220, 259`（设计未列）与 `packages/dsh-integration/src/index.ts:879` 未将 `deepseek` 配置透传至 `ConfigurationInspector`；同时 `packages/dsh-integration/src/configuration-inspector.ts:82-87` 的 `installedProfile()` 仅比对 `[{id:'llm-pi-ai', config:{providers:input.providers}}]`，一旦 `llm-deepseek` 写入 `cordis.patch.yml`，`installedProfile()` 返回 `false`，将破坏 resident preview、fresh empty workspace 快路径与 Windows/慢盘 startup budget，且隔离 inspection worker `initialize`（436 行）缺失 `deepseek` 配置。
  3. **执行侧 `effectiveDshProvider` 映射缺口与 `/effort`、安全审核、Solo 导入失效**：
     - `NodeConfiguration.runtime()`（`configuration.ts:407, 412, 426`）、`apps/node/src/guardrail-service.ts:67`（设计完全未提及）与 `apps/node/src/worker-models.ts:1047`（M2 范围遗漏）都必须统一将存量原生 `deepseek` 映射为 `'deepseek-official'`，否则老节点的对话、备用链、AI 安全审核（PA / `computer_use` LLM Gate）与 DSH Worker 选模都会因向 DSH 传递不存在的 `'deepseek'` provider 失败。
     - 当 `agent.provider` 映射为 `'deepseek-official'` 后，`apps/node/src/capabilities.ts:93` 的 `node.llm.providers.find(p => p.name === agent.provider)` 无法命中存量 `p.name === 'deepseek'`，导致存量老节点 `/effort` 命令静默消失（`62/107` 行的 `model_reasoning` 键名查询也需同步按规范键匹配）。
     - `apps/node/src/solo-bridge.ts:218` 的 `findMatchingTeamProvider` 仅比较 `candidate.name === soloProvider.name`，当 Solo 与 Team 分别持有存量 `deepseek` 与新建 `deepseek-official` 时无法归并为同一服务，且 `createDaemonModelImporter`（1241–1295 行）与 `syncDiskPersonalPartitionCredentials` 需同步传递 `deepseek` 与 `refs`。
- **未修后果**：直接违反 `spec.md`「存量节点已配置的 DeepSeek 服务升级后平滑衔接」验收标准，造成编辑报错、新建崩溃、安全审核不可用、`/effort` 消失及 Solo→Team 导入重复冲突。
- **修订要求**：在设计中补全 `effectiveDshProvider` / `isNativeDeepSeekProvider` 在上述全部控制面与客户端目录查表处的精确契约，将 `apps/node/src/{guardrail-service.ts,capability-requests.ts,worker-models.ts}` 补入 M2 范围，并明确 `installedProfile()`、`model-setup.ts` 查重/存量编辑放行、`capabilities.ts` 反查与 `solo-bridge.ts` 归并逻辑。

#### `R1-C3` [CRITICAL] DSH `0.4.0-rc.2` 破坏性 API、版本常量与 Node `24.22.3` 升级落点多处遗漏，且与《五端对齐矩阵》冲突

- **位置**：
  - `design.md` §§「现状分析」「关键决策 1、6 & 7」「五端对齐矩阵」「Milestones (M1)」
  - 实际代码与交付载体：
    - `ctx.tools.schemas()` 19 处生产调用：`packages/dsh-integration/src/{agent-config.ts,capabilities.ts,evaluation/control.ts,index.ts,knowledge/dreaming-agent.ts,local-workers/manager.ts,mcp/dynamic-mcp.ts,policy/codex.ts,workspace-tools.ts}`（另 3 个测试文件）
    - 轨迹版本硬编码：`packages/product-contracts/src/trajectory.ts:3`（`TRAJECTORY_VERSION = '0.2.2-rc.5'`）、`packages/dsh-trajectory-viewer/build.mjs:10`（`const version = '0.2.2-rc.5'`）、`SPEC.md:9`、`.agents/skills/verify-context-cache-prefix/SKILL.md:59` 及 4 个轨迹测试文件
    - Node `24.22.1` 交付载体与断言：`Dockerfile:3`、`apps/desktop/src/local_node/{bundle.rs:190,194, tests.rs:268,270}`、`packaging/desktop/macos/{mac-candidate.sh:85, smoke.sh:48}`、`packaging/desktop/windows/{DesktopGatewayHost.cs:825, smoke.ps1:113}`、`scripts/mini_ios/{run.sh:19, rehearse-release.sh:30}`、`tests/contract/test_mini_{release,worker_storage}.py`、`tests/integration/test_e2e_ui.py:55`、`packages/personal-assistant/assets/skills/nanoassistant-docs/references/getting-started.md:27`
- **证据**：
  1. 决策 6 表格仅提到迁移 `index.ts:874` 的 `ctx.tools.schemas(agent)` 为 `ctx.tools.getAll(agent)`，漏列其余 18 处生产调用（涵盖工具白名单、动态 MCP、工作区插件、Dreaming、Codex 审批与 Worker 目录）。若上游 `0.4.0-rc.2` 移除了 `schemas()`，上述 9 个核心模块将全部编译失败。
  2. M1 仅列出 `packages/dsh-trajectory-viewer/src/boot.jsx` 版本更新，漏列共享常量源 `packages/product-contracts/src/trajectory.ts:3`（`TRAJECTORY_VERSION`）与构建脚本 `packages/dsh-trajectory-viewer/build.mjs:10`；若漏改，构建校验或运行期握手必报 `Trajectory viewer version mismatch`。
  3. 决策 1 决定将最低 Node 与桌面打包版本升至 `24.22.3`，但：
     - 未覆盖 `Dockerfile:3`（`ARG NODE_VERSION=24.22.1`），导致 IM 镜像构建仍停留在 `24.22.1`；
     - 未覆盖 `packaging/desktop/macos/{mac-candidate.sh,smoke.sh}`、`packaging/desktop/windows/{DesktopGatewayHost.cs,smoke.ps1}`、`scripts/mini_ios/*` 与相关测试的精确 `v24.22.1` 断言；
     - `apps/desktop/src/local_node/{bundle.rs,tests.rs}` 在 Rust 源码中硬编码了 `node-v24.22.1-darwin-arm64` / `node-v24.22.1-win-x64`，与《五端对齐矩阵》中两行 Desktop 声称「不修改 `apps/desktop/` Rust 原生壳代码/源码」直接矛盾；
     - 随包内置说明书 `packages/personal-assistant/assets/skills/nanoassistant-docs/references/getting-started.md:27` 仍写 `Node.js 24.22.1 LTS` / `^24.22.1 || ^26.12.1`，未纳入随包 Skill 同步范围。
- **未修后果**：M1 编译失败、轨迹查看器握手失败、macOS/Windows 桌面打包 smoke 与 Docker 镜像构建失败、随包产品手册版本失实，以及五端对齐矩阵与实际代码变更不一致。
- **修订要求**：补齐 M1 全部受影响文件清单（含全部 `tools.schemas` 调用点、`trajectory.ts`、`build.mjs`、`Dockerfile`、`packaging/desktop/*`、`apps/desktop/src/local_node/*`、`scripts/mini_ios/*`、`getting-started.md`、`SPEC.md` 等），并同步修正《五端对齐矩阵》中 Desktop (macOS) / Desktop (Windows) 的实际改动说明与处置方式。

#### `R1-W1` [WARNING] `check_platform_parity.py` 关键场景门禁（`settings` Journey）与契约校验未在设计中预置闭环

- **位置**：
  - `design.md` §§「五端对齐矩阵」「Milestones (M2)」
  - 实际门禁：`scripts/ci_change_scope.py:253-273`、`scripts/check_platform_parity.py:114-127`
- **证据**：
  - M2 修改 `packages/personal-assistant/assets/skills/nanoassistant-docs/references/web-im-and-agents.md`，该路径是 `scripts/ci_change_scope.py:268` 中 `JOURNEYS["settings"].shared` 的精确触发器。
  - 命中后，`scripts/check_platform_parity.py:_journey_errors` 强制检查 `settings/Web`（`agent-detail-page.tsx` 等）与 `settings/iOS`（`AgentConfigView.swift` 等）：若这两端设置页不改代码，CI 会直接报 `[JOURNEY_MISSING]`，除非在 `review.md` 按规范补齐 `场景/端 | 判断 | 测试 | 理由` 表（`retained` + `agent-edit.test.tsx` / `AgentContractsTests.swift`）并核实测试覆盖。
  - 此外，补齐 `R1-C1`/`R1-C3` 后将修改 `packages/product-contracts/src/`，M2 退出标准需纳入 `pnpm check:client-contracts`；若同时修改 `apps/desktop/` Rust 源码（`R1-C3`），需确保五端矩阵的 `Desktop (macOS)` / `Desktop (Windows)` 声明与 `check_platform_parity.py` 的 `PLATFORM_SURFACE_PREFIXES` 双向校验完全一致。
- **未修后果**：收尾阶段触发 `check_platform_parity.py` 阻断，或遗漏核对助手设置页是否受默认推理档位修复影响。
- **修订要求**：在「五端对齐矩阵」或 M2 退出标准中明确 `settings` 关键场景复核处置（核实 Web/iOS 助手设置页既有实现是否 `retained` 并在 `review.md` 记录对应测试），并补充 `pnpm check:client-contracts` 校验。

#### `R1-W2` [WARNING] `ModelSetup` 读取缓存 `model_reasoning` 的依赖路径未闭合，且 `defaultReasoning`/`resolveModelReasoning` 缺少 `provider` 语境参数

- **位置**：
  - `design.md` §§「关键决策 5」「接口与数据流」
  - 实际代码：`apps/node/src/main.ts:235-240`、`apps/node/src/model-setup.ts:151, 154-174, 240-255, 459`、`apps/node/src/capability-requests.ts:62, 224`、`apps/node/src/configuration.ts:397-402, 425`、`apps/node/src/worker-models.ts:1043`
- **证据**：
  1. 决策 5 写明 `apps/node/src/model-setup.ts` 结合「缓存的 DSH `model_reasoning` 与 `BUILTIN_MODEL_CATALOG`」投影内置模型只读 `reasoning`，但 `main.ts:235` 构造 `ModelSetup` 时并未注入 `CapabilityRequests` 或缓存读取回调，`modelReasoningCache` 为 `CapabilityRequests` 私有字段。设计未说明两者如何共享缓存，也未说明从未调用过 `capabilities.resolve` 时（如首次进入模型服务页）如何处理静态目录之外动态同步到的官方模型（例如 DeepSeek `/models` 返回的新模型）。
  2. `configuration.ts:397, 425`、`model-setup.ts:151, 459`、`worker-models.ts:1043` 当前仅传 `ModelDefinition` 调用 `defaultReasoning(selected)` / `resolveModelReasoning(selected)`，未传递 `provider.native` 与规范 provider 名；按决策 5「仅 `native: true` 从 `BUILTIN_MODEL_CATALOG` 兜底」，这些调用点需明确新的参数签名，才能在存量节点 `config.yaml` 未显式保存 `reasoning` 时避免继续落空。
- **未修后果**：实施阶段容易出现 `ModelSetup` 与 `CapabilityRequests` 各自为政、或 `configuration.runtime()` 忘记按 `native` 兜底导致默认推理档位仍与 UI 割裂。
- **修订要求**：在「接口与数据流」明确 `ModelSetup` 读取运行时 `model_reasoning` 缓存的注入接口（以及 `model-setup` 持久化已探测 `reasoning` 后的兜底优先级），并明确 `resolveModelReasoning` / `defaultReasoning` 接收 `provider` 语境的新签名与全部调用点。

#### `R1-W3` [WARNING] 离线评测底座同步、随包 `nano-plugin-development` 核对及 Runbook/外部前置细节缺口

- **位置**：
  - `design.md` §§「关键决策 1」「Agent Context Engineering 影响与验证」「Runbook for Reviewer」「Milestones (M1/M2)」
  - 项目规范与代码：`docs/development/change-workflow.md#离线评测底座同步`、`docs/development/change-workflow.md#随包内置-skill-同步`、`evals/{global_agent_redteam/redteam-stub-plugin.mjs,pa_owner_boundary/worker-stub-plugin.mjs,context_handoff/README.md}`、`packages/personal-assistant/assets/skills/nano-plugin-development/`
- **证据**：
  1. M1 修改 `packages/dsh-integration/src/evaluation/{halo-runtime,history,dolphinbench-runtime}.ts`，按 `change-workflow.md#离线评测底座同步` 须同步核对受影响 `evals/` 宿主（含直接解析 `@deepseek-ai/dsh-llm` 的 `evals/global_agent_redteam/redteam-stub-plugin.mjs`、`evals/pa_owner_boundary/worker-stub-plugin.mjs` 及 `evals/context_handoff/README.md:52` 的 Node 版本标注）与 `tsc -p evals/tsconfig.json`，设计中未提及。
  2. 随包内置 Skill 核对仅覆盖 `web-im-and-agents.md`，未涵盖升级 DSH `0.4.0-rc.2` 公开 API 后对 `nano-plugin-development` 指引/模板与 `packages/personal-assistant/tests/sync-builtin-skills.test.ts` 的回归核对。
  3. `Runbook for Reviewer` 声称可通过 `DEEPSEEK_BASE_URL` 将原生 DeepSeek 默认官方端点导向本地回环 Mock，但设计未核实 `dsh-llm-deepseek@0.4.0-rc.2` 是否支持该环境变量（若不支持，需说明如何在不覆盖 `llm-deepseek.models` 的前提下以受控本地 Mock 验证默认官方路由）；同时仓外依赖 `Mrchen116/dsh-agent-context` 的发布/验收门禁顺序应在 M1 前置条件中显式写明。
- **未修后果**：可能遗漏评测宿主破坏或随包 Skill 漂移，且 M2 reviewer 按 Runbook 复现原生 DeepSeek 默认端点 Mock 时可能遇阻。
- **修订要求**：在 M1/M2 范围与退出标准补充 `evals/` 宿主核对与 `sync-builtin-skills.test.ts` / `nano-plugin-development` 核对；在 Runbook 中明确原生 DeepSeek 默认官方端点在无公网付费实调下的可验证 Mock 注入方式，并在验收前置写明 `dsh-agent-context` 新版 release 发布先决条件。

### Recommendations

- **`R1-R1`**：建议在「契约层增量 (delta-spec)」中显式列出被更新 Requirement 下哪些既有 Scenario 保持不变、哪些为新增/修改（并顺带核对 `docs/specs/im/ios-client.md` 是否存在与模型服务页相关的平行描述），方便实施与 `change-code-review` 逐条校对。
- **`R1-R2`**：建议在 `apps/desktop/src/local_node/bundle.rs` 与 `packaging/desktop/windows/DesktopGatewayHost.cs` 中将开发期 `.cache/desktop-archives/node-v24.22.1-*` 硬编码路径改为按目录前缀扫描或单一常量生成，减少后续每次升级 Node 安全小版本时的跨语言多点改动。
- **`R1-R3`**：Web 模型服务页拟将 `max` 档位展示为「最高」、`off` 为「关闭」，而 iOS 现有 `ModelServiceModels.swift:15`（`reasoningLevelLabel`）将 `max` 映射为「最大」、`off` 映射为「关闭思考」；建议 M2 顺手核对双端档位中文译名与助手设置页是否统一，提升跨端术语一致性。

### Author Resolutions (Round 1)

- **`R1-C1`**: `accepted` — 已核实 `packages/product-contracts/src/{node-rpc.ts,im-onboarding-http.ts,runtime-control-rpc.ts}`、`apps/im-server/src/onboarding.ts` 与 `apps/node/src/runtime-partitions.ts:270` 确会静默剥离未声明的只读 `reasoning` 与 `deepseek`/`refs`。已在 `design.md` §§「现状分析」「架构总览」「关键决策 3 & 5」「接口与数据流」「五端对齐矩阵」「Milestones (M2)」完整补齐跨层 Zod Schema 与 `setupStatus()` 白名单透传设计。
- **`R1-C2`**: `accepted` — 已逐点核实 `apps/node/src/{model-setup.ts,configuration.ts,guardrail-service.ts,worker-models.ts,capabilities.ts,capability-requests.ts,solo-bridge.ts}`、`packages/dsh-integration/src/{configuration-inspector.ts,client.ts,index.ts}` 及 Web/iOS 目录查表处的兼容断链。已在 `design.md` §§「关键决策 3 & 4」「接口与数据流」「Milestones (M2)」补充单一映射函数 `isNativeDeepSeekProvider` / `effectiveDshProvider` / `canonicalCatalogProvider`、`buildProviderPatches`、存量内置服务商编辑放行、跨别名去重、空引用规避、`/effort` 与安全审核/Worker 映射以及 Solo→Team 归并闭环。
- **`R1-C3`**: `accepted` — 已核实 `ctx.tools.schemas()` 19 处生产调用、`packages/product-contracts/src/trajectory.ts:3`、`packages/dsh-trajectory-viewer/build.mjs:10` 及 Node `24.22.1 → 24.22.3` 涉及的 `Dockerfile`、`apps/desktop/src/local_node/{bundle.rs,seed.rs,tests.rs}`、`packaging/desktop/*`、`scripts/mini_ios/*`、`getting-started.md` 与测试文件。已全部补入 `design.md` §§「现状分析」「关键决策 1 & 6」「接口与数据流」「Milestones (M1)」，并将 `## 五端对齐矩阵` 中 `Desktop (macOS)` 与 `Desktop (Windows)` 同步修正为 `native-sync` 并写明 `cargo test` 验证投影。
- **`R1-W1`**: `accepted` — 已核实 `scripts/ci_change_scope.py:268` 与 `scripts/check_platform_parity.py`。已在 `design.md` §§「五端对齐矩阵」「本次审查安排」「Milestones (M1/M2)」明确 `settings/Web` 与 `settings/iOS` 的 `retained` 核查与测试证据登记、`pnpm check:client-contracts` 及 `python3 scripts/check_platform_parity.py` 门禁。
- **`R1-W2`**: `accepted` — 已核实 `apps/node/src/{main.ts,capability-requests.ts,model-setup.ts,providers.ts}`。已在 `design.md` §§「关键决策 5」「接口与数据流」明确 `CapabilityRequests.getModelReasoningCache()` 注入 `ModelSetup` 的三级兜底链路，以及 `resolveModelReasoning` / `defaultReasoning` / `supportedReasoningLevels` 新增 `context?: { provider?: string; native?: boolean }` 参数与全部调用点。
- **`R1-W3`**: `accepted` — 已在 `design.md` §§「关键决策 1」「Agent Context Engineering 影响与验证」「Runbook for Reviewer」「Milestones (M1/M2)」补齐 `evals/` 离线评测宿主与 `tsc -p evals/tsconfig.json` 核对、`nano-plugin-development` 与 `sync-builtin-skills.test.ts` 回归、经源码核实的 `DEEPSEEK_BASE_URL` 受控本地 Mock 注入与 `/models` 列表单测分工，以及 `Mrchen116/dsh-agent-context` M1 Step 0 外部发布先决条件。
- **`R1-R1`**: `accepted` — 已在 `design.md` §「契约层增量 (delta-spec)」拆分列出保留 vs 更新/新增 Scenario，并补入 `docs/specs/im/ios-client.md`（`Scenario: 创建与模型服务`）。
- **`R1-R2`**: `accepted` — 已在 `design.md` §「关键决策 1」纳入 `apps/desktop/src/local_node/bundle.rs` 与 `packaging/desktop/windows/DesktopGatewayHost.cs` 开发期 Node 缓存路径单一常量/前缀扫描优化。
- **`R1-R3`**: `accepted` — 已在 `design.md` §「关键决策 5」纳入 Web 与 iOS 推理档位中文译名统一核对。


## Round 2

### Metadata

- **Reviewer**: Independent Gate 2 Design Reviewer (Antigravity, same reviewer as Round 1)
- **Target**: `docs/changes/feat-1273-dsh-040-upgrade/{spec.md, deferred-opportunities.md, design.md, M1/, M2/}`
- **review_mode**: `delta`
- **mode_reason**: 需求（`spec.md`）与核心产品边界未变化；本轮针对 Round 1 的 3 CRITICAL / 3 WARNING 及 3 Recommendations 修订了跨层契约 Schema、控制面映射闭环、M1/M2 文件范围与五端对齐矩阵（Desktop 调整为 `native-sync`），属于有界设计变更与波及范围复审。
- **started_at**: `2027-01-01T02:04:17+09:00`
- **completed_at**: `2027-01-01T02:06:30+09:00`
- **duration**: `~2m`

### Verdict

**Approved** — `0 CRITICAL / 0 WARNING`

> Round 1 全部 6 项问题（`R1-C1`–`R1-C3`、`R1-W1`–`R1-W3`）及 3 项建议（`R1-R1`–`R1-R3`）均已在 `design.md` 实质闭环，且新增契约边界、五端矩阵变更、delta-spec 目标与 Milestone 退出标准均经仓内代码核实无冲突，可以进入实施阶段。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮复核证据 | 状态 |
|---|---|---|---|
| `R1-C1` | `accepted` | `design.md` §§「关键决策 3 & 5」「接口与数据流」「Milestones (M2)」已将 `packages/product-contracts/src/{node-rpc.ts,im-onboarding-http.ts,runtime-control-rpc.ts}`、`apps/im-server/src/onboarding.ts` 与 `apps/node/src/runtime-partitions.ts:270` 完整纳入；明确复用 `readonlyModelReasoning` 仅挂接于 `setup` 响应输出（保持 `setupInput`/`sealedModel` 严格入参），`onboarding.ts` 白名单透传 `reasoning`，`runtime-control-rpc.ts` 扩展 `deepseekRouteConfig` 与 `managedRefs` 覆盖 `providerSnapshot`/`setupCandidate`/`initialize`/`restore`/`catalog`/`configuration.inspect`，PA 独立分区解析不再剥离字段。 | `closed` |
| `R1-C2` | `accepted` | `design.md` §§「关键决策 3 & 4」「接口与数据流」「Milestones (M2)」已补齐 `isNativeDeepSeekProvider` / `effectiveDshProvider` / `canonicalCatalogProvider` 与 `buildProviderPatches` 单一事实源，逐一闭合：① 目录白名单仅约束新建（`!previous`），放行存量内置服务商编辑；② 按 `effectiveDshProvider` 与 `canonicalCatalogProvider` 跨别名防重及 Web/iOS 目录查表；③ `model-setup.ts` 拆解 `{ providers, deepseek }` 不访问 `profiles[provider.name]`；④ `capability-requests.ts`、`index.ts`、`configuration-inspector.ts`（`installedProfile()` + 隔离 worker `initialize`）透传 `deepseek` 并复用 `buildProviderPatches`；⑤ `configuration.ts`、`guardrail-service.ts`、`worker-models.ts`、`capabilities.ts`（反查 `/effort`）与 `solo-bridge.ts`（归并 `deepseek`/`deepseek-official` 与同步 `refs.DEEPSEEK_API_KEY`）全部纳入闭环与 M2 范围。 | `closed` |
| `R1-C3` | `accepted` | `design.md` §§「现状分析」「关键决策 1 & 6」「五端对齐矩阵」「Milestones (M1)」已补齐全部 9 个生产文件共 19 处 `ctx.tools.schemas() → getAll()`（并要求 `policy/codex.ts:176` 显式投影纯 schema 避免泄漏函数引用）、`packages/product-contracts/src/trajectory.ts:3`、`packages/dsh-trajectory-viewer/build.mjs:10`、`SPEC.md:9`、`.agents/skills/verify-context-cache-prefix/SKILL.md:59`、4 个轨迹测试，以及全链路 Node `24.22.3` 载体（`Dockerfile:3`、`apps/desktop/src/local_node/{bundle.rs,seed.rs,tests.rs}`、`packaging/desktop/{macos,windows}/*`、`scripts/mini_ios/*`、`getting-started.md:27` 与契约测试）；同时将《五端对齐矩阵》中 `Desktop (macOS)` 与 `Desktop (Windows)` 修正为 `native-sync` 并对齐 `apps/desktop/` 改动与 `cargo test` 验证，核对 `scripts/check_platform_parity.py:55-65` 的 `PLATFORM_SURFACE_PREFIXES` 双向校验完全匹配。 | `closed` |
| `R1-W1` | `accepted` | `design.md` §§「五端对齐矩阵」「本次审查安排」「Milestones (M1/M2)」已明确 `web-im-and-agents.md` 命中 `settings` Journey 时的 `settings/Web`（`agent-edit.test.tsx`）与 `settings/iOS`（`AgentContractsTests.swift`）`retained` 核查及 `review.md` 登记，并纳入 `pnpm check:client-contracts` 与 `python3 scripts/check_platform_parity.py` 退出标准。 | `closed` |
| `R1-W2` | `accepted` | `design.md` §§「关键决策 5」「接口与数据流」已闭合 `CapabilityRequests.getModelReasoningCache()` 经 `main.ts` 注入 `ModelSetup` 的三级只读投影链路（含 `isNativeDeepSeekProvider` 动态模型恒定四档默认 `high` 兜底），并明确 `resolveModelReasoning` / `defaultReasoning` / `supportedReasoningLevels` 新增 `context?: { provider?: string; native?: boolean }` 参数及 4 处控制面调用点。 | `closed` |
| `R1-W3` | `accepted` | `design.md` §§「关键决策 1」「Agent Context Engineering 影响与验证」「Runbook for Reviewer」「Milestones (M1/M2)」已补齐 `evals/` 宿主（`redteam-stub-plugin.mjs`、`worker-stub-plugin.mjs`、`context_handoff/README.md`、`tsc -p evals/tsconfig.json --noEmit`）、`nano-plugin-development` 与 `sync-builtin-skills.test.ts` 核对、`DEEPSEEK_BASE_URL` 本地 Mock 注入与 `/models` 单测分工，以及 `Mrchen116/dsh-agent-context` M1 Step 0 外部发布先决条件。 | `closed` |

### Coverage 与证据（Delta 范围与保留引用）

- **本轮变更及波及范围核验**：
  - 新增 `docs/specs/im/ios-client.md` delta-spec 目标：已核实 `docs/specs/im/ios-client.md:280` 确为 `#### Scenario: 创建与模型服务`（隶属 `Requirement: 原生日常页面优先呈现任务内容与下一步`）；`docs/specs/gateway/agent-capabilities.md` 与 `docs/specs/im/agents-nodes.md` 所列保留/更新 Scenario 名称与仓内原文逐字一致。
  - 更新后的《五端对齐矩阵》：5 个精确平台行全部符合 `scripts/docs_check.py:130` 规范，5 端均为 `native-sync` 且均对应真实源码落点与独立测试投影，满足 `scripts/check_platform_parity.py` 双向校验。
  - `R1-R1`–`R1-R3` 采纳项核验：delta-spec 保留/更新 Scenario 区分清晰、`bundle.rs` / `DesktopGatewayHost.cs` 开发期缓存路径收敛方案合理、Web/iOS 档位中文档位译名统一已写入决策 5 与 M2 验收。
- **未受影响部分**：`retained_from: Round 1` — `spec.md` 与 `deferred-opportunities.md` 未修改，核心架构依赖红线（`AGENTS.md` / `SPEC.md`）、`cordis.patch.yml` 插件收敛清单、Workflow IIFE 迁移、React 19 iframe 隔离、原型免生成判断、一次性部署迁移为「无」及四编组审查/录屏计划均沿用 Round 1 核验结论且仍然成立。

### Issues

无（`0 CRITICAL / 0 WARNING`）。

### Recommendations

无新增建议。

## Round 3

### Metadata

- **Reviewer**: Codex `/root/design_second`，独立接手，未参与前两轮编写与评审
- **Target**: `spec/feat-1273-dsh-040-upgrade@09d576dbb3447fedcb3f691090e7013bc6fd091a` 的 `spec.md`、`deferred-opportunities.md`、`design.md`、M1 / M2，代码基线 `aa4b06ae9`
- **review_mode**: `full`
- **mode_reason**: 用户要求在原设计汇报后独立二审。已读两轮记录和作者处理，重新从发布包、旧状态写入方、生产组装与交付入口核对。查到共享模型目录、存量恢复和部署边界的实质反例，不能只复核旧问题。
- **started_at**: `2027-01-01T02:07:29+09:00`
- **completed_at**: `2027-01-01T02:14:12+09:00`
- **duration**: `6m43s`

### Verdict

**Issues Found** — `8 CRITICAL / 1 WARNING`

同意用户确定的版本、官方直连归属及暂缓范围。应在 M1 前修订公开 API、升级与验收安排，M2 明确存量模型能力和路由的来源、凭据归属、官方动态目录交付及服务商筛选。以下仅为设计结论，未实施、运行生产服务、发布依赖或调用模型。

### Coverage 与证据

- **基线与职责**。核对 `aa4b06ae9..09d576db` 仅包含 unit 与编号。对照 `SPEC.md:9–11,54–72`、`tests/contract/test_runtime_dependency_contract.py:228–303` 和实际 `prepareProfile` / `prepareModelProbeProfile`。应由 integration 对接 DSH 的公开能力并产出目录数据，由 Node 管理已选服务、配置事务与投影，IM 透传脱敏状态。保留现有零 DSH 冷启动、独立 PA 分区、单工作区和轨迹 iframe，无需新建运行循环或厂商目录。
- **版本及迁移可行性**。用 `npm pack --ignore-scripts` 独立读取下列同名 npm 发行包的 `package.json`、`lib` 导出及 `src`，下文 DSH 均为 `@deepseek-ai/*@0.4.0-rc.2`，旧版为 `0.2.2-rc.5`。核对 `dsh-base/cordis.patch.yml`、`dsh-tools/src/index.ts:384,553`、`dsh-agent/src/index.ts:162–171,406`、`dsh-session-data/src/data.ts:540–550`、`dsh-ptc-runtime-node/src/config.ts:59–61`。禁用搜索槽位与多工作区、迁移工具表和 seeded 会话、Workflow 包裹函数体的方向可行。新旧 `dsh-session` 逻辑格式均为 4，新 JSONL 仍有 `resolveCurrentLog` 与 `acquireWriteLease`，现有删除范围无需借机重构。M1 仍应按 `SPEC.md:58` 验证旧日志、租约、缓存及只删目标。M1 → M2 顺序合理，仓外 context 兼容包的发布和可安装性仍是实施前置。
- **需求与增量**。Q1–Q4 和候选清单范围相符。核过 `gateway/agent-capabilities.md:245–266,561–607,1490–1501`、`im/agents-nodes.md:941–969`、`im/ios-client.md:280`、`im/agent-work.md:81–114` 和 `gateway/service-lifecycle.md`。保留 fixed、显式设置、按变化试答、同源凭据、主备选择与轨迹权限。反例是通过公开配置解析器取得默认模型、在授权后只更新候选列表的方案，同样满足目标。delta 应描述“已授权用户看到的候选、默认档位与连续性”，不把内部存储键或自动绑定所有模型作为唯一合格实现。
- **专项设计检查**。按 `frontend-experience-review` 核对 Web 与 iOS 既有模型行和编辑入口。只读档位、默认标记与切换位置足以指导局部实现，可沿用现有布局并免独立原型。窄屏需保留模型名、安全审核标志及可读档位，原生简单字段可用编译与契约回归，未实测不宣称画面通过。按 `agent-context-review` 与 `product-journey-review` 核对工具可见性、压缩、子执行、旧会话、Web 和实际载体，见 R3-C8。Web 连续录屏有必要，保存要求见 R3-W1。

### 历史问题闭环

| 原 Issue | Author Resolution | 本轮复核证据 | 状态 |
|---|---|---|---|
| R1-C1 | accepted | `design.md:256–264` 涵盖 setup 响应、IM 白名单和 PA 快照。新增动态候选及凭据回滚数据还需按 R3-C1/C6 指定返回路径。 | closed（原字段剥离问题） |
| R1-C2 | accepted | Node 映射、存量编辑、防重、Inspector 与 Solo 导入已列入 §3。服务身份及持久化选择未闭合，见 R3-C1/C3。 | still-open |
| R1-C3 | accepted | 旧问题列出的 19 处调用、轨迹常量和打包路径已纳入 M1。新发现的导出与 Mini 环境缺口分别见 R3-C5/C7。 | closed（原清单） |
| R1-W1 | accepted | `design.md:293–297,371` 已列 settings 双端与契约检查，实施时以实际受影响文件为准。 | closed |
| R1-W2 | accepted | 已设计同版本缓存读取，但未区分旧探测结果和显式配置，见 R3-C2。 | still-open |
| R1-W3 | accepted | 已纳入 evals、随包 Skill、仓外包与回环请求。回环能验证 Messages 档位，官方列表另需完整投影证据，见 R3-C6。 | closed（原前置） |

### Issues

#### R3-C1 [CRITICAL] 直连判定与凭据桥接会越过服务来源边界

- **位置**。设计 §3 第 1、4、5、6 项及 `design.md:262–264,341`。
- **证据与后果**。`model-service-editor.tsx:632–657` 允许内置服务覆盖 API 地址，`apps/node/src/model-setup.ts:338–345,388` 仍保存为 native。旧版 `pi-ai@1.6.0/dist/providers/data/deepseek.json` 使用 OpenAI Completions。仅按 native 和名称切换会把既有代理改成 Messages，且将其密钥写入官方 ref。`packages/dsh-integration/src/web.ts:263–277` 先直接取该 ref，再检查其余 profile 域名，可能把代理密钥发往官方搜索，违反当前搜索及同源契约。旧记录、已存在的 ref 和环境值也不能视为同一来源，`dsh-credentials-local/src/index.ts:739–746` 的 resolve 会回退环境。保留旧记录而只换 ref 时，回退旧版本还会读到旧密钥。
- **修订**。先按实际服务和端点识别官方直连。默认官方地址和已知官方旧 API 路径使用 DSH 官方 Messages 默认根，非官方覆盖地址继续原路由及凭据隔离。只有确认属于该服务的记录才可桥接、跨分区同步或删除。明确已存在 ref 冲突、换钥、回滚与删除时各键的归属，`model.setup.credential` 返回和 `restore` 入参应能还原事务前状态，不能把环境回退值落盘。用不同合成密钥覆盖代理、同名自定义、独立 PA、Solo 合并与失败恢复，断言没有跨源请求。

#### R3-C2 [CRITICAL] 存量探测档位会遮蔽新版能力

- **位置**。设计 §5、`design.md:175–181,314,371`。
- **证据与后果**。`apps/node/src/model-setup.ts:404–419,511–513` 把验证所得的原生档位直接写成 `model.reasoning`，未区分用户显式覆盖。旧版 pi-ai 对 `deepseek-v4-pro` 的 `thinkingLevelMap.low` 为 null，旧 DSH `dsh-llm-pi-ai/src/models.ts:60–67` 排除该档。因此老节点可能已保存 `off/high/max`。按“持久化 > 实时 > 静态”读取会让服务页、助手设置和 `configuration.ts:395–404` 对 low 的校验继续沿用三档。
- **修订**。将历史自动探测值与用户设置分开，给无来源标记的旧值明确识别与刷新规则。官方直连的新四档与默认 high 应在冷启动、热缓存、主备链、Worker 及编辑后保持一致，保留合法显式选择、fixed 和自定义映射。用旧版本实际写出的三档配置重启升级，验证可直接选 low 且下一轮请求生效。

#### R3-C3 [CRITICAL] Node 映射无法覆盖已经落盘的会话路由

- **位置**。设计 §3 与 M2 存量兼容范围。
- **证据与后果**。`packages/dsh-integration/src/history.ts:149–165,253–273` 会直接使用旧分支快照、override 和冻结 Worker 的 `pinnedModelRoute`。`index.ts:646–656` 在 resume 时按 provider 精确比较，旧 `deepseek` 会被判定为未注册。`model-policy.ts:102–109,146–154` 在 Agent revision 不变时沿用已保存的 sticky 备用路由，改运行时 provider 不会自动改变 `packages/product-contracts/src/configuration.ts:105–122` 的产品指纹。上游 pi-ai 只注册有效 profile，移除旧 profile 后不能再用它执行。
- **修订**。在 integration 实际消费历史路由的边界复用 Node 确认的官方别名，覆盖旧消息点 fork、既有分支、冻结子执行、主备链和粘性选择。保留原始历史与非官方同名服务。以旧版本落盘 fixture 复验这些路径及合法 `/effort`，不能只用新建会话。

#### R3-C4 [CRITICAL] 按支持 OAuth 一律排除会误删主流 API Key 服务商

- **位置**。`design.md:160–167`、目录防漂移测试和 M2。
- **证据与后果**。`dsh-llm-pi-ai/src/provider-data.ts:12–17` 的 oauth 仅表示存在该方式。`@earendil-works/pi-ai@1.12.0/dist/providers/openai.js:11–19`、`anthropic.js:66–70`、`openrouter.js:16–20`、`xai.js:10–14`、`kimi-coding.js:10–14` 均同时提供 apiKey 和 oauth。按当前谓词过滤会删掉这些用户入口，连既有 `builtin-model-catalog-drift.test.ts` 对 OpenAI 和 Anthropic 的正向断言也无法通过。
- **修订**。按单密钥表单是否能独立接入筛选，保留双认证可用服务与 Codex 专用登录。对需要额外宿主、IAM 或端点参数的候选保留负例。静态和运行时深比较之外保留核心服务商独立正例，避免同一错误过滤两次仍显示零漂移。

#### R3-C5 [CRITICAL] 目录生成依赖非公开符号，M1 也漏掉已移除的根导出

- **位置**。`design.md:48–49,153,158,193–205,253–255,370–371`。
- **证据与后果**。核对发行包 `lib/index.js` 与 `lib/types/index.d.ts`，`dsh-llm-deepseek` 未导出 `DEFAULT_MODELS`，`dsh-llm-pi-ai` 未导出 `PROVIDER_DATA`、`getSupportedThinkingLevels`、`impliedReasoningLevel` 和 `recordKeyFor`。后者仍被 `packages/dsh-integration/src/{model-setup.ts,web.ts}:6` 引用，M1 类型检查就会失败。读取运行时内部源码绕开导出违反仓库边界。
- **修订**。将 `recordKeyFor` 迁移列入 M1，上游 `auth.ts:36–38` 使用公开 `credentialKey('llm-pi-ai', provider)`。由 integration 调用公开 `resolveAdapterOptions({}).models` 和隔离的目录、模型解析接口，如 `listConfigurableProviders`、`discoverModels`、对已挂载路由的 `resolveModelInfo`，脚本只驱动生成。锁定实际解析的 pi-ai，生成时隔离凭据和网络，零 API 端只读生成物。

#### R3-C6 [CRITICAL] 官方列表已拉取不等于用户能看到最新候选

- **位置**。`design.md:153,228–241,262–274,354,371`。
- **证据与后果**。`apps/node/src/model-setup.ts:180–201,257` 对 status 只返回静态表，save 前的目录 Promise 会缓存未鉴权结果。`runtime-control-rpc.ts:265`、`model-probe.ts:132–146` 和 `model-setup.ts:498–515` 只携带已试答模型的推理结果，验证器随后销毁。设计未将鉴权后的官方候选更新传到下次 status 和编辑器。`dsh-llm-deepseek-api-key/src/config.ts` 还要求官方 origin 且保留内置目录，回环 `DEEPSEEK_BASE_URL` 会关闭官方列表跟踪。仅测上游 load 或看到两个默认模型无法发现此断链。
- **修订**。明确从公开 `ctx.llm.listModels('deepseek-official')` 到 Node 的刷新时机、失效与回退，区分安装包内置基线、鉴权后候选和用户明确保存的模型，保持冷 status 不等待 DSH。可利用原生 `llm/models-updated` 或合适的现有刷新入口。受控测试在官方 origin 下拦截请求，返回一个静态表没有的模型，并验证保存后重开编辑页能选到，换钥、移除及列表失败不串用上一凭据的候选。回环 Messages 另验四档请求，不发公网实调。

#### R3-C7 [CRITICAL] “无一次性部署迁移”遗漏 Mini 固定的源码运行时

- **位置**。`design.md:110–118,337–347,360–362` 和 M1。
- **证据与后果**。`dsh/package.json:190–192` 指定 `^24.22.3 || >=26.13.1`。`docs/operations/prod-fleet.md:71–73` 与 `.agents/skills/prod-fleet-deploy/references/runbook.md:61,83–92` 表明 Mini 源码 IM、Gateway 和子进程使用固定 24.22.1 路径与受管启动项，更新 Desktop 与 Docker 不会切换它们。`docs/development/testing.md:214` 还说明 Mini CI 的只读工具链和脚本在 checkout 外。只改仓库中的精确版本断言无法同步这些环境。Reviewer 前置写成 `>=24.22.3` 也会错误接受 Node 25。
- **修订**。按 `docs/changes/README.md` 补并链接条件式 `deployment-prompt.md`，复用已有 Node 升级操作单。预检适用版本与真实路径，候选校验、备份、空闲后切换 IM 启动器及 Gateway PATH/自启，核对实际可执行文件和就绪，列明跳过、失败回退及中断恢复。分清 Air Desktop、Mini 源码和独立 CI 工具链，CI 另列兼容前置与受信脚本同步，不默认修改任何机器。生产只做授权部署所需的有限核对。

#### R3-C8 [CRITICAL] 真实模型与构建产物的验收安排不足

- **位置**。`design.md:282–287,294–305,349–371`。
- **证据与后果**。编组 2、3 只有受控模型、单测和源码 Web 栈。工具参数、可见性及 guidance、当轮 fork 和随包 Skill 已涉及模型行动。缓存检查明确排除 fork / Workflow 子执行，不能由其推断模型实际收到并正确使用当轮内容。桌面 Mac 仅列 Rust 与 Python 测试，Docker 未列真实产物验证，无法检出裁剪后缺少运行依赖或镜像缺少轨迹资源。
- **修订**。保留受控端点的确定性结构对照，另用已获授权的代表性真实模型在隔离入口进行一条相关任务，核对初次请求、工具结果后的续轮、fork 子请求与最终动作，按实际变更观察 Skill 加载，留脱敏定位。无可用授权时明确该项未验证，禁止无授权付费调用。实际载体优先复用同版本 `.github/workflows/desktop-candidate.yml:84–89,205–217` 的 DMG / Windows 安装与 DSH smoke，以及 `.github/workflows/docker-im.yml:231–289` 的真实容器启动，核对目标版本、运行时和资源。注明独立审查时可查的产物、入口和清理时机，不能用源码进程替代产物，或把待运行的 CI 记为已验。

#### R3-W1 [WARNING] 录屏保存位置与交付规范冲突

- **位置**。`design.md:307,371` 将录屏和截图放在 unit 根目录的 evidence。
- **证据与后果**。`docs/development/journey-recording.md:118–122` 与 `docs/development/evidence.md:36–37` 要求媒体放仓外或忽略目录。当前写法容易把测试画面随 PR 提交，或在清理工作树后丢失。
- **修订**。录屏原件和 README 使用 `~/.cache/nano-evidence/journeys/feat-1273-dsh-040-upgrade/`，只向用户交付。截图及请求原件受保护保存，`M*/evidence/` 和 `review.md` 仅记录脱敏结论、版本和定位。

### Recommendations

- **R3-R1**。在部署提示中写明分批升级时的轨迹版本边界。`packages/dsh-integration/src/trajectory.ts:129` 返回节点版本，`agent-trajectory.tsx:177,256` 传给 IM 的 iframe，`boot.jsx:73–75` 会拒绝版本不一致。保留明确诊断，验证同版本可看旧历史与混合版本提示即可，不要求额外维护两套查看器。

### Author Resolutions

| ID | 决定 | 调整与依据 |
|---|---|---|
| R3-C1 | accepted | §3 按端点、认证来源和 profile 识别直连。保留原代理记录，受管快照只含已配置的文件密钥。覆盖并存、换钥、撤销、回退和独立 PA。 |
| R3-C2 | accepted | §5 识别旧自动探测的三档，保留显式选择。已核实旧保存路径直接写 model.reasoning。 |
| R3-C3 | accepted | 二审补充范围明确恢复旧快照、冻结 Worker 与 sticky 时依据旧官方别名规范化，保留历史事件。 |
| R3-C4 | accepted | §4 保留双认证入口，独立正例覆盖 OpenAI、Anthropic 等。 |
| R3-C5 | accepted | §3–4 和 M1 补充范围改用发行包公开的凭据键、配置解析和模型目录，生成过程与环境隔离。 |
| R3-C6 | accepted | §4 区分静态基线、鉴权后候选与保存的条目，保留官方 origin 拦截列表，验证到状态查询和编辑器。 |
| R3-C7 | accepted | 增补 deployment-prompt.md、版本范围和 Mini 独立工具链前置。 |
| R3-C8 | accepted | 编组 2/3 与 Runbook 增补隔离真实模型任务和实际交付载体，保留 HTTP 字段对照和原始产物。 |
| R3-W1 | accepted | 录屏调整至用户缓存，仓内只记录脱敏结论与定位。 |
| R3-R1 | accepted | 部署提示说明分批更新时版本不一致的边界。 |

## Round 4

### Metadata

- **Reviewer**: Codex `/root/design_second`，独立复审，与 Round 3 同一 reviewer
- **Target**: `spec/feat-1273-dsh-040-upgrade@00b48f6536d7256288d1c8ee112cf2e932279e19` 的 `spec.md`、`deferred-opportunities.md`、`design.md`、`deployment-prompt.md` 及 M1 / M2，相对 `09d576db` 复核
- **review_mode**: `full`
- **mode_reason**: 复用上一轮同版本 npm 发行物与基线代码证据。因修订收缩了共享配置和凭据接口、调整了运行时目录获取及认证规则、新增一次性部署路径，重新核对架构、产品约束、契约和两阶段验收的连贯性。
- **started_at**: `2027-01-01T02:15:22+09:00`
- **completed_at**: `2027-01-01T02:17:06+09:00`
- **duration**: `1m44s`

### Verdict

**Issues Found** — `1 CRITICAL / 0 WARNING`

### Coverage 与证据

- **范围和职责**。与 Round 3 比对，同一 `aa4b06ae9` 实现基线，Q1–Q4、候选清单、M1 → M2 顺序未变。M1 包含外部兼容包、内核公开 API、Node 版本、轨迹握手与交付验证，M2 接续模型服务、历史兼容和客户端。沿用上一轮工具、会话、PTC、React iframe 和 JSONL 的包级证据。新设计由 Node 判断是否官方，integration 负责 DSH 设置和文件凭据，投影给客户端的服务标识与目录来源分离，避免客户端重复解析地址。
- **接口与现状**。对照 `runtime-control-rpc.ts:49–54,254–268`、`runtime-hosts.ts:317–318,388,535`、`runtime-partitions.ts:261–270,530–560`、`model-setup.ts` 两侧和 IM 白名单。现有 providers 保留路由元数据，records 可承载受管凭据，支持事务恢复所需的最少字段，取消通用 refs 扩面可行。对用户可见条款检查了 `gateway/agent-capabilities` 与 `im/agents-nodes`、`im/ios-client` 的原场景，授权后更新候选、保留已选模型和手工覆盖能够同时成立。
- **专项与验收**。按前端体验、Agent Context 和产品旅程设计模式检查旧代理编辑、官方固定地址、默认档位、真实模型和实际产物。沿用模型行与现有折叠区无需独立原型，录制 Web 设置到对话及轨迹的连续旅程合理。新 Runbook 和一次性提示词已明确受控请求、真实模型、打包验证与有限生产核验的不同用途。本轮只检查验证安排，未提前认定模型、发行包、CI 或生产通过。

### 历史问题闭环

| 原问题 | Author Resolution | 本轮证据 | 状态 |
|---|---|---|---|
| R3-C1 | accepted | §3 限定官方端点、旧 profile 来源与文件密钥，旧代理保留原协议，搜索不得取代理凭据。覆盖换钥、删除、缺失状态、普通与独立 PA、Solo→Team 和失败恢复。与 `web.ts:263–277`、`model-service-editor.tsx:632–657` 的旧行为对照可执行。 | closed |
| R3-C2、R1-W2 | accepted | §5 明确原 Pro 的 `off/high/max` 自动探测组合按新版目录更新。显式选择、fixed 与自定义映射保留，冷启动、热缓存和四档请求一起回归，覆盖 `apps/node/src/model-setup.ts:404–419` 写入的旧值。 | closed |
| R3-C3、R1-C2 | accepted | 二审补充范围与 §3 覆盖 `history.ts:149–165,253–273`、`index.ts:646–656` 和 `model-policy.ts:102–109,146` 的冻结、分支及 sticky 恢复，限定已确认旧官方来源，不改原事件。 | closed |
| R3-C4 | accepted | §4 改以单 Key 能力筛选并列 OpenAI、Anthropic 正例，符合上轮双认证发行物证据，保留设备授权与旧服务编辑。 | closed |
| R3-C5 | accepted | M1 替换已移除的 `recordKeyFor`。§3–4 改用公开 `credentialKey`、`resolveAdapterOptions({}).models` 和已注册模型解析，生成器的 DSH 消费收在 integration 内。 | closed |
| R3-C6 | accepted | §4 与 Runbook 已将官方 origin、增量候选、保存后重开编辑器及换钥失效串起。已保存官方服务但无活跃 DSH 的状态查询仍会唤醒分区，见 R4-C1。 | still-open |
| R3-C7、R3-R1 | accepted | `deployment-prompt.md:3–10` 链接真实 Node 升级步骤，明确外置运行时版本、跳过判据、校验、空闲切换顺序、恢复与中断续行，区分 Desktop、容器和 CI。旧历史及混合版本提示均安排在隔离环境，生产不试聊。 | closed |
| R3-C8 | accepted | 审查编组 2/3 与 Runbook 指向 daily 测试订阅、工具后续轮、fork 和最终动作，另验同版本桌面包和容器，符合 `docs/development/worktree-runtime.md:71–97` 及上一轮实际打包 workflow。 | closed |
| R3-W1 | accepted | 录屏调整为仓外用户缓存，仓内记录版本与观察，符合 `journey-recording.md:118–122`。 | closed |

### Issues

#### R4-C1 [CRITICAL] 已配置 DeepSeek 的外部 CLI 节点会因打开模型设置唤醒 DSH

- **位置**。`design.md:149,284`。§4 只为零 API 节点保留静态目录，要求已配置官方服务的状态查询经 `model.setup.catalog`，同时声明服务生命周期契约不变。
- **证据与后果**。`docs/specs/gateway/service-lifecycle.md:502–504` 的休眠条件是没有活跃 DSH 主 Agent。仅使用外部 CLI 的节点也能保存模型 API。`apps/node/src/runtime-partitions.ts:287–297,530–538` 在这种情况下允许 ordinary 休眠，但收到该目录 RPC 时会调用 `startPartition`。`apps/node/tests/model-setup-cold-status.test.ts:34–40,133–165` 已以保存内置 DeepSeek 的节点验证冷 status 立即返回且 DSH 零调用。按修订文本实施会在单纯浏览时启动执行进程并等待其就绪。
- **最小修订**。只有已活跃分区可读取实时目录。显式测试或保存时取得本次认证的候选，冷查询直接读当前配置对应的安全快照或生成目录。换钥、移除时失效，不以状态查询唤醒或等待休眠中的 DSH。保留上述测试，另以已活跃分区验到新增型号。其余已关闭问题无需重审。

### Recommendations

无新增建议。

### Author Resolutions

- R4-C1 / R3-C6 accepted。§4 明确状态查询仅消费已有候选或生成目录。刷新限制在显式操作和已活跃分区，保留已配 DeepSeek 的纯 CLI 节点零调用回归，换钥和移除不得沿用旧代次。

## Round 5

### Metadata

- **Reviewer**: Codex `/root/design_second`，独立复审，与 Round 3、4 同一 reviewer
- **Target**: `spec/feat-1273-dsh-040-upgrade@336d5bd1386aaeefe4e02260f68a45aff9393de9` 的 `design.md` §4 与 R4-C1 / R3-C6 Author Resolutions
- **review_mode**: `closure`
- **mode_reason**: 对照 `00b48f653..336d5bd13`，设计只修改第 149 行，限定目录刷新时机与状态查询的读取来源。需求、接口、部署和验收范围未变。
- **started_at**: `2027-01-01T02:17:36+09:00`
- **completed_at**: `2027-01-01T02:17:55+09:00`
- **duration**: `19s`

### Verdict

**Approved** — `0 CRITICAL / 0 WARNING`

### Coverage 与历史问题闭环

- **R4-C1 — accepted，closed**。对照 `docs/specs/gateway/service-lifecycle.md:502–504` 和 `apps/node/src/runtime-partitions.ts:287–297,530–538`，修订后 status 仅读当前配置对应的脱敏候选快照或生成目录，即使已保存官方服务也不向休眠分区发起或等待 RPC。与 `apps/node/src/model-setup.ts:180–201` 的冷查询路径相容，并保留 `apps/node/tests/model-setup-cold-status.test.ts:34–40,160–165` 中已配 DeepSeek 时立即返回及零 RPC 的断言。
- **R3-C6 — accepted，closed**。修订将实时读取限定在显式验证、提交或已活跃分区刷新，换钥与删除使旧候选失效，拒绝迟到的上代结果。对照 `apps/node/src/model-setup.ts:494–537`，可在已认证的提交路径更新候选，保留原有确认与回退边界。仍须按 §4 在隔离环境保留官方 origin，验证新型号能进入重开的编辑器且不会自动改写已选模型。
- **保留范围**。`retained_from: Round 4`。其余设计及部署提示词未变化。此次通过仅针对设计，运行证据按 M1 / M2 安排验收。

### Issues

无。

### Recommendations

无新增建议。

## Round 6

### Metadata

- **Reviewer**: Codex `/root/design_second`，独立增量复审
- **Target**: `unit/feat-1273-dsh-040-upgrade`，`155f410bf..50b2685523d84a05114e34e5a1a4bf22138beabf` 的 `design.md`
- **review_mode**: `delta`
- **mode_reason**: 变更集中在 M1 依赖预检发现的公开接口、Workflow 结构化交付和 React 基线勘误。用户范围、主执行边界、跨包协议及 M1 → M2 顺序未变。仅审设计和验证方法，并行工作区的实施改动未作为验收证据。
- **retained_from**: Round 5，延续 Round 4 的凭据、目录、部署、其他专项设计及 Round 5 的冷启动结论，因本次增量未改这些路径。
- **started_at**: `2027-01-01T02:25:19+09:00`
- **completed_at**: `2027-01-01T02:28:09+09:00`
- **duration**: `2m50s`

### Verdict

**Issues Found** — `1 CRITICAL / 0 WARNING`

### Coverage 与证据

- **依赖与职责**。独立运行 `npm view @deepseek-ai/dsh-workflow@0.4.0-rc.2 version` 返回 E404。旧版 `dsh-workflow/src/index.ts` 提供 Cordis 服务抽象、事件及类型。本仓 `packages/dsh-integration/src/index.ts:429–430,618,633–674,1224–1226` 已装配和消费 `workflowEngine`，`workflow/engine.ts:49–138,395–459,569–622,647–689` 自有持久化、逻辑调用与原生执行委托。保留同名 Cordis 服务和 `workflow/state.ts` 的既有域，继续用原生 PTC 与 subagent，符合 `SPEC.md`，无需复制上游实现或并装两代内核。
- **新版 API**。对照实际安装的 `0.4.0-rc.2`，`dsh-subagent/src/types.ts:150–195,228–248` 已没有旧 schema 入参和结构化结果。`dsh-tools` 根导出 JSON Schema 检查及工具注册，子作用域自己的注册可见，`/pipeline` 公开导出 `ToolStep`。现有 Workflow 创建上下文可以在子 Agent 首次请求前关联独立尝试。另核对 `dsh-agent/src/runtime-types.ts:160–180,459` 的 finish 分支，`dsh-mcp-client/src/host.ts:44–116` 的宿主作用域及实例释放，`dsh-api-session-controller/src/history/controller.ts:217–225` 的游标语义。按 error 分支保留重试、每个凭据作用域单独挂载、历史分页保留原 cut 的设计可行。主 Web lockfile 确为 React 19.2.4，查看器独立依赖 19.3.1，不产生新界面决策。
- **契约和证据**。对照 `docs/specs/gateway/workflows.md:70–141`、`docs/specs/im/workflows.md:12–44`，保留按原权限执行、并行传值、失败诊断、可恢复前缀、共享预算和原会话一次终态。使用既有工具行及聊天入口，无新增原型或跨端操作。按 Agent Context 与产品旅程设计模式重点复核结构化子执行实际看到的工具与结果。已安排真实模型与运行恢复，新增的结构化交付仍须覆盖下列终态约束。

### 历史问题闭环

- **R4-C1 / R3-C6**，作者已接受，Round 5 已关闭，`design.md` §4 不在本次增量内，维持 closed。其他历史问题无重新打开项。

### Issues

#### R6-C1 [CRITICAL] 结构化结果提交后，同一批中的其他工具仍可能执行

- **位置**。`design.md:183` 的 Workflow 适配及编组 2、3 的验证安排。
- **证据与后果**。旧版 `dsh-subagent@0.2.2-rc.5/src/structured.ts:74–149` 在子作用域声明必须通过工具交付，以最终成功的 `tools/result` 为准并拦截其后的调用。新版 `dsh-tools/src/batch.ts:69–87,133–143` 会累计 `concluded`，仍继续处理同批后续调用，`dsh-agent-loop/src/agent.ts:601` 在批次返回后才据此结束。若子执行在一条回复中先提交合法结果再调用写文件工具或第二次提交，仅靠校验和 `concludeTurn()` 会让终态后的操作继续执行或让结果被覆盖。当前 `workflow-native.test.ts:23,51–55,131–143` 用受控模型看到工具名即回一次正确调用，无法发现这一变化。
- **修订**。限定到每个带 schema 的子尝试，明确模型收到的终态交付指引，按最终成功结果一次提交，提交后拦截同批余下工具，不影响其他子执行。可用公开 `tools/result` 与 `tools.guard`，不扩大父级工具权限。受控回归检查首份结果保留、后续副作用未执行、无效或缺失不提交、普通子执行无该工具。将有 schema 的 Workflow 纳入已有 daily 真实模型观察，确认子请求的指引和工具、实际调用、下一阶段收到对象及最终交付，无需另加审查阶段。

### Recommendations

- **R6-R1**。当前 `git ls-files` 显示 `packages/dsh-integration/tests/workflow-*.test.ts` 为 6 份，另有 `packages/personal-assistant/tests/workflows.test.ts` 检查终态交付。建议将风险 3 和 M1 中的测试范围按两条路径记录，避免只跑通配符便遗漏交付断言。

### Author Resolutions

- R6-C1 accepted。已对照新版 batch 的终止语义，§6 加入按尝试的首个成功提交、同批后续工具阻断、嵌套外层确认、作用域隔离及独立真实模型任务的验证要求。

## Round 7

### Metadata

- **Reviewer**: Codex `/root/design_second`，与 Round 6 同一独立 reviewer
- **Target**: `unit/feat-1273-dsh-040-upgrade@662ad5caddc534946aeb015d1a7cc9dee8dad573` 的 `design.md:183,299,336` 与 R6-C1 Author Resolution
- **review_mode**: `closure`
- **mode_reason**: `50b268552..662ad5cad` 只收口子执行结构化提交及测试范围，无新增功能、接口或里程碑。
- **started_at**: `2027-01-01T02:28:37+09:00`
- **completed_at**: `2027-01-01T02:29:00+09:00`
- **duration**: `23s`

### Verdict

**Approved** — `0 CRITICAL / 0 WARNING`

### Coverage 与历史问题闭环

- **R6-C1 — accepted，closed**。§6 已将工具与交付指引限定在显式声明 schema 的子执行作用域，每次尝试只采纳首份最终成功的提交，要求嵌套调用的外层也成功。核对 `@deepseek-ai/dsh-tools@0.4.0-rc.2` 的 `src/pipeline.ts:163–176,517–544`、`src/batch.ts:69–87,134–144` 及 `src/index.ts:575–595`，默认独占执行的提交工具能在下一调用开始前观察最终 `tools/result`，再由当前子作用域的 `tools.guard` 拒绝后续操作及重复提交。无效值可修正，缺失时禁止以文本冒充结构化结果。受控回归和 daily 真实模型任务分别覆盖异常、同批、作用域隔离与实际请求、工具及最终交付。
- **R6-R1 — 已采纳，closed**。风险 3 与 M1 已分别列入六份 integration Workflow 套件和 `packages/personal-assistant/tests/workflows.test.ts`。核对跟踪文件列表和 PA 终态投递断言，范围相符。
- **保留范围**。`retained_from: Round 6`。其余设计无变化。以上为设计复核，实际工具顺序、数据交付和真实模型观察仍需在实施阶段验证。

### Issues

无。

### Recommendations

无新增建议。

## Round 8

### Metadata

- Reviewer 为 Codex `/root/feedback_design`，独立接手。目标为 `d310670c1..44e100b9b3304e93a57630a12d21cb431e431647` 的 `design.md:14–22` 和 `deployment-prompt.md:8`，开发基线 `2d16a620c`。
- `review_mode: delta`，`mode_reason: M2 官方模型设置、来源与刷新及上线恢复边界变化`。核对旧版写入方、当前组装入口与两版依赖。其余 `retained_from: Round 7`，M1、Workflow 和轨迹路径未变。
- `started_at: 2027-01-01T18:44:24+09:00`，`completed_at: 2027-01-01T18:47:25+09:00`，`duration: 181s`。

### Verdict

**Approved** — `0 CRITICAL / 0 WARNING`

### Coverage 与历史问题闭环

- **F1**。对照旧版编辑页留存画面 `legacy/edit.png`、Web `compact-model-row.tsx` 与 iOS `ModelServiceModels.swift:410–423`，原先会提交三个可编辑字段。新方案按服务来源显示目录值，原上下文和模态保留并提示差异，原 `max_tokens` 继续限制对话，代理仍可编辑。复用 `model-policy.ts:128–136,151–158` 既有请求处理，按实际主、子或备用路由取较小预算，能在 `dsh-llm-deepseek/src/serialize.ts:154` 生效。摘要另有 `dsh-compaction-basic/src/summarizer.ts:196–231` 预算。应分别观察实际 Messages 请求和压缩，不从验证探针推断。
- **F2**。`2d16a620c` 的 `apps/node/src/model-setup.ts:404–419` 将探测值写入 `reasoning`。核对旧 pi-ai 1.6.0 的 `deepseek.json`、DSH 0.2.2-rc.5 的 `models.ts:60–67` 和 `adapter.ts:221–234`，旧 Pro 三档、Flash 四档可无默认值。限于旧服务、官方地址且无显式默认的历史形状合理。同形手写值确有歧义，保留显式默认和映射可消歧。新服务不落探测值，热应用与重读可共用 `providers.ts` 的解析，验证须覆盖显式 low 和无覆盖的两款模型。
- **F3、R4-C1 / R3-C6**。原处置 accepted，本轮维持 closed。0.4.0-rc.2 的 `dsh-llm-deepseek/src/host.ts:34` 发出提供商更新，`listing-cache.ts` 已按凭据分组和刷新。integration 可用 `model-setup.ts:307–317` 既有公开接口重读。节点仅采纳普通分区已提交代次的有序结果，状态读不走 `runtime-partitions.ts:530–545` 的唤醒路径。目录 A → B、挂起无关读取、换钥迟到与回滚均有可判别的验证边界。
- **F4 与验收**。`node-rpc.ts:130–138,162–165`、`onboarding.ts:28–59` 允许缺省，Web 和原生摘要可区分未知与固定。沿用现有展开区，无新交互需原型。Gateway 与 IM、iOS 的契约落点和原三组审查覆盖请求、浏览器录屏、窄屏及原生模拟器。部署提示第 4 步将新写入或无法排除写入纳入禁止覆盖分支，保留当前凭据、数据与兼容读取路径。失败恢复只在隔离副本验证，生产只读。本轮仅作设计判断，未运行服务或调用模型。

### Issues

无。

### Recommendations

- **R8-R1**。界面可写“原生输出上限”。`dsh-llm/src/types.ts:467–468` 中的 `defaultMaxTokens` 是适配器的默认请求上限，`listed-catalog.ts:69` 已合并路由限制，不能据此推断供应商的绝对上限。
- **R8-R2**。目录验证可从首次保存或换钥后直接开始，期间不先发聊天。探测器有独立进程，普通分区首次读目录才会启用自身后台刷新，单看探测器快照无法证明通知链已工作。

## Round 9

### Metadata

- Reviewer 为 Codex `/root/r9design`，独立接手。目标 `05736070b..86137d0ae` 的 `design.md:14–26`。
- `review_mode: delta`，`mode_reason: 升级后的目录与临时推理档位恢复、Dreaming 映射和官方回复预算的跨端编辑`。扩查相关运行时、IM、客户端与通知契约。其余 `retained_from: Round 8`，原里程碑、内核边界和部署恢复条件未改变。
- `started_at: 2027-01-01T21:57:02+09:00`，`completed_at: 2027-01-01T21:59:42+09:00`，`duration: 160s`。

### Verdict

**Approved — 0 CRITICAL / 0 WARNING**。仅为设计判断。

### Coverage 与历史问题闭环

- **P1-R4-01、F1、F4**。旧版 `model-setup.ts:404–419` 自动写入无来源的 `reasoning`。核对两版对照脚本、`changes.json` 的 52 条差异和 `gemini-base.log`，确认旧请求实发 MINIMAL，同 revision 恢复后被 0.4.0 拒绝。`providers.ts:40–47,110–121,209–220`、`worker-models.ts:1040–1052`、`solo-bridge.ts:343–426` 印证旧值能遮蔽当前档位，并被带入新身份。按原服务识别历史形状、自动观察与手动限制分存、默认值不收窄范围可消除上述问题。固定适配器 `model-info.ts:7–39,83–101` 只声明四档或关闭，F4 假设的新增 `medium` 暂无证据，修正范围限定在实际多余的覆盖。
- **P1 恢复和通知**。`model-policy.ts:105–122,159–179,194–208` 已持有会话选择和真实路由。`model-fallback.ts:338–363`、`single-thread.ts:1095–1119`、`global-agent.ts:2672` 已提供逻辑回合及幂等通知出口。沿用此链路可保留仍合法的临时选择，失效时一次告知用户，不注入提示。`gateway/agent-capabilities.md:275–278` 对 Agent 持久非法设置仍要求明确拒绝，设计 L319 保留此约束。
- **F3**。`knowledge/dreaming.ts:1110` 和 `dreaming-agent.ts:179` 实际使用自身配置、8192 预算，`index.ts:640–643` 会跳过 Nano preset 路径。复用 `model-setup.ts:229–233` 的 `nativeEffort` 映射符合职责，也避免继承父会话临时或备用选择。
- **P2-R4-02、F2**。`model-setup.ts:122–145,294–310,424–433` 把原生值与储存值混为一项，已认证空目录时仍补目录值，且阻止编辑。`official.png`、`mobile.png` 显示同一区域有 256000 和已设 512，无编辑入口。设计将 `reply_limit` 的缺省、null 与正整数分开，保留旧客户端回显和 `configuration.ts:773` 版本保护。`onboarding.ts:28–59,95–131` 的白名单及密封入口、Web 与 iOS 组装均已列入范围。复用现有数字行与恢复入口无需新原型。`model-policy.ts:128–145` 可复用实际请求预算处理。
- **验收与部署**。L26、305–313 的真实手册问答、旧新目录同址续聊、受控出站、隔离 IM/Node 编辑录屏和 iOS 编解码验证适合此次增量。`deployment-prompt.md:3–10` 保留不覆盖新版写入和生产只读约束。R8 无待关闭阻断项，R8-R1、R8-R2 保留原建议。

### Recommendations

- **R9-R1**。按设计 L16、22、107 同时验证旧消息分支。真实旧样本中 `nano_history` 的 `record.config.reasoningEffort` 也为 `minimal`。`history.ts:149,165,183,272` 会将其带入分支配置。只清原会话 `selection.effort` 可能漏掉这一入口。保留历史原件，验证分支出站、通知和再次冷启。
- **R9-R2**。现有 `switched` 文案固定指主模型不可用。建议在原逻辑回合中独立携带调整原因与结果，核对 `runtime-rpc-work.ts:32–37`、`model-fallback.ts:256–259` 投影与 `single-thread.ts:918` 重放筛选。沿用稳定回合标识去重。
- **R9-R3**。旧 Web `model-service-editor.tsx:180–189` 和 iOS `ModelServiceModels.swift:229` 会预填窗口、输出和模态，历史识别应允许这些无关字段存在。iOS 测试直接核对 JSON 缺省、显式 `null`、整数三种编码，避免 `encodeIfPresent` 吞掉清除动作。

### Author Resolutions

- R9-R1 accepted。原树已实测同一旧消息建分支后首轮出现相同失败，纳入修复与验证。
- R9-R2 accepted。沿用已有消息回放和 Work 投影，区分档位变化和服务故障。
- R9-R3 accepted。迁移按来源和推理相关声明识别，客户端分别验证三种写入意图。
