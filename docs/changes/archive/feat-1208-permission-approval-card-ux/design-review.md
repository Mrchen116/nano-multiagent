# Design Review: feat-1208-permission-approval-card-ux

## Round 1

### Metadata

- **Reviewer**: independent `change-design-reviewer` (subagent `bb5c0ae2-6c0d-47d7-834f-ac465ec00d02`)
- **Target**: `unit/feat-1208-permission-approval-card-ux` @ `7e63bef9ce457a197d4114aef31c82befa61f810`
- **Worktree**: `/Users/czj/Repos/nano-multiagent/.worktrees/feat-1208-permission-approval-card-ux`
- **review_mode**: `full`
- **mode_reason**: 首次 Gate 2 独立设计审查（Round 1），按规范对现状、设计决定、用户约束、架构边界、delta-spec、五端对齐、原型边界、审查/录屏安排、Runbook 与 M1 退出标准执行全量核实。
- **started_at**: `2026-12-28T11:12:13+09:00`
- **completed_at**: `2026-12-28T11:17:49+09:00`
- **duration**: `5m 36s`

### Verdict

**Issues Found** — `3 CRITICAL / 4 WARNING`（另有 `2 Recommendations`）

### Coverage 与证据

本轮按 `full` 模式在受审 worktree 内独立核实了真实生产组装入口与契约边界：

- **现状与真实组装入口核实**：
  - 核实 `packages/cli-runtime/src/drivers/acp-driver.ts:482-565`、`drivers.ts:145-190`、`mcp/security-gate.ts:46-55,360-380`、`runtime/cli-main-runtime.ts:1170-1186,2360-2435,2741-2840` 与 `runtime/cli-workers.ts:590-615`：确认外部 CLI 主引擎源头确实拼 `${toolName} ${JSON.stringify(summary)}` 且缺少本地 `askTimeoutSec` 超时；同时发现 `approval.answer` 丢弃 `params.reason`（见 `R1-W1`）。
  - 核实 `packages/dsh-integration/src/index.ts:231-250,695-712,2322-2342` 与 `packages/personal-assistant/src/{worker-approvals.ts,single-thread.ts}`：确认 `askWorkerOwner` 源头拼裸 JSON，同时发现 `waitForApproval` 仅在 `!!request.worker` 时才将超时归为 `timed_out`，导致单线程普通工具超时永不发出 `timed_out`（见 `R1-C2`）。
  - 核实 `apps/im-server/src/{worker-permission-cards.ts,conversation-actions.ts,message-records.ts,messaging.ts,notification-projector.ts,chat-streaming.ts,agent-lifecycle.ts,chat-http.ts}` 与 `packages/product-contracts/src/{chat.ts,chat-codec.ts,runtime-notification.ts,approval.ts,im-chat-http.ts}`：
    - 确认 `agent-lifecycle.ts:130` 停用 Agent 时调用 `workerPermissions.finish(..., 'cancelled')`，与需求一致；
    - 确认 `apps/desktop/src/notifications/classification.rs:160-177` 优先使用 `notification_hint.preview_text`，Desktop Rust 层确无需改动；
    - 确认内置 Skills `packages/personal-assistant/assets/skills/` 不含审批卡 UI/JSON 契约，不涉及新增工具 schema 或提示词逻辑，免选 `agent-context-review` 成立；
    - 发现 **`message-records.ts:432-440`（`loadHistory` `summary=true`）在 Web/Desktop 首屏与翻页加载时截断所有已决权限卡的语义/工具/worker 字段**且 `im-chat-http.ts:89-100` 未声明扩展字段（见 `R1-C1`）；
    - 发现 `messaging.ts:427-465` 列表预览未兼容历史旧卡、`notification-projector.ts:300-310` 主时间线通知未查 `viewerLocales`、`use-global-message-toast.ts:241-258` 未接入多语语义 presenter（见 `R1-W2`）。
  - 核实前端与 iOS 真实渲染入口：`src/IM/frontend/src/features/chat/{components/permission-card.tsx,components/message-contents.tsx,components/tool-presentation.ts,components/tool-calls-panel.tsx,chat-stream-reducer.ts,use-chat-visit.ts,use-chat-history.ts,hooks/use-global-message-toast.ts}`、`src/IM/frontend/src/features/settings/agents/{agent-work-controls.tsx,agent-work-presenters.tsx}`、`src/IM/frontend/src/features/chat/artifacts/sidebar-agent-work-view.tsx:1084-1143`、`src/IM/ios/NanoIM/Features/Chat/{ChatModels.swift,ChatMessageView.swift,ChatAPI.swift}` 与 `src/IM/ios/NanoIM/Features/Agents/AgentWorkView.swift:1075-1086`：发现 iOS Work 视图与 Web 右侧实时 Work 栏均未纳入设计范围（见 `R1-C3`）。
- **架构与依赖判断**：
  - 职责划分总体清晰：将 ACP 优先的自然语言语义推导、列表预览与旧卡解析集中在 `@nano/product-contracts`（纯函数 + `src/IM/shared/permission-presentation-vectors.json` 跨端向量），复用 `approvalDefaults.askTimeoutSec`、`actionTarget`、`CredentialRequestCard`/`EventSourceProposalCard` 浅色卡片体系与原地升级 `PermissionCard`/`ChatPermissionCard`，未引入多余平行抽象或越界依赖 DSH。
  - 依赖红线检查（`tests/contract/test_runtime_dependency_contract.py`）：当前 `ALLOWED` 白名单未登记 `@nano/product-contracts/permission-presentation` 子路径，需明确走 barrel `@nano/product-contracts` 或同步登记白名单（见 `R1-W4`）。
- **Delta-spec 与文档检查**：
  - 实跑 `python3 scripts/check_platform_parity.py --base-ref origin/develop` 通过；
  - 实跑 `./scripts/docs-check` **失败**（4 处相对链接错误，见 `R1-W3`）；
  - 逐一对照 `docs/specs/{gateway/tool-approval,im/tool-timeline,im/agent-work,im/ios-client}.md`：发现 `specs/im/agent-work.md` 锚定到不存在的 Requirement 标题且收窄了原 iOS Work 范围（见 `R1-C3`），`specs/im/tool-timeline.md` 保留「常驻」旧标题与非默认展开的方案 A 正文自相矛盾（见 `R1-W3`）；`specs/gateway/tool-approval.md` 与 `specs/im/ios-client.md` 锚点正确、保留了原适用条款，且未误伤同等满足用户目标的替代实现。
- **原型边界、审查安排、录屏与 Runbook**：
  - **原型边界**：本变更复用现有 Crewden 浅色聊天卡片体系（对齐 `CredentialRequestCard`/`EventSourceProposalCard`），不引入新页面或新导航流，方案 A 及 5 态语义已在 `spec.md` Q1 对齐，iOS 默认跳过 HTML 原型；不新建 `prototype.html` 符合原型判断边界。
  - **审查与录屏安排**：已正确勾选 `change-code-review` + `frontend-experience-review` + `product-journey-review`（采用隔离栈真实浏览器与端到端 ACP 超时验证，未降级为纯单测/桩），并安排 1 条 1280×800 关键旅程录屏，与可见产品影响相称；无一次性部署迁移需求。
  - **Runbook 与 M1**：Web/IM/Node 隔离栈启停与健康检查可执行（已核实 `scripts/e2e-up.sh --profile daily`），但缺少 iOS 真实构建/单测入口命令（`./src/IM/ios/scripts/build.sh unit-test`）及 Gate 4 对 iOS 视觉验证深度的明确口径（见 `R1-W4`）。

### 历史问题闭环

首轮审查（Round 1），无历史问题。

### Issues

#### `R1-C1` [CRITICAL] `message-records.ts` 摘要查询截断已决独立审批卡字段，且 `im-chat-http.ts` 遗漏新增契约字段
- **位置**：`design.md`「现状分析 / 关键决策 3 / 接口与数据流 / M1 范围」，涉及真实路径 `apps/im-server/src/message-records.ts:424-440`、`packages/product-contracts/src/im-chat-http.ts:89-100`、`src/IM/frontend/src/features/chat/use-chat-visit.ts:60`、`src/IM/frontend/src/features/chat/use-chat-history.ts:364,399`、`apps/im-server/src/messaging.ts:2618`、`apps/im-server/src/message-previews.ts:430`、`src/IM/ios/NanoIM/Features/Chat/ChatModels.swift:274-286`。
- **证据**：
  1. Web/Desktop 首屏打开会话（`use-chat-visit.ts:60`）、历史翻页/跳定位（`use-chat-history.ts:364,399`、`messaging.ts:2618`）与消息预览（`message-previews.ts:430`）均调用 `summary=true`（`view=summary`）。
  2. `worker-permission-cards.ts:56` 插入独立审批卡消息时固定 `sender_type='agent', delivery_status='completed'`，因此 `message-records.ts:424` 的 `summarized` 恒为真。当审批卡进入任意终态（`status='resolved'`）后，`message-records.ts:432-440` 的 SQL 会将 `permission_request_json` 裁剪为仅剩 `{request_id, call_id, status, decision, decided_by}`，**丢弃 `worker`、`tool_name`、`tool_input`、`question`、`action_kind`、`action_title`、`locations`、`reason_code`、`request_reason`、`decision_reason`、`reason`、`expires_at` 全部字段**。
  3. `packages/product-contracts/src/im-chat-http.ts:89-100`（`chat-types.ts:271` 直接 `export type PermissionRequest = HttpPermission`）既未列入 `design.md`/M1，也未声明 `worker`、`expires_at` 及新增可选语义字段，且注释仍写“刻意省略 resolved card 的 question/options/tool_input”；iOS `ChatModels.swift:274-286` 的 `ChatPermission` 亦把 `tool_name`/`tool_input`/`question`/`options` 声明为非可选且未包含扩展字段。
- **未修后果**：Web/Desktop 刷新页面或次日打开私聊回看（`spec.md` 场景 1、场景 2 刷新、场景 5 历史裸 JSON 旧卡兼容）时，前端收到的已决独立审批卡没有 `worker` 及任何动作/参数/理由字段，既无法命中 `isStandalonePermissionMessage` 判定，也无法呈现自然语言终态审计卡或展开详情，核心目标在真实刷新路径直接失效。
- **修正方向**：
  1. 在 `apps/im-server/src/message-records.ts` 的 `loadHistory(summary=true)` 中对独立审批卡（例如 `permission.value->>'worker' IS NOT NULL`、或存在 `worker_permission_cards` 记录、或无 `tool_calls_json`）保留完整 `permission.value`；仅对挂载在普通工具过程面板上的单线程已决审批保持精简裁剪（且保留 `decision` 供 `withHumanApproval` 使用）。
  2. 将 `packages/product-contracts/src/im-chat-http.ts` 纳入 `design.md` 与 M1，扩展 `fullPermission` / `resolvedPermission` 可选字段（含 `worker`、`expires_at`、`action_kind`、`action_title`、`locations`、`reason_code`、`request_reason`、`decision_reason`），并确保 `ChatModels.swift` 对新增可选字段与单线程精简终态均能安全解码（通过 `native-http-projections.ts`）。

#### `R1-C2` [CRITICAL] DSH 单线程普通工具超时永不发出 `timed_out`，且 `single-thread.ts` 未透传有效期与结构化语义字段
- **位置**：`design.md`「现状分析 / 关键决策 5 / M1 范围」，涉及 `packages/dsh-integration/src/index.ts:701-705,2322-2342`、`packages/personal-assistant/src/single-thread.ts:1124-1141`。
- **证据**：
  1. `packages/dsh-integration/src/index.ts:2331-2337` 的 `waitForApproval` 写死 `const expired = !!request.worker && Date.now() >= expiresAt;`，超时定时器回调 `finish('unavailable')`。对单线程普通工具（`request.worker` 未定义），定时器到期时 `expired` 恒为 `false`，导致 `approval.resolved` 始终发出 `outcome: 'unavailable'` 而**绝不发出 `'timed_out'`**；同时 line 2341 `...(request.worker ? {expiresAt} : {})` 未向单线程审批卡下发 `expiresAt`。
  2. `design.md` 对 `dsh-integration/src/index.ts` 仅规划修改 `askWorkerOwner`，遗漏了 `waitForApproval`；对 `single-thread.ts` 仅提终态标准化透传，遗漏 `approvalAdmitted`（lines 1124–1131）对 `expires_at` 及可选语义字段（`action_kind`/`action_title`/`locations`/`reason_code`/`request_reason`）的透传（外部 CLI 单线程助手也经此路径）。
- **未修后果**：单线程普通工具真实等待超时后，工具行只会落为 `approval_unavailable`（「审批失效」）而永远不会显示 `spec.md` 场景 4 与 `specs/im/tool-timeline.md` 要求的「审批超时」；同时单线程待决卡缺失有效期与结构化语义元数据。
- **修正方向**：在 `dsh-integration/src/index.ts` 的 `waitForApproval` 中显式区分定时器到期超时（`timedOut = true` → 发出 `outcome: 'timed_out'`）与进程关闭/不可用（`unavailable`），并为单线程审批一并透传 `expiresAt`；在 `single-thread.ts` 透传 `expires_at` 与可选语义字段，且在 `message-records.ts` 的 `withHumanApproval` 中仅对用户显式拒绝写 `reason: 'denied'`，避免超时/取消/失效被 `gateVerdict` 或 `withSummary` 误归为拒绝。

#### `R1-C3` [CRITICAL] `specs/im/agent-work.md` 锚定不存在的 Requirement 且丢弃原生 iOS Work 范围，同时漏改 iOS Work 与 Web 聊天右侧 Work 栏
- **位置**：`docs/changes/feat-1208-permission-approval-card-ux/specs/im/agent-work.md:7-15`、`design.md`「现状分析 / 五端对齐矩阵 / M1 范围」，涉及 `docs/specs/im/agent-work.md:36,69-75`、`src/IM/ios/NanoIM/Features/Agents/AgentWorkView.swift:1075-1086`、`src/IM/frontend/src/features/chat/artifacts/sidebar-agent-work-view.tsx:1084-1143`。
- **证据**：
  1. canonical `docs/specs/im/agent-work.md` 中**不存在** `### Requirement: Web 与 Desktop 的 Agent Work 详情采用任务中心分层排版与语义化步骤呈现`；该 Scenario（`Work 权限记录以区分活跃与历史的只读状态条呈现，不再渲染禁用审批按钮`）实际隶属于 **`### Requirement: 工作轨迹保留可检查的执行明细`**（第 36 行、第 69 行）。
  2. 原 Scenario 的 `WHEN` 明确覆盖 `Web、Desktop（/settings/agents/:id?view=work）或原生 iOS 工作视图`，delta 将其收窄为 `用户在完整工作页查看该权限步骤`，悄然移除原生 iOS Work 契约。
  3. 真实代码核实：`src/IM/ios/NanoIM/Features/Agents/AgentWorkView.swift:1075-1086`（`AgentWorkPermissionView`）仍在直接渲染原始 `tool_name`、`JSONDetailView(value: input)`（裸 JSON）及 `L("已确认：", "Confirmed: ") + (payload["decision"] ?? "")`（会直接把 `timed_out` 显示成「已确认：timed_out」）；Web 聊天右侧实时 Work 栏 `src/IM/frontend/src/features/chat/artifacts/sidebar-agent-work-view.tsx:1084-1143` 也仍将所有终态笼统渲染为 `审批记录：${toolName}（已处理）` 且无动作/目标摘要。两处文件均未列入 `design.md` 与 M1。
- **未修后果**：delta 无法正确归并至 canonical spec 且回退既有 iOS Work 契约；实施完成后 iOS Work 视图仍暴露裸 JSON 与英文枚举，Web 右侧实时 Work 栏仍无法区分 5 种终态，与 `spec.md` 场景 3/4 矛盾。
- **修正方向**：将 `specs/im/agent-work.md` 的锚点更正为 `### Requirement: 工作轨迹保留可检查的执行明细` 并保留 Web / Desktop / 原生 iOS 全范围；将 `AgentWorkView.swift` 与 `sidebar-agent-work-view.tsx` 纳入 `design.md` 方案与 M1，复用共享 `presentPermissionRequest` / `ChatPermissionPresentation`。

#### `R1-W1` [WARNING] 外部 CLI / ACP 主引擎丢弃用户拒绝理由，且前端流式 reducer 未在 `permission.resolved`/`permission.submitted` 同步 `decision_reason`
- **位置**：`design.md`「关键决策 2 / 4 / 接口与数据流」，涉及 `packages/cli-runtime/src/runtime/cli-main-runtime.ts:1170-1186,2779-2791`、`packages/cli-runtime/src/mcp/security-gate.ts:53,375`、`apps/im-server/src/conversation-actions.ts:487-498`、`src/IM/frontend/src/features/chat/chat-stream-reducer.ts:360-371`。
- **证据**：
  1. `cli-main-runtime.ts:1170-1186` 处理 `approval.answer` 时仅向 `pending.resolve(decision)` 传递 `'allowed-once' | 'rejected'`，未读取 `params.reason`；`handleCliNativePermission`（line 2788）与 `HostToolSecurityGate.enforce`（`security-gate.ts:375`）均硬编码默认拒绝文本，导致用户填写的拒绝理由无法传给外部 CLI / ACP 引擎。
  2. `conversation-actions.ts:487-498` 的 `permission.submitted` 事件未携带 `decision_reason`，且 `chat-stream-reducer.ts:360-371` 处理 `permission.resolved` 时仅更新 `status` 与 `decision` 而不合并 `ev.permission_request` 中的 `decision_reason`。
- **未修后果**：用户在外部 CLI / ACP 审批卡拒绝时补充给助手的指示被静默丢弃，违背 `spec.md` 场景 2 与 `specs/im/tool-timeline.md`「拒绝时提交所填理由」；仅收到 `permission.resolved` 事件时前端也无法实时回显拒绝理由。
- **修正方向**：扩展 `cli-main-runtime` 的审批结果结构（携带可选 `reason`）将用户拒绝理由透传至 `handleCliNativePermission` 与 `HostToolSecurityGate.enforce`；同步将 `chat-stream-reducer.ts` 与 `permission.submitted` 事件的 `decision_reason` 合并纳入 `design.md` 与 M1。

#### `R1-W2` [WARNING] 会话列表历史旧卡预览、主时间线通知语言与 Web 站内轻提示存在装配漏点
- **位置**：`design.md`「现状分析 / 关键决策 3 / 接口与数据流」，涉及 `apps/im-server/src/messaging.ts:427-465`、`apps/im-server/src/worker-permission-cards.ts:94-105`、`apps/im-server/src/notification-projector.ts:300-310`、`src/IM/frontend/src/features/chat/hooks/use-global-message-toast.ts:241-258`。
- **证据**：
  1. `messaging.ts:427-465` 的 `conversationRows` 仅读取最新消息的 `m.content`，未读取 `m.permission_request_json`。升级前已落库且位于会话末尾的旧裸 JSON 审批卡（即 `spec.md` 真实 Dogfooding 现场）在不迁移数据库前提下，升级后会话列表预览仍会露出 `write_file {"kind":"edit",...} 已超时`；此外 `worker-permission-cards.ts:94-105` `finish()` 更新 `messages.content` 时未条件同步 `conversations.last_message_preview`。
  2. `notification-projector.ts:300-310` 中 `snapshot.viewerLocales` 仅在 `if (threadRootIds.size > 0)` 块内查询，主时间线 `permission.request` 通知不会加载用户语言偏好，英文用户收到的 `notification_hint.preview_text` 会回退中文。
  3. `use-global-message-toast.ts:241-258` 未纳入 `design.md` / M1，仍直接把 `nested.question` 渲染为 Web/Desktop 站内轻提示，无法随客户端语言实时切换。
- **未修后果**：升级后历史旧审批对话列表仍暴露裸 JSON；英文用户在桌面原生通知与 Web 站内轻提示看到错误语言的审批摘要。
- **修正方向**：在 `messaging.ts` `conversationRows` 为含独立 `permission_request_json` 的末尾消息通过 `presentPermissionRequest` 生成可读预览（兼容历史旧裸 JSON），并在 `worker-permission-cards.ts` `finish()` 条件更新 `conversations.last_message_preview`；在 `notification-projector.ts` 对 `permission.request` 同样查询 `viewerLocales`；在 `use-global-message-toast.ts` 接入共享 `presentPermissionRequest`。

#### `R1-W3` [WARNING] `./scripts/docs-check` 失败（4 处断链）且 `specs/im/tool-timeline.md` Requirement 标题与正文自相矛盾
- **位置**：`design.md:282-285`、`docs/changes/feat-1208-permission-approval-card-ux/specs/im/tool-timeline.md:14-35`。
- **证据**：
  1. 实跑 `./scripts/docs-check` 退出码 `1`，报 4 处 `[BROKEN_LINK]`：`design.md:282-285` 将指向 `docs/specs/...` 的相对路径误写为 `../../../specs/...`（`docs/changes/<unit>/design.md` 到 `docs/` 仅两层，应为 `../../specs/...`）。
  2. `specs/im/tool-timeline.md:14` 在 `## MODIFIED Requirements` 保留旧标题 `### Requirement: 待决权限卡提供常驻选填的拒绝理由输入框`（含「常驻」），但其正文与 Scenario 明确改为非默认展开的轻量可选触发入口（方案 A，“不以厚重暗色多行文本框挤压整卡视觉”）。
- **未修后果**：文档完整性检查直接阻断 CI；归并后长青契约标题与正文自相矛盾，误导后续维护与验收。
- **修正方向**：将 `design.md:282-285` 链接修正为 `../../specs/...` 并确认 `./scripts/docs-check` 通过；在 `specs/im/tool-timeline.md` 通过 `## RENAMED Requirements`（或 `REMOVED` + `ADDED`）把 Requirement 标题更新为与方案 A 一致的表述（例如 `待决权限卡提供轻量可选的拒绝理由入口`）。

#### `R1-W4` [WARNING] `@nano/product-contracts/permission-presentation` 子路径导出与依赖红线白名单冲突，且 Runbook 缺少 iOS 可执行命令与验证深度口径
- **位置**：`design.md`「关键决策 1 / 五端对齐矩阵 / 本次审查安排 / Runbook for Reviewer / M1 范围」，对照 `tests/contract/test_runtime_dependency_contract.py:42-222`、`src/IM/ios/scripts/build.sh:29-38`。
- **证据**：
  1. `tests/contract/test_runtime_dependency_contract.py` 的 `ALLOWED` 逐包白名单限定了允许 import 的 `@nano/product-contracts/*` 子路径，当前不含 `@nano/product-contracts/permission-presentation`。若按 `design.md` 关键决策 1 在 `personal-assistant`、`im-server`、`src/IM/frontend` 中直接按子路径 import，将触发架构红线单测失败；而 barrel `@nano/product-contracts` 已在所有受影响包白名单内。
  2. `Runbook for Reviewer` 未给出本仓真实的 iOS 单测/契约校验命令（`NANO_IOS_SIMULATOR_ID=<udid> NANO_IOS_BUILD_ROOT=<dir> ./src/IM/ios/scripts/build.sh unit-test`，自动涵盖 `check-http-transports.py`、`native-http-projections.ts` 与 `NanoIMTests`）；同时 iOS 包含独立审批卡去重气泡、5 态重排与 Work 权限条等 SwiftUI 布局改动，审查安排仅写“如本机模拟器可用补跑视觉核对”，未明确 Gate 4 `frontend-experience-review` 对 iOS 的实测/截图预期边界。
- **未修后果**：实施阶段按子路径 import 会被 `test_runtime_dependency_contract.py` 阻断；Gate 4 审查者按 Runbook 无法直接执行 iOS 验证，且可能因 iOS 视觉实测口径不清触发 `Blocked (Inconclusive)` 返工。
- **修正方向**：明确消费者统一从 `@nano/product-contracts` 导出入口引用（或在 `design.md` 与 M1 显式纳入 `tests/contract/test_runtime_dependency_contract.py` 白名单更新）；在 `Runbook for Reviewer` 补齐 `./src/IM/ios/scripts/build.sh unit-test` 命令与短 `askTimeoutSec` ACP 超时复现配置说明，并在 `本次审查安排` 明确 iOS 的验证深度与必查证据。

### Recommendations

- **`R1-R1`**：`packages/cli-runtime/src/runtime/cli-main-runtime.ts:2411` 与 `cli-workers.ts:609` 将外部 CLI 主 Agent 派发的一级 `LocalCliWorkers` 审批统一复用 `handleCliNativePermission(slot, ...)`，目前上报为 `isMainAgent: true`（丢失具体子 Worker 的 `label`/`runtime`/`workerId`）。本次虽自动共享 ACP 语义化与本地超时收尾，若顺手透传子 Worker 元数据，来源归属将更精准。
- **`R1-R2`**：建议在 `design.md` 补充两处微交互细节以免实施自由发挥：（1）待决卡「有效期提示」的展示粒度（如剩余分钟/截止时间）以及客户端本地时钟越过 `expires_at` 但服务端 `expire()` 尚未推送时的过渡态；（2）Web/Desktop 方案 A 单行拒绝理由输入框的键盘提交约定（建议仅点击「拒绝」按钮提交，避免中文输入法选词回车误触发拒绝）。


### Author Resolutions

- **`R1-C1`**：`accepted` — 已在 `design.md`（「现状分析 / 关键决策 3 / 接口与数据流 / 五端对齐矩阵 / M1 范围」）补齐 `apps/im-server/src/message-records.ts` `loadHistory(summary=true)` 对独立审批卡（含旧卡）完整保留 `permission.value` 的规则，并纳入 `packages/product-contracts/src/im-chat-http.ts` 与 `src/IM/ios/NanoIM/Features/Chat/ChatModels.swift` 扩展字段及单线程精简终态安全解码。
- **`R1-C2`**：`accepted` — 已在 `design.md`（「现状分析 / 关键决策 4 / 五端对齐矩阵 / M1 范围」）纳入 `packages/dsh-integration/src/index.ts` `waitForApproval` 显式区分定时器超时 `timed_out` 与 `unavailable`（不限于 `request.worker`）及全路径下发 `expiresAt`，同步纳入 `packages/personal-assistant/src/single-thread.ts` 透传 `expires_at`、可选语义字段与终态标准化，并修正 `message-records.ts` `withHumanApproval`/`withSummary` 避免非用户拒绝计入 `denied`。
- **`R1-C3`**：`accepted` — 已将 `specs/im/agent-work.md` 锚点修正为 canonical `### Requirement: 工作轨迹保留可检查的执行明细` 并保留 Web / Desktop（完整页与右侧实时 Work 栏）/ 原生 iOS 全范围；已在 `design.md`（「现状分析 / 关键决策 3 / 五端对齐矩阵 / 审查安排 / M1 范围」）纳入 `src/IM/ios/NanoIM/Features/Agents/AgentWorkView.swift`（`AgentWorkPermissionView`）与 `src/IM/frontend/src/features/chat/artifacts/sidebar-agent-work-view.tsx`。
- **`R1-W1`**：`accepted` — 已在 `design.md`（「现状分析 / 关键决策 2 / 接口与数据流 / M1 范围」）扩展 `HostApprovalDecision` 携带可选 `reason`、`cli-main-runtime.ts` `approval.answer` 透传 `params.reason` 至外部 CLI/ACP 引擎，并纳入 `conversation-actions.ts` `permission.submitted` 与 `chat-stream-reducer.ts` 的 `decision_reason` 实时合并。
- **`R1-W2`**：`accepted` — 已在 `design.md`（「现状分析 / 关键决策 3 / 审查安排 / M1 范围」）纳入 `apps/im-server/src/messaging.ts` `conversationRows` 读取 `permission_request_json` 生成可读预览（兼容历史旧卡）、`worker-permission-cards.ts` `finish()` 条件更新 `conversations.last_message_preview`、`notification-projector.ts` 主时间线 `permission.request` 查询 `viewerLocales`，以及 `use-global-message-toast.ts` 接入 `presentPermissionRequest`。
- **`R1-W3`**：`accepted` — 已将 `design.md` 4 处 `../../../specs/...` 修正为 `../../specs/...` 并重新验证 `./scripts/docs-check` 通过；已在 `specs/im/tool-timeline.md` 通过 `## RENAMED Requirements` 将 Requirement 标题同步更新为 `待决权限卡提供轻量可选的拒绝理由入口`，消除标题与方案 A 正文矛盾。
- **`R1-W4`**：`accepted` — 已明确 TypeScript 消费方统一从既有白名单 barrel `@nano/product-contracts` 引用，不新增未登记子路径；已在 `design.md` `Runbook for Reviewer` 与 `本次审查安排` 补齐 `./src/IM/ios/scripts/build.sh unit-test` 可执行命令、短 `askTimeoutSec` ACP 超时复现步骤与 Gate 4 iOS 视觉验证深度口径。
- **`R1-R1`**：`accepted` — 已在 `design.md`（「现状分析 / 关键决策 2 / M1 范围」）纳入 `cli-workers.ts` 向 `handleCliNativePermission` 透传一级子 Worker 的 `{ workerId, label, runtime, runtimeDisplayName }` 元数据。
- **`R1-R2`**：`accepted` — 已在 `design.md`（「关键决策 3 / 本次审查安排 / M1 退出标准」）与 `specs/im/tool-timeline.md` 明确待决有效期展示、本地超期过渡禁用态及方案 A 单行拒绝理由回车不误触提交约定。


## Round 2

### Metadata

- **Reviewer**: independent `change-design-reviewer` (subagent `bb5c0ae2-6c0d-47d7-834f-ac465ec00d02`)
- **Target**: `unit/feat-1208-permission-approval-card-ux` @ `c7aa491575c5b991c4fccc08a28f275eba61393c`
- **Worktree**: `/Users/czj/Repos/nano-multiagent/.worktrees/feat-1208-permission-approval-card-ux`
- **review_mode**: `delta`
- **mode_reason**: 本轮修订完全围绕 Round 1 提出的 3 CRITICAL / 4 WARNING / 2 Recommendations 展开，涉及有界改动（补充 M1 落点、调整 `HostApprovalDecision` 接口类型、修正 2 份 delta-spec 及文档链接）；需求、`spec.md`、核心架构边界与单 Milestone 结构未变。本轮重点核实全部 R1 问题闭环与新增修订的连带波及面，未变化部分沿用 Round 1 证据。
- **started_at**: `2026-12-28T11:21:41+09:00`
- **completed_at**: `2026-12-28T11:22:43+09:00`
- **duration**: `1m 02s`

### Verdict

**Issues Found** — `1 CRITICAL / 0 WARNING`（`0 Recommendations`）

### Coverage 与证据

- **本轮 delta 范围核实**：
  - 独立运行 `git diff 7e63bef9ce457a197d4114aef31c82befa61f810..HEAD --stat` 确认仅修改 `design.md`、`specs/im/agent-work.md`、`specs/im/tool-timeline.md` 与 `design-review.md`（Round 1 原文未改动，仅追加 `Author Resolutions`）。
  - 独立运行 `./scripts/docs-check`（通过：`265 maintained Markdown sources, 77 required routes`）与 `python3 scripts/check_platform_parity.py --base-ref origin/develop`（通过：`8 changed file(s) verified`）。
  - 针对 Round 2 新增的 `HostApprovalDecision` 对象化接口变更（`design.md:213`），检索全仓 `HostApprovalDecision` / `requestHumanApproval` 全部引用并核查 `packages/cli-runtime/src/computer/computer-gate-executor.ts:160-250` 与 `packages/cli-runtime/src/runtime/cli-main-runtime.ts:2366`，发现遗漏调用方导致 `computer_use` 审批放行被破坏（见 `R2-C1`）。
  - 针对 Round 2 新增的 DSH `waitForApproval` 改动，核查 `packages/dsh-integration/src/index.ts:23,670-715,2322-2342`，确认 DSH 内部返回类型 `ApprovalOutcome` 与产品通知 `approval.resolved` 已解耦，改用独立定时器超时标记可同时满足 `@deepseek-ai/dsh-user-approval` 类型约束与单线程 `timed_out` 通知，无兼容性冲突。
  - 对照 canonical `docs/specs/im/agent-work.md:36,69-75` 与 `docs/specs/im/tool-timeline.md:233`，确认修订后的两份 delta-spec 锚点准确、范围完整且无语义自相矛盾。
- **未变化部分**：`spec.md`、`specs/gateway/tool-approval.md`、`specs/im/ios-client.md`、原型边界判断、一次性部署迁移、录屏计划与 Desktop/Node 架构红线（`retained_from: Round 1`，本轮无新增影响）。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮证据 | 状态 |
|---|---|---|---|
| `R1-C1` | `accepted` | `design.md`（现状分析 / 关键决策 3 / 接口与数据流 §2 / M1）已明确 `message-records.ts` `loadHistory(summary=true)` 对独立审批卡保留完整 `permission.value`，并纳入 `im-chat-http.ts` 与 `ChatModels.swift` 扩展字段及精简终态解码。 | `closed` |
| `R1-C2` | `accepted` | `design.md`（现状分析 / 关键决策 4 / 5 / M1）已纳入 `dsh-integration/src/index.ts` `waitForApproval` 区分定时器超时 `timed_out` 与 `unavailable` 并下发 `expiresAt`、`single-thread.ts` 透传有效期与语义字段，以及 `withHumanApproval`/`withSummary` 隔离非用户拒绝。 | `closed` |
| `R1-C3` | `accepted` | `specs/im/agent-work.md` 锚点已更正为 canonical `### Requirement: 工作轨迹保留可检查的执行明细` 且恢复 Web/Desktop（完整页与右侧 Work 栏）/ 原生 iOS 全范围；`design.md` 与 M1 已纳入 `AgentWorkView.swift` 与 `sidebar-agent-work-view.tsx`。 | `closed` |
| `R1-W1` | `accepted` | `design.md`（关键决策 2 / 接口与数据流 §2-3 / M1）已纳入 `cli-main-runtime.ts` `approval.answer` 透传 `params.reason` 及 `conversation-actions.ts`/`chat-stream-reducer.ts` 同步 `decision_reason`。（该修订引入的新接口波及问题另记为 `R2-C1`。） | `closed` |
| `R1-W2` | `accepted` | `design.md`（现状分析 / 关键决策 3 / M1）已纳入 `messaging.ts` `conversationRows` 读取 `permission_request_json` 派生预览（兼容历史旧卡）、`worker-permission-cards.ts` `finish()` 条件同步 `conversations.last_message_preview`、`notification-projector.ts` 主时间线查 `viewerLocales` 与 `use-global-message-toast.ts`。 | `closed` |
| `R1-W3` | `accepted` | `design.md:303-306` 相对链接已修正为 `../../specs/...`，独立复跑 `./scripts/docs-check` 通过；`specs/im/tool-timeline.md` 已通过 `## RENAMED Requirements` 将标题改为 `待决权限卡提供轻量可选的拒绝理由入口`，与方案 A 正文一致。 | `closed` |
| `R1-W4` | `accepted` | `design.md` 已明确 TypeScript 消费方统一经已登记白名单的 `@nano/product-contracts` barrel 引用；`Runbook for Reviewer` 已补全 `./src/IM/ios/scripts/build.sh unit-test` 与短 `askTimeoutSec` ACP 复现步骤，`本次审查安排` 已明确 iOS 验证深度与未实测边界。 | `closed` |
| `R1-R1` | `accepted` | `design.md`（现状分析 / 关键决策 2 / M1）已纳入 `cli-workers.ts` 向 `handleCliNativePermission` 透传一级子 Worker 的 `{ workerId, label, runtime, runtimeDisplayName }` 元数据。 | `closed` |
| `R1-R2` | `accepted` | `design.md`（关键决策 3 / 审查安排 / M1）与 `specs/im/tool-timeline.md` 已明确待决有效期提示、本地超期过渡禁用态及方案 A 单行拒绝理由回车不误触提交。 | `closed` |

### Issues

#### `R2-C1` [CRITICAL] `HostApprovalDecision` 改为对象形态但遗漏真实调用方 `computer-gate-executor.ts`，将导致 `computer_use` 审批放行被破坏
- **位置**：`design.md`「现状分析 / 关键决策 2 / 接口与数据流 §2 / M1 范围」，涉及真实代码 `packages/cli-runtime/src/computer/computer-gate-executor.ts:7,52,166-245`、`packages/cli-runtime/src/runtime/cli-main-runtime.ts:2366`、`packages/cli-runtime/src/mcp/security-gate.ts:54,87,367`。
- **证据**：
  1. Round 2 将 `packages/cli-runtime/src/mcp/security-gate.ts` 中的 `HostApprovalDecision` 从 `'allowed-once' | 'rejected'` 改为纯对象类型 `{ outcome: 'allowed-once' | 'rejected' | 'timed-out'; reason?: string }`（`design.md:213`）。
  2. 真实装配入口 `packages/cli-runtime/src/runtime/cli-main-runtime.ts:2366` 将 `this.requestOwnerApproval(slot, req, approvalSignal)` 直接传给 `HostComputerGateExecutor` 的 `requestHumanApproval`。
  3. `packages/cli-runtime/src/computer/computer-gate-executor.ts:176,198,243` 三处均以字符串严格相等判断是否放行（`if (approved === 'allowed-once')`、`if (decision !== 'allowed-once')`、`if (decision === 'allowed-once')`），且该文件未被纳入 `design.md` 或 M1 范围；此外 `packages/cli-runtime/tests/` 下有 7 个测试文件的 `requestHumanApproval` 桩直接返回字符串 `'allowed-once'` / `'rejected'`。
- **未修后果**：若按当前设计仅修改 `security-gate.ts` 与 `cli-main-runtime.ts` 而遗漏 `computer-gate-executor.ts`，不仅 `@nano/cli-runtime` 编译及既有测试会直接报错，而且在运行时即使用户在卡片上点击允许，`({ outcome: 'allowed-once' } === 'allowed-once')` 也会恒为 `false`，导致所有需人工确认的 `computer_use` 操作（含 `desktop:read_clipboard` 与单线程安全审核升级）全部被误判拒绝。
- **修正方向**：将 `packages/cli-runtime/src/computer/computer-gate-executor.ts` 纳入 `design.md` 与 M1 范围并同步适配 `HostApprovalDecision`（推荐将 `HostApprovalDecision` 定义为兼容字符串与对象结果的联合类型并提供 `normalizeHostApprovalDecision` 辅助函数，在 `security-gate.ts` 与 `computer-gate-executor.ts` 统一解包 `outcome`/`reason` 透传拒绝理由与超时说明，同时保持既有测试桩向后兼容）。

### Recommendations

无。


### Author Resolutions

- **`R2-C1`**：`accepted` — 已将 `packages/cli-runtime/src/computer/computer-gate-executor.ts` 纳入 `design.md`（「现状分析 / 关键决策 2 / 接口与数据流 §2 / M1 范围」），并将 `HostApprovalDecision` 调整为兼容字符串与对象的联合类型 `HostApprovalOutcome | { outcome: HostApprovalOutcome; reason?: string }` + `normalizeHostApprovalDecision` 统一解包，覆盖 `HostToolSecurityGate.enforce`、`HostComputerGateExecutor` 全部三处人工确认点及既有测试桩兼容性。


## Round 3

### Metadata

- **Reviewer**: independent `change-design-reviewer` (subagent `bb5c0ae2-6c0d-47d7-834f-ac465ec00d02`)
- **Target**: `unit/feat-1208-permission-approval-card-ux` @ `b4e671ec0598339f588466508b04f580a5e20bb5`
- **Worktree**: `/Users/czj/Repos/nano-multiagent/.worktrees/feat-1208-permission-approval-card-ux`
- **review_mode**: `closure`
- **mode_reason**: 本轮仅针对 Round 2 唯一的 `R2-C1` 修订 `design.md` 4 处局部文本（纳入 `computer-gate-executor.ts` 并将 `HostApprovalDecision` 调整为向后兼容联合类型 + `normalizeHostApprovalDecision`），未触及需求、其他共享接口、delta-spec 或里程碑结构。
- **started_at**: `2026-12-28T11:24:10+09:00`
- **completed_at**: `2026-12-28T11:24:34+09:00`
- **duration**: `24s`

### Verdict

**Approved** — `0 CRITICAL / 0 WARNING`（`0 Recommendations`）

### Coverage 与证据

- **本轮 closure 核实**：
  - 独立运行 `git diff c7aa491575c5b991c4fccc08a28f275eba61393c..HEAD` 确认仅修改 `design.md` 4 处与 `design-review.md`（仅在 Round 2 末尾追加 `Author Resolutions`，历史 Round 原文未改动）。
  - 核实 `design.md` 第 12、98、213、339 行：已完整纳入 `packages/cli-runtime/src/computer/computer-gate-executor.ts`，定义 `HostApprovalOutcome = 'allowed-once' | 'rejected' | 'timed-out'`、`HostApprovalDecision = HostApprovalOutcome | { outcome: HostApprovalOutcome; reason?: string }` 与 `normalizeHostApprovalDecision(decision)`，同时覆盖 `HostToolSecurityGate.enforce`、`HostComputerGateExecutor` 三处人工确认分支及既有返回字符串测试桩的向后兼容，无新增波及风险。
  - 独立复跑 `./scripts/docs-check`（通过：`265 maintained Markdown sources, 77 required routes`）与 `python3 scripts/check_platform_parity.py --base-ref origin/develop`（通过：`8 changed file(s) verified`）。
- **未变化部分**：其余架构、数据流、delta-spec、五端对齐、原型边界、审查与录屏安排、Runbook 及 M1 退出标准均未再变动（`retained_from: Round 1 / Round 2`）。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮证据 | 状态 |
|---|---|---|---|
| `R2-C1` | `accepted` | `design.md`（现状分析 / 关键决策 2 / 接口与数据流 §2 / M1 范围）已纳入 `packages/cli-runtime/src/computer/computer-gate-executor.ts`，并将 `HostApprovalDecision` 定义为兼容字符串与对象的联合类型 + `normalizeHostApprovalDecision` 统一解包，完整覆盖 `HostToolSecurityGate.enforce`、`HostComputerGateExecutor` 三处人工确认分支及既有测试桩兼容性。 | `closed` |

### Issues

无。

### Recommendations

无。
