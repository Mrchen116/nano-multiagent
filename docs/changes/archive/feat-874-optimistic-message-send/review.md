# feat-874-optimistic-message-send: Review

## 范围与版本

- 本次问题与需求/设计位置：[spec.md](spec.md)、[design.md](design.md)、[design-review.md](design-review.md)、[specs/im/conversations-messages.md](specs/im/conversations-messages.md)、[specs/im/web-chat-ux.md](specs/im/web-chat-ux.md)、[specs/im/ios-client.md](specs/im/ios-client.md)
- 实际 `executed_base` / `validated_at`：`8054f69b5e6fe072b57ae2b4e9547dfc2b151db4` / `92d6ef68f316ff37084bac3780c45c3c0a0c479a`（首轮独立审查）→ `9e966be6bd023715fe4c3a756608e122f4b303b3`（定向关闭与 corrected-delta 复验通过）
- 最终 `effective_base` / `effective_through` 与保留依据：`origin/develop` 同步至 `05967e3f5`（merge commit `61e2af6cf`），业务代码零冲突，仅按 `tsx scripts/generate-client-contracts.ts` 重新生成 `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js` 并通过 `pnpm run check:client-contracts`、全量单测、构建与契约校验；保留 `9e966be6b` 独立审查结论有效。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 组 1：代码、共享契约、IM 服务端回显与跨端一致性（M1 + M2） | `change-code-review`，独立子代理（未参与实现），full (`92d6ef68f`) + closure (`9e966be6b`) | pass | 首轮定位 3 项 iOS 阻塞缺陷与 4 项非阻塞项；修复提交 `9e966be6b` 经定向复验全部关闭。`./scripts/docs-check`、`python3 scripts/check_platform_parity.py`、`pnpm run check:client-contracts`、`pytest tests/contract/test_runtime_dependency_contract.py`、`packages/product-contracts`（59/59）、`apps/im-server`（80/80）、`src/IM/frontend` 与 `NanoIMTests`（166/166，主 Agent 实跑）全绿。 |
| 组 1：delta-spec 与 canonical 契约校对 | `change-code-review`，独立子代理，corrected-delta (`9e966be6b`) | pass | 首轮发现 `specs/im/web-chat-ux.md` 遗漏更新既有 `Scenario: 话题内引用和失败`（`F-05`）；补齐 `MODIFIED` 后三份 delta-spec 全部 `aligned`，已无冲突归并至 `docs/specs/im/{conversations-messages,web-chat-ux,ios-client,spec}.md`。 |
| 组 2：Web / Desktop 前端视觉与交互体验 | `frontend-experience-review`，独立子代理，full (`92d6ef68f`) + closure (`9e966be6b`) | pass | 审查桌面与 390px 窄屏实测截图及 `<ReeditConflictDialog>` 实拍：300ms 静默窗无闪圈、慢网左侧克制加载态、失败气泡底部紧凑换行不挤压正文、侧栏与置顶 PA 行轻量红叹号对齐自然、Radix 弹窗样式与按钮层次清晰。 |
| 组 2：Web / Desktop 真实产品旅程 | `product-journey-review`，独立子代理，full (`92d6ef68f`) + closure (`9e966be6b`) | pass | 在隔离栈 `http://127.0.0.1:54626` 独立执行 Playwright 走查：主聊与话题 0ms 上屏不锁框、快网 <300ms 零加载圈、慢网串行 FIFO 连发无重复、丢回包先核对收敛、`503`/`504` 失败气泡不阻塞后续消息、侧栏与置顶 `PersonalAgentEntry` 红叹号、`404` 不可重试 `Re-edit` Radix 草稿冲突保护（0 原生 `window.confirm`）、`409 conversation_dissolved` 保留只读历史、刷新恢复 0 次自动 POST、点击「重新编辑/删除」后立即刷新不复现，全程 0 JS/React 错误。 |
| 组 2：原生 iOS SwiftUI 体验对齐与排版 | `frontend-experience-review`，独立子代理，full (`92d6ef68f`) + closure (`9e966be6b`) | pass *(代码排版核对 + 166/166 Simulator XCTest；未做真机/模拟器人工截图目视)* | 首轮定位 `OptimisticBubbleView` 嵌套 `Spacer` 与重复 `"Send failed"` 元数据（`F-04`）及窄屏失败行不换行（`F-09`）、光标/PA 冷启动角标细节（`F-10`）；改为 `ChatMessageView` 内置 `optimisticLeadingStatus` + `suppressDeliveryMetadata` 与 `ViewThatFits` 换行方案后复验关闭。限制：独立审查者未采集 iOS Simulator 截图，逻辑与状态由 iPhone 17 Pro 模拟器 166/166 XCTest 实跑验证。 |

## Findings 与关闭

- **F-01**（`BLOCKING`, `confirmed`, Group 1 #1）：`src/IM/ios/NanoIM/Client/Session.swift:374-404` — `withRequestTimeout` 在 `refresh()` 等待非结构化 `flight.task.value` 时不响应结构化取消，弱网刷新可阻塞 30s 而非 15s/8s。
  - **Resolution**（`9e966be6b`）：新增 `Session.awaitCancellable`（基于 `OSAllocatedUnfairLock` + `withTaskCancellationHandler` + 单次 resume `CheckedContinuation`）与 `clearRefreshFlight(id:)`，超时取消当前等待者而不打断共享 single-flight 刷新；新增 `OptimisticSendTests.testRequestTimeoutCancelsStalledTokenRefreshWaitWithoutHanging`（0.15s 超时通过）。
  - **Closure**：Group 1 独立复验 `closed`（`9e966be6b`）。
- **F-02**（`BLOCKING`, `confirmed`, Group 1 #2）：`src/IM/ios/NanoIM/Features/Chat/{ThreadView,ChatStore}.swift` — `liveThreadConfirmations` 未消费清空，重开多页话题会重放旧回复到末尾并抬高 `reply_count`，且 WS 先于 HTTP 201 时同 ID 更新不触发 `.onChange`。
  - **Resolution**（`9e966be6b`）：新增单调序号 `liveThreadConfirmationSeq`、`drainLiveThreadConfirmations(scopeKey:)` 与 `clearLiveThreadConfirmations(scopeKey:)`，`ThreadView` 按序号消费并在权威 `load()` 后按 `preLoadSeq` 清理或仅合并加载期新增项；新增 `OptimisticSendTests.testDrainLiveThreadConfirmationsPreventsStaleReplayAndBumpsSeqOnHttp201AfterWs`。
  - **Closure**：Group 1 独立复验 `closed`（`9e966be6b`）。
- **F-03**（`BLOCKING`, `confirmed`, Group 1 #3）：`src/IM/ios/NanoIM/Features/Chat/ChatStore.swift:2069-2103` — `409` 核对后与 `404` 探测 `catch` 缺少 `guard token == sendEpoch else { return }`，退登/换号时迟到响应可能写入新上下文。
  - **Resolution**（`9e966be6b`）：在两处异步 `await` 后补齐 `sendEpoch` 守卫。
  - **Closure**：Group 1 独立复验 `closed`（`9e966be6b`）。
- **F-04**（`BLOCKING`, `confirmed`, Group 2 #1）：`src/IM/ios/NanoIM/Features/Chat/{OptimisticSendRow,ChatMessageView}.swift` — `OptimisticBubbleView` 外层 `Spacer` 与 `ChatMessageView` 内层 `Spacer(minLength: 28)` 竞争导致短消息图标悬空、长消息缩窄跳动，且 `delivery_status == "failed"` 触发重复红色 `"Send failed"` 标签。
  - **Resolution**（`9e966be6b`）：为 `ChatMessageView` 增加可选 `optimisticLeadingStatus`（与 `messageContent` 紧邻居中，单一外层 `Spacer(minLength: 4)` 保持总缩进与正式气泡一致）及 `suppressDeliveryMetadata: true`。
  - **Closure**：Group 2 独立复验 `closed`（`9e966be6b`）。
- **F-05**（`BLOCKING`, `confirmed`, Group 1 #4, `delta-mismatch`）：`docs/changes/feat-874-optimistic-message-send/specs/im/web-chat-ux.md` 遗漏 `MODIFIED` 既有 `Scenario: 话题内引用和失败`（仍写「失败时不增加半截消息，已写内容还在」）。
  - **Resolution**（`9e966be6b`）：补充 `MODIFIED` `Web 能把话题与主时间线引用分开` → `话题内引用和失败` 以对齐乐观气泡失败态。
  - **Closure**：Group 1 独立复验 `closed`（`aligned`, `9e966be6b`）。
- **F-06**（`NON-BLOCKING`, `confirmed`, Group 1 #5）：iOS 手动重试前置 `lookupMessageAttempt` 失败落入外层 `catch` 触发第二次 8s lookup。
  - **Resolution**（`9e966be6b`）：改用局部 `do/catch` 单次核对判败，新增 `OptimisticSendTests.testRetryLookupFailureRunsSingleLookupInsteadOfDuplicate`。**Closure**：`closed`。
- **F-07**（`NON-BLOCKING`, `confirmed`, Group 1 #6）：Web `interaction-background.ts` 释放 DM 发送屏障时 `deferredLeaves` 可能沿用刷新前的旧水位。
  - **Resolution**（`9e966be6b`）：释放屏障时取 `max(through, watermarks.get(cid))`。**Closure**：`closed`。
- **F-08**（`NON-BLOCKING`, `confirmed`, Group 1 #7）：iOS `ChatRepository.upsertPending` 残留 `DELETE FROM drafts` 耦合。
  - **Resolution**（`9e966be6b`）：移除残留删除语句并更新 `ChatRepositoryTests` 断言新草稿保留。**Closure**：`closed`。
- **F-09**（`NON-BLOCKING`, `confirmed`, Group 2 #2）：iOS 失败气泡底栏固定 `HStack` 在 375–390pt 窄屏可能截断长失败原因。
  - **Resolution**（`9e966be6b`）：改用 `ViewThatFits(in: .horizontal)` 自动折行为右对齐两行 `VStack` 且不截断原因文案。**Closure**：`closed`。
- **F-10**（`NON-BLOCKING`, `confirmed`, Group 2 #3）：iOS `ConversationView` 重新编辑后光标停在句首，`ChatListView.personalRow` 冷启动未传 `conversationID`。
  - **Resolution**（`9e966be6b`）：`selection` 移至恢复文本末尾，`personalRow` 透传 `conversationID`。**Closure**：`closed`。
- **F-11**（`NON-BLOCKING`, `confirmed`, Group 2 #4）：Web `MessagePane` 自动滚底在空会话仅有乐观气泡时因 `messages.length === 0` 提前返回。
  - **Resolution**（`9e966be6b`）：两处守卫改为 `messages.length === 0 && tailOptimistic.length === 0`。**Closure**：`closed`。
- **F-12**（`NON-BLOCKING`, `confirmed`, Group 1 #8）：Web 重新编辑草稿冲突使用 `window.confirm` 而非应用内弹窗。
  - **Resolution**（`9e966be6b`）：新增 Radix `<ReeditConflictDialog>` 并在 `message-pane.tsx` 与 `thread-column.tsx` 复用。**Closure**：Group 1 & Group 2 均 `closed`。

> 注：E2E 联调期间另捕获并修复一处 IndexedDB 竞态——点击「重新编辑/删除」后毫秒级整页跳转/硬刷新可能中断异步 `store.delete` 事务导致失败气泡复现（`92d6ef68f` + `9e966be6b` 通过 per-key generation 围栏、先落失败态再渲染按钮及 `desktopScopedKey("im-deleted-send-attempts")` 同步墓碑日志彻底消除，已由单测与 Playwright E2E 回归锁定）。

无存活 findings。

## 流程收口

- 重要目标和关键设计覆盖：M1（共享契约、IM 服务端发送者专用零 N+1 `client_idempotency_key` 回显、Web/Desktop 主聊与话题 0ms 乐观发送、串行 FIFO 跳过失败、300ms 静默窗、15s/8s 超时与 `authFetch` 双刷新超时、私聊离开屏障、完整错误矩阵、侧栏与置顶 PA 红叹号、只读刷新恢复）与 M2（原生 iOS 主聊与话题同等交互、GRDB `v12_pending_sends_outbox`、单飞刷新可取消超时、话题原位收敛、退登/撤权隔离）全部覆盖。
- 开放问题 / pending / inconclusive：无（注：iOS 侧由 iPhone 17 Pro 模拟器 166/166 XCTest 实跑 + 独立代码排版审查验证，未额外采集 iOS Simulator 人工截图）。
- 最终 delta 校对：3 份 delta-spec 均已由独立代码审查者校对为 `aligned` 并完整归并到 `docs/specs/im/{conversations-messages,web-chat-ux,ios-client,spec}.md`。
- 版本变化后保留 / 补验的判断与依据：`9e966be6b` 后同步 `origin/develop`（`05967e3f5` → `61e2af6cf`），业务文件零冲突，重新生成 `NativeHTTPValidation.js` 并完成全量本地 CI 校验，既有审查结论保留有效。
- 测试资源回收结果：已执行 `./scripts/e2e-down.sh` 停止本轮隔离 IM + Gateway 栈并清理临时 sqlite 运行文件，核实 `git status` 洁净、无残留隔离进程。
- 交付范围与剩余事项：分支 `unit/feat-874-optimistic-message-send` 已归档 change unit、完成本地全量 CI 检查，保留开发 worktree 等待 PR 创建与审阅（不自动 merge）。
