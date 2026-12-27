# bugfix-1083 聊天消息列表新增/翻历史长任务渲染性能优化

## Relations

- Related: bugfix-1071-frontend-clipboard-node-selection-and-streaming-perf, bugfix-1079-chat-scroll-to-bottom-bounce

## 原始报告与确认决策

- 用户要求：按 `AGENTS.md` 默认开发流程（`change-workflow`，基于 `origin/develop` 建独立 git worktree 与 Bugfix lite change unit，走完实现、测试、审查并提 PR 到 `develop`，PR 正文按 `.github/pull_request_template.md` 用中文撰写），修复前端聊天消息列表在新增消息/翻历史 prepend（如 50→60 行）时触发 ~150ms 长任务的 3 个已核实真实性能根因（问题 #6，不强行引入重型虚拟滚动）。
- 边界约束：不改动滚动状态机 / `scrollToLatestBottom` / `maybeLoadOlderFromScroll` / `restoreHistoryAnchor`（并行 PR #5 范围），保持 diff 干净聚焦在上述 3 个渲染性能根因。

## 现象 / 复现

1. 在已有 50+ 条消息的会话中，新增末尾消息或上滑翻历史 prepend（如 50→60 行）时，单次提交触发 ~150ms 长任务。
2. 哪怕只新增 1 条消息，页面中所有 50+ 个未变更的存量 `MessageBubble` 都会失效重渲染。
3. 每次 `messages` 变更，`AvatarIdentities` 都会在同一次 commit 中先清理再注册并同步通知全页面所有订阅头像，把所有头像双刷两遍。
4. 历史页包含多个代码块时，每个新挂载的 `MarkdownCodeBlock` 都会在 `useLayoutEffect` 中同步读取 `pre.getBoundingClientRect().height` 并立刻写 `wrapper.style.minBlockSize`，引发逐块交错强制同步回流。

## 根因

1. **`availableMessageIds={anchoredMessageIds}` 击穿全部存量 `MessageBubble` 的 `React.memo`**（`src/IM/frontend/src/features/chat/components/message-pane.tsx:410-418, 2195`）：
   - `messages` 每次新增或 prepend，`anchoredMessageIds` 都会分配全新的 `Set` 引用并作为 prop 传给每一个 `<MessageBubble>`，导致所有存量气泡失效重渲染；而该集合仅在展开 `ToolCallsPanel` 内的 `ReplyProcessRow` 时用于判断引用消息是否已加载。
2. **`AvatarIdentities` 在每次 `messages` 变更时重建 `chatActors` 并同步双刷全页面所有头像**（`src/IM/frontend/src/features/chat/components/message-pane.tsx:1806-1809`、`src/IM/frontend/src/features/chat/components/avatar.tsx:70-79, 143-152`）：
   - `chatActors` 每次 `messages` 变更都会重建 `{ ...message.sender, user_id }` 对象数组，导致 `AvatarIdentities` 重建 `entries` Map。
   - `AvatarIdentities` 的 `useLayoutEffect` 依赖 `[directory, entries, source]`，更新时先执行 cleanup（删除旧 source、清空 `resolved`、同步通知全部订阅头像），紧接着执行 setup（注册新 source、清空 `resolved`、再次同步通知全部订阅头像）；且 `IdentityDirectory` 缺少按 ID 订阅与值相等去重，任何更新都会全量通知。
3. **`MarkdownCodeBlock` 在 `useLayoutEffect` 中读写 DOM 交错引发强制同步回流**（`src/IM/frontend/src/features/chat/components/message-pane.tsx:3334-3348`）：
   - 每个新挂载的代码块都在 `useLayoutEffect` 中独立创建 `ResizeObserver` 并同步调用 `reserveSpace()`（读 `pre.getBoundingClientRect().height` 后立即写 `wrapper.style.minBlockSize`），在批量挂载多个代码块时造成逐块强制布局回流。

## 多端说明

Platform-Parity-Exempt: 本次修复仅优化 Web 聊天前端（Desktop macOS/Windows 直接复用 `src/IM/frontend/`）的 React 渲染与 DOM 测量调度，不涉及协议、后端接口、Node 运行时或原生 iOS 客户端行为变更。

## 修复

1. **解耦 `availableMessageIds`，保住存量 `MessageBubble` 的 `React.memo`**（`src/IM/frontend/src/features/chat/components/tool-calls-panel.tsx`、`src/IM/frontend/src/features/chat/components/message-pane.tsx`）：
   - 在 `tool-calls-panel.tsx` 新增 `AvailableMessageIdsStore` 与 `AvailableMessageIdsContext`，由 `ReplyProcessRow` 在未显式传入 `availableMessageIds` prop 时按引用 ID 列表订阅并返回一个原始 `"0"`/`"1"` 可用性掩码（`useSyncExternalStore`），仅在关联消息的加载状态真正翻转时更新。
   - 在 `message-pane.tsx` 用稳定引用的 `anchoredMessageIdsStore` 包裹主时间线 `.chat-pane-message-list`（不包裹 `ThreadColumn`，保持双层隔离），在 `useLayoutEffect` 中同步更新快照并通知订阅者；从 `<MessageBubble>` 调用点移除 `availableMessageIds={anchoredMessageIds}` prop。
   - `ThreadColumn` 与直接传 prop 的单测继续沿用显式 `availableMessageIds`，零破坏。
2. **修复 `AvatarIdentities` 双通知全量刷新并稳定 `chatActors`**（`src/IM/frontend/src/features/chat/components/avatar.tsx`、`src/IM/frontend/src/features/chat/components/message-pane.tsx`）：
   - 在 `avatar.tsx` 导出 `actorsEqual` 浅比较工具，重构 `IdentityDirectory` 为基于稳定 `sourceToken`（`useState(() => ({}))`）的原地更新（`setSource`）与独立卸载清理（`deleteSource`），并改为按头像 ID 订阅（`subscribeId`）；仅对受影响且解析结果实际变化的 ID 通知对应订阅者，避免先删后加的双刷和全页面广播，同时完整保留优先级、`avatar_version` 合并与同优先级插入序 tie-breaking。
   - 在 `message-pane.tsx` 按 `actorAvatarId` 去重并缓存规范化 `Actor` 对象，字段一致时复用原有对象及数组引用，仅在 `message.sender.user_id !== message.sender_user_id` 时创建补齐副本，保持原有 `messages` -> `conversation.participants` 覆盖顺序与外部影子发送者隔离语义。
3. **消除 `MarkdownCodeBlock` 挂载期同步强制回流**（`src/IM/frontend/src/features/chat/components/message-pane.tsx`）：
   - 移除 `useLayoutEffect` 中的同步 `reserveSpace()`（`getBoundingClientRect` + 写 `style.minBlockSize`），改由按 `ResizeObserver` 构造函数复用的共享 `ResizeObserver` 注册表（`WeakMap<Element, HTMLElement>`）统一观察所有 `<pre>` 的 `border-box`。
   - 回调内严格分为 Phase 1 只读采集（优先读取 `entry.borderBoxSize`，缺失时回退 `entry.target.getBoundingClientRect().height`）与 Phase 2 只写变更的 `wrapper.style.minBlockSize`，避免多代码块批量挂载时读写交错引发逐块回流，同时保留 WebKit 横向滚动条外高预留；卸载时使用 `unobserve?.(pre)` 兼容精简测试替身。
4. **边界确认**：未改动滚动状态机 / `scrollToLatestBottom` / `maybeLoadOlderFromScroll` / `restoreHistoryAnchor`。

## 本次审查安排

- 独立 `change-code-review`（只读 `research` subagent）：审查 `origin/develop...HEAD` 完整 diff、确认未触及滚动状态机范围、核查 3 个根因的边界语义（展开态 `ReplyProcessRow` 动态可用性更新、`AvatarIdentities` 优先级与 `avatar_version` 合并及严格模式清理、`MarkdownCodeBlock` 高度预留与 `ResizeObserver` 兼容性）以及回归测试覆盖。

## 验证

- **新增回归测试**（`src/IM/frontend/src/features/chat/components/message-list-render-perf.test.tsx`，6/6 通过）：
  - 50 条存量消息前 prepend 10 条历史及末尾 append 1 条新消息时，全部 50 个存量 `MessageBubble` 重渲染次数为 0；
  - 展开态 `ReplyProcessRow` 在 prepend 使其 `predecessor_message_id` 可用后自动切换为可点击按钮，其余 19 个气泡重渲染次数为 0；
  - `AvatarIdentities` 原地更新新增/未变 actor 时不触发已有订阅者通知，更新单个 actor 时仅通知该订阅者 1 次（无双刷）；
  - `MessagePane` 追加同信息克隆发送者消息时不触发兄弟/存量头像通知，更新非参与者发送者姓名时仅原地刷新对应 ID（总计 3 次：`m-5` 初次渲染 + 单次原地更新 `m-4`/`m-5`，非双刷 5 次）；
  - `MarkdownCodeBlock` 批量挂载 3 个代码块时 `useLayoutEffect` 同步 `getBoundingClientRect` 调用为 0，复用单个 `ResizeObserver`，无 `borderBoxSize` 回退时严格先完成全部读（`read:0..2`）再批量写（`write:0..2`），有 `borderBoxSize` 时零 `getBoundingClientRect` 调用并正确设置 `minBlockSize`；
  - 精简 `ResizeObserver` 替身省略 `unobserve` 时卸载不抛错。
- **构建、类型与回归测试**（独立 worktree 已编译 `packages/product-contracts` 并离线执行 `npm ci --offline --ignore-scripts`）：
  - 合并最新 `origin/develop`（含 PR #868 `bugfix-1079` 滚动状态机重构，无冲突，合并提交 `0cbc5c83588867fd291242b95a2bdaafb07be4fe`）后：
    - `src/IM/frontend`: `./node_modules/.bin/tsc -b --pretty false` 通过（0 错误）；
    - `src/IM/frontend`: `./node_modules/.bin/vite build` 通过（2909 modules transformed，产物未提交）；
    - 8 个聊天相关 Vitest 文件合计 **185/185 通过**：`message-list-render-perf.test.tsx`（6/6）、`message-pane.test.tsx`（140/140）、`person-avatar-consistency.test.tsx`（10/10）、`pair-avatar.test.tsx`（4/4）、`reply-process.test.tsx`（2/2）、`message-pane-fork.test.tsx`（9/9）、`draft-sidebar-scroll-fixes.test.tsx`（8/8）、`sidebar-nav-and-scroll.test.tsx`（6/6）；
  - 合并前额外验证：`chat-workspace.integration.test.tsx`（94/94）通过（此后仅做 `sourceToken` `useMemo` -> `useState` 1 行优化与测试 `source_messages: []` 补全）。
