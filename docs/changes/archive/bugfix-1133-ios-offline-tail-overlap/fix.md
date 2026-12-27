# bugfix-1133 iPhone 主聊天底部离线提示被输入框遮挡且上拉回弹

## Relations

- Related: `b9caf588d`（iOS 可见尾部重排）、`docs/specs/im/ios-client.md`「原生聊天阅读连续性」

## 原始报告

> 又新问题，离线的显示为啥被盖住一点点，我往上拉也拉不了

## 现象 / 复现

在可滚动的 iPhone 1:1 Agent 私聊（消息总高超过一屏）中，对离线 Agent 发出消息后，主聊天底部出现 `Currently offline. Your message will arrive when they reconnect.`（24pt 头像 + `.caption` 文案）提示行。提示行下沿被底部输入框顶边遮挡，用户手动向上拖动以尝试完整露出该行，松手滚动停稳后列表立即回弹并再次遮挡。

在隔离 iPhone 17 Pro（iOS 26.4）模拟器与合成离线 IM 服务（基线 `19c5d8090` / `0.3.0 (779)`）上复现：
- 提示出现前：最后一条消息底边（`...` 按钮下沿）距输入框顶边恰好 `29.0pt`（`y = 751.0` vs 输入框顶边 `780.0`）。
- 提示出现后（收起键盘/重进）：最后一条消息底边仍被锁死在 `751.0`（距输入框 `29.0pt`），提示文本区域为 `y = 763.0..793.33`（402pt 宽折为两行），下沿超出输入框顶边 `+13.33pt` 被遮挡；普通上滑与快速上滑松手后均回弹至完全相同的坐标。

## 根因

`b9caf588d` 在 `ChatScrollCoordinator.correctLayout()` 中新增了可见尾部回拉分支：在可滚动会话（`bottomLimit - topLimit > 1`）处于 `.latest` 且 `atBottom == true` 时，只要 `viewport.maxY - latestID.maxY > ChatScrollEndpoint.tailGap + 2`（`31pt`），就通过 `physicalGeometry.restore(...)` 把 `latestID` 底边拉回 `viewport.maxY - 29pt`。

但 `ConversationView` 只把消息 ID 与 optimistic tail 传给 `scrollState.contentChanged(orderedMessageIDs:)`，紧跟在最后一条消息之后、位于 `Color.clear` sentinel 之前的尾部提示行（`handlingLabel`）与历史定位页底部的「较新的消息」按钮均未纳入尾部对齐目标。`latestID` 下方减去 `12pt` 行距后仅剩 `17pt`，必然遮挡高度 `>= 24pt` 的提示行，且松手进入 `.idle` 时因最后一条消息仍在视口内而再次触发回拉。

## 修复

- 提交 `70b104c2e`：
  - 在 `ChatScrollEndpoint` 定义稳定的尾部辅助行标识 `handlingTailID` 与 `newerTailID`。
  - 在 `ChatScrollCoordinator` 中引入独立于 `validIDs` 的 `tailAccessoryID` 与 `effectiveTailID = tailAccessoryID ?? latestID`，让 `atBottom`、`updateButton()`、`latest()` 与 `correctLayout()` 对齐真正的最底端内容行，同时严格保持 `validIDs` 仅包含真实/乐观消息 ID，避免尾部辅助行被 `captureAnchor()` 记录为历史阅读锚点。
  - 在 `ConversationView` 中为 `handlingLabel` 与历史页「较新的消息」按钮挂载 `ChatScrollGeometryMarker`、`.onGeometryChange` 与 `.onDisappear`，并通过 `TailContentIdentity` 同步 `tailAccessoryID` 变化。
  - 在 `ChatScrollPolicyTests` 新增回归测试，覆盖单行（`24pt`）/折行（`36pt`）尾部提示防回拉、键盘展开收起重排、新出现遮挡提示自动滚底、绑定与非绑定降级路径均不污染历史锚点以及移除辅助行后的回退行为。

## 验证

- 单元测试：`ChatScrollPolicyTests` 24/24 与 `TimelineTests` 4/4（共 28/28）通过。
- 隔离原生模拟器（iPhone 17 Pro / iOS 26.4 + 合成 IM）：修后两行离线提示在重进、上滑/快滑松手、弹出/收起键盘及上翻历史点 `↓` 回底后均稳定位于 `y = 720.67..751.0`（距输入框顶边 `-29.0pt`，弹出键盘时 `y = 419.67..450.0` 距输入框顶边 `-29.0pt`），无遮挡、无多余留白、历史浏览不乱拉，已获用户本人确认。
