# bugfix-1133 As-built Design

本文事后形成（快修后整理）。基线为 `develop` 的 `19c5d8090`，实际实现提交见 `70b104c2e`。仅修复 iOS 原生主聊天尾部辅助行在贴底重排时被输入框遮挡与松手回弹的布局问题，不改变离线判定策略、消息协议或跨端行为。

## 结构与决定

- **区分消息锚点集合与底部对齐目标**：
  - `ChatScrollCoordinator.validIDs` 继续严格只保存真实消息 ID 与乐观发送 key；`captureAnchor()` 的 UIKit 绑定路径与 SwiftUI `rows` 回退路径均按 `validIDs.contains` 过滤，确保尾部状态提示或分页按钮永远不会写入持久化历史阅读位置。
  - 新增 `tailAccessoryID: String?` 与 `effectiveTailID = tailAccessoryID ?? latestID`；`physicalGeometry.prune` 与 `rows` 保留 `validIDs ∪ {tailAccessoryID}`，当列表为空时强制清空 `tailAccessoryID`。
  - `atBottom`、`updateButton()`、`latest()`、`rowChanged/rowDisappeared` 与 `correctLayout()` 统一以 `effectiveTailID` 为尾部参照，保留 `ChatScrollEndpoint.tailGap`（`12 + 1 + 16 = 29pt`）的语义不变：无论最底端是普通消息、乐观气泡、`handlingLabel` 还是历史页「较新的消息」，其下方到滚动底界都恰好是 `rowSpacing + markerHeight + contentMargin = 29pt`。
- **视图侧同步与监听**：
  - `ConversationView` 通过 `activeTailAccessoryID(for:)` 与 `TailContentIdentity` 同步 `tailAccessoryID`；在 `handlingLabel` 与 `history?.next_cursor != nil` 的按钮上注册 `ChatScrollGeometryMarker`、`.onGeometryChange` 与 `.onDisappear`，在提示出现、消失或单/多行高度变化时立即通知协调器重估。
- **不变量与回退**：
  - 保留 `b9caf588d` 对键盘收起/视口扩大后消除尾部留白的修复；短对话（`bottomLimit - topLimit <= 1`）、话题页 `ThreadView` 及离线策略均不受影响。无数据迁移，回退提交即可还原。

## 五端对齐矩阵

| 平台名称 | 处置方式 | 验证投影 |
|---|---|---|
| Web | platform-exempt | Web 聊天流使用独立浏览器滚动容器，不经过 iOS `ChatScrollCoordinator` |
| Desktop (macOS) | platform-exempt | 桌面主窗口复用 Web 前端滚动容器，无此原生协调器回拉逻辑 |
| Desktop (Windows) | platform-exempt | 同 macOS，复用 Web 前端滚动容器，无平台特有变动 |
| iOS | native-sync | 原生 SwiftUI `ConversationView` / `ChatScrollCoordinator` 修复、`ChatScrollPolicyTests` 24/24 与 iOS 26.4 模拟器全场景对照验证 |
| Node (macOS / Windows / Linux) | platform-exempt | 纯 iOS 客户端滚动布局修复，不涉及 Node 运行时或协议 |

## 审查安排

- 由独立代码审查者核对 `70b104c2e` 对应改动、全部滚动边界条件及与 `docs/specs/im/ios-client.md`「原生聊天阅读连续性」的一致性；结合单元测试与隔离原生模拟器修前/修后对比完成收口，详见 [审查记录](review.md)。
