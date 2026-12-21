# perf-1051: Review

## 范围与版本

- 本次问题与需求/设计位置：`docs/changes/archive/perf-1051-ios-timeline-streaming-and-composer/{motivation.md,design.md,design-review.md}`（`IOS-1`、`IOS-2`、`IOS-3`、`IOS-5`：iOS 会话时间线恢复有界桥接、流式列表刷新门控与游标落盘合批、输入区草稿/选区订阅隔离、已解散群只读轮询收敛）
- 实际 `executed_base` / `validated_at`：`04a90a67da432541866cde2e14cd3817442bce2d` / `5aaf5930d8356d73fe01e388d6ba4eba9f493013`（R1 受审版本 `ad5124b6956af5d5454c24ae85976f2c45379736`）
- 最终 `effective_base` / `effective_through` 与保留依据：`04a90a67da432541866cde2e14cd3817442bce2d` / `HEAD`（自 R2 受审版本 `5aaf5930d8356d73fe01e388d6ba4eba9f493013` 起仅新增本 `review.md` 并移入 `docs/changes/archive/perf-1051-ios-timeline-streaming-and-composer/`，实现与测试代码零变动）
- 整体结论：`Approved`

## 审查结果

| 审查项 / 编组 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| G1 代码正确性、窗口一致性与撤权/指令消费不变量审查 | `change-code-review`（独立审查者 `pr-reviewer-ui`，R1 `full` + R2 `closure`） | `pass` | 受审版本 `5aaf5930d8356d73fe01e388d6ba4eba9f493013`：`ChatStore.loadChat` 与 `ChatRepository.applyPage(replaceWindow:)` 在无锚点 `> 1` 页断层下同步替换内存与 SQLite 尾窗、更新 `before[id]` 并置位 `timeline.earlier_incomplete.<id> = '1'`，保留 `pendingReadingPositions` 最多 5 页桥接上限且不破坏草稿/待发/丢弃表；`ChatStore.consume` 对权威丢弃/清理事件仍立即落盘，流式游标在 250 ms 周期与 `stop()` 安全冲刷并在 `clear()` 清零；`ConversationComposerSection` 通过 `ComposerExternalCommand.consume` 一次性消费外部 `@mention`/焦点命令（R2 闭环 `R1-W1`）；`visitorPollingActions` 在已解散群上跳过 3 s `loadChat` 同时保留 `is_member == false` 的 `inspectConversation` 撤权探测；`./src/IM/ios/scripts/build.sh test` 全量通过。 |
| G1 时间线恢复瀑布、流式列表刷新/游标写放大与输入重绘隔离性能审查 | `performance-review`（独立审查者 `pr-reviewer-ui`，R1 `full` + R2 `closure`） | `pass` | 无锚点 `> 1` 页断层重连的 `GET /messages` 请求次数由无上限串行瀑布收敛为 **1 次**（有锚点桥接上限 **1 + 5 = 6 次**）；纯流式增量帧（20 帧连续流式测试）期间 `GET /im/v1/conversations` 刷新由每帧触发降至 **0 次**，`sync_cursor.max_event_id` SQLite 写事务由 20 次合批为 **1 次**（250 ms 节流）；`ConversationView.body` 移除全部草稿/选区/附件直接订阅，打字期间不再触发主会话时间线重算；已解散群背景 `GET /messages` 轮询降至 **0 次/3 s**。 |
| 五端对齐矩阵与长期规格增量核对 (`docs/specs/im/ios-client.md`) | `change-code-review`（独立审查者 `pr-reviewer-ui`，`corrected-delta`） | `no spec delta` | `design.md` 五端对齐矩阵（`iOS: native-sync`，其余四端 `platform-exempt`）通过 `check_platform_parity.py` 与 `docs_check.py`；本单收敛客户端内部同步、缓存合批与 SwiftUI 订阅粒度，符合 `docs/specs/im/ios-client.md` 既有外部契约，无需增改长期 spec。 |

## Findings 与关闭

- **`R1-W1`（WARNING，已于 R2 `5aaf5930d8356d73fe01e388d6ba4eba9f493013` 独立复验 `closed`）**：
  - **位置**：`src/IM/ios/NanoIM/Features/Chat/ConversationView.swift`（`composerCommand` 与 `ConversationComposerSection.onChange(of: externalCommand, initial: true)`）
  - **问题**：R1 `ad5124b69` 中 `externalCommand` 以只读属性传入子视图且消费后未置 `nil`，在导航返回触发 `onAppear` 或 `.safeAreaInset` 分支切换重挂载时会重放上一次 `.appendMention` / 焦点请求。
  - **修复与独立关闭依据**：改为 `@Binding var externalCommand: ComposerExternalCommand?` 结合 `@State private var lastAppliedCommandID: UUID?` 与 `ComposerExternalCommand.consume(&externalCommand, lastAppliedID: &lastAppliedCommandID)` 一次性消费并清空命令，在 `ChatStateTests.testDissolvedPollingPolicyAndDraftObservationIsolation` 补充单次消费、空态/同 ID 重挂载不重放与新命令生效断言，重跑全量 `./src/IM/ios/scripts/build.sh test` 通过并经 `pr-reviewer-ui` R2 独立核实关闭。

无存活 findings（0 CRITICAL, 0 WARNING）。

## 流程收口

- 重要目标和关键设计覆盖：完整覆盖 `motivation.md` 与 `design.md` 声明的 4 项性能目标与全部用户侧不变性场景（首屏最新连续尾部直出、按需向上翻页、显式读点有界恢复、流式终态/未读/撤回与游标单调性、草稿输入与外部 `@`/引用指令一次性消费、已解散群与公开群访客撤权清理）。
- 开放问题：无
- 最终 delta 校对：`no spec delta`（`docs/specs/im/ios-client.md` 既有契约保持不变）。
- 版本变化后保留 / 补验的判断与依据：`IOS-1`、`IOS-2`、`IOS-5` 及五端矩阵自 R1 `ad5124b6956af5d5454c24ae85976f2c45379736` 未发生改动并有效保留；`R1-W1` 在 `5aaf5930d8356d73fe01e388d6ba4eba9f493013` 完成定向修复与全量 `build.sh test` 复验；其后仅写入本 `review.md` 并移入 `docs/changes/archive/`，无代码变动。
- 关键旅程录屏：不适用（仅优化客户端内部消息分页桥接边界、流式事件刷新/游标合批、SwiftUI 子视图订阅粒度与后台轮询条件，无界面布局或交互流程变化）。
- 测试资源回收结果：本任务创建的临时模拟器 `65895542-65E8-43BD-B6AF-4C2FB9EFA21B` 与 `NanoIM-audit-clients`（`EA090490-2A52-419E-9F9E-E4E8F19E1225`）已全部关闭并删除，临时构建与日志目录 `/tmp/nano-ios-closer` 及前序 `/tmp/nano-ios-build-*` 已全部移除，无残留 `xcodebuild` / `contract-server` 进程；开发 worktree 按规则在 PR 合入前保持干净保留。
- 交付范围与剩余事项：归档 `docs/changes/archive/perf-1051-ios-timeline-streaming-and-composer/`，推送 `unit/perf-1051-ios-timeline-streaming-and-composer` 并创建指向 `develop` 的 PR。
