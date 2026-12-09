# bugfix-894-ios-frontend-polish: Review

## 范围与版本

- 本次问题与需求/设计位置：[incident.md](incident.md)、[design.md](design.md)、[ios-client.md](../../../specs/im/ios-client.md)
- 实际 executed_base / validated_at：`origin/develop` (`dce33d19b`) -> 工作树 `unit/bugfix-894-ios-frontend-polish`（最终提交前工作树，含独立审查 patch）
- 最终 effective_base / effective_through 与保留依据：`origin/develop` (`dce33d19b`) -> `unit/bugfix-894-ios-frontend-polish` 最终提交；双模式模拟器 UI 回归（`CrewdenParityUITests` + `FrontendPolishUITests`）在 patch 前完成，本轮 patch 仅涉及 4 处局部逻辑/状态修复（`TasksView.mergePolledPage1`、`ThreadView` 缩略图缓存、`MediaImageDownsampler.prepareChatPhoto`、`MeView` 刷新去重），未改动布局或交互入口，补跑定向 XCTest/Swift Testing（31 + 12 全绿）与 HTTP/依赖契约脚本后有效保留原 UI 验收结论。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 代码正确性、状态竞态、并发/内存风险与边界契约 | 独立 `change-code-review`（subagent `45a033a1-7fe7-4197-8fc3-d8a043b563a6`，只读独立审查 + 独立 patch 复核关闭） | pass | 首轮检出 1 个 blocking + 3 个 non-blocking + 1 处文档偏差；全部修复并补齐单测后，独立复核确认全部 `closed`，存活 findings 为空 |
| `docs/specs/im/ios-client.md` delta-spec 校对 | 独立 `change-code-review`（subagent `45a033a1-7fe7-4197-8fc3-d8a043b563a6`） | aligned | 话题附件与 `@`/`/` 补全、多图滑动与截图/长图保真策略、头像先降采样裁剪再校验 5MB 上限，均与实现一致 |
| 视觉对比度、排版与关键产品取舍 | 用户亲自审阅深浅双模式截图与 4 项取舍 + 模拟器 UI 回归（`CrewdenParityUITests/testBrowseGroupDetailsAndPersonalSpace`、`FrontendPolishUITests/testVisualPolishWalkthrough`） | pass | 用户明确确认（`好。其他没问题`），按用户要求细化聊天发图保真策略并补测通过；深浅双模式 UI 回归 `TEST SUCCEEDED` |
| 自动化回归与架构契约 | `xcodebuild` 单元测试 + HTTP 传输/投影契约 + `test_runtime_dependency_contract.py` | pass | `FrontendPolishRegressionTests` (8/8)、`ChatTextTests` (8/8)、`MarkdownContentTests` (6/6)、`AvatarTests`、`TaskContractsTests` (12/12)、`AuthPhase1Tests`、`SettingsContractsTests`、`AgentWorkParityTests`、`AgentContractsTests`、`CapabilitySelectionTests`、`ManagementParityTests`、`ModelServiceContractsTests`、`check-http-transports.py`、`native-http-projections.ts`、`test_runtime_dependency_contract.py` (15/15) 均通过 |

## Findings 与关闭

- **F-001 (`blocking`, `closed`)** — `src/IM/ios/NanoIM/Features/Tasks/TasksView.swift` (`mergePolledPage1` / `load` / `loadMoreFocus`)
  - 触发与影响：首版 `mergePolledPage1` 无条件保留 `fresh` 页 1 中缺失的所有旧条目并以 `oldCursor ?? headCursor` 合并游标，导致未翻页时远程删除/完成任务复活、跨分区移动重复、末页耗尽游标复活及切换筛选竞态串数据。
  - 解决：引入 `loadedFilterKey`、`paginatedSections`、`paginatedTailIDs`，切换筛选及非 poll 刷新时重置，`loadMoreFocus` 核验筛选键后记录翻页分区与真实追加的尾段 ID；`mergePolledPage1` 仅对实际翻页分区保留 `tailIDs` 内且不在全部分区 `allFreshIDs` 中的条目，并原样保留 `oldCursor`。
  - 独立关闭：subagent `45a033a1-7fe7-4197-8fc3-d8a043b563a6` 复核 `TasksView.swift:1056-1206` 与 `FrontendPolishRegressionTests.swift:205-256`（4 场景单测全绿），确认 `closed`。
- **F-002 (`non-blocking`, `closed`)** — `src/IM/ios/NanoIM/Features/Chat/ThreadView.swift` (`composer` 草稿图解码)
  - 触发与影响：`composer` 在 `ForEach(draftPhotos)` 中每次输入按键都于主线程调用 `UIImage(data:)`。
  - 解决：新增 `draftPhotoThumbnails: [UUID: UIImage]` 缓存，在 `addPickedPhotos`/`addDraftImage`/`applyReedit` 通过 `Task.detached` 离主线程解码一次，删除与 `send()` 时同步清理。
  - 独立关闭：subagent `45a033a1-7fe7-4197-8fc3-d8a043b563a6` 复核 `ThreadView.swift:566-596,697-734,871,883-893`，确认 `closed`。
- **F-003 (`non-blocking`, `closed`)** — `src/IM/ios/NanoIM/UI/MediaViews.swift` (`MediaImageDownsampler.prepareChatPhoto`)
  - 触发与影响：`rawData` 快速通道缺少帧数与有效宽高守卫，截断图像可能误直通；`UIImage` 粘贴通道对超大长图（`shortSide > maxPixelSize`）未限宽。
  - 解决：`rawData` 路径增加 `CGImageSourceGetCount(source) > 0 && shortSide > 0 && longSide > 0`；`UIImage` 粘贴路径与 `rawData` 对齐，对超宽长图按 `min(maxPixelSize, 1600)` 等比缩短边；补齐 raw JPEG 降采样、2400×5600 粘贴长图限宽与截断 PNG 头返回 `nil` 单测。
  - 独立关闭：subagent `45a033a1-7fe7-4197-8fc3-d8a043b563a6` 复核 `MediaViews.swift:19-105` 与 `FrontendPolishRegressionTests.swift:95-142`，确认 `closed`。
- **F-004 (`non-blocking`, `closed`)** — `src/IM/ios/NanoIM/Features/Me/MeView.swift` (`body` 并发刷新)
  - 触发与影响：同时挂载 `.task { await refreshSpace() }` 与 `.onAppear { Task { await refreshSpace() } }` 导致首次进入双发请求。
  - 解决：移除 `.task`，改为 `.onAppear` 取消旧任务并启动单次 `spaceTask`、`.onDisappear` 取消置空。
  - 独立关闭：subagent `45a033a1-7fe7-4197-8fc3-d8a043b563a6` 复核 `MeView.swift:17,52-59`，确认 `closed`。
- **文档微调 (`closed`)** — `design.md` 第 28 / 32 行已同步修正 `mergePolledPage1` 签名说明，并澄清仅 `SettingsPoliciesView` 含键盘「完成」栏（`ModelServicesView` 使用交互式收起键盘）。

**存活 findings：无（0 blocking / 0 non-blocking）。**

## 流程收口

- 重要目标和关键设计覆盖：深浅模式对比度、话题完整能力（附件/补全/复制/只读/时间分割）、聊天多图浏览与截图/长图保真发送、Markdown 与大数表格、任务轮询分页/错误分离/快捷记事、助手工作态/配置保存与危险操作确认、头像 50MB 入口降采样裁剪与设置数字输入全部落地并验证。
- 开放问题 / pending / inconclusive：无。
- 最终 delta 校对：`docs/specs/im/ios-client.md` 已就地合入 3 处窄增量，独立审查确认为 `aligned`。
- 版本变化后保留 / 补验的判断与依据：见「范围与版本」；patch 变更全部通过对应单测与独立复核。
- 测试资源回收结果：本轮所有临时模拟器（`NanoBugfix894Verify`、`NanoBugfix894Retest`、`NanoBugfix894Patch`）、隔离 loopback `im-server` 进程与 `/tmp/nano-ios-894*` DerivedData 均已关停删除；开发 worktree `/Users/czj/Repos/nano-multiagent/.worktrees/bugfix-894-ios-frontend-polish` 按仓库规则保留至 PR 合入后清理。
- 交付范围与剩余事项：归档 `docs/changes/archive/bugfix-894-ios-frontend-polish/`，提交并推送 `unit/bugfix-894-ios-frontend-polish`，创建目标为 `develop` 的 PR。
