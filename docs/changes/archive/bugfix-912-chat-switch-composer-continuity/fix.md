# bugfix-912: 切换会话与离线浏览时保持统一聊天页与真实输入框连续性

## Relations

- Related: `bugfix-895-desktop-history-unified-pane`
- Related: `bugfix-775-chat-switch-reading`
- Related: `feat-867-desktop-read-history`

## 原始报告

> desktop上切换会话，为啥 [Image: image.png; ref=image_37fbf8be-aacd-4176-91e5-27ede5d4d632] 短暂出现这个
>
> 附图：`/Users/czj/.t3/userdata/attachments/317f3c01-6b21-4823-b81f-b178fc3b2436-df8e74f6-2af2-4c96-b9ba-1f95b7f26323.png`（Crewden Desktop 切换至 `Personal Agent · wechat` 时，顶栏标题与中间本地缓存气泡均已显示，但底部输入区是一整块只有上边框的纯白空白区域，随后接口返回后输入框再闪出）

用户澄清确认：

> Q（用户）：你觉得用户角度应该怎么体验
> A（Agent 曾误提离线禁用输入）
> 用户纠偏原话：放屁，离线影响继续输入吗？？？为啥影响，正常IM离线也能继续输入啊
> A（修正后的统一目标体验）：只要不是明确只读的会话（`can_write === false`），无论在线切换过渡期还是离线浏览缓存，输入框都应持续存在且可正常输入（保留草稿、支持触发乐观发送并走既有失败重试态），不再出现纯白 `.chat-pane-pending-composer` 占位块；后台权限复核与消息同步静默进行，仅在服务端明确返回只读/撤权时切至只读提示或收起会话。
> 用户答复：改

## 现象 / 复现

- **环境**：Crewden Desktop / Web IM，切换到已知可写会话（本轮首次打开、切回带阅读锚点 `readingPositions` 的会话，或离线查看本地缓存会话）。
- **实际**：
  1. 在 `GET /im/v1/conversations/{id}` 尚未返回（或带阅读锚点触发 `waitingForFreshAnchor`）期间，`activeConversation` 为 `null`，[`chat-workspace-page.tsx`](../../../../../src/IM/frontend/src/features/chat/chat-workspace-page.tsx) 卸载或未挂载 `<MessagePane>`，转而渲染 `<PendingConversationPane>`。
  2. `<PendingConversationPane>` 在底部渲染空的 `<div aria-hidden="true" className="chat-pane-composer chat-pane-pending-composer" />`（仅含上边框、白底与 `min-height: 7.9rem`）。
  3. 在 Desktop 命中本机已读缓存（`bugfix-895`）时，上方标题和消息气泡已立刻绘制，而底部却是纯白空白区；几百毫秒后接口返回切换回 `<MessagePane>` 时，输入区突然出现，造成明显闪烁；离线查看缓存会话时，该纯白占位块会一直停留，用户无法继续输入或编辑草稿。
- **期望**：
  - 对于列表缓存或桌面已读缓存中已知的非只读会话（`can_write !== false`），在线切换过渡期与离线浏览期间均停留在统一的 `<MessagePane>`，真实 `<ChatComposer>` 持续可用（立刻展示并编辑该会话草稿、切换中不失焦不打断输入、离线亦可继续输入与触发乐观发送），彻底消除底部纯白占位块。
  - 已知只读/观察/已解散会话（`can_write === false`）保持不显示输入框；后台复核若明确返回无权（403/404）或变为只读，立即按既有契约关闭会话或切为只读提示。

## 根因

1. **直接原因**：
   - [`chat-workspace-page.tsx`](../../../../../src/IM/frontend/src/features/chat/chat-workspace-page.tsx) 将“服务端已复核且锚点已就绪的会话状态 (`activeConversation`)”与“界面渲染使用的会话元数据”耦合为同一门控：只要 `conversationDetailQuery.data` 未到或 `waitingForFreshAnchor` 为真，就退回渲染 `<PendingConversationPane>`。
   - [`pending-conversation-pane.tsx`](../../../../../src/IM/frontend/src/features/chat/components/pending-conversation-pane.tsx) 仅绘制空 `<div className="chat-pane-composer chat-pane-pending-composer" />` 占位块，不含真实 `<ChatComposer>`，也不挂载乐观发送气泡流。
   - 离线浏览缓存会话时 `conversationDetailQuery` 被门控关闭，`activeConversation` 恒为 `null`，同样长期停在 `<PendingConversationPane>` 的空白占位态。
2. **引入历史与原设计意图**：
   - `PendingConversationPane` 及 `.chat-pane-pending-composer` 由 `bugfix-775-chat-switch-reading`（commit `6e20c753d`）引入，原本旨在等待访问复核期间保持已选会话头尾占位、避免页面跳动。
   - `bugfix-895-desktop-history-unified-pane`（commit `0cefc749e`、`5a37390ed`）将桌面端本机已读历史统一放进 `PendingConversationPane` 并以真实 `.chat-bubble` 渲染后，上方内容已与正常聊天无异，使底部空白 `.chat-pane-pending-composer` 在每次在线切换与离线浏览时显得尤为割裂。
3. **修复必须保住的不变量（来自 `bugfix-775`、`feat-867`、`bugfix-895` 与 `docs/specs/im/web-chat-ux.md`）**：
   - **权限与隔离**：收到 403/404 或 `conversation.membership_changed` 门控中（`!membershipReady`）不得继续展示受限会话或输入框；`can_write === false`（观察者/只读/已解散/私有受限）不显示输入框。
   - **离线零远端请求**：`offline_cached` 状态下挂载 `<MessagePane>` 与 `<ThreadColumn>` 时，不得新增任何远端 HTTP 请求（包括 `AgentLifecycleChatNotice`、`ThreadColumn` 查询、`markConversationRead`、`slashCandidatesQuery` 等）。
   - **阅读锚点与定点跳转**：切回带 `readingPositions` 的会话仍等待详情确认最新末条时间再决定恢复锚点或滚到底部；带 `?message_id=...` 显式定位跳转时不误闪无关本地缓存或触发 `/read`。
   - **草稿与乐观发送**：切换中在真实输入框输入文字/保留草稿，待 `conversationDetailQuery` 返回升级为正式 `activeConversation` 时不卸载重挂、不丢失焦点与草稿；离线或历史未就绪时触发乐观发送，已有本地缓存消息或离线状态不被清空，失败气泡保留重试/删除能力。
   - **桌面已读缓存与话题**：断网冷启动查看已读正文及根消息已淘汰的已读话题、慢网冷启动打开已读话题、去重与 `data-history-*` / `data-message-id` 锚点属性均保持有效。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| 代码与前端体验审查 | 1. 在线切换与离线浏览已知可写会话时，是否彻底消除 `.chat-pane-pending-composer` 空白闪现并保持真实 `ChatComposer` 跨加载连续不卸载、草稿/焦点/输入与乐观发送正常？2. 离线零远端请求、403/404 撤权、成员变更门控、只读会话、`readingPositions` 锚点恢复与 `bugfix-895` 桌面缓存/话题回归是否全部守住？ | `change-code-review` + `frontend-experience-review` | 独立审查者核对最终 diff、红转绿回归测试、相关 Vitest 套件与前端构建检查。 |

## 修复

- **统一聊天页与真实输入框连续性（移除纯白占位块）**：
  - 在 [`chat-workspace-page.tsx`](../../../../../src/IM/frontend/src/features/chat/chat-workspace-page.tsx) 中将界面渲染使用的 `displayConversation` 与服务端已复核状态 `activeConversation` 解耦：只要 `canPreviewConversation`（`membershipReady && !accessDenied && deniedConversation.current !== conversationId`）成立，即依次回退使用 `activeConversation ?? pendingConversation ?? provisionalSavedConversation`，始终以稳定的 `key={`messages:${displayConversation.id}`}` 挂载统一的 `<MessagePane>`，使真实 `<ChatComposer>` 在在线切换与离线浏览中保持连续、不卸载不失焦；同时将 `lifecycleNotice`、`onJoin`、`historyProcess`、`onReadMessage`、`onPreferenceChange`、`onFork`、`onRename`、`onOpenConfig`、`supportsConversationTasks` 与 `ThreadColumn` 远端查询（`remoteEnabled`）严格门控在 `activeConversation` / `isOnlineAuth` 下，守住离线零远端请求与撤权隔离。
  - 在 [`message-pane.tsx`](../../../../../src/IM/frontend/src/features/chat/components/message-pane.tsx) 中：
    - 保留 `initialHistoryStatus` 与 `savedTopicLinks` 在离线/历史未就绪时发送乐观消息（`messages.length === 0 && tailOptimistic.length > 0`）场景下不消失；
    - 在无在线消息时保护 `returnPosition.current` 不被提前清空，并在用户主动发送（`forceScrollToBottomRef.current`）时跳过旧桌面阅读锚点恢复以便滚至新乐观气泡；
    - 仅在 `directAvatarId()` 非空时渲染单聊顶栏头像，避免仅本地缓存会话出现 `"?"` 头像；仅在 `onJoin` 可用时渲染公开群加入按钮，避免离线/过渡态按钮点击后永久置灰。
  - 在 [`thread-column.tsx`](../../../../../src/IM/frontend/src/features/chat/components/thread-column.tsx) 中新增 `remoteEnabled`、`allowSavedHistory`、`isOffline` 控制离线与未就绪时的远端门控与本地缓存回退；将话题栏 `<ChatComposer>` 可见性与桌面自动聚焦统一至 `composerVisible = Boolean(canWrite && !denied)`，消除 `remoteEnabled: false -> true` 时的重挂闪烁；复用 `renderOptimisticRow` 使离线话题回复同步支持引用与自动滚底。
  - 在 [`pending-conversation-pane.tsx`](../../../../../src/IM/frontend/src/features/chat/components/pending-conversation-pane.tsx) 与 [`global.css`](../../../../../src/IM/frontend/src/styles/global.css) 中彻底删除 `.chat-pane-pending-composer` 纯白占位块与无用 props，仅保留极少数无任何元数据路由的极简加载壳。
- **相关提交**：
  - `2331eb9fd`: `docs(bugfix-912): record root cause and scope for continuous chat composer across switches and offline`
  - `5b1886e17`: `fix(im): keep unified MessagePane and interactive composer across chat switches and offline reads (bugfix-912)`
  - `bea61ae20`: `fix(im): close review findings for thread composer continuity, saved-only metadata, and offline Join gating (bugfix-912)`

## 验证

- **红测复现 → 绿测通过**：
  - 修复前在 [`desktop-read-history.test.tsx`](../../../../../src/IM/frontend/src/features/chat/desktop-read-history.test.tsx) 与 [`chat-offline-cache.test.tsx`](../../../../../src/IM/frontend/src/features/chat/chat-offline-cache.test.tsx) 新增并更新 5 项回归断言，均稳定失败于仅存在 `<div class="chat-pane-composer chat-pane-pending-composer" />` 而缺少真实 `textbox` 输入框。
  - 修复并关闭独立审查 Round 1 发现的 F1–F5 后，补充覆盖话题栏 `remoteEnabled: false -> true` 连续性、仅桌面缓存会话保留发言人与无 `"?"` 头像、离线公开群不渲染失效 Join 按钮、列表缓存 `can_write: true` 被服务端降级为只读时立即撤下输入框等回归用例。
- **自动化测试与构建（`bea61ae20`）**：
  - `npx vitest run src/features/chat/components/thread-column.test.tsx src/features/chat/desktop-read-history.test.tsx src/features/chat/chat-offline-cache.test.tsx src/features/chat/chat-background-recovery.test.tsx`：4 个文件 34/34 通过（其中 `desktop-read-history.test.tsx` 13/13、`thread-column.test.tsx` 11/11）。
  - 扩展回归套件（`thread-chat-parity.test.tsx` 4/4、`message-pane-composer-draft.test.tsx` 20/20、`message-pane.test.tsx` 119/119、`optimistic-send-recovery.test.tsx` 3/3、`chat-workspace.integration.test.tsx` 单独复跑 87/87）：共 9 个文件 267/267 全部通过。
  - `npm run build`（`tsc -b && vite build`）与 `npm run check:interactive-assets` 通过。
- **真实浏览器渲染与视觉核验（`bea61ae20`）**：
  - 使用 Playwright 在真实无头 Chromium 中加载构建后的 `dist/` 产物并模拟 Desktop 引导上下文与本地已读历史桥接：
    - 在线切换至 `Personal Agent · wechat` 且详情/消息接口保持挂起时，真实输入框立即可见、可聚焦输入（`hasPendingComposer: false`，`rect: {top: 743, height: 40, width: 769}`），接口返回后保持同一 DOM 节点（`sameNode: true`）、焦点与草稿完整且 0px 跳变；
    - 离线冷启动（`offline_cached`）下无任何远端 IM 请求（`remoteCallsWhileOffline: []`），顶栏无 `"?"` 头像，气泡保留发言人名，真实输入框可直接输入草稿。
- **独立审查**：详见 [review.md](review.md)（Round 1 `Changes Requested` → 修复 F1–F5 并补充真实视觉证据 → Round 2 `Approved`）。
