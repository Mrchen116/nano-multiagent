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
