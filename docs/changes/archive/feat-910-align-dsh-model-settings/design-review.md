# Design Review: feat-910-align-dsh-model-settings

## Round 1

### Metadata
- **Reviewer**: independent subagent (`change-design-reviewer`, conversation `d0d6ab86-cd32-4596-b1d0-357eac01cc70`)
- **Target**: `docs/changes/feat-910-align-dsh-model-settings/` (`spec.md`, `design.md`, `specs/gateway/agent-capabilities.md`, `specs/im/agents-nodes.md`, `specs/im/ios-client.md`, `M1-align-dsh-model-settings/.gitkeep`)
- **review_mode**: `full`
- **mode_reason**: Round 1 首次独立设计审查，完整核对现状断言、DSH `0.2.2-rc.5` 公开 exports、跨层契约与数据流、安全与校验边界、前端与 iOS 交互设计、delta-spec、五端对齐矩阵及 milestone。
- **started_at**: `2026-12-09T18:30:26+09:00`
- **completed_at**: `2026-12-09T18:38:54+09:00`
- **duration**: `8m28s`

### Verdict
**Issues Found** — `3 CRITICAL / 3 WARNING`

### Coverage 与证据
本次 full 审查直接核对本仓真实装配入口与已锁定依赖源码（非仅核对行号或测试替身）：
- **架构红线与 DSH `0.2.2-rc.5` 公开接口**：核对 `AGENTS.md`、`SPEC.md`、`tests/contract/test_runtime_dependency_contract.py`、`packages/dsh-integration/package.json`，以及实装的 `@deepseek-ai/dsh-llm`（`lib/types/index.d.ts`、`types.d.ts`、`error.d.ts`）与 `@deepseek-ai/dsh-llm-pi-ai`（`lib/types/index.d.ts`、`config.d.ts`、`provider.d.ts`、`lib/index.js`）及底层 `@earendil-works/pi-ai`（`dist/api/anthropic-messages.js`、`google-generative-ai.js`）。
  - 架构职责与依赖方向判断：整体沿现有 `Client → IM Server → Node → DSH` 边界推进，复用 DSH 公开 `ctx.llm.discoverModels`、`ctx.llm.resolveModelInfo` 与 `dsh-llm-pi-ai` 原生四协议和 `reasoningEfforts` 语义，不引入第二套 Agent Loop 或 private import，架构方向成立；且无一次性部署迁移需求、无 Agent Context / Skill 变更（已核对 `packages/personal-assistant/assets/skills/nanoassistant-docs/`）。
  - 但实际源码核对暴露出 3 处阻塞性接口/数据流断链（`R1-C1`～`R1-C3`）及 3 处安全/体验/契约缺陷（`R1-W1`～`R1-W3`），详见下方 Issues。
- **跨包契约与实际运行入口**：核对 `packages/product-contracts/src/{node-rpc,im-onboarding-http,runtime-control-rpc,runtime-rpc,native-http-validation}.ts`、`scripts/generate-client-contracts.ts`、`packages/dsh-integration/src/{model-setup,rpc,index,client,model-probe-runtime,configuration-inspector,model-policy,standalone-model-retry}.ts`、`apps/node/src/{main,model-types,model-setup,model-probe,providers,capabilities,configuration,capability-requests,worker-models,runtime-partitions}.ts`、`apps/im-server/src/{onboarding,agent-creation}.ts`。
- **Web / Desktop / iOS 前端与原型边界**：核对 `src/IM/frontend/src/features/settings/models/{model-service-editor.tsx,model-services-panel.tsx,models.css}`、`src/IM/frontend/src/features/onboarding/onboarding-page.tsx`、`src/IM/frontend/src/features/settings/agents/model-reasoning-field.tsx`、`src/IM/ios/NanoIM/Features/Me/{ModelServiceModels.swift,ModelServicesView.swift}`、`src/IM/ios/NanoIM/Features/Agents/{AgentConfigView.swift,AgentsView.swift,AgentWorkerPolicyView.swift,PersonalAssistantSetup.swift}`、`src/IM/ios/Tests/ModelServiceContractsTests.swift`。按 `frontend-experience-review` 原型边界判断：本 unit 在既有卡片中增量对齐 DSH 既有交互，不因无 `prototype.html` 阻断，但 `firstRun` 边界、候选合并误删风险与窄屏/弹层细节须在设计中收口（`R1-W2`）。
- **Delta-spec、五端对齐矩阵与审查安排**：逐条对照 canonical specs（`docs/specs/gateway/agent-capabilities.md`、`docs/specs/im/agents-nodes.md`、`docs/specs/im/ios-client.md`），并执行 `parse_platform_parity_matrix`（`design.md` 五端对齐矩阵语法通过，`0` 项错误）与 `./scripts/docs-check`（本 unit 无断链，仓库基线存在 5 条既有无关研究文档断链）。发现 `specs/im/ios-client.md` 漏留 canonical Requirement 中 4 个仍适用的 Scenario（`R1-W3`）。

### 历史问题闭环
无（Round 1 首审）。

### Issues

#### R1-C1 [CRITICAL] `packages/dsh-integration` 错误分类方案与 DSH `0.2.2-rc.5` 真实错误形态不匹配，且 `RpcError` 传输层不支持 `data`
- **位置**：`design.md` §关键决策 3 & 4（L130-156）、§接口与数据流 1 & 2（L181, L215）、§Milestones（L310）
- **证据**：
  1. **`RpcError` 与 `RpcPeer` 不携带 `data`**：`design.md` L181 与时序图 L215 依赖 `RpcError.data` 跨 stdio 传递 `{ diagnostic_code, http_status?, failed_model? }`。实查 `packages/dsh-integration/src/rpc.ts:15-17, 181-186, 205-208`：`RpcError` 构造器仅有 `(readonly code: number, message: string)`，服务端回包仅写 `{ code, message }`，客户端解码仅 `new RpcError(failure.code, failure.message)`；且 `rpc.ts` 未出现在 `design.md` 现状分析或 M1 范围中。
  2. **`NativeModelSetup.test()` 当前丢弃了真实 `LlmFailure`**：`ctx.llm.stream()` 的上游错误以终态 chunk `{ kind: 'error', failure: LlmFailure }` 返回而非直接抛异常；`packages/dsh-integration/src/model-setup.ts:158` 直接把 `assembly.finish.kind === 'error'` 折叠成普通 `throw new Error('Model did not return text')`，既丢弃 `assembly.finish.failure`，也未保留当前迭代失败的 `model` ID。
  3. **DSH `0.2.2-rc.5` 的真实 `LlmFailure` / `LlmError` 字段与决策 4 假设不符**：
     - `@deepseek-ai/dsh-llm/lib/types/error.d.ts:14-94` 中额度耗尽码是 `QUOTA` / `ACCOUNT_QUOTA`，**不存在** `design.md` L147 写的 `QUOTA_EXCEEDED`。
     - `@deepseek-ai/dsh-llm-pi-ai/lib/index.js` 的 `mapStopReason` / `classifyPiAiError` **从未填充 `failure.status`**，且将 HTTP 404 / 405 统一归入 `code: "PI_AI_ERROR"`，状态码仅存在于 `failure.message` 文本中（如前置 `404 ...` / `405 ...`）。
     - `@deepseek-ai/dsh-llm-pi-ai/lib/index.js` 的 `discoverModels()` 对所有 HTTP 非 2xx、网络不可达、非 JSON 响应均抛 `LlmError(..., "DISCOVERY_FAILED")` 且**不设 `status`**（仅在 `message` 写入 `${url} answered ${response.status}...` / `could not reach ${url}` / `${url} did not answer with JSON`）。
  4. **验证期重试退避会掩盖上游错误**：`NativeModelSetup.test()` 调用 `withStandaloneRetry({ timeoutMs: 45_000 })`（`packages/dsh-integration/src/standalone-model-retry.ts:34, 107`），会对 `SERVER`(5xx)、`RATE_LIMIT`(429)、`TRANSPORT`、`TIMEOUT`、`EMPTY_RESPONSE` 按 provider 默认策略执行最多 5 次指数退避重试；在 `apps/node/src/model-probe.ts:39` 单模型 75s `testing` 预算下，真实 500/429/网络不可达极易被长退避拖成 `verification_timeout`，而非返回对应诊断码。
- **未修后果**：跨 stdio 的诊断元数据会被 `rpc.ts` 静默丢弃；404/405、Anthropic `/v1`、模型不存在、额度不足、`discover` 报错及 5xx/网络不可达会大量漏判并退化为笼统的 `connection_failed` 或 `verification_timeout`，无法兑现 `spec.md` 场景 4。
- **建议修订**：
  - 明确跨 stdio 传递结构化诊断的真实落点：要么将 `packages/dsh-integration/src/rpc.ts` 纳入设计与 M1 范围，为 `RpcError` 与 `RpcPeer` 增加白名单脱敏 `data` 编解码；要么改为 `model.setup.test` / `model.setup.discover` 在正常返回体中携带结构化 `error` 字段并同步声明于 `runtime-control-rpc.ts`。
  - 明确 `NativeModelSetup.test()` 捕获 `assembly.finish.failure` 与当前失败的 `model` ID，并为 `purpose: 'model-verification'` 收窄或关闭对可重试失败的长退避重试（例如最多 0 或 1 次短重试），避免把明确上游故障拖成超时。
  - 更新 `classifyModelError` 规则，严格对齐 DSH `0.2.2-rc.5` 真实错误码（`QUOTA` / `ACCOUNT_QUOTA` / `PI_AI_ERROR` / `DISCOVERY_FAILED` 等），明确从 `failure.status` 及内部安全解析 `failure.message`（如前置 HTTP 状态码、`answered <status>`、`could not reach`、`did not answer with JSON`）提取状态与分类，并在离开 DSH 前彻底丢弃原始 `message`。

#### R1-C2 [CRITICAL] `apps/node` 推理能力解析、保存期校验与运行下发链路在多模块断链
- **位置**：`design.md` §关键决策 1 & 2（L108-129）、§接口与数据流 1（L182）、§Milestones（L310）
- **证据**：
  1. **`providers.ts` 辅助函数与 Anthropic `compat` 未闭合**：`apps/node/src/providers.ts:6-25, 40-63` 中 `supportedReasoningLevels()`、`defaultReasoning()` 与 `nativeModel()` 仅读 `model.reasoning` 与 `extra_request_body`，未纳入 `model.reasoning_efforts`。且实查 `@earendil-works/pi-ai/dist/api/anthropic-messages.js`：`streamSimple` 仅在 `model.compat?.forceAdaptiveThinking === true` 时才读取 `model.thinkingLevelMap[level]` 并下发 `effort`，否则走 `budget_tokens` 分支并忽略自定义参数值；`design.md` 未明确自定义 `anthropic-messages` 模型携带 `reasoning_efforts` 时必须继续输出 `compat: { forceAdaptiveThinking: true }`（而其他三类协议不得输出该开关，以免被 `dsh-llm-pi-ai` `resolveModelCompat` 拒绝）。
  2. **`configuration.ts` 与 `worker-models.ts` 消费断链**：`apps/node/src/configuration.ts:138-139, 163, 216`（主模型默认档位与合法性校验、备用模型默认档位、DSH worker 推理档位校验）及 `apps/node/src/worker-models.ts:623-624, 651-652`（`registeredDshModelDescriptors` / `buildWorkerRuntimeCatalog`，未列入 M1 范围）均只依赖 `providers.ts` 的 `supportedReasoningLevels` / `defaultReasoning` 或直接读 `selected.reasoning`；此外 `configuration.ts:139` 仅检查 `typeof selected.reasoning === 'object'`，未涵盖 `reasoning_efforts` 档位校验与 `reasoning === 'fixed'` 拒收非空 `reasoning_effort`。
  3. **存量内置模型动态兜底在保存校验侧断链，且 `/effort` 命令漏合流**：决策 2 路径 2 仅让 `apps/node/src/capabilities.ts` 回退读取 `configuration.inspect` 的 `model_reasoning`，但：
     - `apps/node/src/capabilities.ts:49-53, 124-131` 生成 `/effort` 命令描述的 `levels` 也直接硬编码读 `model.reasoning`，需与 `models[].reasoning` 共用同一解析结果；
     - `packages/dsh-integration/src/index.ts:947` 的 `configuration.apply` 仅 `await ctx.llm.resolveModelInfo(next.provider, next.model)` 却丢弃返回值，未校验 `next.reasoningEffort` 是否在 `info.reasoning?.efforts` 中，导致存量未缓存 `reasoning` 的内置模型无法按 canonical spec「配置或已保存档位不再合法时不静默替换」在保存/同步期拦截非法档位。
  4. **`configuration.inspect` / `configuration.catalog` 共享 schema 与枚举来源未说明**：`packages/dsh-integration/src/index.ts:706-756` 的 `preview(..., catalogOnly = true)` 同时支撑 `configuration.catalog`（`hostControl`）与 `configuration.inspect`（`nodeControl`），两者在 `packages/product-contracts/src/runtime-control-rpc.ts:42` 共用同一个 `catalog` schema（目前仅含 `{ tools, skills, workflows }`）；且 `preview` 仅接收单个 Agent 的 `requested` 配置，设计需明确其从 `modelSetup.inspectionProviders` 遍历全部已配置 provider/model 调用 `ctx.llm.resolveModelInfo` 来构造 `model_reasoning`（并处理未配置模型/`candidate` 缺省时的安全降级）。
- **未修后果**：自定义 `reasoning_efforts` 在 Anthropic 下自定义参数值不生效，在主模型校验、备用链、`/effort` 命令与 DSH worker 策略中表现分裂；存量内置模型保存不合法 `reasoning_effort` 时无法被拦截；`configuration.inspect` 新增 `model_reasoning` 会触发 `RpcPeer` schema 校验失败或漏解析其他模型。
- **建议修订**：
  - 在 `apps/node/src/providers.ts` 收口统一的模型推理能力解析 helper（处理 `reasoning_efforts`、`reasoning`、`extra_request_body` 及可选 `model_reasoning` 回退），供 `providers.ts`、`configuration.ts`、`capabilities.ts`（含 `/effort`）和 `worker-models.ts` 共用，并明确自定义 `anthropic-messages` 模型的 `forceAdaptiveThinking` 策略。
  - 在 `packages/dsh-integration/src/index.ts` 的 `configuration.apply` 中利用 `resolveModelInfo` 校验 `next.reasoningEffort` 合法性；并把 `apps/node/src/worker-models.ts` 补入 M1 范围，同步更新 `runtime-control-rpc.ts` 共享 `catalog` schema 及 `inspectionProviders` 遍历方式。

#### R1-C3 [CRITICAL] `apps/im-server/src/onboarding.ts` 与 `im-onboarding-http.ts` 对 `discover` 及新增字段的校验与响应结构未闭合
- **位置**：`design.md` §现状分析（L12-13, L25-26）、§接口与数据流 1（L172-178）、§Milestones（L310）
- **证据**：
  1. **现状判断有误，IM 输入白名单会直接拒收/剥离新字段**：`design.md` L26 称 `onboarding.ts` 会「随 `packages/product-contracts` 校验自动支持新字段与 `discover` 动作」。实查 `apps/im-server/src/onboarding.ts`：
     - L51 硬编码 `if (!['status', 'save', 'remove', 'login', 'cancel'].includes(input.action)) fail(422, 'invalid setup action')`——直接 **422 拒绝 `discover`**；
     - L57 硬编码模型输入字段白名单 `fields(model, ['id', 'display_name', 'context_window', 'max_tokens', 'input'])`——会静默剥离 `reasoning_efforts`；
     - L13、L19 的 `setupStatus()` 投影白名单分别剥离 `http_status` / `failed_model` 与 `services[].models[].reasoning_efforts`，且未映射 `discovered_models`。
  2. **`discover` 响应形态与 `im-onboarding-http.ts` / `NativeHTTPValidation.js` 强约束冲突**：`packages/product-contracts/src/im-onboarding-http.ts:19-23` 规定 `POST /im/v1/nodes/:node_id/setup` 的响应 `status` 必须包含必填字段 `revision`、`services`、`models`、`catalog`、`default_model`、`workspace_base`（该 schema 直接打包进 iOS `NativeHTTPValidation.js` 做运行时验包）。`design.md` 仅说 `node.setup.request` 新增可选 `discovered_models`，未明确 `discover` 响应是否携带完整 `SetupStatus` 快照，也未明确前端 `ModelServicesPanel` / iOS `ModelServicesState` 如何将 `discover` 与写操作 `mutation`（会覆写 `tracked` / `error` / `queryData`）隔离。
- **未修后果**：IM 服务端直接 422 拒绝 `discover`、静默丢弃 `reasoning_efforts` 与诊断元数据；若 `discover` 返回精简载荷，会触发 `im-onboarding-http.ts` 与 iOS `NativeHTTPValidation.js` 校验失败。
- **建议修订**：
  - 在 `design.md` 明确 `apps/im-server/src/onboarding.ts` 所需的输入白名单扩展（允许 `'discover'`、校验并透传 `reasoning_efforts` 字典）与 `setupStatus()` 响应投影扩展（透传 `reasoning_efforts`、`discovered_models`、`http_status`、`failed_model`）。
  - 明确 `action: 'discover'` 仍返回完整 `SetupStatus` 并附带 `discovered_models`（保持单一 `im-onboarding-http.ts` 与 `NativeHTTPValidation.js` 契约），同时在 Web `ModelServicesPanel` 与 iOS `ModelServicesState` 中使用独立只读状态发起 `discover`（不覆盖表单 `error` / `tracked` / 正在进行的保存 `operation`）。

#### R1-W1 [WARNING] 安全与协议校验存在两处漏洞：`discover` 跨源复用旧密钥风险，以及编辑既有免密服务切 Gemini 绕过必填密钥校验
- **位置**：`design.md` §关键决策 3（L130-136）、§关键决策 5（L158-162）、§接口与数据流 2（L197-200）
- **证据**：
  1. 决策 3 与时序图规定编辑已有自定义服务且 `api_key` 留空时，节点自动读取 `model.setup.credential` 取出本机已存密钥去调用 `model.setup.discover`。若用户编辑已有服务时将 `base_url` 改成了**不同源（different origin）**的地址再点「获取可用模型」，节点会把旧服务的真实 API Key 发送到新域名，造成跨源凭据泄露。
  2. `apps/node/src/model-setup.ts:111, 134` 仅在新建（`!previous`）时检查非本机 API Key，且对所有 `!provider.native` 在无密钥时默认兜底 `'nano-local-proxy'`。决策 5 仅写「不允许新建免密服务」，若用户编辑一个已有的本机免密服务（`credential_stored: false`）并将协议改为 `google-generative-ai` 且密钥留空，当前设计会放行并以伪密钥 `'nano-local-proxy'` 请求上游。
- **未修后果**：存在跨源泄露本机已存 API Key 的安全隐患；编辑既有免密服务切为 Gemini 协议时无法阻止无密钥提交。
- **建议修订**：
  - 在决策 3 补充同源门禁：仅当 `provider` 指向既有服务且本次规范化后的 `base_url` 与已存服务的 `base_url` 具有相同 `origin`（协议 + 主机 + 端口）时，才自动复用已存凭据；若用户修改为不同源的 `base_url` 且未填新 `api_key`，不得发送旧凭据（对 Gemini 等需密钥场景要求填写新密钥，其他协议仅无密钥探测或提示重填）。
  - 在决策 5 将 Gemini 必填密钥条件收口为「新建或编辑均须满足：提供了非空 `api_key`，或该服务已有已存凭据（`previous?.credential_stored === true || Boolean(previous?.api_key)`）」，且绝不为 `google-generative-ai` 注入 `'nano-local-proxy'` 占位密钥。

#### R1-W2 [WARNING] `firstRun` 首次接入能力范围口径冲突、「获取可用模型」合并策略可能误删手动模型、及窄屏/iOS 交互与落点未收口
- **位置**：`design.md` §接口与数据流 3（L227-254）、§五端对齐矩阵（L263）、§Milestones（L310），对照 `spec.md`（L142）与 `specs/im/agents-nodes.md`（L18-20）
- **证据**：
  1. **`firstRun` 首次接入表单范围不一致**：`spec.md` L142 将「模型服务及首次接入模型配置表单」与四项对齐能力一并列入范围；但 `src/IM/frontend/src/features/settings/models/model-service-editor.tsx:50, 63` 在 `firstRun === true` 时隐藏了模型标题行与「模型能力」折叠区，而 `specs/im/agents-nodes.md` L18-20 的「首次 API 接入」又只提到了按协议查看地址示例与测试。`design.md` 未裁决 `firstRun` 自定义 API 是否显示「获取可用模型」和「推理等级」，会造成实施歧义。
  2. **「获取可用模型」确认更新会误删不在候选中的已有手动模型，且弹层/窄屏细节未定义**：`design.md` L243 写「取消勾选的移除」，未区分「在本次上游候选列表内被取消勾选的模型」与「原本手动填写、但上游 `/models` 未列出的自定义模型」，直接覆盖会静默删掉已有手填模型。同时未明确：搜索筛选状态下「全选/取消全选」作用于当前筛选结果还是全量候选、弹层关闭与 `Escape` 行为、以及 `models.css` 在 `@media (max-width: 480px)` 下推理等级行（档位下拉 + 参数值输入 + 删除）和双按钮模型标题行的换行防挤压方案。
  3. **iOS 落点遗漏**：实查 Swift 代码，`AgentConfigView.swift:389-445`、`AgentsView.swift:950-970`（新建 Agent）与 `AgentWorkerPolicyView.swift:620-655` 均直接渲染原始推理强度字符串而无本地化标签映射；`ModelServiceModels.swift:82` 的 `ModelServiceSetupInput.Action` 缺少 `discover`；`ModelServicesView.swift:575-583` 的 `modelServiceError` 甚至缺少既有 `verifier_unavailable` / `verifier_prepare_timeout` / `verification_timeout` 与全部新增诊断码映射。
- **未修后果**：首次接入页体验与 `spec.md` 范围割裂；用户点一次「获取可用模型」可能无提示丢失手填模型；窄屏下推理等级表格挤压难操作；iOS 新建 Agent 页档位名称和模型验证报错展示不完整。
- **建议修订**：
  - 在 `design.md` 明确 `firstRun = true` 的自定义 API 表单范围（如首次接入包含 4 协议、协议感知 placeholder、Anthropic `/v1` 提示、Gemini 必填密钥、脱敏失败诊断及可选单选/获取模型，或明确首次接入保持单模型简洁流程并同步校准 `spec.md` / `design.md` 表述）。
  - 明确「获取可用模型」合并策略为：保留草稿中不在本次上游候选列表内的手填模型（或将已有模型一并展示在候选列表已选区中供显式勾选），明确搜索过滤下的全选范围、关闭/取消交互，以及 ≤480px 窄屏下推理等级行与模型标题行的响应式布局规则。
  - 在 iOS 范围中补充 `AgentsView.swift` / `AgentWorkerPolicyView.swift` 的推理档位标签统一（或抽取共享 `reasoningLevelLabel` helper）、`ModelServiceSetupInput.Action.discover` 及完整 `modelServiceError` 错误码映射。

#### R1-W3 [WARNING] `specs/im/ios-client.md` 的 `MODIFIED Requirements` 遗漏了 canonical spec 中 4 个仍适用的 Scenario
- **位置**：`docs/changes/feat-910-align-dsh-model-settings/specs/im/ios-client.md`（L6-12），对照 `docs/specs/im/ios-client.md`（L263-289）
- **证据**：canonical spec `docs/specs/im/ios-client.md` 的 `### Requirement: 原生日常页面优先呈现任务内容与下一步` 共包含 5 个 Scenario：`创建与模型服务`、`工作与任务阅读`、`聊天审批与内嵌操作具备清晰按钮与低摩擦交互`、`助手列表单列搭子名片与快捷开聊`、`表单与完整阅读`。本次 delta-spec 在 `## MODIFIED Requirements` 下仅保留了 `创建与模型服务` 1 个 Scenario，丢弃了其余 4 个仍适用的 Scenario。
- **未修后果**：归并 delta-spec 时按 `MODIFIED` 整块替换语义会误删 `docs/specs/im/ios-client.md` 的其余 4 个核心原生 iOS Scenario。
- **建议修订**：在 `docs/changes/feat-910-align-dsh-model-settings/specs/im/ios-client.md` 的 `### Requirement: 原生日常页面优先呈现任务内容与下一步` 下完整保留其余 4 个仍适用的 Scenario。

### Recommendations
- **R1-R1**：在 `design.md`「本次审查安排」中可明确注明：按 `docs/development/frontend-experience.md` 约定，本轮 iOS 端通过代码审查、Xcode 编译、`ModelServiceContractsTests` 与 `NativeHTTPValidation` 契约投影验证而不启动 iOS 模拟器，因此在最终 `review.md` 中对 iOS 界面仅记录契约与构建验证、不宣称真机/模拟器体验 pass。
- **R1-R2**：`packages/personal-assistant/assets/skills/nanoassistant-docs/references/web-im-and-agents.md` 当前内容不与本次变更冲突；若希望 PA 后续回答排障问题时能直接指引「Anthropic Messages 地址不带 `/v1`」「自定义模型推理等级」与「Gemini API」，可在实施或后续文档维护中顺带补充简短说明。
- **R1-R3**：当前 `develop` 基线运行 `./scripts/docs-check` 存在 5 条与本 unit 无关的既有断链（位于 `docs/README.md` 与 `docs/research/studies/`），本 unit 自身文档零错误；建议 M1 退出验证时加以区分记录，避免阻塞合入或误判来源。

### Author Resolutions

- **`R1-C1` (`accepted`)**：核实 `packages/dsh-integration/src/rpc.ts`、`packages/dsh-integration/src/model-setup.ts`、`packages/dsh-integration/src/standalone-model-retry.ts` 及 `@deepseek-ai/dsh-llm` / `@deepseek-ai/dsh-llm-pi-ai` 源码，全部证据属实。已修订 `design.md` §现状分析、§架构总览、§关键决策 4、§接口与数据流 1 & 2 及 §Milestones：（1）将 `packages/dsh-integration/src/rpc.ts` 与 `standalone-model-retry.ts` 纳入 M1 范围，为 `RpcError`/`RpcPeer` 增加仅限 `{ diagnostic_code, http_status?, failed_model? }` 的白名单标量 `data` 编解码；（2）在 `standalone-model-retry.ts` 对 `purpose === 'model-verification'` 关闭长退避重试（`maxRetries: 0`）；（3）在 `NativeModelSetup.test()` 捕获真实 `assembly.finish.failure` 与当前 `model` ID，并将 `classifyModelError` 严格对齐 DSH `0.2.2-rc.5` 真实码表（`QUOTA` / `ACCOUNT_QUOTA` / `PI_AI_ERROR` / `DISCOVERY_FAILED` 等）及安全解析 `message` 状态码后丢弃原文。
- **`R1-C2` (`accepted`)**：核实 `apps/node/src/providers.ts`、`configuration.ts`、`worker-models.ts`、`capabilities.ts` 及 `packages/dsh-integration/src/index.ts:947`，全部证据属实。已修订 `design.md` §现状分析、§关键决策 1 & 2、§接口与数据流 1、§Milestones 及 `specs/gateway/agent-capabilities.md`：（1）在 `apps/node/src/providers.ts` 收口统一推理能力解析 helper，供 `providers.ts`、`configuration.ts`（含 `fixed` 拒收非空强度）、`capabilities.ts`（含 `/effort`）和 `worker-models.ts` 共用，并明确自定义 `anthropic-messages` 保留 `compat: { forceAdaptiveThinking: true }` 且其余协议绝不输出；（2）在 `packages/dsh-integration/src/index.ts` 的 `configuration.apply` 利用 `resolveModelInfo` 校验 `next.reasoningEffort`；（3）明确 `preview(..., catalogOnly = true)` 遍历 `modelSetup.inspectionProviders` 构造 `model_reasoning` 并更新 `runtime-control-rpc.ts` 共享 `catalog` schema，且将 `apps/node/src/worker-models.ts` 加入 M1 范围。
- **`R1-C3` (`accepted`)**：核实 `apps/im-server/src/onboarding.ts` L13/19/51/57 及 `packages/product-contracts/src/im-onboarding-http.ts`，全部证据属实。已修订 `design.md` §现状分析、§关键决策 3、§接口与数据流 1 & 2 及 §Milestones：明确扩展 `onboarding.ts` 动作白名单（允许 `'discover'`）、`models[]` 白名单（校验透传 `reasoning_efforts`）和 `setupStatus()` 响应投影（透传 `reasoning_efforts`、`discovered_models`、`http_status`、`failed_model`）；明确 `action: 'discover'` 仍返回完整 `SetupStatus` + `discovered_models` 以保持单一 HTTP/NativeHTTPValidation 契约，且客户端使用独立只读状态与写操作隔离。
- **`R1-W1` (`accepted`)**：安全与校验边界属实。已修订 `design.md` §关键决策 3 & 5、§接口与数据流 2、§Milestones 及 `specs/gateway/agent-capabilities.md`：（1）`discover` 仅在编辑既有服务且新 `base_url` 与旧 `base_url` 同源时才自动复用已存凭据，不同源绝不跨源发送旧密钥；（2）`google-generative-ai` 在新建与编辑（含原免密服务切 Gemini）均强制要求有效密钥，绝不注入 `'nano-local-proxy'`。
- **`R1-W2` (`accepted`)**：体验与 iOS 落点缺口属实。已修订 `design.md` §现状分析、§接口与数据流 3、§五端对齐矩阵、§Milestones 及 `specs/im/ios-client.md`：（1）明确 `firstRun` 保持单模型简洁形态并同步获得 4 协议、协议感知 placeholder、Anthropic `/v1` 提醒、Gemini 必填密钥、内置模型推理继承与脱敏诊断，日常「模型服务」提供完整「获取可用模型」与逐模型「推理等级」；（2）修正「获取可用模型」合并策略为保留不在候选中的已有手填模型，明确搜索筛选下全选作用于当前可见项、`Escape`/取消关闭行为及 ≤480px 窄屏响应布局；（3）补齐 iOS `AgentsView.swift`、`AgentWorkerPolicyView.swift` 统一档位标签、`ModelServiceSetupInput.Action.discover` 及完整 `modelServiceError` 错误码映射。
- **`R1-W3` (`accepted`)**：核实 `docs/specs/im/ios-client.md` 同 Requirement 确有 5 个 Scenario。已在 `docs/changes/feat-910-align-dsh-model-settings/specs/im/ios-client.md` 完整补回其余 4 个仍适用的 Scenario。
- **`R1-R1` (`accepted`)**：已在 `design.md` §本次审查安排 明确注明本轮 iOS 仅记录代码审查、编译与契约投影验证，不宣称模拟器/真机体验 pass。
- **`R1-R2` (`rejected` — 非阻断/不扩范围)**：核实 `packages/personal-assistant/assets/skills/nanoassistant-docs/` 与本次变更无冲突，保持本 unit 范围聚焦，不额外扩展到随包 Skill 改写。
- **`R1-R3` (`accepted`)**：已在 `design.md` §Runbook for Reviewer 与 §Milestones 注明当前 `develop` 基线存在的 5 条无关研究文档断链，便于验收时区分核验本 unit 自身零错误。

## Round 2

### Metadata
- **Reviewer**: independent subagent (`change-design-reviewer`, conversation `d0d6ab86-cd32-4596-b1d0-357eac01cc70`, same reviewer as Round 1)
- **Target**: `docs/changes/feat-910-align-dsh-model-settings/` (`design.md`, `specs/gateway/agent-capabilities.md`, `specs/im/agents-nodes.md`, `specs/im/ios-client.md`, `design-review.md` Author Resolutions)
- **review_mode**: `delta`
- **mode_reason**: Round 1 后的修订集中于已报出的 6 项问题及其直接波及的共享接口（`rpc.ts`、`runtime-control-rpc.ts`、`im-onboarding-http.ts`、`onboarding.ts`）、节点推理消费/校验链路（`providers.ts`、`configuration.ts`、`worker-models.ts`、`index.ts`）、安全与前端/iOS 交互边界，以及 3 份 delta-spec；需求本质与跨包架构方向未变，因此采用 `delta` 复审全部改动段与波及面，未受影响项引用 Round 1 证据。
- **started_at**: `2026-12-09T18:43:41+09:00`
- **completed_at**: `2026-12-09T18:44:31+09:00`
- **duration**: `50s`

### Verdict
**Approved** — `0 CRITICAL / 0 WARNING`

### Coverage 与证据
- **改动与波及面核查（Round 2 新增/修订部分）**：
  - 通读修订后的 `design.md` 全文（L1-335），对照源码复核新增落点：确认 `packages/dsh-integration/src/configuration-inspector.ts:362` 与 `index.ts:673`、`model-setup.ts:19, 48-49` 在 inspection worker 初始化阶段确会执行 `modelSetup.apply(config.providers)`，使 `preview(..., catalogOnly = true)` 读取 `modelSetup.inspectionProviders` 遍历全部已配置 `(provider, model.id)` 的设计完全成立；确认 `packages/dsh-integration/src/standalone-model-retry.ts:11-34` 支持对 `purpose === 'model-verification'` 关闭重试；确认 `packages/dsh-integration/src/rpc.ts`、`apps/im-server/src/onboarding.ts`、`apps/node/src/worker-models.ts` 与 iOS `AgentsView.swift`/`AgentWorkerPolicyView.swift` 均已补入 `design.md` 正文及 M1 范围与退出标准。
  - 重新运行 `scripts.docs_check.parse_platform_parity_matrix` 验证更新后的 `design.md` 五端对齐矩阵：`0` 项错误。
  - 逐条复核修订后的 3 份 delta-spec（`specs/gateway/agent-capabilities.md`、`specs/im/agents-nodes.md`、`specs/im/ios-client.md`），对照对应 canonical specs 确认标题锚定准确、所有仍适用 Scenario 均完整保留、与 `design.md` 决策完全一致。
  - 针对 `design.md` L185 新增的 Zod v4 schema 片段，实测本仓 `packages/product-contracts/node_modules/zod`（v4.6.6）：`z.record(z.enum(...), ...)` 要求全枚举键必填而拒收子集（`safeParse({ low: "low", high: "high" }).success === false`），应使用 `z.partialRecord(...)`（`safeParse` 返回 `true`），已在 `R2-R1` 给出实施提示。
- **未受影响项（`retained_from: Round 1`）**：
  - 架构红线（`AGENTS.md` / `SPEC.md` / `test_runtime_dependency_contract.py`）、DSH `0.2.2-rc.5` 锁定版本与公开 exports 边界、无一次性部署迁移判断、无 Agent Context / 随包内置 Skill 变更判断均未受本轮改动影响，沿用 Round 1 证据。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核实证据 | 状态 |
|---|---|---|---|
| `R1-C1` | `accepted` | `design.md` L16-18, L90-91, L148-170, L202-203, L231-236, L335 已将 `rpc.ts`（白名单标量 `data` 编解码）与 `standalone-model-retry.ts`（`model-verification` 0 次长退避重试）纳入设计与 M1 范围；`NativeModelSetup.test()` 明确保留 `assembly.finish.failure` 与失败 `model` ID；`classifyModelError` 严格对齐 DSH `0.2.2-rc.5` 真实码表（`QUOTA`/`ACCOUNT_QUOTA`/`PI_AI_ERROR`/`DISCOVERY_FAILED` 等）并内部解析状态码后丢弃原文。 | `closed` |
| `R1-C2` | `accepted` | `design.md` L19-25, L84-92, L113-136, L201, L335 已在 `providers.ts` 收口统一 `resolveModelReasoning` 供 `configuration.ts`（含 `fixed` 拒收）、`capabilities.ts`（含 `/effort`）与 `worker-models.ts` 共用；明确自定义 `anthropic-messages` 保留 `compat.forceAdaptiveThinking: true` 且其余三类协议绝不输出；明确 `configuration.apply` 用 `resolveModelInfo` 校验 `next.reasoningEffort`；明确 `preview(..., catalogOnly = true)` 遍历 `modelSetup.inspectionProviders` 并同步更新共享 `catalog` schema；`worker-models.ts` 已入 M1 范围。 | `closed` |
| `R1-C3` | `accepted` | `design.md` L13, L26-28, L79, L140, L145, L193-197, L216-226, L335 已修正 `onboarding.ts` 现状描述并明确输入白名单扩展（`'discover'`、`reasoning_efforts` 校验）及 `setupStatus()` 投影扩展（`reasoning_efforts`/`discovered_models`/`http_status`/`failed_model`）；明确 `action: 'discover'` 返回完整 `SetupStatus` + `discovered_models` 保证单一 HTTP/`NativeHTTPValidation.js` 契约，且客户端使用独立只读状态与写操作隔离。 | `closed` |
| `R1-W1` | `accepted` | `design.md` L42, L83, L140, L144, L175, L218, L230, L335 及 `specs/gateway/agent-capabilities.md` L42-43、`specs/im/agents-nodes.md` L24 已明确 `discover` 同源（`origin` 一致）凭据复用门禁，且 `google-generative-ai` 在新建与编辑（含原免密服务切 Gemini）均强制要求有效密钥并禁止注入 `'nano-local-proxy'`。 | `closed` |
| `R1-W2` | `accepted` | `design.md` L30-35, L252-279, L285-288, L335 及 `specs/im/agents-nodes.md` L20, L24、`specs/im/ios-client.md` L12 已明确 `firstRun` 单模型简洁边界与日常「模型服务」分工；修正「获取可用模型」合并策略为保留不在候选中的已有手填模型，明确搜索过滤下全选作用于当前可见项、`Escape`/关闭行为与 ≤480px 窄屏布局；补齐 iOS `AgentsView.swift`/`AgentWorkerPolicyView.swift` 统一 `reasoningLevelLabel`、`Action.discover` 及完整 `modelServiceError` 映射。 | `closed` |
| `R1-W3` | `accepted` | 逐行比对 `docs/changes/feat-910-align-dsh-model-settings/specs/im/ios-client.md`（L10-33）与 canonical `docs/specs/im/ios-client.md`（L265-289），其余 4 个仍适用 Scenario（`工作与任务阅读`、`聊天审批与内嵌操作具备清晰按钮与低摩擦交互`、`助手列表单列搭子名片与快捷开聊`、`表单与完整阅读`）已完整补回。 | `closed` |

### Issues
无。

### Recommendations
- **R2-R1（Zod v4 实施提示）**：`design.md` L185 写为 `z.record(reasoningEffortLevel, z.union([z.string().min(1), z.null()]))`。实测本仓已安装的 `zod@4.6.6` 中，`z.record(z.enum(...), value)` 要求枚举全部 7 个键同时出现（子集如 `{ low: 'low', high: 'high' }` 会校验失败）；实施 `packages/product-contracts/src/node-rpc.ts` 时请改用 `z.partialRecord(reasoningEffortLevel, z.union([z.string().min(1), z.null()]))`（已实测 `safeParse` 通过子集字典，且在 `NativeHTTPValidation.js` 中同样有效）。

### Author Resolutions

- **`R2-R1` (`accepted` — 实施落地提示)**：已记录；实施 M1 编写 `packages/product-contracts/src/node-rpc.ts` 时直接使用 `z.partialRecord(reasoningEffortLevel, z.union([z.string().min(1), z.null()]))`（不改动已获批的 `design.md`）。
