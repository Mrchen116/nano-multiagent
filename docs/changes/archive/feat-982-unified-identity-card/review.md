# Review Record: feat-982-unified-identity-card

## 范围与版本

- **Change Unit**: `feat-982-unified-identity-card`（Full）
- **Branch**: `unit/feat-982-unified-identity-card`
- **Base**: `origin/develop` (`9278d2134`)
- **Reviewed HEAD**: `d87df67316edd8dcd3d9ff899fdd7391095b8970`
- **最终结论**: `Approved`

## 审查结果

| 审查编组 | 能力 | 范围与证据 | 判断 |
|---|---|---|---|
| 组 1 · 代码与契约审查（Round 2） | `change-code-review` | 审查 `origin/develop..d87df67316edd8dcd3d9ff899fdd7391095b8970` 全量 Web/iOS diff、delta-spec 与回归测试；独立运行 8 个受影响前端测试套件（65/65 passed），配合全量 Vitest（195/195 文件，1921/1921 passed）、`tsc -b && vite build`、iOS `build.sh unit-test`（83 Swift Testing + XCTest + IM contract tests passed）与 `test_runtime_dependency_contract.py`（16/16 passed）；0 CRITICAL / 0 WARNING / 0 Recommendation | Approved |
| 组 2 · 前端体验审查（Round 2） | `frontend-experience-review` | 实测隔离 `--profile daily` 活栈 Web 桌面（1280×800）与手机（390×844）及 iPhone 17 Pro（iOS 26.4）真模拟器：验证统一身份名片信息层级与三态在线点、管理人归属直达、直聊顶栏下方无遮挡（8px 间距）、GroupSettings 抽屉左侧无遮挡（8px 间距）、桌面悬停 `@` 与手机/iOS 长按头像 `@`、群成员原地名片、`@` 候选可读副标题、独立 `/tasks` 刷新与抽屉遮罩防误关，以及 iOS 动态 detent 贴合无裁切 | Approved |
| 组 2 · 产品旅程审查（Round 2） | `product-journey-review` | 端到端实测 Web 桌面、Web 手机与登录态 iOS 真模拟器（`UnifiedIdentityCardUITests` 全链路 35.2s 一次通过 + `ios-01`~`ios-08` 截图与 `ios-journey.mp4` 录屏）：覆盖短按名片无「提及」、长按头像插入 `@Lin Xia ` 不触发消息菜单与名片、紧接输入 `@` 唤起候选、群成员列表跳转全局 Agent 活动 Sheet（含「我管理」与「发消息」）、跳 1:1 直聊后顶栏隐藏冗余「发消息」、以及同事视角对他人 Agent/PA 的权限边界 | Approved |
| 契约对账 | `delta-spec` | `specs/im/web-chat-ux.md` 与 `specs/im/ios-client.md` 与最终实现完全一致，零漂移 | Aligned |

## Findings 与关闭记录

### Round 1（基线 `ca12f852f`）发现项及 Round 2（`d87df6731`）闭环

1. **[Closed / WARNING] iOS 停用全局 Agent 头像路由（W1）**：`ChatWorkNavigation.activityAction(for:contact:)` 补齐 `contact.lifecycle_disabled != true` 守卫并新增单测 `disabledGlobalAgentAvatarFallsBackToIdentityCardInsteadOfActivity`（`ChatIdentityCardTests.swift`），确保停用全局 Agent 头像回退至只读身份名片同时保留历史消息工作追溯。
2. **[Closed / WARNING] iOS 本人名片签名与资料更新回调（W2 / UX W3）**：`ChatContactCard` 透传 `@Environment(\.personAccountUpdated)` 至 `SettingsAccountView`，并在 `.task` 与 `.crewdenContactsInvalidated` 静默加载/刷新本人可选 `visibleSignature`（不阻塞离线展示）。
3. **[Closed / WARNING] Web 手机端 `TaskDetailDrawer` 遮罩防误关（W3）**：为 `.chat-identity-card-scrim` 添加 `data-identity-card-scrim="true"` 并在 `TaskDetailDrawer` 的 `isIdentityCardEvent` 与 `swallowBackdropClick` 中一并保护。
4. **[Closed / WARNING] Web 直聊顶栏与 GroupSettings 浮层锚定（UX W1 / R1）**：`bind-anchored-popover.ts` 新增 `"below-start"` 锚定，`identity-card-popover.tsx` 对 `.chat-pane-header` 底部与 `.group-settings-drawer` 左侧边界对齐，实测留白均为 8px、零遮挡。
5. **[Closed / WARNING] Web 手机端 `AvatarTriggerButton` 滚动取消后残留标志位（R1 / UX W2）**：在 `pointercancel` 与 `pointerup` 后复位 `movedRef`/`firedRef`，键盘激活（`event.detail === 0`）直接放行，并新增单测与真浏览器验证。
6. **[Closed / Blocking] iOS 真模拟器登录态旅程实测与真机手势/聚焦修复**：新增 `src/IM/ios/UITests/UnifiedIdentityCardUITests.swift` 在 iPhone 17 Pro（iOS 26.4）真模拟器实测暴露并修复两处真机问题：① `ChatMessageView.swift` 调整 `.onLongPressGesture` 优先于 `.onTapGesture` 并加 `suppressNextAvatarTap` 守卫，使长按头像稳定插入 `@`；② `ConversationView.swift` 中 `ComposerTextView.updateUIView` 在程序化 `focusRequest` 时同步 `editing = true`，使长按 `@` 后直接输入 `@` 可立即唤起候选面板。
7. **[Closed / Recommendations R2–R4] 防御性细节与清理**：Web `quickMentionTargetFor` 补充 `!conversation.is_observer`、`MentionChip`/`GroupSettings` 对 `external:` 抑制交互按钮、清理 `MessageContents` 废弃 `onActorClick` prop 与冗余 `ResizeObserver` 覆盖；iOS `ChatContactCard` 改用三态 `contact.presenceStatus` 并抽离 `GroupMentionDirectoryModifier` 实时刷新群成员归属目录。

### 非阻塞记录

- Web 手机端在 `/tasks` 打开 `TaskDetailDrawer` 后再点负责人名片时，若直接点击抽屉上方极窄背景空白处，Radix Dialog 的底层遮罩仍会随外点关闭抽屉（点击抽屉区域遮罩、关闭按钮或按 `Escape` 均仅关名片保留抽屉）；属低影响边缘行为，不阻塞交付。

## 流程收口

- **开放问题**: 无
- **待验证/阻塞项**: 无
- **Delta-Spec 归并**: 已合入 `docs/specs/im/web-chat-ux.md`、`docs/specs/im/ios-client.md` 与 `docs/specs/im/spec.md`
- **关键旅程录屏**: 已录制 Web 桌面（`web-desktop-journey.webm`）、Web 手机（`web-mobile-journey.webm`）与 iOS 模拟器（`ios-journey.mp4`），存放于本地 scratch 目录并随最终回复交付，未提交入仓
