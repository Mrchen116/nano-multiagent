# feat-849-thread-unread-navigation: Review

## 范围与版本

- 本次问题与需求/设计位置：
  - 需求：[spec.md](spec.md)（轻量版聊天内逐话题未读提示与定位，覆盖群聊与 1:1 私聊，Web/Desktop 共享实现 + iOS 原生同步；不含跨会话全局 Threads 汇总页，两个已有 Web Thread Bug 已独立分流）
  - 设计与契约增量：[design.md](design.md)、[specs/im/conversations-messages.md](specs/im/conversations-messages.md)、[specs/im/web-chat-ux.md](specs/im/web-chat-ux.md)、[specs/im/ios-client.md](specs/im/ios-client.md)
- 实际 `executed_base` / `validated_at`：`8a39fc5b1`（`origin/develop`） / `f972bbeb9f33e976fec049890f267eac43c35a92`（G1 增量复审与 G2 实时验收基线）
- 最终 `effective_base` / `effective_through` 与保留依据：`8a39fc5b1` / `966f33ac552ee6d7a2ffc7ab845d59cf91cd45c0`（在 `f972bbeb9` 之后仅追加 1 个 4 行 CSS 排布微调提交 `966f33ac5` 以关闭 G2 WARNING #1，已在实时 390px 移动端复拍确认静音图标距标题右侧 6px 对齐，不触及任何后端/JS/Swift 逻辑，因此 G1 与 G2 结论完整保留）

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| G1：IM 后端逐话题未读模型、回执隔离、迁移与 `listAgentFollowedThreads` 隔离、共享契约、Web/iOS 代码与 3 份 delta-spec 校对 | `change-code-review`（独立只读子代理 `818a7c9a-50da-40a5-9bbf-253d320d1e9e`，Round 1 `full` -> Round 2 `closure`/`patch`） | **Approved**（`0 CRITICAL / 0 WARNING`，3 份 delta-spec 全部 `aligned`） | 审查全量 diff `8a39fc5b1..6a0dc19f1` 及修复增量 `6a0dc19f1..f972bbeb9`；后端 `thread-unread-navigation.test.ts` + `threads.test.ts`（9/9）、`product-contracts` 共享黄金向量（2/2）、Web Vitest（84/84，含新增缓存会话切换回归单测）、iOS `xcodebuild test`（`ConventionsParityTests` 8 + `ChatRepositoryTests` 47 + `ChatStateTests` 14 = 69/69）、`check:client-contracts`、`docs-check`、`check_platform_parity.py` 全部通过。**显式边界**：iOS 端验证覆盖 Swift 代码审查、GRDB `v10` 持久化往返、共享向量与模拟器单测编译执行，未进行 iOS 模拟器真机视觉走查。 |
| G2：Web 桌面（1280×800）与窄屏移动（390×844）中英文界面体验与端到端旅程验收 | `frontend-experience-review` + `product-journey-review`（独立只读子代理 `0ce8ae78-5dab-4b2b-8cf0-5950d1edcde2`，共享隔离 `--profile daily` 栈实测） | **Approved**（`0 CRITICAL / 1 WARNING / 1 NIT`，WARNING 已于 `966f33ac5` 关闭并复拍验证） | 在隔离栈 `http://127.0.0.1:52750` 上实测中英文桌面/移动 10 项核心旅程：常规侧栏分段徽标（仅主 `4`、仅话题 `话题 1`/`1 thread`、双段 `3 · 话题 2`/`3 · 2 threads`、静音低打扰 `2 · 话题 1` 与全局角标排除静音）、390px 零横向溢出与零折行、`↑`/`↓` 跳转胶囊、`✕` 收起与切会话/未读数变更恢复、跨页历史补拉+紫色高亮（不强开话题列）、进入视口自动隐藏、根消息未读高亮与未关注普通态对照、打开话题即时清零、私聊主时间线已读保留话题未读、实时新回复同步及 500 失败重试恢复；零 JS 页面错误。**显式边界**：置顶 `PersonalAgentEntry` 在实时栈中以 0 未读态完成渲染核验，其未读/静音变体复用同一 `ConversationUnreadBadge` 并由 Vitest 单测覆盖。 |

## Findings 与关闭

| ID | 位置 | 触发条件与影响 | 严重度 / 证据状态 | Resolution | 独立关闭依据与版本 |
|---|---|---|---|---|---|
| G1-C1 | `src/IM/frontend/src/features/chat/chat-workspace-page.tsx:902-914` | 从带未读话题的会话切走再切回（React Query 已有缓存 `messagesQuery.data`）时，靠后声明的 `[conversationId]` 重置 effect 覆盖前面 seeding effect 写入的 `unreadThreads`，导致跳转胶囊消失 | `CRITICAL` / `CONFIRMED` | 将 `setUnreadThreads([])` 及中断/定时器清理移入位于 seeding effect 之前的首个 `[conversationId, queryClient]` 重置 effect 并补充卸载清理；新增集成回归单测 | G1 Round 2（`f972bbeb9`）**closed**；`chat-workspace.integration.test.tsx` 新增回归单测 PASS，实时栈切换验证通过 |
| G1-C2 | `src/IM/ios/NanoIM/Features/Chat/ConversationView.swift:629-671` | iOS 点击跳转胶囊直接调用 `proxy.scrollTo`，未切换 `ChatScrollCoordinator` 策略，触发 `correctLayout()` 回弹到底部或旧锚点 | `CRITICAL` / `CONFIRMED` | 改由 `scrollState.beginLocation(rootID)` / `scrollState.endLocation(rootID, revision:found:)` 驱动跨页与定位，并在 `resolvingLocation == true` 时直接分页；补充 `ChatScrollCoordinator` 单测 | G1 Round 2（`f972bbeb9`）**closed**；`ConventionsParityTests` 8/8 PASS |
| G1-C3 | `src/IM/ios/NanoIM/Features/Chat/ConversationView.swift:656` | 跨页补拉错误检查读取 `.timeline(conversationID)` 而非 `loadChat(..., older: true)` 写入的 `.earlier(conversationID)`，导致断网无法进入可重试失败态 | `CRITICAL` / `CONFIRMED` | 改查 `readFailures[.earlier(conversationID)]`，并在分页循环前等待并发 `loadingHistory` 避免误判超限 | G1 Round 2（`f972bbeb9`）**closed** |
| G1-W1 | `src/IM/ios/NanoIM/Features/Chat/ConversationView.swift:172-181` | 跨端已读后 `jumpStatus` 可能残留旧目标失败/超限态；窄屏 `.below` 胶囊未为右下角 `LatestMessagesButton` 留白 | `WARNING` / `CONFIRMED` | 监听 `conversationUnreadThreads` 清理失效 `jumpStatus`，并在 `scrollState.showLatest` 时为 `.bottomLeading` 胶囊增加 `72pt` 右侧避让 | G1 Round 2（`f972bbeb9`）**closed** |
| G1-W2 | `src/IM/ios/NanoIM/Features/Chat/ChatStore.swift:1249-1251` | 用户翻看第 2 页历史时，旧页根消息收到实时话题回复未能局部刷新其 `TopicEntryButton` | `WARNING` / `CONFIRMED` | 新增 `refreshThreadRoot(_:rootID:)` 拉取消息详情并回写 `timelines[conversationID]`；补充回归单测 | G1 Round 2（`f972bbeb9`）**closed**；`ConventionsParityTests` 8/8 PASS |
| G1-N1 | `packages/product-contracts/src/client-parity.ts:142` | `selectUnreadThreadJumpTarget` 中存在未使用局部变量 `firstVisibleIdx` | `NIT` / `CONFIRMED` | 删除未使用变量 | G1 Round 2（`f972bbeb9`）**closed** |
| G2-W1 | `src/IM/frontend/src/styles/global.css:1452-1472` | 静音会话行 `.chat-sidebar-row-title-line` 使用 `justify-content: space-between`，导致 `BellOff` 图标悬浮于标题与时间中点而非紧邻标题右侧 | `WARNING` / `CONFIRMED` | 改为 `justify-content: flex-start; gap: 0.375rem;`，为 `.chat-sidebar-row-title` 增加 `min-width: 0`，为 `.chat-sidebar-row-time` 增加 `margin-left: auto` | `966f33ac5` **closed**；390px 实时栈复拍测得 `title.right=131.59, icon.left=137.59`（精确 6px 间距）且时间戳贴右 |
| G2-N1 | `src/IM/frontend/src/features/chat/components/thread-unread-jump-pill.tsx` | 网络失败重试态胶囊与正常跳转胶囊复用相同主强调紫底色 | `NIT` / `CONFIRMED` | 已具备清晰错误文案、`role="alert"`、独立重试按钮与关闭按钮，功能与可读性无碍，留作后续视觉微调项 | 非阻塞保留 |

无存活 `CRITICAL` 或 `WARNING` findings。

## 流程收口

- 重要目标和关键设计覆盖：群聊与 1:1 私聊（含 PA / Agent / 真人直聊）统一逐话题未读模型、逐人 `message_receipts` 按 `thread_root_id` 隔离、`publishAgent` 事件根标识、群取消关注清未读与私聊 422 拒绝、撤回回滚、`direct-thread-unread-v1` 幂等回填、`listAgentFollowedThreads` 严格限群聊、iOS `ChatRepository` v10 持久化、共享黄金向量与 Web/Desktop/iOS 轻量定位三件套均完整闭合。
- 开放问题 / pending / inconclusive：无阻塞项；已知非阻塞验证边界为 iOS 未执行模拟器/真机界面画面走查（已由 G1 Swift 代码审查、Xcode 编译及 69/69 单测/共享向量/GRDB v10 持久化往返覆盖），以及实时栈中 `PersonalAgentEntry` 未读态由共享 `ConversationUnreadBadge` 与 Vitest 单测覆盖。
- 最终 delta 校对（适用时）：3 份 delta-spec（`conversations-messages.md`、`web-chat-ux.md`、`ios-client.md`）均经 G1 校对为 `aligned`，已归并至 `docs/specs/im/` 并同步更新 `docs/specs/im/spec.md` 索引与 Requirement 计数。
- 版本变化后保留 / 补验的判断与依据：`6a0dc19f1 -> f972bbeb9` 经 G1 增量复审全部关闭并通过全套单测；`f972bbeb9 -> 966f33ac5` 仅修改 4 行 CSS 排布并完成前端构建与 390px 实时复拍，保留 G1/G2 全部通过结论。
- 测试资源回收结果 / 例外保留项、owner 与回收触发：已执行 `./scripts/e2e-down.sh --wt /Users/czj/Repos/nano-multiagent/.worktrees/feat-849-thread-unread-navigation` 确认 `STOPPED`（IM/Gateway 进程与端口全部释放），并清理临时种子文件与运行副产物；所有 E2E 截图仅保存于对话 scratch 目录，未提交至仓库。开发 worktree 按 `AGENTS.md` 规则在 PR 提交后保留，待 PR 合入 `develop` 后由执行合并或接手后续工作的 Agent 清理。
- 交付范围与剩余事项：提交至分支 `unit/feat-849-thread-unread-navigation` 并向 `develop` 发起 PR（不自动合入）；两个独立的已有 Web Thread Bug 已按用户要求分派至独立 Codex 线程处理，不在本 PR 范围内。
