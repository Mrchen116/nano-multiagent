# feat-910: 模型服务设置对齐 DSH 0.2.2 并补齐验证诊断 — 技术方案

> 对齐: spec.md v1

## Changelog

## 现状分析

### 涉及范围

- **共享契约 (`packages/product-contracts/src/`)**：
  - `node-rpc.ts`：`node.setup.request` 仅支持 `openai-completions | anthropic-messages | openai-responses` 三种协议，`model` 仅含 `{ id, display_name, context_window, max_tokens, input }`，无 `discover` 动作，`publicError` 仅携带 `{ code, message, dependencies? }`。
  - `im-onboarding-http.ts`：镜像 `node.setup.request` 暴露 `POST /im/v1/nodes/:node_id/setup`，响应 `status` 要求固定必填字段 `revision / services / models / catalog / default_model / workspace_base`（并经 `scripts/generate-client-contracts.ts` 编译进 `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`）。
  - `runtime-control-rpc.ts`：`modelControl` 无 `model.setup.discover`，`model.setup.test` 返回 `{ cancelled?: boolean }` 不回传解析后的推理能力；`configuration.catalog` 与 `configuration.inspect` 共用同一个 `catalog` schema（目前仅含 `{ tools, skills, workflows? }`）。
- **DSH 集成层 (`packages/dsh-integration/src/`)**：
  - `rpc.ts`：`RpcError` 与 `RpcPeer` 仅编解码 `{ code, message }`，不支持附加脱敏诊断 `data`。
  - `model-setup.ts`：`NativeModelSetup.test()` 直接把 `assembly.finish.kind === 'error'` 折叠为普通 `Error('Model did not return text')`（丢弃 `assembly.finish.failure` 与当前失败的 `model` ID），且 `catch` 统一重写为 `Model connection verification failed`；未封装自定义端点模型发现。
  - `standalone-model-retry.ts`：`purpose: 'model-verification'` 当前仍按 provider 默认重试策略对 `SERVER / RATE_LIMIT / TRANSPORT / TIMEOUT / EMPTY_RESPONSE` 做最多 5 次指数退避，在单模型 75s 验证预算下易把明确上游错误拖成 `verification_timeout`。
  - `index.ts`：`preview(..., catalogOnly = true)`（同时服务 `configuration.catalog` 与 `configuration.inspect`）未附带已配置模型在 DSH 中解析出的推理能力；`configuration.apply` 调用了 `ctx.llm.resolveModelInfo(next.provider, next.model)` 但丢弃返回值，未校验 `next.reasoningEffort`。
- **节点 (`apps/node/src/`)**：
  - `model-types.ts`、`model-setup.ts`、`model-probe.ts`、`providers.ts`、`capabilities.ts`、`configuration.ts`、`capability-requests.ts`、`worker-models.ts`：
    - `ModelProtocol` 缺少 `google-generative-ai`；
    - `ModelSetup` 不接收/校验 `reasoning_efforts`、不处理 `discover`、仅在 `!previous` 检查非本机 API Key 并为 `!provider.native` 注入 `'nano-local-proxy'`，`publicError()` 将非 `ModelSetupError` 折叠为 `connection_failed`；
    - `providers.ts` 的 `supportedReasoningLevels()` / `defaultReasoning()` / `nativeModel()` 仅读 `model.reasoning` 与 `extra_request_body`，未纳入 `reasoning_efforts`，且 `provider.native === true` 时也会对含 `reasoning` 条目生成 `reasoningEfforts` 与 `compat` 覆写；
    - `configuration.ts`、`worker-models.ts`（`registeredDshModelDescriptors` / `buildWorkerRuntimeCatalog`）与 `capabilities.ts`（含 `/effort` 命令）各自读取 `model.reasoning` 或 `providers.ts` helper，未与 `reasoning_efforts` 及 DSH 目录推理能力合流，且 `configuration.ts` 未在 `reasoning === 'fixed'` 时拒收非空 `reasoning_effort`。
- **IM 服务端 (`apps/im-server/src/onboarding.ts`)**：
  - 输入端存在硬编码动作白名单 `['status', 'save', 'remove', 'login', 'cancel']`（会 422 拒绝 `discover`）与硬编码 `models[]` 字段白名单 `['id', 'display_name', 'context_window', 'max_tokens', 'input']`（会剥离 `reasoning_efforts`）；
  - 输出端 `setupStatus()` 白名单会剥离 `services[].models[].reasoning_efforts`、`discovered_models` 以及 `error.http_status` / `error.failed_model`。
- **Web / Desktop 共享前端 (`src/IM/frontend/src/`)**：
  - `features/settings/models/model-service-editor.tsx`、`model-services-panel.tsx`、`models.css`：API 地址 placeholder 固定为 `https://api.example.com/v1`；协议下拉缺 `Gemini API`；「模型能力」折叠区缺推理等级编辑；无「获取可用模型」入口；错误码映射仅覆盖旧有少数枚举；`firstRun` 首次接入隐藏多模型标题行与「模型能力」折叠区。
  - `features/settings/agents/model-reasoning-field.tsx`、`i18n/{zh,en}.json`：`KNOWN_REASONING_LEVELS` 缺少 `off` 与 `minimal` 标签。
- **iOS 原生客户端 (`src/IM/ios/`)**：
  - `NanoIM/Features/Me/ModelServiceModels.swift`、`ModelServicesView.swift`：`ModelServiceSetupInput.Action` 缺少 `discover`；缺 `google-generative-ai`、按协议 placeholder 与 Anthropic `/v1` 提示、上游模型拉取 Sheet、逐模型推理等级编辑；`modelServiceError` 缺失既有 `verifier_*` / `verification_timeout` 与全部新诊断码映射。
  - `NanoIM/Features/Agents/AgentConfigView.swift`、`AgentsView.swift`、`AgentWorkerPolicyView.swift`：均直接渲染原始推理强度字符串，缺少统一本地化标签映射（含 `off` / `minimal`）。
  - `NanoIM/Resources/NativeHTTPValidation.js` 与 `Tests/ModelServiceContractsTests.swift` 需同步更新。

### 既有约束

- **架构红线 (`AGENTS.md` / `SPEC.md`)**：
  - 仅 `packages/dsh-integration` 可通过已声明的 DSH 公开 exports（`@deepseek-ai/dsh-llm`、`@deepseek-ai/dsh-llm-pi-ai`）接入运行时，禁止 private import 或运行时 fork/patch。
  - `apps/node` 仅通过 `@nano/dsh-integration/client` 与 DSH stdio 通信；IM 与前端绝不直连模型上游端点。
  - 凭据仅保存在节点本地凭据存储，绝不回显给 IM/前端，绝不跨源复用旧服务密钥，也不允许在验证或发现报错中透传原始上游请求头、密钥或未脱敏响应正文。
- **既有兼容性约束 (`docs/specs/gateway/agent-capabilities.md`)**：
  - 既有的手工 `config.yaml` 模型声明（`reasoning: fixed`、`reasoning: { default, levels }`、`extra_request_body.thinking`）必须继续有效；编辑未触碰的既有模型不得静默丢失其配置。
  - 节点向 IM 上报的每模型 `reasoning` descriptor 保持 `{ kind: "selectable", default, levels }` 或 `{ kind: "fixed" }` 稳定形态，其中 `selectable` 必须提供属于 `levels` 的 `default`。
- **Context / Skill / 评测边界判断**：
  - 本 unit 属于模型服务接入与配置元数据管理，不改变模型可见的系统提示词、工具定义、记忆注入或历史装配（`/effort` 与 `reasoningEffort` 沿用既有 `capabilities.ts` / `configuration.ts` 消费链路），因此**无 Agent Context 变更**，不触及 `packages/personal-assistant/assets/skills/` 与离线评测宿主。

### 可复用能力

- **DSH `0.2.2-rc.5` 公开能力（直接复用，按实际源码行为适配）**：
  - `@deepseek-ai/dsh-llm` 的 `ctx.llm.discoverModels('llm-pi-ai', { baseURL, api, apiKey }, signal)`：完整实现 4 种协议的 `/models` 发现与 4 MiB 响应上限保护；失败时抛出 `LlmError`（`code: 'DISCOVERY_UNSUPPORTED'` 或 `'DISCOVERY_FAILED'`，HTTP 状态码与传输原因位于 `message`，`status` 字段未填充）。
  - `@deepseek-ai/dsh-llm` 的 `ctx.llm.resolveModelInfo(provider, modelId)`：对内置目录模型和自定义 `reasoningEfforts` 模型统一返回权威的 `LlmModelReasoningInfo`（`efforts[]` 与可选 `defaultEffort`）。
  - `@deepseek-ai/dsh-llm-pi-ai` 的 `PROTOCOLS` 与 `resolveModelReasoning()`：原生支持 `google-generative-ai` 与 `reasoningEfforts` 字典校验；其 `mapStopReason` 产出真实码表 `AUTH / QUOTA / ACCOUNT_QUOTA / RATE_LIMIT / INVALID_REQUEST / SERVER / TIMEOUT / TRANSPORT / EMPTY_RESPONSE / PI_AI_ERROR`（不填 `failure.status`，404/405 落入 `PI_AI_ERROR` 且状态码前置在 `failure.message`）。
  - `@deepseek-ai/dsh-client-ui-settings-models` 的 `CustomProviderCard.tsx`、`ModelReasoningEfforts.tsx`、`ModelListEditor.tsx`、`protocol-rules.ts`：作为 Web 与 iOS 交互规则和文案蓝本。
- **Nano 既有基础设施（直接沿用并局部扩展）**：
  - `apps/node/src/model-probe.ts` 的隔离一次性 verifier 子进程与分阶段超时机制；
  - `apps/node/src/model-setup.ts` 的 `revision` 乐观锁、串行持久化写队列与凭据读取/回滚机制；
  - `src/IM/frontend/src/features/settings/models/model-services-panel.tsx` 与 `src/IM/ios/NanoIM/Features/Me/ModelServicesView.swift` 的草稿隔离、冲突对比和依赖保护框架。

### 相关历史

- 既有模型服务设置架构在节点侧采用「隔离临时 verifier 验证通过后再提交到实时节点与 `config.yaml`」的事务模型，避免失败候选污染在用助手连接；本 unit 完整保留该模型，仅补齐 DSH `0.2.2` 能力面与结构化脱敏诊断。
- `feat-908-align-dsh-schedule-tools` 确立了跟随 DSH `0.2.2` 公开能力演进并同步 Web / Desktop / iOS 的工程基线。

## 架构总览

改动沿现有 `Client → IM Server → Node → DSH` 单向边界展开，不引入新进程或跨层旁路：

```mermaid
flowchart LR
  subgraph Clients["客户端 (Web/Desktop 共享 + iOS 原生)"]
    WebUI["ModelServicesPanel / ModelServiceEditor\n+ 推理等级编辑器 + 获取模型弹层 + 协议提示"]
    IOSUI["ModelServicesView / ModelServiceModels\n(native-sync 对等能力)"]
    AgentUI["Agent 配置 & /effort & Worker 策略\n(Web/iOS 统一 off / minimal 等档位标签)"]
  end

  subgraph IM["apps/im-server"]
    SetupHTTP["POST /im/v1/nodes/:node_id/setup\n(onboarding.ts 白名单扩展 + 完整 SetupStatus 透传)"]
  end

  subgraph Node["apps/node"]
    ModelSetup["ModelSetup\n校验 reasoning_efforts / Gemini Key\n同源保护 discover 与结构化错误"]
    Providers["providers.ts (统一推理能力解析中心)\n自定义写 reasoningEfforts (+ Anthropic forceAdaptiveThinking)\n内置保留 catalog 继承"]
    Probe["model-probe.ts\n接收 resolved_models 与 RpcError 脱敏 data"]
    Caps["capabilities.ts / configuration.ts / worker-models.ts\n统一消费配置 + DSH 解析推理能力"]
  end

  subgraph DSH["packages/dsh-integration (公开 DSH exports)"]
    Rpc["rpc.ts (RpcError / RpcPeer 白名单脱敏 data)"]
    NativeSetup["NativeModelSetup + standalone-model-retry\n- model.setup.discover (ctx.llm.discoverModels)\n- model.setup.test (0 次长退避 + 脱敏分类 + resolveModelInfo)"]
    Inspect["index.ts (catalog / configuration.apply)\n遍历 inspectionProviders 解析推理 + 校验 reasoningEffort"]
  end

  WebUI --> SetupHTTP
  IOSUI --> SetupHTTP
  SetupHTTP --> ModelSetup
  ModelSetup --> Providers
  ModelSetup --> Probe
  Probe --> Rpc
  Rpc --> NativeSetup
  ModelSetup --> NativeSetup
  Caps --> Inspect
  Caps --> AgentUI
```

**Before vs After**：
- **Before**：自定义 API 仅支持 3 种协议、固定 `/v1` placeholder、无推理等级编辑、无 `/models` 拉取；内置模型不透传 DSH 目录推理能力；验证失败经默认退避拖成超时或一律塌缩成 `connection_failed`。
- **After**：完整对齐 DSH `0.2.2` 的 4 种协议、协议感知 placeholder 与 Anthropic `/v1` 防错提示、自定义模型 `reasoning_efforts` 编辑、上游 `/models` 拉取勾选（带同源凭据门禁与手填保留）、内置模型自动继承 DSH 推理能力（含保存校验与 `/effort` 合流），以及基于闭集错误码的脱敏验证诊断。

## 关键决策

### 1. 自定义模型推理配置使用 `reasoning_efforts` 字典，在 `providers.ts` 统一解析并与全链路合流

**结论**：在 `node.setup.request`、`ModelDefinition` 与 `config.yaml` 中新增可选的 `reasoning_efforts?: Record<ThinkingLevel, string | null>`（键取自有序集合 `off | minimal | low | medium | high | xhigh | max`），在 `apps/node/src/providers.ts` 收口统一的 `resolveModelReasoning(model, runtimeFallback?)` 辅助函数，供 `providers.ts`、`configuration.ts`、`capabilities.ts`（含 `/effort`）和 `worker-models.ts` 共用；自定义 `anthropic-messages` 模型携带推理档位时继续输出 `compat: { forceAdaptiveThinking: true }`（其余三类协议绝不输出该开关）。

- **理由**：
  - 与 DSH `llm-pi-ai` 的 `reasoningEfforts` 语义 1:1 对齐，支持自定义每档 API 参数值及 `off: null`，且不破坏存量 `config.yaml` 的 `reasoning: fixed` / `reasoning: { default, levels }`。
  - `@earendil-works/pi-ai` 的 `anthropic-messages` 仅在 `model.compat?.forceAdaptiveThinking === true` 时才读取 `thinkingLevelMap[level]` 下发 `output_config.effort`；而 `dsh-llm-pi-ai` 的 `resolveModelCompat` 会拒绝非 `anthropic-messages` 协议携带 `forceAdaptiveThinking`，因此必须按协议精确控制。
  - 统一单一解析中心后，主模型合法性校验（含 `reasoning === 'fixed'` 拒收非空 `reasoning_effort`）、备用模型默认强度、`/effort` 命令描述与 `worker-models.ts`（`registeredDshModelDescriptors` / `buildWorkerRuntimeCatalog`）完全同源，无分裂。
- **双向投影与保存规则**：
  - `status` 返回给客户端时：自定义模型优先返回 `model.reasoning_efforts`；若仅有既有 `reasoning: { levels }`，则按 `none → off: null`、其余 `level → level` 投影为 `reasoning_efforts` 供页面展示；`reasoning: 'fixed'` 不投影为可编辑自定义档位。
  - `save` 写回 `config.yaml` 时：自定义模型若提交有效 `reasoning_efforts`，对比旧模型投影——若完全一致且旧模型原为手写 `reasoning`，则原样保留 `old.reasoning`（含 `default` 与 `extra_request_body`）；若用户新增或修改了 `reasoning_efforts`，则写入 `reasoning_efforts`（若旧 `old.reasoning.default` 仍在新档位内可保留为推荐 `default`，否则移除过期 `old.reasoning`）；若用户显式关闭推理等级（未提交 `reasoning_efforts`），则删除 `reasoning_efforts` 及旧可调 `reasoning`（旧 `reasoning: 'fixed'` 未被自定义开关改动时保留）。
  - 向 IM `capabilities` 上报 `reasoning: { kind: 'selectable', default, levels }` 时：按规范顺序输出 `levels`；`default` 按优先级选 `model.reasoning.default`（若在 `levels` 内）→ DSH 解析 `defaultEffort` → `'medium'` → `'high'` → 首个非 `'off'` 档位。
- **拒绝备选**：把 `reasoning_efforts` 强塞进 `reasoning: { default, levels }` 并丢弃自定义 API 参数值；或在多个文件重复判断 `model.reasoning`。
- **风险**：既有配置使用 `none`，新配置使用 `off` 与 `minimal`。缓解：`configuration.ts` 与 `providers.ts` 统一兼容 `none → off` 映射并原生接受 `off` / `minimal`；Web `model-reasoning-field.tsx` 与 iOS 共享 `reasoningLevelLabel` helper 补齐全部档位的中英文标签。

### 2. 内置服务商模型经 `ctx.llm.resolveModelInfo` 自动继承目录推理能力，保存与同步双侧校验闭合

**结论**：对 `native: true` 的内置服务商模型，通过 DSH 公开 API `ctx.llm.resolveModelInfo(provider, modelId)` 在「保存/登录落盘」与「目录检查动态兜底」两条路径继承推理能力，同时在 `packages/dsh-integration/src/index.ts` 的 `configuration.apply` 中利用 `resolveModelInfo` 校验 `next.reasoningEffort`；在 `apps/node/src/providers.ts` 中，普通 `native: true` 模型不向 `llm-pi-ai` 输出 `reasoningEfforts` 或 `compat` 覆写（仅 `openai-codex` 目录外补丁模型与显式 `extra_request_body` 例外），让 DSH 原样继承内置目录的 `thinkingLevelMap` 与 `compat`。

- **理由**：`ctx.llm.discoverModels('llm-pi-ai', { provider })` 不返回推理档位，而 `ctx.llm.resolveModelInfo` 是 `@deepseek-ai/dsh-llm` 公开 API；在 `configuration.apply` 中消费其返回值校验 `next.reasoningEffort`，保证即便是存量未缓存 `reasoning` 的内置模型，在收到非法档位时也能按 canonical spec 明确拒绝、不静默替换。
- **两条生效路径与枚举来源**：
  1. **新保存/登录的内置服务商**：`model.setup.test` 验证通过后，在同一上下文中对每个已验证模型调用 `ctx.llm.resolveModelInfo(provider, modelId)`，在返回值中附带 `resolved_models: [{ id, reasoning?: { default?, levels } }]`；`apps/node/src/model-setup.ts` 将解析结果写入该 `native: true` 模型的 `reasoning` 字段作为本地能力缓存（不支持推理的模型不写 `reasoning`）。
  2. **存量未缓存 `reasoning` 的内置服务商**：`packages/dsh-integration/src/index.ts` 的 `preview(..., catalogOnly = true)`（同时支撑 `configuration.catalog` 与 `configuration.inspect`，共用 `runtime-control-rpc.ts` 的 `catalog` schema）遍历 `modelSetup.inspectionProviders` 中全部 `(provider, model.id)`，逐个 `try/catch` 调用 `ctx.llm.resolveModelInfo(provider, model.id)` 构造可选 `model_reasoning` 映射（空配置或单模型解析失败安全降级跳过，不影响目录返回）。`apps/node/src/capabilities.ts` 在模型未显式声明 `reasoning` / `reasoning_efforts` 时统一回退该映射（同时用于 `models[].reasoning` 与 `/effort` 命令）。
- **拒绝备选**：在 `dsh-integration` 中 private import `@earendil-works/pi-ai` 内部目录（违反架构红线）。

### 3. 上游可用模型发现（`discover`）复用实时 DSH runtime，并实施同源凭据复用门禁

**结论**：在 `node.setup.request` 增加只读 `action: 'discover'`（响应仍返回完整 `SetupStatus` 并附带 `discovered_models`），经 `apps/im-server/src/onboarding.ts` 校验转发到 `apps/node/src/model-setup.ts`，由节点校验 URL/协议后调用实时 DSH runtime 的新 RPC `model.setup.discover`（委托 `ctx.llm.discoverModels('llm-pi-ai', { baseURL, api, apiKey }, signal)`）；编辑既有服务且 `api_key` 留空时，**仅当本次 `base_url` 与已存服务 `base_url` 具有相同 `origin`（协议 + 主机 + 端口）时**才自动复用本机已存凭据。

- **理由**：
  - `ctx.llm.discoverModels` 是完全无状态的只读 HTTP `GET`，复用实时 DSH runtime 响应迅速且不改变 `ctx.settings` / `ctx.credentials`；
  - 同源门禁可彻底杜绝「编辑既有服务时将地址改为其他域名后点获取模型，导致旧 API Key 泄露给第三方域名」的安全风险——若用户修改了不同源的 `base_url` 且未填新 `api_key`，不得发送旧凭据（Gemini 协议直接返回 `invalid` 提示需填写 API Key；其余协议无密钥探测并在 401 时提示填写新密钥）。
  - 返回完整 `SetupStatus` + `discovered_models` 保证 `im-onboarding-http.ts` 与 iOS `NativeHTTPValidation.js` 单一响应契约不破裂；Web `ModelServicesPanel` 与 iOS `ModelServicesState` 通过独立只读状态调用 `discover`，绝不复用写操作 `mutation`/`submit` 路径，不污染 `tracked` / `operation` / `queryData` 或冲突检测。
- **边界**：施加 20 秒超时保护；执行前校验 `base_url` 为无内嵌凭据/查询串/fragment 的 HTTP/HTTPS 地址、`protocol` 属于 4 种受支持协议。

### 4. 验证与发现失败采用「验证期关闭长退避 + DSH 闭集分类 + `RpcError` 白名单脱敏 `data`」

**结论**：
1. 在 `packages/dsh-integration/src/standalone-model-retry.ts` 中，对 `purpose === 'model-verification'` 禁用长退避重试（`maxRetries: 0`），避免把明确的上游 5xx / 429 / 网络不可达在 75s 验证预算内拖成 `verification_timeout`。
2. 在 `packages/dsh-integration/src/model-setup.ts` 中，`NativeModelSetup.test()` 显式保留当前遍历的 `model` ID 与 `assembly.finish.failure`（不再覆盖为普通 `Model did not return text`），统一交由纯函数 `classifyModelError(error, context)` 按 DSH `0.2.2-rc.5` 真实错误形态分类。
3. 在 `packages/dsh-integration/src/rpc.ts` 中，为 `RpcError` 与 `RpcPeer` 增加受限可选 `data` 编解码（仅白名单序列化标量字段 `{ diagnostic_code, http_status?, failed_model? }`），使 `model.setup.test` 既保持既有失败抛 `RpcError(-32000, 'Model connection verification failed')` 的兼容契约，又将脱敏诊断无损传递到 `apps/node/src/model-probe.ts` 与 `apps/node/src/model-setup.ts`；原始上游 `message`、请求头、响应正文在离开 DSH 前彻底丢弃。

- **严格对齐 DSH `0.2.2-rc.5` 真实错误形态的闭集分类规则**：
  - 内部安全提取 `http_status`（仅整数 100-599）：优先读 `failure.status`（若未来上游填充），否则从 `failure.message` 安全匹配前置状态码 `/^([45]\d\d)\b/` 或 `discoverModels` 句式 `/\banswered ([45]\d\d)\b/i`。
  - 分类优先级（由具体到一般）：
    1. `discovery_unsupported`：仅 `discover`，`error.code === 'DISCOVERY_UNSUPPORTED'`。
    2. `anthropic_base_url_v1`：`protocol === 'anthropic-messages'` 且 `base_url` 末尾匹配 `/\/v1\/?$/i`，且命中以下之一：`http_status === 404 || http_status === 405`，或 `did not answer with JSON`，或非 JSON HTML 响应的 `401`（如 nginx Basic Auth `<html` / `nginx` 页面）。
    3. `model_not_found`：`http_status` 为 `400` 或 `404`（或 `INVALID_REQUEST` / `PI_AI_ERROR`）且 `message` 明确命中模型不存在/不支持/无权限语义（如 `model_not_found`、`not_found_error` 含 `model`、`does not exist` 含 `model`、`unknown model`、`unsupported model`、`invalid model`），携带当前 `failed_model`。
    4. `auth_failed`：`code` 为 `AUTH` / `MISSING_CREDENTIAL` / `INVALID_CREDENTIAL`，或 `http_status` 为 `401` / `403`。
    5. `endpoint_not_found`：`http_status` 为 `404` / `405`，或 `discover` 返回 `did not answer with JSON`。
    6. `quota_or_rate_limited`：`code` 为 `QUOTA` / `ACCOUNT_QUOTA` / `RATE_LIMIT`，或 `http_status === 429`。
    7. `invalid_request`：`code === 'INVALID_REQUEST'`，或 `http_status` 为 `400` / `422`。
    8. `upstream_server_error`：`code === 'SERVER'`，或 `http_status >= 500`。
    9. `verification_timeout`：`code === 'TIMEOUT'` 或验证阶段超时。
    10. `network_unreachable`：`code === 'TRANSPORT'`，或 `discover` 报错 `could not reach`，或 DNS/连接拒绝/TLS 错误。
    11. `empty_response`：`code === 'EMPTY_RESPONSE'` 或流正常结束但未产出有效文本。
    12. `connection_failed`：兜底未知错误。
- **前端防错叠加**：Web 与 iOS 自定义表单选择 `Anthropic Messages` 且 `base_url` 末尾为 `/v1` 或 `/v1/` 时，输入框下方实时展示非阻塞提示。

### 5. Gemini API 协议在新建与编辑均强制要求密钥并执行四档固定推理规则

**结论**：对齐 DSH `protocol-rules.ts` 与 `dsh-llm-pi-ai` 约束，将 `google-generative-ai` 加入 `ModelProtocol` 后在前后端双向落实两条规则（后端为权威防线）：
1. **新建与编辑均强制要求有效密钥**：当 `protocol === 'google-generative-ai'` 时，无论是新建还是编辑既有服务（包括将原本本机免密服务切换为 Gemini 协议），均必须满足 `Boolean(input.api_key?.trim() || previous?.credential_stored || previous?.api_key)`；且 `apps/node/src/model-setup.ts` 与 `apps/node/src/providers.ts` **绝不为 `google-generative-ai` 注入 `'nano-local-proxy'` 占位密钥**。
2. **固定四档推理**：当 `protocol === 'google-generative-ai'` 时，开启推理等级仅允许 `minimal`、`low`、`medium`、`high` 四个档位，且每档的 API 参数值锁定为与档位名相同（无 `off`，不允许自定义参数值）。切协议时若草稿中已有不符合 Gemini 规则的推理档位，界面给出明确行内错误阻止提交，不静默删改用户输入。

## 接口与数据流

### 1. 共享契约与 IM 服务端增量

- **`packages/product-contracts/src/node-rpc.ts` & `im-onboarding-http.ts`**：
  - `modelProtocol`：`z.enum(['openai-completions', 'anthropic-messages', 'openai-responses', 'google-generative-ai'])`。
  - `reasoningEffortLevel`：`z.enum(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])`。
  - `reasoningEfforts`：`z.record(reasoningEffortLevel, z.union([z.string().min(1), z.null()]))`。
  - `model` 扩展可选 `reasoning_efforts: reasoningEfforts.optional()`。
  - `setupInput` 新增分支：`setupFields.extend({ action: z.literal('discover'), protocol: modelProtocol, base_url: id })`（`provider`、`api_key` 可选）。
  - `setup` 返回扩展：
    - `services[].models[]` 含可选 `reasoning_efforts`；
    - 顶层新增可选 `discovered_models: z.array(z.object({ id, name: text.optional(), context_window: z.int().positive().optional(), max_tokens: z.int().positive().optional(), input: z.array(z.enum(['text', 'image'])).optional() })).optional()`；
    - `publicError` 新增可选 `http_status: z.int().min(100).max(599).optional()`、`failed_model: text.optional()`。
  - 执行 `scripts/generate-client-contracts.ts` 同步更新 `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`。
- **`apps/im-server/src/onboarding.ts`**：
  - 放开 `action` 白名单加入 `'discover'`；
  - 在 `models` 校验中允许并校验 `reasoning_efforts`（对象字典、合法档位键、值为非空字符串或 `null`）；
  - 在 `setupStatus()` 中透传 `services[].models[].reasoning_efforts`、`discovered_models` 以及 `error` / `operation.error` 的 `http_status` 与 `failed_model`；
  - `action: 'discover'` 不触发 `catalogs.invalidateNode` 或创建能力预热。
- **`packages/product-contracts/src/runtime-control-rpc.ts`**：
  - `modelControl` 新增 `'model.setup.discover'`：输入 `{ base_url: id, protocol: modelProtocol, api_key?: text }`，输出 `{ models: discoveredModel[] }`；
  - `'model.setup.test'` 输出扩展为 `{ cancelled?: bool, resolved_models?: { id: id, reasoning?: { default?: text, levels: strings } }[] }`；
  - 共享 `catalog` schema（同时被 `configuration.catalog` 与 `configuration.inspect` 使用）扩展可选 `model_reasoning: z.record(text, z.object({ default: text.optional(), levels: strings })).optional()`。
- **`packages/dsh-integration/src/rpc.ts`**：
  - `RpcError` 新增可选 `readonly data?: { diagnostic_code: string; http_status?: number; failed_model?: string }`；`RpcPeer` 仅白名单编解码上述 3 个标量字段，拒绝序列化任何其他任意对象字段。

### 2. 主流程时序图（自定义 API 获取模型 + 配置推理等级 + 验证保存）

```mermaid
sequenceDiagram
  actor User as 用户 (Web / Desktop / iOS)
  participant IM as IM Server (onboarding.ts)
  participant Node as Node (ModelSetup)
  participant LiveDSH as 实时 DSH Runtime
  participant Probe as 隔离 Verifier 子进程
  participant Up as 上游模型服务

  User->>IM: action="discover" (独立只读状态, 不触碰 write mutation)
  IM->>Node: node.setup.request (discover)
  opt 编辑已有服务 && api_key 留空 && base_url 同源
    Node->>LiveDSH: model.setup.credential (provider)
  end
  Node->>LiveDSH: model.setup.discover (base_url, protocol, api_key?)
  LiveDSH->>Up: GET /models (20s 超时)
  Up-->>LiveDSH: 模型列表 或 错误
  LiveDSH-->>Node: models[] 或 RpcError(白名单脱敏 data)
  Node-->>IM: 完整 SetupStatus + discovered_models[] / error
  IM-->>User: 打开候选弹层/Sheet（保留不在候选中的已有手填模型）

  User->>IM: action="save" (含 reasoning_efforts 与 protocol)
  IM->>Node: node.setup.request (save)
  Node->>Node: 校验 URL / Gemini 强制密钥(新建与编辑) / reasoning_efforts
  Node->>Probe: 启动隔离 verifier -> model.setup.test (0 次长退避重试)
  Probe->>Up: 流式测试每个模型
  alt 验证失败
    Up-->>Probe: LlmFailure (401/404/Anthropic HTML/400/429/5xx/网络/超时)
    Probe->>Probe: classifyModelError (按 DSH 真实码表与状态提取, 丢弃原文)
    Probe-->>Node: RpcError(data: { diagnostic_code, http_status?, failed_model? })
    Node-->>IM: operation.state="failed" + 脱敏 error
    IM-->>User: 展示脱敏可行动诊断，保留草稿与原连接
  else 验证通过
    Probe->>Probe: ctx.llm.resolveModelInfo() 解析模型推理能力
    Probe-->>Node: { resolved_models }
    Node->>Node: 持久写入 config.yaml + stage 到实时 DSH
    Node-->>IM: operation.state="succeeded"
    IM-->>User: 保存成功，助手配置与 /effort 立即可用
  end
```

### 3. 前端与 iOS 交互设计（增量沿用现有卡片与 DSH 交互）

沿用现有 Web `model-service-editor.tsx`（及 `models.css`）与 iOS `ModelServicesView.swift` 的卡片结构，直接适配 DSH `0.2.2` 交互并明确全部边界：

- **`firstRun`（首次接入单模型向导）与日常「模型服务」分工**：
  - `firstRun === true` 保留既有简洁单模型接入形态（不展开多模型列表工具条、不展开「模型能力」折叠区，延续页面提示「先接通一个模型即可，更多模型和详细配置可在模型服务中调整」），同时同步获得：**4 种协议（含 `Gemini API`）**、**按协议动态切换的 API 地址 placeholder**、**Anthropic 末尾 `/v1` 非阻塞提醒**、**Gemini 必填密钥提示**、**内置模型推理能力自动继承**以及**脱敏验证失败诊断**。
  - 日常「模型服务」（`!firstRun`，Web/Desktop 与 iOS）提供完整能力：除上述全部能力外，还包括**「获取可用模型」搜索勾选弹层/Sheet** 与 **逐模型「推理等级」编辑**。
- **API 地址与协议区（仅自定义 API）**：
  - 协议选择器含 4 项：`OpenAI Chat Completions`、`OpenAI Responses`、`Anthropic Messages`、`Gemini API`。
  - 地址 placeholder 随协议动态切换：
    - `openai-completions` / `openai-responses`：`https://api.example.com/v1`
    - `anthropic-messages`：`https://api.example.com`
    - `google-generative-ai`：`https://api.example.com/v1beta`
  - 当协议为 `anthropic-messages` 且当前地址（trim 后）以 `/v1` 或 `/v1/` 结尾时，在地址输入框下方显示非阻塞提示：`Anthropic Messages 协议会自动拼接 /v1/messages，通常不需要在地址末尾填写 /v1。`
  - 当协议为 `google-generative-ai` 时，API Key 说明明确提示该协议必须提供 API Key（不再写「免密服务可留空」）。
- **获取可用模型（自定义 API，日常「模型服务」模型标题行次级按钮）**：
  - 点击「获取可用模型」通过独立只读状态触发 `discover`；加载中仅禁用获取按钮并显示「正在获取…」。
  - 地址为空或格式非法时，直接在表单内提示「请先填写有效的 API 地址」；上游失败或返回空列表时，在模型区顶部展示清晰提示，保留已有草稿且可随时手动编辑。
  - 拉取成功后打开候选选择弹层（Web 使用带 `Escape` 与关闭/取消按钮的模态弹层，iOS 使用 `.sheet`）：含搜索框、针对**当前筛选可见项**的「全选 / 取消全选」、模型勾选列表（显示 ID 与可选显示名）、确定「更新列表」按钮。
  - **合并策略（防止误删手填模型）**：点击「更新列表」时：
    - 草稿中**不在本次上游候选列表内**的已有手填模型**原样保留**（不会静默删除）；
    - 对于本次上游候选列表中的模型：已勾选且草稿已存在的保留用户已编辑字段（显示名、容量、图片输入、推理等级）；已勾选且新加入的带入上游 `name / context_window / max_tokens / input`（缺省 `input: ['text']`）；在候选列表中被取消勾选的移除；若最终结果为空行则保留禁用「更新列表」并提示至少保留一个模型。
- **逐模型「推理等级」编辑（自定义 API，每行「模型能力」展开区内紧接「支持图片输入」下方）**：
  - 提供「推理等级」开关；开启后若未配置档位：非 Gemini 预填 `off: null, low: 'low', medium: 'medium', high: 'high'`；Gemini 预填 `minimal: 'minimal', low: 'low', medium: 'medium', high: 'high'`。
  - 开启时展示「档位」+「API 参数值」+「删除」行列表与「＋ 添加档位」按钮：
    - 档位下拉仅列出当前协议允许且尚未使用的档位（非 Gemini：`off / minimal / low / medium / high / xhigh / max`；Gemini：`minimal / low / medium / high`）；
    - `off` 行参数值置灰显示占位「关闭思考」；Gemini 协议下参数值置灰固定为档位名；其余允许输入自定义参数值；
    - 行内即时校验：无非 `off` 档位、非 `off` 参数值为空、或切到 Gemini 后残留不合规档位/参数值时，行下展示明确错误并阻止保存。
  - 内置服务商模型不显示自定义「推理等级」编辑器（自动继承内置目录能力）。
- **窄屏与 iOS 细节**：
  - Web `models.css` 在 `@media (max-width: 480px)` 下：模型标题行允许换行以容纳「获取可用模型」与「＋ 添加模型」两个按钮；推理等级每行改为紧凑两行网格（第一行：档位选择 + 删除按钮；第二行：通栏 API 参数值输入），避免小屏挤压截断。
  - iOS 抽取统一 `reasoningLevelLabel(_:)` 供 `AgentConfigView.swift`、`AgentsView.swift`、`AgentWorkerPolicyView.swift` 复用（含 `off` / `none` / `minimal` / `low` / `medium` / `high` / `xhigh` / `max`）；`ModelServiceModels.swift` 新增 `Action.discover` 及独立只读发现状态；`ModelServicesView.swift` 的 `modelServiceError` 补全既有 `verifier_*` / `verification_timeout` 与全部新诊断码映射。

## 五端对齐矩阵

| 平台 | 处置方式 | 变更内容与验证投影 |
|---|---|---|
| `Web` | `shared` | `src/IM/frontend/src/features/settings/models/`（`model-service-editor.tsx`、`model-services-panel.tsx`、`models.css`）与 `model-reasoning-field.tsx`、`i18n/{zh,en}.json` 完整实现 4 协议、协议感知 placeholder 与 Anthropic `/v1` 提示、获取可用模型弹层、逐模型推理等级编辑器、细化错误诊断及 `off`/`minimal` 标签；由 Vitest 单测 + 真实隔离栈 Web 浏览器旅程与体验审查验收 |
| `Desktop (macOS)` | `shared` | 复用 `src/IM/frontend` 主窗口 WebView 与 `apps/node` 逻辑，无 macOS 原生宿主专有变更；随 Web 与 Node 构建及测试共享验证 |
| `Desktop (Windows)` | `shared` | 复用 `src/IM/frontend` 主窗口 WebView 与 `apps/node` 逻辑，无 Windows 原生宿主专有变更；随 Web 与 Node 构建及测试共享验证 |
| `iOS` | `native-sync` | 同步更新 `src/IM/ios/NanoIM/Features/Me/ModelServiceModels.swift`、`ModelServicesView.swift`，以及 `AgentConfigView.swift` / `AgentsView.swift` / `AgentWorkerPolicyView.swift` 推理档位标签与 `NativeHTTPValidation.js`；覆盖 Gemini 协议、协议感知 placeholder 与 Anthropic `/v1` 提醒、获取可用模型 Sheet、逐模型推理等级编辑、全量错误码诊断；由 Xcode 编译、`ModelServiceContractsTests.swift` 与 `native-http-projections` 验收 |
| `Node (macOS / Windows / Linux)` | `shared` | `apps/node/src/`、`packages/dsh-integration/src/`、`packages/product-contracts/src/` 实现契约扩展、同源门禁 `discover`、统一推理能力解析与持久化、内置模型 `resolveModelInfo` 继承与 `configuration.apply` 校验、`RpcError` 白名单脱敏 `data` 与验证/发现错误分类；由 Vitest 单元测试 + 本地隔离 Mock 端到端验证 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| `code-review` | 1. 跨包契约、DSH 集成、Node、IM、Web 与 iOS 实现是否完整覆盖 `spec.md` 所有 Requirement/Scenario 且符合 `design.md`？<br>2. 是否严守架构红线（仅 DSH 公开 exports、无 private import）、凭据与同源安全（诊断绝不回显密钥/正文、`discover` 同源门禁、Gemini 新建/编辑均强制密钥）与既有配置兼容（手写 `reasoning`/`fixed` 不丢失、内置模型不覆写原生 `thinkingLevelMap`）？<br>3. `onboarding.ts`、`worker-models.ts`、`configuration.apply`、`NativeHTTPValidation.js` 与 delta-spec 是否逐条闭合？ | `change-code-review`（M1 实施后） | 阅读完整 diff、定向运行 `product-contracts` / `dsh-integration` / `node` / `im-server` / `frontend` 单元测试、`test_runtime_dependency_contract.py`、`native-http-projections`、iOS `ModelServiceContractsTests` / 编译检查、`docs-check`（区分仓库基线无关研究文档断链）与 `check_platform_parity.py` |
| `web-experience-and-journey` | 1. 用户在真实 Web 入口能否顺畅完成自定义 API 协议切换（含 Anthropic `/v1` 防错、Gemini 接入）、一键「获取可用模型」搜索勾选与手填保留/失败回退、逐模型配置推理等级并在助手设置页与 `/effort` 中生效，以及首次接入简洁体验？<br>2. 内置服务商模型保存后是否自动开放推理强度选择，且验证失败（401/404/Anthropic `/v1` HTML/model-not-found/429/5xx/网络/超时）是否展示脱敏且可行动诊断并保留草稿与原连接？<br>3. 模型能力折叠区、推理等级表格与获取模型弹层在桌面与 ≤480px 窄屏宽度下是否信息清晰、不拥挤、操作顺手？ | `product-journey-review` + `frontend-experience-review`（M1 实施后，合入同一编组共用隔离运行现场） | 在隔离 worktree 栈（IM + Node + 本地可控 HTTP Mock 上游覆盖 OpenAI/Anthropic/Gemini `/models` 与对话成功及各类错误路由）中通过真实浏览器完成旅程与桌面/窄屏视觉体验走查；按 `docs/development/frontend-experience.md`，本轮 iOS 端通过代码审查、Xcode 编译、`ModelServiceContractsTests` 与 `NativeHTTPValidation` 契约投影验证而不启动模拟器，最终 `review.md` 对 iOS 仅记录构建与契约验证，不宣称模拟器真机体验 pass |

## 契约层增量 (delta-spec)

- `gateway` (`docs/specs/gateway/agent-capabilities.md`)：增量文件 [specs/gateway/agent-capabilities.md](specs/gateway/agent-capabilities.md)（修改 `模型服务修改经验证后持久生效` 与 `每模型推理能力由 Gateway 配置声明并安全上报`，纳入 Gemini 协议、自定义 `reasoning_efforts` 持久化与校验、内置目录模型自动继承与保存校验、同源保护的只读 `/models` 发现及脱敏诊断）。
- `im` (`docs/specs/im/agents-nodes.md`)：增量文件 [specs/im/agents-nodes.md](specs/im/agents-nodes.md)（修改 `页面完成模型连接` 与 `API 接入与日常模型服务管理共用电脑上下文`，纳入按协议地址引导与 Anthropic `/v1` 提醒、Gemini 协议、获取可用模型、逐模型推理等级编辑、内置模型推理继承与脱敏失败诊断）。
- `im` (`docs/specs/im/ios-client.md`)：增量文件 [specs/im/ios-client.md](specs/im/ios-client.md)（修改 `原生日常页面优先呈现任务内容与下一步`，更新 `创建与模型服务` Scenario 并完整保留其余 4 个仍适用的 Scenario）。

## 风险与回退

- **风险 1：部分自定义中转站返回非标准错误文本导致误分类**。
  - 缓解：分类器优先依据 DSH 真实 `LlmFailure.code` 与安全提取的 HTTP 状态码判定，仅在 400/404 细分「Anthropic `/v1` 路径错误」与「模型不存在」时使用保守模式匹配；无法明确归类时安全回退到 `connection_failed`（带可选 `http_status`），绝不透传原始正文。
- **风险 2：编辑已有手写 `config.yaml` 服务时误破坏 `reasoning: { default, levels }` 或 `reasoning: fixed`**。
  - 缓解：在 `apps/node/src/model-setup.ts` 显式区分「未改动的投影」与「用户主动修改/关闭」，并补充针对手写 `config.yaml` 往返编辑的回归单测。
- **风险 3：前端与 iOS 共享契约漂移导致 `NativeHTTPValidation.js` 校验失败**。
  - 缓解：M1 退出标准强制运行 `scripts/generate-client-contracts.ts` 并执行 `native-http-projections` 与 iOS `ModelServiceContractsTests`。
- **回退方案**：所有新增字段（`reasoning_efforts`、`discovered_models`、`http_status`、`failed_model`、`model_reasoning`）均为向后兼容可选字段；回滚本 unit 代码后，存量 `config.yaml` 中普通字段仍可读取，不破坏节点启动。

## 一次性部署迁移

无。所有配置与契约扩展均为向后兼容增量：存量 `config.yaml` 的手写 `reasoning` 字段保持有效，存量未写 `reasoning` 的内置服务商模型通过运行时目录解析自动获得推理能力，无需数据或配置迁移。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 E2E 栈（IM + Node + DSH） | `./scripts/e2e-down.sh --runtime <isolated-runtime>` | `./scripts/e2e-up.sh --runtime <isolated-runtime>`（需先完成 `pnpm build` 与 `npm --prefix src/IM/frontend run build`） | `curl -fsS http://127.0.0.1:<im-port>/health` 且节点在线（`GET /im/v1/nodes` 状态 `online`） |
| 本地可控上游 Mock HTTP 服务（验收夹具） | 停止对应测试脚本进程（`Ctrl-C` / `kill`） | 由 M1 验证脚本在本地回环随机端口启动，分别提供 OpenAI / Anthropic / Gemini `/models` 与对话接口，以及 401/404/Anthropic `/v1` HTML/model-not-found/429/500/timeout 故障路由 | `curl -fsS http://127.0.0.1:<mock-port>/health` |

**Review 驱动方式**：
- `code-review`：在目标 worktree 直接审查 diff、运行单元/契约测试（`pnpm test` 相关包、`.venv/bin/python -m pytest tests/contract/test_runtime_dependency_contract.py`、`npm --prefix src/IM/frontend test`、`./scripts/docs-check`（注：当前 `develop` 基线存在 5 条位于 `docs/README.md` 与 `docs/research/studies/` 的无关既有断链，核验本 unit 自身零错误）、`python3 scripts/check_platform_parity.py`）与 iOS Swift 契约/编译测试。
- `web-experience-and-journey`：基于上面隔离 E2E 栈 + 本地 Mock 上游，在真实浏览器打开隔离 IM Web 页面执行完整模型服务设置、首次接入、获取模型、推理等级编辑、助手配置 & `/effort` 验证、失败诊断验证以及桌面与 ≤480px 窄屏视觉走查。

**验收前置**：无外部收费 API Key 强制前置（本地回环 Mock 上游即可完整复现全部 4 种协议、`/models` 发现、推理请求载荷验证及各类 HTTP/网络/Anthropic `/v1` 失败诊断）；iOS 编译与单测依赖本机 Xcode 环境。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| `M1` | 模型服务设置全面对齐 DSH 0.2.2 与脱敏验证诊断 | 无 | `G1` | `packages/product-contracts/src/{node-rpc,im-onboarding-http,runtime-control-rpc}.ts`、`packages/dsh-integration/src/{rpc,model-setup,standalone-model-retry,index}.ts`、`apps/node/src/{model-types,model-setup,model-probe,providers,capabilities,configuration,capability-requests,worker-models}.ts`、`apps/im-server/src/onboarding.ts`、`src/IM/frontend/src/features/settings/{models/*,agents/model-reasoning-field.tsx}`、`src/IM/frontend/src/i18n/{zh,en}.json`、`src/IM/ios/NanoIM/Features/{Me/ModelService*,Agents/AgentConfigView.swift,Agents/AgentsView.swift,Agents/AgentWorkerPolicyView.swift}`、`src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js` 及对应测试 | **[reviewer]** 1. 自定义 API（含首次接入与日常管理）切换 OpenAI / Anthropic Messages / Gemini API 时地址示例准确切换，Anthropic 末尾填 `/v1` 出现明确非阻塞提醒，Gemini 新建与编辑均强制要求密钥并可完成接入与对话。<br>2. 日常「模型服务」点击「获取可用模型」能拉取并按关键词搜索勾选上游模型更新列表，保留不在候选中的已有手填模型与已编辑配置；地址缺失、上游失败或空列表时展示清晰反馈且不阻塞手动编辑。<br>3. 自定义 API 每个模型可在「模型能力」开关并增删推理等级与 API 参数值（Gemini 锁定四档固定值），无效配置被拦截，保存后在助手配置页、Worker 策略与 `/effort` 中生效，重开编辑保留且不破坏已有手写配置。<br>4. 内置服务商支持推理的模型保存后（及存量未缓存配置）自动可在助手配置页与 `/effort` 选择推理强度，不支持或固定推理的模型如实展示且非法档位被拒收。<br>5. 鉴权失败、路径 404/405、Anthropic `/v1` 误填（含 HTML 401）、模型不存在、限流/额度、上游 5xx、网络不可达、空响应与超时均展示对应脱敏诊断且绝不回显密钥，失败/取消后草稿和原可用连接保持完整。<br>6. 桌面与 ≤480px 窄屏下 Web 表单与弹层可读、无遮挡拥挤；iOS 原生端具备对等协议、地址提示、获取模型、推理等级编辑、档位标签与全量错误码诊断。<br>**[worker]** 1. 补齐并全绿运行：`product-contracts`、`dsh-integration`（含 `RpcError` 白名单 `data`、验证 0 长退避、`classifyModelError` 对齐 DSH 真实码表与脱敏测试、`discover`、`resolveModelInfo` 推理继承与 `configuration.apply` 校验）、`apps/node`（含手写 `reasoning`/`fixed` 往返保留、`discover` 同源门禁、Gemini 新建/编辑强制密钥、Anthropic `forceAdaptiveThinking` 隔离、`worker-models` 与 `/effort` 合流）、`apps/im-server`（`onboarding.ts` 白名单与 `setupStatus` 投影）、`src/IM/frontend` 组件与状态测试。<br>2. 重新生成 `NativeHTTPValidation.js`，通过 `native-http-projections`、iOS `ModelServiceContractsTests` 与 Xcode 构建检查。<br>3. 通过 `pnpm build`、`pnpm typecheck`、`.venv/bin/python -m pytest tests/contract/test_runtime_dependency_contract.py`、`./scripts/docs-check`（核验本 unit 零错误）与 `python3 scripts/check_platform_parity.py`。<br>4. 提供隔离环境真实 Web 端到端运行证据（含 Mock 上游覆盖成功与失败诊断、桌面与 ≤480px 窄屏截图）供独立审查复用。 |
