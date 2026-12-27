# feat-1182: 侧边话题常驻标题、根消息兜底、自动提炼与跨端通知复用 — 技术方案

> 对齐: spec.md v1

## Changelog

## 现状分析

### 涉及范围

- **共享契约与跨端代码生成**：
  - `packages/product-contracts/src/thread-title.ts`（新建）：跨端共享的根消息兜底标题提取（`deriveRootFallbackTitle`）、手动改名校验（`validateManualThreadTitle`）与自动提炼清洗（`sanitizeGeneratedThreadTitle`）。
  - `packages/product-contracts/src/chat.ts`、`im-http-routes.ts`、`im-chat-http.ts`、`im-user-events.ts`、`client-parity.ts`、`im-chat-frames.ts`、`node-rpc.ts`、`runtime-control-rpc.ts`。
  - `scripts/generate-client-contracts.ts` 生成 `apps/desktop/src/generated_contracts.rs`、`src/IM/ios/NanoIM/Client/GeneratedContracts.swift` 与 `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`。
- **执行运行时与节点**：
  - `packages/cli-runtime/src/drivers/signature.ts`、`packages/cli-runtime/src/runtime/cli-main-runtime.ts`
  - `packages/dsh-integration/src/index.ts`
  - `apps/node/src/thread-titles.ts`（新建）、`apps/node/src/node-command-handlers.ts`、`apps/node/src/runtime-partitions.ts`、`apps/node/src/main.ts`
- **IM 服务端**：
  - `apps/im-server/src/schema.sql`、`apps/im-server/src/thread-titles.ts`（新建）、`apps/im-server/src/threads.ts`、`apps/im-server/src/message-records.ts`、`apps/im-server/src/messaging.ts`、`apps/im-server/src/chat-streaming.ts`、`apps/im-server/src/personal-actions.ts`、`apps/im-server/src/notification-projector.ts`、`apps/im-server/src/node-rpc-policy.ts`、`apps/im-server/src/server.ts`、`apps/im-server/src/context.ts`。
- **Web / Desktop 共享前端**：
  - `src/IM/frontend/src/features/chat/components/thread-column.tsx`、`src/IM/frontend/src/features/chat/components/message-bubble.tsx`、`src/IM/frontend/src/features/chat/components/use-thread-scroll.ts`、`src/IM/frontend/src/features/chat/components/in-app-toast.tsx`
  - `src/IM/frontend/src/features/chat/chat-types.ts`、`src/IM/frontend/src/features/chat/use-chat-stream.ts`、`src/IM/frontend/src/features/chat/hooks/use-global-message-toast.ts`
  - `src/IM/frontend/src/features/notifications/agent-completion-accumulator.ts`、`src/IM/frontend/src/features/notifications/agent-completion-notifier.tsx`
  - `src/IM/frontend/src/i18n/locales/{zh,en}.json`
- **Desktop 原生宿主（Rust）**：
  - `apps/desktop/src/notifications/classification.rs`、`apps/desktop/src/notifications/unread.rs`、`apps/desktop/src/notifications.rs`、`apps/desktop/src/generated_contracts.rs`
- **iOS 原生客户端（SwiftUI）**：
  - `src/IM/ios/NanoIM/Client/GeneratedContracts.swift`、`src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`
  - `src/IM/ios/NanoIM/Features/Chat/ChatModels.swift`、`ChatText.swift`、`ThreadView.swift`、`ChatEventProcessor.swift`、`ChatHistoryState.swift`、`ChatThreadReading.swift`、`App/NanoIMApp.swift`

### 既有约束

- **分层与依赖边界（`AGENTS.md` / `SPEC.md`）**：主执行运行时仅通过 `packages/dsh-integration` 已声明的 DSH 公开 exports 接入；`apps/node` 仅通过 `@nano/dsh-integration/client` 通信；PA / Channels / IM 不 import DSH；节点与中心服务通过既有 `node-rpc` 与 `node-rpc-policy.ts` 声明超时预算。
- **PA 隐私与观察边界**：PA 对话与消息观察权限由 `ctx.personal.sourceAllowed(binding, conversationId)` 与 `ctx.personal.messageAllowed(binding, message)` 统一裁决（涵盖 `personal_agent_bindings.status='active'`、`pa_policies.excluded_json`、`pa_contact_blocks` 与运行可用态）；绝不手写只查 `excluded_json` 的旁路 SQL。
- **外部影子会话排除**：`threadRootOrFail` 已禁止外部影子会话（飞书/微信）创建话题；本单仅作用于原生单聊（`direct`）与群聊（`group`）。
- **无模型上下文变更**：`runtime.oneshot_text` 为无工具、无会话历史、只读隔离的一次性文本调用，不向任何 Agent 会话写入消息或变更工具/Prompt/内置 Skills；不触及离线评测 PA 装配入口（`runtime-assembly.ts` / `evaluation.ts`）。
- **四栏布局与原生快捷键兼容**：Web/Desktop 侧边话题栏最小宽 `360px`（`feat-1134`），顶栏标题必须单行截断且不得遮挡/挤坏父会话面包屑、关注、展开与关闭按钮；`use-workspace-layout.tsx` 在 `window` 注册原生 `keydown` 监听并检查 `event.defaultPrevented || isImeComposing(event)`，行内编辑框的 `Escape`/`Enter` 必须先守卫 `isImeComposing` 并在 `Escape` 时同时调用 `e.preventDefault()` 与 `e.stopPropagation()`。

### 可复用能力

- **复用并泛化 `ROLE.md` 签名一次性调用链路**：`packages/dsh-integration/src/index.ts` 的 `configuration.signature`（`ctx.llm.stream` 无工具直调）与 `packages/cli-runtime/src/drivers/signature.ts` 的 `cliSignature`（Claude / Codex / Antigravity / 自定义 ACP 临时只读隔离目录、无工具、无会话持久化）已稳定上线，但原逻辑硬编码限制为 `mode === 'global' && !personal`。本单在两套运行时并行新增泛化的 `runtime.oneshot_text`（并在 `cliOneshotText` 透传可配置 `timeoutMs`，默认 `45_000`），放开对 `global`、`personal`（PA）和 `single_thread` 的统一支持，并保留 `configuration.signature` 原语义。
- **复用 `SignatureJobs` 调度范式与 `server.ts` watchdog**：`apps/im-server/src/agent-signatures.ts` 已验证 `generation` CAS 防竞态、`attempts + retry_at` 有界退避与并发控制模式；本单新建 `ThreadTitleJobs` 复用同一范式，扩展为每节点 2 并发限流，并挂载到 `apps/im-server/src/server.ts` 既有 `watchdog` 周期驱动到期重试与进程重启后滞留 `pending`（> 90s）回收。
- **复用 `ctx.personal` 观察权限裁决与 `conversation-readers` 广播**：PA 隐私过滤复用 `ctx.personal.sourceAllowed` / `messageAllowed`；`thread.title_updated` 复用 `gateway.broadcast('conversation-readers', ...)`（与 `conversation.updated` 一致），自然覆盖只读观察者。
- **复用 `UserStreamNotificationHint` 单源投影与三端代码生成**：`apps/im-server/src/notification-projector.ts` + `packages/product-contracts/src/client-parity.ts` + `scripts/generate-client-contracts.ts` 已为 Web、Desktop Rust、iOS Swift 提供统一通知指令，只需追加可选字段 `thread_title?: string` 并重新生成三份客户端契约产物。
- **复用并参考 Raft 的根消息首句兜底思路**：参考 `raft-source/packages/web/src/features/thread/threadHeaderTitle.ts`（去 Markdown、取首行、纯媒体返回可读标签）与 `ThreadPanelHeader.tsx`（点击标题回开头、面包屑与标题分离、单行省略），在 Nano 中由 `@nano/product-contracts` 与 iOS `ChatText` 实现同源算法，并按本单决定去掉 Raft 的下拉原文浮层、新增一次性自动提炼与独立手动改名锁定。
- **不使用 `tool_approval_model`（审核 LLM API）**：按用户要求，话题标题每个话题至多生成一次，不属高频低消耗场景，不引入审核模型 API 路由。

### 相关历史

- `feat-1144-unread-anchor-and-thread-title`（已归档）：原单拆分为两单，第一单完成了主会话与侧边话题首次未读顶部定位、未读分隔线与话题回到底部胶囊；本单承接其拆出的话题常驻标题能力（前期调研保留在 `feat-1144/deferred-thread-title-notes.md`）。本单调整了模型选型结论：不再走审核 LLM API，改为按会话类型使用参与 Agent 或经授权在线 PA 自身当前的 Harness 与 LLM。
- `feat-1134-desktop-four-pane-workspace`：确立了桌面四栏布局、主聊隐藏时的父会话面包屑与 `360px` 窄列约束。
- `feat-977` / `refactor-1140-desktop-notifications`：确立了 `UserStreamNotificationHint` 服务端投影、Desktop Rust 原生通知分类器与 `unread.rs` 未读汇总链路。

## 架构总览

```mermaid
flowchart LR
  subgraph IM["apps/im-server"]
    MSG["5 处回复入口\n(send / sendInteraction / publishAgent /\nchat-streaming / personal-actions)"] -->|"实质性话题回复 + 实际入队 relays"| JOBS["ThreadTitleJobs\n(四类会话选主 + PA 权限复用 +\nCAS + 并发限流 + watchdog 重试)"]
    DB[("SQLite\nthread_titles")]
    JOBS <--> DB
    API["PATCH .../threads/:root_id/title\nGET .../threads/:root_id\nmessage-records / unread-threads"] <--> DB
    PROJ["notification-projector\n(thread_title 按 viewer.locale 预取)"] <--> DB
    JOBS -->|"thread.title_updated\n(conversation-readers)"| WS["/im/ws/user"]
    API -->|"thread.title_updated\n(conversation-readers)"| WS
  end

  subgraph Node["apps/node"]
    JOBS -->|"node.thread.title.request\n(timed 60s)"| HANDLER["ThreadTitleHandler\n(apps/node/src/thread-titles.ts)"]
    HANDLER -->|"runtime.oneshot_text\n(先验 allowed & availableFor)"| PART["RuntimePartitions"]
    PART --> DSH["dsh-integration\n(ctx.llm.stream 无工具直调)"]
    PART --> CLI["cli-runtime\n(Claude/Codex/Agy/ACP 隔离无工具)"]
  end

  subgraph Clients["三端客户端"]
    WS --> WEB["Web / Desktop WebView\n(ThreadColumn + Toast + Browser Notif)"]
    WS --> RUST["Desktop Rust\n(classification.rs + unread.rs +\nnotifications.rs ?thread= 精细焦点)"]
    WS --> IOS["iOS SwiftUI\n(ThreadView + TopicEntryButton + Banner)"]
  end
```

改造前，侧边话题顶栏写死「话题 / Thread」，跨端通知无话题主题且 Desktop 聚焦抑制/未读更新与 Web 通知 tag 仅按 `conversation_id` 粗粒度判定。改造后，服务端维护 `thread_titles` 单一事实源并叠加共享 0ms 根消息兜底；当新话题出现实质性回复时，`ThreadTitleJobs` 按四类会话与 `ctx.personal` 权威隐私边界选举有权阅读该话题的 Agent 或 PA，通过节点泛化的 `runtime.oneshot_text` 使用其自身当前 Harness 与 LLM 一次性提炼短标题，经 `conversation-readers` 实时广播 `thread.title_updated` 与 `notification_hint.thread_title` 同步到 Web、Desktop 与 iOS。

## 关键决策

1. **三层标题优先级与 0ms 共享兜底算法（含多语种策略）：`manual`（永久锁定） > `auto`（一次性提炼） > 0ms 根消息首句兜底**
   - **理由**：吸收 Raft「即开即读、零延迟」的优势，同时通过一次性短标题解决 Agent 协作场景下根消息过长/泛化（如「看下这个日志」）难以辨识的问题；手动改名通过 `source='manual'` 永久锁定并用 `generation` CAS 丢弃在途自动结果，避免用户被覆盖。
   - **兜底清洗规则**：统一在 `packages/product-contracts/src/thread-title.ts` 与 iOS `ChatText.swift` 实现：① 解析 `<mention>` 为 `@显示名`；② 清除 Markdown 标题/引用/列表/粗斜体/链接语法/代码块围栏；③ 取首条非空行，若以 `@提及` 开头且后续有正文则剥离前导 `@提及` 前缀；④ 按完整字素安全截断至 48 字符加 `…`；⑤ 无文本时依次回退附件批注首行/文件名、贴纸可读文案、交互卡片标签、全图片（`[图片]`/`[Image]`）、全视频（`[视频]`/`[Video]`）、首附件文件名或 `[文件]`/`[File]`；空或不可访问根消息最终在 UI 展示本地化「话题 / Thread」。
   - **查看者语种（`locale`）策略**：`deriveRootFallbackTitle` 接受 `locale: 'zh' | 'en'`。服务端在带查看者身份的投影路径（`senderView`、`GET .../threads/:root_id`、`listUnreadThreads`、`notification-projector`）按查看者 `users.locale`（缺省 `'zh'`）投影 `fallback`；同时持有 `root` 消息的 Web/Desktop 与 iOS 客户端在 `title_source === 'fallback'`（或无 `manual`/`auto` 标题）时，优先用当前客户端 UI 语言调用本地同源 `deriveRootFallbackTitle(root)` 渲染，既保证离线/缓存 0ms 一致，又避免切换 UI 语言后缓存滞留旧语种媒体标签。
   - **拒绝备选**：仅做 Raft 风格首句（无法解决长日志/「在吗」开场）；仅做 AI 标题不做首句兜底（离线/首开/失败时退回空白「话题」）。

2. **放弃审核 LLM API，按四类会话与 `ctx.personal` 权威隐私边界统一选举参与方 Agent / 授权 PA 自身当前的 Harness 与 LLM，并覆盖全部 5 条回复入口与 watchdog 重试**
   - **理由**：每个话题至多提炼一次，属于低频高语义价值操作；直接复用参与方 Agent 或授权 PA 自身的当前运行引擎（DSH 或外部 CLI/ACP），免去独立 API Key / 审核模型配置，且天然与用户选择的模型能力与隐私边界一致。
   - **全部 5 条服务端回复入口**：
     1. `apps/im-server/src/messaging.ts:send()`：用户或 gateway 发送话题回复，提交并入队 relay 后，以实际入队的 `relays.map(r => r.agent_id)` 作为 `relayedAgentIds` 调用 `threadTitles.onThreadReply(m.id, { relayedAgentIds })`。
     2. `apps/im-server/src/messaging.ts:sendInteraction()`：用户在话题内提交交互卡片回复，同样以实际入队的 `relays` 列表调用 `onThreadReply`。
     3. `apps/im-server/src/messaging.ts:publishAgent()`：Agent 主动发布话题回复（`in_thread_of`），提交后调用 `onThreadReply(m.id)`。
     4. `apps/im-server/src/chat-streaming.ts:message_completed`：Agent 流式回复完成且 `delivery_status === 'completed'` 时调用 `onThreadReply(m.id)`。
     5. `apps/im-server/src/personal-actions.ts:deliver()`：PA 投递话题回复；当 `representation === 'owner'` 时落库为 `sender_type='user'` 并走 `queueRepresentedRelays`（以实际入队 relays 传入 `relayedAgentIds`），当以 Agent 身份投递（`sender_type='agent'`）时直接作为 Agent 回复触发 `onThreadReply`。
   - **四类会话选举规则（权威表）**：
     - **人 ↔ Agent 单聊**：用户消息带实际入队 `relayedAgentIds.length > 0`，**等待 Agent 发出首条实质性回复后**由该 Agent 自身当前 Harness 与 LLM 提炼。
     - **Agent ↔ Agent 单聊**：任意一方 Agent 发出首条实质性回复后，优先由刚回复的 Agent 提炼（已确认在线且热态），瞬时失败重试时回退至对端在线启用 Agent。
     - **群聊（有 Agent 参与）**：用户回复若在 `enqueueRelays` 后实际入队了 Agent relay（`relayedAgentIds.length > 0`，即 `@Agent` 或已有 Agent 关注该话题），等待首个发出实质性回复的 Agent 提炼；瞬时失败重试时可回退至该话题其他在线启用关注 Agent。若群内纯真人话题此前因无可用 PA 保持兜底，后续有 Agent 加入并回复时仍可由该 Agent 补做一次提炼。
     - **人 ↔ 人单聊 & 群聊纯真人话题（`relayedAgentIds.length === 0`）**：收到首条实质性真人回复后，按「回复发送者 → 根消息作者 → 话题内其他真人参与者」顺序查找对应 `personal_agent_bindings`（`status='active'`），并**直接复用 `ctx.personal.sourceAllowed(binding, conversationId)` 与 `ctx.personal.messageAllowed(binding, rootMsg)` / `messageAllowed(binding, replyMsg)`** 严格校验（同时覆盖 `pa_policies.excluded_json`、`pa_contact_blocks`、活跃绑定与 PA 运行态），再校验节点在线、Agent 启用且无在途配置变更；若无任何符合条件的在线 PA，则**不落 pending、不发起任何模型调用**，静默保持 0ms 根消息兜底。
   - **实质性回复判定**：排除 `system` 消息、`NO_REPLY`、失败/丢弃消息以及纯 `tool_calls` 无正文的空终态；要求包含非空正文、附件、贴纸、交互卡片或批注，且根消息与触发回复合起来至少包含可读文本/批注/文件名（纯两张无字贴纸不浪费模型调用）。
   - **有界重试与重启恢复**：`ThreadTitleJobs.sweepDueRetries()` 挂载在 `apps/im-server/src/server.ts` 既有 `watchdog` 周期中（随 `onClose` 自动停止），每次扫描：① 将滞留超过 90 秒的 `status='pending'` 行（例如进程重启或断连遗留）回收为可重试状态；② 对到期 `status='failed'` 且 `retry_at > 0 && retry_at <= Date.now() && attempts < 3` 的行重新按当前在线候选（含回退对端/其他关注 Agent）发起下一次尝试。
   - **拒绝备选**：使用 `tool_approval_model`（许多节点未配置审核模型且小分类器不利于多语种标题总结）；在群聊纯真人话题中唤醒未参与该话题的普通群 Agent（违反群话题按关注/提及参与的直觉预期）。

3. **在 DSH 与外部 CLI/ACP 双轨泛化 `runtime.oneshot_text`，放开对 PA 与 SingleThread 的支持并保持严格只读隔离与零冷启副作用**
   - **理由**：现有 `configuration.signature` 仅允许非 PA 的 Global Agent。新增 `runtime.oneshot_text` 复用了同一无工具、无会话、无工作区提示词、无记忆写入的隔离通道，同时覆盖 `global`、`personal` 和 `single_thread` 三类 Agent，以及 DSH / Claude / Codex / Antigravity / 自定义 ACP 全部主引擎。
   - **DSH 推理预算保护**：在 `dsh-integration` 处理 `runtime.oneshot_text` 时，参考 `policy/classifier.ts` 优先通过 `ctx.llm.resolveModelInfo` 选择模型支持的最低推理档位（回退至当前配置 `reasoningEffort`）并设置 `maxTokens: 2048`，防止推理模型在思考链消耗完预算导致输出截断。
   - **节点并发、超时与休眠保护**：`apps/im-server/src/node-rpc-policy.ts` 为 `node.thread.title.request` 配置 `timed(60_000)`；`ThreadTitleJobs` 按 `node_id` 限制最多 2 并发；`cliOneshotText` 显式透传 `timeoutMs`（默认 `45_000`）；`apps/node/src/runtime-partitions.ts` 将 `runtime.oneshot_text` 列入 `readOnly` 白名单；`apps/node/src/thread-titles.ts` 参照 `apps/node/src/main.ts` 的 `AgentSignatures` 接线，在调用前先校验 `allowed(agentId) && availableFor(agentId)`（不强行冷启 `dormant` DSH 分区），离线/停用/休眠态快速返回 `{ error: 'unavailable' }`。

4. **话题顶栏点击回开头与独立改名分离，不提供下拉原文浮层，严格兼容 360px 四栏与原生 `window` 快捷键栈**
   - **理由**：符合用户在 `feat-1144` 与本单确认的简洁交互——点击标题直达根消息（平滑滚动至顶部），独立铅笔按钮触发改名（Web/Desktop 为原位行内输入，iOS 为原生弹窗输入），防止误触改名与阅读跳转冲突。
   - **编辑态 `Escape`/`Enter` 与 IME 守卫**：Web/Desktop 行内输入框 `onKeyDown` 对 `Escape` 与 `Enter` 均先用 `isImeComposing(e)` 放行中文等组合输入；非组合态按 `Escape` 时**同时调用 `e.preventDefault()` 与 `e.stopPropagation()`**，确保 `use-workspace-layout.tsx` 的原生 `window` 监听器读到 `event.defaultPrevented === true` 而绝不退出桌面聚焦模式，且 `message-pane.tsx` 不关闭话题栏。

5. **通知标题复用、跨端同会话多话题精细焦点判定与 iOS 前台横幅隐私边界对账**
   - **服务端单源投影**：`notification-projector.ts` 在批量预取阶段一并读取 `thread_titles`、对应根消息与接收者 `users.locale`，解析 `thread_title`（手动 > 自动 > 按接收者 locale 派生的 0ms 根消息兜底）写入 `UserStreamNotificationHint.thread_title`。
   - **Desktop Rust 三处统一精细焦点判定**：新增共享辅助 `is_viewing_notification_target(current_route, cid, thread_root_id)`（使用 `url::form_urlencoded::parse` 解析 `?thread=` 及附加 query 参数）：当存在 `thread_root_id` 时，仅当当前路由为 `/chat/<cid>` 且查询参数 `thread == thread_root_id` 时才视为正在查看该目标（停留在主聊或同会话另一话题时不抑制）。将该判定统一接入 `apps/desktop/src/notifications/classification.rs`（hint 与 legacy 全路径）、`apps/desktop/src/notifications/unread.rs`（`apply_hint_conversation_unread`）与 `apps/desktop/src/notifications.rs`（主事件分发聚焦判定），确保原生通知弹窗与 Dock/托盘未读数完全一致；原生通知标题融入 `thread_title`。
   - **Web 通知**：应用内 Toast 同样按 `conversationId + threadRootId` 精细抑制并展示话题标题；浏览器 `Notification` 对话题使用独立 `tag: im-thread-${cid}-${rootId}` 防同会话多话题互覆，标题融入 `threadTitle`。
   - **iOS 前台横幅隐私边界**：`ChatBanner` 继续遵循 canonical 约定**不暴露新到达回复的正文内容**，仅在话题提醒中追加展示该话题的当前标题（`thread_title`，手动 > 自动 > 根消息首句兜底）以区分同一会话下的多个并行话题，点击直达目标话题；同步在 `specs/im/ios-client.md` 以 `MODIFIED Requirements` 对账 `前台提醒与后台限制明确`。

## 接口与数据流

### 数据模型（`apps/im-server/src/schema.sql`）

```sql
CREATE TABLE IF NOT EXISTS thread_titles (
    conversation_id TEXT NOT NULL,
    root_message_id TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    source TEXT NOT NULL DEFAULT 'auto' CHECK (source IN ('auto', 'manual')),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'ready', 'failed')),
    claimed_agent_id TEXT,
    generation TEXT NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    retry_at INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (conversation_id, root_message_id),
    FOREIGN KEY (conversation_id) REFERENCES conversations(id) ON DELETE CASCADE,
    FOREIGN KEY (root_message_id) REFERENCES messages(id) ON DELETE CASCADE
);
```

### 契约新增与扩展（`packages/product-contracts`）

1. **HTTP 路由与载荷**：
   - `PATCH /im/v1/conversations/:conversation_id/threads/:root_id/title`（注册于 `im-http-routes.ts`、`im-chat-http.ts`）
     - 鉴权：非 gateway 真人用户、`s.access(p, id, undefined, 'write')`、非外部影子会话、合法 `threadRootOrFail`。
     - 请求体：`{ title: string }`（经 `validateManualThreadTitle` 校验：单行、去首尾空白后 1–60 字素；非法返回 `400`）。
     - 响应体：`{ root_message_id: string, title: string, title_source: 'manual' }`。
     - 副作用：写入 `thread_titles(source='manual', status='ready', generation=newUUID)`，经 `gateway.broadcast('conversation-readers', ...)` 广播 `thread.title_updated`。
   - `GET /im/v1/conversations/:conversation_id/threads/:root_id` 响应追加：`title?: string`, `title_source?: 'manual' | 'auto' | 'fallback'`。
   - `ChatMessage['thread']` 追加：`title?: string`, `title_source?: 'manual' | 'auto' | 'fallback'`。
   - `UnreadThreadSummary` 追加：`thread_title?: string`。
2. **实时用户事件（`im-user-events.ts`）**：
   - `'thread.title_updated'`: `{ conversation_id: string, root_message_id: string, title: string, title_source: 'manual' | 'auto' }`（广播受众为 `'conversation-readers'`）。
3. **通知提示（`client-parity.ts`、`im-chat-frames.ts` + 代码生成 Rust/Swift/JS）**：
   - `UserStreamNotificationHint` 追加可选字段 `thread_title?: string`。
   - 执行 `scripts/generate-client-contracts.ts` 同步更新 `apps/desktop/src/generated_contracts.rs`、`src/IM/ios/NanoIM/Client/GeneratedContracts.swift` 与 `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`。
4. **节点与运行时 RPC**：
   - `node-rpc.ts`: `'node.thread.title.request'` → response `'node.thread.title'`
     - 输入：`{ agent_id, root_sender, root_text, reply_sender, reply_text, earlier_replies?: { sender: string, text: string }[] }`
     - 输出：`{ title: string } | { error: 'unavailable' | 'stale' | 'unsafe' }`
   - `node-rpc-policy.ts`: `'node.thread.title.request': { ...temporary, budget: timed(60_000) }`
   - `runtime-control-rpc.ts`: `'runtime.oneshot_text'`: `{ agentId, revision, system, data, timeoutMs? }` → `{ text }`

### 主流程时序图

```mermaid
sequenceDiagram
  participant U as 用户端 (Web/Desktop/iOS)
  participant IM as apps/im-server
  participant Jobs as ThreadTitleJobs
  participant Node as apps/node
  participant RT as DSH / CLI-ACP Runtime

  Note over U,IM: 0ms 兜底：打开话题瞬间立即展示 manual/auto 标题或 deriveRootFallbackTitle(root)

  IM->>Jobs: onThreadReply(messageId, { relayedAgentIds })
  Jobs->>Jobs: 检查 thread_titles (非 manual/ready) & 四类会话选主 + ctx.personal 权限
  alt 无合法候选（如 PA 已排除/拉黑或无在线 PA）
    Jobs-->>IM: 静默跳过（保持 0ms 根消息兜底）
  else 选中在线启用 Agent / PA
    Jobs->>IM: CAS 写入 thread_titles (status='pending', generation=G)
    Jobs->>Node: node.thread.title.request (timed 60s)
    Node->>Node: 校验 allowed(agentId) && availableFor(agentId)
    Node->>RT: runtime.oneshot_text (隔离无工具只读, timeout 45s)
    RT-->>Node: { text }
    Node-->>Jobs: { title } (已清洗校验)
    Jobs->>IM: CAS 更新 (WHERE generation=G AND source='auto')
    IM-->>U: WS thread.title_updated (conversation-readers)
  end

  U->>IM: PATCH .../threads/:root_id/title { title }
  IM->>IM: 写入 source='manual', status='ready', 新 generation
  IM-->>U: 200 OK + WS thread.title_updated (永久锁定)
```

## 五端对齐矩阵

| 平台 | 处置方式 | 变更范围与同步说明 | 验证投影 |
|---|---|---|---|
| `Web` | `native-sync` | `src/IM/frontend/src/`：话题顶栏常驻标题与点击回开头、独立行内改名与 `Escape`（`preventDefault` + `stopPropagation` + IME 守卫）、主时间线话题入口标题、`thread.title_updated` 实时缓存同步、应用内 Toast 精细聚焦抑制与浏览器通知独立 `tag` + 话题标题。 | 前端单测/集成测试 + 隔离实栈浏览器验证（桌面 1440px / 窄列 360px / 移动视口）与录屏 |
| `Desktop (macOS)` | `native-sync` | 复用 Web 共享前端主窗口；同步改造 `apps/desktop/src/notifications/{classification.rs,unread.rs}`、`apps/desktop/src/notifications.rs` 与 `generated_contracts.rs`（原生通知标题融入 `thread_title`、`?thread=` 精细聚焦抑制与未读角标一致判定）。 | Rust `cargo test` 全量通知/未读/焦点测试 + 共享前端测试；桌面原生验收项 `通知` 按 `frontend-experience.md` 在 `review.md` 记录 macOS / Windows 实测或缺口 |
| `Desktop (Windows)` | `native-sync` | 与 macOS 共享前端主窗口及 `apps/desktop/src/notifications/{classification.rs,unread.rs}` / `notifications.rs` 原生通知分类、未读更新与 `?thread=` 聚焦抑制逻辑，无平台私有分叉。 | 共享前端测试 + 平台无关 Rust `cargo test`；本机为 macOS，Windows WebView2 真机通知验收缺口在 `review.md` 显式带入 PR 审查 |
| `iOS` | `native-sync` | `src/IM/ios/NanoIM/`：`GeneratedContracts.swift`、`Resources/NativeHTTPValidation.js`、`ChatModels.swift`、`ChatText.swift`（同源 0ms 兜底）、`ThreadView.swift`（顶栏点击回开头 + 独立改名弹窗 + `TopicEntryButton` 标题）、`ChatEventProcessor.swift`（`thread.title_updated` 与 `ChatBanner.threadTitle`）、`App/NanoIMApp.swift`（前台横幅展示话题标题、隐藏新回复正文）。 | iOS Swift 单元测试（兜底一致性、改名模型、事件流、横幅隐私边界）+ 原生构建编译；如本机具备可用 iPhone 模拟器则补做模拟器界面截图核验，否则在 `review.md` 显式记录模拟器界面缺口 |
| `Node (macOS / Windows / Linux)` | `native-sync` | `apps/node/src/thread-titles.ts`、`node-command-handlers.ts`、`runtime-partitions.ts`、`main.ts` 及 `packages/dsh-integration` / `packages/cli-runtime`：`runtime.oneshot_text` 泛化支持三类 Agent 与 DSH/CLI-ACP 双轨（复用跨平台 `cliSignature` 隔离机制，兼容 macOS/Windows/Linux）。 | Node、DSH integration 与 CLI runtime 单元测试 |

## 影响核对（Context / Skills / 离线评测）

- **Agent Context 与随包内置 Skills**：**无影响**。本单不新增或修改 Agent 工具、系统提示词、`threadRelayMetadata` 载荷或 `packages/personal-assistant/assets/skills/` 任何内置 Skill；`runtime.oneshot_text` 仅在无工具、无会话的独立调用中完成文本提炼，不污染 Agent 会话历史或缓存前缀。
- **离线评测底座**：**无影响**。不触及 `assemblePersonalAssistantRuntime`、`apps/im-server/src/evaluation.ts` 或 `packages/dsh-integration/src/evaluation/`。

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 编组 A：代码、契约与跨端正确性审查 | ① 服务端四类会话选主、`ctx.personal.sourceAllowed/messageAllowed` 隐私边界、CAS 防覆盖、全部 5 条回复入口、watchdog 重试回收、`conversation-readers` 广播与按 `viewer.locale` 投影是否严谨；② 节点/运行时 `runtime.oneshot_text` 是否严格无工具只读隔离、不冷启休眠分区并覆盖 Global/PA/SingleThread + DSH/CLI-ACP；③ Desktop Rust（`classification.rs`/`unread.rs`/`notifications.rs`）与 iOS Swift 实现及 `docs/specs/` delta-spec 归并是否与设计完全一致。 | `change-code-review`（Gate 4） | 审查最终 diff、新增与既有单测/集成测试原始输出（TS、Rust、Swift、contract tests），核对三份代码生成物与 delta-spec 逐条对齐。 |
| 编组 B：前端体验与真实产品旅程审查 | 真实 Web 隔离栈下，用户打开话题的 0ms 根消息兜底（含 Markdown/提及/媒体）、自动标题实时更新、点击标题平滑回开头、独立行内改名与 `Escape`（含四栏聚焦模式）防误退、360px 窄列与主聊隐藏面包屑分离、主时间线话题入口标题及多话题通知提醒是否清晰可用、无挤压与回归；同时按桌面原生验收表核对 `通知` 项覆盖与未实测缺口（Windows WebView2 / iOS 模拟器界面）。 | `frontend-experience-review` + `product-journey-review`（Gate 4） | 基于同一存活隔离栈（`./scripts/e2e-up.sh --profile daily`）的真实浏览器端到端操作、桌面宽屏/360px 窄列/移动视口原始截图及关键旅程录屏核验；在 `review.md` 按操作声明桌面原生验收范围 `通知` 的 macOS/Windows 覆盖与缺口。 |

**关键旅程录屏**：录制最终受审版本 Web 端连续关键旅程（1440×900，H.264 MP4），覆盖：主时间线打开话题见 0ms 根消息首句兜底 → 自动短标题实时更新并反映到主时间线入口 → 滚动后点顶栏标题平滑回开头 → 独立行内改名（含桌面四栏聚焦态下 `Escape` 取消不退聚焦、保存后永久锁定）→ 主聊隐藏窄列面包屑与标题互不干扰。保存于 `~/.cache/nano-evidence/journeys/feat-1182-thread-title-display/`。

## 契约层增量 (delta-spec)

- `im/conversations-messages`: `docs/specs/im/conversations-messages.md` — 增量见 [specs/im/conversations-messages.md](specs/im/conversations-messages.md)（新增侧边话题标题三层优先级、四类会话自动提炼与 `ctx.personal` 隐私边界、手动改名永久锁定与 `thread.title_updated` 实时同步契约；修订 `会话与话题摘要暴露逐话题未读与定位元数据` 补充 `thread_title` / `thread.title` 暴露）。
- `im/web-chat-ux`: `docs/specs/im/web-chat-ux.md` — 增量见 [specs/im/web-chat-ux.md](specs/im/web-chat-ux.md)（新增 Web/Desktop 侧边话题顶栏常驻标题、点击回开头、独立行内改名与 `Escape` 防误退、主时间线话题入口标题与同会话多话题独立通知契约）。
- `im/desktop-client`: `docs/specs/im/desktop-client.md` — 增量见 [specs/im/desktop-client.md](specs/im/desktop-client.md)（修订 `Desktop 主窗口保持既有 IM 业务权限、原生通知直达与按服务及账号隔离`，完整保留全部 6 条 canonical Scenario，仅在第 1 条补充话题原生通知复用话题标题及 `?thread=` 精细聚焦抑制与未读一致判定）。
- `im/ios-client`: `docs/specs/im/ios-client.md` — 增量见 [specs/im/ios-client.md](specs/im/ios-client.md)（新增 iPhone 话题顶栏常驻标题、点击回开头、独立改名弹窗、离线 0ms 根消息兜底与主时间线话题入口标题契约；修订 `前台提醒与后台限制明确` 对账前台横幅隐藏新回复正文但展示话题标题）。
- `gateway`: `no spec delta`（`runtime.oneshot_text` 为内部只读无工具文本调用扩展，不改变既有 Agent 对外工具、路由或运行时契约）。

## 风险与回退

- **CLI 冷启超时风险**：外部 CLI/ACP（如 Claude / Codex / Antigravity）在冷启环境下可能需要 10–40s。通过 45s 运行时超时 + 60s `node-rpc-policy` 预算 + 每节点 2 并发限流 + 后台完全异步非阻塞执行 + watchdog 有界重试（最多 3 次），即使超时也仅静默回退 0ms 根消息首句兜底，绝不阻塞消息收发。
- **推理模型思考链耗尽 `maxTokens` 风险**：DSH 侧显式通过 `resolveModelInfo` 选择最低推理档位并给足 `maxTokens: 2048`。
- **误覆盖用户手动改名风险**：数据库以 `source='manual'` 硬性拦截且所有自动写入 SQL 携带 `WHERE generation=? AND source='auto'`，杜绝在途异步回包覆盖手动标题。
- **回退方案**：`thread_titles` 为独立增量表，新增契约字段均为可选（backward-compatible），可整单直接 revert 而不影响既有主时间线与话题收发读写。

## 一次性部署迁移

无。`thread_titles` 表随 `schema.sql` 的 `CREATE TABLE IF NOT EXISTS` 幂等建表；历史话题在无表记录时即刻展示 0ms 根消息首句兜底，无需离线数据回填。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 E2E 栈（IM Server + Node + Web 前端） | `cd .worktrees/feat-1182-thread-title-display && ./scripts/e2e-down.sh` | `cd .worktrees/feat-1182-thread-title-display && ./scripts/e2e-up.sh --profile daily`（或无参数 `./scripts/e2e-up.sh`） | `source .e2e-ports.env && curl -sf "http://127.0.0.1:${IM_PORT}/healthz"`，检查 `.e2e-ports.env` / `.e2e-daily.json` / `.im.pid` / `.gateway.pid` |

**Review 驱动方式**：
- 编组 A：直接检阅最终 diff、运行各包定向测试（`packages/product-contracts`、`packages/cli-runtime`、`packages/dsh-integration`、`apps/node`、`apps/im-server`、`src/IM/frontend`、`apps/desktop` Cargo test、iOS Swift test/build）与契约门禁脚本（`docs-check`、`check_platform_parity.py`、`check_change_unit_archived.py`、`test_runtime_dependency_contract.py`）。
- 编组 B：在隔离 E2E 存活栈（`./scripts/e2e-up.sh --profile daily`）上使用浏览器实测桌面宽屏（1440×900）、四栏 360px 窄列与移动视口（390×844），核验原始截图与关键旅程录屏；并按桌面原生验收表记录 `通知` 项的 macOS / Windows 覆盖或缺口以及 iOS 模拟器验收情况。

**验收前置**：本机已安装 Node/pnpm、Rust/Cargo、Xcode（macOS）与 Playwright/Chromium；`./scripts/e2e-up.sh` 负责完全隔离端口、数据库与节点配置。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 话题常驻标题全链路（契约/运行时/服务端/Web/Desktop/iOS）与隔离验收 | - | A | `packages/product-contracts`、`packages/cli-runtime`、`packages/dsh-integration`、`apps/node`、`apps/im-server`、`src/IM/frontend`、`apps/desktop`、`src/IM/ios` | `[reviewer]` 覆盖 `spec.md` 全部 3 组 Requirement / 6 条 Scenario：0ms 根消息兜底（含 Markdown/提及/媒体/多语种/离线）、四类会话按参与方与 `ctx.personal` 隐私边界一次性提炼与静默降级、顶栏点击回开头与独立手动改名永久锁定、360px 窄列与四栏聚焦态 `Escape` 防误退、Web/Desktop/iOS 通知复用话题标题及同会话多话题独立去重/聚焦抑制与未读一致判定；按桌面原生验收表记录 `通知` 项覆盖与缺口。<br>`[worker]` ① 共享契约及三份生成物（`GeneratedContracts.swift`、`generated_contracts.rs`、`NativeHTTPValidation.js`）零漂移；② `product-contracts`、`cli-runtime`、`dsh-integration`、`node`、`im-server`、`frontend`、Desktop Rust `cargo test` 及 iOS Swift tests/build 全部通过；③ 隔离 E2E 栈完成真实浏览器实测截图与关键旅程录屏；④ `docs-check`、`check_platform_parity.py`、`check_change_unit_archived.py` 与 `test_runtime_dependency_contract.py` 全绿。 |
