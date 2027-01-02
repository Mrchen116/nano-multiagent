# refactor-1258: 节点即时设置局部 PATCH、去双写状态机与设备绑定结构化错误码重构 — 技术方案

> 对齐: motivation.md v1

## Changelog

## 现状分析

### 涉及范围

- **共享契约、壳协议与生成产物**：
  - `packages/product-contracts/src/desktop-local-wire.ts`（`DesktopLocalConfigInput` schema 放宽为局部 PATCH 并阻止空对象 `{}`）
  - `packages/product-contracts/src/desktop-local.ts`（`mergeDesktopEnvironment` 支持 `userEnvironment?: DesktopEnvVar[]` 省略时保留现存用户变量）
  - `packages/product-contracts/src/node-update.ts` 与 `packages/product-contracts/src/desktop-shell-protocol.json`（同步提升双端 `DESKTOP_SHELL_PROTOCOL`：macOS `16 → 17`、Windows `17 → 18` 并经 `--ack-shell-protocol` 刷新 `contract_fingerprint`）
  - `packages/product-contracts/src/im-device-http.ts`（定义并导出 `DEVICE_BINDING_ERROR_CODES` 全量 5 个错误码常量与类型）
  - `packages/product-contracts/src/client-parity.ts`（将 `DeviceBindingErrorCodeContract` 注册至 `CLIENT_CONTRACT_ENUM_SPECS`）
  - 生成产物：`apps/desktop/src/generated_desktop_local.rs`、`apps/desktop/src/generated_contracts.rs`、`src/IM/ios/NanoIM/Client/GeneratedContracts.swift`、`src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`（由 `pnpm run check:client-contracts` 校验新鲜度）
- **Desktop 宿主（Rust）**：
  - `apps/desktop/src/host_server/node_lifecycle.rs`（`handle_local_config` 快路径判定排除单字段旧 `worker_runtime`、透传 `Option<Value>`）
  - `apps/desktop/src/host_server/local_bridge.rs`（`update_runtime_settings_local_bridge` 按 `Option<Value>` 构造局部 JSON 载荷；`runtime_settings_converged` 改为按请求体实际存在的键做局部收敛比对）
  - `apps/desktop/src/host_server/tests/local_bridge_fast_path.rs` 与 `apps/desktop/src/host_server/tests/local_bridge_receipt_safety.rs`（更新旧缺省字段非法断言、新增局部 PATCH 与局部丢回执收敛单测）
- **Node 本地管理与常驻桥接**：
  - `apps/node/src/local-admin.ts`（`updateLocalNodeConfig` 按 `!== undefined` 局部合并 `environment` / `worker_runtimes` / `tool_approval_model`，并仅向 `requestBridgeUpdateRuntimeSettings` 与 `confirmRuntimeSettingsConverged` 透传本次请求包含的字段）
  - `apps/node/src/local-node-service.ts`（`updateRuntimeSettings` 已原生支持按字段局部更新，复用并核对边界）
- **IM 服务端**：
  - `apps/im-server/src/identity.ts`（`operation`、`deviceBrowser`、`deviceCancel`、`checkTransferRecipient`、`deviceAcceptPairing` 全部 5 类 `409` 绑定错误均使用结构化 `{ code, message }`）
- **Web / Desktop 前端**：
  - 新增 `src/IM/frontend/src/features/settings/nodes/use-instant-runtime-controller.ts`（Web 与 Desktop 共用的单源按字段即时设置控制器）
  - `src/IM/frontend/src/features/settings/nodes/node-runtime-settings-section.tsx`（接入共享控制器，移除 `selectedRuntimes` / `approvalModel` 的 `useState + useEffect` 缓存回抄）
  - `src/IM/frontend/src/desktop/use-desktop-local-node.ts`、`src/IM/frontend/src/desktop/desktop-local-node-helpers.ts` 与 `src/IM/frontend/src/desktop/desktop-local-node-detail-sections.tsx`（新壳发局部 PATCH、旧壳自动回退全量载荷、接入共享控制器与三层派生 `draftOverride ?? pendingOverride ?? queryData`）
  - `src/IM/frontend/src/features/chat/bind-confirm-page.tsx`（复用 `readWireError` 读取结构化 `code`，优先按 `DEVICE_BINDING_ERROR_CODES` 判定终态并保留旧版文本兜底）
- **iOS 原生客户端**：
  - `src/IM/ios/NanoIM/Features/Me/SettingsPresentation.swift`（`settingsError(_:)` 优先按生成的 `DeviceBindingErrorCodeContract` / `api.code` 映射设备绑定终态文案，保留 `api.detail` 兜底兼容旧版 IM）

### 既有约束

- 跨包依赖红线（`AGENTS.md` / `tests/contract/test_runtime_dependency_contract.py`）：`src/IM/frontend`、`apps/im-server`、`apps/node`、`apps/desktop` 仅通过 `@nano/product-contracts` 共享契约，不跨包相对路径导入。
- 壳协议与生成契约一致性：`pnpm run check:client-contracts` 强制执行 `compareDesktopShellProtocol`、`compareDesktopShellProtocolBaseCompatibility` 与跨端生成产物新鲜度校验；修改 `desktop-local-wire.ts#config` 必须同步递增双端 `DESKTOP_SHELL_PROTOCOL` 并执行 `--ack-shell-protocol`。
- 生产源码大小门禁（`scripts/check_source_size.py`）：所有受改非存量生产源码文件必须 ≤ 800 行；新增测试文件 ≤ 400 行。
- 行为不变与向后兼容：全量载荷调用方、旧版 Desktop 壳（macOS `shellProtocol < 17` / Windows `shellProtocol < 18`）与旧版 IM 服务端（仅返回字符串 `detail`）均须继续正常工作，不破坏既有本地 YAML 配置格式。

### 可复用能力

- **Node 常驻桥接 `updateRuntimeSettings`**（`apps/node/src/local-node-service.ts:379` 与 `packages/product-contracts/src/desktop-local-wire.ts:251`）：**直接复用**。`desktopBridgeRequests.updateRuntimeSettings` 与 `local-node-service.ts` 已原生支持可选字段局部更新。
- **Desktop 壳协议探针 `getDesktopShellProtocol()`**（`src/IM/frontend/src/desktop/desktop-context.ts:224`）：**直接复用**。前端可根据宿主注入的 `shellProtocol` 决定发局部 PATCH 还是对旧壳回退全量载荷。
- **IM 结构化错误信封与解码器**：`ImHttpErrorDetail` + `readWireError`（`packages/product-contracts/src/im-http-error.ts:28-52`）、`IdentityError`（`apps/im-server/src/identity.ts:90`）、`CLIENT_CONTRACT_ENUM_SPECS`（`packages/product-contracts/src/client-parity.ts:36`）及 iOS `APIError`（`CommonModels.swift:208`）：**直接复用**。
- **既有回归测试套件**：`runtime-regression-guards.test.tsx`、`runtime-concurrency-guards.test.tsx`、`bind-confirm-page.test.tsx`、`desktop-workspace.test.tsx`、`local_bridge_fast_path.rs`、`local_bridge_receipt_safety.rs`、`apps/im-server/tests/identity.test.ts` 与 `apps/node/tests/`：**复用并扩展**。

### 相关历史

- `feat-1188-calm-commercial-palette`（`#984`）：引入 `/bind/confirm` 失效恢复与临时 `503` 重试/取消体验，曾因遗漏后端 `409` 返回码而返工。
- `feat-1202-consumer-settings-ux`（`#1024`）与 `feat-1207-engine-brand-ux`（`#1025`）：将节点执行引擎与安全审核模型升级为即时生效开关，暴露出 Web/Desktop 双写状态机乱序覆写与 Desktop 本机全量覆写契约的深层缝隙；三叠已于 `47604671d` 合入 `develop`。

## 架构总览

```mermaid
flowchart LR
  subgraph Contracts["@nano/product-contracts"]
    C1["DesktopLocalConfigInput\n(局部可选字段 + 非空 refine)\n+ shell_protocol 16->17 / 17->18"]
    C2["DEVICE_BINDING_ERROR_CODES (5 项)\n+ CLIENT_CONTRACT_ENUM_SPECS"]
  end

  subgraph Frontend["Web & Desktop Frontend"]
    Ctrl["useInstantRuntimeController\n按字段槽位(engines/guardrail)\ndraft ?? pendingOverride ?? queryData"]
    WebUI["NodeRuntimeSettingsSection"]
    DeskHook["useDesktopLocalNode\n(新壳局部 PATCH / 旧壳全量兜底)"]
    BindUI["BindConfirmPage\n(readWireError + code 优先)"]
    WebUI --> Ctrl
    DeskHook --> Ctrl
  end

  subgraph DesktopNode["Desktop Rust Host & Node Local Admin"]
    Rust["node_lifecycle.rs + local_bridge.rs\nOption<Value> 透传 + 局部收敛检查"]
    Admin["apps/node/src/local-admin.ts\n!== undefined 局部合并 + 局部桥接"]
    Daemon["apps/node/src/local-node-service.ts\n(既有局部 PATCH)"]
    Rust --> Daemon
    Rust --> Admin
  end

  subgraph IM["IM Server & iOS"]
    Id["apps/im-server/src/identity.ts\n全部 5 类 409 -> {code, message}"]
    iOS["GeneratedContracts.swift +\nSettingsPresentation.swift"]
  end

  C1 --> DeskHook
  C1 --> Rust
  C1 --> Admin
  C2 --> Id
  C2 --> BindUI
  C2 --> iOS
  DeskHook --> Rust
  BindUI --> Id
  iOS --> Id
```

- **改前**：Desktop 本机设置强制整包提交 `worker_runtimes + tool_approval_model + environment`，缺省 `tool_approval_model` 会被清空、`runtime_settings_converged` 与 `local-admin` 不支持局部载荷；Web/Desktop 各自用 `useState + useEffect` 抄写缓存，且 Desktop 未将 `503 runtime_settings_bridge_receipt_lost` 识别为不确定错误；设备绑定 `409` 无结构化错误码，前端与 iOS 各自匹配英文字符串。
- **改后**：Desktop 本机全链路原生支持按字段局部 PATCH，同步提升壳协议并在前端对旧壳安全兜底；Web/Desktop 共享按字段槽位的单源即时控制器，彻底移除 `useEffect` 缓存回抄并正确处理 `503 receipt_lost`；5 类设备绑定 `409` 均携带共享结构化 `code`，同时生成至 Swift / Rust 契约并保持旧版文本兜底。

## 关键决策

### 决策 1：Desktop 本机保存契约就地演进为局部 PATCH，同步提升 `shell_protocol` 并在前端对旧壳做全量兜底
- **理由**：`desktopBridgeRequests.updateRuntimeSettings` 与 `local-node-service.ts` 已原生支持局部更新；就地放宽 `DesktopLocalConfigInput` 并加非空 `.refine(...)`，同步按契约门禁提升 `DESKTOP_SHELL_PROTOCOL`（macOS `16 → 17`、Windows `17 → 18`）与 `--ack-shell-protocol` 刷新指纹，让新壳按安装包升级路径演进；同时前端通过 `getDesktopShellProtocol()` 判断宿主代数，若遇到未升级的旧壳（macOS `< 17` / Windows `< 18`），自动回退发送全量载荷并保留旧壳的跨字段不确定锁，避免热切换期间触发旧壳 `admin_config_input` 校验拒绝。
- **拒绝备选**：新增第二套 `/desktop/v1/local-node/runtime-settings` HTTP 路由（导致双写入口与冗余维护），或直接不升壳协议绕过门禁（会触发 `check:client-contracts` 阻断并破坏旧壳热更新）。
- **风险**：Rust 与 Node 侧必须全路径保持「键缺失 = 保留现值、显式 `null` = 清除审核模型」的一致性，并在快路径收敛检查 `runtime_settings_converged` 与 CLI 路径 `updateLocalNodeConfig` 均补齐对应单测。

### 决策 2：提取按字段独立槽位的共享 `useInstantRuntimeController`，采用三层派生消除 `useState + useEffect` 双写
- **理由**：将 `engines` 与 `guardrail` 拆为两个独立瞬态槽（各自持有 `pendingOverride`、`error`、`uncertain`、`failedTarget`），显示值由纯派生 `draftOverride ?? pendingOverride ?? queryData` 产生，彻底移除对即时项的 `useState` 镜像和 `useEffect` 回抄。每次写入在 `onMutate` 内 `cancelQueries` 并递增 `epoch`，任何成功回执利用权威快照同步核销同字段及兄弟字段的 `uncertain` 态；错误分类统一将 `runtime_settings_bridge_receipt_lost`（HTTP 503）、`runtime_settings_bridge_timeout`、`runtime_settings_timeout`、`408`/`504` 与无状态网络错归为不确定错误。
- **拒绝备选**：继续在 Web 和 Desktop 两处各写一套 `useState + useEffect` + 单一 `syncTarget`（两个卡片错误会互相覆盖，且维护双份竞态补丁）。
- **风险**：Desktop 在 `!canInstantApply`（停机或存在未保存 `envVars`）时编辑引擎/审核模型需落入 `draftOverride` 随底部保存栏一起提交；在 `DesktopLocalSaveBar` 保存成功或点击「放弃修改」、以及 `nodeId`/`userId`/`inspectionScope` 切换时必须递增 `epoch` 并清空瞬态覆盖，防止跨节点/跨工作区串态。

### 决策 3：全部 5 类设备绑定 `409` 收口至 `DEVICE_BINDING_ERROR_CODES` 并注册入 `CLIENT_CONTRACT_ENUM_SPECS`
- **理由**：通过 `packages/product-contracts/src/im-device-http.ts` 定义全部 5 个错误码并注册到 `client-parity.ts` 的 `CLIENT_CONTRACT_ENUM_SPECS`，`generate-client-contracts.ts` 将自动产出强类型的 `DeviceBindingErrorCodeContract` 至 `GeneratedContracts.swift` 和 `generated_contracts.rs`；IM 服务端 5 类抛出点统一复用 `IdentityError(409, { code, message })`（保留既有英文 `message` 兼容旧端与旧测试）；前端 `bind-confirm-page.tsx` 直接复用 `readWireError` 解码错误体并按 `code` 分流，iOS `SettingsPresentation.swift` 优先匹配 `api.code` 并保留 `api.detail` 兜底。
- **拒绝备选**：仅接入其中 3 个常量留 2 个死常量，或不注册 `CLIENT_CONTRACT_ENUM_SPECS` 而在 Swift 手写字符串字面量。
- **风险**：若外部调用方对 IM 409 的 `detail` 做严格 `typeof detail === "string"` 假定，需核对现有单测与客户端解码器（经 Gate 2 核查，`imHttpError` schema、iOS `SessionErrorDecoder` 与现有 IM 测试均原生兼容 `{ code, message }`）。

## 接口与数据流

### 1. Desktop 本机配置局部 PATCH 契约与 Rust / Node 合并规则

1. **契约 schema**（`packages/product-contracts/src/desktop-local-wire.ts`）：
   - `config`：`worker_runtime?: WorkerRuntime`、`worker_runtimes?: WorkerRuntime[]`、`proxy?: DesktopProxyConfigInput`、`tool_approval_model?: string | null`、`environment?: DesktopEnvVar[]`、`confirm_restart?: boolean`。
   - `.refine(...)` 要求至少存在一个可配置字段（`worker_runtime !== undefined || worker_runtimes !== undefined || proxy !== undefined || tool_approval_model !== undefined || environment !== undefined`），显式拒绝空对象 `{}`。
   - `DESKTOP_SHELL_PROTOCOL`（`packages/product-contracts/src/node-update.ts` & `desktop-shell-protocol.json`）：`desktop-darwin-arm64: 17`、`desktop-win32-x64: 18`，执行 `pnpm exec tsx scripts/generate-desktop-http.ts --ack-shell-protocol` 刷新指纹与 `apps/desktop/src/generated_desktop_local.rs`。
2. **Rust 宿主快路径、非空校验与局部收敛检查**（`apps/desktop/src/host_server/node_lifecycle.rs` & `local_bridge.rs`）：
   - 非空载荷显式校验：因 Zod `.refine(...)` 不会被 `z.toJSONSchema` 下沉到 `generated_desktop_local.rs` 的 `admin_config_input`，Rust `handle_local_config` 在调用 `LocalAdminCommand::Config.valid_input(&body)` 的同时，须显式校验 `body` 至少包含 5 个可配置字段之一（`worker_runtime` / `worker_runtimes` / `proxy` / `tool_approval_model` / `environment`），否则立即返回 `Invalid local-admin Config request`（既不走桥接也不拉起 CLI 子进程）。
   - `eligible_fast_path`：`body.get("proxy").is_none() && (body.get("worker_runtimes").is_some() || body.get("tool_approval_model").is_some()) && !(body.get("worker_runtime").is_some() && body.get("worker_runtimes").is_none())`（仅传旧单值 `worker_runtime` 时回落 CLI `local-admin` 路径，绝不静默丢弃）。
   - `update_runtime_settings_local_bridge` 接收 `worker_runtimes: Option<Value>`、`tool_approval_model: Option<Value>`、`environment: Option<Value>`，仅当 `Some(v)` 时写入 JSON 对象（`Some(Value::Null)` 显式写出 `"tool_approval_model": null`，`None` 省略键）。
   - `runtime_settings_converged(&body, &inspect_body)` 改为按请求体实际存在的键做局部收敛比对：
     - `body.get("worker_runtimes")`: 存在时比较规范化集合；缺省跳过。
     - `body.get("tool_approval_model")`: `Some(Value::Null)` 或空白串时要求 `inspect` 为 `None`；`Some(Value::String(s))` 时要求匹配 `s`；`None`（键缺失）跳过。
     - `body.get("environment")`: 存在时比较环境变量集合；缺省跳过。
     - 若上述三者均未出现在 `body` 中（无可比较字段），返回 `false`。
   - 更新 `apps/desktop/src/host_server/tests/local_bridge_fast_path.rs:390`：将非法载荷用例改为 `{}` 并显式断言宿主校验层直接返回 `Invalid local-admin Config request`（不依赖无 bundle 时的泛化 500），并新增 `{ "worker_runtimes": ["dsh"] }`、`{ "tool_approval_model": "deepseek:chat" }`、`{ "tool_approval_model": null }` 及局部 PATCH 丢回执收敛单测。
3. **Node 本地管理局部合并**（`packages/product-contracts/src/desktop-local.ts` & `apps/node/src/local-admin.ts`）：
   - `mergeDesktopEnvironment(existing, proxy, userEnvironment?)`：当 `userEnvironment === undefined` 时保留 `existing` 中的全部非代理管理用户变量，并按 `proxy`（若有）合并代理键；当 `userEnvironment` 为数组时沿用既有覆盖语义。
   - `updateLocalNodeConfig`：
     - `environment === undefined && proxy === undefined` → 保留 `config.value.gateway?.environment` 不变，`envChanged = false`。
     - `worker_runtimes === undefined && worker_runtime === undefined` → 保留现有 `config.enabledWorkerRuntimes()` 与 `config.value.gateway?.worker_runtime`，绝不重置为 `['dsh']`。
     - `tool_approval_model === undefined` → 保留 `config.value.llm.tool_approval_model`；`null` 或空白串 → `delete nextLlm.tool_approval_model`；非空串 → 写入。
     - 调 `requestBridgeUpdateRuntimeSettings` 与 `confirmRuntimeSettingsConverged` 时仅透传本次请求包含的字段：以 `input.update.worker_runtimes !== undefined || input.update.worker_runtime !== undefined` 判定是否传递已归一化的 `worker_runtimes`（兼容旧单字段 `worker_runtime` 回落 CLI 路径），以 `input.update.tool_approval_model !== undefined` 判定是否传递 `tool_approval_model`。

### 2. 单源按字段即时设置控制器（`useInstantRuntimeController`）

```mermaid
sequenceDiagram
  participant User
  participant View as Web / Desktop View
  participant Ctrl as useInstantRuntimeController
  participant QC as TanStack Query Cache
  participant API as Web PATCH / Desktop Local PATCH

  User->>View: 拨动引擎开关 / 切换审核模型
  View->>Ctrl: submit({ target: "engines" | "guardrail", patch, optimistic })
  Ctrl->>QC: cancelQueries(queryKey) & epoch++
  Ctrl->>View: 派生显示 = draftOverride ?? pendingOverride[target] ?? queryData
  Ctrl->>API: 仅发送该 target 的字段（旧壳自动回退全量）
  alt 200 OK
    API-->>Ctrl: 权威完整快照 (worker_runtimes + tool_approval_model)
    Ctrl->>QC: setQueryData(最新快照)
    Ctrl->>Ctrl: 清除本字段 pendingOverride，并按快照联动核销另一字段 uncertain/error
  else 明确拒绝 (4xx/5xx 非超时、非 receipt_lost)
    API-->>Ctrl: rejection
    Ctrl->>Ctrl: 仅清除本字段 pendingOverride，记录本字段 error + failedTarget
  else 不确定错误 (断网/408/504/runtime_settings_timeout/bridge_timeout/503 bridge_receipt_lost)
    API-->>Ctrl: uncertain
    Ctrl->>Ctrl: 标记本字段 uncertain（不回退伪断言），触发带 epoch 校验的 refetch()
  end
```

- **共享不确定错误判定**：统一纳入 `runtime_settings_bridge_receipt_lost`（HTTP 503）、`runtime_settings_bridge_timeout`、`runtime_settings_timeout`、HTTP `408` / `504` 以及无 HTTP 状态码的传输错误（`TypeError: Failed to fetch` / aborted）。
- **跨字段锁策略与测试对齐**：
  - Web 远端节点与支持局部 PATCH 的新 Desktop 壳（macOS `shellProtocol >= 17` / Windows `shellProtocol >= 18`，测试未显式注入旧 `shellProtocol` 时默认视为新壳）：两字段请求载荷正交，任一字段进入 `uncertain` 时不阻断另一字段操作，另一字段成功后用权威快照同步核销前者的 `uncertain` 状态；同时同一字段在 `reconciling` 期间保持按钮禁用避免双发。
  - 旧 Desktop 壳（显式注入 `shellProtocol` 低于阈值时）：回退全量载荷，并保留跨字段 `uncertain` 锁定直到重新核对完成。
  - 相应更新 `runtime-concurrency-guards.test.tsx` 的 `C1` / `C2`：断言新壳下 Desktop 仅发送局部 PATCH（`{ worker_runtimes }` 不含 `tool_approval_model`、`{ tool_approval_model }` 不含 `worker_runtimes` / `environment`）、保留并发 `CUSTOM_FLAG=1`、正确处理 `503 runtime_settings_bridge_receipt_lost` 与手动「重新核对」，并额外增加旧壳 `shellProtocol: 16` 的回退守卫用例。
- **Desktop 三层派生与重置边界**：
  - `effectiveRuntimes = draftRuntimes ?? ctrl.engines.pendingOverride ?? serverRuntimes`
  - `effectiveApproval = draftApproval ?? ctrl.guardrail.pendingOverride ?? serverApproval`
  - `DesktopLocalSaveBar` 保存成功或放弃修改、以及 `nodeId`/`userId`/`inspectionScope` 变化时，递增 `epoch`、取消在途查询并清空全部 `draftOverride` 与 `pendingOverride`。

### 3. 设备绑定结构化错误码闭环

1. **共享定义与代码生成**：
   - `packages/product-contracts/src/im-device-http.ts` 导出 `DEVICE_BINDING_ERROR_CODES`（5 个枚举值）与 `DEVICE_BINDING_ERROR_CODE_VALUES` 数组：
     - `binding_invalid_or_expired`
     - `binding_account_locked`
     - `binding_already_committed`
     - `binding_transfer_pa_not_allowed`
     - `binding_transfer_active_member_required`
   - `packages/product-contracts/src/client-parity.ts` 将 `DeviceBindingErrorCodeContract` 注册进 `CLIENT_CONTRACT_ENUM_SPECS`，运行 `pnpm exec tsx scripts/generate-client-contracts.ts` 生成至 `src/IM/ios/NanoIM/Client/GeneratedContracts.swift`、`apps/desktop/src/generated_contracts.rs` 并刷新 `NativeHTTPValidation.js`。
2. **IM 服务端全量接入**（`apps/im-server/src/identity.ts`）：
   - `operation()`（L2039）、`deviceBrowser()`（L2176、L2188）、`deviceAcceptPairing()`（L2658）→ `IdentityError(409, { code: DEVICE_BINDING_ERROR_CODES.invalidOrExpired, message: "binding operation invalid or expired" })`
   - `deviceBrowser()`（L2178）→ `IdentityError(409, { code: DEVICE_BINDING_ERROR_CODES.accountLocked, message: "receiving account already fixed" })`
   - `deviceBrowser()`（L2180）、`deviceCancel()`（L2211）→ `IdentityError(409, { code: DEVICE_BINDING_ERROR_CODES.alreadyCommitted, message: ... })`
   - `checkTransferRecipient()`（L2217）→ `IdentityError(409, { code: DEVICE_BINDING_ERROR_CODES.transferPaNotAllowed, message: ... })`
   - `checkTransferRecipient()`（L2220）→ `IdentityError(409, { code: DEVICE_BINDING_ERROR_CODES.transferActiveMemberRequired, message: ... })`
3. **Web 与 iOS 消费**：
   - `bind-confirm-page.tsx` 使用 `@nano/product-contracts/im-http-error` 的 `readWireError()` 解析 `{ code, message }`；优先按 `DEVICE_BINDING_ERROR_CODES` 判定终态、账号不符与已提交不可取消，缺失 `code` 时保留旧版文案回退。
   - `SettingsPresentation.swift` 优先按 `DeviceBindingErrorCodeContract(rawValue: api.code)` 映射本地化提示，缺失 `code` 时保留原 `api.detail` 兜底。

## 五端对齐矩阵

| 平台 | 处置方式 | 说明与验证投影 |
|---|---|---|
| `Web` | `shared` | 共享前端接入 `useInstantRuntimeController` 与 `DEVICE_BINDING_ERROR_CODES`（经 `readWireError`），覆盖节点详情页与 `/bind/confirm`；由 Vitest 并发/回归套件、`tsc -b` 与 `vite build` 验证（投影至 M1）。 |
| `Desktop (macOS)` | `native-sync` | 同步提升 `desktop-darwin-arm64` `shell_protocol`（`16 → 17`），更新 Rust 宿主 `node_lifecycle.rs`、`local_bridge.rs`、生成产物 `generated_desktop_local.rs` / `generated_contracts.rs` 及共享前端 `use-desktop-local-node.ts`（含旧壳 `< 17` 回退守卫）；由 Rust `cargo test`、前端 Desktop 套件与 `check:client-contracts` 验证（投影至 M1）。 |
| `Desktop (Windows)` | `native-sync` | 同步提升 `desktop-win32-x64` `shell_protocol`（`17 → 18`），与 macOS 共用 Rust 宿主与前端逻辑（含旧壳 `< 18` 回退守卫）；由同一批 Rust 契约单测、`check:client-contracts` 与远端 Windows CI 验证（投影至 M1）。 |
| `iOS` | `native-sync` | 经 `CLIENT_CONTRACT_ENUM_SPECS` 生成 `DeviceBindingErrorCodeContract` 至 `GeneratedContracts.swift` 并刷新 `NativeHTTPValidation.js`；更新 `SettingsPresentation.swift` 优先按 `api.code` 映射设备绑定终态文案（保留 `api.detail` 兜底）；由 `check:client-contracts` 与远端 iOS CI 验证（投影至 M1）。 |
| `Node (macOS / Windows / Linux)` | `native-sync` | 更新 `mergeDesktopEnvironment` 与 `apps/node/src/local-admin.ts` 按 `!== undefined` 局部合并配置并局部透传桥接参数；由 `packages/product-contracts` 与 `apps/node` 单测验证（投影至 M1）。 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 编组 1（独立代码与跨端契约集成审查） | 1. Desktop 本机局部 PATCH 是否在契约、壳协议门禁、Rust 快路径/收敛检查、Node `local-admin` 与旧壳兜底全链路闭合？<br>2. `useInstantRuntimeController` 是否彻底消除 Web/Desktop 即时项 `useState + useEffect` 双写、正确分类 `503 receipt_lost` 并通过可控 Promise 并发/草稿切换回归？<br>3. 5 类 `DEVICE_BINDING_ERROR_CODES` 是否在 IM、生成契约、Web 与 iOS 完整闭合且兼容旧版字符串错误？<br>4. 契约生成一致性、800 行源码门禁、文档与依赖边界是否全部通过？ | `change-code-review`（Stage 4 独立审查，含 `corrected-delta` 核对） | 核对 `origin/develop..HEAD` 完整 diff、`pnpm --filter @nano/product-contracts test/typecheck`、`check:client-contracts`、Node/IM 测试、Rust `cargo test`、Vitest 并发/回归套件、`tsc -b` / `vite build` 及 `check_source_size.py` / `docs-check` 原始命令输出。 |

**关键旅程录屏**: 不录。依据：本 unit 为纯内部契约与状态机重构，不改变任何用户可见视觉布局、页面流程或交互形态，按 `docs/development/change-workflow.md` 无需录屏。

## 契约层增量 (delta-spec)

- `docs/specs/im/desktop-client.md`：**no spec delta**。既有条款已明确「拨动执行引擎即时开关或切换独立 AI 安全与隐私把关模型时直接免重启生效且不干扰尚未保存的环境变量草稿」及壳协议升级机制（L70），本次是将既定保证下沉为契约与宿主级局部 PATCH 实现。
- `docs/specs/im/agents-nodes.md`：**no spec delta**。既有条款已涵盖节点运行时免重启局部更新与设备绑定确认/取消/终态恢复行为，本次为结构化错误码与状态机收敛重构，用户可见行为保持不变。

## 风险与回退

- **风险 1：旧版 Desktop 原生壳（macOS `shellProtocol = 16` / Windows `17`）在升级过渡期加载新版前端包**  
  - 缓解：双保险——`DESKTOP_SHELL_PROTOCOL` 提升确保正式发布走原生壳升级，且前端 `useDesktopLocalNode` 按 `getDesktopShellProtocol()` 对旧壳自动回退全量载荷，避免旧壳 `admin_config_input` 报错。
- **风险 2：Desktop 在停机或存在未保存环境变量草稿时切换引擎/审核模型**  
  - 缓解：采用 `draftOverride ?? pendingOverride ?? queryData` 三层派生，草稿态下修改写入 `draftOverride` 随底部保存栏一并提交，保存/放弃或切换作用域时统一清空瞬态。
- **回退方案**：无持久化 YAML / SQLite 格式变更，若发现异常可直接 `git revert` 对应合并提交，零数据迁移成本。

## 一次性部署迁移

无。

## Runbook for Reviewer

无常驻服务。全部关键路径通过跨包契约单测、Node/IM 服务端测试、Rust 宿主测试、前端可控 Promise 并发测试与契约生成校验直接验证：

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 无常驻服务 | — | — | — |

**Review 驱动方式**: 在 `.worktrees/refactor-1258-runtime-state-and-contracts` 根目录执行：
1. `pnpm --filter @nano/product-contracts build && pnpm --filter @nano/product-contracts typecheck && pnpm --filter @nano/product-contracts test && pnpm run check:client-contracts`
2. `pnpm --filter @nano/node test`（含 `local-admin` 局部合并与桥接透传测试）
3. `pnpm --filter @nano/im-server test`（含全部 5 类设备绑定 409 结构化 `code` 测试）
4. `cd apps/desktop && cargo test host_server`（含 `local_bridge_fast_path` 与 `local_bridge_receipt_safety` 局部 PATCH 测试）
5. `cd src/IM/frontend && npx vitest run --maxWorkers=3 src/features/settings/nodes/ src/desktop/ src/features/chat/bind-confirm-page.test.tsx && npx tsc -b && npx vite build`
6. `python3 scripts/check_source_size.py --base origin/develop --head HEAD && ./scripts/docs-check && python3 -m pytest tests/contract/test_runtime_dependency_contract.py -q`

**验收前置**: 无（本机已具备 Node/pnpm、Rust toolchain 与 Python 环境；iOS 原生 Xcode 测试由远端 GitHub Actions CI 覆盖）。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 契约局部 PATCH、去双写控制器与绑定错误码全链路重构 | 无 | A | `packages/product-contracts`（含 `desktop-shell-protocol.json`、`node-update.ts`、`client-parity.ts` 与全部生成产物）、`apps/desktop/src/host_server/`、`apps/node/src/local-admin.ts`、`apps/im-server/src/identity.ts`、`src/IM/frontend/src/features/settings/nodes/`、`src/IM/frontend/src/desktop/`、`src/IM/frontend/src/features/chat/bind-confirm-page.tsx`、`src/IM/ios/NanoIM/Features/Me/SettingsPresentation.swift` 及对应测试 | **[reviewer]** 全部用户侧不变性成立：Web 与 Desktop 节点即时开关引擎/切换审核模型互不覆写（含回执丢失、503 `receipt_lost` 与乱序并发）、并发环境变量草稿不丢失、设备绑定页按明确终态/账号不符/临时断网准确展示恢复入口且视觉交互零回退。<br>**[worker]** (1) `DesktopLocalConfigInput`（含非空 refine）、`DESKTOP_SHELL_PROTOCOL`（17/18）与 `check:client-contracts` 全绿；(2) Rust `node_lifecycle.rs` / `local_bridge.rs` 与 Node `local-admin.ts` / `mergeDesktopEnvironment` 通过缺省保留原值 vs 显式 `null` 清空、空 `{}` 拒绝及局部丢回执收敛单测；(3) `useInstantRuntimeController` 消除 Web/Desktop 即时项 `useState + useEffect` 缓存回抄，覆盖 `503 receipt_lost`、跨字段核销、草稿三层派生及旧壳回退全量载荷守卫测试；(4) 全部 5 类 `DEVICE_BINDING_ERROR_CODES` 在 IM、生成契约、Web（`readWireError`）与 iOS（`SettingsPresentation.swift`）闭合并通过结构化 `code` + 旧版文本兜底测试；(5) `tsc -b`、`vite build`、`cargo test`、Node/IM/contracts 测试、`check_source_size.py`（阻断 0 份）、`docs-check` 与依赖契约测试全部通过。 |
