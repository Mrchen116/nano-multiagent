# bugfix-857: 后台执行引擎探测、模型缓存、纯选择交互与无参 POST 契约修复 — 技术方案

> 对齐: incident.md v1

## Changelog

- 2026-12-03 (M1): 后台模型目录刷新与实时握手观察仅调用 `notifyImCapabilitiesChanged()` 通知 IM 失效能力缓存，不触发 `inspector.invalidate()`，避免误取消在途 `capabilities.resolve` 工具/Skill 检视。

## 现状分析

### 涉及范围

- **跨边界契约与代码生成**（`packages/product-contracts/src/`、`scripts/`）：
  - `im-http-routes.ts`、`im-http-wire.ts`、`im-json-operation.ts`、`native-http-validation.ts`：定义全部 IM HTTP 路由与发端编码约束，当前存在 12 条 `POST: 'optional-json'` 路由。
  - `im-control-http.ts`、`im-channel-http.ts`、`im-event-source-http.ts`、`im-chat-http.ts`、`im-identity-http.ts`：声明具体 HTTP 操作；其中 8 条操作（`controlHttp.refreshWorkers`、`channelHttp.reconnect`/`retryRemoval`、`eventHttp.rotate`/`retry`/`oauthStart`/`confirm`/`cancel`）未绑定 `empty` (`z.object({})`) body schema（其余 4 条 `wsTicket`、`joinConversation`、`createMemberResetLink`、`revokeInvite` 已要求并发送 `{}`）。
  - `desktop-local-wire.ts`：声明 Desktop 本机管理命令与 `LocalNodeBridge` RPC 协议（当前含 `local.ping`、`local.workers.refresh`、`local.runtime_settings.update`，缺少无阻塞读取运行中引擎目录快照的 `local.workers.snapshot`）。
  - `scripts/generate-client-contracts.ts` 与 `scripts/generate-desktop-http.ts`：生成 iOS `GeneratedContracts.swift` / `NativeHTTPValidation.js` 以及 Desktop `generated_contracts.rs` / `generated_desktop_http.rs` / `generated_desktop_local.rs`（统一由 `pnpm check:client-contracts` 校验）。
- **IM 服务端**（`apps/im-server/src/`）：
  - `server.ts`：Fastify 实例与 `preHandler` 契约校验（当前在 `preHandler` 区分 `'json'` 与 `'optional-json'`，而 Fastify 的 `contentTypeParser` 在其之前拦截了反代分块空 POST）。
  - `control-routes.ts`、`channels.ts`、`event-sources.ts`、`event-source-proposals.ts`、`identity-routes.ts`、`messaging.ts`：对应 12 条 POST 路由 handler（均不依赖裸空 body）。
- **执行节点与 DSH 适配层**（`apps/node/src/`、`apps/node/tests/`、`packages/dsh-integration/src/`）：
  - `apps/node/src/lifecycle.ts`：`launchd` plist 生成与 `applyGatewayEnvironment()` 启动环境注入。
  - `apps/node/src/local-admin.ts`：`DEFAULT_SERVICE_PATH`、`probeDesktopWorkers()`、`inspectConfiguredLocalNode()`、`refreshLocalNodeWorkers()`。
  - `apps/node/src/local-bridge.ts` & `apps/node/src/main.ts`：常驻节点本机桥接、`refreshWorkerCatalogAndBroadcast()` 与启动时后台预热刷新。
  - `apps/node/src/worker-models.ts`：`WorkerModelCatalogManager`（含 `persist()`）、`writeWorkerModelsCache()` 与目录合并投影。
  - `apps/node/tests/worker-models-bridge.test.ts`（及 `apps/node/tests/` 全量审计）：单测 `ownerRoot` 隔离。
  - `packages/dsh-integration/src/local-workers/cli-environment.ts` & `drivers.ts`：CLI Worker 进程环境继承与拉起。
- **Web / Desktop 前端与原生契约产物**（`src/IM/frontend/src/`、`apps/desktop/src/`）：
  - `features/settings/agents/im-agent-config-api.ts`、`event-sources-api.ts`：8 条无参 POST 调用方统一传 `body: {}`。
  - `features/settings/agents/worker-policy-field.tsx`：移除默认模型覆盖与允许模型白名单的两处手填模型 ID 输入框，改为按实时探测目录（`models.length > 0`）驱动的纯选择、历史失效项清理、不可用原因与刷新入口，并清理残留文案与空目录切白名单死胡同。
  - `desktop/desktop-local-computer-card.tsx`：消费运行中 Gateway 实时快照与 `restart_required` 标注；仅在用户实际修改草稿 `PATH` 时才预览新 `PATH` 探针，不再在任意 `dirty` 编辑态下覆写运行中节点快照。
  - `apps/desktop/src/generated_desktop_http.rs` & `generated_desktop_local.rs`：随 `desktop-local-wire.ts` 同步重新生成。
- **iOS 原生客户端**（`src/IM/ios/`）：
  - `NanoIM/Client/IMHTTPRoute.swift`、`NanoIM/Client/GeneratedContracts.swift`、`NanoIM/Resources/NativeHTTPValidation.js`、`Tests/SessionTests.swift`：移除 `.optionalJSON`，所有 IM JSON POST 路由统一按 `.json` 强校验（`IMClient.swift` / `UserStream.swift` / `SettingsModels.swift` 已全部发 `{}`）。
  - `NanoIM/Features/Agents/AgentWorkerPolicyView.swift`：同步移除默认模型与白名单的两处手填模型 ID `TextField`，为二级模型页 `AgentWorkerRuntimeModelsView` 透传实时目录与刷新回调，并补齐无目录刷新态与 `!isRestricted` 下历史失效 `default_model` 展示/清理通路。

### 既有约束

- **架构红线（`AGENTS.md` / `SPEC.md`）**：PA / Channels / IM 不得 import DSH；节点与 DSH 维持 stdio 通信；所有跨边界 HTTP 与本机桥接契约继续以 `packages/product-contracts` 为单一真源。
- **用户已确认约束（`incident.md`）**：
  - 不在 `apps/im-server` 为旧版客户端增加空 `Content-Type` 兼容解析器，直接按严格 JSON POST 契约收口。
  - 彻底移除 Web 与 iOS 界面上全部“手动输入模型 ID”输入框（不折叠、不留高级手填入口）。
- **必须保住的原功能不变量**：常规能力读取零阻塞秒回；`worker-models-cache.json` 仍由节点单写者原子持久化；常规派发默认省略模型以跟随引擎默认；节点引擎与审批模型在线更新维持免重启热生效；SingleThread 模式与主会话 Prompt Cache Prefix 保持不变。
- **Context 与随包内置 Skill 影响判断**：本次不改变主会话系统提示词结构、`delegate_worker` 工具 schema、动态引擎摘要格式或 `packages/personal-assistant/assets/skills/` 内容，仅修复节点上报目录数据的真实性；因此模型可见上下文格式与缓存前缀无结构变化，无需同步随包内置 Skill。

### 可复用能力

- **沿用并收紧**：`packages/product-contracts` 的 `imJsonOperation`、`fetchImHttp`、`scripts/generate-client-contracts.ts`、`scripts/generate-desktop-http.ts`、`LocalNodeBridge` 帧协议、`applyGatewayEnvironment()` 的启动 `PATH` 注入机制（已有 `/Applications/CuaDriver.app/Contents/MacOS` 注入先例）、`WorkerModelCatalogManager` 单飞刷新与 `cached` 容错回退。
- **改**：抽出共享 POSIX `buildServicePath` 供 `lifecycle.ts`、`local-admin.ts` 与 `main.ts` 共用，消除重复硬编码与 `probeEnv` PATH 覆写；扩展 `LocalNodeBridge` 增加只读 `local.workers.snapshot`；在 `local-admin.ts` 抽出运行中目录与本机探针交叉标注函数供 `inspect` 与 `refresh` 共用；简化 `worker-policy-field.tsx` 与 `AgentWorkerPolicyView.swift` 的无目录分支。
- **不用**：不引入额外的后台轮询定时器刷新模型（仅启动一次非阻塞 stale-while-revalidate + 显式手动刷新 + 实时会话握手观察），避免增加常驻开销；不修改仅运行在 `127.0.0.1` Axum 上的 `desktop-http.ts` 本地认证路由以控制改动面。

### 相关历史

- `feat-845`（`59eb2b965`）：引入多 Worker 开放、零 Token 探测缓存、单测 `worker-models-bridge.test.ts` 与界面手填模型 ID 兜底；本 unit 修复其单测隔离缺口、启动缓存自愈，并按新决定移除手填框。
- `feat-850`（`390268873`）：引入远端与 iOS 节点引擎管理及 `workers/refresh`；本 unit 修通公网刷新链路。
- `refactor-840`（`01a3a6d8c` / `d450dcd4f`）及 `feat-854`（`2b9308c50`）：建立 IM HTTP 契约校验并引入 12 条 `optional-json` POST 路由；本 unit 移除 `optional-json` 歧义态，使收发契约与反代传输形态彻底对齐。

## 架构总览

下图说明四项修复如何收口到同一条「单一真源」主链：节点启动统一服务 `PATH` 并后台自愈模型缓存（目录变化时主动广播失效 IM 缓存），本机卡片与远端页面都消费运行中节点真相，全部 IM JSON POST 经严格 `application/json` + `{}` 通过公网反代，Agent 界面仅从探测结果做纯选择。

```mermaid
flowchart LR
  subgraph Client["Web / Desktop / iOS"]
    UI["Agent / Node 设置页\n(纯探测列表选择, 无手填框)"]
    Card["Desktop 本机电脑卡片\n(优先读运行中节点快照)"]
    Wire["fetchImHttp / IMHTTPRoute\n(严格 POST: json + {})"]
  end

  subgraph Edge["公网反代 + IM Server"]
    Proxy["Cloudflare / cloudflared\n(HTTP/2 -> HTTP/1.1)"]
    IM["apps/im-server\n(仅接受 json, 无 optional-json)"]
  end

  subgraph Node["执行节点 (apps/node + dsh-integration)"]
    Path["buildServicePath\n(含 ~/.local/bin 等用户 CLI 目录)"]
    Bridge["LocalNodeBridge\n(local.workers.snapshot / refresh)"]
    Catalog["WorkerModelCatalogManager\n(启动自愈+变更广播 + 穿透 persist 写护栏)"]
    DSH["dsh-runtime / openCliWorker\n(继承统一 PATH 执行 CLI)"]
  end

  UI --> Wire --> Proxy --> IM
  IM -->|"node.workers.refresh / capabilities"| Catalog
  Card -->|"运行中优先"| Bridge --> Catalog
  Path --> Catalog
  Path --> DSH
```

## 关键决策

1. **彻底移除 IM HTTP 契约中的 `optional-json` 模式，12 条无参 POST 全部收口为严格 `json`（不留服务端兼容）**
   - **理由**：公网 Cloudflare/`cloudflared` 会将无 `Content-Type` 的空 POST 以 `Transfer-Encoding: chunked` 转给源站，触发 Fastify 在 `preHandler` 前直接返回 `415 FST_ERR_CTP_INVALID_MEDIA_TYPE`。移除 `optional-json` 并强制每个 JSON POST 绑定 `empty` (`z.object({})`) schema 后，TypeScript、Rust 与 Swift 在编译期和契约层即杜绝裸 POST；用户已明确按强制升级语义处理，无需在服务端留空头解析后门。
   - **拒绝备选**：在 Fastify 注册空 `Content-Type` 兼容解析器（用户明确拒绝，且会掩盖发端漏传 JSON body 的缺陷）；仅修 `workers/refresh` 一条路由（会留下其余 7 条已发裸 POST 的渠道/事件源路由继续在线上 415）。
   - **风险**：未升级的旧版 Web/Desktop/iOS 客户端在点击这 8 条原发裸 POST 的按钮时会继续 415，随新版本发布后统一恢复。

2. **用单一 `buildServicePath` 统一 `launchd` plist、Gateway 启动环境注入、本机探测器及在线/离线 `probeEnv`**
   - **理由**：即使旧机器上的 `launchd` plist 尚未重新安装，节点升级重启执行 `applyGatewayEnvironment()` 时也会自动把已存在的 `~/.local/bin`、`~/.npm-global/bin`、`~/.cargo/bin` 追加到 `process.env.PATH`（保留用户显式配置 `gateway.environment.PATH` 最高优先级），随后 `workerModelCatalog`（含 `main.ts` 与 `local-admin.ts` 停机回退的 `probeEnv`）、`RuntimeSupervisor` 与 `openCliWorker` 全链路继承同一份 `PATH`，确保“探测到即能调度”。
   - **拒绝备选**：仅在 `probeDesktopWorkers` 加 `~/.local/bin`（会导致探测显示可用、真实 `openCliWorker` 仍 `ENOENT` 失败）；依赖登录 shell `zsh -lc` 抓环境（启动慢、受用户 dotfiles 阻塞或错误影响）。
   - **风险**：若用户把 CLI 安装在非常规自定义目录，仍需在「环境变量 `PATH`」中显式配置，与既有能力兼容。

3. **Desktop 本机卡片在 Gateway 运行中统一以运行中节点目录为真相源，在读取与刷新两条路径均交叉标注 `restart_required`，且编辑态仅在 `PATH` 草稿真正变化时预览新路径**
   - **理由**：彻底消除 Desktop 子进程与 Gateway 进程 `PATH` 差异造成的“一页可用、一页未安装”分裂。在线 `inspectConfiguredLocalNode` 与在线委托 `refreshLocalNodeWorkers` 共用同一份 `restart_required` 交叉标注逻辑；且 `desktop-local-computer-card.tsx` 仅当草稿 `candidatePath !== savedPath` 时才调用 `probeDesktopWorkers(candidatePath)` 预览，勾选引擎或修改审批模型不会覆写运行中节点快照。
   - **拒绝备选**：仅改 `inspect` 不改 `refresh` 或保留 `dirty === true` 即触发 `probeDesktopWorkers`（任意表单改动或点刷新都会立即打掉运行中快照与 `restart_required` 提示）。
   - **风险**：`local.workers.snapshot` 增加一次本机 Unix socket/命名管道短超时（1s）只读查询，失败时平滑回退缓存读取，不阻塞本机卡片打开。

4. **节点启动对全部本机可用外部 CLI 执行一次非阻塞 stale-while-revalidate 后台刷新（变更时广播失效 IM 缓存），并让测试期生产目录写护栏穿透 `persist()`**
   - **理由**：
     - 启动预热覆盖所有已安装可用的外部 CLI（与 `WorkerModelCatalogManager.refresh()` 本身探测范围一致，包含尚未在节点设置勾选开放的已安装 CLI），让节点页在勾选开放前就能展示真实模型；单引擎异步执行且超时隔离，不阻塞启动。
     - `refreshWorkerCatalogAndBroadcast` 比较刷新前后目录快照，仅在目录实际变化时调用 `publishCatalogChange()`（显式手动刷新沿用始终广播语义），确保即使 `relay.start()` 早于后台探测连上 IM，IM 5 分钟能力缓存也会立即失效同步最新真实模型。
     - 测试期写护栏在 `WorkerModelCatalogManager.persist()` 入口与 `writeWorkerModelsCache()` 同步校验，避免被 `persist()` 内常规 I/O 容错 `.catch(() => {})` 吞掉，保证任何未隔离 `NANO_OWNER_CONFIG_ROOT` 的单测直接失败阻断。
   - **拒绝备选**：每次 `snapshot()` 同步重探（破坏零阻塞秒回不变量）；启动预热继续传 `notifyCatalogChanged = false`（IM 能力缓存最长滞留 5 分钟旧模型）；只在 `writeWorkerModelsCache` 内抛错而不改造 `persist()`（会被 `.catch(() => {})` 静默吞掉）。
   - **风险**：节点每次重启会对本机已安装的外部 CLI 并发执行一次零 Token 探测（约 1–2s 后台完成，单引擎超时隔离，单次失败保留原缓存不清空）。

5. **Web 与 iOS 同步彻底移除所有手填模型 ID 输入框，以“实时探测目录非空”驱动纯选择器，无目录时提供原位刷新与历史失效项清理**
   - **理由**：用户明确指出不在探测列表内的模型根本无法使用，不应提供手填框误导用户。以 `models.length > 0`（而非 `selectableDefaultOptions.length > 0`）区分“有探测目录”与“无探测目录”，确保存在历史已存 `default_model` 但当前无目录时仍完整展示原因、原位刷新按钮与历史项一键恢复默认入口；当无目录且无历史白名单时禁用「收紧为指定白名单」单选项避免空列表死胡同。
   - **拒绝备选**：把手动输入折叠进“高级”区域（用户明确拒绝）；以 `selectableDefaultOptions.length > 0` 判分支（有历史 `default_model` 时会吞掉不可用原因与刷新按钮）。
   - **风险**：若外部 CLI 未登录或本机暂未探测出模型，用户沿用「跟随引擎默认」直至点击刷新成功（符合用户预期且不阻塞常规派发）。

## 接口与数据流

### 1. IM HTTP 契约收口（`packages/product-contracts` + `apps/im-server` + Web / Desktop / iOS）

- `packages/product-contracts/src/im-http-routes.ts`：
  - 类型收窄为 `export type ImHttpRequestBody = 'none' | 'json' | 'binary';`（移除 `'optional-json'`）。
  - 全部 12 条原 `POST: 'optional-json'` 路由全部改为 `POST: 'json'`：
    - `/im/v1/nodes/:node_id/workers/refresh`
    - `/im/v1/agents/:agent_id/channels/:channel_id/actions/reconnect`
    - `/im/v1/agents/:agent_id/channel-removals/:channel_id/actions/retry`
    - `/im/v1/agents/:agent_id/event-sources/:source_id/rotate-token`
    - `/im/v1/agents/:agent_id/event-sources/:source_id/retry`
    - `/im/v1/agents/:agent_id/event-sources/:source_id/oauth/gmail/start`
    - `/im/v1/event-source-proposals/:proposal_id/confirm`
    - `/im/v1/event-source-proposals/:proposal_id/cancel`
    - `/im/v1/auth/ws-ticket`
    - `/im/v1/company/invites/:invite_id/revoke`
    - `/im/v1/company/members/:user_id/password-reset-link`
    - `/im/v1/conversations/:conversation_id/join`
- `packages/product-contracts/src/im-json-operation.ts`、`im-http-wire.ts`、`native-http-validation.ts` & `apps/im-server/src/server.ts`：
  - 移除 `'optional-json'` 分支；`imJsonOperation` 对 `Mode = 'json'` 强制要求传 `bodySchema`（无参动作统一传 `z.object({})`），从而让发端始终序列化 `'{}'` 并附带 `'Content-Type': 'application/json'`。
  - 为 8 条漏传 `bodySchema` 的操作补齐 `empty = z.object({})`：
    - `controlHttp.refreshWorkers`
    - `channelHttp.reconnect`、`channelHttp.retryRemoval`
    - `eventHttp.rotate`、`eventHttp.retry`、`eventHttp.oauthStart`、`eventHttp.confirm`、`eventHttp.cancel`
  - 同步更新 Web 调用点（`im-agent-config-api.ts`、`event-sources-api.ts`）传 `body: {}`（`wsTicket`、`joinConversation`、`createMemberResetLink`、`revokeInvite` 经核实已要求并发送 `body: {}`）。
  - 同步更新受影响的存量契约与服务端测试（`packages/product-contracts/tests/im-http-routes.test.ts`、`apps/im-server/tests/event-sources.test.ts`、`auth-email-recovery.test.ts`、`user-avatar.test.ts`、`contract-inventory-typescript.test.ts`、`worker-policy.test.ts`），并在 `apps/im-server` 新增真实 HTTP socket 回归测试覆盖 `Transfer-Encoding: chunked` 无 `Content-Type` 空 POST（预期 415 拒绝）与规范 `application/json` + `{}` POST（预期通过解析层）。
- 原生契约代码生成同步：
  - 运行 `scripts/generate-client-contracts.ts` 与 `scripts/generate-desktop-http.ts`（并经 `pnpm check:client-contracts` 验幂等），更新：
    - `src/IM/ios/NanoIM/Client/GeneratedContracts.swift`（12 条路由全部输出 `.json`）
    - `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`
    - `apps/desktop/src/generated_desktop_http.rs` 与 `apps/desktop/src/generated_desktop_local.rs`
  - `src/IM/ios/NanoIM/Client/IMHTTPRoute.swift` 移除 `.optionalJSON` case，并在 `src/IM/ios/Tests/SessionTests.swift` 等单测中按严格 JSON 构造请求。

### 2. 统一服务 PATH 与本机桥接快照（`packages/product-contracts` + `apps/node`）

- 新增共享辅助模块 `apps/node/src/service-path.ts`：
  - `buildServicePath(options?: { configuredPath?: string; basePath?: string; homeDir?: string; platform?: NodeJS.Platform; exists?: (dir: string) => boolean }): string`
  - POSIX 顺序：`configuredPath` 段 → `basePath` 段 → `/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin` → 存在的用户 CLI 目录（`~/.local/bin`、`~/.npm-global/bin`、`~/.cargo/bin`），去重保序。
  - 同步提供 `buildWorkerProbeEnv(environment?: Record<string, string>, baseEnv?: NodeJS.ProcessEnv): NodeJS.ProcessEnv`，在合并 `gateway.environment` 时保留由 `buildServicePath` 合成的 `PATH`，供 `apps/node/src/main.ts` 与 `apps/node/src/local-admin.ts`（停机离线刷新路径）共同复用，杜绝自定义 `PATH` 覆写掉系统与 `~/.local/bin` 目录。
  - `apps/node/src/lifecycle.ts`：`launchd` plist（`basePath` 留空，写入确定性系统+用户目录）与 `applyGatewayEnvironment()`（合并 `config.gateway?.environment?.PATH` 与当前 `process.env.PATH`，并保留 macOS `CuaDriver` 目录）共用 `buildServicePath`。
  - `apps/node/src/local-admin.ts`：`probeDesktopWorkers(candidatePath)` 复用 `buildServicePath`。
- `packages/product-contracts/src/desktop-local-wire.ts`：
  - `worker` schema 增加可选布尔字段 `restart_required: bool.optional()`（由 `scripts/generate-desktop-http.ts` 同步更新 Desktop Rust 生成校验器）。
  - `nodeAdminBridgeRequests` 新增 `workerSnapshot: localRequest('local.workers.snapshot', { ownerId: str })`；`localBridgeReplies` 新增 `workerSnapshot: z.object({ id, ok, result: z.object({ worker_runtimes: catalog }) })`。
- `apps/node/src/local-bridge.ts` & `apps/node/src/main.ts` & `apps/node/src/local-admin.ts`：
  - `LocalNodeBridgeOptions` 新增 `workerSnapshot?: () => Promise<WorkerRuntimeCatalogItem[]>`，`main.ts` 接入 `() => workerModelCatalog.snapshot()`。
  - `apps/node/src/local-admin.ts` 抽出共享辅助函数 `annotateRestartRequiredWorkers(liveCatalog, localProbes)`：以运行中节点目录为准，对其中 `available === false` 但本机探针发现可执行文件的引擎，保持 `available: false` 并标注 `restart_required: true` 及提示文案（`已检测到 · <path>（当前运行中的节点进程尚未加载该路径，重启节点后生效）`）。
  - `inspectConfiguredLocalNode()`（`live === true`）并发调用 `requestBridgeWorkerSnapshot`（1s 超时）与 `probeDesktopWorkers(workerPath)` 后经 `annotateRestartRequiredWorkers` 输出；`refreshLocalNodeWorkers()`（`live === true` 委托常驻节点刷新成功路径）同样经 `annotateRestartRequiredWorkers` 输出 `workers`，确保点击刷新不会丢失 `restart_required` 标注。

### 3. 启动缓存自愈与测试写护栏（`apps/node`）

- `apps/node/src/main.ts`：
  - `refreshWorkerCatalogAndBroadcast(notifyMode: 'always' | 'if-changed' | 'never' = 'never')`（原 boolean 调用点显式映射为 `'always'` / `'if-changed'`）：在 `'if-changed'` 模式下，记录刷新前快照（`beforeSnapshot`）与刷新后结果（`afterCatalog`），通过规范化序列化比对目录内容（各引擎 `available`、`resolved_path`、`model_probe_status`、`default_model`、`models`），**仅当发生实际变化时调用 `publishCatalogChange()`**。
  - 启动后台预热条件调整为：
    `items.some(item => item.runtime !== 'dsh' && item.available && (item.model_probe_status === 'unprobed' || item.model_probe_status === 'cached'))`
    并调用 `refreshWorkerCatalogAndBroadcast('if-changed')`：冷启立即可读旧缓存；探测成功后原子覆盖缓存，若目录相对冷启快照发生变化则立即广播 `node.capabilities.changed` 失效 IM 能力缓存；单引擎失败或超时保留原缓存不清空。
- `apps/node/src/worker-models.ts` & `apps/node/tests/`：
  - 新增 `assertSafeWorkerCacheOwnerRoot(ownerRoot: string)`：当 `process.env.VITEST` 为真且 `resolve(ownerRoot) === resolve(join(homedir(), '.nanoassistant'))` 时抛出明确错误（如 `TestHomeWriteGuardError`）。
  - 在 `writeWorkerModelsCache(ownerRoot, cache)` 入口调用 `assertSafeWorkerCacheOwnerRoot(ownerRoot)`，**同时在 `WorkerModelCatalogManager.persist()` 同步入口调用 `assertSafeWorkerCacheOwnerRoot(this.ownerRoot())`**（位于 `this.writeChain.then(...).catch(() => {})` 之前），确保未隔离测试在 `refreshLocalNodeWorkers()` / `WorkerModelCatalogManager.refresh()` / `observe()` 路径下直接抛错失败，而常规非护栏文件 I/O 失败仍由 `writeChain` 的 `.catch(() => {})` 吸收不毒化写链。
  - 修复 `apps/node/tests/worker-models-bridge.test.ts` 的 `baseNodeConfig(ownerRoot)` 补齐 `gateway.environment: { NANO_OWNER_CONFIG_ROOT: ownerRoot }`，并审计 `apps/node/tests/` 确认所有测试配置均已隔离。

### 4. 纯选择模型 UI（Web `worker-policy-field.tsx` + Desktop 本机卡片 + iOS `AgentWorkerPolicyView.swift`）

- **Web `src/IM/frontend/src/features/settings/agents/worker-policy-field.tsx`**：
  - **默认模型覆盖**（以实时探测列表非空 **`models.length > 0`** 判定，而非 `selectableDefaultOptions.length > 0`）：
    - 当 `models.length > 0`：渲染 `<select>`，包含「跟随引擎默认（`catalogDefaultModel`）」+ 实时探测模型选项；若历史已保存 `default_model` 不在当前探测列表内，在 `<select>` 内追加一条显式标示的失效历史选项（如 `已保存：<id>（不在当前可用列表中）`），允许切回默认或改选合法项。
    - 当 `models.length === 0`（节点离线 / CLI 未安装 / 探测失败 / 尚未探测）：**绝不渲染 `<input type="text">`**，原位展示具体原因 +「刷新可用模型」按钮（在线时可点）；若存在历史已保存的 `default_model`，同区展示一条明确的历史失效提示与一键「恢复跟随引擎默认」清除按钮。
  - **允许模型白名单**：
    - 移除 `customModelInputs` 状态与 `.im-worker-manual-add` 输入框及「添加」按钮；清理 `validateWorkerPolicyDraft` 中“或添加”的残留措辞。
    - 仅从实时探测模型列表勾选配置白名单；若历史已保存的白名单包含当前不在探测列表中的模型 ID，继续以带移除 `×` 按钮的只读失效标签展示便于清理；当 `models.length === 0 && !isRestricted` 时禁用「收紧为指定白名单」单选项并提示先刷新获取模型列表，避免切入空列表死胡同。
- **Desktop 本机卡片 `src/IM/frontend/src/desktop/desktop-local-computer-card.tsx`**：
  - 从 `inspect.environment` 解析 `savedPath`，`useEffect` 仅当 `dirty && candidatePath !== savedPath` 时才防抖调用 `probeDesktopWorkers(candidatePath)` 预览新路径；未改动 `PATH` 的编辑（如勾选引擎、修改审批模型或代理）保持展示运行中 Gateway 的 `inspect.workers`（或最近一次刷新返回的 `workers`）。
  - 当 `probe?.restart_required` 为真时，展示「需重启节点」状态与详情文案（`已检测到 · <path>（当前运行中的节点进程尚未加载该路径，重启节点后生效）`），与 Agent 页保持一致。
- **iOS `src/IM/ios/NanoIM/Features/Agents/AgentWorkerPolicyView.swift`**：
  - 彻底移除默认模型覆盖与白名单的两处手填 `TextField` 以及 `@State private var manualModelID` 和「添加」按钮。
  - 将 `AgentWorkerRuntimeModelsView` 升级为读取实时 `capabilities`（而非静态 `entry` 快照），并透传 `onRefreshWorkers` / `refreshing` / `refreshError`，使其在 `discoveredModels.isEmpty` 时能于原位展示原因与「刷新可用模型」按钮并实时回显刷新结果；当 `discoveredModels` 非空且 `!isRestricted` 时，若历史已存 `default_model` 不在 `discoveredModels` 中，在 `Picker` 中追加明确标示的失效历史选项（无目录时同样提供一键清除恢复默认按钮），避免 SwiftUI `Picker` 空白。

### 5. 核心时序（启动自愈 + 本机读取 + 公网刷新）

```mermaid
sequenceDiagram
  participant User as 用户 (Web / Desktop / iOS)
  participant IM as IM Server (Fastify)
  participant GW as 运行中 Gateway (apps/node)
  participant CLI as 外部 CLI (~/.local/bin/agy)

  Note over GW: 启动: applyGatewayEnvironment 合并 buildServicePath
  GW->>GW: snapshot() 秒读缓存 (cached)
  GW-->>CLI: 异步单飞零 Token 探测 (全部可用外部 CLI)
  CLI-->>GW: 返回真实模型列表 (gemini-4-neon 等)
  GW->>GW: 原子写 worker-models-cache.json
  GW->>IM: 若相对启动快照有变化 -> publishCatalogChange()

  User->>GW: Desktop 打开「这台电脑」-> local.workers.snapshot
  GW-->>User: 返回运行中节点实时目录 (+ restart_required 交叉标注)

  User->>IM: POST /im/v1/nodes/:id/workers/refresh\nContent-Type: application/json, body: "{}"
  IM->>GW: node.workers.refresh
  GW->>CLI: 单飞零 Token 探测并更新缓存
  CLI-->>GW: 最新模型目录
  GW-->>IM: 返回 worker_runtimes
  IM-->>User: 200 OK + 最新模型列表 -> 纯选择器立即可选
```

## 五端对齐矩阵

| 平台 | 处置方式 | 说明与验证投影 |
|---|---|---|
| `Web` | `native-sync` | 更新 8 条无参 POST 调用点传 `body: {}`；在 `worker-policy-field.tsx` 彻底移除默认模型与白名单手填框并改用按 `models.length > 0` 驱动的纯选择/刷新态/历史失效项清理；验证投影至 M1 Web 单测与隔离真栈页面实测。 |
| `Desktop (macOS)` | `native-sync` | 主窗口 WebView 复用 `worker-policy-field.tsx` 与 `desktop-local-computer-card.tsx`（含 `candidatePath !== savedPath` 保护与 `restart_required` 展示）；本机管理命令 `inspect` 与在线委托 `refresh` 接入 `LocalNodeBridge` `local.workers.snapshot` 及 `annotateRestartRequiredWorkers`；重新运行 `scripts/generate-desktop-http.ts` 更新 `apps/desktop/src/generated_desktop_http.rs` 与 `generated_desktop_local.rs`；验证投影至 M1 Node/Desktop 桥接测试、`pnpm check:client-contracts` 与前端卡片测试。 |
| `Desktop (Windows)` | `shared` | 共享 `desktop-local-computer-card.tsx`、`LocalNodeBridge` `local.workers.snapshot`（命名管道复用同一帧协议）与 `generated_desktop_http.rs` / `generated_desktop_local.rs`；Windows CLI 查找继续走 `findWindowsWorker` 不受 POSIX `buildServicePath` 影响；验证投影至 M1 `pnpm check:client-contracts` 与跨平台条件分支单测。 |
| `iOS` | `native-sync` | 运行 `scripts/generate-client-contracts.ts` 更新 `GeneratedContracts.swift` 与 `NativeHTTPValidation.js`；`IMHTTPRoute.swift` 移除 `.optionalJSON` 统一校验 `.json`；`AgentWorkerPolicyView.swift` 同步移除两处手填 `TextField` 并为 `AgentWorkerRuntimeModelsView` 补齐实时刷新透传与失效 `default_model` 展示/清理；按前端验收规则，属既有表单控件删减与契约同步，验证投影至 M1 iOS 契约测试与 Swift 编译/单元测试（不需启动模拟器）。 |
| `Node (macOS / Windows / Linux)` | `native-sync` | 统一 POSIX `buildServicePath` 与 `buildWorkerProbeEnv`（覆盖 `launchd`、`applyGatewayEnvironment`、`probeDesktopWorkers` 及 `main.ts`/`local-admin.ts` `probeEnv`）、新增 `LocalNodeBridge` `local.workers.snapshot` 与 `annotateRestartRequiredWorkers`、启动 stale-while-revalidate 变更广播刷新、在 `persist()` 入口与 `writeWorkerModelsCache()` 同步执行测试期真实 `~/.nanoassistant` 写入护栏并修复 `worker-models-bridge.test.ts`；Windows 保持 `findWindowsWorker` 路径语义不变；验证投影至 M1 节点单测、真实 CLI 路径单测与隔离真栈验证。 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| G1：跨边界契约、节点运行与代码一致性审查 | 1) IM HTTP 12 条原 `optional-json` 路由是否全部收口为严格 `json` 且无服务端空头后门？<br>2) `buildServicePath` / `buildWorkerProbeEnv`、运行中桥接快照与 `restart_required`（含 `inspect`/`refresh`/编辑态）、启动自愈变更广播与穿透 `persist()` 的测试写护栏是否无遗漏且不破坏零阻塞/单写者不变量？<br>3) iOS（`GeneratedContracts.swift`、`NativeHTTPValidation.js`、`IMHTTPRoute.swift`、`AgentWorkerPolicyView.swift`）与 Desktop（`generated_desktop_http.rs`、`generated_desktop_local.rs`、`desktop-local-computer-card.tsx`）是否完全同步？<br>4) 3 份 delta-spec 与现行规范是否精确锚定并保留所有仍适用 Scenario？ | `change-code-review`（Stage 4） | 审阅完整 diff、`packages/product-contracts` + `apps/im-server`（含真实 HTTP `Transfer-Encoding: chunked` 测试）+ `apps/node` + `src/IM/frontend` + `pnpm check:client-contracts` + iOS 契约/编译测试结果，以及 `./scripts/docs-check` 输出。 |
| G2：真实隔离栈端到端旅程与界面交互审查 | 1) 在隔离 Node + IM + Web 真栈上，安装于独立 `~/.local/bin` 模拟目录的外部 CLI 是否在 Node 详情与 Agent 配置页显示一致且可点击「刷新可用模型」成功返回（无 415）？<br>2) 旧/脏缓存节点重启后是否自动后台刷新为真实模型并主动失效 IM 缓存？<br>3) Agent 配置页（模型可用、模型不可得、无目录+历史失效默认模型、有目录+历史失效项 4 态）是否彻底无手填框，信息组织清晰且操作顺畅？ | `product-journey-review` + `frontend-experience-review`（Stage 4，合并同组共享一套隔离真栈） | 在本 worktree 按 Runbook 启动隔离栈（`./scripts/e2e-up.sh` + 临时 `HOME/.local/bin` 模拟 CLI），经真实 Web 入口走查 Node 详情页刷新、Agent 配置页 4 态交互并检查服务端真实 HTTP 请求与截图证据；结束后执行 `./scripts/e2e-down.sh` 回收。 |

## 契约层增量 (delta-spec)

- **IM — Agent 与节点管理**（`docs/specs/im/agents-nodes.md`）：见 [specs/im/agents-nodes.md](specs/im/agents-nodes.md) — 修改 `Global / PA Agent 配置页提供渐进披露式后台执行引擎与单引擎模型配置`（废除手动输入模型标识，改为纯探测列表选择、历史失效项清理与无列表态刷新引导）与 `节点拥有者可在 Web 节点详情在线管理后台执行引擎与工具审批模型并免重启生效`（补充刷新接口严格 JSON `{}` 请求语义，完整保留原审批模型占用解除及 Desktop 热更新区分 Scenario）。
- **IM — Desktop 客户端**（`docs/specs/im/desktop-client.md`）：见 [specs/im/desktop-client.md](specs/im/desktop-client.md) — 修改 canonical `Desktop 提供本机节点运行状态、运行日志与本机专属配置的图形化管理`（完整保留日志查看、Chrome 配对、配置失败回滚 3 条 Scenario，并在第 2 条 Scenario 明确运行中节点以本机桥接实时目录为准且本机已装但旧进程未加载时提示需重启生效）。
- **Gateway — 节点与 Agent 能力**（`docs/specs/gateway/agent-capabilities.md`）：见 [specs/gateway/agent-capabilities.md](specs/gateway/agent-capabilities.md) — 将 canonical `节点多选开放后台执行引擎，并支持零 Token 动态发现、缓存刷新与手动兜底` 显式重命名并修改为 `节点多选开放后台执行引擎，并支持零 Token 动态发现与缓存自愈刷新`（移除手动兜底表述，补充 POSIX 常见用户 CLI 目录发现、`local.workers.snapshot` 及启动后后台自愈变更广播语义）。
- **IM — iOS 客户端**（`docs/specs/im/ios-client.md`）：`no spec delta` — iOS 对应条款已声明共享业务校验与展示语义引用 `agents-nodes.md`，本次代码同步移除手填框、透传刷新与移除 `.optionalJSON` 后无需新增独立条款。
- **Gateway — Global Agent 派发与服务生命周期**（`docs/specs/gateway/global-agent.md`、`docs/specs/gateway/service-lifecycle.md`）：`no spec delta` — 派发拒绝语义、省略模型默认规则与生命周期管理不变量未变。

## 风险与回退

- **风险 1（旧版客户端点击原 `optional-json` 动作报 415）**：按用户决策属于强制升级范围，随新版本 Web/Desktop/iOS 同步发布即可恢复；发布顺序建议先上线支持严格 JSON 的前端/客户端或在同一次版本窗口内发布。
- **风险 2（启动后台刷新增加外部 CLI 子进程调用）**：沿用现有单飞锁与单引擎超时隔离，且在后台异步执行不阻塞节点启动；若单次探测失败保留原有缓存不清空。
- **风险 3（`buildServicePath` 追加用户目录）**：仅追加实际存在的标准用户 bin 目录且排在用户自定义 `gateway.environment.PATH` 之后，不会劫持系统核心命令或覆盖用户显式配置。
- **回退方案**：单 PR 原子交付，若出现回归可直接 `git revert` 本 PR 并重新生成客户端契约产物即可完整回退。

## 一次性部署迁移

无。
- 生产 IM 服务端无数据库 schema 或历史数据迁移；
- 用户本机节点（含 `macbook-air`）升级重启后，`applyGatewayEnvironment()` 自动加载 `~/.local/bin` 等用户 CLI 目录，且启动 stale-while-revalidate 后台刷新会自动用真实探测结果覆盖旧的 `worker-models-cache.json` 并广播更新至 IM，无需人工介入迁移。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 IM + Node + Web 栈 | `./scripts/e2e-down.sh` | 先构建：`pnpm --filter @nano/product-contracts build && pnpm --filter @nano/im-server build && pnpm --filter @nano/node build && pnpm --dir src/IM/frontend build`<br>再启动：`./scripts/e2e-up.sh`（常规日常阵容可用 `./scripts/e2e-up.sh --profile daily`） | `source .e2e-ports.env && curl -fsS "http://127.0.0.1:${IM_PORT}/im/v1/public/install"` 返回 200，且隔离节点在设置页在线 |

**Review 驱动方式**：
- 契约与服务端防护（G1）：运行对应窄测试套件（`packages/product-contracts`、`apps/im-server` 含真实 HTTP socket `Transfer-Encoding: chunked` 用例、`apps/node` 含 `buildServicePath`/`buildWorkerProbeEnv`/`local.workers.snapshot`/`annotateRestartRequiredWorkers`/启动自愈变更广播/穿透 `persist()` 写护栏用例、`src/IM/frontend` 含 `worker-policy-field` 与 `desktop-local-computer-card` 用例）、`pnpm check:client-contracts`、iOS 契约测试与 Swift 单测，以及 `./scripts/docs-check`。
- 产品旅程与界面体验（G2）：按上表构建并运行 `./scripts/e2e-up.sh` 启动独立隔离栈，在隔离 `HOME/.local/bin` 放置可控外部 CLI stub（或使用本机真实 CLI 只读零 Token 探测），通过真实浏览器操作 Web「设置 → 电脑 → 节点详情」与「设置 → Agent 配置（Global/PA）」验证双页一致、点击刷新成功、旧缓存重启自愈并同步 IM、以及模型可用 / 不可得 / 无目录+历史失效默认模型 / 有目录+历史失效项 4 种状态均无手填框。

**验收前置**：无仓库外账号或外部云服务前置（公网 Cloudflare 反代形态通过本地真实 HTTP socket 构造 `Transfer-Encoding: chunked` 空 POST 复现；外部 CLI 探测验证可在隔离临时 `HOME/.local/bin` 中用可执行脚本完成）。

## Milestones

> 仅单 M1：4 项问题共享同一组契约（`packages/product-contracts`）、节点运行链路（`apps/node`）与前端配置入口（`src/IM/frontend` + Desktop/iOS 同步），可在一个完整闭环内原子实施与验证，无需人为横切拆阶段。

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 统一无参 POST 契约、服务 PATH、缓存自愈与纯选择 UI | 无 | A | `packages/product-contracts/src/`、`apps/im-server/src/`、`apps/node/src/`、`apps/desktop/src/`（生成产物）、`src/IM/frontend/src/`、`src/IM/ios/`、`scripts/` 及对应测试 | `[reviewer]` 1) 同一节点下 `~/.local/bin` 中的外部 CLI 在 Node 页与 Agent 页状态一致且可调度；旧节点进程未加载路径时 Desktop 本机卡片在读取、勾选编辑与点击刷新后均保持提示需重启而非报「可用」。<br>`[reviewer]` 2) 节点启动后旧/脏模型缓存后台自动恢复为各 CLI 真实模型并主动失效 IM 能力缓存，且常规读取仍零阻塞秒回。<br>`[reviewer]` 3) 点击「刷新可用模型」及其他原 `optional-json` 动作均发送合法 JSON `{}` 且成功返回，不再触发 415。<br>`[reviewer]` 4) Web 与 iOS Agent 配置页（模型可用、不可得、无目录+历史失效默认模型、有目录+历史失效项 4 态）彻底无手填模型 ID 输入框，不可得时原位给出原因与刷新入口，历史失效项可见且可清理。<br>`[worker]` 1) `ImHttpRequestBody` 与 `IMHTTPRoute.BodyMode` 移除 `optional-json` / `.optionalJSON`，12 条路由全部收口为 `json`，8 条漏配操作补齐 `z.object({})` 并同步全部 Web/Desktop/iOS 发端与代码生成产物（`GeneratedContracts.swift`、`NativeHTTPValidation.js`、`generated_desktop_http.rs`、`generated_desktop_local.rs`），`pnpm check:client-contracts` 通过。<br>`[worker]` 2) `apps/im-server` 补充真实 HTTP socket 测试验证 `Transfer-Encoding: chunked` 无 `Content-Type` 空 POST 被 415 拒绝、规范 JSON `{}` 返回非 415，且不留空头兼容解析器。<br>`[worker]` 3) `buildServicePath` 与 `buildWorkerProbeEnv` 覆盖 `launchd`、`applyGatewayEnvironment`、`probeDesktopWorkers` 及 `main.ts`/`local-admin.ts` `probeEnv`；`LocalNodeBridge` 新增 `local.workers.snapshot`，`inspect` 与在线委托 `refresh` 共用 `annotateRestartRequiredWorkers`，卡片仅在 `candidatePath !== savedPath` 时预览新 `PATH`；启动自愈在目录变化时触发 `publishCatalogChange()`；`assertSafeWorkerCacheOwnerRoot` 在 `persist()` 同步入口与 `writeWorkerModelsCache()` 均生效并使未隔离测试直接失败，`worker-models-bridge.test.ts` 与全部节点单测通过。<br>`[worker]` 4) Web 与 iOS 纯选择 UI 逻辑、全量相关单测、构建、iOS 契约/Swift 单测与 `./scripts/docs-check` 均通过，并保留隔离栈实测截图/记录供 G2 审查。 |
