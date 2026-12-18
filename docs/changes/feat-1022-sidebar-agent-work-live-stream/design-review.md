# Design Review — feat-1022-sidebar-agent-work-live-stream

## Round 1

### Metadata

- **reviewer**: `change-design-reviewer` (independent Gate 2 subagent)
- **target**: `docs/changes/feat-1022-sidebar-agent-work-live-stream/{spec.md,design.md}`
- **review_mode**: `full`
- **mode_reason**: Gate 2 首轮独立设计审查，覆盖全量现状断言、架构与边界、共享契约/代码生成、外部 CLI 运行时数据流、Desktop 本地直连安全闭环、前端状态与交互、delta-spec、五端矩阵、审查安排及录屏计划。
- **started_at**: `2026-12-19T03:39:22+09:00`
- **completed_at**: `2026-12-19T03:45:00+09:00`
- **duration**: `~6m`

### Verdict

**Changes Requested** (`2 CRITICAL / 3 WARNING`)

方案整体架构方向清晰、复用既有 `ArtifactWorkspaceProvider`、`LocalNodeBridge`、`InboxStore` 与 `WorkView` 协议契约的取舍合理；但对照当前 worktree 真实源码与契约生成/盘点脚本核实后，存在 2 处必然导致运行时/协议失败的 CRITICAL 缺陷和 3 处会导致 CI 阻断或行为缺口的 WARNING 问题，需在 `design.md` 中收口后复审。

### Coverage 与证据

1. **现状断言与实际组装入口核对**：
   - 核实 `packages/product-contracts/src/{desktop-http.ts,desktop-local-wire.ts,work-events.ts,im-work-http.ts,runtime-notification.ts}`、`scripts/{generate-desktop-http.ts,render-desktop-local.ts,generate-client-contracts.ts}` 及 `scripts/contract-inventory/{index,desktop-http,desktop-local,http-boundary,http-query,transport-owners,native,typescript}.ts`。发现 `desktopBridgeReplies.workCheck` 与 `render-desktop-local.ts` 的 `valid_local_bridge_reply` 存在分类冲突（见 `R1-C1`），且新增前端 WebSocket 文件未登记 `transport-owners.ts`（见 `R1-W1`）。
   - 核实 `apps/desktop/src/{host_server.rs,lan.rs,local_wire_tests.rs}`：`verify_capability_guard`、`authenticate_caller`（5s 缓存 + `IM_ME` + `lan::check`）、`context_epoch` 与 `session_epoch_tx` 订阅监听模式、`LocalTrajectoryTicket` 20s 一次性消费模式及全部 5 处 `trajectory_tickets` 清理点（`host_server.rs:1409,1911,1986,4538`、`lan.rs:570`）均与实际代码吻合；另外核实了 `host_server.rs:4483-4486` 的 `replaces_active` 切号分支也应同步清理 `work_tickets`（见 `R1-W2`）。
   - 核实 `packages/personal-assistant/src/{inbox.ts,work-projection.ts,presentation.ts,single-thread.ts}` 与 `apps/node/src/{local-bridge.ts,main.ts,work-progress.ts}`：
     - 确认 `InboxStore` 已有 `journal` 表及 `journal_root_agent` 索引（`inbox.ts:63-64`），但 `deletedAgent()` 当前为 `private`（`inbox.ts:326`），且 `NodeAgentDeletions` 在 `plan`/`purge` 阶段早于 `finalize` 中的 `inbox.deletionWork` 执行（见 `R1-W2`）。
     - 确认 `SingleThread`（`single-thread.ts:81-91, 1096`）严格按 `mode === 'single_thread'` 且 `chunk.type === 'text-delta'` 过滤 `session.stream`（与 `packages/dsh-integration/src/index.ts:648` 行为一致），因此移除 `cli-main-runtime.ts:2003` 的 `cfg.mode === 'global'` 短路 **不会** 向 `SingleThread` 泄漏全局流帧。
   - 核实 `packages/cli-runtime/src/{runtime/cli-main-runtime.ts,drivers/drivers.ts,drivers/acp-driver.ts,drivers/work-details.ts,ledger/event-ledger.ts}`：发现 `onDetail` 持久化中间 `message` 并在 `onEnd` 跳过重复写入 `assistant/message` 的方案，会破坏 `presentation.ts:4-25` 的 `tokenUsage(events, turn)` 统计，并对 `single_thread` 终态正文提取存在风险（见 `R1-C2`）。
   - 核实 `src/IM/frontend/src/features/chat/{artifacts/artifact-types.ts,artifacts/artifact-context.tsx,artifacts/artifact-panel.tsx,artifacts/artifact-content-view.tsx,components/identity-card-popover.tsx}` 与 `src/IM/frontend/src/desktop/desktop-api.ts`：确认 `ToolDetailBody`、`ConversationToolCard`、`WorkspacePathActions`、`withVisibleReasoning`、`formatWorkerRuntimeName`、`WorkThreadLink` 均存在且导出名一致；发现 `artifact-context.tsx:315` 的 `sameNonInline` 去重短路会阻止更新 `agent_work` 标签的 `sessionId`/`waitTurnId`，且导出 Hook 实名为 `useOptionalArtifactWorkspace`（见 `R1-W3`）。
2. **架构与依赖方向判断**：
   - 边界符合 `AGENTS.md` / `SPEC.md`：`apps/desktop` 仅通过 `@nano/product-contracts` 声明的本地 IPC 与回环 HTTP/WS 与 `apps/node` 通信；`packages/cli-runtime` 不引入任何 DSH/PA/IM 依赖；复用 `LocalNodeBridge` 与 `ArtifactWorkspaceProvider` 避免了双套 IPC 通道和双套右侧面板状态机，复杂度与收益匹配。
   - `desktop-api.ts` 走 `authedDesktopJson`（内部调用 `authFetch`）与 `desktopQueryPath`，不会触发 `fetchBypasses` 或 `unboundImRequests`；但需在 `desktop-http.ts` 补充 `Bodies.workPrepare` 并在 `host_server.rs` 使用 `Query<desktop_http::WorkSocketQuery>` 以通过 `desktopRegistration` 与 `httpQueryErrors`。
3. **需求覆盖、delta-spec、五端矩阵、原型边界、审查安排与录屏**：
   - `spec.md` 4 项 Requirement / 9 项 Scenario 在方案中均已映射，严格只读边界与零 IM 绕道诉求完整覆盖。
   - `docs/specs/im/{web-chat-ux,agent-work,desktop-client,spec}.md` 目标锚点准确，与既有 `web-chat-ux.md:979`、`agent-work.md:238`、`desktop-client.md:153` 衔接自然；不新增/修改模型工具或行为引导 Skill，无需纳入 `agent-context-review`。
   - `## 五端对齐矩阵` 覆盖全部 5 个精确平台名及合法处置方式（`Web: shared`、`Desktop (macOS): native-sync`、`Desktop (Windows): native-sync`、`iOS: platform-exempt`、`Node: native-sync`），当前 worktree 运行 `python3 scripts/docs_check.py` 与 `python3 scripts/check_platform_parity.py --base-ref origin/develop` 通过。
   - 原型边界：用户已明确确认 5 项核心交互取舍（多标签共存、按引擎能力真流式、不按聊天过滤、保留原配置入口并增加完整 Work 跳转、Desktop 本机直连）且授权直接推进至 PR 与体验视频，无悬而未决的视觉决策，省略 `prototype.html` 合理。
   - 审查安排与录屏：编组 1（`change-code-review`）+ 编组 2（`frontend-experience-review` + `product-journey-review` 共享 `./scripts/e2e-up.sh` 真实隔离栈）与实际影响相称；录屏计划覆盖 1440×900 关键旅程并交付 H.264 MP4 与抽帧核查，符合 `change-workflow.md`。

### 历史问题闭环

无（Round 1 首轮审查）。

### Issues

#### `R1-C1` [CRITICAL] `desktopBridgeReplies.workCheck` 与 `scripts/render-desktop-local.ts` 的 `valid_local_bridge_reply` 分类器冲突，且 `revoked` 帧未在本地线协议中闭合

- **位置**：`design.md` §现状分析（L11-14）、§关键决策 #2（L113）、§接口与数据流 §1 & §2（L144-156, L176）
- **证据**：
  1. `scripts/render-desktop-local.ts:106-117` 生成的 `valid_local_bridge_reply(v: &Value)` 仅对声明了 `type` 字面量字段的 schema 生成 `Some("...") => LocalBridgeReply::...` 分支；其余无 `type` 字段的回复仅按固定规则分发：
     ```rust
     None if v["ok"] == false => LocalBridgeReply::Failure,
     None if v.get("sources").is_some() => LocalBridgeReply::Sources,
     None if v.get("result").is_some() => LocalBridgeReply::Ping,
     None => LocalBridgeReply::Closed,
     ```
     `design.md:151` 将 `workCheck` 定义为 `{ id?, ok: true, result: { available: boolean, node_id: string, main_session_id?: string | null } }`（无 `type`、有 `result`），且未把 `scripts/render-desktop-local.ts` 纳入改动范围。任何经过 `valid_local_bridge_reply` 校验的 `workCheck` 回复都会被误判为 `LocalBridgeReply::Ping` 并因缺少 `owner_id`/`node_epoch`/`ready`/`connected`/`pid`/`active_tasks` 而返回 `false`。
  2. `design.md:113` 描述 Agent 被远端删除时由 `LocalWorkHub`「广播 `revoked` 帧关闭直连流」，但 §接口与数据流 §1（L150-155）未声明 `revoked` 回复帧，§2（L176）亦仅列举 `work_event { kind: "stream" | "journal" | "progress" }`。按 `host_server.rs:4294` 复刻的 `valid_local_bridge_reply(&parsed)` 校验逻辑，未声明的顶层 `{ type: "revoked" }` 帧会被 Rust 宿主判定非法并直接 `break` 断连，前端收不到 `deleted`/`access_lost` 语义而错误回退 IM。
  3. `scripts/render-desktop-local.ts:51-54,72` 仅支持 `type: "integer"` 而不支持浮点 `type: "number"`，`workRequest.limit` 必须明确使用整数 schema（`z.number().int().optional()`）。
- **未修后果**：Desktop 本地直连握手校验失败或删除撤权帧被静默丢弃，导致本机直连不可用或已删除 Agent 误回退 IM。
- **修改要求**：
  1. 为 `desktopBridgeReplies.workCheck` 增加显式 `type: z.literal('work_check')`（使 `render-desktop-local.ts` 自动生成 `Some("work_check") => LocalBridgeReply::WorkCheck` 分支），或明确同步修改 `scripts/render-desktop-local.ts` 并将该文件加入 §现状分析与 `M1` 文件范围。
  2. 明确约定撤权帧的线协议形态：统一作为 `work_event` 载荷（`event: { kind: "revoked", reason: "deleted" | "access_lost" }`）或在 `desktopBridgeReplies` 显式声明 `workRevoked`，并与 §2 时序图保持一致；注明 `workRequest.limit` 使用 `z.number().int().optional()`。

#### `R1-C2` [CRITICAL] `cli-main-runtime.ts` 在 `onDetail` 持久化中间消息并在 `onEnd` 跳过重复落盘会导致外部 CLI Token 用量归零，且存在破坏 `single_thread` 终态回复的风险

- **位置**：`design.md` §现状分析（L17）、§关键决策 #4（L123-128）
- **证据**：
  1. 核实 `packages/personal-assistant/src/presentation.ts:4-25`：`tokenUsage(events, turn)` **仅**从 `event.type === 'assistant/message'` 事件的 `event.data.usage` 字段聚合用量，`packages/personal-assistant/src/work-projection.ts:79`（生成 `turn_end.payload.usage`）和 `packages/personal-assistant/src/single-thread.ts:954`（生成 `message_completed.token_usage`）都依赖 `tokenUsage()`。
  2. 核实外部 CLI 三个驱动：Codex（`work-details.ts:179`）、Claude（`drivers.ts:759,775`）与 ACP（`acp-driver.ts:187,255`）都会在 `onEnd` 收到 `outcome.usage` **之前**，通过 `onDetail` 发出包含最终助手文本的 `fact.type === 'message'`。若按 `design.md:128` 在 `onDetail` 落盘 `assistant/message`（此时尚无 `usage`）并在 `onEnd` 因文本相同而跳过写入最终 `assistant/message`，则 `normalizedUsage` 永远不会写入任何 `assistant/message` 事件，导致全部外部 CLI 引擎（Codex / Claude Code / Antigravity / 自定义 ACP）的 Work 轮次与聊天回复 Token 用量全部丢失。
  3. 核实 `packages/cli-runtime/src/runtime/cli-main-runtime.ts:2034-2091` 与 `packages/personal-assistant/src/single-thread.ts:921-925`：`onDetail` 同时服务于 `single_thread` 与 `global` 模式，且 `fact.type === 'message'` 包含 `role: 'user' | 'system' | 'assistant'`（`work-details.ts:62`）；而 `SingleThread.drain` 取该轮最后一条 `assistant/message`（`answers.at(-1)`）的 `text` 块作为最终聊天回复。若未严格过滤 `role === 'assistant'`，或在 `single_thread` 写入仅含 `reasoning` 块而无 `text` 块的 `assistant/message`，会污染或清空单聊最终回复。
- **未修后果**：所有外部 CLI 主 Agent 失去轮次 Token/缓存统计（违反 `agent-work.md` 既有统计契约），且单聊外部 CLI 存在终态回复被推理块覆盖或误写 user/system 消息的回归风险。
- **修改要求**：
  1. 明确 `normalizedUsage` 的保留机制：例如在 `turn/end` 事件附带 `usage: normalizedUsage` 并扩展 `packages/personal-assistant/src/presentation.ts` 的 `tokenUsage(events, turn)` 在无 `assistant/message` 用量时回退读取 `turn/end.data.usage`（同步将该文件加入 §现状分析与 `M1` 文件范围），或采用其他经核实的无重复落盘承载方式。
  2. 明确 `onDetail` 仅持久化 `role === 'assistant'` 的消息；将中间 `assistant/message` 实时落盘限定在 `cfg.mode === 'global'`（或保证 `single_thread` 仍仅在 `onEnd` 写入包含汇总 `reasoning`、`text` 与 `usage` 的单条 `assistant/message`，避免影响 `SingleThread` `answers.at(-1)` 语义）。

#### `R1-W1` [WARNING] 新增前端 WebSocket 消费文件未登记 `scripts/contract-inventory/transport-owners.ts`，将导致 `pnpm run inventory:contracts` 失败

- **位置**：`design.md` §现状分析（L11-14, L29）、§Milestones（`M1-sidebar-live-work` 文件范围）
- **证据**：
  - `scripts/contract-inventory/transport-owners.ts:5-15, 53-56` 对所有调用 `new WebSocket(...)` / `ws.send` / `ws.onmessage` 的产品源码文件执行静态白名单检查；任何未登记在 `owners.websocket` 的文件都会触发 `unownedTransports` 并使 `pnpm run inventory:contracts` 以非零状态退出（`scripts/contract-inventory/index.ts:74, 102`）。
  - `design.md:29` 计划在新建文件 `src/IM/frontend/src/features/chat/artifacts/sidebar-agent-work-stream.ts` 中连接 `/desktop/ws/work`，但 §现状分析与 `M1` 文件范围均未包含 `scripts/contract-inventory/transport-owners.ts`。
  - 同理，`desktop-http.ts` 还需在 `interface Bodies`（`desktop-http.ts:313`）声明 `workPrepare: { agent_id: string }`，且 `host_server.rs` 的 `handle_local_work_ws` 必须使用 `Query<desktop_http::WorkSocketQuery>` 提取器以满足 `scripts/contract-inventory/http-query.ts:56-68` 的静态绑定检查。
- **未修后果**：实施阶段运行 `pnpm run inventory:contracts` 门禁必然报错，且 `M1` 文件范围不完整。
- **修改要求**：
  - 将 `scripts/contract-inventory/transport-owners.ts` 纳入 §现状分析与 `M1-sidebar-live-work` 文件范围（建议将裸 WebSocket 连接封装在 `src/IM/frontend/src/desktop/` 下的独立 transport 模块如 `desktop-work-stream.ts` 并登记到 `owners.websocket`，与 `desktop-history-reader.ts` 保持一致的传输层归属）；同时补充 `Bodies.workPrepare` 与 `Query<desktop_http::WorkSocketQuery>` 契约约束。

#### `R1-W2` [WARNING] 已删除/删除中 Agent 撤权与 `InboxStore.deletedAgent` 可见性、以及 `replaces_active` 票据清理存在缺口

- **位置**：`design.md` §现状分析（L19, L22, L24）、§关键决策 #2（L113）
- **证据**：
  1. `packages/personal-assistant/src/inbox.ts:326` 中 `deletedAgent(agentId: string): boolean` 当前是 `private` 方法，而 §现状分析（L19）未列明对外暴露只读检查方法（如 `isDeletedAgent(agentId)`）。
  2. `apps/node/src/main.ts:2033-2096` 中 `NodeAgentDeletions` 分 `plan` → `purge` → `finalize` 三阶段执行：`inbox.deletionWork(agentId)` 直到 `finalize`（L2078）才写入 `inbox_deleted_agents`，在此之前 `deletionLedger.read(agentId)` 已标记删除中且 `purge` 已开始清理 CLI ledger 与 DSH 状态。仅依赖 `inbox.deletedAgent` 会在 `plan`/`purge` 窗口内允许新的直连握手或继续向已打开观察者推送半清理状态。
  3. `apps/desktop/src/host_server.rs:4483-4486` 在同源登录替换活跃账号（`replaces_active`）时会递增 `context_epoch` 并广播 `session_epoch_tx`，此处亦应同步清理 `work_tickets`（除全部 5 处 `trajectory_tickets` 清理点外），避免未消费票据滞留内存。
- **未修后果**：删除流程 `plan`/`purge` 期间存在短窗数据残留或错误握手；同源切号后内存票据未及时释放。
- **修改要求**：
  - 明确在 `InboxStore` 公开 `isDeletedAgent(agentId)`；`LocalNodeBridge` 在 `local.work.check` / `local.work.prepare` 同时校验 `agent.mode === 'global'`、`!deletionLedger.read(agentId)`、`!inbox.isDeletedAgent(agentId)`。
  - 明确在 `NodeAgentDeletions` 进入 `plan`/`purge` 与 `finalize`（`inbox.deletionWork`）时均触发 `LocalWorkHub.revokeAgent(agentId, 'deleted')`。
  - 明确 `work_tickets.clear()` 覆盖全部 5 处 `trajectory_tickets` 清理点及 `host_server.rs:4483-4486` 的 `replaces_active` 分支。

#### `R1-W3` [WARNING] `ArtifactWorkspaceProvider` 去重短路会阻止更新 `agent_work` 标签的子执行聚焦，且 Hook 名与 `ArtifactPanel` 分发边界未对齐实码

- **位置**：`design.md` §现状分析（L27-28）、§接口与数据流 §4（L198-215）
- **证据**：
  1. `src/IM/frontend/src/features/chat/artifacts/artifact-context.tsx:315` 当前逻辑为：
     ```ts
     const sameNonInline = existing.source.kind === mergedSource.kind && mergedSource.kind !== "inline_snippet" && !needsMetaBackfill;
     ```
     当 `existing.title === title && existing.artifactKind === artifactKind && sameNonInline` 时直接复用旧 `tab` 对象。若 `openAgentWork` 直接复用 `openArtifact` 而不为 `agent_work` 比较 `sessionId`/`waitTurnId`/`workHref`，则用户先打开主执行、再从头像浮层点击某运行中子执行时，标签页不会切换到目标 `sessionId`（违背 `design.md:211` 与 `spec.md:95-99`）。
  2. `design.md:212` 写的是 `useArtifactWorkspaceOptional()`，而 `artifact-context.tsx:660` 实际导出名为 `useOptionalArtifactWorkspace()`。
  3. `artifact-panel.tsx:462-473` 当前无条件将非文件清单视图交给 `<ArtifactContentView>`；`design.md` 未明确 `ArtifactKind` 是否新增 `"agent_work"`（或 `ArtifactPanel` 直接按 `activeTab.source.kind === "agent_work"` 分发至 `<SidebarAgentWorkView>`），若误落入 `ArtifactContentView` 会触发文件加载、引用回聊或下载动作栏，破坏严格只读边界。
- **未修后果**：已有 Work 标签下无法通过头像浮层切入子执行；若分发不清可能泄漏文件工具栏/引用按钮。
- **修改要求**：
  - 明确在 `artifact-context.tsx` 的去重分支对 `agent_work` 比较 `agentName`/`sessionId`/`waitTurnId`/`workHref`，仅在全部一致时保活原对象引用、变化时原地更新对应字段。
  - 将 `useArtifactWorkspaceOptional()` 修正为实际导出名 `useOptionalArtifactWorkspace()`。
  - 明确 `ArtifactPanel` 在 `activeTab.source.kind === "agent_work"` 时直接渲染 `<SidebarAgentWorkView>`（绕过 `ArtifactContentView` 的文件加载/引用/批注工具条），并说明 `ArtifactKind` 扩展（如新增 `"agent_work"`）及移动端 `<768px` 单页顶栏的适配行为。

### Recommendations

- **`R1-R1`（外部 CLI 推理增量脱敏）**：在 `drivers.ts`（Claude `thinking_delta` / `thinking` 块、Codex `reasoning` 项与 delta）和 `acp-driver.ts`（`agent_thought_chunk`）捕获推理内容时，与文本增量一致地对所有推理流增量与落盘推理块统一经过 `redaction.redactText(...)`，防止工具输出或环境变量中的秘密经推理内容回显到侧边栏。
- **`R1-R2`（本地投影大工具结果按需截断）**：`LocalWorkProjection` 建议复用与 `apps/im-server/src/work-records.ts:20-42` 一致的预览阈值（约 4 KiB）标记 `detail_deferred: true`，并在用户展开某条工具详情时经 `local.work.request`（`action: "item"`）按需拉取完整载荷，避免大体积工具输出拖慢首屏 `work_ready` 快照传输。
- **`R1-R3`（本机直连同步 Agent 停用与异常健康态）**：`LocalWorkProjection` 构建 `WorkView` 快照时，建议同步填入 `store.lifecycle.snapshot(agentId)` 的 `lifecycle_disabled`/`lifecycle_stopping` 以及 `cliDegradedAgents` 的健康态提示，使已打开的侧边栏在目标 Agent 被停用或降级时也能与 IM 通路呈现一致状态。


### Author Resolutions (Round 1)

- **`R1-C1`**: Fixed in `design.md` — added explicit `type: z.literal('work_check')` to `desktopBridgeReplies.workCheck`, explicitly modeled deletion/access revocation inside `work_event` (`event: { kind: 'revoked', reason: 'deleted' | 'access_lost' }`) across both wire spec and sequence diagram, and specified `limit: int.optional()` (`z.number().int().optional()`).
- **`R1-C2`**: Fixed in `design.md` — scoped real-time `onDetail` `assistant/message` persistence strictly to `cfg.mode === 'global' && role === 'assistant'` (leaving `single_thread` final reply semantics untouched), attached `usage: normalizedUsage` to `turn/end`, and added `packages/personal-assistant/src/presentation.ts` to scope/`M1` so `tokenUsage(events, turn)` falls back to `turn/end.data.usage`.
- **`R1-W1`**: Fixed in `design.md` — isolated Desktop local-direct WS transport into `src/IM/frontend/src/desktop/desktop-work-stream.ts`, added `scripts/contract-inventory/transport-owners.ts` (`owners.websocket`) to scope/`M1`, and added `Bodies.workPrepare` + `Query<desktop_http::WorkSocketQuery>`.
- **`R1-W2`**: Fixed in `design.md` — exposed `InboxStore.isDeletedAgent(agentId)`, checked `agent.mode === 'global' && !deletionLedger.read(agentId) && !inbox.isDeletedAgent(agentId)` in `LocalNodeBridge`, triggered `LocalWorkHub.revokeAgent(agentId, 'deleted')` in `plan`/`purge`/`finalize`, and expanded `work_tickets.clear()` to all 5 `trajectory_tickets` sites plus `host_server.rs` `replaces_active`.
- **`R1-W3`**: Fixed in `design.md` — specified `agent_work` field-level dedupe update (`agentName`/`sessionId`/`waitTurnId`/`workHref`) in `artifact-context.tsx`, corrected hook name to `useOptionalArtifactWorkspace()`, extended `ArtifactKind` with `"agent_work"`, and explicitly routed `activeTab.source.kind === "agent_work"` directly to `<SidebarAgentWorkView>` in `ArtifactPanel` (with `<768px` mobile header adaptation).
- **Recommendations `R1-R1` / `R1-R2` / `R1-R3`**: All adopted in `design.md` (reasoning redaction via `redaction.redactText`, 4 KiB preview truncation with `detail_deferred: true` + `action: "item"`, and `lifecycle_disabled`/`lifecycle_stopping`/health propagation in `LocalWorkProjection`).


## Round 2

### Metadata

- **reviewer**: `change-design-reviewer` (independent Gate 2 subagent, same reviewer continuing from Round 1)
- **target**: `docs/changes/feat-1022-sidebar-agent-work-live-stream/design.md`
- **review_mode**: `closure`
- **mode_reason**: 针对 Round 1 提出的 `2 CRITICAL / 3 WARNING` 与 `3 Recommendations` 进行闭环复审，并抽查修订引入的跨章节一致性；未受影响的现状基线、五端矩阵、delta-spec 目标与录屏/审查安排沿用 `retained_from: Round 1`。
- **started_at**: `2026-12-19T03:47:28+09:00`
- **completed_at**: `2026-12-19T03:48:30+09:00`
- **duration**: `~1m`

### Verdict

**Approved** (`0 CRITICAL / 0 WARNING`)

Round 1 全部 2 项 CRITICAL 与 3 项 WARNING 均已在 `design.md` 中完整闭环且与当前 worktree 实码/契约脚本一致，3 项可选建议亦已妥善吸收，无新增阻塞问题，准予通过 Gate 2 进入实施阶段。

### Coverage 与证据

- **闭环核对范围**：逐条核对 `design.md`（L11-46、L108-132、L140-223、L232-277）与 Round 1 Author Resolutions 对照当前源码契约（`scripts/render-desktop-local.ts`、`scripts/contract-inventory/transport-owners.ts`、`scripts/contract-inventory/http-query.ts`、`packages/personal-assistant/src/{presentation,inbox}.ts`、`apps/node/src/main.ts`、`apps/desktop/src/host_server.rs`、`src/IM/frontend/src/features/chat/artifacts/{artifact-context,artifact-panel}.tsx`），并复查 `M1-sidebar-live-work` 文件范围、时序图与退出标准的一致性。
- **沿用项（`retained_from: Round 1`）**：`SingleThread` 过滤 `session.stream` 安全性、`desktop-api.ts` 经 `authFetch` 无 `fetchBypasses`、五端对齐矩阵、delta-spec canonical target、原型省略边界、审查安排编组与录屏计划均未发生破坏性变化，沿用 Round 1 证据。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核查证据 | 状态 |
|---|---|---|---|
| `R1-C1` | 为 `workCheck` 增加 `type: z.literal('work_check')`；将 `revoked` 统一纳入 `work_event` 载荷；`limit` 明确为 `int.optional()` | `design.md:13,146-163,176,183`：`workCheck` 带显式 `type: z.literal('work_check')`，`scripts/render-desktop-local.ts:106-117` 自动生成 `Some("work_check") => LocalBridgeReply::WorkCheck` 分支，无 `Ping` 冲突；`work_event` 载荷与时序图均包含 `{ kind: 'revoked', reason: 'deleted' \| 'access_lost' }`；`limit: int.optional()` 兼容 `render-desktop-local.ts:51-54` | `closed` |
| `R1-C2` | `onDetail` 仅对 `cfg.mode === 'global' && role === 'assistant'` 落盘中间消息；`onEnd` 在 `turn/end` 附带 `usage` 并扩展 `presentation.ts` `tokenUsage` 回退读取 | `design.md:17-20,126-131,232,277`：`single_thread` 的 `answers.at(-1)` 语义未受影响；`packages/personal-assistant/src/presentation.ts` 已纳入 `涉及范围` 与 `M1` 文件范围及单测退出标准，确保全部外部 CLI 引擎 Token/缓存统计不丢失 | `closed` |
| `R1-W1` | 拆出 `src/IM/frontend/src/desktop/desktop-work-stream.ts` 并登记 `scripts/contract-inventory/transport-owners.ts`，补齐 `Bodies.workPrepare` 与 `Query<desktop_http::WorkSocketQuery>` | `design.md:12,15,27,30,41,142,144,197,277`：`transport-owners.ts` 与 `desktop-work-stream.ts` 均已纳入 `涉及范围` 与 `M1` 文件范围，与 `desktop-history-reader.ts` 归属一致；`Bodies.workPrepare` 与 `Query<desktop_http::WorkSocketQuery>` 契约闭合 | `closed` |
| `R1-W2` | 公开 `InboxStore.isDeletedAgent`；`LocalNodeBridge` 组合校验 `mode === 'global'` + `deletionLedger` + `isDeletedAgent`；`plan`/`purge`/`finalize` 触发 `revokeAgent`；覆盖全部 6 处 `work_tickets` 清理 | `design.md:22,24-25,27,44,46,113-116,238`：删除全阶段撤权、只读可见性与 5 处 `trajectory_tickets` + `replaces_active` 同源切号票据清理全部闭合 | `closed` |
| `R1-W3` | `artifact-context.tsx` 对 `agent_work` 做字段级去重更新；修正 Hook 名为 `useOptionalArtifactWorkspace()`；扩展 `ArtifactKind` 并在 `ArtifactPanel` 直接分流至 `<SidebarAgentWorkView>` 及移动端顶栏适配 | `design.md:31-32,45,108-109,207-222`：子执行聚焦更新、实际 Hook 名称、严格只读绕过 `ArtifactContentView` 与 `<768px` 移动端顶栏行为均已明确对齐实码 | `closed` |

### Issues

无（`0 CRITICAL / 0 WARNING`）。

### Recommendations

无新增建议（Round 1 `R1-R1` / `R1-R2` / `R1-R3` 均已在 `design.md:18,23,120,130,253` 吸收落实）。
