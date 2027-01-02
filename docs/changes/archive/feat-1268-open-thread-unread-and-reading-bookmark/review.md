# feat-1268: Review

## 范围与版本

- 本次问题与需求/设计位置：[spec.md](spec.md)、[design.md](design.md)、[specs/im/web-chat-ux.md](specs/im/web-chat-ux.md)、[specs/im/ios-client.md](specs/im/ios-client.md)
- 实际 `executed_base` / `validated_at`：`e3c0bf186bffcc880b7c280e9ad203b7df1ba067` / `c2e2c90be10881143d70e65ea22999e8a2c6f072`（Round 1 `pre_fix_head`：`2aa90bcfcd8cf9ab56f4bc59abd22088cb9e7a66`）
- 最终 `effective_base` / `effective_through` 与保留依据：`5c9826a5b`（合入 `d7e56dae43` 与 `#1064` 后最新 `origin/develop`） / `12ae9638a`（含 800 行源码门禁等价拆分，后续仅合并 `origin/develop` 与登记 `docs/changes/ids/1268.md`）；经 `change-merge` 集成检查核对，上游增量 `e3c0bf186..5c9826a5b` 仅含 CI 合约登记/守护与全局 unit 编号注册机制，与本单 Web/Desktop/iOS 聊天未读和阅读书签运行链路零业务交集，全部已审结论与验证证据有效保留。
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| G1-1：右侧话题打开期间左主聊静默摘要、关后不再引导、方案 A 恢复未读、话题 B 共存、显式关闭补清底部已读、双流去抖与侧栏/主导航统一投影、跨会话已落袋缓存修补与热缓存重入锚定 | `change-code-review`（独立审查者 `0e800175`，Round 1 full + Round 2 closure/delta） | pass | 审查全量 diff `e3c0bf186..c2e2c90be`；独立复跑 7 个前端 Vitest 套件（148/148 全绿）与 `npm run build`；F3（`WeakMap` 时间戳门控解锁结构共享引用）与 F4（`open-thread-unread-projection.ts` 同步 `AppShell` 主导航角标）经 Round 2 复验关闭；未触碰非目标 `slot3Superseded` 与对外已读回执逻辑。 |
| G1-2：Web/Desktop 与 iOS 跨端统一「阅读书签」分隔线（聚焦贴底不插线、上翻/失焦单根书签不抢滚、本人全路径发送翻篇且不复活）及群聊同尾消息新增未读重报 | `change-code-review`（独立审查者 `0e800175`，Round 1 full + Round 2 closure/delta） | pass | Web `use-unread-anchor.ts`、`use-message-scroll.ts`、`use-thread-scroll.ts`、`use-bubble-actions.ts` 与 iOS `ChatUnreadAnchor.swift`、`ThreadReplyWindow.swift`、`ThreadView.swift`、`ConversationView.swift` 逐行核验；F1（`lastRetriedUnreadEpoch` 移至 `markRead` 成功后更新避免 `.task(id:)` 自取消）、F2（`ThreadIncomingReplyTracker` 门控水合与严格尾部切片防止 prepend 误插书签）与 F5（主聊交互卡发送清书签）经 Round 2 关闭；Xcode 模拟器 `ChatUnreadAnchorTests`（10/10）+ `ThreadReplyWindowTests`（3/3）共 13/13 通过（`/tmp/nano-ios-build-feat1268/Logs/Test/Test-NanoIM-2026.12.31_14-49-42-+0900.xcresult`）。局限：iOS 端按五端矩阵以源码 + 原生单测验证，未人工操作 iOS 真机 UI。 |
| G1-3：Web/Desktop 真实隔离栈分屏交互视觉克制感、状态收敛一致性与关键旅程体验 | `frontend-experience-review`（独立审查者 `0e800175`，Round 1 full + Round 2 closure/delta） | pass | 亲自逐帧审阅基于 `c2e2c90be` 在隔离活栈 `http://127.0.0.1:51161` 录制的 51.5s 关键旅程视频与全部 8 张高分原图（`~/.cache/nano-evidence/journeys/feat-1268-open-thread-unread-and-reading-bookmark/{feat-1268-journey.mp4,frames/01..08.png,verification-report.json}`）：底部收多行长回复跟底稳、无误插分隔线、左主聊静默且会话行零闪现；关栏滚主聊无跳转胶囊；上翻不抢滚、话题 B 共存且左导航角标（`1` → `2`）与会话行（`话题 1` → `话题 2`）完全同步；失焦空闲无角标且保留书签，点 `×` 关闭补清（`serverUnreadThreadsAfterClose: 0`）；本人发送后旧书签立即清除。局限：Desktop 壳层共享 `src/IM/frontend`，未单独拉起桌面原生壳层复测。 |
| G1-4：契约层 Delta-Spec 校对（`web-chat-ux.md` & `ios-client.md`） | `change-code-review`（独立审查者 `0e800175`，Round 2 `corrected-delta`） | pass | 两份 delta-spec 均与最终实现、测试及既有 canonical spec Requirement 标题严格对齐（`aligned`），无承诺超前或遗漏。 |

## Findings 与关闭

Round 1 发现的 5 项问题（3 CRITICAL / 1 WARNING / 1 INFO）均已在提交 `f0202b3aa` 与 `c2e2c90be` 修复并经独立审查者 Round 2 复验关闭，当前无存活 findings：

- **F1（CRITICAL，confirmed，已关闭）**：`src/IM/ios/NanoIM/Features/Chat/ThreadView.swift:870-878` 在 `await markRead` 前改写 `@State lastRetriedUnreadEpoch` 导致 `.task(id: threadWatermarkTrigger)` 自我取消在途 `POST /read`。修复（`f0202b3aa`）：将 `lastRetriedUnreadEpoch = retryEpoch` 移至 `await store.readStatus.markRead(...)` 成功返回且 `!Task.isCancelled` 之后更新。关闭依据：Round 2 代码复审 + `NanoIMTests` 13/13 通过（`c2e2c90be`）。
- **F2（CRITICAL，confirmed，已关闭）**：`src/IM/ios/NanoIM/Features/Chat/ThreadView.swift:964-988` 未按 `lastKnownTailReplyID` 切片，上翻 prepend 历史页或缓存未水合窗口会误插「以下为新消息」书签。修复（`f0202b3aa`）：抽出 `ThreadIncomingReplyTracker`（`ThreadReplyWindow.swift:119-153`）按 `serverHydrated` 门控并仅检测 `lastKnownTailReplyID` 之后的尾部增量，新增 `testThreadIncomingReplyTrackerIgnoresPreHydrationAndPrependedOlderPages`。关闭依据：Round 2 代码复审 + `ChatUnreadAnchorTests` 10/10 通过（`c2e2c90be`）。
- **F3（CRITICAL，confirmed，已关闭）**：`src/IM/frontend/src/features/chat/use-chat-history.ts:304` 对 `UNREAD_METADATA_PATCHED_PAGES` `WeakSet` 无条件早退，在 TanStack Query 结构共享复用对象引用时阻断重入锁存 `initialUnreadAnchor`。修复（`f0202b3aa`）：改为 `WeakMap<object, number>` 精确比对 `preservedUpdatedAt`（`isUnreadMetadataPatchedSnapshot`），并补充真实 `QueryClient` 结构共享回归测试。关闭依据：Round 2 代码复审 + `open-thread-unread-and-bookmark.test.tsx` 6/6 通过（`c2e2c90be`）。
- **F4（WARNING，confirmed，已关闭）**：`AppShell` 左侧主导航「聊天」总未读角标未同步正打开话题的投影，与相邻会话行同屏数字不一致。修复（`f0202b3aa` + `c2e2c90be`）：新增 `open-thread-unread-projection.ts` external store，由 `ChatWorkspacePage` 基于列表态活跃会话同源发布并同步至 `AppShell`。关闭依据：Round 2 实审 `03`（`1` 对 `话题 1`）、`04`（`2` 对 `话题 2`）、`07`（无角标）及 `verification-report.json` 通过（`c2e2c90be`）。
- **F5（INFO，confirmed，已关闭）**：主聊天交互卡提交 `handleInteractionSend` 未置 `forceScrollToBottomRef.current = true` 清除旧书签。修复（`f0202b3aa`）：在 `use-bubble-actions.ts` 与 `message-pane.tsx` 接入 `forceScrollToBottomRef`。关闭依据：Round 2 代码复审与前端回归测试全绿（`c2e2c90be`）。

## 流程收口

- 重要目标和关键设计覆盖：已完整覆盖 `spec.md` 全部 5 个用户场景 / 7 条验收 Scenario 与 `design.md` 全部 6 项关键决策及五端对齐矩阵。
- 开放问题 / pending / inconclusive：无。
- 最终 delta 校对（适用时）：`specs/im/web-chat-ux.md` 与 `specs/im/ios-client.md` 均获独立审查者 `aligned` 结论，已归并入 `docs/specs/im/web-chat-ux.md` 与 `docs/specs/im/ios-client.md`（均对齐 `feat-1268`）。
- 版本变化后保留 / 补验的判断与依据：`c2e2c90be` 之后依次完成 canonical spec 归并、`review.md` 与 unit 归档、800 行源码门禁等价拆分（`open-thread-unread-projection.ts` 与 `use-message-pane-thread.ts`）、无冲突同步 `origin/develop @5c9826a5b` 并补齐 `docs/changes/ids/1268.md`，以及修复全量前端 CI 捕获的两处边界缺陷（① 稳定化 `useMessageReadBoundary` 返回回调与 `useThreadScroll` `useLayoutEffect` 依赖，消除失败 `POST /read` 重试循环导致 `chat-source-navigation.test.tsx` 超时；② 失焦实时书签仅在启用已读追踪 `onReadMessage`/`onRead` 时触发，恢复 `message-body-render.test.tsx` 单次渲染契约），已复跑相关测试（32/32 全绿）、`npm run build` 与全套门禁全部通过。
- 关键旅程录屏（适用时）：已基于最终受审提交 `c2e2c90be` 在隔离真栈完成 1 条 51.5s 桌面宽屏（`1440×900`）四章节 MP4 录制与自检，位置 `~/.cache/nano-evidence/journeys/feat-1268-open-thread-unread-and-reading-bookmark/feat-1268-journey.mp4`（配套高分截图 `frames/01..08.png` 与 `verification-report.json`；注：该仓库外目录的 `README.md` 因用户审批超时未写入，章节说明已随最终交付消息提供给 owner）。
- 测试资源回收结果 / 例外保留项、owner 与回收触发（适用时）：隔离 E2E 运行栈已于独立审查收口后通过 `./scripts/e2e-down.sh` 停止并清理临时 SQLite 副作用文件；开发 worktree `.worktrees/feat-1268-open-thread-unread-and-reading-bookmark` 按 PR 保留规则留存至 PR 合入后清理（owner：当前开发交付流程，触发条件：PR 合入 `develop`）。
- 交付范围与剩余事项：分支 `unit/feat-1268-open-thread-unread-and-reading-bookmark` 推送远端并创建面向 `develop` 的 PR，交由用户审阅合并，不自动 merge。
