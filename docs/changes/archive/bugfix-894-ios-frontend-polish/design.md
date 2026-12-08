# bugfix-894: As-built Design

> 本文在实现完成后根据实际代码、diff 与已确认决定整理，描述最终落地设计（快修事后补齐）。

## 实现范围

- Base: `origin/develop` (`dce33d19b`)
- Head: 分支 `unit/bugfix-894-ios-frontend-polish`
- Included files: 仅包含 `src/IM/ios/NanoIM/`（46 个源码文件）、`src/IM/ios/Tests/`（3 个单测文件）、`src/IM/ios/UITests/FrontendPolishUITests.swift`、`docs/specs/im/ios-client.md` 及本 unit 归档文档。
- 受影响模块：`App`、`UI`、`Features/Auth`、`Features/Chat`、`Features/Tasks`、`Features/Agents`、`Features/Me`（纯 iOS 客户端层，不改 HTTP 契约与服务端）。

## 最终结构

### 组件与职责

- **主题与表单基础层 (`UI/CommonViews.swift`, `UI/CrewdenFormKit.swift`, `Features/Tasks/TaskPresentation.swift`)**：
  - 新增 `NanoTheme.accentForeground`（`Color("Surface")`）与 `NanoTheme.adaptive(light:dark:)`，统一生成 `warm/success/danger/info` 四组明暗高对比文字与底色令牌。
  - 9 态 `TaskStatusPalette` 增设规范 `.dot` 与自适应高对比前景/背景色；`CrewdenIconTone` 全面切到自适应令牌；`CrewdenSaveBar` 在无障碍大字号下自动纵向堆叠。
- **聊天、话题、Markdown 与媒体 (`Features/Chat/*`, `UI/MarkdownView.swift`, `UI/MediaViews.swift`)**：
  - `MediaImageDownsampler.prepareChatPhoto`：离主线程检查像素与格式——5MB 内普通截图、透明 PNG、GIF 与长截图（长宽比 `>= 2.2`）原样保真发送；仅超大照片或超宽图按策略降采样（长图按短边上限 1600 保护文字锐度，普通照片按长边 2048 输出 JPEG 0.85）。
  - `ImageGalleryPreview`：`TabView(.page)` 多图左右滑动浏览 + 计数角标，接入 `ChatConfirmedPhotoGrid`。
  - `ThreadView` + `ChatStore`：补齐话题照片/文件/粘贴上传、`@`/`/` 补全、复制正文 toast、只读态加入群栏、5 分钟时间分割与 1.8s 跳转高亮自动消退；Phase 1 403/404 精准按 `threadRootID` 清理 outbox。
  - `ChatText.wire`：正则更新为 `(?<![A-Za-z0-9._%+-])@(<names>)(?=\s|$|[\p{P}\p{S}])`，支持中文紧邻、标点收尾并避免邮箱误伤与前缀截断。
  - `MarkdownView`：标题和表格单元格走 `MarkdownContent.pieces`，代码块去除尾换行并带复制确认态。
  - `InteractiveControls`：`InteractiveEditableTable.editableCellText` 禁用千分位分组（`.grouping(.never)`），解决 `>= 1000` 校验误报。
- **任务与助手工作/配置 (`Features/Tasks/*`, `Features/Agents/*`)**：
  - `TasksView.mergePolledPage1(current:fresh:paginatedSections:paginatedTailIDs:)` 仅在同筛选条件下对实际翻过页的分区保留第 2 页+已加载条目与真实游标，避免未翻页删除项复活、跨区重复或耗尽游标复活；操作错误与轮询错误分离；快捷记事条改为两行；`ConversationTasksView` 迁移至 `CrewdenFormPage`。
  - `TaskGraphView` / `TaskNodeView` / `TaskEditorView`：分离 `mutationError` 与轮询 `error`，详情页「阶段子脉络」回调 `onOpenGraph` 避免 sheet 嵌套，保存后 `taskGraph` 预取失败不覆盖已成功的 POST/PATCH。
  - `AgentWorkPresentation.headerStatus(root:online:)` 在主执行 `idle` 时结合后台 `other_executions`/活跃轮次状态呈现真实状态；`AgentWorkerPolicyDetailView` 与 `AgentWorkerRuntimeModelsView` 接入 `CrewdenSaveBar`；通道、插件、生命周期与 PA 管理页分离轮询/变更态并补齐二次确认与完整关窗链路。
- **登录、头像与设置 (`Features/Auth/*`, `Features/Me/*`, `UI/AvatarIdentity.swift`)**：
  - `SettingsPoliciesView` 与 `ModelServicesView` 改为字符串实时同步数字输入，移除 `draft!` 强解包（`SettingsPoliciesView` 附带键盘「完成」栏，`ModelServicesView` 使用交互式收起键盘）。
  - `AvatarImageProcessor` 将原图解码上限设为 50MB，先缩放到 2048px 裁剪输出 512×512 再校验最终产物 `<= 5MB`；`AvatarCropSheet` 撑满宽度、支持双指缩放并保留上传失败重试上下文；`AvatarImageStore` 失败缓存改为 30s 可重试冷却。
  - `SettingsBindingView`、`SettingsHelpView`、`AuthView` 弹窗、`DistillView`、`ChatInfoView` 改名弹窗与 `ChatContinuityTitle` 全部统一至 `CrewdenFormPage`。

### 调用链与数据流

- 不新增或修改任何 IM HTTP endpoint、请求字段或数据库 schema，全部沿用既有 `IMClient` / `ChatStore` / `Session` 路径；所有可测试纯逻辑抽离为静态方法（`MediaImageDownsampler.prepareChatPhoto`、`TasksView.mergePolledPage1`、`AgentWorkPresentation.headerStatus`、`InteractiveEditableTable.hasInvalidNumber`、`TaskStatusPalette.forStatus`）以便单测覆盖。

### 状态、数据与兼容性

- `UserDefaults` `"nano.locale"` 写入统一归一化为 `"zh"` / `"en"`，兼容既有 `"zh-Hans"` 等服务端返回值。
- 保留 `CrewdenParityUITests` 既有无障碍标签（`"创建根任务"`、`"名称"`、`"查看工作记录"`、`"查看原消息"` 等）避免回归。

## 关键决策

| 决策 | 原因与约束 | 代码定位 |
|---|---|---|
| 深色模式浅紫主按钮使用深炭色字 `NanoTheme.accentForeground` | Dark Mode `Accent` 为 `#BB9AFF`，白字对比度仅 `2.29:1`；使用 `Color("Surface")` 达到 `8+:1` 且与现行品牌色一致 | `UI/CommonViews.swift`, `UI/CrewdenFormKit.swift`, `Features/Auth/AuthView.swift` |
| 聊天发图按体积/长宽比区分保真与降采样 | 避免统一按最长边 2048 压糊长截图（宽度被压至 307px）；5MB 内截图/长图原样保留，超大照片降采样控制内存与带宽 | `UI/MediaViews.swift`, `Features/Chat/ConversationView.swift`, `Features/Chat/ThreadView.swift` |
| 头像上传改为先降采样裁剪后再校验 5MB 上限 | iPhone 相机静态原图常超 5MB，最终 512×512 产物远小于 5MB，原顺序误拒合法照片 | `Features/Me/MeView.swift` |
| `SettingsBindingView` 用 `TextField` + `.privacySensitive()` 替代 `SecureField` | 避免 URL 全遮为 `••••••` 及误触密码自动填充，同时保留系统截屏隐私保护与提交后清空 | `Features/Me/SettingsBindingView.swift` |
| 停用 Agent / 解绑 OAuth / 撤销邀请码增加二次确认 | 防止移动触控误操作造成服务中断或凭据解绑 | `Features/Agents/AgentLifecycleView.swift`, `Features/Me/AccountSecuritySection.swift`, `Features/Me/SettingsCompanyView.swift` |

## 失败路径、风险与回滚

- 风险集中在多文件 UI 改动可能引入的局部布局或无障碍标识符回归；已通过既有单元测试、HTTP 传输与投影契约脚本、以及双模式模拟器 UI 回归验证降低风险。
- 本次变更全量位于 `src/IM/ios/` 客户端，无服务端迁移、无本地库 schema 变更，可安全整体 revert。

## 与初始意图的差异

- 初始修复将聊天发图统一按最长边 2048px JPEG 降采样；与用户确认后调整为「5MB 内普通截图与长截图原样保真，仅超大照片降采样」，避免长截图发糊。其余改动与用户验收意见一致。

## 本次审查安排（按实际实现校正）

| 审查编组 | 必须回答的问题 | 能力与所需证据 | 已有用户验收 / 证据定位与缺口 |
|---|---|---|---|
| 代码与规范审查 | diff 是否存在逻辑缺陷、状态竞态、并发/内存问题、契约越界或测试遗漏；delta-spec 是否与实现一致 | 独立 `change-code-review` 审查完整 git diff + `ios-client.md` 增量 | 已由独立 subagent `45a033a1-7fe7-4197-8fc3-d8a043b563a6` 完成审查与 patch 复核关闭，详见 `review.md` |
| 视觉体验与核心旅程 | 深浅模式对比度、排版与关键页面交互是否清晰可用 | 已有用户确认截图与取舍 + `CrewdenParityUITests` & `FrontendPolishUITests` 深浅双模式全绿 | 已有用户验收与双模式模拟器截图证据，直接复用 |

## 验证定位

- 用户验收：用户已审阅深浅模式截图与 4 项关键取舍并确认（`好。其他没问题`）。
- 自动化测试：`FrontendPolishRegressionTests`、`ChatTextTests`、`MarkdownContentTests`、`AvatarTests`、`AuthPhase1Tests`、`SettingsContractsTests`、`TaskContractsTests`、`AgentWorkParityTests`、`AgentContractsTests`、`CapabilitySelectionTests`、`ManagementParityTests`、`ModelServiceContractsTests`、`check-http-transports.py`、`native-http-projections.ts`。
- 运行证据：iOS 26.4 模拟器隔离 loopback `im-server` 下 `CrewdenParityUITests/testBrowseGroupDetailsAndPersonalSpace` 与 `FrontendPolishUITests/testVisualPolishWalkthrough` 深浅模式均 `TEST SUCCEEDED`。

## Canonical 文档影响

- Delta-spec：对 `docs/specs/im/ios-client.md` 补充 3 处窄增量：话题支持已就绪附件与 `@`/`/` 补全；多图滑动浏览与截图/长图保真降采样策略；头像先降采样裁剪再校验 5MB 上限。
- 归并目标：`docs/specs/im/ios-client.md`

## 五端对齐矩阵

| 端 | 处置方式 | 说明与验证依据 |
|---|---|---|
| `Web` | `platform-exempt` | 本次仅修复 iOS 原生 SwiftUI 客户端视觉对比度、话题/任务/设置交互与媒体处理，不改动共享 HTTP 契约、IM 服务端或 Web 前端。 |
| `Desktop (macOS)` | `platform-exempt` | 不改动共享契约或桌面壳层代码。 |
| `Desktop (Windows)` | `platform-exempt` | 不改动共享契约或 Windows 桌面壳层代码。 |
| `iOS` | `native-sync` | 全部修复落地于 `src/IM/ios/NanoIM/`，已完成深浅双模式模拟器 UI 回归、单元测试及 HTTP/投影契约验证，并同步更新 `docs/specs/im/ios-client.md`。 |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | 不改动 Node 运行时、Gateway 或 DSH 集成层。 |
