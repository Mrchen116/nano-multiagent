# bugfix-1133 iPhone 底部离线提示遮挡与回弹修复审查

## 范围与版本
- executed_base / effective_base: `19c5d8090`（`origin/develop`）
- 受审版本 / `validated_at`: `70b104c2e`
- 整体结论：Approved（快速开发模式，用户已确认预览并授权合入）

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 尾部辅助行贴底对齐、防回拉遮挡、不污染历史锚点与状态切换边界 | change-code-review，独立 reviewer（`ec1178fa-635d-4809-bab0-d62b82607f20`）全量审查 | pass | 核对 4 个改动文件及 11 项边界（普通消息、乐观尾、4 种 `handlingLabel`、历史页「较新的消息」、空会话、动态显隐、折行增高、键盘收放、历史锚点隔离、`showLatest`、`@Observable` 刷新）。初审指出 1 条 P2 测试强度建议与 2 处命名/注释 nit，均已在 `70b104c2e` 补齐并复跑通过。 |
| 单元与回归测试覆盖 | 作者验证（iPhone 17 Pro / iOS 26.4 隔离模拟器） | pass | `NanoIMTests/ChatScrollPolicyTests` 24/24、`NanoIMTests/TimelineTests` 4/4（共 28/28）通过；新增用例实测单行 24pt/折行 36pt 尾部提示防回拉、键盘展开重排、新出现遮挡自动滚底，以及绑定/非绑定路径在辅助行进入视口且位于真实消息上方时仍拒绝记录其为历史锚点。 |
| 真实 iOS 模拟器端到端体验对照 | 作者与用户（隔离合成 IM + 临时 iPhone 17 Pro 模拟器） | pass | 修前 `offlineHintText` 下沿超出输入框顶边 `+13.33pt` 且上拉松手回弹；修后在重进、普通/快速上滑松手、键盘弹出/收起与上翻历史点 `↓` 回底 8 个阶段均稳定保持 `-29.0pt`（距输入框顶边 29pt），用户已确认并授权合入。未在真机安装复测（仅验证隔离模拟器）。 |
| Spec 一致性 | change-code-review 核对 `docs/specs/im/ios-client.md` | no spec delta | 符合既有 `Requirement: 原生聊天阅读连续性`「跟随最新与动态内容」中“最新内容尾部保持在有效视口内”的要求，无契约变更。 |

## Findings 与关闭

1. **[P2 — 已关闭]** 初审发现 `testAppearingTailAccessoryTriggersBottomScrollAndNeverBecomesHistoryAnchor` 滚动到 `offset = 600` 时辅助行位于视口外，未能直接压测 `captureAnchor()` 的 `validIDs` 过滤。已在 `70b104c2e` 改为构造辅助行跨视口底边（`583...613`，既与视口相交又满足 `atBottom == false`）且位于可见真实消息之上的场景，同时覆盖 UIKit 绑定与 SwiftUI `rows` 回退双路径，复跑 28/28 通过。
2. **[Nit — 已关闭]** 将 `ChatScrollCoordinator.CorrectionKey.latestID` 重命名为 `tailID`，并同步更新 `ChatScrollGeometryAdapter.swift` 顶部注释，避免与 `effectiveTailID` 语义歧义。

无存活 findings。

## 流程收口
- 开放问题：无
- `no spec delta`，无部署迁移，无随包 Skill 或离线评测底座变更。
- 临时预览模拟器（`NanoPreviewOfflineFix` / `7EAE4AFE-48D3-47DE-BE1E-2DDD25686BAE`）、隔离合成 IM（`tmux` 会话 `nano-ios-offline-fix-preview`）与临时测试模拟器均已停止并删除清理；开发 worktree 将于 PR 合入后立即移除。
