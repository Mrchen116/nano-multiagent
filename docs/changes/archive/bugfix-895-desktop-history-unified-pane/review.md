# bugfix-895-desktop-history-unified-pane: Review

## 范围与版本

- 本次问题与需求/设计位置：[fix.md](fix.md)（关联 `feat-867-desktop-read-history`，依据 `docs/specs/im/desktop-client.md` 与 `docs/specs/im/web-chat-ux.md`）
- 实际 `executed_base` / `validated_at`：`4d4c2f87d4e7ad1c6bab50c7bc50734e52daacc3` (`origin/develop`) / Round 1 `0cefc749e5f60da4d17611c270618a49f4406767` → Round 2 复验 `5a37390ed16eb77a16b9d9b1015864ed22a68fe8`
- 最终 `effective_base` / `effective_through` 与保留依据：`4d4c2f87d4e7ad1c6bab50c7bc50734e52daacc3` / 归档收尾提交（仅含 `fix.md` 回填、`review.md` 与 `docs/changes/archive/` 归档移动，无代码变更，沿用 `5a37390ed` 审查结论）

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 1. 移除 `DesktopPendingHistory` 异构页，统一在聊天页内用标准气泡消费本机缓存，消除切换时的头尾/气泡/文案跳变 | `change-code-review` + `frontend-experience-review`（独立 `research` subagent `432bf2cf`，Round 1 full + Round 2 closure/patch） | `pass`（代码与 DOM/CSS 逻辑）；真机视觉 `inconclusive` | 确认 `DesktopPendingHistory` 与「这台电脑已读过的部分文字」提示行已移除；`PendingConversationPane` 复用 `MessagePane` 头尾与 `AvatarIdentities`；`DesktopHistoryRows` 使用 `.chat-bubble` 与纵向 flex 布局；Round 2 复核关闭 Finding 1。限制：未在真机 Desktop 窗口截屏/录屏。 |
| 2. 完整保留 `feat-867` 离线冷启动、已读话题、去重、阅读锚点、权限隔离与在线无缓存回归 | `change-code-review`（独立 `research` subagent `432bf2cf`，Round 1 full + Round 2 closure/patch） | `pass` | `desktop-read-history.test.tsx` 9/9、`chat-offline-cache.test.tsx` 5/5、`chat-background-recovery.test.tsx` 5/5、`message-pane.test.tsx` 119/119、`thread-column.test.tsx` 11/11、`chat-workspace.integration.test.tsx` 87/87 与 `npm run build` / `check:interactive-assets` 均通过；确认离线无远端请求、保留 `data-history-*` 与 `data-message-id` 锚点属性。 |

## Findings 与关闭

- **F1（medium / CONFIRMED → closed）**：`src/IM/frontend/src/features/chat/chat-workspace-page.tsx:2256,2264-2286`
  - **触发条件与影响**：Round 1 中，`PendingConversationPane` 的 `threadPane` 未受 `!explicitLocator` / 锚点门控约束且无条件传 `savedMiss` 作为 `empty`，导致在线定点跳转话题消息（`?message_id=...&thread=...`）时闪现「联网后可读取更多历史。」；同时 `showSavedMain` 直接依赖 `!waitingForFreshAnchor`，在冷启动慢网尚未取回 `cachedConversation` 时点击 `DesktopTopicLinks` 会触发 `waitingForFreshAnchor` 进而短暂清空主区已显示的本机缓存消息。
  - **Resolution**：在 `5a37390ed` 中引入 `waitingCachedAnchor = Boolean(cachedConversation && waitingForFreshAnchor)` 与 `showSavedHistory = Boolean(savedChat && !explicitLocator && !waitingCachedAnchor)` 统一门控主区与 `threadPane`，并将 `threadPane` 的 `empty` 改为仅离线时显示的 `offlineMissing`；同时在 `pending-conversation-pane.tsx` 提取模块级 `EMPTY_ACTORS` 避免空数组重复注册。
  - **独立关闭依据与版本**：独立审查者 `432bf2cf` 复核 `0cefc749e..5a37390ed` 补丁及新增两条回归测试（`desktop-read-history.test.tsx` 9/9 通过、`npm run build` 通过），确认 `closed`，剩余存活 findings 为空。

## 流程收口

- 重要目标和关键设计覆盖：已覆盖消除异构缓存页、统一聊天页头尾与气泡样式、保留 `feat-867` 全部离线/话题/锚点/权限不变量。
- 开放问题 / pending / inconclusive：无开放缺陷；真机 Desktop 窗口视觉过渡标记为 `inconclusive`（仅以静态 DOM/CSS 与自动化测试验证，交用户在真实桌面客户端实测体验）。
- 最终 delta 校对（适用时）：no spec delta（不改变 `docs/specs/im/desktop-client.md` 与 `docs/specs/im/web-chat-ux.md` 既有长期契约）。
- 版本变化后保留 / 补验的判断与依据：`5a37390ed` 后仅执行文档回填与归档移动，代码树未变，沿用 Round 2 审查结论。
- 测试资源回收结果 / 例外保留项、owner 与回收触发（适用时）：本轮未启动额外常驻服务或 e2e 栈；开发 worktree `.worktrees/bugfix-895-desktop-history-unified-pane` 按 PR 合入后清理规则保留至 PR 合入后移除。
- 交付范围与剩余事项：推送 `unit/bugfix-895-desktop-history-unified-pane` 并创建指向 `develop` 的 PR，等待远端 CI 检查与人工合并。
