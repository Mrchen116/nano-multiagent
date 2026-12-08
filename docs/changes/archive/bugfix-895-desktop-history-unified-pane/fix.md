# bugfix-895: 消除桌面端切换会话时闪过异构本地缓存页

## Relations

- Related: `feat-867-desktop-read-history`

## 原始报告

> 刚切换会话的时候，有一刹那会跳过这个页面很奇怪
>
> 附图：`/Users/czj/.t3/userdata/attachments/75a8b0f3-d45d-493a-a350-47e179d25574-c11ccec1-0e95-42a0-b23b-cc686b147b7b.png`（Crewden 桌面端选中群聊「一个群」时，右侧一瞬间出现仅有纯文字标题、无头像/成员数/输入框、顶部带「这台电脑已读过的部分文字」小字和裸文本卡片的页面，随后立刻切回正常聊天页）

澄清确认：

> Q（用户）：啥玩意，本地缓存和页面有啥关系
> A（Agent 提出方向）：本地缓存本来只该是数据源，不该长成另一个页面。正常做法应该是只有一套聊天页（`MessagePane` / 统一聊天壳子）：切会话时用列表里已有的会话信息保持同一套顶栏、头像、输入框不跳变；本地缓存只作为消息流的数据预填充并用同一套消息气泡渲染，去掉 `DesktopPendingHistory` 异构页。
> 用户答复：对的。

## 现象 / 复现

- **环境**：Crewden Desktop（已登录在线，命中 `feat-867` 本机已读文字缓存的会话）。
- **步骤**：在侧边栏点击一个此前读过的会话（本轮会话内首次打开，或切回带有 `readingPositions` 阅读位置记录的会话）。
- **实际**：
  1. 在 `GET /conversations/{id}` 尚未返回前（或 `waitingForFreshAnchor` 期间），`activeConversation` 为 `null`，且侧边栏 `onSelect` 传了 `flushSync: true`，前端立刻切入独立的 `<DesktopPendingHistory>` 页面。
  2. `<DesktopPendingHistory>` 顶栏只有纯文本标题（缺失头像、群成员数），底部完全缺失输入框，正文用 `<DesktopHistoryRows>` 渲染「这台电脑已读过的部分文字」提示行及无头像、无自己消息右对齐的裸 `<article class="desktop-history-row">` 文本卡片。
  3. 即使详情先返回、消息列表 `messagesQuery` 尚未返回时，`<MessagePane>` 的 `initialHistoryStatus` 也会再展示一遍带「这台电脑已读过的部分文字」的裸文本卡片；且带有 `explicitLocator` 跳转定位或 `waitingForFreshAnchor` 时也会误闪本地缓存页。
  4. 几十到几百毫秒后在线数据返回，整块右栏卸载并重绘为正常 `<MessagePane>`，产生明显的“一刹那跳过奇怪页面”的布局与视觉跳变。
- **期望**：本地缓存仅作为消息数据源，不应存在另一套异构页面。切换会话时始终停留在同一套聊天页布局（保留已有列表元数据提供的头像、标题、成员数与底部输入框区域），本机已读消息以与正常聊天一致的消息气泡样式呈现，在线切换及过渡期间不闪现「这台电脑已读过的部分文字」异构页。

## 根因

1. **直接原因**：
   - [chat-workspace-page.tsx](../../../../../src/IM/frontend/src/features/chat/chat-workspace-page.tsx) 在 `activeConversation` 尚未就绪时分叉为 `savedChat ? <DesktopPendingHistory /> : <PendingConversationPane />`，丢弃了侧边栏 `localConversations` 中已有的会话元数据（头像、类型、成员列表、可写状态）以及 `PendingConversationPane` 已有的统一头尾骨架。
   - [desktop-history-view.tsx](../../../../../src/IM/frontend/src/features/chat/desktop-history-view.tsx) 的 `DesktopPendingHistory` 与 `DesktopHistoryRows` 没有复用聊天页头尾结构和正常消息气泡结构（`.chat-bubble`、头像、群聊/单聊发言人规则、自己消息右对齐、时间位置），而是单独绘制了极简标题 + 「这台电脑已读过的部分文字」 + 裸 `<article>` 卡片。
   - 切回已有内存缓存且带 `readingPositions` 的会话时，`waitingForFreshAnchor` 会短暂把 `activeConversation` 置为 `null`；以及带 `explicitLocator` 定点跳转消息时，`savedChat` 分支未排除这两类场景，也会误闪本地缓存文本。
2. **引入历史与原设计意图**：
   - `PendingConversationPane` 由 commit `6e20c753d`（`fix(web): keep chat switches in the selected conversation`）引入，用于在等待详情校验时保持选中会话的头尾与视觉稳定。
   - `DesktopPendingHistory` 与 `DesktopHistoryRows` 由 commit `7d2eacbec`（`feat-867-desktop-read-history`）引入。`feat-867` 的原设计意图是：桌面端对已读会话和已读话题在远端未返回或断网冷启动时优先展示本机已读文字（点击到首条真实文字 P95 < 100ms），并在联网后于原阅读位置无缝校正，同时严格遵守身份、撤权、清理与 32 MB 容量边界。实现时为了快速落地只缓存 `{ id, root_id, author, text, created_at, position }` 并另起了一套独立占位页，破坏了“单套聊天页”的连续体验。
3. **修复必须保住的不变量（来自 `feat-867`、`docs/specs/im/desktop-client.md` 与 `docs/specs/im/web-chat-ux.md`）**：
   - 桌面端命中本机缓存的会话与已读话题（含断网冷启动、根消息已淘汰但仍有已读回复的话题）仍可立即看到本机已读文字并进入已读话题，不等待远端接口返回、离线时不触发远端请求。
   - 既有的可见性采集与本地触达标记（`data-history-local`、`data-history-chat`、`data-history-message`、`data-message-id`）、滚动位置锚点恢复（`restoreDesktopReadingAnchor`）、在线与本地按 ID 去重、以及撤权/清理/换号/离线无缓存时的 `offline-history-status` / `savedMiss` 提示均保持有效。
   - 本机缓存协议（`desktop-http` / `im-chat-http` / Rust 宿主）与普通 Web 浏览器路径不引入破坏性变更。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| 代码与前端体验审查 | 1. 是否彻底移除异构缓存页并统一在聊天页内以同款气泡消费本机缓存，消除切换时的头尾/气泡/文案跳变？2. 是否完整保留 `feat-867` 的离线冷启动、话题入口、去重、阅读锚点、权限隔离与在线无缓存回归？ | `change-code-review` + `frontend-experience-review` | 独立审查者核对最终 diff、新增/既有 Vitest 回归测试与前端构建结果。 |

## 修复

- **移除异构缓存页并统一聊天页壳子**：
  - 删除 [desktop-history-view.tsx](../../../../../src/IM/frontend/src/features/chat/desktop-history-view.tsx) 中的 `DesktopPendingHistory`。
  - 扩展 [pending-conversation-pane.tsx](../../../../../src/IM/frontend/src/features/chat/components/pending-conversation-pane.tsx) 对齐 `MessagePane` 的 `.chat-pane-main` / `.chat-pane-messages-stage` / 头像与成员数顶栏 / 底部输入框占位，并支持 `AvatarIdentities`、`fallbackTitle` 与可选 `threadPane` 话题栏。
  - 在 [chat-workspace-page.tsx](../../../../../src/IM/frontend/src/features/chat/chat-workspace-page.tsx) 中合并未就绪分支，统一通过 `PendingConversationPane` 渲染；按 `showSavedHistory = Boolean(savedChat && !explicitLocator && !waitingCachedAnchor)` 控制主缓存与 pending 话题栏展示，避免定点消息跳转与内存已缓存会话的锚点复核闪出无关缓存，同时在冷启动慢网点开已读话题时保留主区缓存且仅在离线时显示 `savedMiss`。
- **统一本机缓存消息气泡样式**：
  - 改造 [desktop-history-view.tsx](../../../../../src/IM/frontend/src/features/chat/desktop-history-view.tsx) 中的 `DesktopHistoryRows`，移除「这台电脑已读过的部分文字」提示行与裸 `<article>` 卡片；根据 `participants` 与当前用户匹配发送人身份和头像，按标准 `.chat-bubble`（`.chat-bubble--user` / `.chat-bubble--agent`、头像、群聊发言人名、底部时间戳）渲染，并在 [message-pane.tsx](../../../../../src/IM/frontend/src/features/chat/components/message-pane.tsx)、[thread-column.tsx](../../../../../src/IM/frontend/src/features/chat/components/thread-column.tsx) 与 [global.css](../../../../../src/IM/frontend/src/styles/global.css) 同步透传参与者上下文与纵向 flex 布局。
- **相关提交**：
  - `0cefc749e`: `fix(im): render desktop read-history cache inside unified chat pane and bubbles (bugfix-895)`
  - `5a37390ed`: `fix(im): gate pending cached thread pane on offline/locator state and preserve cold-start topic reads (bugfix-895)`

## 验证

- **红测复现 → 绿测通过**：
  - 修复前在 [desktop-read-history.test.tsx](../../../../../src/IM/frontend/src/features/chat/desktop-read-history.test.tsx) 新增群聊在线切换命中缓存回归用例，稳定复现 `.chat-pane-member-count` 与 `.chat-pane-pending-composer` 缺失（失败于 `DesktopPendingHistory` 异构页）。
  - 修复后补充单聊气泡规则、带 `?message_id=...&thread=...` 定点跳转不闪现缓存与 `savedMiss`、以及冷启动慢网打开已读话题保留主区缓存等回归用例。
- **测试与构建结果（`5a37390ed`）**：
  - `npx vitest run src/features/chat/desktop-read-history.test.tsx src/features/chat/chat-offline-cache.test.tsx src/features/chat/chat-background-recovery.test.tsx`：3 个文件 19/19 通过（其中 `desktop-read-history.test.tsx` 9/9 通过）。
  - `npx vitest run src/features/chat/components/message-pane.test.tsx src/features/chat/components/thread-column.test.tsx src/features/chat/chat-workspace.integration.test.tsx`（`0cefc749e` 全量前置验证）：217/217 通过；全量 `npm test` 169/170 文件通过，唯一并发超时项 `chat-workspace.integration.test.tsx` 单独复跑 87/87 通过。
  - `npm run build`（`tsc -b && vite build`）与 `npm run check:interactive-assets` 通过。
  - `./scripts/docs-check`、归档校验与多端门禁通过。
- **独立审查**：详见 [review.md](review.md)。局限：未在真机 Desktop 窗口录屏验证视觉过渡，以静态 DOM/CSS 核对与 Vitest 自动化回归为据。
