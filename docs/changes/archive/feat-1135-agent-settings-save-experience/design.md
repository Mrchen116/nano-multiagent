# feat-1135 Design: 智能体能力与设置保存体验重构

> 对应需求：[spec.md](spec.md)
> 交互原型：[prototype.html](prototype.html)
> 基线：`origin/develop @ 19c5d8090`

## 1. 架构决策与设计总览

本次重构在保持现有 `profile_version` 乐观锁、`agent_config_operations` 写前日志（WAL）及 `AGENTS.md` 包边界不变的前提下，彻底解决四处耦合根因：

### 1.1 向后兼容契约扩展（`packages/product-contracts`）

1. **`packages/product-contracts/src/im-control-catalog.ts` & `src/im-gateway-results.ts`**
   - 扩展 `pending_operation`（全可选字段，向后兼容旧客户端）：
     ```ts
     export const pendingConfigOperation = z.object({
       operation_id: text,
       status: text,
       changed_keys: strings.optional(),      // 如 ["feature:computer_use"] / ["tool:web_search"] / ["skill:lark-doc"] / ["model"] / ["profile"]
       reason: z.enum(['applying', 'waiting_idle']).optional(),
       started_at: text.optional(),
     });
     ```
   - 扩展 `catalog`（及 `packages/product-contracts/src/node-rpc.ts:48-51` 的 `capabilities` schema）增加可选只读快照：
     ```ts
     export const desktopPermissions = z.object({
       platform: z.enum(['darwin', 'win32', 'linux', 'other']),
       available: flag,
       accessibility: flag.optional(),
       screen_recording: flag.optional(),
       message: text.optional(),
     });
     ```
2. **`packages/product-contracts/src/node-rpc.ts`**
   - 在 `writtenReceipt` / `receipt` 的 `pending` 形态增加可选 `reason: z.enum(['applying', 'waiting_idle']).optional()`。
3. **`packages/product-contracts/src/im-http-error.ts`**
   - `imHttpErrorDetail` 为 `z.strictObject`，显式新增可选字段：`operation_id: z.string().optional()`、`changed_keys: z.array(z.string()).optional()`、`reason: z.enum(['applying', 'waiting_idle']).optional()`、`started_at: z.string().optional()`，确保 IM `checkErrorResponse`、Web `readWireError` 与 iOS `NativeHTTPValidation.js` 严格校验全部通过。
4. **`packages/product-contracts/src/im-user-events.ts`**
   - 在 `stateEvents` 中新增 `agent.config.updated`（无游标状态事件）：
     ```ts
     'agent.config.updated': z.object({
       agent_id: id,
       display_name: z.string().optional(),
       profile_version: z.int().optional(),
       operation_id: id,
       status: z.enum(['committed', 'rejected']),
       changed_keys: z.array(z.string()).optional(),
       error_code: z.string().optional(),
       message: z.string().optional(),
     })
     ```
5. **客户端生成契约同步**
   - 修改完 `packages/product-contracts` 后运行 `pnpm exec tsx scripts/generate-client-contracts.ts`，并用 `pnpm check:client-contracts` 核对 `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js` 等全部生成物无漂移。

---

### 1.2 节点侧：忙碌快返 `pending` + 后台续跑 + 主动回报 + 只读权限快照

1. **受控阶段快返与去重（`packages/personal-assistant/src/configuration.ts`）**
   - 扩展 `ConfigurationOperations` `Options`：
     - `pendingGraceMs?: number`（仅对 `apply` 生效；生产默认 `2500`，单测可注入更短值）
     - `onSettled?: (result: ConfigurationResult) => void`（仅在后台 `perform()` 达成终态 `'applied' | 'rejected'` 且初始调用已经快返 `pending` 时触发）
     - `onError?: (error: unknown) => void`（后台未预期异常绝不静默吞掉，继续上报宿主）
   - **严格去重（修复 C1）**：
     - 维护 `private readonly activeReasons = new Map<string, 'applying' | 'waiting_idle'>()`。
     - 当 `handle('apply', intent)` 收到一个 `this.executing.has(intent.operation_id)` 的重复请求时：核对已落盘 receipt 的 `kind / candidate_fingerprint / expected_previous_fingerprint / initial_role` 一致后，**直接立即返回** `{ operation_id, candidate_fingerprint, status: 'pending', reason: this.activeReasons.get(intent.operation_id) ?? 'applying' }`，**不**再次压入 `this.chains`，避免二次排队锁死。
     - `status(id)` 对正在 `this.executing` 中的操作附带 `reason: this.activeReasons.get(id) ?? 'applying'`。
   - **仅在进入 `apply()` 阶段后启动宽限计时（修复 I1）**：
     - `verify()`、`this.save(receipt)`、`prepare()`、`persist()` 全部同步完成之前**不启动** `pendingGraceMs` 计时器，保证任何参数错误、`runtime_verification_failed`、`capability_in_use`、`agent_busy` 或 `operation_conflict` 均同步返回精确错误，绝不误报为 `waiting_idle`。
     - 仅在 `perform()` 进入 `await this.options.apply(...)` 时记录 `activeReasons.set(id, 'waiting_idle')` 并武装 `pendingGraceMs` 定时器：若在宽限期内 `apply()` 完成则正常同步返回 `'applied'`；若超过宽限期仍等待空闲，则向当前调用方返回 `{ operation_id, candidate_fingerprint, status: 'pending', reason: 'waiting_idle' }`，同时后台继续执行直至终态落盘后调用 `onSettled(terminalResult)`。
2. **节点宿主接入（`apps/node/src/agent-configuration-service.ts`、`apps/node/src/main.ts`）**
   - `apps/node/src/main.ts` 将 `relay` / `onConfigSettled` 回调传入 `createAgentConfiguration` -> `new ConfigurationOperations(...)`。
   - `onConfigSettled(result)` 在 `relay.ready` 且 `result.status === 'applied' || result.status === 'rejected'` 时，携带新 `request_id: \`settled:${result.operation_id}:${randomUUID()}\`` 与 `node_id` 经 `relay` 发送 `agent.config.apply.result` 帧（传输失败捕获不抛未处理拒绝，后续重连或查询仍可幂等收敛）。
3. **只读桌面权限快照（`apps/node/src/capability-requests.ts`、`apps/node/src/capabilities.ts`）**
   - 在 `agent.capabilities.resolve`（`capability-requests.ts`）中调用 `@nano/cli-runtime` 已导出的无副作用 `desktopStatus(AbortSignal.timeout(1500))`，生成 `desktop_permissions`（非 `darwin` 返回 `{ platform: mappedPlatform, available: false }`；异常或超时捕获降级为 `{ platform, available: false, message }`，绝不拖慢或阻塞能力目录返回），经 `projectCapabilities` 透出。

---

### 1.3 IM 侧：非重发收敛、双通道结果吸收、保留能力目录与事件广播

1. **避免快返 `pending` 引发二次 `agent.config.apply`（`apps/im-server/src/control.ts` — 修复 C1 & C3 & I5）**
   - 提取 `diffPendingConfigKeys(previousJson, candidateJson): string[]`：对比 `features`（`feature:<key>`）、`tool_allowlist`（`tool:<name>`）、`skills`（`skill:<name>`）、模型/执行字段（`model`）、基本资料（`profile`），无差异时返回空数组。
   - **持久化 `reason`（零 DB 迁移 — 修复 C4）**：当节点返回 `{ status: 'pending', reason }` 时，在 `agent_config_operations`（仅当 `status = 'pending'`）写入 `gateway_result_json = JSON.stringify({ status: 'pending', reason })`；`resolve()` 仅在 `op.status === 'gateway_applied'` 时解码 `gateway_result_json` 为终态回执，完全兼容既有逻辑且跨重启保留 `reason`。
   - **修正 `resolve(op, initial)`**：
     - 若 `initial?.status === 'pending'`（刚由 `submit()` 收到节点快返）：记录 `reason` 到 `gateway_result_json`，直接抛出结构化 `503 config_apply_pending`（含 `{ code: 'config_apply_pending', message, operation_id, changed_keys, reason, started_at }`），**绝不再查 `status` 或重发 `this.request(op)`**。
     - 若 `recover()` / `recoverEdit()`（`initial == null`）调用 `agent.config.operation.status` 返回 `{ status: 'pending', reason: 'waiting_idle' | 'applying' }`（说明节点已在内存中积极执行该 receipt）：记录 `reason` 并直接抛出结构化 `pending`，**绝不再重发 `this.request(op)`**。仅当 `status` 返回无活跃 `reason` 的 `pending`（如首包丢失或节点重启后未恢复）时，才按原逻辑重发 `this.request(op)`。
   - 扩展 `recover(agent, owner, initial?: ConfigurationResult | null)`：当 `gateway.ts` 已收到节点的终态 `agent.config.apply.result` 时，先校验 `op.operation_id === initial.operation_id`，直接传入 `confirm(op, initial)` 完成落账，省去一次多余 RPC 往返。
   - 在 `commit()` 落账后与 `resolve()` 拒绝落盘后（**在 `fail(...)` 抛出前**），调用 `publishConfigUpdated({ ownerId, agentId, displayName, profileVersion, operationId, status, changedKeys, errorCode, message })` 向该 owner 活跃 WS 客户端广播 `agent.config.updated`。

2. **双通道吸收异步/迟到 `agent.config.apply.result` 与重连恢复（`apps/im-server/src/gateway.ts`、`apps/im-server/src/gateway-registration.ts` — 修复 C2 & I2）**
   - 保持 `NodeRpc.accept()` 对未知 `request_id` 返回 `false`（确保 `apps/im-server/tests/node-rpc.test.ts:194` 既有契约测试不变）。
   - 在 `gateway.ts` 处理 `type === 'agent.config.apply.result'`：
     - **通道 A（45s 超时后的迟到回包）**：`rpc.accept()` 命中 `timedOutConfigReplies` 并返回 `true` 后，若 `p.status === 'applied' || p.status === 'rejected'` 且 `typeof p.operation_id === 'string'`，按 `(operation_id, node_id = c.node_id, owner_id = c.owner_id)` 查找活跃 `agent_config_operations` 记录并异步调度 `ops.serialized(op.agent_id, () => ops.recover(op.agent_id, op.owner_id, decoded))`（捕获预期 409/422/503 不影响 WS 帧 ack）。
     - **通道 B（节点快返 `pending` 后的异步 `onSettled` 帧）**：`rpc.accept()` 返回 `false` 后，在落入 `400 unsupported_message_type` 前检查 `type === 'agent.config.apply.result'` 且携带有效 `operation_id` 与终态 `status`：仅当数据库中存在归属 `(c.node_id, c.owner_id)` 的匹配 `agent_config_operations` 记录（活跃态，或已终态幂等重放）时，校验通过返回 `ack({ request_id: p.request_id })` 并对活跃记录调度同一 `ops.recover(..., decoded)`；若无匹配记录，仍按既有规则返回 `400 unsupported_message_type` 拒绝伪造帧。
   - **节点重连自动收敛（`apps/im-server/src/gateway-registration.ts`）**：在 `resumeAfterRegistration(ctx, c)` 中查询属于 `(c.node_id, c.owner_id)` 的活跃 `agent_config_operations` 记录，逐个异步调度 `ops.serialized(op.agent_id, () => ops.recover(op.agent_id, op.owner_id))`，覆盖节点断连期间完成应用或重启后自愈的场景。

3. **`GET /im/v1/agents/:agent_id/settings` 保留能力目录与结构化 `pending_operation`（`apps/im-server/src/control-routes.ts` — 修复 C4 & M1 & M3）**
   - `activeOperation(profile)` 同时读取 `operation_id, status, candidate_json, previous_candidate_json, created_at, gateway_result_json`，映射为完整的 `pending_operation`（含 `changed_keys`, `reason`, `started_at`）。
   - 支持可选查询参数 `refresh=1`（或沿用现有缓存刷新策略：当客户端显式刷新权限状态时绕过 `CatalogReads` 5 分钟缓存，避免用户刚授予 macOS 权限后仍卡在 5 分钟旧缓存里）。
   - **完整修复 5 处 `pending` 门控**：
     - 行 361 / 367-376 / 397-401：节点在线时不再因 `pendingOperation` 阻止读取或透出 `live_models`。
     - 行 377：节点在线且 `view !== 'saved'` 时，存在 `pendingOperation` 且非 `refresh=1` 时优先 `catalogs.peek(...)` 零延迟返回已缓存 `live_capabilities`（避免阻塞在节点 RPC，冷缓存降级展示 `display.data` 快照；显式 `refresh=1` 则绕过缓存执行实时探查）。
     - 行 386：从 `live = null; error = settingsError('read_failed')` 条件中**移除 `activeOperation(profile)`**（并区分 `recoverSettings` 在本次请求期间刚把 `profile_version` 推进完成的情况：若刚收敛则使用最新 `profile` 保留 `live`）。
     - 行 391：当最新 `latestPending != null` 时**跳过 `writeSettingsSnapshot`**（不把尚未提交的新候选混写入已确认快照），但响应体照常返回 `live_capabilities: live` 和 `live_models: liveModels`。
     - 行 418：用最新查询结果 `const latestPending = activeOperation(profile)` 返回 `pending_operation: latestPending` 和 `ready: !!live && !latestPending`（保持向后兼容，同时客户端以 `live_capabilities != null` 渲染完整目录）。
   - `agentCapabilities`（行 61-70）与 `agentCatalog`（行 616-628）同步透传 `desktop_permissions`。

---

### 1.4 Web / Desktop 前端（`src/IM/frontend`）

1. **API 与状态层（`im-agent-config-api.ts`、`use-agent-settings-state.ts`、`agent-status-ws-consumer.ts`）**
   - `im-agent-config-api.ts`：`CapabilitySnapshot` 扩展 `desktop_permissions`，`AgentDetailState.pendingOperation` 扩展 `changed_keys / reason / started_at`；`AgentConfigRequestError` 与 `src/IM/frontend/src/features/auth/http-error.ts` 解析 `503 config_apply_pending` 返回的结构化 `operation_id / changed_keys / reason / started_at`；`getAgentDetailState` 支持可选 `refresh` 参数用于显式重检本机权限。
   - `use-agent-settings-state.ts`：
     - 从 `capabilitiesReadOnly`（行 168）中**移除 `query.isFetching`**，避免后台刷新让开关闪烁禁用；
     - 将 `pendingOperation` 的兜底轮询频率从 `1000ms` 放宽为 `5000ms`（主收敛路径改为 WS `agent.config.updated`），并删除 `agent-detail-page.tsx:1458` 重复的 `setInterval(..., 1000)`；
     - 当节点在线且 `pendingOperation` 存在但 `liveCapabilities` 仍可用时，`reason` 不再触发明晃晃的整页锁定黄条（仅离线 / 权限拒绝 / 彻底读失败才保留顶部可用性条，且**不再因 `isFetching` 卸载「刷新状态」按钮**，改为 `disabled={isFetching}` 保持零跳动）。
   - `agent-status-ws-consumer.ts` & 全局通知组件（`app-shell.tsx`）：
     - 处理 `agent.config.updated`：立即失效 `["settings", "agents", agent_id]` 与 `["settings", "agents"]` 缓存，并派发轻量全局浮层通知（固定在视口右下 `bottom: 76px; right: 24px`，绝不遮挡聊天输入区与发送按钮）。
     - **自回声抑制（修复 I5）**：若用户当前正停留在对应 `agent_id` 的「能力」/「自动化」设置页且该 `operation_id` 已在卡片原位展示 `✓ 已生效` / `未生效`，抑制重复的全局浮层提示；用户切去「聊天」或其他智能体后收到收敛事件时才弹出轻提示（含「查看」直达入口）。

2. **单项即时提交与零跳动交互（`agent-detail-page.tsx`、`agent-behavior-fields.tsx`、`agent-settings.css`）**
   - **独立提交引擎（修复 I3 & I4 & I6）**：
     - 在 `abilities`（能力管理）和 `automation`（自动化 Features）中，拨动任意 Feature（含 `computer_use`，**无二次确认弹窗**）、单个 Tool 或 Skill 时，先沿用 `feat-645` 执行 `changeCapability` 联动闭环与 `GET /capability-usage` 依赖检查（被阻断时仍弹不挤动布局的 `feat-645` 浮层 Toast 并不发请求）；通过后以最新已确认配置 `baseConfig.current` 合并本次能力变更，独立调用 `updateAgentConfig` 提交，**不夹带**基本设置页或 Heartbeat 间隔的未保存草稿。
     - **成功 Rebase（修复 I3）**：单项能力提交成功（HTTP 200 或 `agent.config.updated`）后，仅将返回的 `features / tool_allowlist / skills / skills_selection_mode / profile_version / updated_at` 合并回 `baseConfig.current` 和 `draft`，完整保留用户在「基本资料」「模型与推理」或「Heartbeat 间隔」中的未保存草稿，不误报 `versionConflict`，也不将 `ready` 置 `false`。
     - **系统排队、用户不排队（修订 I4）**：通过按助手独立的持久化前端提交队列（`agent-capability-queue-store.ts`），允许用户连续拨动多个互不依赖的开关（包括切去聊天后后台继续按序排空队列）；每个排队项基于最新确认的 `profile_version` 串行提交，同 key 尚未发出的连续拨动自动合并；**彻底移除同页其余能力卡片的禁用、变灰和“等待当前更改生效后可继续调整”提示行**。
     - **安静快提交 + 断线核对 + 单项失败恢复**：常规快速生效（`< 1500ms`）不展示「生效中」或「✓ 已生效」闪动，直接保持目标态；仅耗时超过 `1500ms` 或命中 `waiting_idle` 时只在对应项显示状态（正常排队项不误标为「等待回复结束」）；单开关明确失败时仅回退该项至上次确认值并在卡片原位展示 `未生效` + 简明原因（仅离线/缺权限时提电脑名）+ `重试` / `取消`；网络断连导致结果未知时进入 `核对中`（`verifying`）触发服务端状态拉取对账，不误报失败。
   - **UI 视觉与零跳动**：
     - `AgentFeatureField` 保持对 `agent-create-page.tsx`（草稿模式）完全兼容，在详情页仅在对应开关确实处于慢提交/等待/核对/失败或「电脑操作」缺本机权限时渲染短态胶囊与紧凑单行反馈；平静状态下不增加额外空槽、不锁定其他卡片、零闪跳；零「已同步到 xxx」「已提交」文案，左侧智能体列表和顶栏 Tab 不加圆点。
     - 能力管理页不渲染底部整页保存栏（`showSaveBar` 仅在 `config` 页或 `automation` 页存在未保存 Heartbeat 表单输入时生效）。
     - **彻底解除 `pending` 导航拦截**：`protectedEdit` 仅检查未保存的表单草稿（`config` / `heartbeat` 文本字段 / `roleEditor.dirty`），**不包含** `applyPending` 或 `confirmationPending`；同时修复 `saving` 时静默 `blocker.reset()` 导致切不走的旧缺陷。
     - **「本机桌面权限」分层就绪行**：在 `abilities` 页 `computer_use` 开启且节点在线时，在现有 `BrowserPairingSection`（你的 Chrome）上方展示 `本机桌面权限` 行（复用 `live_capabilities.desktop_permissions`，macOS 缺「辅助功能」或「录屏」时呈温和琥珀色提示与步骤说明及「重新检测」按钮触发 `refresh=1` 刷新）。

---

### 1.5 iOS 原生端（`src/IM/ios`）

1. **模型与错误解码（`AgentModels.swift`、`CommonModels.swift`）**
   - `AgentConfigSnapshot` 解码扩展 `pending_operation`（`operation_id`, `status`, `changed_keys`, `reason`, `started_at`）；`AgentCapabilities` 解码可选 `desktop_permissions`。
   - `APIError` 解码 `503 config_apply_pending` 中的 `operation_id / changed_keys / reason / started_at`。
2. **修复目录清空与导航锁死（`AgentConfigView.swift` — 修复 C4 & I3 & I4 & I6）**
   - `loadFullSettings()` 与 `reconcile()`：当 `snapshot.live_capabilities == nil` 时**保留已有 `capabilities`**，绝不覆写为 `nil`；配合服务端保留返回 `live_capabilities`，彻底消除 `Catalog unavailable` 与功能开关整块消失。
   - `protectDraft` 移除 `pending`，移除 `.onChange(of: pending)` 强制滚动，移除 `Capabilities / Automation / Tools / Skills` 的底部 `CrewdenSaveBar`、整页 `Submitted; waiting for node confirmation. Do not save again.` 锁死卡及子页 `dismiss()`-on-pending；顶部 `< Back` 始终可点。
   - `AgentFeatureRows`、Tools、Skills 接入单项即时提交（先走 `changeCapabilities` 与 `capability-usage` 依赖检查，无二次确认弹窗），按 `baseConfig` 合并提交并在成功后仅 Rebase 能力字段与 `profile_version`，保留「助手设置」页未保存的模型/资料草稿。
   - 与 Web/Desktop 保持同一交互模型：每助手后台 FIFO 队列串行提交，允许连续拨动多个互不依赖开关且不锁定/不变灰其他项；常规快速生效（`< 1500ms`）静默落盘，仅耗时/等待/核对/失败时就地展示对应项状态，以及「电脑操作」缺 macOS 权限时的温和琥珀行内提示。
3. **实时收敛（`ChatEventProcessor.swift` & `AgentConfigView.swift`）**
   - `ChatEventProcessor.swift` 在 `journal.admit(event)` 之前处理 `agent.config.updated` 无游标状态事件并 `return`，发出应用内通知刷新对应助手配置缓存；用户离开能力页后收敛时展示不遮挡输入区的顶部轻提示。

---

## 2. 模块变更索引

| 模块 | 精确文件路径 | 变更要点 |
| --- | --- | --- |
| `packages/product-contracts` | `src/im-control-catalog.ts`, `src/im-gateway-results.ts`, `src/node-rpc.ts`, `src/im-http-error.ts`, `src/im-user-events.ts` | 扩展 `pending_operation`、`desktop_permissions`、`imHttpErrorDetail`、`agent.config.updated`；重新生成客户端契约 |
| `packages/personal-assistant` | `src/configuration.ts` | `apply` 阶段 `pendingGraceMs` 快返、`executing` 去重、`status()` 返回 `reason`、`onSettled` / `onError` 回调 |
| `apps/node` | `src/agent-configuration-service.ts`, `src/main.ts`, `src/capability-requests.ts`, `src/capabilities.ts` | 接入 `onSettled` 主动向 IM 发 `agent.config.apply.result`；在 `agent.capabilities.resolve` 附带非阻塞 `desktop_permissions` |
| `apps/im-server` | `src/control.ts`, `src/control-routes.ts`, `src/gateway.ts`, `src/gateway-registration.ts`, `src/configuration-assembly.ts` | `diffPendingConfigKeys`、无迁移存储 `reason`、防止 `pending` 重发循环、双通道吸收迟到/异步 `agent.config.apply.result`、节点重连自动收敛、`GET /settings` 保留目录与 `refresh=1`、`agent.config.updated` 广播 |
| `src/IM/frontend` | `src/features/auth/http-error.ts`, `src/features/settings/agents/im-agent-config-api.ts`, `use-agent-settings-state.ts`, `capability-editor.tsx`, `agent-behavior-fields.tsx`, `agent-detail-page.tsx`, `agent-settings.css`, `agent-status-ws-consumer.ts`, `src/app/app-shell.tsx`, `src/i18n/zh.ts`, `src/i18n/en.ts` | 能力/自动化/工具/技能单项即时提交、无确认弹窗、固定高度零跳动状态槽、移除页底保存栏与闪跳黄条、解除 `pending` 导航锁、本机桌面权限分层行、全局后台生效轻提示 |
| `src/IM/ios` | `NanoIM/Client/CommonModels.swift`, `NanoIM/Features/Agents/AgentModels.swift`, `NanoIM/Features/Agents/AgentConfigView.swift`, `NanoIM/Features/Agents/CapabilitySelection.swift`, `NanoIM/Features/Chat/ChatEventProcessor.swift`, `NanoIM/Resources/NativeHTTPValidation.js` | 解码扩展字段、保留目录与 `< Back`、单项即时提交与行内状态/权限提示、`agent.config.updated` 实时收敛 |
| `docs/specs` | `docs/specs/im/agents-nodes.md` | 同步更新配置中心契约 |

## 3. Delta-Spec 概要（`docs/specs/im/agents-nodes.md`）

- 修订 `Requirement: Agent 配置中心可读可改，版本乐观锁，新运行配置由既有聊天下一轮新回复采用`：
  - 独立能力开关（Features、单项 Tools、单项 Skills）采用单项直接提交，无二次确认与能力页底部整页保存栏；基本资料与模型/引擎/推理强度保留整组保存。
  - `pending_operation` 存在期间，`GET /im/v1/agents/:agent_id/settings` 仍返回在线节点的 `live_capabilities` 与结构化 `pending_operation`（`changed_keys`、`reason`、`started_at`），不清空目录、不阻断离开页面。
  - 节点在忙碌轮次应用配置时可快返 `pending` 并在后台空闲后自动完成主动回报，IM 自动收敛提交并广播 `agent.config.updated`，无需手动刷新；节点重连同样自动收敛未决操作。
  - 节点能力目录可选携带只读 `desktop_permissions`，前端分层展示「电脑操作开关已开启」与「本机桌面权限就绪」。

## 4. 随包内置 Skill 核对

- 核对 `packages/personal-assistant/assets/skills/nanoassistant-docs/` 与 `nano-computer-use/SKILL.md`，确认无冲突的“修改能力开关需点击底部保存”过时指引；若存在则同步更新为单项即时生效。

## 五端对齐矩阵

| 平台 | 处置方式 | 受影响范围与理由 | 下游验证投影 |
| --- | --- | --- | --- |
| `Web` | `native-sync` | `src/IM/frontend/src/features/settings/agents/*`、`src/features/auth/http-error.ts`、`src/app/app-shell.tsx` 与 `src/i18n/*` 同步实现单项即时提交、固定高度状态槽、非阻塞离开、本机桌面权限分层与 `agent.config.updated` 后台轻提示 | `pnpm --filter @nano/im-frontend test`、`build` 及隔离 Playwright Web 端到端旅程 |
| `Desktop (macOS)` | `shared` | 主窗口 WebView 复用 `src/IM/frontend`，不触及原生桌面菜单/拖放/文件保存/快捷键逻辑；macOS 桌面权限通过节点 `agent.capabilities.resolve` 只读上报 | 随 `Web` 验证覆盖渲染与交互，桌面原生验收不涉及 |
| `Desktop (Windows)` | `shared` | 主窗口 WebView 复用 `src/IM/frontend`，Windows 节点 `desktop_permissions.platform === 'win32'` 自动不展示 macOS 专用权限提示 | 随 `Web` 验证覆盖跨平台兼容逻辑 |
| `iOS` | `native-sync` | 原生 SwiftUI 客户端 `AgentConfigView.swift`、`AgentModels.swift`、`CapabilitySelection.swift`、`CommonModels.swift`、`ChatEventProcessor.swift` 及生成物 `NativeHTTPValidation.js` 同步实现保留目录、单项即时提交、行内状态与缺权限提示、实时事件收敛与 `< Back` 非阻塞 | `pnpm check:client-contracts`、iOS Swift 编译与原生单元测试（`./src/IM/ios/scripts/build.sh`） |
| `Node (macOS / Windows / Linux)` | `native-sync` | `packages/personal-assistant/src/configuration.ts`、`apps/node/src/agent-configuration-service.ts`、`capability-requests.ts`、`capabilities.ts`、`main.ts` 实现 `apply` 阶段忙碌快返 `pending` + 后台续跑主动回报 + 只读 `desktop_permissions`（Linux/Windows 优雅降级） | `pnpm --filter @nano/personal-assistant test`、`pnpm --filter @nano/node test`、`pnpm --filter @nano/im-server test` |

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与证据 |
| --- | --- | --- | --- |
| 代码与契约一致性 | 契约严格校验、节点去重与快返、IM 双通道吸收、五端同步与 delta-spec 是否无遗漏或竞态 | `change-code-review` | 全量 diff 审查 + `product-contracts` / `personal-assistant` / `node` / `im-server` / `frontend` / `iOS` 测试与 `pnpm check:client-contracts` |
| 前端体验与零跳动 | 能力页无保存栏与弹窗、状态文案无内部同步词、卡片零跳动、切走不锁页、权限分层清晰 | `frontend-experience-review` | Web 隔离渲染实测 + Playwright 几何坐标零偏移断言与代表性截图 |
| 端到端异步收敛旅程 | 助手忙碌时拨动开关 → 快返等待生效 → 立刻切去聊天 → 后台自动收敛轻提示 → 返回确认已生效，以及等待期目录不消失 | `product-journey-review` | 隔离 IM + 模拟/受控节点端到端旅程脚本与实测日志 |

> 未选用项说明：本单不修改 Agent prompt、工具定义、上下文装配或记忆机制，因此不纳入上下文专项审查；无专项吞吐/延迟指标目标，因此不纳入性能专项审查。

## 5. Runbook for Reviewer & 验证步骤

1. **契约生成与校验**：
   - `pnpm exec tsx scripts/generate-client-contracts.ts && pnpm check:client-contracts`
2. **后端与节点测试**：
   - `pnpm --filter @nano/product-contracts test`
   - `pnpm --filter @nano/personal-assistant test`
   - `pnpm --filter @nano/node test`
   - `pnpm --filter @nano/im-server test`
3. **Web 前端测试与构建**：
   - `pnpm --filter @nano/im-frontend test`
   - `pnpm --filter @nano/im-frontend build`
4. **iOS 原生测试**：
   - 使用隔离 `NANO_IOS_BUILD_ROOT` 运行 `./src/IM/ios/scripts/build.sh test`（或对应 `xcodebuild test` / SwiftPM 校验，记录实测结果）。
5. **隔离端到端体验与旅程验证**：
   - 启动隔离本地预览/测试栈，用 Playwright 实测并断言 0px 跳动、自由切去聊天、后台收敛轻提示及等待期目录保持可见。
6. **仓库门禁自检**：
   - `python3 scripts/docs_check.py`
   - `python3 scripts/check_platform_parity.py --base-ref origin/develop`
   - `pytest tests/contract/test_runtime_dependency_contract.py`
   - 归档后运行 `python3 scripts/check_change_unit_archived.py`
