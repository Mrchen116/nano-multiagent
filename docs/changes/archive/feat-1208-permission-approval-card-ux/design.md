# feat-1208: 权限审批卡自然语言呈现、完整终态闭环与标准 ACP 兼容 — 技术方案

> 对齐: [spec.md](spec.md)

## Changelog

## 现状分析

### 涉及范围

- **共享契约与展示抽象**：`packages/product-contracts/src/chat.ts`、`packages/product-contracts/src/chat-codec.ts`、`packages/product-contracts/src/im-chat-http.ts`、`packages/product-contracts/src/runtime-notification.ts`、`packages/product-contracts/src/permission-presentation.ts`（新建并从 `packages/product-contracts/src/index.ts` barrel 统一导出）、`src/IM/shared/permission-presentation-vectors.json`（新建跨端回归向量）。
- **外部 CLI & 标准 ACP 运行时**：`packages/cli-runtime/src/drivers/acp-driver.ts`（保留标准 ACP `title`/`locations`/`kind`）、`packages/cli-runtime/src/mcp/security-gate.ts`（将 `HostApprovalDecision` 扩展为兼容字符串与对象的联合类型并提供 `normalizeHostApprovalDecision` 解包辅助函数、扩展 `HostApprovalRequest` 可选语义字段）、`packages/cli-runtime/src/computer/computer-gate-executor.ts`（三处 `requestHumanApproval` 调用统一经 `normalizeHostApprovalDecision` 解包放行并透传拒绝理由与超时说明）、`packages/cli-runtime/src/runtime/cli-workers.ts`（一级子 Worker 透传真实 `worker` 元数据）、`packages/cli-runtime/src/runtime/cli-main-runtime.ts`（移除 `${toolName} ${JSON.stringify(summary)}` 拼接、透传 `approval.answer` 的 `params.reason` 与子 Worker 元数据、补齐基于 `askTimeoutSec` 的本地审批超时收口，仅透传上游显式原因而不凭路径编造触发原因）。
- **DSH 外部 Worker 与单线程审批**：`packages/dsh-integration/src/index.ts`（`askWorkerOwner` 停止向 `reason` 拼接 `JSON.stringify(safeSummary)` 并透传结构化元数据；`waitForApproval` 显式区分定时器到期 `timed_out` 与连接/进程不可用 `unavailable` 并为单线程审批一并下发 `expiresAt`）。
- **节点审批桥接**：`packages/personal-assistant/src/worker-approvals.ts`（透传结构化审批字段并用共享 presenter 生成可读 `question`，不再搬运裸 JSON）、`packages/personal-assistant/src/single-thread.ts`（`approvalAdmitted` 透传 `expires_at` 与可选语义字段，`resolveApproval` 标准化透传 `timed_out`/`cancelled`/`unavailable`）。
- **IM 中心服务端**：`apps/im-server/src/worker-permission-cards.ts`（`create`/`finish` 写入可读短句预览、并在结束会话最新消息时条件同步 `conversations.last_message_preview`）、`apps/im-server/src/conversation-actions.ts`（提交拒绝理由写入 `decision_reason` 并随 `permission.submitted` 广播，保留 `reason` 兼容而不覆盖请求侧 `request_reason`/`reason_code`）、`apps/im-server/src/message-records.ts`（`loadHistory(summary=true)` 对独立审批卡保留完整 `permission.value` 避免刷新裁切；`withHumanApproval` 与 `withSummary` 区分 `user_allow`/`user_deny` 与 `approval_timed_out`/`approval_cancelled`/`approval_unavailable`）、`apps/im-server/src/messaging.ts`（`conversationRows` 读取 `m.permission_request_json` 为独立审批卡及历史旧卡生成可读列表预览）、`apps/im-server/src/notification-projector.ts`（主时间线 `permission.request` 同样加载 `viewerLocales` 并输出对应语言可读 `preview_text`）。
- **Web / Desktop 共享前端与 Work 视图**：`src/IM/frontend/src/features/chat/chat-types.ts`、`src/IM/frontend/src/features/chat/chat-stream-reducer.ts`（`permission.submitted`/`permission.resolved` 同步 `decision_reason` 与权限字段）、`src/IM/frontend/src/features/chat/components/permission-card.tsx`、`src/IM/frontend/src/features/chat/components/message-contents.tsx`、`src/IM/frontend/src/features/chat/components/tool-presentation.ts`、`src/IM/frontend/src/features/chat/components/tool-calls-panel.tsx`、`src/IM/frontend/src/features/chat/hooks/use-global-message-toast.ts`、`src/IM/frontend/src/features/settings/agents/agent-work-controls.tsx`、`src/IM/frontend/src/features/settings/agents/agent-work-presenters.tsx`、`src/IM/frontend/src/features/chat/artifacts/sidebar-agent-work-view.tsx`、`src/IM/frontend/src/styles/global.css`、`src/IM/frontend/src/i18n/{zh,en}.json`。
- **iOS 原生客户端**：`src/IM/ios/NanoIM/Features/Chat/ChatModels.swift`、`src/IM/ios/NanoIM/Features/Chat/ChatPermissionPresentation.swift`（新建）、`src/IM/ios/NanoIM/Features/Chat/ChatMessageView.swift`、`src/IM/ios/NanoIM/Features/Agents/AgentWorkView.swift`（`AgentWorkPermissionView`）、`src/IM/ios/Tests/`（跨端向量、解码与状态单元测试）。

### 既有约束

- **依赖边界（`AGENTS.md` & `tests/contract/test_runtime_dependency_contract.py`）**：`PA`/`Channels`/`IM` 不可 import DSH，严禁跨包相对路径绕过；所有 TypeScript 消费方统一通过已登记在白名单内的 barrel `@nano/product-contracts` 引用 `permission-presentation` 导出，不新增未登记子路径。
- **单次授权安全红线（`docs/specs/gateway/tool-approval.md`）**：外部 Worker 与标准 ACP 审批仍只允许单次 `allow_once` / `deny`，不得向用户暴露第三方引擎的 `allow_always`；过期、取消或终局拒绝后迟答不可复活原调用。
- **协议与首屏摘要向后兼容（`packages/product-contracts/src/chat-codec.ts`、`im-chat-http.ts`、`message-records.ts`）**：`worker_permission_request` 保留必填字符串 `question` 与 `tool_input` 对象及幂等校验；新增结构化语义字段全部为可选扩展字段，不破坏旧节点或旧客户端解码；`loadHistory(summary=true)` 必须保留独立审批卡（含旧卡）的完整展示字段，确保首屏与刷新回看可用。
- **历史数据无迁库约束（`spec.md`）**：不执行历史 SQLite 迁移，升级前已落库的旧独立审批消息（`messages.content` 含裸 JSON + `已超时`）须在聊天流与会话列表预览中直接从持久化 `permission_request_json` 解析呈现。
- **桌面原生通知复用边界**：`apps/desktop/src/notifications/classification.rs:160-172` 已优先使用 `notification_hint.preview_text` 作为 `ChatPermission` 弹窗正文，无需改 Rust 代码。
- **无 Agent Context / 内置 Skill 变化**：改动不触及系统提示词、记忆投影或 `packages/personal-assistant/assets/skills/`（已检索确认内置 Skills 无审批卡格式约定）；外部 CLI 超时返回的拒绝文本与 DSH 既有 `'Worker approval timed out.'` 保持同一工具拒绝契约，无需新增 `agent-context-review`。

### 可复用能力

- **复用 `packages/product-contracts/src/approval.ts`**：`approvalDefaults.askTimeoutSec`（默认 `600` 秒）已作为权威超时常量被 DSH 使用，`cli-main-runtime` 直接复用该配置与默认值，避免两套超时口径。
- **复用 `packages/cli-runtime/src/drivers/drivers.ts` 的 `actionTarget`**：已在源头过滤文件内容并仅保留目标参数（`Path`/`path`/`command`/`url` 等），继续复用作为脱敏入参基础。
- **复用 `src/IM/frontend/src/features/chat/components/event-source-proposal-card.tsx` 与 `credential-request-card.tsx` 浅色卡片体系**：沿用 `rounded-2xl border border-[var(--im-border)] bg-white p-4 shadow-xs`、语义色状态胶囊（`bg-emerald-50` / `bg-amber-50` / `bg-rose-50` / `bg-slate-100`）和清晰的按钮主次，与同聊天流其他系统卡片保持视觉一体。
- **复用 `src/IM/shared/*-vectors.json` 跨端测试向量模式**：与 `agent-status-vectors.json`、`credential-handoff-vectors.json` 一致，用共享 JSON 向量锁死 TypeScript 与 Swift 的动作标题、目标提取、终态徽章与旧卡兼容一致性。
- **改造既有卡片与 Work 视图组件**：原地升级 `PermissionCard`、`WorkPermissionNotice`、`sidebar-agent-work-view.tsx`、`ChatPermissionCard`、`AgentWorkPermissionView`，不引入平行组件。
- **不复用 `worker-permission-cards.ts` 现有的 `${card.question}\n\n${outcomeLabels[decision]}` 文本拼接**：改由共享 `presentPermissionRequest` 生成简洁可读的列表预览、搜索文本与回退正文。

### 相关历史

- `feat-434` / `feat-440`：确立了单线程工具审批在 `resolved` 时并入 `ToolCallsPanel` 闸门区及 Web 端拒绝理由输入契约；本单保留单线程终态收进工具面板的轻量原则，同时将无工具面板的独立审批卡拆回持久终态审计卡，并将单线程工具行闸门区细化到区分超时、取消与失效。
- `feat-1168` / `feat-1201`：完善了外部 CLI 主运行引擎与自定义 ACP v1 引擎（`acp:<slug>`）接入与审批策略边界；本单补齐 ACP 标准字段呈现与 `cli-main-runtime` 超时收尾闭环。

## 架构总览

本方案在 `@nano/product-contracts` barrel 引入单一语义呈现层 `permission-presentation`，并打通“外部引擎标准字段采集 → 节点同源超时收尾与理由回传 → IM 中心结构化落库、摘要保真与多语预览 → 全端统一卡片与 Work/工具行渲染”全链路：

```mermaid
flowchart LR
  subgraph Runtime["外部引擎与 DSH 运行时"]
    ACP["acp-driver (Antigravity / acp:*)<br/>kind + locations + title + target"]
    CLI["cli-main-runtime + cli-workers<br/>本地 askTimeoutSec 定时器<br/>拒绝理由与显式背景回传"]
    DSH["dsh-integration<br/>askWorkerOwner 干净元数据<br/>waitForApproval 全量 timed_out"]
  end

  subgraph Shared["@nano/product-contracts (barrel)"]
    PP["permission-presentation.ts<br/>ACP优先语义推导 / 预览短句 / 旧卡解析"]
    VEC["src/IM/shared/<br/>permission-presentation-vectors.json"]
  end

  subgraph Bridge["节点与 IM 中心"]
    WA["personal-assistant<br/>worker-approvals / single-thread"]
    IM["im-server<br/>worker-permission-cards / conversation-actions<br/>message-records / messaging / notification-projector"]
  end

  subgraph Clients["多端呈现"]
    WEB["Web / Desktop 共享前端<br/>PermissionCard / WorkPermissionNotice<br/>SidebarAgentWorkView / ToolCallsPanel / Toast"]
    IOS["iOS 原生 SwiftUI<br/>ChatPermissionPresentation<br/>ChatPermissionCard / AgentWorkPermissionView"]
  end

  ACP --> CLI
  CLI --> WA
  DSH --> WA
  PP --> WA
  PP --> IM
  PP --> WEB
  VEC -.双端向量一致性.-> PP
  VEC -.双端向量一致性.-> IOS
  WA --> IM
  IM --> WEB
  IM --> IOS
```

**Before vs After**：
- **Before**：`cli-main-runtime` 与 `dsh-integration` 在源头拼接裸 JSON；`message-records.ts` 摘要查询截断所有已决卡片字段；`cli-main-runtime` 无超时定时器且丢弃用户拒绝理由；DSH 单线程超时固定报 `unavailable`；Web 终态删除独立卡片只留灰气泡，iOS 聊天与 Work 终态双显示并误显绿勾/英文枚举，Web 右侧实时 Work 栏与列表预览/站内轻提示均缺语义化。
- **After**：源头传标准 ACP/工具结构化字段并透传真实拒绝理由与子 Worker 归属；`cli-main-runtime` 与 DSH 全路径按 `askTimeoutSec` 准确产出 `timed_out` 并回执落账；IM 摘要查询对独立审批卡完整保真、列表与多语通知可读；Web/Desktop/iOS 聊天流、完整 Work 页、右侧实时 Work 栏与单线程工具行全链路一致。

## 关键决策

### 1. 采用“标准 ACP v1 优先 + 全运行时兼容”的共享语义呈现模块（`@nano/product-contracts` barrel + 浏览器安全子路径导出 + 共享向量）
- **理由**：标准 ACP v1 的 `session/request_permission` 已提供 `toolCall.kind`（`edit` / `delete` / `move` / `execute` / `fetch` / `read` / `search` / `other`）、`toolCall.locations` 与 `toolCall.title`。以标准 ACP 字段为第一优先级，再结合 `tool_name` 与脱敏 `tool_input` 精细化，使内置 Antigravity、任意自定义 `acp:<slug>` harness 以及 Codex / Claude Code / DSH / MCP 工具免硬编码即可生成自然语言标题与关键目标。后端包经 `@nano/product-contracts` barrel 引用，浏览器前端经已登记在 `package.json` 与 `test_runtime_dependency_contract.py` 白名单中的纯浏览器安全子路径 `@nano/product-contracts/permission-presentation` 引用（避免将 barrel 中的 `node:crypto` 拉入 Vite 浏览器包）；iOS Swift 实现通过 `src/IM/shared/permission-presentation-vectors.json` 校验完全一致。
- **拒绝备选**：(a) 在后端把中文文案拼死写入 `question` 字段——无法随客户端中英文切换，且无法自动改善历史旧卡；(b) 绕过白名单私下深链内部文件——违背依赖契约红线。
- **风险**：部分第三方 ACP harness 可能传泛化 `kind: "other"` 或把长文本塞进 `title`。应对：`title` 做长度截断与去重检查（若与 `tool_name` 或裸 JSON 重复则忽略），并从 `locations` 与 `tool_input` 兜底提取单行关键目标。

### 2. 分离请求背景（`request_reason` / `reason_code`）与用户决策理由（`decision_reason`），并打通全链路理由与子 Worker 透传
- **理由**：`apps/im-server/src/conversation-actions.ts:483` 提交审批时会覆写 `card.reason`，且 `cli-main-runtime.ts:1170-1186` 丢弃了 `approval.answer` 携带的 `params.reason`，`chat-stream-reducer.ts` 也未同步 `decision_reason`。引入可选字段 `action_kind`、`action_title`、`locations`、`reason_code`（保留扩展位，不由宿主凭路径猜测编造）、`request_reason` 与 `decision_reason`：
  - `conversation-actions.ts` 提交时写入 `decision_reason`（继续保留 `reason` 兼容既有消费方与 `invalidated` 场景），并在 `permission.submitted` 事件透传 `decision_reason`；
  - `chat-stream-reducer.ts` 在 `permission.submitted` / `permission.resolved` 中合并 `decision_reason` 与权限卡元数据；
  - `cli-main-runtime.ts` 扩展审批决断载荷携带 `reason?: string`（`HostApprovalDecision` 采用兼容既有字符串与对象的联合类型并由 `normalizeHostApprovalDecision` 统一解包），将用户拒绝理由与超时说明一并送达 `handleCliNativePermission`、`HostToolSecurityGate.enforce` 与 `HostComputerGateExecutor`（覆盖 `computer_use` 与 `desktop:read_clipboard` 三处审批点，同时兼容既有测试桩）；同时从 `cli-workers.ts` 透传一级子 Worker 的 `{ workerId, label, runtime, runtimeDisplayName }`，避免子 Worker 审批被标成主助手；
  - 仅在上游引擎或审核明确提供说明时设置 `request_reason`，不由宿主凭路径反推或编造 ACP 未提供的触发原因。
- **拒绝备选**：复用单一 `reason` 字段同时承载触发背景与拒绝理由——会导致留空拒绝时清掉触发背景或在终态误把触发背景当成用户拒绝理由。
- **风险**：`worker-permission-cards.ts` 重试幂等校验需保持稳定。应对：仅比较同次请求不变的核心字段，不因提交后写入的 `decision_reason` 破坏幂等语义。

### 3. 摘要查询对独立审批卡完整保真、统一卡片生命周期、列表/多语通知可读与旧卡免迁库兼容
- **理由**：
  - **首屏与刷新保真**：`apps/im-server/src/message-records.ts:424-440`（`loadHistory(summary=true)`）在 Web/Desktop 首屏、翻页和预览路径被广泛调用；此前它把所有 `status='resolved'` 权限卡裁成 5 个极简字段，直接抹掉独立审批卡与历史旧卡的 `worker`/`tool_name`/`tool_input`/`question`/`decision_reason`。修正为：仅对挂载在工具过程面板上的单线程已决审批做精简裁剪；对独立审批卡（`permission.value->>'worker' IS NOT NULL` 或 `scoped.tool_calls_json IS NULL OR scoped.tool_calls_json='[]'` 或存在 `worker_permission_cards` 记录）在摘要视图中保留完整 `permission.value`。同步更新 `packages/product-contracts/src/im-chat-http.ts` 与 iOS `ChatModels.swift`（对可选扩展字段及精简终态安全解码，经 `native-http-projections.ts` 校验）。
  - **统一浅色卡片与方案 A 微交互**：独立审批卡（Web/Desktop、iOS）隐藏外层重复 `message.content` 文本气泡，在待决、提交中、失效与全部 5 种终态保持连续浅色卡片形态；待决卡展示可读有效期（如「剩余 X 分钟」/截止时间），本地时钟越过 `expires_at` 但服务端 `permission.resolved` 尚未到达时进入只读过渡态（「正在确认超时状态…」禁用按钮防误点）；Web/Desktop 方案 A 在按钮旁提供「附带拒绝说明」轻量触发，点击原地展开单行选填输入框，**回车不直接提交**（避免中文 IME 选词误触拒绝），由用户明确点击「拒绝」按钮提交；iOS 保持现有一键按钮 + 次级「附带说明」Sheet。
  - **列表预览、多语通知与全 Work 入口一致**：`apps/im-server/src/messaging.ts`（`conversationRows`）读取 `m.permission_request_json`，对末尾独立审批卡（含历史旧裸 JSON 卡）经 `presentPermissionRequest` 派生可读预览；`worker-permission-cards.ts` `finish()` 条件同步 `conversations.last_message_preview`；`notification-projector.ts` 对主时间线 `permission.request` 同样加载 `viewerLocales` 输出对应语言 `preview_text`；`use-global-message-toast.ts` 接入 `presentPermissionRequest`；完整 Work 页（`WorkPermissionNotice`）、Web 聊天右侧实时 Work 栏（`sidebar-agent-work-view.tsx`）与 iOS Work（`AgentWorkView.swift` 的 `AgentWorkPermissionView`）全部统一复用共享语义呈现与 5 态终态徽章。
- **拒绝备选**：(a) 给历史旧消息写一次性 SQLite 迁移——无必要且有线上数据风险；(b) 放任 `summary=true` 裁剪——会导致刷新后所有终态审计卡与历史旧卡失效。
- **风险**：单线程助手带正文与 `permission_requests` 的消息不能误隐藏正文。应对：严格的 `isStandalonePermissionMessage` 条件（无工具调用/思考/后台返回/回复过程/附件/交互卡/任务卡，且为 worker 卡或匹配纯审批兜底正文），并用单测锁死单线程正文必显示。

### 4. 全路径同源超时收尾（`cli-main-runtime` 与 DSH `waitForApproval` 双闭环）
- **理由**：
  - **外部 CLI / ACP 侧**：`cli-main-runtime.ts` 的 `requestOwnerApproval` 读取 `cfg.approval?.askTimeoutSec ?? approvalDefaults.askTimeoutSec`，计算 `expiresAt = this.nowMs() + timeoutSec * 1000` 并随 `approval.request` 下发（`worker-approvals.ts` 已优先消费 `request.expiresAt`），同时启动 `unref()` 定时器（在 `approval.answer`、`abort` 或运行时停止时清理）。超时触发时原子删除 `pendingApprovals`、以 `{ outcome: 'timed-out', reason: 'Owner approval timed out; the action was not executed.' }` resolve、发出 `approval.resolved { outcome: 'timed_out' }`；`handleCliNativePermission` 将该拒绝回执交回 `acp-driver.ts`，后者发送标准 ACP `reject_once` 并释放 `pendingPermissionIds`，CLI 落账 `tool/result` 至 `cli-ledger.sqlite3` 并体面收尾本轮。
  - **DSH 单线程与外部 Worker 侧**：`packages/dsh-integration/src/index.ts` 的 `waitForApproval` 取消 `!!request.worker` 限制，显式区分定时器触发超时（`outcome: 'timed_out'`）与进程关闭/不可用（`outcome: 'unavailable'`），并为单线程审批同样透传 `expiresAt`；`packages/personal-assistant/src/single-thread.ts` 在 `approvalAdmitted` 透传 `expires_at` 与可选语义字段，在 `resolveApproval` 保持 `timed_out`/`cancelled`/`unavailable` 标准化透传。
  - **中心端权威兜底**：IM `workerPermissions.expire()` 保留作为节点断连/重启时的兜底，且双方迟答校验阻止复活执行。
- **拒绝备选**：仅由 IM 中心端 `expire()` 反向推送超时给节点——节点离线或跨 epoch 时无法可靠收尾。
- **风险**：节点与中心端时钟轻微偏差。应对：双方均有 `expires_at` 校验与幂等收敛，迟答一律返回 409/拒绝。

### 5. 单线程内嵌工具行准确区分「已授权 / 已拒绝 / 审批超时 / 审批已取消 / 审批失效」
- **理由**：`apps/im-server/src/message-records.ts` 的 `withHumanApproval` 当前仅匹配带 `decided_by` 的 `allow_once` / `deny`。扩展支持终态 `timed_out` → `approval_timed_out`、`cancelled` → `approval_cancelled`、`unavailable` → `approval_unavailable`（仅对显式用户拒绝设置 `reason: 'denied'` 并在 `withSummary` 计入 `approval_deny_count`，历史缺失审批记录的 `reason === 'denied'` 继续兼容回退为 `user_deny`）。同步更新 Web `tool-presentation.ts`、`ToolCallsPanel`、`agent-work-presenters.tsx` 与 iOS `ChatMessageView.swift` 工具行显示。
- **拒绝备选**：将超时与取消继续混为「已拒绝」——误导用户以为自己或分类器主动阻断了操作。

### 6. 原型边界判定：不新建独立 `prototype.html`，直接复用既有浅色卡片体系并在 Gate 4 实测验证
- **理由**：按 `frontend-experience-review` 原型判断边界，本变更复用 Crewden 现行浅色聊天卡片体系（对齐 `CredentialRequestCard` / `EventSourceProposalCard`），不新增页面或导航流，信息层级、5 态语义与方案 A 均已在 `spec.md` 与用户对齐；iOS 按规范默认跳过 HTML 原型。Gate 4 将在隔离环境通过真实浏览器与 iOS 模拟器/测试完成视觉与交互验收。

## 接口与数据流

### 1. 共享语义呈现接口（`packages/product-contracts/src/permission-presentation.ts`，经 `@nano/product-contracts` barrel 导出）

```ts
export type PermissionActionCategory =
  | 'write_file'
  | 'edit_file'
  | 'delete_file'
  | 'move_file'
  | 'read_file'
  | 'search'
  | 'execute_command'
  | 'web_fetch'
  | 'computer_use'
  | 'send_message'
  | 'mcp_tool'
  | 'generic_tool';

export type PermissionTerminalOutcome =
  | 'allow_once'
  | 'deny'
  | 'timed_out'
  | 'cancelled'
  | 'unavailable';

export type PermissionReasonCode = string;

export interface PermissionPresentationInput {
  tool_name?: string | null;
  tool_input?: unknown;
  question?: string | null;
  action_kind?: string | null;
  action_title?: string | null;
  locations?: readonly string[] | null;
  reason_code?: string | null;
  request_reason?: string | null;
  decision_reason?: string | null;
  reason?: string | null;
  status?: string | null;
  decision?: string | null;
  worker?: {
    workerId?: string;
    label?: string;
    runtime?: string;
    runtime_display_name?: string | null;
    runtimeDisplayName?: string | null;
    isMainAgent?: boolean;
  } | null;
  expires_at?: number | null;
}

export interface PermissionPresentation {
  category: PermissionActionCategory;
  /** 本地化动作标题，例如「申请写入文件」/ "Request to write file" */
  title: string;
  /** 关键目标单行摘要（文件路径、命令描述/命令、URL、目标对象等），无则 null */
  target: string | null;
  /** 面向用户的简短原因（仅在存在真实原因如工作区外或显式说明时返回，过滤空话与裸 JSON） */
  contextReason: string | null;
  /** 用户拒绝时填写的理由（若有） */
  decisionReason: string | null;
  /** 规范化终态键；pending/submitted/invalidated 时为 null */
  terminalOutcome: PermissionTerminalOutcome | null;
  /** 终态/状态徽章文案（如「已超时 · 未执行」/ "Timed out · Not run"） */
  statusLabel: string;
  /** 状态视觉语义：'pending' | 'submitted' | 'allowed' | 'denied' | 'timed_out' | 'neutral' */
  statusTone: 'pending' | 'submitted' | 'allowed' | 'denied' | 'timed_out' | 'neutral';
  /** 列表预览 / 搜索 / 通知用可读短句 */
  previewText: string;
}

export function presentPermissionRequest(
  input: PermissionPresentationInput,
  locale: 'zh' | 'en',
): PermissionPresentation;

export function isLegacyPermissionFallbackContent(
  content: string | null | undefined,
  permissions: readonly PermissionPresentationInput[],
): boolean;
```

**优先级解析规则（含标准 ACP v1 与历史旧卡兼容）**：
1. **解包归一化目标对象**：若 `tool_input` 形如 ACP `{ kind, title?, input: {...}, locations? }`，同时提取 `nestedKind`、`nestedTitle`、`nestedLocations` 与 `args = tool_input.input`；否则 `args = tool_input`。
2. **动作类别判定（ACP `kind` 优先 + `tool_name` 精细化）**：
   - `kind === 'edit'`：若 `tool_name` 命中写新建类（`write_file` / `write` / `create_file`）→ `write_file`，否则 → `edit_file`；
   - `kind === 'delete'` → `delete_file`；`kind === 'move'` → `move_file`；`kind === 'execute'` → `execute_command`；`kind === 'fetch'` → `web_fetch`；`kind === 'read'` → `read_file`；`kind === 'search'` → `search`；
   - 无标准 `kind` 或 `kind === 'other'` 时，按 `tool_name` 映射（`write`/`write_file`、`edit`/`apply_patch`、`bash`/`run_command`/`command`/`shell`、`computer_use`、`send_message`/`thread_reply`、`web_fetch`、`mcp__*` 等）；仍未知则 `generic_tool`（优先复用有意义的短 `action_title`，否则「申请调用工具 `<tool_name>`」）。
3. **关键目标提取**：
   - 文件类：优先 `locations[0]`（含 ACP `locations` 数组），其次 `args.Path` / `args.path` / `args.file_path` / `args.target` / `args.paths[0]` / `args.files[0]`（多路径附 `+N`）；
   - 命令类：优先 `args.description`，其次 `args.command` / `args.CommandLine` / `args.command_line` / `args.commandLine` / `args.cmd` / `args.program`；
   - 网络/电脑/消息类：优先 `args.url` / `args.host` / `args.target` / `args.query` / `args.action`；
   - 旧卡若 `tool_input` 缺失且 `question` 含旧式 `toolName {json}`，尝试安全解析内嵌 JSON 的目标字段，绝不将原始 JSON 回显为 `target` 或 `contextReason`。
4. **原因过滤**：
   - 仅读取上游明确提供的 `request_reason`（或未覆写的 `reason` / 非模板 `question`），显式过滤已知机器占位串（`"Worker requested permission."`、`"Permission required for ..."`、以 `{` 或 `toolName {` 开头或含 `\n{` 的旧裸 JSON 模板串），无真实原因返回 `null`（不凭路径猜测原因）。
5. **用户拒绝理由**：优先读 `decision_reason`；兼容旧数据时，仅当 `status === 'resolved' && decision === 'deny'` 且 `reason` 非空且不等于机器占位/旧模板串时视为用户拒绝理由。

### 2. 扩展字段与运行时契约（向后兼容）

- `packages/product-contracts/src/chat.ts` 与 `packages/product-contracts/src/im-chat-http.ts`：
  - `ChatPermission` / `fullPermission` / `resolvedPermission` 新增可选字段：`worker?`、`expires_at?`、`action_kind?`、`action_title?`、`locations?`、`reason_code?`、`request_reason?`、`decision_reason?`；
  - `ChatToolCall.approval` 扩展取值：`'user_allow' | 'user_deny' | 'approval_timed_out' | 'approval_cancelled' | 'approval_unavailable'`。
- `packages/product-contracts/src/runtime-notification.ts`（`'approval.request'`）：显式支持可选 `actionKind`、`actionTitle`、`locations`、`reasonCode`、`requestReason`。
- `packages/cli-runtime/src/mcp/security-gate.ts` 与 `packages/cli-runtime/src/computer/computer-gate-executor.ts`：定义 `HostApprovalOutcome = 'allowed-once' | 'rejected' | 'timed-out'`、`HostApprovalDecision = HostApprovalOutcome | { outcome: HostApprovalOutcome; reason?: string }` 与 `normalizeHostApprovalDecision(decision)` 统一解包（向后兼容既有返回字符串的测试桩），`HostToolSecurityGate.enforce` 与 `HostComputerGateExecutor` 三处人工确认分支全部通过 `normalizeHostApprovalDecision` 判定放行并透传拒绝理由/超时说明；`HostApprovalRequest` 新增可选 `actionKind?`、`actionTitle?`、`locations?`、`reasonCode?`、`requestReason?`、`worker?`。
- `src/IM/ios/NanoIM/Features/Chat/ChatModels.swift`：`ChatPermission` 兼容单线程精简终态与完整独立审批卡，补充可选 `worker`、`expires_at`、`action_kind`、`action_title`、`locations`、`reason_code`、`request_reason`、`decision_reason` 并通过 `native-http-projections.ts` 投影校验。

### 3. 核心时序：ACP 审批发起 → 决策/超时本地收尾与 IM 同步

```mermaid
sequenceDiagram
  participant CLI as Antigravity / acp:<slug>
  participant DRV as acp-driver.ts
  participant RT as cli-main-runtime.ts
  participant WA as worker-approvals.ts
  participant IM as im-server
  participant UI as Web / Desktop / iOS

  CLI->>DRV: session/request_permission (kind, title, locations, rawInput)
  DRV->>RT: onPermission(name, summary={kind, title, input, locations})
  RT->>RT: 计算 expiresAt(askTimeoutSec) + 启动定时器
  RT->>WA: emit approval.request (结构化字段 + expiresAt, 无裸JSON)
  WA->>IM: node.streaming_delta (worker_permission_request)
  IM->>UI: permission.request + 按查看者语言生成 preview_text (隐藏重复灰气泡)

  alt 用户在有效期内允许或拒绝（可附理由）
    UI->>IM: POST /permissions/:id (decision, reason?)
    IM->>UI: permission.submitted (含 decision_reason)
    IM->>WA: permission_response (携带 decision + reason)
    WA->>RT: approval.answer (携带 decision + reason) -> 清定时器, resolve
    RT->>DRV: { allow, reason } -> reply(allow_once / reject_once)
    RT->>WA: emit approval.resolved
    WA->>IM: permission_resolved -> 更新消息与会话预览, 原地收敛审计卡
  else 超过 askTimeoutSec 无人处理
    RT->>RT: 本地定时器触发 -> 删除 pendingApprovals, resolve('timed-out')
    RT->>DRV: { allow: false, reason: 'Owner approval timed out; the action was not executed.' }
    DRV->>CLI: JSON-RPC result { outcome: 'selected', optionId: reject_once }
    CLI->>DRV: tool_call_update(completed/failed) -> cli-ledger 落账 tool/result
    RT->>WA: emit approval.resolved { outcome: 'timed_out' }
    WA->>IM: permission_resolved (timed_out) -> 更新消息与会话预览, 收敛「已超时 · 未执行」
    IM->>UI: permission.resolved + message.completed
    CLI->>UI: 助手正常结束本轮并可向用户交代超时未执行
  end
```

### 4. 独立审批卡与内嵌审批卡渲染分流规则

- **独立审批卡判定**（Web `message-contents.tsx` 与 iOS `ChatMessageView.swift` 一致）：
  - `(message.permission_requests?.length ?? 0) > 0` 且无 `tool_calls`、`thinking`、`background_returns`、`reply_process`、`attachments`、`interactive`、`task_cards`，且满足 `permission_requests` 含 `worker` 或 `isLegacyPermissionFallbackContent(message.content, message.permission_requests)`。
  - 为真时：隐藏外层 `message.content` 文本气泡，**保留渲染全部状态（含 `resolved`）的 `PermissionCard` / `ChatPermissionCard`**；
  - 为假时（单线程内嵌审批）：正文与 `ToolCallsPanel` 正常渲染，待决/提交中/失效时展示卡片，`resolved` 后收起卡片交由工具过程面板呈现准确审批态。

## 五端对齐矩阵

| 平台 | 处置方式 | 说明 | 验证投影 |
|---|---|---|---|
| `Web` | `native-sync` | 升级 `PermissionCard`（浅色现代卡片、ACP/工具人话标题与目标、折叠详情、方案 A 轻量单行拒绝理由及回车防误触、有效期与本地到期过渡态、独立审批卡 5 态审计卡与旧卡兼容）、`message-contents.tsx`（独立卡隐藏重复灰气泡）、`chat-stream-reducer.ts`（同步 `decision_reason`）、`use-global-message-toast.ts`、`WorkPermissionNotice`、`sidebar-agent-work-view.tsx`、`ToolCallsPanel`/`tool-presentation.ts`/`agent-work-presenters.tsx` 及中英 i18n | `pnpm --filter im-frontend test` + 隔离环境真实浏览器体验走查、截图与关键旅程录屏 |
| `Desktop (macOS)` | `shared` | 桌面主窗口直接复用 `src/IM/frontend`；原生通知 `apps/desktop/src/notifications/classification.rs:160-172` 已优先读取 `notification_hint.preview_text`，随 IM 中心输出多语可读短句自动受益，无需改动原生 Rust 源码 | 随 Web 前端验证、`im-server` 通知投影测试及 `cargo test --manifest-path apps/desktop/Cargo.toml --lib notifications` 回归验证 |
| `Desktop (Windows)` | `shared` | 同 macOS：主窗口共享 `src/IM/frontend`，原生通知共享 `classification.rs` 的 `preview_text` 路径，无平台差异 | 同上 |
| `iOS` | `native-sync` | 新增 `ChatPermissionPresentation.swift` 对齐共享向量，升级 `ChatModels.swift`（兼容扩展字段与单线程精简终态）、`ChatMessageView.swift`（独立卡隐藏重复灰气泡、ACP/嵌套目标提取、5 种终态正确 SF Symbol/语义色/中英标签替代绿勾与 `timed_out`、单线程工具行区分审批终态、历史旧卡兼容）与 `AgentWorkView.swift`（`AgentWorkPermissionView` 使用共享语义呈现与 5 态终态） | 共享向量 `permission-presentation-vectors.json` 双端测试 + `./src/IM/ios/scripts/build.sh unit-test`（含 `native-http-projections.ts`、`check-http-transports.py`、`NanoIMTests`）+ 模拟器渲染/状态验证（见审查安排） |
| `Node (macOS / Windows / Linux)` | `shared` | `apps/node/src/local-work-projection.ts` 已原样透传 `permission_request`，无需改宿主壳层；所有运行时与协议改造落在共享工作区包 `packages/cli-runtime`、`packages/dsh-integration`、`packages/personal-assistant` 与 `packages/product-contracts`，三系统节点自动共享 | `packages/product-contracts`、`packages/cli-runtime`、`packages/dsh-integration`、`packages/personal-assistant` 相关 Vitest 套件（含 ACP 超时收尾落账、拒绝理由回传与单线程 `timed_out` 测试） |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 编组 1：架构、契约、超时收尾、摘要保真与双端代码审查 | 1. `@nano/product-contracts` barrel 导出的 `permission-presentation` 是否按标准 ACP v1 优先解析、兼容旧卡且与 iOS `ChatPermissionPresentation.swift` 100% 通过共享向量；<br>2. `cli-main-runtime` 本地 `askTimeoutSec` 超时、`approval.answer` 拒绝理由回传、子 Worker 元数据透传及 DSH `waitForApproval` 单线程 `timed_out` 是否闭环且无泄漏；<br>3. `im-server` `loadHistory(summary=true)` 是否对独立审批卡与历史旧卡完整保真、`messaging.ts` 列表预览与 `notification-projector.ts` 多语 `preview_text` 是否正确、`withHumanApproval`/`withSummary` 是否准确区分非允许终态；<br>4. 依赖红线（`test_runtime_dependency_contract.py`）、五端对齐矩阵、delta-spec 归并准确性。 | `change-code-review`（Gate 4） | 完整 git diff + 受影响 TS 包 Vitest + `apps/im-server` E2E 测试 + Desktop 通知 Rust 单测 + `./src/IM/ios/scripts/build.sh unit-test` + `pytest tests/contract/test_runtime_dependency_contract.py` + `./scripts/docs-check` + `check_platform_parity.py` + `check_source_size.py`。 |
| 编组 2：真实产品前端体验与跨进程端到端旅程验收 | 1. 在真实隔离 Web IM（桌面 1280×800 与窄屏 390×844，中英文）中，待决态独立审批卡、展开详情、方案 A 拒绝理由（含回车不误触）、5 种终态审计卡（含刷新后 `view=summary` 回看）、历史旧裸 JSON 审批卡、完整 Work 页、聊天右侧实时 Work 栏、会话列表预览、站内轻提示及单线程工具过程行是否自明、协调且无裸 JSON；<br>2. 真实外部 ACP 引擎审批超时端到端旅程：发起工作区外写文件审批 → 短 `askTimeoutSec` 超时收尾 → 核实目标文件未写入、卡片收敛为「已超时 · 未执行」、刷新后保真、列表预览可读、且后台 `cli-ledger.sqlite3` 落账 `tool/result` 且本轮正常收尾；<br>3. iOS 侧验证深度：按 `docs/development/frontend-experience.md` 必跑 `./src/IM/ios/scripts/build.sh unit-test`（验证共享向量、`native-http-projections`、`ChatPermissionCard` 与 `AgentWorkPermissionView` 状态逻辑）；若本机 Xcode 模拟器可用则启动隔离 App 核对独立审批卡待决/终态与 Work 权限行画面并存截图，否则在 `review.md` 如实标注 iOS 视觉未实测边界而不宣称 iOS 画面 pass。 | `frontend-experience-review` + `product-journey-review`（Gate 4，共享同一隔离运行现场） | 隔离栈 `./scripts/e2e-up.sh --profile daily` + 真实浏览器操作与代表性截图（桌面/窄屏、待决/5 终态/刷新/旧卡/完整 Work/右侧 Work/单线程/中英文）+ 1 条关键旅程录屏 + 后台 ledger 与文件副作用核实 + iOS unit-test（及可用时的模拟器画面证据）；完成后执行 `./scripts/e2e-down.sh` 回收。 |

**关键旅程录屏**：**需要录制**。在隔离 Web 现场录制 1 条紧凑旅程（桌面视口 1280×800）：外部 ACP 助手发起写工作区外文件审批（待决态浅色人话卡片 + 展开详情 + 方案 A 拒绝理由展开与输入）→ 短时限超时原地收敛为「已超时 · 未执行」审计卡（无灰气泡裸 JSON、会话列表预览更新、刷新后保持一致）→ 打开完整 Work 页与右侧实时 Work 栏确认审批记录同步展示可读摘要与超时徽章。

## 契约层增量 (delta-spec)

- `gateway/tool-approval`: [`docs/specs/gateway/tool-approval.md`](../../specs/gateway/tool-approval.md) → delta 见 [specs/gateway/tool-approval.md](specs/gateway/tool-approval.md)（补齐外部 CLI / 标准 ACP 主引擎与 Worker 审批的结构化自然语言元数据与同源本地超时拒绝收尾）。
- `im/tool-timeline`: [`docs/specs/im/tool-timeline.md`](../../specs/im/tool-timeline.md) → delta 见 [specs/im/tool-timeline.md](specs/im/tool-timeline.md)（重命名并更新待决权限卡轻量拒绝理由契约、新增独立审批卡自然语言呈现与 5 种终态审计卡契约、细化单线程工具行终态审批标签）。
- `im/agent-work`: [`docs/specs/im/agent-work.md`](../../specs/im/agent-work.md) → delta 见 [specs/im/agent-work.md](specs/im/agent-work.md)（锚定 `工作轨迹保留可检查的执行明细`，覆及 Web、Desktop 完整 Work 与右侧实时 Work 栏及原生 iOS Work 视图的语义摘要与 5 态终态）。
- `im/ios-client`: [`docs/specs/im/ios-client.md`](../../specs/im/ios-client.md) → delta 见 [specs/im/ios-client.md](specs/im/ios-client.md)（iOS 独立审批卡不重复展示气泡正文、兼容 ACP 嵌套目标与旧卡、准确呈现 5 种终态与单线程工具行审批态）。
- `im/conversations-messages` & `im/desktop-client`: **no spec delta**（原契约已保证主人私聊投递、迟答失效及桌面原生通知直达，不改变路由与通知资格）。

## 风险与回退

- **风险 1（旧测试断言依赖旧字符串或旧摘要裁剪）**：`apps/im-server/tests/e2e/worker-permission-cards.test.ts`、`apps/im-server/tests/messaging-model-invariants.test.ts` 与 `src/IM/frontend/src/features/chat/components/permission-card.test.tsx` 存在针对旧版 `${question}\n\n已超时`、`resolved => null` 及常驻 `textarea` 的断言；实施时需区分单线程内嵌卡与独立审批卡，并同步更新与扩充单测。
- **风险 2（摘要查询保留独立审批卡体积控制）**：独立审批卡的 `tool_input` 已由 `actionTarget` 在源头剥离文件内容仅保留目标参数，体积可控；仍须确保不误保留普通单线程长工具输出。
- **风险 3（ACP harness 多样性）**：第三方 `acp:<slug>` 可能只提供 `locations` 或只提供 `title` 或私有 `rawInput` 字段。应对：在 `permission-presentation.ts` 与 `permission-presentation-vectors.json` 覆盖多种不完整 ACP 载荷，保证不抛错、不输出裸 JSON。
- **回退方案**：所有新增协议字段均为向后兼容可选字段，未执行任何数据库 schema 或数据迁移；如遇回归可直接回退本分支提交，不影响既有库表与节点协议兼容。

## 一次性部署迁移

无。升级前已落库的历史独立审批卡在聊天流与会话列表预览均由代码从既有 `permission_request_json` 自动兼容推导，不涉及数据库迁移或运维停机操作。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 IM + Node 栈（`e2e-up.sh`） | `./scripts/e2e-down.sh` | `pnpm -r --if-present build && ./scripts/e2e-up.sh --profile daily` | 读取 `.e2e-daily.json` 的 IM URL 执行 `curl -sf <im_url>/healthz` |

**Review 驱动方式**：
1. **自动化验证命令**：
   - TS 与服务端：`pnpm -r --if-present build && pnpm --filter @nano/product-contracts test && pnpm --filter @nano/cli-runtime test && pnpm --filter @nano/dsh-integration test && pnpm --filter @nano/personal-assistant test && pnpm --filter @nano/im-server test && pnpm --filter im-frontend test`
   - Desktop 通知回归：`cargo test --manifest-path apps/desktop/Cargo.toml --lib notifications`
   - iOS 契约与单测（独占模拟器与构建目录）：`NANO_IOS_SIMULATOR_ID=<udid> NANO_IOS_BUILD_ROOT=/tmp/nano-ios-feat-1208 ./src/IM/ios/scripts/build.sh unit-test`
   - 架构与文档门禁：`pytest tests/contract/test_runtime_dependency_contract.py && ./scripts/docs-check && python3 scripts/check_platform_parity.py --base-ref origin/develop && python3 scripts/check_source_size.py`
2. **真实产品体验与跨进程 ACP 超时旅程**：
   - 启动隔离栈后，在隔离节点配置一条测试用轻量 ACP 桩脚本（实现标准 ACP v1 `session/request_permission` 请求写入工作区外文件）并将该测试 Agent 的 `approval.ask_timeout_sec` 设为 `4` 秒；
   - 在真实浏览器（1280×800 与 390×844，中英文）触发该审批，观察待决浅色卡片、展开详情、方案 A 拒绝理由交互（确认回车不误触），等待超时观察原地收敛为「已超时 · 未执行」、刷新页面验证 `view=summary` 完整保真、检查会话列表预览与完整 Work 页 / 右侧实时 Work 栏，并核实目标文件未被创建且隔离节点 `cli-ledger.sqlite3` 中对应调用已闭合 `tool/result`；
   - 另在同隔离栈注入或触发允许、拒绝（含理由）、取消、失效与旧版裸 JSON 持久化消息样例及单线程审批超时/取消，核实全部状态与单线程工具行标签；完成后执行 `./scripts/e2e-down.sh` 回收。

**验收前置**：无外部收费账号或真实公网凭据前置；本机如执行 iOS 单测需具备可用 Xcode iOS 模拟器（用 `xcrun simctl list devices available` 获取 `<udid>`）。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| `M1` | 权限审批卡语义抽象、全端终态闭环与外部 CLI/ACP 超时收尾 | — | A | `packages/product-contracts/src/{permission-presentation.ts,chat.ts,chat-codec.ts,im-chat-http.ts,runtime-notification.ts,index.ts}`、`src/IM/shared/permission-presentation-vectors.json`、`packages/cli-runtime/src/{drivers/acp-driver.ts,mcp/security-gate.ts,computer/computer-gate-executor.ts,runtime/cli-workers.ts,runtime/cli-main-runtime.ts}`、`packages/dsh-integration/src/index.ts`、`packages/personal-assistant/src/{worker-approvals.ts,single-thread.ts}`、`apps/im-server/src/{worker-permission-cards.ts,conversation-actions.ts,message-records.ts,messaging.ts,notification-projector.ts}`、`src/IM/frontend/src/{features/chat/chat-types.ts,features/chat/chat-stream-reducer.ts,features/chat/components/permission-card.tsx,features/chat/components/message-contents.tsx,features/chat/components/tool-presentation.ts,features/chat/components/tool-calls-panel.tsx,features/chat/hooks/use-global-message-toast.ts,features/settings/agents/agent-work-controls.tsx,features/settings/agents/agent-work-presenters.tsx,features/chat/artifacts/sidebar-agent-work-view.tsx,styles/global.css,i18n/zh.json,i18n/en.json}`、`src/IM/ios/NanoIM/Features/{Chat/ChatModels.swift,Chat/ChatPermissionPresentation.swift,Chat/ChatMessageView.swift,Agents/AgentWorkView.swift}` 及对应各端测试 | `[reviewer]` 1) Web/Desktop 真实界面（含刷新 `view=summary` 回看与窄屏/中英文）中，外部 CLI/ACP（含自定义 `acp:<slug>`）与外部 Worker 独立审批卡在待决态呈现浅色现代卡片、人话动作标题、关键目标、有效期提示、折叠详情与方案 A 轻量化拒绝理由（回车不误触），无重复灰气泡与裸 JSON；2) 5 种终态（已允许 / 已拒绝 · 未执行 / 已超时 · 未执行 / 已取消 · 未执行 / 已失效 · 未执行）在聊天流、完整 Work 页、聊天右侧实时 Work 栏、会话列表预览、站内轻提示与通知中中英文一致，拒绝理由实时回显并送达引擎，历史旧裸 JSON 审批卡在聊天流与会话列表均自动以可读形态呈现；3) 外部 CLI/ACP 审批超时后目标操作未执行、后台返回标准拒绝回执、`cli-ledger.sqlite3` 落账 `tool/result` 且本轮正常收尾，迟答无法复活；4) 单线程内嵌审批卡视觉统一、超时准确发出 `timed_out` 且工具行区分已授权/已拒绝/审批超时/审批已取消/审批失效；5) iOS 原生侧（聊天 `ChatPermissionCard` 与 Work `AgentWorkPermissionView`）通过共享向量与 `build.sh unit-test`（含 `native-http-projections`），终态不重复展示灰气泡、绿勾或英文枚举。<br>`[worker]` 1) 所有受影响 TS 包单测/集成测试、`im-server` E2E、Desktop 通知 Rust 单测、iOS `./src/IM/ios/scripts/build.sh unit-test`、`test_runtime_dependency_contract.py`、`./scripts/docs-check`、`check_platform_parity.py`、`check_source_size.py` 全绿；2) 在隔离现场保存覆盖桌面/窄屏、待决/5 终态/刷新/旧卡/完整 Work/右侧 Work/单线程的真实截图及 1 条 1280×800 关键旅程录屏，并完成 `./scripts/e2e-down.sh` 回收；3) 按 `specs/` 归并长青契约并更新包入口索引。 |
