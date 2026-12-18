# bugfix-1014-group-failure-notice-spam: Review

## 范围与版本

- 首文档与技术设计：[incident.md](incident.md)、[design.md](design.md)、[design-review.md](design-review.md)
- executed_base：`origin/develop`（`a4f71dd23`）
- validated_at：`855e738578f1b8acace57ef6fa2f5ba684930292`（独立代码审查 Round 2 闭环验证基于该提交；Group 2 真实浏览器体验与旅程实测基于 `081bb6150`，后续 `855e73857` 仅修服务端迟到回执 `noticeEpoch` 边界，零前端/UI 变更）
- effective_base / effective_through：`origin/develop`（`a4f71dd23`） / `855e738578f1b8acace57ef6fa2f5ba684930292`
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 组 1 · 代码与契约审查：四条失败通知收口规则、迟到回执 `noticeEpoch`、存量 DB 平滑升级、PA `turn_id` 兜底、Web/iOS `@` 提及选择器实现与回归测试 | `change-code-review`（独立只读 subagent `4d2823d5-d720-4985-944b-dd03c7a6d013`，R1 `full` @ `081bb6150` → R2 `closure` @ `855e73857`） | `pass` | R2 裁决 `Approved — 0 CRITICAL / 0 WARNING`；R1 `W1`（迟到失败回执落在恢复态后 `healthEpoch = null`）已在 `855e73857` 闭环并补齐回归测试；独立验证 IM 4 个核心测试文件 12/12 通过、PA `agent-health-and-retry.test.ts` 16/16 通过、Web 3 个测试文件 114/114 通过、`test_runtime_dependency_contract.py` 16/16 通过；iOS 原生 `./src/IM/ios/scripts/build.sh unit-test`（103 Swift tests in 10 suites，含 `mentionCandidateStatusBadgeShowsWarmPillForDegradedNeutralForNonOnlineAndTracksRealtimeRecovery`）在 M1 构建通过 |
| 组 2 · 群聊失败通知收口与 `@` 选择器真实体验审查（视觉层次、主框/窄话题栏对比度与排版、实时恢复） | `frontend-experience-review`（独立审查 subagent `11228a2e-18dd-4016-9d00-16099c14faa7` @ `081bb6150`） | `pass` | 裁决 `Approved`；在 1440×900 真实 Chromium 逐张检视 8 张全分辨率截图与视频关键帧，确认主聊天框与窄话题栏 `@` 选择器琥珀头像点 + 暖色 `异常` 胶囊清晰无截断重叠、实时恢复无跳动、失败通知与主人 `···` 菜单排版整洁，且 `[data-theme="dark"]` 对比度覆盖验证成立 |
| 组 2 · 群聊失败通知收口真实端到端旅程与录屏复核（规则 1–4 + 实时恢复） | `product-journey-review`（独立审查 subagent `11228a2e-18dd-4016-9d00-16099c14faa7` @ `081bb6150`，隔离 worktree IM + 真实 WS 节点 + Chromium） | `pass` | 裁决 `Approved`；7/7 活栈端到端场景全部通过（主框/话题 `@` 异常态 + 实时恢复、非寻址群消息零通知且气泡不标红、同轮多 `@` 收敛为 1 条锚定最新消息、Agent 发起同周期封顶 1 条 + 1 次防环回流、真人新轮显式 `@` 即时反馈 + 主人详情菜单）；完整 21.5s 录屏与 8 张关键帧留存于 `~/.cache/nano-evidence/journeys/bugfix-1014-group-failure-notice-spam/journey-bugfix-1014.mp4` |
| 最终 delta-spec 与 canonical spec 校对（`gateway-relay.md`、`web-chat-ux.md`、`ios-client.md`） | `change-code-review`（独立只读 subagent `4d2823d5-d720-4985-944b-dd03c7a6d013`，R2 `corrected-delta` @ `855e73857`） | `aligned` | 3 份 delta-spec 均判定 `aligned` 并已归并至 `docs/specs/im/gateway-relay.md`、`docs/specs/im/web-chat-ux.md`、`docs/specs/im/ios-client.md` |

## Findings 与关闭

- **Gate 4 R1 WARNING `W1`（已关闭）**：`apps/im-server/src/gateway.ts:1182` 在 `hr.record.state !== 'degraded'` 时将 `healthEpoch` 置为 `null`，导致恢复后迟到失败回执绕过规则 2（同轮合并）和规则 3（Agent 每周期封顶）→ `855e73857` 拆离 `isCurrentlyDegraded` 与 `noticeEpoch = isCurrentlyDegraded ? hr.record.health_epoch : Math.max(0, hr.record.health_epoch - 1)`，保持防环回流仍严格门控于 `isCurrentlyDegraded`，并在 `group-failure-notice-dedupe.test.ts` 补齐初态健康与恢复后迟到回执双场景回归测试，R2 核实关闭。
- **当前存活 Findings**：无。

## 流程收口

- 重要目标和关键修复覆盖：彻底消除群聊中模型持续不可用时的失败通知刷屏（非寻址静默、同轮多中继合并锚定最新消息、Agent 发起同周期封顶 1 条且跨话题防环回流不串上下文、真人显式寻址保持每轮即时反馈、所有全局失败不倒退标红原消息），并在 Web/Desktop 与 iOS 原生群聊/话题 `@` 提及选择器补齐 `degraded` 暖色「异常」状态标与实时恢复收敛。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对（适用时）：`aligned`（已合并至 `docs/specs/im/gateway-relay.md`、`docs/specs/im/web-chat-ux.md`、`docs/specs/im/ios-client.md`）
- 测试资源回收结果：Group 2 所建隔离 IM 服务、合成 WS 节点、headless Chromium 与 `/tmp/nano-verify-bugfix1014-*` 及 iOS 临时构建目录 `/tmp/nano-ios-build-bugfix1014` 均已停止并清理核实，无残留进程或目录；证据录屏与截图保留于 `~/.cache/nano-evidence/journeys/bugfix-1014-group-failure-notice-spam/`。
- 交付范围与剩余事项：分支 `unit/bugfix-1014-group-failure-notice-spam` 已归档至 `docs/changes/archive/bugfix-1014-group-failure-notice-spam/`，创建目标为 `develop` 的 PR，保留开发 worktree 交棒审查与合并。
