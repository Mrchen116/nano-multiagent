# feat-1273: 升级 DSH 0.4.0-rc.2 内核并修正 DeepSeek 原生直连与内置模型目录 — 技术方案

> 对齐: [spec.md](spec.md)

## Changelog

## 现状分析

### 涉及范围

- **根仓、锁文件、镜像与 Node `24.22.3` 基线**：
  - `package.json`、`pnpm-workspace.yaml`、`pnpm-lock.yaml`、`Dockerfile`、`.github/workflows/*.yml`、`README.md`、`README.zh-CN.md`：当前锁定 `@deepseek-ai/dsh@0.2.2-rc.5`、`@deepseek-ai/dsh-subprocess-local@0.2.2-rc.5`、`engines.node: "^24.22.1 || ^26.12.1"`、`ARG NODE_VERSION=24.22.1`。
  - 桌面打包与多端脚本：`scripts/build-desktop-archives.py`、`scripts/desktop_archive_graph.py`、`scripts/mini_ios/{run.sh,rehearse-release.sh}`、`packaging/desktop/macos/{mac-candidate.sh,smoke.sh}`、`packaging/desktop/windows/{DesktopGatewayHost.cs,smoke.ps1}`、`apps/desktop/src/local_node/{bundle.rs,seed.rs,tests.rs}`、`tests/contract/test_mini_{release,worker_storage}.py`、`tests/integration/test_e2e_ui.py`。
- **DSH 集成层（`packages/dsh-integration/`）与离线评测宿主（`evals/`）**：
  - `packages/dsh-integration/{package.json,cordis.patch.yml}`：70+ `@deepseek-ai/dsh-*` 依赖锁定 `0.2.2-rc.5`，Cordis `~4.1.0`，Schemastery `~3.19.0`，`dsh-agent-context` 锁定 `v0.3.0-rc.12`。
  - 破坏性 API 适配点：`ctx.tools.resolve()` 移除（`src/prompt-assembly.ts`、`src/computer/host.ts`、`tests/personal-security.test.ts`）；`ctx.tools.schemas()` 在 `0.4.0` 由 `ctx.tools.getAll()` 替代，涉及 9 个生产文件共 19 处调用（`src/{agent-config.ts,capabilities.ts,evaluation/control.ts,index.ts,knowledge/dreaming-agent.ts,local-workers/manager.ts,mcp/dynamic-mcp.ts,policy/codex.ts,workspace-tools.ts}`）及 3 个测试文件；`ctx.agents.create()` 拒绝 `seed`/`isSeeded`（`src/owned-sessions.ts`、`src/policy/review-session.ts`）；`ptc-runtime` 移除 `executionMode: per-call` 且 `scoped-repl` 拒绝顶层 `return`（`cordis.patch.yml`、`src/workflow/guest.ts`）；`dsh-session` / `dsh-session-store` 拆分（`src/evaluation/{halo-runtime,history,dolphinbench-runtime}.ts`）；`MessageSourceMap` 迁至 `@deepseek-ai/dsh-llm/types`（`src/{input-source,model-fallback,index}.ts`、`src/workflow/tool.ts`、`src/knowledge/document-memory.ts`）；`dsh-tool-executor-ptc` 更名 `dsh-tool-registry-ptc`（`src/policy/{retained-instructions,sources}.ts`、`tests/capabilities.test.ts`）；`src/compaction.ts`；`src/index.ts` 返回硬编码版本 `'0.2.2-rc.5'`。
  - 模型接入、配置检查与联网搜索：`src/{model-setup.ts,client.ts,configuration-inspector.ts,web.ts,index.ts}` 当前仅挂接/枚举 `llm-pi-ai`，过滤掉了 DSH 原生 `llm-deepseek`（`deepseek-official`）直连模块，且含过时 `openai-codex` 手工模型补丁。
  - 离线评测宿主：`evals/{global_agent_redteam/redteam-stub-plugin.mjs,pa_owner_boundary/worker-stub-plugin.mjs,context_handoff/README.md}` 及 `evals/tsconfig.json`。
- **跨包契约、IM 透传与静态目录（`packages/product-contracts/`、`apps/im-server/`、`scripts/`）**：
  - `packages/product-contracts/src/builtin-model-catalog.ts`（16,847 行）为手工镜像自 `pi-ai@1.6.0` 的静态目录，无生成脚本，`packages/dsh-integration/tests/builtin-model-catalog-drift.test.ts` 仅做宽泛数量检查。
  - `packages/product-contracts/src/{node-rpc.ts,im-onboarding-http.ts,runtime-control-rpc.ts,trajectory.ts}` 与 `apps/im-server/src/onboarding.ts`：`node.setup` 响应与 IM `setupStatus()` 白名单未放行只读 `reasoning`；`runtime-control-rpc.ts` 未声明 `deepseek` 与受管 `refs`（`apps/node/src/runtime-partitions.ts:270` 强校验会剥离未声明字段）；`trajectory.ts:3` 硬编码 `TRAJECTORY_VERSION = '0.2.2-rc.5'`。
- **Node 控制面（`apps/node/src/`）**：
  - `{providers.ts,model-setup.ts,model-probe.ts,configuration.ts,capabilities.ts,capability-requests.ts,guardrail-service.ts,worker-models.ts,runtime-hosts.ts,runtime-partitions.ts,solo-bridge.ts,evaluation-archive.ts,main.ts}`。
  - 当前全部 `native` 服务商无差别写入 `llm-pi-ai.providers` 且凭据固定存 `records['llm-pi-ai/<provider>']`；`resolveModelReasoning` 与 `defaultReasoning` 各自为政导致界面虚报 `high` 而实际 `pi-ai` 关闭思考；`model-setup.ts` 对内置模型不投影只读 `reasoning`，且强校验 `catalog.some(...)` 会阻止编辑被隐藏/过滤的存量内置服务商。
- **轨迹查看器（`packages/trajectory-ui/` & `packages/dsh-trajectory-viewer/`）**：
  - 锁定 `0.2.2-rc.5` 与 React `18.3.1`；`packages/trajectory-ui/patches/` 维护 6 个精确坐标 unified diff；`packages/dsh-trajectory-viewer/{build.mjs,src/boot.jsx}` 硬编码 `'0.2.2-rc.5'`；`0.4.0-rc.2` 客户端插件已全面升级至 React 19（`^19.3.1`）。
- **多端模型服务页、内置说明书与仓内文档**：
  - Web/Desktop 共享界面：`src/IM/frontend/src/features/settings/models/{compact-model-row.tsx,model-services-list-view.tsx,model-service-editor.tsx,model-services-panel.tsx}`。
  - iOS 原生界面：`src/IM/ios/NanoIM/Features/Me/{ModelServiceModels.swift,ModelServicesView.swift}`。
  - 随包内置 Skills：`packages/personal-assistant/assets/skills/nanoassistant-docs/references/{web-im-and-agents.md,getting-started.md}`、`packages/personal-assistant/assets/skills/nano-plugin-development/`。
  - 架构与技能基线引用：`SPEC.md:9`、`.agents/skills/verify-context-cache-prefix/SKILL.md:59`。

### 既有约束

- **架构红线（`AGENTS.md` / `SPEC.md` / `tests/contract/test_runtime_dependency_contract.py`）**：
  - 主执行运行时仅由 `packages/dsh-integration` 通过已声明的 DSH 公开 exports 接入，不得 fork/patch DSH 运行时或 private import；`packages/trajectory-ui` 6 个补丁文件维持 `materialize-fork.mjs` 精确哈希校验例外。
  - `apps/node` 仅通过 `@nano/dsh-integration/client` 与 stdio RPC 通信；PA / Channels / IM 不得 import DSH。
- **凭据安全与权限边界**：
  - API Key 严禁回显或落入 IM 数据库/非敏感投影；DSH `0.4.0-rc.2` 中 `credentials` 启动校验失败即以 exit code 1 退出，`.credentials.yaml` 必须保持 `0600` 与合法结构。
  - 既有单工作区安全审批、受保护凭据文件守卫（`nodeCredentialsDir`）、动态 MCP 按 Agent 隔离与 JSONL 会话存储保持不变。
- **已确认的产品边界（`spec.md` Q1–Q4）**：
  - 以 DSH `0.4.0-rc.2` 作为内置直连目录的唯一上游，不逐厂另建目录、不升至 `0.4.1-alpha.1` 或未发布主线。
  - DeepSeek 官方 API Key 直连接回 DSH 原生 `llm-deepseek`（`deepseek-official`）模块；自定义 API 与外部 CLI 引擎边界互不混同。
  - 会话全文搜索、辅助模型多槽位、多目录工作区（`session-environment`）、实验性会话自动续跑、DSH 自带电脑操作/连接器账号与 DeepSeek 账号登录路线本次全部保持关闭，留待 [deferred-opportunities.md](deferred-opportunities.md) 独立推进。

### 可复用能力

- **复用 `dsh-base@0.4.0-rc.2` 内置的 `llm-deepseek` + `deepseek-auth`**：上游已完整实现 Anthropic Messages 协议、官方 `/models` 动态目录缓存（`createModelListingCache`）、`off/low/high/max` 四档推理及默认 `high` 强度、`systemPromptUpdate: 'in-history'` 与 `toolUpdate: 'addition-only'` 缓存优化，直接通过 `ctx.llm` / `ctx.credentials` 公开接口接入，不自建 DeepSeek 协议适配器。
- **复用 `dsh-llm-pi-ai@0.4.0-rc.2` 的 `impliedReasoningLevel` 与 `PROVIDER_DATA`**：上游已修正无显式档位时 `defaultEffort: 'off'` 与真实发包对齐，并在 `providerDefaultsOf` 暴露 `nativeAuth: { env, oauth }` 与 `baseURLEnv` 供过滤坏入口，直接复用。
- **复用 `packages/dsh-trajectory-viewer` 的独立 iframe 隔离架构**：轨迹查看器自带独立打包的 React 与静态模块表，React 19 升级天然收敛在 `@nano/trajectory-ui` 与 `@nano/dsh-trajectory-viewer` 内部，不影响 `src/IM/frontend` 的 React 18。
- **复用 `packages/dsh-integration/src/model-setup.ts` 的 `NativeModelSetup` 事务模型与 `model-probe-runtime.ts` 一次性验证器**：扩展其同时编排 `llm-pi-ai` 与 `llm-deepseek`（含回滚、快照同步与推理探测），不另起第二套模型设置 RPC。
- **复用 `packages/product-contracts/src/node-rpc.ts:276` 既有的 `reasoning` 判别联合 Schema**：将其复用至 `node.setup` 输出与 `apps/im-server/src/onboarding.ts` 透传，避免重复造模型推理类型。

### 相关历史

- `feat-787-dsh-022-upgrade`（`docs/changes/archive/feat-787-dsh-022-upgrade/`）：上次 DSH 升级至 `0.2.2-rc.5` 的完整蓝图，确立了轨迹 UI fork 补丁重基线、`ALTERNATE_CLI_PACKAGES` 同步、`dsh-agent-context` 同步升级与全链路验证基线。本次沿用其升级纪律，并补齐其遗留的 `llm-deepseek` 过滤缺口与静态目录防漂移缺口。

## 架构总览

升级后，Crewden 的模型路由、内置目录与运行时分层形成两条清晰、互补的 DSH 公开通道，同时保持自定义 API 与外部 CLI 引擎独立边界：

```mermaid
flowchart LR
  subgraph Clients["客户端（Web / Desktop 共享 · iOS 原生）"]
    ModelsUI["模型服务页\n内置模型只读推理档位 + 切换提示\n自定义 API 保持手动编辑"]
    AgentUI["助手设置 / /effort\n展示默认档位 === 实际发包档位"]
  end

  subgraph IM["apps/im-server + product-contracts"]
    Contracts["node-rpc / im-onboarding-http / runtime-control-rpc\n放行只读 reasoning + deepseek/refs 同步契约"]
  end

  subgraph Node["apps/node（控制面单一事实源）"]
    Catalog["BUILTIN_MODEL_CATALOG\n(脚本由 DSH 0.4.0-rc.2 确定性生成)"]
    Setup["ModelSetup / NodeConfig / Capabilities / Guardrail / SoloBridge\neffectiveDshProvider() 兼容老 deepseek -> deepseek-official\nresolveModelReasoning() === defaultReasoning()"]
  end

  subgraph DSH["packages/dsh-integration + DSH 0.4.0-rc.2"]
    NativeSetup["NativeModelSetup + ModelProbeRuntime + Inspector"]
    DSAdapter["llm-deepseek (deepseek-official)\nrefs.DEEPSEEK_API_KEY + 官方 /models\noff/low/high/max · 默认 high"]
    PiAi["llm-pi-ai (其余内置 + 自定义 API)\nrecords['llm-pi-ai/<provider>']\npi-ai@1.12.0 · impliedReasoningLevel"]
    Core["DSH 0.4.0-rc.2 核心\ndsh-session-store / sessionData / tools.getAll\nscoped-repl + IIFE / dsh-agent-context 0.4.x"]
  end

  ModelsUI <--> Contracts
  AgentUI <--> Contracts
  Contracts <--> Setup
  Catalog --> Setup
  Setup <--> NativeSetup
  NativeSetup --> DSAdapter
  NativeSetup --> PiAi
  NativeSetup --> Core
```

- **Before**：
  - DSH 锁定 `0.2.2-rc.5`（`pi-ai@1.6.0`），Node `24.22.1`，`dsh-agent-context@0.3.0-rc.12`，轨迹查看器 React 18。
  - `NativeModelSetup` 与 `prepareModelProbeProfile` 只接入 `llm-pi-ai`，过滤掉了 DSH 原生 `llm-deepseek`，DeepSeek 官方直连被迫走 `pi-ai` 通用适配器（`deepseek-v4-pro` 缺 `low`、默认未传档位时 `pi-ai` 关闭思考而 UI 虚报 `high`）。
  - `BUILTIN_MODEL_CATALOG` 无生成脚本、无严格漂移校验，且含过时 `openai-codex` 手工模型补丁。
  - `node.setup` 契约与 IM 路由未透传内置模型只读推理字段，模型服务页仅自定义 API 渲染推理区。
- **After**：
  - 全仓 DSH 运行时及客户端升级至 `0.4.0-rc.2`（Cordis `~4.3.0`、Schemastery `~3.21.0`、Node `^24.22.3 || >=26.13.1`），同步发布/锁定兼容版 `dsh-agent-context`（`0.4.0-rc.x`）与 React 19 隔离轨迹查看器，全链路 Node 交付载体统一对齐 `24.22.3`。
  - DeepSeek 官方直连（新建 `deepseek-official` 与存量 `native: true, name: 'deepseek'`）统一路由至 DSH 原生 `llm-deepseek`（`@deepseek-ai/dsh-llm-deepseek-api-key` + `deepseek-auth`），通过 `refs.DEEPSEEK_API_KEY` 鉴权，自动同步官方 `/models`，支持 `off/low/high/max` 四档且默认 `high`，覆盖对话、备用链、安全审核、DSH Worker、`/effort`、独立 PA 分区与 Solo→Team 导入，存量老节点无须用户重配。
  - `BUILTIN_MODEL_CATALOG` 改为脚本直接从已锁定 DSH `0.4.0-rc.2`（`llm-deepseek` + `llm-pi-ai`）确定性生成（含每个内置模型的静态推理能力兜底，过滤不适用单 API Key 表单的坏入口，保留存量已配置服务商编辑权，移除过时 `openai-codex` 补丁），由严格等价测试防漂移。
  - `resolveModelReasoning` 与 `defaultReasoning` 共享同一默认值契约（带 `provider` 语境），消除任意内置或自定义模型的“界面显示与实际请求割裂”；`node-rpc` / `im-onboarding-http` / `apps/im-server/src/onboarding.ts` 完整透传只读 `reasoning`，Web/Desktop 与 iOS 模型服务页为内置模型呈现只读推理档位与切换入口提示。

## 关键决策

### 1. 专项锁定 `@deepseek-ai/dsh@0.4.0-rc.2`、全链路 Node `24.22.3` 与配套 `dsh-agent-context` 兼容版

**全仓 DSH 包统一升级并精确锁定至 `0.4.0-rc.2`（含 Cordis `~4.3.0`、Schemastery `~3.21.0`），最低 Node 与全平台交付载体统一升级至 `24.22.3`（`^24.22.3 || >=26.13.1`），并先于仓内依赖安装完成 `Mrchen116/dsh-agent-context` 兼容 `0.4.0-rc.2` 的新版 Release 发布与锁定。**

- **理由**：`0.4.0-rc.2` 是 npm `latest` 公开发布候选版，完整包含新版模型目录、DeepSeek 原生认证分层（`dsh-deepseek-auth`）、`impliedReasoningLevel`、压缩保推理档位、Fork 子代理上下文、新建文件 `0644`、`bash`/`pwsh` 省略 `description` 等目标红利；`dsh-agent-context@0.3.0-rc.12` 强依赖 `0.2.2-rc.5`、`tools.resolve`、`@deepseek-ai/dsh-session` 与 `@deepseek-ai/dsh-llm` 扩展，必须同步升级并在 `packages/dsh-integration/package.json` 锁定新 release tarball。
- **Node `24.22.3` 全链路同步清单**：
  - 根配置与容器：`package.json`（`engines.node`）、`Dockerfile:3`（`ARG NODE_VERSION=24.22.3`）、`.github/workflows/*.yml`、`README.md`、`README.zh-CN.md`、`packages/personal-assistant/assets/skills/nanoassistant-docs/references/getting-started.md:27`、`evals/context_handoff/README.md:52`。
  - 桌面打包与原生壳：`scripts/build-desktop-archives.py`（`NODE_VERSION = "24.22.3"`）、`packaging/desktop/macos/{mac-candidate.sh,smoke.sh}`、`packaging/desktop/windows/{DesktopGatewayHost.cs,smoke.ps1}`、`apps/desktop/src/local_node/{bundle.rs,seed.rs,tests.rs}`（同时将 `bundle.rs` 与 `DesktopGatewayHost.cs` 的开发期 `.cache/desktop-archives/node-v24.*` 路径收敛为单一常量或前缀匹配，减少后续小版本升级改点）。
  - 联调与契约测试：`scripts/mini_ios/{run.sh,rehearse-release.sh}`、`tests/contract/test_mini_{release,worker_storage}.py`、`tests/integration/test_e2e_ui.py`。
- **拒绝备选**：不升级至 `0.4.1-alpha.1` 或 git 主线快照（违反 Q3 决定）；不在 Crewden 内联 `dsh-agent-context` 源码（保持独立受控外部包边界）。
- **前置门禁**：M1 执行顺序明确为 **Step 0：发布并验证 `Mrchen116/dsh-agent-context` `0.4.0-rc.2` 兼容 Release tarball** → **Step 1：升级 Crewden 依赖与锁文件**。同时核实 `dsh-subprocess@0.4.0-rc.2` 是否仍需 `client.ts:148` 的 `GIT_CONFIG_*` 清理兼容，若上游已修复则移除并补测试，否则更新注释保留。

### 2. `cordis.patch.yml` 精确收敛 `dsh-base@0.4.0-rc.2` 插件面，零新增冲突产品入口

**同步清理 `dsh-base@0.4.0-rc.2` 移除的旧行，复用上游新增的 `agent-preset-registry`、`deepseek-auth`、`session-data-persisted`、`working-directory-context`、`tool-registry-native`，并显式禁用所有本次不开放的可选内核插件（特别包含 `session-environment` 以严守单工作区边界）。**

- **精确差异清单（`packages/dsh-integration/cordis.patch.yml`）**：
  - **删除过时覆盖/插入**：移除 `ptc-runtime` 的 `executionMode: per-call` 配置行；移除已不存在的 `tool-working-directory`、`tool-workflow`、`workflow-ptc` 禁用行；移除已删除包 `nano-cordis-inspect-host`（`@deepseek-ai/dsh-tool-cordis/host`，由 `nano-cordis-host-runner` 自动注册 Host inspect providers）；移除重复插入的 `nano-agent-presets`，改为覆盖 `dsh-base` 内置行 `id: agent-preset-registry`（`disabled: false`，`config: { default: nano-unconfigured }`）。
  - **新增显式禁用（`disabled: true`）**：`session-search-sqlite`、`auxiliary-model`、`auxiliary-model-session-title`、`auxiliary-model-timeline-report`、`auxiliary-model-translation`、`auxiliary-model-auto-review`、`session-environment`、`cli-account`、`upstream-skills`、`llm-deepseek-account`、`deepseek-account`。
  - **保持既有禁用与配置**：`agent-team`、`tool-agent-team`、`web-search-deepseek`、`web-deepseek-api`、`compaction-basic`、`session-projection-cache`、`session-title-llm`、`skill-filesystem`、`tool-plugin-manager`、`session-telemetry-otel` 维持 `disabled: true`；`tool-fs`（`applyPatch: true`）、`tool-subagent-control`（`interrupt: true`）、`tool-web`（`fetch: false, searchTimeoutMs: 60000`）维持现状。
- **理由**：`dsh-base@0.4.0-rc.2` 中 `session-environment` 在检测到 `workspace` 服务（`nano-workspace`）时会把附加目录变为可写且对模型可见，必须显式禁用以守住单工作区审批边界；其余禁用项直接兑现 Q4 边界并避免无用后台索引/模型调用。
- **拒绝备选**：不保留空跑的 `auxiliary-model` 或 `session-search-sqlite` 行。

### 3. DeepSeek 官方直连走 DSH 原生 `llm-deepseek`，全控制面对存量 `deepseek` 老节点透明无损兼容

**新配置 DeepSeek 官方服务统一使用 DSH 原生路由 `deepseek-official`（`llm-deepseek` / `@deepseek-ai/dsh-llm-deepseek-api-key` + `deepseek-auth`），凭据规范存储在 `.credentials.yaml` 的 `refs.DEEPSEEK_API_KEY`；从新增目录中隐藏 `llm-pi-ai` 的重复 `deepseek` 条目；对于升级前已保存 `native: true, name: 'deepseek'` 的存量节点，通过单一映射辅助函数在全部 Node 控制面与客户端目录查找点透明映射至 `deepseek-official` 并幂等桥接旧凭据，不破坏存量 `config.yaml`、Agent `default_model`、`model_fallbacks`、`tool_approval_model` 或 IM 历史记录。**

- **单一映射函数（`apps/node/src/providers.ts`）**：
  - `isNativeDeepSeekProvider(provider)`：`Boolean(provider.native) && (provider.name === 'deepseek-official' || provider.name === 'deepseek')`。
  - `effectiveDshProvider(provider)`：`isNativeDeepSeekProvider(provider) ? 'deepseek-official' : provider.name`。
  - `canonicalCatalogProvider(source)`：`source === 'deepseek' ? 'deepseek-official' : source`。
- **全控制面闭环要求（逐点闭合，零遗漏）**：
  1. **执行与审核路由**：`NodeConfiguration.runtime()`（主模型、备用链 `modelFallbacks`、`approval.reviewer`）、`resolveEffectiveGuardrailReviewer()`（`apps/node/src/guardrail-service.ts`）与 `apps/node/src/worker-models.ts` 全部通过 `effectiveDshProvider(provider)` 产生 DSH 路由名 `'deepseek-official'`。
  2. **能力反查与 `/effort`**：`apps/node/src/capabilities.ts` 反查当前 Agent 模型时按 `effectiveDshProvider(p) === agent.provider` 匹配，且查询 `model_reasoning` 缓存统一按 `${effectiveDshProvider(provider)}\u0000${model.id ?? model.name}` 查表（兼顾旧键回退），确保存量 `deepseek` 老节点的 `/effort` 完整保留。
  3. **模型设置增删改与防重（`apps/node/src/model-setup.ts` + Web/iOS 编辑器）**：
     - 目录白名单校验 **仅约束新建服务（`!previous`）**；编辑任意已保存在 `config.yaml` 中的存量内置服务商（含存量 `deepseek` 及下文被过滤服务商）始终放行。
     - 防重复配置校验按 `effectiveDshProvider` 等价去重：老节点已有 `native: true, name: 'deepseek'` 时，禁止再新增第二个 `deepseek-official`（Web `model-services-panel.tsx` 与 iOS `ModelServicesState.availableCatalog` 同步按 `canonicalCatalogProvider` 隐藏已存在的 `deepseek-official`）；编辑存量 `source === 'deepseek'` 时，Web `model-service-editor.tsx` 与 iOS `ModelServicesView.swift` 按 `canonicalCatalogProvider(draft.source)` 查表命中 `deepseek-official` 目录模型列表。
     - `model-setup.ts` 的 `run()` 解构 `{ providers: profiles, deepseek } = providerProfiles(next)`：对 `isNativeDeepSeekProvider(provider)` **绝不访问 `profiles[provider.name]`**，而是将 `deepseek` 配置与规范路由 `'deepseek-official'` 传入 `probe()`、`model.setup.stage`、`model.setup.credential` 与 `rollback`/`model.setup.restore`。
  4. **Profile 补丁与 `ConfigurationInspector` 快路径**：在 `packages/dsh-integration/src/client.ts` 提供单一函数 `buildProviderPatches(providers, deepseek)`（仅在 `deepseek?.baseURL` 显式存在时追加 `{ id: 'llm-deepseek', config: { baseURL } }`；默认官方端点下**绝不覆写 `llm-deepseek.models`** 以保持 `isBuiltInCatalog === true` 及官方 `/models` 自动跟踪）。`runtime-hosts.ts`、`evaluation-archive.ts`、`capability-requests.ts`、`index.ts` 与 `configuration-inspector.ts`（含 `installedProfile()` 比对与隔离 worker `initialize`）全部统一透传 `deepseek` 并复用 `buildProviderPatches()`，保持 resident preview 与空工作区快路径不退化。
  5. **凭据桥接、跨分区同步与清理**：
     - `NativeModelSetup` 读写 `deepseek-official` 时使用 `ctx.credentials.set/unset/resolve(credentialRef('DEEPSEEK_API_KEY'))`。
     - 冷启动 `apply()`、读取凭据与 `snapshot()` 若发现 `refs.DEEPSEEK_API_KEY` 为空且存在旧 `records['llm-pi-ai/deepseek']`（`kind: 'api-key'`），自动幂等提升写入 `refs.DEEPSEEK_API_KEY`（不覆盖已有 `refs.DEEPSEEK_API_KEY`，也不删除旧记录以保留版本回退安全）。
     - 显式移除原生 DeepSeek 服务（`deepseek` 或 `deepseek-official`）时，同时清理 `refs.DEEPSEEK_API_KEY` 与遗留 `records['llm-pi-ai/deepseek']`。
     - `NativeModelSetup.snapshot()` / `sync()` 与 `runtime-control-rpc.ts` 扩展携带 `deepseek` 与受管 `refs`（仅限 `DEEPSEEK_API_KEY`），`apps/node/src/runtime-partitions.ts:270` 完整透传至独立 PA 分区。
     - `apps/node/src/solo-bridge.ts`：`findMatchingTeamProvider` 将任意两个 `isNativeDeepSeekProvider` 归并为同一服务；`readDshCredentialsRecords` / `mergeWriteDshCredentialsRecords` / `createDaemonModelImporter` / `syncDiskPersonalPartitionCredentials` 同步读写 `refs.DEEPSEEK_API_KEY`（回退读旧 `records['llm-pi-ai/deepseek']`）并传递 `deepseek` 配置。
  6. **一次性验证器、目录浏览与联网搜索**：`prepareModelProbeProfile()`（`client.ts`）补充挂载 `deepseek-auth`、`deepseek-llm-api-extensions` 与 `llm-deepseek`；`NativeModelSetup.catalog()` 在未鉴权浏览时回退 `@deepseek-ai/dsh-llm-deepseek` 公开导出的 `DEFAULT_MODELS`，已鉴权时调用 `llm-deepseek` 实时列表；`packages/dsh-integration/src/web.ts` 继续经 `credentialRef('DEEPSEEK_API_KEY')` 识别官方密钥，无缝支持 DeepSeek Search API。
- **拒绝备选**：不把 DeepSeek 继续留在 `llm-pi-ai` 手工打补丁；不做强制改写 IM 数据库的破坏性重命名迁移。

### 4. `BUILTIN_MODEL_CATALOG` 改为由锁定 DSH 确定性生成 + 强防漂移校验，过滤坏入口并保护存量

**新增生成脚本 `scripts/generate-builtin-model-catalog.mjs` 直接从已锁定的 DSH `0.4.0-rc.2`（`llm-deepseek` `DEFAULT_MODELS` + `llm-pi-ai` `builtinProviders()` / `PROVIDER_DATA` / `getSupportedThinkingLevels` / `impliedReasoningLevel`）确定性生成 `packages/product-contracts/src/builtin-model-catalog.ts`（附带每个内置模型的只读 `reasoning` 元数据），升级 `builtin-model-catalog-drift.test.ts` 做全量深比对，并清理 `packages/dsh-integration/src/model-setup.ts` 过时的 `openai-codex` 手工模型补丁。**

- **新增目录过滤规则（静态与实时 `model.setup.catalog` 共享同一过滤谓词）**：
  1. **去重 DeepSeek**：抑制 `llm-pi-ai` 的 `deepseek`（由 `llm-deepseek` 的 `deepseek-official` 承接）。
  2. **过滤不适用单 API Key 接入表单的内置服务商**（`openai-codex` 例外，走专用 OAuth 设备码登录）：
     - 排除 `nativeAuth.env.length === 0` 的纯 OAuth/宿主工厂服务商（例如 `google-ai-ultra` 及未来新增同类）；
     - 排除 `nativeAuth.oauth === true` 的 OAuth 服务商（例如 `github-copilot`）；
     - 排除无固定 `defaultBaseURL` 且依赖多环境变量/云区域 IAM 凭据（`baseURLEnv.length > 0` 如 `amazon-bedrock`、`google-vertex`、`cloudflare-ai-gateway`、`cloudflare-workers-ai`、`azure`）的服务商（需要云网关端点时用户可走「自定义 API」）。
  3. **存量保护**：过滤仅约束新增候选目录；已配置在老节点 `config.yaml` 中的任意内置服务商继续可运行、可编辑、可移除（见决策 3.3）。
- **理由**：彻底消除升级 DSH 后静态目录漂移、零 API 节点与运行中节点目录不一致及坏表单入口；`pi-ai@1.12.0` 已原生包含 `gpt-6.2-sol`、`gpt-6.2-astra`、`gpt-6.3-astra`，移除过时补丁消除重复冲突。

### 5. 统一默认推理档位单一事实源（带 `provider` 语境），全链路透传并在 Web / Desktop / iOS 模型服务页只读展示

**修正 `apps/node/src/providers.ts` 使 `resolveModelReasoning` 与 `defaultReasoning` 接收可选 `provider` 语境并严格共享同一默认值契约；打通 `node-rpc` → `im-onboarding-http` → `apps/im-server/src/onboarding.ts` → Web/Desktop & iOS 模型服务页的只读 `reasoning` 透传，统一双端中文档位译名。**

- **默认档位单一事实源规则**：
  - 统一签名：`resolveModelReasoning(model, runtimeFallback?, context?: { provider?: string; native?: boolean })`、`defaultReasoning(model, runtimeFallback?, context?)`、`supportedReasoningLevels(model, runtimeFallback?, context?)`。全部调用点（`configuration.ts`、`capabilities.ts`、`model-setup.ts`、`worker-models.ts`）统一传入 `{ provider: provider.name, native: Boolean(provider.native) }`。
  - 优先级链：`config.yaml` 显式 `model.reasoning.default` > 运行时 DSH `resolveModelInfo` 返回的 `defaultEffort` >（**仅 `context.native === true`**）静态兜底：对于 `isNativeDeepSeekProvider` 恒为 `{ levels: ['off', 'low', 'high', 'max'], default: 'high' }`（覆盖官方 `/models` 动态新增的 DeepSeek 模型），其余内置服务商按 `(provider, model.id)` 查 `BUILTIN_MODEL_CATALOG`。
  - 当上述权威默认值仍缺失但存在可选 `levels` 时：
    - 若 `levels` 包含 `'off'`：默认档位统一为 `'off'`（与 `dsh-llm-pi-ai` 的 `impliedReasoningLevel` 真实发包完全一致）；
    - 若 `levels` 不含 `'off'`（如 Gemini `minimal/low/medium/high` 或 `openai-codex`）：`resolveModelReasoning` 与 `defaultReasoning` 共享 `pickDefaultLevel(levels)`，且 `NodeConfiguration.runtime()` 在 `agent.reasoning_effort` 未设置时显式传递该档位，保证 UI 与出站请求 100% 一致。
- **缓存注入与模型服务页只读展示（增量设计，不需单独原型）**：
  - **缓存共享闭合**：`CapabilityRequests` 暴露只读方法 `getModelReasoningCache()`（按当前 `modelRevision` 校对，过期返回 `undefined`）；`apps/node/src/main.ts` 构造 `ModelSetup` 时注入 `getCachedModelReasoning` 回调，使 `ModelSetup.handle('status')` 始终遵循 `config.yaml 持久化 reasoning > 实时缓存 model_reasoning > 内置目录静态兜底` 三级顺序生成只读 `reasoning`。
  - **跨层透传契约**：`packages/product-contracts/src/node-rpc.ts` 在 `setup` 输出的 `services[].models[]` 与 `catalog[].models[]` 复用既有 `readonlyModelReasoning` Schema（仅响应输出，不改 `setupInput` / `sealedModel` 严格入参）；`packages/product-contracts/src/im-onboarding-http.ts` 自动继承类型；`apps/im-server/src/onboarding.ts` 的 `setupStatus()` 白名单同步校验并透传 `reasoning`。
  - **Web / Desktop（共享）**：
    - `compact-model-row.tsx`：在 `!custom` 行的「模型能力」展开区展示只读推理块（复用 `.model-reasoning` / `.model-hint`）：可调模型显示支持档位与默认标注（如 `关闭 / 低 / 高（默认）/ 最高`）及提示「内置模型推理档位由模型目录决定，请在「助手设置」或对话 `/effort` 中切换」；`fixed` 显示「固定（由模型自动控制）」；不支持可调推理显示「不支持可调档位」。
    - `model-services-list-view.tsx`：在已连接服务展开的模型列表中，为具备可调推理的内置模型附带紧凑只读摘要标签，不挤压模型名、ID 与 `✓ 安全审核` 徽章。
    - `model-service-editor.tsx`：`KNOWN_PROVIDER_BRAND_NAMES` 补充 `'deepseek-official': 'DeepSeek'`，且按 `canonicalCatalogProvider` 兼容存量 `source === 'deepseek'` 查找目录模型。
  - **iOS（原生同步）**：
    - `ModelServiceModels.swift`：为 `ModelServiceModel` 与 `ModelServiceCatalog.Model` 增加可选只读 `reasoning` 解码结构（缺省兼容旧节点）；核对并统一 `reasoningLevelLabel` 中 `off` / `max` 与 Web 助手设置页及模型服务页的中文译名（统一为「关闭」/「最高」等既有主产品术语，避免双端一处叫「最大」一处叫「最高」）。
    - `ModelServicesView.swift`：在服务列表模型行及非自定义模型编辑器能力区同步展示本地化只读推理档位与切换提示，并在 `availableCatalog` 与目录查表中按 `canonicalCatalogProvider` 兼容存量 `deepseek`。
  - **不做独立原型的依据**：本次前端改动属于已有「模型服务列表行」与「模型能力折叠面板」内的单行只读信息补充，不新增页面、不改布局骨架或交互流程，遵循 [Nano 前端体验与验收](../../development/frontend-experience.md) 直接以设计条款指导实施，并在真实 Web/Desktop 浏览器与 iOS 编译/单测中完整验收。

### 6. DSH `0.4.0-rc.2` 核心运行时破坏性 API 迁移策略

**逐项按 `0.4.0-rc.2` 官方公开 API 完成零行为漂移迁移，覆盖全部 19 处 `tools.schemas` 调用、全部轨迹版本常量、离线评测宿主与顶层 `return` Workflow 兼容。**

| 破坏性变更 | 受影响位置 | 迁移方案 |
|---|---|---|
| `ctx.tools.resolve()` 移除 | `packages/dsh-integration/src/{prompt-assembly.ts,computer/host.ts}`、`tests/personal-security.test.ts`、`dsh-agent-context` | `prompt-assembly.ts` 直接调用 `ctx.systemPrompt.assemble({ ...assembleContextFor(agent, signal), modelSelection })`；`computer/host.ts` 调用 `root.ctx.tools.execute({ agent: root, signal: boundSignal, calls: [...] })`（不传 `toolSet`）。 |
| `ctx.tools.schemas()` 迁至 `ctx.tools.getAll()` | 9 个生产文件共 19 处调用：`packages/dsh-integration/src/{agent-config.ts,capabilities.ts,evaluation/control.ts,index.ts,knowledge/dreaming-agent.ts,local-workers/manager.ts,mcp/dynamic-mcp.ts,policy/codex.ts,workspace-tools.ts}` + 3 个测试文件 | 全部迁移至 `ctx.tools.getAll(scope)`；在仅需纯 schema 字段处（如 `policy/codex.ts:176` 发给审核员的 `action.schema`）显式投影 `{ name, description, parameters }`，不泄漏可执行函数引用。 |
| `ctx.agents.create()` 拒绝 `seed` / `isSeeded` | `packages/dsh-integration/src/{owned-sessions.ts,policy/review-session.ts}` | 改为先通过 `ctx.sessionData.create(sessionId, meta, { seed, inheritedEventCount })`（或 `buildForkCreation`）构造可写 `SessionData`，再调用 `ctx.agents.createFromData(data, { agentOptions, setup })`。 |
| `ptc-runtime` 移除 `executionMode: per-call`（仅 `scoped-repl`） | `packages/dsh-integration/{cordis.patch.yml,src/workflow/guest.ts,src/workflow/engine.ts}` | 删除 `executionMode: per-call`；`workflowProgram(script, args)` 将 `${script}` 包裹在 `await (async () => {\n${script}\n})();` 中作为末尾表达式求值，100% 保持存量含顶层 `return` 的 Workflow 脚本与测试语义；`engine.ts` 继续省略 `stateOwner` 保持每次运行隔离上下文。 |
| `dsh-session` / `dsh-session-store` 拆分 | `packages/dsh-integration/{package.json,src/evaluation/{halo-runtime,history,dolphinbench-runtime}.ts}`、`evals/` | 新增 `@deepseek-ai/dsh-session-store@0.4.0-rc.2` 与 `@deepseek-ai/dsh-session-data@0.4.0-rc.2` 依赖；评估宿主中 `Session` 等运行时值改从 `@deepseek-ai/dsh-session-store` 导入，同步核查 `evals/{global_agent_redteam/redteam-stub-plugin.mjs,pa_owner_boundary/worker-stub-plugin.mjs}` 与 `tsc -p evals/tsconfig.json`。 |
| `MessageSourceMap` 迁至 `@deepseek-ai/dsh-llm/types` | `packages/dsh-integration/src/{input-source,model-fallback,index,workflow/tool,knowledge/document-memory}.ts` 及测试、`dsh-agent-context` | 全部 `declare module '@deepseek-ai/dsh-llm'` 中的 `MessageSourceMap` 扩展迁移至 `declare module '@deepseek-ai/dsh-llm/types'`。 |
| `dsh-tool-executor-ptc` 更名 `dsh-tool-registry-ptc` | `packages/dsh-integration/{package.json,src/policy/{retained-instructions,sources}.ts,tests/capabilities.test.ts}`、`packages/trajectory-ui/package.json` | 统一替换为 `@deepseek-ai/dsh-tool-registry-ptc@0.4.0-rc.2`（保留 `./types` 与 `./client` exports）。 |
| `dsh-compaction-basic` 变化 | `packages/dsh-integration/src/compaction.ts` | 核对 `BasicCompactionConfig` / `maxOverflowRetries` 与新 `retainTail: false` 默认值兼容性，保留 `compactFocused` 焦点总结与 preset 委托守卫，验证压缩后自动延续当前推理档位。 |
| 版本常量与 Desktop 打包裁剪表 | `packages/product-contracts/src/trajectory.ts:3`、`packages/dsh-trajectory-viewer/{build.mjs:10,src/boot.jsx:75}`、`packages/dsh-integration/src/index.ts:870`、`SPEC.md:9`、`.agents/skills/verify-context-cache-prefix/SKILL.md:59`、4 个轨迹测试、`scripts/desktop_archive_graph.py` | 版本常量全部同步至 `'0.4.0-rc.2'`（`build.mjs` / `boot.jsx` 与 `TRAJECTORY_VERSION` 保持单一值一致）；同步 `ALTERNATE_CLI_PACKAGES` 移除已退役的 4 个旧包并补齐 `0.4.0-rc.2` 新增 alternate CLI / experimental 包。 |

### 7. 轨迹查看器（`@nano/trajectory-ui` + `@nano/dsh-trajectory-viewer`）隔离升级至 React 19 与 `0.4.0-rc.2`

**将 `@nano/trajectory-ui` 与 `@nano/dsh-trajectory-viewer` 的 DSH 依赖升级至 `0.4.0-rc.2`，React 升级至 `19.3.x`（严格隔离在轨迹查看器包与独立 iframe 内，不牵连 `src/IM/frontend` React 18），按 `0.4.0-rc.2` 重基线 6 个 unified diff 补丁并同步 `upstream.json`、`TRAJECTORY_VERSION`、`build.mjs` 与 `boot.jsx`。**

- **理由**：DSH `0.4.0-rc.2` 全部 `@deepseek-ai/dsh-client-ui-*` 包已升级至 React 19，而 `packages/dsh-trajectory-viewer` 在沙箱 iframe 内自带完整 `staticModules`，React 19 升级零外溢至主前端。
- **拒绝备选**：不顺带将 `src/IM/frontend` 升级至 React 19。

## 接口与数据流

### 核心交互流程（新配 DeepSeek 官方直连 & 存量老节点平滑衔接）

```mermaid
sequenceDiagram
  participant UI as Web/Desktop/iOS UI
  participant IM as apps/im-server (onboarding.ts)
  participant Node as apps/node (ModelSetup / NodeConfig)
  participant Probe as Disposable ModelProbeRuntime
  participant Live as Live DSH 0.4.0-rc.2 Runtime
  participant DS as DeepSeek Official API

  Note over UI,DS: 场景 A：新建 DeepSeek 官方直连
  UI->>IM: POST /im/v1/nodes/:id/setup {action:"status"}
  IM->>Node: node.setup.request
  Node-->>IM: catalog 含 deepseek-official + services[].models[].reasoning (只读)
  IM-->>UI: setupStatus 白名单透传 reasoning
  UI->>IM: verify_save (source="deepseek-official", api_key)
  IM->>Node: node.setup.request (sealed)
  Node->>Probe: prepareModelProbeProfile (含 deepseek-auth + llm-deepseek) + model.setup.test
  Probe->>Probe: ctx.credentials.set(DEEPSEEK_API_KEY, key)
  Probe->>DS: Anthropic Messages 试答 + /models 列表
  DS-->>Probe: READY + 官方可用模型
  Probe->>Probe: resolveModelReasoningInfo("deepseek-official", model) -> off/low/high/max, default=high
  Probe-->>Node: resolved_models
  Node->>Live: model.setup.stage (refs.DEEPSEEK_API_KEY + deepseek 配置)
  Node-->>UI: 保存成功；模型服务页显示只读档位；助手设置默认“高”

  Note over UI,DS: 场景 B：存量老节点（config.yaml 保留 provider=deepseek）升级启动
  Node->>Node: effectiveDshProvider(deepseek, native=true) -> "deepseek-official"
  Node->>Live: initialize(providers, deepseek) [普通分区 & PA 分区经 runtime-control-rpc 同步]
  Live->>Live: 若 refs.DEEPSEEK_API_KEY 为空且 records['llm-pi-ai/deepseek'] 存在 -> 幂等写入 refs.DEEPSEEK_API_KEY
  Live->>Live: llm-pi-ai 仅接收非 DeepSeek providers；llm-deepseek 接管 deepseek-official
  Live->>DS: 历史会话、备用链、安全审核与 Worker 均以 deepseek-official 运行，未选档位默认 high
```

### 跨层契约与模块接口增量清单

1. **`packages/product-contracts/src/builtin-model-catalog.ts` & `scripts/generate-builtin-model-catalog.mjs`**：
   - `BuiltinModelCatalogModel` 新增 `readonly reasoning?: { readonly default?: string; readonly levels: readonly string[] }`。
   - 生成脚本直接读取锁定 DSH `0.4.0-rc.2` 生成完整目录并按决策 4 过滤坏入口。
2. **`packages/product-contracts/src/{node-rpc.ts,im-onboarding-http.ts,trajectory.ts}` & `apps/im-server/src/onboarding.ts`**：
   - `node-rpc.ts`：复盘复用 `readonlyModelReasoning`（`{ kind: 'selectable', default, levels } | { kind: 'fixed' }`），挂载至 `setup.services[].models[]` 与 `setup.catalog[].models[]`（输出字段，不改动 `setupInput` / `sealedModel` 严格入参）。
   - `im-onboarding-http.ts`：自动继承上述输出 Schema；同步核对 `pnpm check:client-contracts`。
   - `apps/im-server/src/onboarding.ts`（`setupStatus`）：白名单新增 `sanitizeReadonlyReasoning(...)` 透传 `services[].models[].reasoning` 与 `catalog[].models[].reasoning`。
   - `trajectory.ts:3`：`TRAJECTORY_VERSION = '0.4.0-rc.2'`。
3. **`packages/product-contracts/src/runtime-control-rpc.ts` & `apps/node/src/runtime-partitions.ts`**：
   - 新增 `deepseekRouteConfig = z.object({ baseURL: id.optional(), models: z.array(z.object({ id })).optional() })` 与 `managedRefs = z.record(id, text.nullable())`。
   - 扩展 `providerSnapshot`（新增 `deepseek: deepseekRouteConfig.nullable().optional()`、`refs: managedRefs.optional()`）、`setupCandidate`（新增 `deepseek`）、`initialize`（新增 `deepseek`）、`model.setup.restore`（新增 `deepseek`、`refValue`）、`model.setup.catalog`（补齐 `contextWindow`/`maxTokens`/`inputModalities`/`reasoning`）及 `configuration.inspect`（新增 `deepseek`）。
   - `apps/node/src/runtime-partitions.ts:270` 通过更新后的 `providerSnapshot` schema 完整透传 `deepseek` 与 `refs` 到独立 PA 分区。
4. **`apps/node/src/` 控制面闭环**：
   - `providers.ts`：导出 `isNativeDeepSeekProvider`、`effectiveDshProvider`、`canonicalCatalogProvider`；`providerProfiles(config.llm)` 返回 `{ providers, deepseek, env }`；`resolveModelReasoning` / `defaultReasoning` / `supportedReasoningLevels` 增加可选 `context?: { provider?: string; native?: boolean }` 参数并统一默认档位契约。
   - `capability-requests.ts` & `main.ts`：`CapabilityRequests` 暴露 `getModelReasoningCache()` 并注入 `ModelSetup`；`capability-requests.ts:220, 259` 向 `ConfigurationInspector` 透传 `deepseek`。
   - `model-setup.ts`：放行已配置存量内置服务商编辑、按 `effectiveDshProvider` 防重、对原生 DeepSeek 避免访问 `profiles[provider.name]` 并透传 `deepseek` 至 `probe`/`stage`/`restore`、向 `services[].models[]` 投影只读 `reasoning`。
   - `configuration.ts`、`guardrail-service.ts`、`worker-models.ts`、`capabilities.ts`：统一使用 `effectiveDshProvider` 与新 `context` 参数；`capabilities.ts` 按规范 DSH provider 反查当前 Agent 模型以保证 `/effort` 完整。
   - `solo-bridge.ts`：`findMatchingTeamProvider` 归并 `deepseek` 与 `deepseek-official`；凭据读写与 `createDaemonModelImporter` / `syncDiskPersonalPartitionCredentials` 同步覆盖 `refs.DEEPSEEK_API_KEY` 与 `deepseek` 配置。
5. **`packages/dsh-integration/src/`**：
   - `client.ts`：导出 `buildProviderPatches(providers, deepseek)`；`prepareModelProbeProfile` 挂载 `deepseek-auth`、`deepseek-llm-api-extensions`、`llm-deepseek`。
   - `configuration-inspector.ts`：`installedProfile()` 与隔离 inspection worker `initialize` 统一接入 `deepseek` + `buildProviderPatches`。
   - `model-setup.ts` & `index.ts`：`NativeModelSetup` 双向编排 `llm-pi-ai` + `llm-deepseek`（含 `refs.DEEPSEEK_API_KEY` 读写、旧记录幂等提升、删除双清理与跨分区快照同步）；`resolveModelReasoningMap()` 同时枚举 `llm-pi-ai` 与 `deepseek-official` 声明模型；`initialize` 返回 `version: '0.4.0-rc.2'`。

### Agent Context Engineering 影响与验证

本 unit 涉及模型可见上下文、工具声明装配、上下文压缩与内置随包 Skill 更新，按 [Agent Context Engineering](../../development/agent-context-engineering.md) 明确影响与验证：

- **Consumer**：全部 DSH 主 Agent（Global / PA / SingleThread）、子 Agent、Workflow 子执行、独立安全审核员（`review-session.ts`），以及按需加载 `nanoassistant-docs` / `nano-plugin-development` 的 Agent。
- **Context Lifecycle & Before/After**：
  - **系统提示与工具声明（`prompt-assembly.ts` / `dsh-tools` / `dsh-base`）**：Before 通过 `ctx.tools.resolve` 与 `ctx.tools.schemas` 获取声明；After 全面迁移至 `0.4.0` `ctx.tools` 根注册表与 `ctx.tools.getAll`，`dsh-base` 以 `working-directory-context` 替代旧 `tool-working-directory`、显式禁用 `session-environment`（防止多目录路径渗入模型上下文）；`tool-bash`/`tool-pwsh` 参数 `description` 改为可选。
  - **上下文压缩与无摘要换窗（`compaction.ts` & `dsh-agent-context`）**：`dsh-agent-context` 升级至兼容 `0.4.0-rc.2` 版本，保持 `notes`/`history`/`new_context`/`get_context_remaining` 四个固定工具语义、位置与静态提示词前缀不变；`BasicCompactionEngine` 压缩后延续当前会话推理档位。
  - **DeepSeek 原生直连请求语义**：Before 走 `llm-pi-ai` 时未选档位默认发 `thinking: disabled`；After 走 `llm-deepseek` 默认 `thinking: enabled, effort: high`，并在 `deepseek-flash` 上启用 `systemPromptUpdate: 'in-history'` 与 `toolUpdate: 'addition-only'` 保护 KV Cache 前缀。
  - **随包内置 Skills 同步**：更新 `packages/personal-assistant/assets/skills/nanoassistant-docs/references/web-im-and-agents.md`（内置模型只读推理档位展示与 DeepSeek 四档默认行为）及 `getting-started.md`（Node `24.22.3`）；核对 `packages/personal-assistant/assets/skills/nano-plugin-development/` 中引用的 DSH API 与 `dsh-agent-context` 描述，确保与 `0.4.0-rc.2` 一致并通过 `sync-builtin-skills.test.ts`。
- **Interactions**：与 `verify-context-cache-prefix` 前缀稳定性、独立安全审核员（`review-session.ts` 迁至 `sessionData` + `createFromData` 后的只读上下文隔离）以及 `subagent_fork` 继承当前轮次上下文协同工作；禁用 `session-search-sqlite`、`auxiliary-model*`、`session-environment` 确保零未授权工具或提示词泄漏。
- **Validation**：投影至 M1/M2 退出标准与 `agent-context-review` 审查编组——运行提示词装配/压缩/安全审核/随包 Skill 同步单测、`verify-context-cache-prefix`、以及通过受控本地 Mock 上游抓取验证 DeepSeek 原生直连与 `llm-pi-ai` 的实际出站 HTTP 请求体。

## 五端对齐矩阵

| 平台 | 处置方式 | 受影响范围与理由 | 下游验证投影 |
|---|---|---|---|
| `Web` | `native-sync` | `src/IM/frontend/src/features/settings/models/`（`compact-model-row.tsx`、`model-services-list-view.tsx`、`model-service-editor.tsx`、`model-services-panel.tsx`）新增内置模型只读推理档位与切换提示、补充 `deepseek-official` 品牌名与存量 `deepseek` 目录兼容，并适配同步后的 `packages/dsh-trajectory-viewer` React 19 iframe；`web-im-and-agents.md` 命中 `settings` Journey 门禁，核实助手设置页 `retained` 并在 `review.md` 登记 `agent-edit.test.tsx`。 | M2：Vitest 前端单测（`models-page.test.tsx`、`agent-edit.test.tsx` 等）+ `pnpm check:client-contracts` + 隔离真栈 Playwright 真实浏览器走查与录屏（模型服务页 + 助手设置页 + Agent Work 轨迹查看器）。 |
| `Desktop (macOS)` | `native-sync` | 界面共享 `src/IM/frontend` 与轨迹查看器；原生壳 `apps/desktop/src/local_node/{bundle.rs,seed.rs,tests.rs}`、打包脚本 `scripts/{build-desktop-archives.py,desktop_archive_graph.py}` 与 `packaging/desktop/macos/{mac-candidate.sh,smoke.sh}` 同步升级内置 Node 至 `24.22.3` 并更新 DSH `0.4.0-rc.2` 打包依赖裁剪表。 | M1/M2：`cargo test`（`apps/desktop`）+ `tests/unit/test_desktop_packaging.py` + `tests/contract/test_runtime_dependency_contract.py` + `tests/contract/test_trajectory_fork_materialization.py`。 |
| `Desktop (Windows)` | `native-sync` | 界面共享 `src/IM/frontend` 与轨迹查看器；原生壳 `apps/desktop/src/local_node/{bundle.rs,tests.rs}` 与 `packaging/desktop/windows/{DesktopGatewayHost.cs,smoke.ps1}` 同步升级内置 Node 至 `24.22.3`，Windows `pwsh` 兼容由 Node/DSH 公共层承接。 | M1/M2：`cargo test`（`apps/desktop`）+ `tests/unit/test_desktop_packaging.py` + `windows-cli-runner-and-workflows.test.ts` + CI Windows smoke 校验。 |
| `iOS` | `native-sync` | `src/IM/ios/NanoIM/Features/Me/{ModelServiceModels.swift,ModelServicesView.swift}` 同步解码内置模型只读 `reasoning`、展示只读推理档位与切换提示、统一档位中文译名，并在 `availableCatalog` 与编辑器目录查找中兼容 `deepseek-official` 与存量 `deepseek`；核实 `settings/iOS`（`AgentConfigView.swift`）为 `retained` 并在 `review.md` 登记 `AgentContractsTests.swift`。 | M2：iOS 编译与契约/单测（`src/IM/ios/scripts/ci-test.sh`，含 `AgentContractsTests.swift` 及模型服务只读字段解码/旧节点兼容测试）。 |
| `Node (macOS / Windows / Linux)` | `native-sync` | `apps/node/src/{providers.ts,model-setup.ts,model-probe.ts,configuration.ts,capabilities.ts,capability-requests.ts,guardrail-service.ts,worker-models.ts,runtime-hosts.ts,runtime-partitions.ts,solo-bridge.ts,evaluation-archive.ts,main.ts}`、`packages/dsh-integration/`、`packages/product-contracts/` 与 `apps/im-server/src/onboarding.ts` 完成 DSH `0.4.0-rc.2` 升级、DeepSeek 原生直连与全控制面存量兼容、默认推理一致性及静态目录防漂移。 | M1/M2：`packages/dsh-integration`、`apps/node`、`apps/im-server`、`packages/product-contracts` 全量受影响 Vitest 测试 + `pnpm check:client-contracts` + `python3 scripts/check_platform_parity.py` + 隔离真栈实测。 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| **编组 1：架构、契约与代码正确性审查** | DSH `0.4.0-rc.2` 全部破坏性 API 迁移（含 19 处 `tools.schemas`）、Node `24.22.3` 全交付载体同步、`cordis.patch.yml` 禁用收敛、`product-contracts` / `onboarding.ts` / `runtime-control-rpc.ts` 契约闭环、`deepseek-official` 原生直连与全控制面存量 `deepseek` 兼容、`BUILTIN_MODEL_CATALOG` 生成与坏入口过滤、React 19 轨迹 fork 重基线、离线评测宿主与 Desktop 打包图是否完整无遗漏且不破坏架构红线？ | `change-code-review`（M1 与 M2 终检） | 审查完整 `git diff`、delta-spec 与自动化证据：`pnpm typecheck`、`pnpm build`、`pnpm check:client-contracts`、`tsc -p evals/tsconfig.json --noEmit`、`cargo test`、`tests/contract/test_runtime_dependency_contract.py`、`tests/contract/test_trajectory_fork_materialization.py`、`tests/unit/test_desktop_packaging.py`、`python3 scripts/check_platform_parity.py`、`builtin-model-catalog-drift.test.ts`、`sync-builtin-skills.test.ts`、`packages/dsh-integration` / `apps/node` / `apps/im-server` 与 iOS 测试结果。 |
| **编组 2：模型上下文、出站请求与缓存前缀审查** | 升级至 `0.4.0-rc.2` + `dsh-agent-context@0.4.x` 后，模型实际可见的系统提示词、工具清单、压缩保推理档位、`subagent_fork` 上下文、禁用插件隔离（无 `session-environment` / `session-search-sqlite` 泄漏）、随包 Skills 准确性，以及 DeepSeek 原生直连与 `llm-pi-ai` 默认推理档位的**真实出站 HTTP 请求体**是否与界面声明 100% 一致且不破坏提示缓存前缀？ | `agent-context-review`（M2 终检，复用编组 3 同一隔离真栈与受控本地 Mock 上游） | 使用隔离真栈 + 受控本地 Mock Anthropic/OpenAI 上游抓包核验实际发出的 HTTP 请求（DeepSeek 默认 `high`、切换 `off/low/high/max`、`llm-pi-ai` 默认与显式档位）；执行 `verify-context-cache-prefix` 校验 Global/PA/子 Agent 提示词前缀稳定性；抽检 `prompt-assembly` 快照与 `nanoassistant-docs` / `nano-plugin-development` 文案。 |
| **编组 3：多端模型配置体验与完整用户旅程审查** | 终端用户在真实隔离栈中能否清晰完成：① 新节点添加 DeepSeek 官方直连、查看模型服务页只读推理档位、在助手设置与 `/effort` 中切换四档且默认行为一致；② 存量 `deepseek` 老节点升级后无感恢复对话、保留 `/effort`、安全审核正常并支持编辑该服务；③ 浏览更新后的内置目录无坏入口且自定义 API/外部 CLI 互不混同；④ 在 Agent Work 中正常打开活跃与历史执行轨迹（React 19 同步后无白屏/错乱）？ | `frontend-experience-review` + `product-journey-review`（M2 终检，复用同一隔离真栈） | 通过 `./scripts/e2e-up.sh` 启动隔离 IM + Node + DSH `0.4.0-rc.2` 真栈 + 受控本地 Mock DeepSeek/OpenAI 端点（不发起付费实调），在真实 Web 浏览器（桌面 `1440×900` 与窄屏 `390×844`）操作完整用户旅程并检查画面/交互/轨迹 iframe，复用 iOS 编译与单测结果核对双端一致性。 |

**关键旅程录屏**: **需要交付录屏**。录制平台与视口：Web（桌面 `1440×900`），针对真实隔离真栈（通过 `DEEPSEEK_BASE_URL` 接入受控本地 Mock DeepSeek 端点）录制一条连续旅程（无需前后对照，重点验证目标能力闭环）：① 模型服务页浏览已同步内置目录 → 添加内置 DeepSeek 服务并验证保存 → 查看内置模型只读推理档位与切换入口提示；② 助手设置页查看 DeepSeek 默认推理档位（高）与四档选项（关闭/低/高/最高）并切换；③ 聊天发起对话及 `/effort` 切换并在 Agent Work 中打开原生执行轨迹验证渲染与父子范围导航正常。录屏与关键截图保存至 `docs/changes/feat-1273-dsh-040-upgrade/evidence/` 并在 `review.md` 索引。

## 契约层增量 (delta-spec)

- `gateway`（`docs/specs/gateway/agent-capabilities.md`）：
  - **更新 Requirement `每模型推理能力由 Gateway 配置声明并安全上报`**：
    - *保留既有 Scenario*：`配置新增或调整模型档位后 IM 无需发布即可使用`、`fixed 模型不接受独立推理强度`、`配置或已保存档位不再合法时不静默替换`。
    - *更新 Scenario `内置服务商模型自动继承 DSH 目录推理能力` 并新增 Scenario `DeepSeek 官方直连走 DSH 原生模块且默认推理档位与实际请求一致`*：明确 ① DeepSeek 官方 API Key 直连由 DSH 原生 `llm-deepseek`（`deepseek-official`）承接，支持 `off/low/high/max` 四档且默认高强度（`high`），并平滑兼容升级前已保存 `native: true, name: 'deepseek'` 的存量节点（含主对话、备用链、安全审核、DSH Worker、`/effort` 与独立 PA 分区）；② 对任意内置或自定义可调推理模型，未显式指定 `reasoning_effort` 时，Gateway 上报给客户端展示的默认档位与实际发往模型的推理行为严格一致；③ 静态内置目录与锁定 DSH 版本确定性同步并过滤不适用单 API Key 表单的服务商（不影响存量已配置服务商）。
  - **更新 Requirement `由节点验证并持久化模型连接` / `模型服务修改经验证后持久生效`**：
    - *保留既有 Scenario*：全部既有验证、密封、按变化测试、依赖保护与防跨源凭据 Scenario 保持不变。
    - *补充 Scenario 条款*：`model.setup` 状态投影为内置服务商模型（及目录模型）提供只读 `reasoning` 元数据；`deepseek-official` 凭据按 DSH 原生引用 `DEEPSEEK_API_KEY` 存储（冷启动幂等桥接旧 `llm-pi-ai/deepseek` 记录，移除服务时双清理，Solo→Team 导入同步归并）。
- `im`（`docs/specs/im/agents-nodes.md`）：
  - **更新 Requirement `API 接入与日常模型服务管理共用电脑上下文`**：
    - *保留既有 Scenario*：`局域网团队分批升级节点凭据保护`、`首次 API 接入`、`编辑模型服务的验证反馈`、`未完成保存保留草稿`、`依赖保护`。
    - *更新 Scenario `日常新增和编辑`*：补充在 Web / Desktop 模型服务页对内置服务商模型以只读方式展示支持的推理档位与切换入口提示，新增服务商目录过滤不适用单 API Key 表单的服务商并按规范映射兼容存量 `deepseek` 编辑，自定义 API 与外部 CLI 边界保持独立。
- `im`（`docs/specs/im/ios-client.md`）：
  - **更新 Scenario `创建与模型服务`（`docs/specs/im/ios-client.md:280`）**：补充 iOS 原生模型服务列表与编辑页对内置服务商模型同步以只读方式展示支持的推理档位与切换入口提示，并与 Web 统一档位中文译名及存量 `deepseek` 兼容。
- `im`（`docs/specs/im/agent-work.md`）：`no spec delta`（轨迹查看器同步至 DSH `0.4.0-rc.2` 与 React 19 保持既有全部用户可观察行为不变）。
- `gateway`（`docs/specs/gateway/service-lifecycle.md`）：`no spec delta`（Node 最低版本基线与锁文件属于工程构建约束，不改变现有生命周期对外消费者保证）。

## 风险与回退

- **风险 1：`dsh-agent-context` 外部包协同升级延迟或 API 细微漂移**
  - *缓解*：作为 M1 Step 0 先行发布兼容 `0.4.0-rc.2` 的 Release tarball（核对 `tools.getAll`、`dsh-session-store`、`@deepseek-ai/dsh-llm/types`），并在 Crewden 隔离单测中运行 `agent-context-default.test.ts` 与 `verify-context-cache-prefix`。
- **风险 2：存量节点 `deepseek` 配置与凭据在普通分区 / PA 分区 / Solo→Team 导入 / 安全审核中的边界遗漏**
  - *缓解*：全部控制面统一走 `isNativeDeepSeekProvider` / `effectiveDshProvider` / `buildProviderPatches`，且 `runtime-control-rpc.ts` 强 Schema 校验放行 `deepseek` 与受管 `refs`；M2 编写覆盖「老节点冷启动读取旧 `records['llm-pi-ai/deepseek']` 并发起对话/保留 `/effort`/运行安全审核」「PA 独立分区同步」「编辑存量 `deepseek` 与禁止重复添加 `deepseek-official`」「Solo→Team 导入归并」「移除老 `deepseek` 双清理」的全链路自动化测试。
- **风险 3：`scoped-repl` 下 Workflow 脚本语义边缘差异**
  - *缓解*：`workflowProgram` 使用 `await (async () => { ... })();` 精准还原 `per-call` 函数体语义，M1 跑通全部 7 个 `workflow-*.test.ts` 套件验证。
- **风险 4：`@nano/trajectory-ui` 6 个 fork patch 重基线与 React 19 运行时兼容**
  - *缓解*：逐文件比对 `0.2.2-rc.5 → 0.4.0-rc.2` 上游源码重基线 patch，更新 `TRAJECTORY_VERSION` / `build.mjs` / `boot.jsx`，跑 `materialize-fork.mjs`、`test_trajectory_fork_materialization.py` 并在隔离真栈真实浏览器打开 Agent Work 实测。
- **风险 5：Node.js `24.22.3` 全交付载体不一致**
  - *缓解*：统一更新 `package.json`、`Dockerfile`、CI、`scripts/build-desktop-archives.py`、`apps/desktop/src/local_node/*`、`packaging/desktop/*`、`scripts/mini_ios/*` 与随包文档，并通过 `cargo test`、`test_desktop_packaging.py` 与契约测试门禁拦截遗漏。
- **回退方案**：
  - 所有变更严格限定在 `unit/feat-1273-dsh-040-upgrade` 独立分支与 PR，合并前零影响主干；
  - 存量节点升级后不会破坏性改写 `config.yaml` 中旧 `deepseek` 服务名或删除旧 `records['llm-pi-ai/deepseek']`（仅在缺失时幂等补充写入 `refs.DEEPSEEK_API_KEY`），即使版本回退至旧版 Crewden，存量节点仍可直接读取旧 `config.yaml` 与旧凭据记录无缝恢复。

## 一次性部署迁移

无。

- **说明**：存量节点的 `deepseek` 配置与 `.credentials.yaml` 旧记录由产品运行时幂等兼容桥接（且不删除旧键以保回退安全），无需人工或部署 Agent 执行离线数据改写；Desktop 安装包与 Docker 镜像自动随版本更新内置 Node 至 `24.22.3`。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 E2E 全栈（IM Server + Web 前端 + Node/Gateway + DSH `0.4.0-rc.2`） | `./scripts/e2e-down.sh`（工作树根目录执行） | `pnpm install --frozen-lockfile && pnpm build && ./scripts/e2e-up.sh` | `curl -sf http://127.0.0.1:<im_port>/healthz`（具体隔离端口见 `e2e-up.sh` 输出状态文件）且目标节点状态为 `online` |
| 受控本地 Mock 上游（DeepSeek Messages + OpenAI 兼容端点） | 随验收脚本退出清理（`Ctrl+C` 或停止进程） | 启动本 unit 验收夹具的本机回环 HTTP Mock 服务（记录实际出站请求头与请求体 `thinking` / `output_config.effort` / `reasoning_effort`），并在启动隔离节点环境变量中注入 `DEEPSEEK_BASE_URL=http://127.0.0.1:<mock_port>`（`dsh-llm-deepseek@0.4.0-rc.2` 原生支持从可信启动环境读取 `DEEPSEEK_BASE_URL` 覆盖官方默认地址，同时保持 `DEFAULT_MODELS` 与四档默认 `high` 行为不变；官方 `https://api.deepseek.com/models` 在线列表拉取与缓存刷新另由单测/集成测试用受控 `load`/fetch 桩独立验证，全程零公网付费调用） | `curl -sf http://127.0.0.1:<mock_port>/health` 返回 `200` |

**Review 驱动方式**:
- **M1 验收**：在工作树内执行 `pnpm typecheck && pnpm build`、`tsc -p evals/tsconfig.json --noEmit`、`cargo test`（`apps/desktop`）、Python 契约/打包单测、`packages/dsh-integration` 全量 Vitest 回归、`sync-builtin-skills.test.ts` 与 `verify-context-cache-prefix`。
- **M2 验收**：通过 `./scripts/e2e-up.sh` 拉起隔离真栈并配合 `DEEPSEEK_BASE_URL` 本地 Mock 上游，在真实浏览器（Playwright / 桌面 `1440×900` + 窄屏 `390×844`）沿真实产品入口操作模型服务页、助手设置页、聊天 `/effort` 与 Agent Work 轨迹查看器，核验 Mock 上游捕获的实际出站请求体与界面默认档位一致，运行 `pnpm check:client-contracts`、`python3 scripts/check_platform_parity.py`、`verify-context-cache-prefix` 与 `src/IM/ios/scripts/ci-test.sh`。验收结束后执行 `./scripts/e2e-down.sh` 回收全部临时进程与端口。

**验收前置**:
- **仓外先决条件**：`Mrchen116/dsh-agent-context` 兼容 `0.4.0-rc.2` 的 Release tarball 已发布并可在 npm/GitHub Release 拉取（M1 Step 0 完成）。
- **本机环境**：Node.js `>= 24.22.3`（运行 `node -v` 核验）、`pnpm`、Rust `cargo`（校验 `apps/desktop`）及 macOS Xcode（`xcodebuild -version`，执行 iOS 单测）。无需真实付费 LLM API Key（严禁无授权发起付费调用）。

## Milestones

> 拆分依据：M1 与 M2 属于可独立分阶段验证的两条正交架构变化——M1 纯粹完成 DSH `0.2.2-rc.5 → 0.4.0-rc.2` 内核、伴随包、轨迹查看器、离线评测宿主与全平台 Node `24.22.3` 打包基线升级并建立零退化绿线；M2 在已验证稳定的 `0.4.0-rc.2` 底座上实施 DeepSeek 原生直连、跨层契约透传、静态目录生成器、默认推理一致性修复与多端只读展示。拆分可彻底隔离“上游内核破坏性变更问题”与“业务模型配置改动问题”，降低单轮调试与审查复杂度。

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | DSH `0.4.0-rc.2` 内核、`dsh-agent-context`、轨迹查看器与 Node `24.22.3` 打包基线升级 | 无 | A | 仓外先决：`Mrchen116/dsh-agent-context` 发布 `0.4.0-rc.2` 兼容 Release；仓内：`package.json`、`pnpm-workspace.yaml`、`pnpm-lock.yaml`、`Dockerfile`、`.github/workflows/*.yml`、`README*.md`、`SPEC.md`、`.agents/skills/verify-context-cache-prefix/SKILL.md`、`scripts/{build-desktop-archives.py,desktop_archive_graph.py,mini_ios/*}`、`apps/desktop/src/local_node/{bundle.rs,seed.rs,tests.rs}`、`packaging/desktop/{macos,windows}/*`、`packages/product-contracts/src/trajectory.ts`、`packages/dsh-integration/`（依赖、`cordis.patch.yml`、19 处 `tools.schemas→getAll`、`prompt-assembly.ts`、`computer/host.ts`、`owned-sessions.ts`、`policy/*`、`workflow/guest.ts`、`evaluation/*`、`compaction.ts`、`index.ts`、`client.ts` 及测试夹具）、`packages/trajectory-ui/`（6 补丁重基线、React 19、`upstream.json`）、`packages/dsh-trajectory-viewer/`（React 19、`build.mjs`、`boot.jsx`）、`evals/{global_agent_redteam/redteam-stub-plugin.mjs,pa_owner_boundary/worker-stub-plugin.mjs,context_handoff/README.md}`、`packages/personal-assistant/assets/skills/{nanoassistant-docs/references/getting-started.md,nano-plugin-development/*}`、`tests/{contract/test_mini_*,integration/test_e2e_ui.py}` | `[reviewer]` 既有助手对话、分支（fork）、备用模型切换、Workflow 脚本、上下文压缩（保留推理档位）、`subagent_fork` 上下文继承、单工作区审批与轨迹查看器功能零退化，暂不开放的 `0.4.0-rc.2` 插件无一暴露给用户或模型。<br>`[worker]` ① `dsh-agent-context` 发布兼容 `0.4.0-rc.2` 版本并锁定；② `pnpm typecheck && pnpm build && pnpm check:client-contracts` 与 `tsc -p evals/tsconfig.json --noEmit` 全仓通过；③ `cargo test`（`apps/desktop`）、`tests/contract/test_runtime_dependency_contract.py`、`tests/contract/test_trajectory_fork_materialization.py`、`tests/unit/test_desktop_packaging.py`、`tests/contract/test_mini_*.py` 与 `packages/personal-assistant/tests/sync-builtin-skills.test.ts` 全部通过；④ `packages/dsh-integration` 全量 Vitest（含全部 7 个 `workflow-*.test.ts`、`agent-context-default.test.ts`、`compaction`、`owned-sessions`、`policy` 与离线评估测试）全绿；⑤ `verify-context-cache-prefix` 通过，证明升级后根/子 Agent 提示词前缀稳定。 |
| M2 | DeepSeek 原生直连（`llm-deepseek`）、跨层契约透传、内置目录自动同步、默认推理一致性与五端展示 | M1 | B | `scripts/generate-builtin-model-catalog.mjs`、`packages/product-contracts/src/{builtin-model-catalog.ts,node-rpc.ts,im-onboarding-http.ts,runtime-control-rpc.ts}`、`apps/im-server/src/onboarding.ts`、`packages/dsh-integration/src/{model-setup.ts,client.ts,configuration-inspector.ts,web.ts,index.ts}`、`packages/dsh-integration/tests/builtin-model-catalog-drift.test.ts`、`apps/node/src/{providers.ts,model-setup.ts,model-probe.ts,configuration.ts,capabilities.ts,capability-requests.ts,guardrail-service.ts,worker-models.ts,runtime-hosts.ts,runtime-partitions.ts,solo-bridge.ts,evaluation-archive.ts,main.ts}`、`src/IM/frontend/src/features/settings/models/{compact-model-row.tsx,model-services-list-view.tsx,model-service-editor.tsx,model-services-panel.tsx}`、`src/IM/ios/NanoIM/Features/Me/{ModelServiceModels.swift,ModelServicesView.swift}`、`packages/personal-assistant/assets/skills/nanoassistant-docs/references/web-im-and-agents.md`、delta-spec 归并文件（`gateway/agent-capabilities.md`、`im/agents-nodes.md`、`im/ios-client.md`） | `[reviewer]` ① 新配 DeepSeek 官方直连自动同步官方模型，轻快版与旗舰版均支持关闭/低/高/最高四档，未手动指定时助手设置显示“高”且真实出站请求启用思考并采用 `high`，切换四档后下一轮请求实时生效；② 存量 `native: true, name: 'deepseek'` 老节点升级后无须重配即可恢复对话、保留 `/effort`、安全审核与独立 PA 分区及 Solo→Team 导入正常、可编辑原服务且禁止重复新增 `deepseek-official`，移除时彻底清理双份凭据；③ 零 API 与运行中节点的内置服务商目录均与 DSH `0.4.0-rc.2` 完全一致、过滤掉不适用单 API Key 表单的坏入口（存量已配置服务商仍可编辑），自定义 API 与外部 CLI 边界清晰不混同；④ Web/Desktop 与 iOS 模型服务页对内置模型只读展示支持档位与切换提示（术语一致），助手设置对任意内置/自定义可调模型的默认档位与真实出站请求 100% 一致；⑤ 隔离真栈中 Agent Work 活跃/历史轨迹（React 19）完整可用，关键旅程录屏交付完备。<br>`[worker]` ① `generate-builtin-model-catalog.mjs` 可确定性复现 `builtin-model-catalog.ts` 且强化后的 `builtin-model-catalog-drift.test.ts` 精确比对零漂移；② `apps/node`、`packages/dsh-integration`、`apps/im-server`、`src/IM/frontend`、`src/IM/ios` 相关单测/编译全绿（覆盖存量 `deepseek` 全控制面兼容、PA 分区 `runtime-partitions.ts` 同步、Solo→Team 归并导入、受控 Mock 出站请求头/体断言、过滤坏入口与只读 UI 渲染）；③ `pnpm check:client-contracts`、`python3 scripts/check_platform_parity.py`（并在 `review.md` 记录 `settings/Web` 与 `settings/iOS` `retained` 核查及 `agent-edit.test.tsx` / `AgentContractsTests.swift` 证据）与 `sync-builtin-skills.test.ts` 全绿；④ 隔离真栈端到端实测截图、关键旅程录屏与 `review.md` / delta-spec 完整落盘，并执行 `./scripts/e2e-down.sh` 回收资源。 |
