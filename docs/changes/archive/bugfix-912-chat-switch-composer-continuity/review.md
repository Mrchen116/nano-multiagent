# bugfix-912-chat-switch-composer-continuity: Review

## 范围与版本

- 本次问题与需求/设计位置：[fix.md](fix.md)（关联 `bugfix-895-desktop-history-unified-pane`、`bugfix-775-chat-switch-reading`、`feat-867-desktop-read-history`，依据 `docs/specs/im/web-chat-ux.md` 与 `docs/specs/im/desktop-client.md`）
- 实际 `executed_base` / `validated_at`：`266c2f1e45938c9aa249788d5e20529f2659127a` (`origin/develop`) / Round 1 `5b1886e17ce896829e29b8dcd52eb0cfb143b499` → Round 2 复验 `bea61ae20585a3eda81f940de0675e1153a8fa70`
- 最终 `effective_base` / `effective_through` 与保留依据：`266c2f1e45938c9aa249788d5e20529f2659127a` / 归档收尾提交（仅含 `fix.md` 回填、`review.md` 与 `docs/changes/archive/` 归档移动，无产品代码变更，沿用 `bea61ae20` 审查结论）
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 1. 在线切换与离线浏览已知可写会话时，彻底消除 `.chat-pane-pending-composer` 空白闪现并保持真实 `ChatComposer` 跨加载连续不卸载、草稿/焦点/输入与乐观发送正常 | `change-code-review` + `frontend-experience-review`（独立 `research` subagent `77e2c183`，Round 1 full + Round 2 closure/visual） | `pass` | `.chat-pane-pending-composer` 已从 `pending-conversation-pane.tsx` 与 `global.css` 移除；主聊天框与话题栏跨加载均保持同一 `<textarea>` DOM、焦点与草稿（`desktop-read-history.test.tsx` 13/13、`thread-column.test.tsx` 11/11、扩展 9 文件 267/267、`npm run build` 与 `check:interactive-assets` 均通过）；真实无头 Chromium 加载 `dist/` 产物截图核验在线挂起/收敛前后 `sameNode: true`、`focused: true`、`rect: {top:743,height:40,width:769}` 零跳变及离线输入正常。限制：视觉截屏使用无头 Chromium + 模拟 Desktop IPC 桥接加载同一 `dist/` 产物，未在真机原生 Tauri 窗口录屏。 |
| 2. 离线零远端请求、403/404 撤权、成员变更门控、只读会话、`readingPositions` 锚点恢复与 `bugfix-895`/`feat-867` 桌面缓存/话题回归全部守住 | `change-code-review`（独立 `research` subagent `77e2c183`，Round 1 full + Round 2 closure） | `pass` | `offline_cached` 零远端请求由 `chat-offline-cache.test.tsx` 5/5、`desktop-read-history.test.tsx` 与 Playwright 离线实测（`remoteCallsWhileOffline: []`）共同验证；`canPreviewConversation` 严格守住 `membershipReady` 与 `403/404` 撤权；`can_write: true -> false` 降级立即撤下输入框；Round 1 发现的 F1–F5 均于 `bea61ae20` 关闭并补齐回归测试。 |

## Findings 与关闭

- **F1（high / CONFIRMED → closed）**：`src/IM/frontend/src/features/chat/components/thread-column.tsx:436, 993-1023`
  - **触发条件与影响**：Round 1 中 `composerVisible = Boolean(canWrite && !denied && (data || !remoteEnabled))`，当慢网打开已读话题后 `conversationDetailQuery` 先返回导致 `remoteEnabled` 由 `false` 转为 `true` 而 `latest.data` 尚未返回时，话题栏 `<ChatComposer>` 会短暂卸载再重挂，打断输入与焦点。
  - **Resolution**：`bea61ae20` 将 `composerVisible` 改为 `Boolean(canWrite && !denied)` 并基于 `composerVisible` 执行桌面自动聚焦，同时在 `desktop-read-history.test.tsx` 补充 `remoteEnabled: false -> true` 连续性回归测试，在 `thread-column.test.tsx` 异步等待 Reply 按钮加载。
  - **独立关闭依据与版本**：独立审查者 `77e2c183` 复核 `5b1886e17..bea61ae20` 与测试结果（`desktop-read-history.test.tsx` 13/13、`thread-column.test.tsx` 11/11），确认 `closed`。
- **F2（medium / CONFIRMED → closed）**：`src/IM/frontend/src/features/chat/chat-workspace-page.tsx:599-620, 2189-2196`、`src/IM/frontend/src/features/chat/components/message-pane.tsx:1158`
  - **触发条件与影响**：仅存在桌面已读缓存、无侧栏列表元数据时，`provisionalSavedConversation` 硬编码 `type: "direct"` 与 `participants: []`，导致仅本地缓存群聊隐藏对端发言人名称，且顶栏渲染空 ID 的 `"?"` 圆形头像。
  - **Resolution**：`bea61ae20` 在 `chat-workspace-page.tsx` 按 `hasConversationMetadata` 对无列表元数据会话透传 `isGroup={undefined}` 与 `showSender={true}`；在 `message-pane.tsx` 仅于 `directAvatarId()` 非空时渲染 `headerAvatar`，并补充单测与离线截图核验。
  - **独立关闭依据与版本**：独立审查者 `77e2c183` 复核补丁、新增单测及 `3-offline-typing.png`，确认 `closed`。
- **F3（medium / CONFIRMED → closed）**：`src/IM/frontend/src/features/chat/components/message-pane.tsx:1205-1207`
  - **触发条件与影响**：离线或过渡态打开未加入的公开群时 `onJoin` 为 `undefined`，点击 Join 按钮后 `setJoining(true)` 但 `onJoin?.().finally(...)` 短路未执行，导致按钮永久置灰。
  - **Resolution**：`bea61ae20` 在 `message-pane.tsx` 将公开群 Join 按钮渲染门控于 `Boolean(onJoin)`，并补充离线公开群单测。
  - **独立关闭依据与版本**：独立审查者 `77e2c183` 复核补丁与单测，确认 `closed`。
- **F4（low / CONFIRMED → closed）**：`src/IM/frontend/src/features/chat/components/message-pane.tsx:900`、`src/IM/frontend/src/features/chat/components/thread-column.tsx:498, 958-979`
  - **触发条件与影响**：离线向上滚动本地缓存后发送乐观消息时，`MessagePane` 会先命中旧桌面阅读锚点弹回原位；`ThreadColumn` 在 `!data` 分支跳过滚底且遗漏 `quote` 渲染。
  - **Resolution**：`bea61ae20` 在 `message-pane.tsx` 用 `!forceScrollToBottomRef.current` 保护 `restoreDesktopReadingAnchor`，在 `thread-column.tsx` 补齐 `!data` 乐观发送滚底并复用 `renderOptimisticRow`（含 `quote`）。
  - **独立关闭依据与版本**：独立审查者 `77e2c183` 复核 `5b1886e17..bea61ae20`，确认 `closed`。
- **F5（low / CONFIRMED / Non-blocking → closed）**：`src/IM/frontend/src/features/chat/components/pending-conversation-pane.tsx:10-48`
  - **Resolution**：`bea61ae20` 清理无用 props，简化为 `{ children: ReactNode }`。
  - **独立关闭依据与版本**：独立审查者 `77e2c183` 复核 `bea61ae20`，确认 `closed`，剩余存活 findings 为空。

## 流程收口

- 重要目标和关键设计覆盖：已覆盖消除在线切换与离线浏览的底部纯白占位块、主聊天与话题输入框跨加载连续性、离线继续输入与乐观发送、以及全部权限/锚点/桌面缓存不变量。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对（适用时）：no spec delta（不改变 `docs/specs/im/web-chat-ux.md` 与 `docs/specs/im/desktop-client.md` 既有长期契约）。
- 版本变化后保留 / 补验的判断与依据：`bea61ae20` 后仅执行 `fix.md` 回填、`review.md` 记录与归档目录移动，代码树未变，沿用 Round 2 审查结论。
- 测试资源回收结果 / 例外保留项、owner 与回收触发（适用时）：本轮 Playwright 验证脚本在退出时自动关闭临时本地 HTTP 服务与无头浏览器，无残留进程；开发 worktree `.worktrees/bugfix-912-chat-switch-composer-continuity` 按 PR 合入后清理规则保留至 PR 合入后移除。
- 交付范围与剩余事项：推送 `unit/bugfix-912-chat-switch-composer-continuity` 并创建指向 `develop` 的 PR，等待远端 CI 检查与人工合并。
