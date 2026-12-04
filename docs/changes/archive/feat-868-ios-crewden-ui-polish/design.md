# feat-868: iOS 端按钮交互清晰化、助手列表单列化与全站设置页去系统表单化 — 技术方案

> 对齐: [spec.md](spec.md)

## Changelog

## 现状分析

### 涉及范围

本 unit 仅改动原生 iOS 客户端 `src/IM/ios/NanoIM/`（及对应 `Tests/` 与 `UITests/`），不改动后端 IM Server、Node、Web 或 Desktop 代码：

- **新增公共表单与按钮组件层**：`src/IM/ios/NanoIM/UI/CrewdenFormKit.swift`（承载统一紧凑卡片容器、紧凑行控件、分段胶囊选择器、底部保存栏、全站按钮样式、`CrewdenFeedbackBanner` / `CrewdenLoadingCard`、`NanoTheme.butter` 扩展与提升作用域后的公共 `assistantPaper(_:_:)` 助手底色函数）。注：项目使用 `PBXFileSystemSynchronizedRootGroup`，新 Swift 文件自动纳入编译。
- **聊天内无按钮感修复（M1）**：
  - `src/IM/ios/NanoIM/Features/Chat/ChatMessageView.swift`（`ChatPermissionCard`、`ChatEventSourceProposalCard`，两者显式加 `.textSelection(.disabled)` 防止与消息气泡文本选择手势冲突）
  - `src/IM/ios/NanoIM/Features/Chat/ConversationView.swift`（附件上传失败重试/移除、待核对发送重试、时间线加载失败重试）
  - `src/IM/ios/NanoIM/Features/Chat/ChatListView.swift`（列表加载失败、缓存降级与错误重试按钮）
- **助手列表与助手配置核心链重做（M1）**：
  - `src/IM/ios/NanoIM/Features/Agents/AgentsView.swift`（`AgentsView` 改为方案 A 单列搭子名片 + 快捷直聊；移除本地 `private func assistantPaper` 改用公共层）
  - `src/IM/ios/NanoIM/Features/Agents/AgentConfigView.swift`（重写为紧凑活泼结构化页面，将工具与特性、技能选择、心跳与定时拆出清晰子页；M1 期间保留兼容 `Form` 的旧 `AgentEditorFields` 仅供尚未迁移的 `AgentCreateView` 调用，M2 随 `AgentCreateView` 迁移后移除）
  - `src/IM/ios/NanoIM/Features/Agents/AgentLifecycleView.swift`（修复 `AgentLifecycleControls` 在无状态副文案时渲染空 `VStack` 造成多余空行的缺陷，并确保 `.task(id: scenePhase)` 常驻挂载不卸载；同步将 `AgentDeletionControl` 删除确认 sheet 迁出 `Form {}`）
  - `src/IM/ios/NanoIM/Features/Agents/AgentRoleEditor.swift`（直接嵌入在 `AgentConfigView` 内，随 M1 迁为 `CrewdenSection` 紧凑独立保存卡片）
  - `src/IM/ios/NanoIM/Features/Agents/AgentWorkerPolicyView.swift`（`AgentWorkerPolicySection` 直接嵌入在 `AgentConfigView` 内，连同二级策略编辑页随 M1 迁出 `Form {}`）
- **助手管理链条其余系统 `Form` / 裸 `List` 页面去表单化（M2）**：
  - `src/IM/ios/NanoIM/Features/Agents/AgentsView.swift`（`AgentCreateView` 迁出 `Form {}`，清理 M1 保留的旧 `Form` 版 `AgentEditorFields`）
  - `src/IM/ios/NanoIM/Features/Agents/PersonalAgentManagementView.swift`（去 `Form` 化，并合并两条相邻指向同一 `AgentConfigView` 的冗余入口）
  - `src/IM/ios/NanoIM/Features/Agents/AgentChannelsView.swift`（列表、新增选择器、微信指引、飞书配置编辑）
  - `src/IM/ios/NanoIM/Features/Agents/AgentEventSourcesView.swift`
  - `src/IM/ios/NanoIM/Features/Agents/AgentPluginsView.swift`
  - `src/IM/ios/NanoIM/Features/Agents/AgentSkillsView.swift`（`AgentSkillsView` 与 `AgentCronView`，图表主色由硬编码 `.teal` 统一为 `NanoTheme.accent`）
- **「我的」二级管理与设置页面去系统 `Form` 化（M3）**：
  - `src/IM/ios/NanoIM/Features/Me/MeView.swift`（`preferences`、`myTeam`、`SettingsAccountView`）
  - `src/IM/ios/NanoIM/Features/Me/AccountSecuritySection.swift`
  - `src/IM/ios/NanoIM/Features/Me/SettingsNodesView.swift`（`SettingsNodeView`）
  - `src/IM/ios/NanoIM/Features/Me/ComputerUpdate.swift`（直接嵌入在 `SettingsNodeView` 内的 `ComputerUpdateSection` 及更新确认 sheet 迁出 `Section`/`Form`）
  - `src/IM/ios/NanoIM/Features/Me/NodeRuntimeSettingsView.swift`
  - `src/IM/ios/NanoIM/Features/Me/ModelServicesView.swift`（`ModelServicesNodesView` 与 `ModelServicesView`）
  - `src/IM/ios/NanoIM/Features/Me/SettingsCompanyView.swift`
  - `src/IM/ios/NanoIM/Features/Me/SettingsPoliciesView.swift`
  - 注：`Features/Me/SettingsPresentation.swift` 中的 `SettingsFeedback` / `SettingsLoading` 仍被范围外的 `SettingsBindingView.swift`（`Form {}`）使用，保持原样不破坏；M3 全部迁移页改用 `CrewdenFormKit` 新增的 `CrewdenFeedbackBanner` / `CrewdenLoadingCard`。

### 既有约束

1. **视觉与品牌红线**（[web-im-principles.md](../../../product/web-im-principles.md)）：Crewden 视觉风格为「活泼亲和」与「高信息密度，但保持清晰层级」；用户明确要求在「活泼亲和」「紧凑去大面积空白」与「专业克制」之间取得平衡（保留第一版原型的柔和品牌色块与角色气质，叠加第二版的紧凑高密度布局，避免系统 `Form` 的大段空白，也避免五颜六色玩具化）。
2. **原生业务与权限契约**（[ios-client.md](../../../specs/im/ios-client.md)）：
   - 保持全部原生 HTTPS API 契约与现有权限边界，不委托 WebView；
   - `AgentConfigView` 仅提供单一启停开关，不与启停按钮重复；PA（`personal == true`）名称保持只读且头卡使用 `personal: true` 角色形象；
   - `PersonalAgentManagementView` 展示当前主动筹划状态并可直达运行配置；运行配置内「主动筹划」与「任务图」特性必须保持同页依赖联动并共用主保存动作与 `CapabilityToast` 拦截反馈；
   - 表单正文可完整换行、字段保留清晰标签、每页保持明确主保存与未保存离开提醒（`nanoUnsavedChanges`），展开内容不修改导航标题；
   - 头像上传/移除不覆盖 `SettingsAccountView` 未保存草稿；离线只读、版本冲突核对与草稿保留能力不得退化。
3. **UI 自动化定位与无障碍契约**（`UITests/CrewdenParityUITests.swift`）：所有改版页面必须完整保留现有 `accessibilityIdentifier`、精确按钮标签和容器层级约定（详见下方「UI 回归与无障碍定位保留清单」）。
4. **架构红线**（[AGENTS.md](../../../../AGENTS.md)）：不引入第三方 UI 依赖，所有组件基于现有 SwiftUI（最低 iOS 26）与 `Assets.xcassets` 语义色板构建。

### 可复用能力

- **用**：`NanoTheme`（`Accent` / `SoftAccent` / `Canvas` / `Surface` / `Ink` / `Muted` / `Border`，另扩展 `NanoTheme.butter = Color("Butter")`）、`AvatarView` / `PortraitPreview`、`nanoRootTitle(_:)`、`nanoUnsavedChanges(_:)`、`NanoSearchField`、`ErrorNotice`、`CapabilityToast`、`CrewdenDestination`。
- **改**：提升 `assistantPaper(_:_:)` 至公共 UI 层；改造 `AgentLifecycleControls`（常驻 `.task` 轮询 + 无副文案时不渲染空行）、`AgentDeletionControl`（确认 sheet 去 `Form`）、`ChatPermissionCard`（明确主次按钮、一键直批、原地展开参数）、`AgentRoleEditor` 与 `AgentWorkerPolicySection`（迁为 `CrewdenSection` 卡片组件）。
- **不用**：系统 `Form {}` 与默认 `.insetGrouped` `List {}` 在上述 16 组业务管理页面中的使用；它们内置过大的 section 留白、过高的行默认间距与苹果系统设置观感，是本次“版面很空、退化成系统设置”的直接根因。

### 相关历史

- `feat-779-ios-crewden-parity`：建立了 Crewden iOS 一级门面（登录、聊天列表、助手详情头卡、我的首页）与 `NanoTheme` / `assistantPaper` 语义色板，但二级配置与管理页面沿用了早期 `feat-578-ios-app` 的原生 `Form`/`List`，造成“精装门面 + 毛坯后台”的割裂。
- `feat-850` / `feat-854`：新增 `NodeRuntimeSettingsView`、`AgentWorkerPolicyView`、`AccountSecuritySection`、`SettingsCompanyView` 邀请码与重置链接，同样落在原生 `Form`/`List` 中，本 unit 将其一并纳入统一紧凑卡片体系。

## 架构总览

```mermaid
flowchart TB
    subgraph UI["UI 公共组件层 (src/IM/ios/NanoIM/UI/)"]
        Theme["NanoTheme (+ butter) + assistantPaper<br/>(统一语义色板)"]
        Kit["CrewdenFormKit.swift (新增)<br/>Scroll页容器 / 紧凑卡片 / 行控件 / 反馈与加载卡 /<br/>分段胶囊 / 按钮样式 / 底部保存栏"]
    end

    subgraph M1Scope["M1: 基建 + 聊天按钮 + 方案 A 列表 + 助手配置完整闭环"]
        Perm["ChatPermissionCard & 聊天内嵌重试按钮"]
        ListA["AgentsView (方案 A 单列搭子名片 + 异步快捷开聊)"]
        Cfg["AgentConfigView + 工具特性/技能/心跳定时子页 +<br/>AgentRoleEditor + AgentWorkerPolicyView + AgentLifecycleView"]
    end

    subgraph M2Scope["M2 (P2 并行): 助手管理链条其余页面"]
        AS["AgentCreateView (并清理旧 AgentEditorFields) /<br/>PersonalAgentManagement / Channels /<br/>EventSources / Plugins / Skills & Cron"]
    end

    subgraph M3Scope["M3 (P2 并行): 我的设置链条全量页面"]
        MS["MeView(Settings & Team) / SettingsAccount & Security /<br/>SettingsNode & ComputerUpdate / NodeRuntime /<br/>ModelServices / SettingsCompany / SettingsPolicies"]
    end

    Theme --> Kit
    Kit --> Perm
    Kit --> ListA
    Kit --> Cfg
    Kit --> AS
    Kit --> MS
```

**Before → After**：
- **Before**：一级页面各自手写布局（`AgentsView` 裸 2 列小头像网格），二级管理页清一色用系统 `Form {}` / `List {}`，伴随大块留白、空行、`DisclosureGroup` 三层套娃和无框纯文字按钮。
- **After**：所有管理/配置页共享 `CrewdenFormKit`，以 `ScrollView + VStack` 精确控制 `10–12pt` 卡片间距与 `42–44pt` 紧凑行高，彻底消除系统 `Form` 大片空白；M1 先闭环包含 `AgentRoleEditor` / `AgentWorkerPolicyView` / `AgentLifecycleView` 在内的整条助手配置编译与渲染链路，随后 M2（`Features/Agents/`）与 M3（`Features/Me/`）文件范围完全正交、无写冲突并行推进。

## 关键决策

### 1. 用 `CrewdenFormKit`（基于 `ScrollView` + 轻卡片）替代系统 `Form` 与默认 `List`
- **结论**：**新增 `UI/CrewdenFormKit.swift` 作为所有管理/配置页面的统一容器与控件库，不再在目标业务设置页使用 SwiftUI `Form {}`；同时保留旧 `SettingsPresentation.swift` 与 M1 过渡期 `AgentEditorFields` 以免破坏尚未迁移的调用方。**
- **理由**：SwiftUI `Form` 在 iOS 上强制附带系统设置风格的宽 Section 间距、大圆角 inset 分组底色与不可控空行占位，无法满足「去除大面积空白」与 Crewden 品牌一致性要求。改用 `ScrollView` + 显式间距卡片后，留白、分隔线、深浅色对比度与交互式收起键盘全部完全可控。
- **拒绝备选**：继续保留 `Form` 仅微调 `.listSectionSpacing` —— 仍带有原装 iOS Settings 质感，且 `DisclosureGroup` 缩进、Picker 样式与空行行为受系统模板掣肘。
- **风险与对策**：失去 `Form` 自带行高兜底。对策是在 `CrewdenFormKit` 封装统一的 `minHeight: 44` 触控目标、`.contentShape(Rectangle())` 全行热区与 Dynamic Type 自适应折行（大字号下 `ViewThatFits` 自动从左右排布折为上下排布）。

### 2. 视觉平衡定调：「柔和品牌点缀 + 紧致专业密度」（融合 v1 活泼感与 v2 紧致度）
- **结论**：**保留柔和角色/品牌浅彩点缀（头卡 `assistantPaper`/`SoftAccent` 微染、3 色系克制图标徽章：`SoftAccent` 品牌紫、`NanoTheme.butter` 暖琥珀、`Canvas` 中性灰），同时严格执行 `10–12pt` 紧致卡片间距与紧凑行高，拒绝纯灰死气沉沉，也拒绝彩虹多色玩具化。**
- **理由**：用户明确否定过纯灰单色（“一下子死气沉沉了，或许还是上一版更活泼一点”），同时强调“去除大面积空白”“不要过于花哨，需要专业性体现”。将色彩聚焦在“角色身份卡 + 主按钮/聚焦态 + 三档语义微底色图标”上，正文与分组保持纯净 `Canvas` + `Surface` 高对比排版。
- **拒绝备选**：全灰线性图标（偏沉闷）或每行各配一种亮色马卡龙底色（偏花哨）。

### 3. 权限审批卡改「一键直批 + 原地展开参数 + 可选附带说明」
- **结论**：**`ChatPermissionCard` 将所有决策选项渲染为边界明确的 `CrewdenButtonStyle` 按钮（首个/允许类用实心品牌紫主按钮，拒绝/其他用描边或柔灰次按钮），点击即直接提交；点击卡片顶部「参数 ▾」原地展开格式化输入摘要（含「查看原始 JSON」二级入口）；仅点击底部次级「附带说明 ›」时才弹出轻量理由输入 sheet，并为卡片显式附加 `.textSelection(.disabled)`。**
- **理由**：旧版选项为无边框纯文字行且每次点击都强弹系统 `Form` sheet，既缺乏可点击感知又摩擦极高。一键直批保留原有 `/im/v1/conversations/{id}/permissions/{permId}` 契约（`reason: nil`），低频补充说明不丢失。
- **拒绝备选**：保留每次点击弹确认弹窗 —— 对高频终端/文件审批摩擦过大。
- **风险与对策**：按钮间留 `8pt` 间距且主次样式鲜明区分；提交中立即置禁用/加载态防重复提交，保留 `409` 冲突自动刷新。

### 4. 「助手」列表采用方案 A（单列紧凑搭子名片）+ 异步快捷开聊
- **结论**：**将 `AgentsView` 的团队助手从 2 列裸 `LazyVGrid` 改为 `CrewdenSection` 单列紧凑名片列表，每行由「左侧进详情 `NavigationLink`（44pt 柔和底块角色头像 + 在线点 + 名称 + 范围徽章 + 归属/电脑副标）」与「右侧快捷开聊 `Button`」两个兄弟视图组成；快捷开聊复用 `POST /im/v1/conversations` 并维护按 `openingChatAgentID` 隔离的加载禁用态与错误提示。**
- **理由**：`Contact` 不含 `conversation_id`，必须异步建/取私聊再调用 `onOpenChat(chat.id)`；采用兄弟视图且 `NavigationLink` 在前，既保证一键开聊不误触进详情，也严格兼容 `CrewdenParityUITests` 点击助手名进入 `AgentProfileView` 的既有断言。顶栏改用 `.nanoRootTitle` 与 `NanoTheme.canvas` 底色，与「任务」等入口统一。
- **拒绝备选**：双列彩色工位卡（用户已明确选方案 A）；把快捷开聊放进 `NavigationLink` label 内（会触发 SwiftUI 嵌套点击冲突）。

### 5. `AgentConfigView` 模块全量落点、能力子页拆分与 `CapabilityToast` 跨栈闭环
- **结论**：**将 `AgentConfigView` 重组为 6 个清晰紧凑的主页区块 + 4 格能力入口宫格，并把 `capabilityToast` 绑定与 `.capabilityToast($capabilityToast)` 同步挂载到推入的「工具与特性」「技能选择」子页上，彻底避免跨 `NavigationLink` 浮层不可见问题。**
- **主页完整落点**：
  1. **顶部一体化身份与启停卡 (`CrewdenHeroCard`)**：角色形象（`personal == true` 时使用 `personal: true` 的头像身份，非 PA 使用普通助手头像）、名称输入（`personal == true` 时保持 `.disabled(true)`）、简介输入、简洁设备在线状态与单一 `AgentLifecycleControls(..., configuration: true)` 开关；`AgentLifecycleControls` 将 `.task(id: scenePhase)` 固定在常驻外层容器上，仅在存在真实反馈文案时渲染副文本区，彻底消除空行且不中断 3 秒轮询。
  2. **离线/非最新配置提示卡 (`offlineDetails`)**：仅在 `settingsRead.source != "current"` 时展示 `AgentSettingsNotice`、已知模型、继承审批规则与可展开已报告能力。
  3. **协作范围与角色约定**：
     - 「协作范围」紧凑白卡：`CrewdenSegmentControl`（团队公开 / 项目级 / 私有；PA 仅两档）+ 精简后果说明，从私有放宽触发既有 `confirmScopeWiden` 确认；
     - 「角色约定」独立 `CrewdenSection`（`AgentRoleEditor`，M1 同步迁出 `Section`）：保留 `PUT .../role` 独立保存流、明确副标「单独保存，不依赖下方主配置保存」、`agent-role-content` 文本域与 `.crewdenSecondary`「保存角色约定」（`agent-role-save`），继续驱动 `roleHasUnsavedChanges` 返回拦截。
  4. **模型、审批与执行引擎卡片**：主模型选择器、推理强度、备用模型紧凑列表、操作审批（沿用电脑 · 继承规则 / CC / Codex），以及（仅 Global / PA 模式）`AgentWorkerPolicySection` 紧凑入口行（点入已迁出 `Form` 的 `AgentWorkerPolicyView`）。
  5. **能力与运行 `2×2` 紧致宫格（4 格完整定义）**：
     - **格 1 · 工具与特性**：主格显示已启用工具数与主动筹划状态；推入 `AgentToolsAndFeaturesView`，**同页承载「功能特性（含主动筹划 & 任务图依赖联动）」与「工具开关 + 搜索」**，接收 `@Binding var draft`、`@Binding var capabilityToast` 并挂载 `.capabilityToast($capabilityToast)`；
     - **格 2 · 技能选择**：主格显示默认全启用或禁用数；推入 `AgentSkillsPickerView`，按工作区/全局/兼容分组 + 搜索 + 全组启停，同样挂载 `.capabilityToast($capabilityToast)`；
     - **格 3 · 插件**：主格入口直接推入 `AgentPluginsView`（M2 完成其内部去 `List` 化）；
     - **格 4 · 心跳与定时**：主格入口推入 `AgentHeartbeatAndScheduleView`（上半区编辑随主 `AgentDraft` 保存的 `AgentHeartbeatFields`，下半区提供清晰卡片入口跳转独立异步管理的 `AgentCronView`「现有定时任务」，M2 完成 `AgentCronView` 内部去 `List` 化）。
  6. **底部辅助与危险操作紧凑卡**：可展开的「配置归属」（Agent ID / 版本 / 工作模式 / 工作目录）+ `.crewdenOutline`「提示词预览」按钮 + 状态/待确认重读/版本冲突核对卡 + 非 PA 且可删除时的 `AgentDeletionControl`（删除确认 sheet 在 M1 一并迁出 `Form {}`）。
- **子页与主页面保存闭环**：`AgentToolsAndFeaturesView`、`AgentSkillsPickerView` 与 `AgentHeartbeatAndScheduleView` 直接绑定主页面的 `@Binding var draft` 并接收 `dirty` / `canSave` / `onSave` / `onDiscard` 回调；当子页产生未保存改动时，子页底部同样呈现 `CrewdenSaveBar`（触发保存时委托主页面 `save()` 并正确承接 `confirmScopeWiden` / `conflicted` / `APIError.blocks` 回到主页面或本页浮层），用户也可以先返回主页面再统一保存。

## 接口与数据流

本 unit **不新增或修改任何后端 HTTP/WebSocket API 或数据模型字段**，所有页面继续复用既有 `IMClient` 方法、`GeneratedContracts`、`AgentDraft`、`SettingsAccountUpdate`、`ModelServicesState` 等既有状态与请求契约。

### `CrewdenFormKit.swift` 核心组件接口

| 组件 / 样式 | 职责 | 关键约束 |
|---|---|---|
| `NanoTheme.butter` + `assistantPaper(_:_:)` | 补充奶油黄主题色与公共角色浅彩底色函数 | 深浅色均取自 `Assets.xcassets` / 稳定 variant 映射 |
| `CrewdenFormPage<Content, Footer>` | 替代 `Form {}` 的紧凑滚动页面容器 | `NanoTheme.canvas` 底色、`16pt` 水平内边距、`12pt` 区块间距、`.scrollDismissesKeyboard(.interactively)`、可选底部 `safeAreaInset` 保存栏 |
| `CrewdenSection<Content>` | 紧凑圆角白卡分组 | `16pt` 圆角、`1pt` `NanoTheme.border` 描边、紧凑 `13pt` 顶部小标题与可选紧致底部说明；无空行占位 |
| `CrewdenHeroCard` | 活泼但克制的顶部身份/摘要卡 | 支持 `assistantPaper` / `SoftAccent` 柔和底色微染、`12–14pt` 紧凑内边距、零空行 |
| `CrewdenRow` / `CrewdenNavRow` / `CrewdenToggleRow` / `CrewdenFieldRow` | 统一紧凑表单行 | `minHeight: 44`、全行热区、三色系克制图标徽章（`.brand` / `.warm` / `.neutral`）、支持大字号 `ViewThatFits` 自动折行与完整文本换行；`CrewdenNavRow` 支持显式 `accessibilityLabel` 透传 |
| `CrewdenFeedbackBanner` / `CrewdenLoadingCard` | 替代 `SettingsFeedback` / `SettingsLoading` 的非 `Section` 反馈与加载卡 | 专供 M1/M2/M3 迁移后的非 `Form` 页面，不动 `SettingsPresentation.swift` 以兼容范围外的 `SettingsBindingView` |
| `CrewdenSegmentControl<Value>` | 2–3 档高频选项的紧凑胶囊分段器 | 用于协作范围、审计级别、任务/工作模式等 |
| `CrewdenButtonStyle` (`.primary` / `.secondary` / `.outline` / `.destructive` / `.compactChip`) | 全站统一按钮感 | 所有可执行动作具备明确背景/描边、按压态与禁用态，杜绝纯文字操作行 |
| `CrewdenSaveBar` | 吸底未保存变更操作条 | 仅在 `dirty` 时展示，支持自定义 `discardTitle`（默认 `L("放弃修改", "Discard changes")`）与 `saveTitle` |

### UI 回归与无障碍定位保留清单

为保证现有 `UITests/CrewdenParityUITests.swift` 及单测不因视觉重构回归，实施期必须保留以下精确契约：

| 页面 / 组件 | 必须保留的标识或结构 | 依据 |
|---|---|---|
| `AgentsView` | 个人助手入口保留 `accessibilityIdentifier("personal-agent-settings")`；团队助手单列行内，进详情 `NavigationLink` 与快捷开聊 `Button` 为兄弟视图且 `NavigationLink` 在前 | `CrewdenParityUITests.swift:78-82, 209` |
| `AgentRoleEditor` | 文本编辑区保留 `accessibilityIdentifier("agent-role-content")`，保存按钮保留 `accessibilityIdentifier("agent-role-save")` | `AgentRoleEditor.swift:60, 64` |
| `PersonalAgentManagementView` | 合并后的单一运行配置入口保留 `accessibilityIdentifier("pa-proactive-planning-row")`；排除会话折叠按钮标签以 `"排除的聊天"` 开头；会话开关保持整行宽原生 `Toggle` + `accessibilityIdentifier("pa-exclude-" + chat.id)`；保存按钮保持 `"保存排除范围"`，保存反馈保持 `"已保存"` | `CrewdenParityUITests.swift:209-226`、`PersonalAgentManagementView.swift:170, 197` |
| `MeView` 二级入口 | `CrewdenNavRow` 显式保留精确无障碍标签：`"个人资料与语言"`、`"模型服务"`、`"团队成员"`、`"退出登录"`（附加副标题不拼接进按钮主标签） | `CrewdenParityUITests.swift:51-52, 158, 339, 349` |
| `SettingsAccountView` | 保留 `textFields["显示名称"]`、按钮 `"更换头像"` / `"上传头像"` / `"移除头像"`，且 `CrewdenSaveBar` 放弃按钮文案保持 `"放弃修改"` | `CrewdenParityUITests.swift:353-384` |

### 权限审批一键直批流程

```mermaid
sequenceDiagram
    participant U as 用户
    participant C as ChatPermissionCard
    participant API as IMClient (/permissions/{id})
    participant Store as ChatStore

    U->>C: 点「参数 ▾」
    C-->>U: 原地展开命令/参数代码条（含「查看原始 JSON」二级入口）
    alt 高频一键直批
        U->>C: 点实心紫按钮「仅本次允许」或描边「暂不执行」
        C->>API: POST decision (reason: nil)
    else 低频附带说明
        U->>C: 点底部「附带说明 ›」→ 选选项并填理由 → 提交
        C->>API: POST decision (reason: text)
    end
    API-->>C: 200 OK / 409 Conflict
    C->>Store: 触发 refreshed() 同步权威状态
    C-->>U: 原位切换为「已提交，等待确认」或错误提示 + 清晰重试按钮
```

## 五端对齐矩阵

| 平台 | 处置方式 | 理由与验证投影 |
|---|---|---|
| `Web` | `platform-exempt` | 本 unit 为纯 iOS 原生 SwiftUI 前端视觉与表单体验重构，不涉及共享协议、Web 页面或 `src/IM/frontend` 改动 |
| `Desktop (macOS)` | `platform-exempt` | 主窗口复用 Web IM，本 unit 不涉及 Web 或 macOS 宿主改动 |
| `Desktop (Windows)` | `platform-exempt` | 同上，不涉及 Web 或 Windows 宿主改动 |
| `iOS` | `native-sync` | 本 unit 全部改动落在原生 SwiftUI 客户端（`src/IM/ios/NanoIM/`）；须在隔离 iOS 模拟器实测全部受影响页面（含浅色/深色模式、大字号与实际交互截图对照） |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | 不涉及 `apps/node` 逻辑、CLI 或配置协议改动 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 编组 1：代码与契约审查 | 1) `CrewdenFormKit` 与各页面重构是否保持既有 API/权限/草稿保护/冲突核对/离线只读语义无回归？2) `AgentLifecycleControls` 空行与常驻轮询、`CapabilityToast` 子页挂载、`PersonalAgentManagementView` 重复入口合并、`SettingsBindingView` 零破坏及 delta-spec 归并是否一致？ | `change-code-review`（实施完成后） | 审查完整 git diff、`./src/IM/ios/scripts/build.sh unit-test`、受影响的 `NanoIMJourney` UI 旅程测试结果与 `docs/changes/feat-868-ios-crewden-ui-polish/specs/im/ios-client.md` |
| 编组 2：iOS 真机体验与视觉审查 | 1) 聊天审批卡与同批重试入口是否彻底消除“无按钮感”且支持一键直批与原地看参数？2) 助手列表方案 A 与重做后的助手配置页、其余 15 组去 `Form` 页面是否做到「活泼亲和 + 紧凑无大面积空白 + 专业克制」？3) 浅色/深色模式与大字号下是否无裁切、重叠或空白行？ | `frontend-experience-review` + `product-journey-review`（合组共用同一隔离栈与临时 iPhone 模拟器现场，实施完成后） | 在隔离 `--profile daily` 栈 + 临时 iPhone 模拟器通过 `NanoIM` 交互构建与针对性 `NanoIMJourney` 回归实操全部目标页面，留存前后对照与深浅色截图 |

## 契约层增量 (delta-spec)

- **IM (`docs/specs/im/ios-client.md`)**：见 [specs/im/ios-client.md](specs/im/ios-client.md)。增量更新 `原生日常页面优先呈现任务内容与下一步`（保留既有 `创建与模型服务` 与 `工作与任务阅读` Scenario，新增聊天审批卡与助手列表方案 A Scenario，更新 `表单与完整阅读`）及 `iPhone 可完成首次交办与个人助手专属管理`（保留既有 `首次设置与恢复` Scenario，更新一级个人助手设置页收口为单一入口并保留主动筹划状态显示）。
- **Personal Assistant / Channels / Node**：`no spec delta`（本 unit 不改变任何跨包契约、协议字段或服务端/节点行为）。

## 风险与回退

1. **风险：16 组页面改动面广，个别表单可能遗漏既有边缘态（离线只读、版本冲突、未保存离开确认、密码/邀请码校验）或破坏既有 UI 测试定位。**
   - **缓解**：拆分为 M1（样板 + 组件库 + 助手配置完整依赖）→ M2（助手侧其余页）与 M3（我的侧）分批迁移；严格执行「UI 回归与无障碍定位保留清单」，并在 M2/M3 跑通对应的 `CrewdenParityUITests` 用例。
2. **风险：视觉密度收紧后，大动态字号（Accessibility Dynamic Type）下左右排布行可能挤压截断。**
   - **缓解**：在 `CrewdenRow` / `CrewdenNavRow` 与 `AgentsView` 名片行中内置 `ViewThatFits` 或 `dynamicTypeSize.isAccessibilitySize` 自动纵排回退，并在 iOS 模拟器验收覆盖大字号检查。
3. **风险：拆分能力子页后用户忘记回主页面保存，或 `CapabilityToast` 跨导航栈丢失。**
   - **缓解**：子页直接挂载 `.capabilityToast($capabilityToast)` 并在 `dirty` 时呈现共享 `CrewdenSaveBar`，保存与冲突状态回流主页面处理。
4. **回退方案**：纯客户端 SwiftUI 视图变更，无数据存储或协议迁移，任意阶段均可按 commit/PR 整体回退，零数据兼容性风险。

## 一次性部署迁移

无。

## Runbook for Reviewer

| 服务 / 资源 | 停止 / 回收命令 | 启动 / 准备命令 | 健康检查 |
|---|---|---|---|
| 隔离 E2E 栈（IM + Gateway） | `./scripts/e2e-down.sh --wt "$WT_ROOT" && rm -rf "$WT_ROOT"` | `WT_ROOT="$(mktemp -d /tmp/nano-e2e-868.XXXXXX)" && PATH="$PWD/.venv/bin:$PATH" ./scripts/e2e-up.sh --profile daily --wt "$WT_ROOT"` | `source "$WT_ROOT/.e2e-ports.env" && curl -fsS "$IM_URL/healthz"` |
| 独占临时 iPhone 模拟器 | `DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer xcrun simctl shutdown "$SIM_UDID" && xcrun simctl delete "$SIM_UDID"` | `export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer && SIM_UDID="$(xcrun simctl create "NanoReview-868-$(date +%s)" "com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro" "com.apple.CoreSimulator.SimRuntime.iOS-26-4")" && xcrun simctl boot "$SIM_UDID" && xcrun simctl bootstatus "$SIM_UDID" -b` | `xcrun simctl list devices booted \| grep "$SIM_UDID"` |
| iOS 交互客户端构建与启动（手动视觉/体验验收） | 回收独占构建目录：`rm -rf /tmp/nano-ios-868` | `NANO_IOS_BUILD_ROOT=/tmp/nano-ios-868 ./src/IM/ios/scripts/build.sh build && xcrun simctl install "$SIM_UDID" /tmp/nano-ios-868/Build/Products/Debug-iphonesimulator/NanoIM.app && SIMCTL_CHILD_NANO_IM_BASE_URL="$IM_URL" xcrun simctl launch "$SIM_UDID" win.nanoim.ios` | 模拟器拉起 Crewden 登录页并可用 `nano` / `nano1234` 正常登录 |
| iOS 单元测试与 UI 旅程回归 | 回收测试构建目录：`rm -rf /tmp/nano-ios-868-journey` | 单测：`NANO_IOS_BUILD_ROOT=/tmp/nano-ios-868 NANO_IOS_SIMULATOR_ID="$SIM_UDID" ./src/IM/ios/scripts/build.sh unit-test`<br>UI 旅程：按 `src/IM/ios/README.md` 构建 `NanoIMJourney` 并以注入 `$IM_URL` 的 `.xctestrun` 运行 `CrewdenParityUITests` 目标用例（`testDailyNavigation` / `testBrowseGroupDetailsAndPersonalSpace` / `testManagePersonalAssistantExclusions` / `testManageHumanProfilePhotoAndVerifyTeamSurfaces`） | `xcodebuild` 退出码 0，0 失败 |

**Review 驱动方式**：
1. 先用 `NanoIM` 交互构建登录 `nano` / `nano1234`，并按下方非空夹具指引在 `$WT_ROOT` 隔离环境准备样本数据：
   - **待决权限审批卡**：通过 `POST $IM_URL/im/v1/conversations` 创建与 `daily-product` 的私聊，再向隔离库 `$WT_ROOT/data/im_service.sqlite3` 的 `messages` 表插入一条带 `permission_request_json`（`status: "pending"`、`tool_name: "bash"`、含 2 个选项）的 Agent 消息，验证一键直批、原地展开参数与附带说明入口；
   - **非空管理态样本**：通过现有 UI 或 `$IM_URL` 接口创建 1 条注册邀请码（`POST /im/v1/company/invites`）、打开飞书通道编辑表单与模型服务编辑页、进入 `daily-product` 的助手设置与工具/技能/心跳子页，验证全部非空/空态卡片密度与按钮清晰度；
2. 切换模拟器浅色/深色外观（`xcrun simctl ui "$SIM_UDID" appearance dark|light`）与较大动态字号，依次截图核验聊天审批卡、助手单列列表、助手配置与能力子页、PA 设置、创建助手及「我的」全部设置页；
3. 跑通 `unit-test` 与上述 `CrewdenParityUITests` 目标用例确认零回归，最后按表格命令完整回收 `$WT_ROOT`、`$SIM_UDID` 及 `/tmp/nano-ios-868*`。

**验收前置**：本机已安装 Xcode 26.4.1+ 与 iOS 26.4 模拟器运行时，已执行过 `pnpm build` 与 `npm --prefix src/IM/frontend ci`；无需真实外部 LLM 或生产凭据。

## Milestones

> 拆分依据：M1 交付共享基建 `CrewdenFormKit` 与最高频核心体验（聊天无按钮感 + 方案 A 助手列表 + 包含全部直接内嵌依赖 `AgentRoleEditor` / `AgentWorkerPolicyView` / `AgentLifecycleView` 在内的助手配置完整闭环），可直接验证整套「活泼 + 紧致 + 专业」视觉体系是否成立；随后 M2（`Features/Agents/`）与 M3（`Features/Me/`）文件范围完全正交、无写冲突，可并行实施与分批验证。

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 公共紧致卡片组件、聊天按钮感修复、方案 A 助手列表与助手配置完整重做 | — | P1 | `UI/CrewdenFormKit.swift`（新增）、`Features/Chat/ChatMessageView.swift`、`Features/Chat/ConversationView.swift`、`Features/Chat/ChatListView.swift`、`Features/Agents/AgentsView.swift`（`AgentsView` + 移除私有 `assistantPaper`）、`Features/Agents/AgentConfigView.swift`（新主页面 + 能力/心跳子页，保留旧 `AgentEditorFields` 兼容 `AgentCreateView`）、`Features/Agents/AgentLifecycleView.swift`（常驻轮询去空行 + `AgentDeletionControl` sheet 去 `Form`）、`Features/Agents/AgentRoleEditor.swift`、`Features/Agents/AgentWorkerPolicyView.swift`、相关单测 | **`[reviewer]`** 1) 聊天审批卡呈现明确主次按钮、支持原地展开参数与一键提交（保留附带说明入口），只读/已处理态准确，聊天内提案取消与各类重试入口均为清晰按钮；2) 「助手」页为紧凑单列搭子名片，支持异步快捷直聊（含防连点与错误提示）、点击进详情与搜索空态；3) 助手配置页无系统 `Form` 大片空白、无重复名称与空行，角色约定独立保存、后台执行引擎、配置归属、离线能力、提示词预览与永久删除落点完整；工具与特性、技能选择、插件、心跳与定时呈 `2×2` 入口宫格，推入子页内「主动筹划 ↔ 任务图」依赖拦截浮层 (`CapabilityToast`) 正常显示且与主保存闭环一致。<br>**`[worker]`** 1) `CrewdenFormKit` 支持浅/深色模式与大字号折行，并严格保持 `R1-W1` 无障碍标识清单；2) `./src/IM/ios/scripts/build.sh unit-test` 全绿且 `build.sh build` 模拟器构建通过；3) 留存 iPhone 模拟器实机截图（浅色 + 深色）覆盖聊天审批卡、助手列表与助手配置主/子页，自查无大面积空白与控件裁切。 |
| M2 | 助手管理链条其余页面去系统表单化 | M1 | P2 | `Features/Agents/AgentsView.swift`（`AgentCreateView` 去 `Form` 化）、`Features/Agents/AgentConfigView.swift`（清理不再使用的旧 `Form` 版 `AgentEditorFields`）、`Features/Agents/PersonalAgentManagementView.swift`、`Features/Agents/AgentChannelsView.swift`、`Features/Agents/AgentEventSourcesView.swift`、`Features/Agents/AgentPluginsView.swift`、`Features/Agents/AgentSkillsView.swift`（含 `AgentCronView`） | **`[reviewer]`** 新建助手、个人助手设置（冗余入口合并为一个并保留 `pa-proactive-planning-row` 与主动筹划状态）、外部通道与飞书配置、外部事件源、插件管理、技能使用（图表改用 `NanoTheme.accent`）与定时任务全部迁移至统一紧凑活泼卡片体系，无系统 `Form` 大空白和纯文字主按钮，既有校验、离线只读与增删改语义完整一致。<br>**`[worker]`** 1) 上述文件不再使用系统 `Form {}` 或默认分组 `List {}`；2) `unit-test` 与 `NanoIMJourney` 中 `testDailyNavigation`、`testManagePersonalAssistantExclusions` 通过；3) 留存新建助手、PA 设置、通道/插件/技能页模拟器截图并完成视觉密度自查。 |
| M3 | 「我的」二级管理与设置页面去系统表单化 | M1 | P2 | `Features/Me/MeView.swift`（`preferences` / `myTeam` / `SettingsAccountView`）、`Features/Me/AccountSecuritySection.swift`、`Features/Me/SettingsNodesView.swift`（`SettingsNodeView`）、`Features/Me/ComputerUpdate.swift`、`Features/Me/NodeRuntimeSettingsView.swift`、`Features/Me/ModelServicesView.swift`、`Features/Me/SettingsCompanyView.swift`、`Features/Me/SettingsPoliciesView.swift` | **`[reviewer]`** 「我的」下设置入口、个人资料与语言（头像上传/移除不覆盖草稿、账号安全）、我的电脑详情与电脑端更新卡、后台执行引擎与审批模型、模型服务（选设备/列表/编辑/冲突核对）、我的团队入口、团队成员（审批/停用/重置链接/邀请码）与团队设置全部统一为紧凑活泼卡片体系，消除大面积留白与系统设置观感，既有读写权限与保存校验无回归，且范围外的 `SettingsBindingView` 零破坏。<br>**`[worker]`** 1) 上述文件不再使用系统 `Form {}` 或默认分组 `List {}`（统一改用 `CrewdenFeedbackBanner` / `CrewdenLoadingCard`）；2) `unit-test`（含 `SettingsContractsTests` / `ModelServiceContractsTests`）与 `NanoIMJourney` 中 `testBrowseGroupDetailsAndPersonalSpace`、`testManageHumanProfilePhotoAndVerifyTeamSurfaces` 通过；3) 留存个人资料、电脑详情与更新/引擎、模型服务、团队成员/策略模拟器截图（含深色模式校验）。 |
