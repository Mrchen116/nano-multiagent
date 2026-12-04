# Design Review: feat-868-ios-crewden-ui-polish

## Round 1

### Metadata

- **Reviewer**: independent Gate 2 design reviewer (`change-design-reviewer` + `frontend-experience-review` design mode, subagent `4095afa2-6279-4cf9-865f-374f17d8abc5`)
- **review_mode**: `full`
- **mode_reason**: Round 1 首次全量审查，覆盖 `spec.md`、`design.md`、`specs/im/ios-client.md`、Milestone 骨架及 `src/IM/ios/NanoIM/` 真实代码核对。
- **started_at**: `2026-12-05T00:27:18+09:00`
- **completed_at**: `2026-12-05T00:34:30+09:00`
- **duration**: `~7m`

### Verdict

**Issues Found (`Changes Requested`)** — **4 CRITICAL / 3 WARNING**（另有 2 条非阻塞 Recommendations）

---

### Coverage 与证据

本轮按 `full` 模式逐项核对 `docs/changes/feat-868-ios-crewden-ui-polish/` 全部产物与真实代码：

1. **现状断言与代码落点核对**：
   - 核对 `src/IM/ios/NanoIM.xcodeproj/project.pbxproj`：项目采用 `PBXFileSystemSynchronizedRootGroup`，新增 `src/IM/ios/NanoIM/UI/CrewdenFormKit.swift` 自动纳入编译，无需手改 pbxproj。
   - 核对 `src/IM/ios/NanoIM/` 全量 `Form {` / `List {` 分布与视图组装树：
     - **确认成立**：`AgentsView` 为两列裸 `LazyVGrid`，`AgentConfigView` 顶部重复展示名称且 `AgentLifecycleControls`（`AgentLifecycleView.swift:137-153`）无状态文案时渲染空 `VStack` 造成多余空行，`PersonalAgentManagementView.swift:151-174` 存在两条相邻指向同一 `AgentConfigView(personal: true)` 的 `NavigationLink`，`ChatPermissionCard`（`ChatMessageView.swift:353-370`）以无边框纯文字按钮+强弹 `Form` sheet 承接决策，`AgentSkillsView.swift:92` 图表硬编码 `.teal`。
     - **发现缺口**：
       - M1/M2 边界存在真实代码耦合与渲染/编译断裂（`R1-C1`）；
       - M3 漏列直接嵌在 `SettingsNodeView` 与 5 个设置页内的 `Section {}` 视图文件 `SettingsPresentation.swift` 与 `ComputerUpdate.swift`（`R1-C3`）；
       - `NanoTheme`（`UI/CommonViews.swift:37-45`）未定义 `butter` 静态属性（全仓用 `Color("Butter")`，`Assets.xcassets/Butter.colorset` 已具备深浅色变体）；`assistantPaper(_:_:)` 为 `AgentsView.swift:148` 的 `private func`。
2. **关键决策、架构边界与职责复用**：
   - 新增 `UI/CrewdenFormKit.swift` 统一替代管理/配置页中的 SwiftUI `Form {}` / 分组 `List {}`：方向合理，不引入第三方依赖，不改动后端/Node/Web/Desktop，完全满足 `AGENTS.md` 架构红线。
   - 依赖与复用核查：`ChatPermissionCard` 一键直批 + 原地展开参数 + 可选附带说明 sheet 复用既有 `/im/v1/conversations/{id}/permissions/{permId}` 契约，闭合完整；但 `AgentsView` 方案 A 快捷开聊缺少异步建会话数据流与防连点状态（`R1-W2`），`AgentConfigView` 拆分能力子页存在 `CapabilityToast` 跨导航栈丢失与信息落点未收口缺陷（`R1-C2`），`AgentLifecycleControls` 去空行存在 `.task` 轮询卸载风险（`R1-W2`）。
3. **用户约束、无障碍标识与 UI 回归契约**：
   - 核对 `src/IM/ios/UITests/CrewdenParityUITests.swift` 及全仓 `accessibilityIdentifier`：发现 `CrewdenSaveBar`（「放弃」vs `"放弃修改"`）、`MeView` 精确按钮匹配（`"个人资料与语言"` / `"模型服务"` / `"团队成员"` / `"退出登录"`）、`PersonalAgentManagementView`（`"pa-proactive-planning-row"` / `"排除的聊天"` / `"pa-exclude-*"` / `"保存排除范围"` / `"已保存"`）、`AgentsView` 行内 `NavigationLink` 顺序及 `SettingsAccountView` 文本框/头像按钮标签存在多处高风险冲突，方案尚未收口保护约束（`R1-W1`）。
4. **前端体验设计审查（Design Mode + 原型边界）**：
   - **原型边界**：按 `frontend-experience-review` 规则，iOS 原生界面默认跳过 HTML 原型，且用户已在澄清阶段确认方案 A（单列搭子名片）与「活泼亲和 + 紧凑无大面积空白 + 专业克制」定调，无需新增 `prototype.html`。
   - **信息组织与交互完整度**：聊天审批卡与全站视觉平衡定调清晰；但 `AgentConfigView` 主页模块落点（`2×2` 宫格第 4 格、`AgentWorkerPolicySection`、`AgentRoleEditor` 独立保存流、`配置归属`、离线能力、永久删除）与子页保存反馈闭环尚未交代清楚（`R1-C2`）。
5. **契约层增量（`specs/im/ios-client.md`）**：
   - 目标锚定 `docs/specs/im/ios-client.md` 正确，且 `python3 scripts/docs_check.py` 对本 unit 0 报错。
   - **发现缺陷**：`MODIFIED Requirements` 下的两个 Requirement 合计漏掉了 3 条仍适用的 canonical Scenario（`R1-C4`），按归并规则会误删长期契约。
6. **五端对齐矩阵 & 本次审查安排 & Runbook & Milestone 骨架**：
   - `M1/.gitkeep`、`M2/.gitkeep`、`M3/.gitkeep` 均已就位。
   - `## 五端对齐矩阵` 完整准确，经 `scripts/check_platform_parity.py --head-ref unit/feat-868-ios-crewden-ui-polish` 验证通过。
   - `## 本次审查安排` 编组合并合理（纯 iOS 前端视图重构，不涉及随包内置 Skills，无需 `agent-context-review`）；建议在代码/体验验收中补充 `CrewdenParityUITests` 目标用例（`R1-R1`）。
   - **并行冲突核查（M2 vs M3）**：M2（`Features/Agents/`）与 M3（`Features/Me/`，含补齐的 `SettingsPresentation.swift` 与 `ComputerUpdate.swift`）无共享写文件，并行分组 `P2` 无写冲突；但 **M1 → M2** 存在未闭合的编译/渲染耦合（`R1-C1`）。
   - **Runbook for Reviewer**：`$IM_URL/healthz` 已核实存在（`apps/im-server/src/server.ts:404`），但将 `NanoIMJourney`（XCUITest scheme）误作手动交互验证入口、缺少 `$SIM_UDID` 创建命令及待决权限卡/非空管理态数据构造指引（`R1-W3`）。

---

### 历史问题闭环

无（Round 1）。

---

### Issues

#### `R1-C1` [CRITICAL] M1 与 M2 的组件边界存在真实渲染与编译断裂（`AgentConfigView` ↔ `AgentRoleEditor` / `AgentWorkerPolicyView` / `AgentCreateView`）

- **位置**：`design.md`「现状分析 → 涉及范围」「可复用能力」「关键决策 5」「Milestones (M1 / M2)」
- **证据**：
  1. `AgentConfigView.swift`（划归 M1）直接嵌入 `AgentRoleEditor`（`Features/Agents/AgentRoleEditor.swift:52`，主体为 SwiftUI `Section`），并通过 `AgentEditorFields`（`AgentConfigView.swift:385`）直接嵌入 `AgentWorkerPolicySection`（`Features/Agents/AgentWorkerPolicyView.swift:33`，主体为 SwiftUI `Section`）。但 `AgentRoleEditor.swift` 与 `AgentWorkerPolicyView.swift` 均划归 M2。
  2. `AgentCreateView`（`Features/Agents/AgentsView.swift:312, 376, 387`，划归 M2）仍在 `Form {}` 中调用 `AgentEditorFields` 两次；而 `design.md`「可复用能力」要求在 M1 改造 `AgentEditorFields` 为紧凑主卡与能力子页组件以服务 `AgentConfigView`。
  3. 决策 5 还将「心跳与定时」合为 `AgentConfigView` 子页，但 `AgentCronView` 位于 `Features/Agents/AgentSkillsView.swift:98`（划归 M2）；同时 `assistantPaper(_:_:)` 当前是 `AgentsView.swift:148` 的 `private func`，供 `AgentConfigView` / `CrewdenFormKit` 复用需提升作用域。
- **未修后果**：
  - 若 M1 改造 `AgentEditorFields` 为非 `Form` 卡片组件，仍在 `Form {}` 中的 `AgentCreateView` 将立即编译失败或出现 `Form` 行内套娃卡片回归；
  - 若 M1 不动 `AgentRoleEditor.swift` 与 `AgentWorkerPolicyView.swift`，`AgentConfigView` 迁入 `CrewdenFormPage`（`ScrollView + VStack`）后将直接渲染出两个无卡片底色、无边框、裸文本按钮的残缺 SwiftUI `Section`，无法满足 M1 退出标准与 `spec.md` 场景 3。
- **修改建议**：
  - 将 `AgentRoleEditor.swift` 与 `AgentWorkerPolicySection`（或整个 `AgentWorkerPolicyView.swift`）移入 M1；
  - 明确 M1 期间 `AgentEditorFields` 的兼容策略（例如将 `AgentConfigView` 拆出独立紧凑视图并保持旧 `AgentEditorFields` 供 `AgentCreateView` 在 M2 迁移，或将 `AgentCreateView` 同步纳入 M1 并清理旧 `AgentEditorFields`）；
  - 明确 `assistantPaper(_:_:)` 移至公共 UI 层（如 `CrewdenFormKit.swift` 或 `AssistantPortrait.swift`），并厘清 `AgentConfigView` 跳转 `AgentCronView` 在 M1/M2 的衔接方式。

#### `R1-C2` [CRITICAL] `AgentConfigView` 能力子页拆分导致 `CapabilityToast` 失效，且主页模块落点与保存闭环未收口

- **位置**：`design.md`「关键决策 5」「接口与数据流」「Milestones (M1)」
- **证据**：
  1. **能力依赖拦截浮层跨栈不可见**：`CapabilityToastModifier`（`Features/Agents/CapabilityToast.swift:10-44`）依赖当前视图树内的 `PreferenceKey`（`CapabilityAnchors`）与 `.overlayPreferenceValue`。原实现将 `.capabilityToast($capabilityToast)` 挂在 `AgentConfigView`（`AgentConfigView.swift:130`）。将「工具与特性（含主动筹划 & 任务图）」与「技能选择」通过 `NavigationLink` 推入二级子页后，子页的 `capabilityAnchor` 无法透传给被覆盖的父页，用户在子页触发「主动筹划 ↔ 任务图」依赖拦截或工具占用拦截时将完全看不到 `CapabilityToast` 浮层。
  2. **主页模块与既有功能落点缺失**：
     - 决策 5 写“能力与运行 `2×2` 紧致入口宫格”，正文仅列 3 个子页（「工具与特性」「技能选择」「心跳与定时」），未说明第 4 格是否为「插件」（`AgentPluginsView`）；
     - 未说明 `AgentWorkerPolicySection`（Global/PA 后台执行引擎与模型）、`配置归属`（Agent ID / 版本 / 工作模式 / 工作目录）、`offlineDetails`（离线已报告模型/审批规则/能力）、`提示词预览` 与 `AgentDeletionControl`（停用后永久删除入口）在重做后的主页落点；
     - `AgentRoleEditor` 使用独立 API（`PUT .../role`）、独立保存按钮（`agent-role-save`）和独立 `roleHasUnsavedChanges` 冲突态，不走 `AgentDraft` 主保存，方案未交代它如何与「协作范围」同处“协作与角色卡”而不混淆保存语义；
     - `AgentHeartbeatFields` 编辑 `AgentDraft`（随主配置保存），而 `AgentCronView` 是独立异步列表与删除页，合并为“心跳与定时”子页时的导航/保存边界未定义；
     - `personal == true`（PA）时 `display_name` 必须保持 `.disabled(personal)` 且头卡头像须使用 `personal: true`（不可误用固定 `personal: false` 的 `AvatarIdentity.created`）；
     - 用户在能力子页修改 `@Binding var draft` 后，子页顶栏并非 `AgentConfigView` 工具栏，方案未说明子页内是否呈现“未保存提示/共用保存 bar”以及触发 `confirmScopeWiden` / `conflicted` 时如何承接。
- **未修后果**：实施阶段极易造成能力依赖拦截静默失效（直接违反 `spec.md` 与 `ios-client.md` 契约）、PA 名称/头像出错、或插件/执行引擎/删除/角色约定独立保存等入口被误删或体验割裂。
- **修改建议**：
  - 明确向「工具与特性」「技能选择」子页传递 `@Binding var capabilityToast: CapabilityToastMessage?` 并在子页自身挂载 `.capabilityToast($capabilityToast)`（同时保留父页挂载以承接保存时服务端 `APIError.blocks`）；
  - 逐一写清 `AgentConfigView` 主页全部区块的归属（`2×2` 四格定义、`AgentWorkerPolicySection`、`AgentRoleEditor` 独立保存块、`配置归属`、`offlineDetails`、`提示词预览`、`AgentDeletionControl`、PA 名称只读与头像解析）以及子页编辑后的保存引导/回调闭环。

#### `R1-C3` [CRITICAL] M3 漏列直接嵌入在目标页中的 `Section {}` 共享文件（`SettingsPresentation.swift`、`ComputerUpdate.swift`）

- **位置**：`design.md`「现状分析 → 涉及范围」「Milestones (M3)」
- **证据**：
  1. `src/IM/ios/NanoIM/Features/Me/SettingsPresentation.swift:47-67` 中的 `SettingsFeedback` 和 `SettingsLoading` 均返回 SwiftUI `Section { ... }`，被 M3 中的 5 个页面调用（`MeView.swift:203,258`、`SettingsNodesView.swift:106`、`NodeRuntimeSettingsView.swift:26`、`SettingsCompanyView.swift:27`、`SettingsPoliciesView.swift:18,41`），**同时也被不在 M3 范围的 `SettingsBindingView.swift:37`（`Form {}`）调用**。
  2. `src/IM/ios/NanoIM/Features/Me/ComputerUpdate.swift:27-54` 中的 `ComputerUpdateSection` 直接嵌入在 M3 的 `SettingsNodeView`（`SettingsNodesView.swift:133`）内，其 `body` 返回 SwiftUI `Section(L("电脑端更新", "Computer updates")) { ... }` 及无样式文本按钮。
  3. 上述两文件均未列入 `design.md` 涉及范围或 M3 范围。
- **未修后果**：M3 迁出 `Form {}`/`List {}` 后，`SettingsNodeView` 的更新区以及 5 个页面的错误/成功/加载反馈会退化为 `VStack` 内裸露的无卡片 `Section` 与无边框文字按钮；若 worker 擅自就地修改 `SettingsFeedback` 改为卡片，又会破坏仍在 `Form {}` 中的 `SettingsBindingView.swift`。
- **修改建议**：
  - 将 `Features/Me/ComputerUpdate.swift`（`ComputerUpdateSection`）纳入 M3 范围；
  - 明确 M3 页面的错误/成功/加载反馈由 `CrewdenFormKit` 提供的新组件（如 `CrewdenFeedbackCard` / `CrewdenLoadingCard`）承接以保持 `SettingsBindingView` 零破坏，或在 M3 同步纳入 `SettingsPresentation.swift` 与 `SettingsBindingView.swift` 的兼容处理。

#### `R1-C4` [CRITICAL] `delta-spec`（`specs/im/ios-client.md`）的 `MODIFIED Requirements` 遗漏 3 条仍适用的 canonical Scenario

- **位置**：`docs/changes/feat-868-ios-crewden-ui-polish/specs/im/ios-client.md:5-34`（对照 `docs/specs/im/ios-client.md:257-306`）
- **证据**：
  1. canonical spec 中 `### Requirement: 原生日常页面优先呈现任务内容与下一步` 原有 3 条 Scenario（`创建与模型服务`、`工作与任务阅读`、`表单与完整阅读`）；本 unit 的 `MODIFIED Requirements` 仅写了 2 条新增 Scenario 和改写后的 `表单与完整阅读`，漏掉了仍适用的 `创建与模型服务` 与 `工作与任务阅读`。
  2. canonical spec 中 `### Requirement: iPhone 可完成首次交办与个人助手专属管理` 原有 2 条 Scenario（`首次设置与恢复`、`主人调整观察、联系人限制与主动筹划及历史私聊只读说明`）；本 unit 的 `MODIFIED Requirements` 漏掉了仍适用的 `首次设置与恢复`。
- **未修后果**：按 `MODIFIED Requirements` 整节替换归并至 `docs/specs/im/ios-client.md` 时，上述 3 条核心既有契约（助手三档权限与私密群联动、任务焦点台与长线目标、PA 首次引导与恢复）将被误删。
- **修改建议**：在 `docs/changes/feat-868-ios-crewden-ui-polish/specs/im/ios-client.md` 的两个 `MODIFIED` Requirement 下完整保留上述 3 条未变更的既有 Scenario（参考 `docs/changes/archive/feat-803-agent-project-permission-scope/specs/im/ios-client.md`）。

#### `R1-W1` [WARNING] 多处 UI 改版与 `CrewdenParityUITests` 既有定位契约冲突，设计未明确保留清单

- **位置**：`design.md`「关键决策 4」「接口与数据流」「风险与回退 1」「Milestones (M1/M2/M3)」
- **证据**：对照 `src/IM/ios/UITests/CrewdenParityUITests.swift` 及源码标识符：
  1. `design.md:128,144` 将 `CrewdenSaveBar` 放弃按钮定义为「放弃」，但 `CrewdenParityUITests.swift:376` 在 `SettingsAccountView` 精确查询 `app.buttons["放弃修改"]`；
  2. `CrewdenParityUITests.swift:51-52, 158, 339, 349` 在 `MeView` 二级页精确匹配 `app.buttons["个人资料与语言"]`、`app.buttons["模型服务"]`、`app.buttons["团队成员"]`、`app.buttons["退出登录"]`；若 `CrewdenNavRow` 为这些行追加副标题而未显式设置 `.accessibilityLabel`，SwiftUI 会拼接文本导致精确匹配失败；
  3. `CrewdenParityUITests.swift:353-384` 在 `SettingsAccountView` 精确匹配 `app.textFields["显示名称"]`、`app.buttons["更换头像"]`、`app.buttons["移除头像"]`、`app.buttons["上传头像"]`；
  4. `PersonalAgentManagementView.swift:170,197` 与 `CrewdenParityUITests.swift:209-225` 依赖 `personal-agent-settings`、`pa-proactive-planning-row`（合并冗余入口后须保留）、`label BEGINSWITH "排除的聊天"` 按钮、`pa-exclude-<chatID>` 整行宽原生 `Toggle`（`dx: 0.91` 点击）、`app.buttons["保存排除范围"]` 与 `app.staticTexts["已保存"]`；
  5. `CrewdenParityUITests.swift:78-82` 在 `AgentsView` 点击 `app.buttons.containing(label CONTAINS agentName).firstMatch` 并断言进入 `AgentProfileView`（出现 `"发消息"`），要求方案 A 卡片内「进详情 `NavigationLink`」与「快捷开聊 `Button`」为兄弟视图且详情链接在前；
  6. `AgentRoleEditor.swift:60,64` 带有 `agent-role-content` 与 `agent-role-save`。
- **未修后果**：实施者按统一组件改写按钮标签或卡片层次后，现有 `CrewdenParityUITests` 套件将出现多条失败并引发返工。
- **修改建议**：在 `design.md`「接口与数据流」或「既有约束」中列出上述需保持兼容的 `accessibilityIdentifier` / 精确交互标签清单，并让 `CrewdenSaveBar` 支持可配置放弃按钮文案（或 `SettingsAccountView` 传入 `"放弃修改"`）。

#### `R1-W2` [WARNING] `AgentsView` 快捷开聊缺少异步建会话状态闭合；`AgentLifecycleControls` 去空行存在轮询任务卸载隐患

- **位置**：`design.md`「现状分析 → 涉及范围」「关键决策 4」「Milestones (M1)」
- **证据**：
  1. `Contact`（`Client/CommonModels.swift:3-23`）不含 `conversation_id` 字段，团队助手开聊必须像 `AgentProfileView.openChat()`（`AgentsView.swift:260-267`）一样异步 `POST /im/v1/conversations` 后再调用 `onOpenChat(chat.id)`。`design.md` 未定义 `AgentsView` 快捷开聊按钮的请求中禁用/加载态（防重复点击）与失败错误展示位置。
  2. `AgentLifecycleControls`（`AgentLifecycleView.swift:137-153`）之所以在 `Form` 中产生空行，是因为其无条件渲染了承载 `.task(id: scenePhase)` 3 秒轮询的 `VStack`。若直接加 `if hasFeedback` 条件跳过该 `VStack` 而未将 `.task(id: scenePhase)` 迁移到常驻容器，会导致正常启用状态下完全停止轮询 `/lifecycle`。此外，`AgentLifecycleView.swift:298` 的永久删除确认 sheet 也使用 `Form {}`，需明确在 M1 一并迁移。
- **未修后果**：M1 可能出现快捷开聊连点发重/失败无反馈，或 `AgentLifecycleControls` 静默丢失生命周期状态同步。
- **修改建议**：在决策 4 补充 `AgentsView` 快捷开聊复用 `POST /im/v1/conversations`、按 `openingAgentID` 防连点与行内/顶部错误提示；在 M1 注明 `AgentLifecycleControls` 去空行时必须保持 `.task(id: scenePhase)` 常驻挂载，并同步迁移 `AgentDeletionControl` 删除确认 sheet 的 `Form {}`。

#### `R1-W3` [WARNING] `Runbook for Reviewer` 混淆 `NanoIMJourney` 与交互构建入口，且缺少模拟器创建与非空状态夹具指引

- **位置**：`design.md`「Runbook for Reviewer」（第 205–215 行）
- **证据**：
  1. Runbook 写“基于最新构建的 `NanoIMJourney` 在独占临时 iPhone 模拟器连接隔离 `$IM_URL`… 依次操作并截图核验”。据 `src/IM/ios/README.md:28-60`，`NanoIMJourney` 是 XCUITest 测试 scheme，不可作为手动交互浏览 App 启动；交互式体验验收需构建 `NanoIM` scheme（`./src/IM/ios/scripts/build.sh build`）并通过 `xcrun simctl install` + `SIMCTL_CHILD_NANO_IM_BASE_URL="$IM_URL" xcrun simctl launch` 启动。
  2. 表格使用了 `$SIM_UDID` 但未给出创建独占临时模拟器（`xcrun simctl create`）命令。
  3. `--profile daily` 隔离栈初始化后默认不包含待决权限审批卡、外部通道、外部事件源、插件或定时任务；验收前置仅笼统提及“通过 SQLite/测试夹具构造”，未写明具体可复现方式（如向隔离库 `messages.permission_request_json` 写入合成待决权限卡或调用对应 API 创建样本记录）。
- **未修后果**：独立体验/产品 reviewer 无法直接按 Runbook 拉起可交互客户端或复现聊天审批卡及非空管理页卡片状态，导致验收阻塞或覆盖缺口。
- **修改建议**：在 Runbook 区分三条清晰命令（1. `xcrun simctl create` 临时模拟器；2. `build.sh unit-test` 单测与 `NanoIMJourney` 回归测试；3. `build.sh build` + `simctl install/launch` 交互验收），并补充待决权限卡及代表性非空管理数据的隔离栈构造步骤。

---

### Recommendations

- **`R1-R1`**：`./src/IM/ios/scripts/build.sh unit-test` 仅执行 `NanoIMTests`，不覆盖 `CrewdenParityUITests`。建议在 M2/M3 退出标准或「本次审查安排」中明确使用 `NanoIMJourney` 补跑受影响的 UI 旅程用例（`testDailyNavigation`、`testBrowseGroupDetailsAndPersonalSpace`、`testManagePersonalAssistantExclusions`、`testManageHumanProfilePhotoAndVerifyTeamSurfaces`），以自动兜底 `R1-W1` 的交互定位契约。
- **`R1-R2`**：两处实现小细节建议顺带写入 `design.md`：`NanoTheme`（`UI/CommonViews.swift:37-45`）目前没有 `butter` 成员，建议在 `CrewdenFormKit.swift` 扩展 `NanoTheme.butter = Color("Butter")` 与正文描述对齐；`ChatMessageView.swift:151` 在消息容器上挂了 `.textSelection(.enabled)`，建议像 `InteractiveCardView`/`TaskEmbeddedCardsView` 一样为改版后的 `ChatPermissionCard` 与 `ChatEventSourceProposalCard` 显式加 `.textSelection(.disabled)`，避免长按/点击被气泡文本选择手势干扰。


### Author Resolutions

- **`R1-C1` (`accepted`)**：已将 `AgentRoleEditor.swift` 与 `AgentWorkerPolicyView.swift` 移入 M1，明确 M1 期间保留兼容 `Form` 的旧 `AgentEditorFields` 仅供 `AgentCreateView` 使用并在 M2 迁完后清理，提升 `assistantPaper(_:_:)` 至公共 UI 层，并在 `design.md` 明确 `AgentCronView` 在 M1 导航衔接与 M2 视觉升级边界。修改位置：`design.md`「现状分析」「架构总览」「关键决策 1/5」「Milestones (M1/M2)」。
- **`R1-C2` (`accepted`)**：明确向「工具与特性」「技能选择」子页透传 `@Binding var capabilityToast` 并在子页自身挂载 `.capabilityToast($capabilityToast)`（同时保留父页挂载承接保存时 `APIError.blocks`）；逐一落位 `AgentConfigView` 全部模块（`2×2` 四格定义、`AgentWorkerPolicySection`、`AgentRoleEditor` 独立保存流、`offlineDetails`、`配置归属`、`提示词预览`、`AgentDeletionControl`、PA 名称只读与 `personal: true` 头像）及子页与主页共享 `CrewdenSaveBar` 保存闭环。修改位置：`design.md`「关键决策 5」「接口与数据流」「Milestones (M1)」。
- **`R1-C3` (`accepted`)**：已将 `Features/Me/ComputerUpdate.swift` 纳入 M3 范围；保留 `SettingsPresentation.swift`（`SettingsFeedback`/`SettingsLoading`）原样以保证范围外的 `SettingsBindingView.swift` 零破坏，并在 `CrewdenFormKit.swift` 新增 `CrewdenFeedbackBanner` / `CrewdenLoadingCard` 供所有迁移页面使用。修改位置：`design.md`「现状分析」「接口与数据流」「Milestones (M3)」。
- **`R1-C4` (`accepted`)**：已在 `specs/im/ios-client.md` 两个 `MODIFIED Requirements` 中完整补回仍适用的 3 条 canonical Scenario（`创建与模型服务`、`工作与任务阅读`、`首次设置与恢复`）。修改位置：`specs/im/ios-client.md`。
- **`R1-W1` (`accepted`)**：在 `design.md` 新增「UI 回归与无障碍定位保留清单」，明确 `CrewdenSaveBar` 默认放弃文案为 `"放弃修改"`、`MeView` 二级行精确 `.accessibilityLabel`、`SettingsAccountView` 字段/按钮标签、`PersonalAgentManagementView` 既有标识符与整行宽 `Toggle`、`AgentsView` 兄弟视图顺序（详情 `NavigationLink` 在前）以及 `AgentRoleEditor` 标识。修改位置：`design.md`「接口与数据流」「Milestones」。
- **`R1-W2` (`accepted`)**：在决策 4 补齐 `AgentsView` 快捷开聊复用 `POST /im/v1/conversations`、按 `openingChatAgentID` 防连点与错误提示；在决策 5 与 M1 明确 `AgentLifecycleControls` 将 `.task(id: scenePhase)` 固定在常驻外层容器、仅在有真实副文案时渲染反馈区，并将 `AgentDeletionControl` 确认 sheet 迁出 `Form {}`。修改位置：`design.md`「现状分析」「关键决策 4/5」「Milestones (M1)」。
- **`R1-W3` (`accepted`)**：重写 `Runbook for Reviewer`，区分临时模拟器创建、`NanoIM` 交互构建安装启动、`unit-test` 与 `NanoIMJourney` 回归测试命令，并补充隔离库构造待决权限卡及非空管理样本数据的可执行指引。修改位置：`design.md`「Runbook for Reviewer」。
- **`R1-R1` (`accepted`)**：已在「本次审查安排」「Runbook for Reviewer」及 M2/M3 退出标准纳入受影响的 `CrewdenParityUITests` 目标用例。修改位置：`design.md`「本次审查安排」「Runbook for Reviewer」「Milestones (M2/M3)」。
- **`R1-R2` (`accepted`)**：已将 `NanoTheme.butter = Color("Butter")` 写入 `CrewdenFormKit.swift` 接口清单，并明确为 `ChatPermissionCard` 与 `ChatEventSourceProposalCard` 添加 `.textSelection(.disabled)`。修改位置：`design.md`「现状分析」「关键决策 3」「接口与数据流」。


---

## Round 2

### Metadata

- **Reviewer**: independent Gate 2 design reviewer (`change-design-reviewer` + `frontend-experience-review` design mode, subagent `4095afa2-6279-4cf9-865f-374f17d8abc5`)
- **review_mode**: `full`
- **mode_reason**: Round 1 修订涉及 M1/M2/M3 里程碑文件边界重构、`CrewdenFormKit` 共享组件接口新增、`AgentConfigView` 子页与保存闭环重设计、`specs/im/ios-client.md` 场景补齐及 Runbook 重写，属于里程碑与共享接口级变更，按规范执行 `full` 复审以核验全部闭环与新引入风险。
- **started_at**: `2026-12-05T00:38:26+09:00`
- **completed_at**: `2026-12-05T00:39:50+09:00`
- **duration**: `~1m24s`

### Verdict

**Approved** — **0 CRITICAL / 0 WARNING**（另有 1 条非阻塞 Recommendation）

---

### Coverage 与证据

1. **现状与新增断言复核**：
   - 核验新增 Runbook 中的真实工程与宿主事实：`PRODUCT_BUNDLE_IDENTIFIER = "win.nanoim.ios"`（`src/IM/ios/NanoIM.xcodeproj/project.pbxproj:195,216`）、隔离数据库路径 `$WT_ROOT/data/im_service.sqlite3`（`scripts/e2e-up.sh:193,331`）、宿主可用模拟器类型与运行时 `com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro` 与 `com.apple.CoreSimulator.SimRuntime.iOS-26-4`（`xcrun simctl list` 实测确认）。
   - 核验 M1/M2/M3 文件范围与并行正交性：M1 完整收口 `AgentConfigView.swift` 及全部直接内嵌依赖（`AgentRoleEditor.swift`、`AgentWorkerPolicyView.swift`、`AgentLifecycleView.swift`），并保留旧 `AgentEditorFields` 供未迁移的 `AgentCreateView` 编译兼容；M2（`Features/Agents/` 7 个文件）与 M3（`Features/Me/` 8 个文件，含 `ComputerUpdate.swift`，不改动 `SettingsPresentation.swift` 以零破坏范围外 `SettingsBindingView.swift`）无任何共享写文件，并行组 `P2` 无写冲突。
2. **关键决策、架构边界与前端体验设计复核**：
   - `AgentConfigView` 6 个主页模块、4 格 `2×2` 能力入口宫格、子页 `.capabilityToast($capabilityToast)` 独立挂载与共享 `CrewdenSaveBar` 回调闭环已全部收口；PA 名称只读与 `personal: true` 头像解析、`AgentRoleEditor` 独立保存流、`AgentLifecycleControls` 常驻 `.task(id: scenePhase)` 与 `AgentDeletionControl` sheet 去 `Form` 均已明确。
   - `AgentsView` 方案 A 异步快捷开聊（`POST /im/v1/conversations` + `openingChatAgentID` 防连点 + 错误提示）与兄弟视图顺序（详情 `NavigationLink` 在前）闭合完整。
   - 「UI 回归与无障碍定位保留清单」完整对齐 `UITests/CrewdenParityUITests.swift` 全部精确标签、标识符与交互结构。
   - 未变更项（架构红线、原型边界、`ChatPermissionCard` 一键直批流程、`五端对齐矩阵`）均保持成立（`retained_from: Round 1`，并复跑 `scripts/check_platform_parity.py` 验证通过）。
3. **契约层增量（`specs/im/ios-client.md`）与自动化检查**：
   - 逐字比对 `docs/changes/feat-868-ios-crewden-ui-polish/specs/im/ios-client.md` 与 `docs/specs/im/ios-client.md:257-306`：3 条原有 canonical Scenario（`创建与模型服务`、`工作与任务阅读`、`首次设置与恢复`）已完整保留，新增与修改条款边界清晰。
   - 复跑 `python3 scripts/docs_check.py` 与 `python3 scripts/check_platform_parity.py --head-ref unit/feat-868-ios-crewden-ui-polish`：本 unit 0 问题。

---

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核实证据 | 状态 |
|---|---|---|---|
| `R1-C1` | `AgentRoleEditor.swift` / `AgentWorkerPolicyView.swift` 移入 M1；M1 保留兼容 `Form` 的旧 `AgentEditorFields` 并在 M2 清理；`assistantPaper` 移至公共 UI 层；厘清 `AgentCronView` 跨里程碑衔接 | `design.md:13, 19-25, 77, 137, 254-255`；M1 自洽可编译渲染，M2 与 M3 零文件重叠 | **closed** |
| `R1-C2` | 子页透传并挂载 `.capabilityToast($capabilityToast)`；补齐 `AgentConfigView` 6 个主页模块、`2×2` 四格定义、PA 只读/头像与子页共享 `CrewdenSaveBar` 闭环 | `design.md:124-140, 223, 254`；已覆盖全部功能与体验落点 | **closed** |
| `R1-C3` | 将 `ComputerUpdate.swift` 纳入 M3；保留 `SettingsPresentation.swift` 不动以保护 `SettingsBindingView.swift`，新增 `CrewdenFeedbackBanner` / `CrewdenLoadingCard` | `design.md:13, 35, 40, 154, 256`；M3 全部 5 页与范围外 `SettingsBindingView` 均无回归 | **closed** |
| `R1-C4` | 在 `specs/im/ios-client.md` 两个 `MODIFIED Requirements` 下完整补回 3 条仍适用的 canonical Scenario | 逐字对照 `docs/specs/im/ios-client.md:259-266, 298-300` 与 `specs/im/ios-client.md:11-18, 40-42` 完全一致；`docs_check.py` 0 问题 | **closed** |
| `R1-W1` | 新增「UI 回归与无障碍定位保留清单」，默认 `CrewdenSaveBar` 放弃文案为 `"放弃修改"`，固定 `MeView`/`SettingsAccountView`/`PersonalAgentManagementView`/`AgentsView`/`AgentRoleEditor` 契约 | `design.md:153, 157, 159-169, 254-256`；完整覆盖 `CrewdenParityUITests.swift` 全部精确断言 | **closed** |
| `R1-W2` | 补齐 `AgentsView` 快捷开聊异步建会话、防连点与错误提示；明确 `AgentLifecycleControls` `.task(id: scenePhase)` 常驻外层挂载与 `AgentDeletionControl` sheet 去 `Form` | `design.md:21, 57, 120-121, 127, 138, 254` | **closed** |
| `R1-W3` | 重写 `Runbook for Reviewer`，区分模拟器创建、`NanoIM` 交互构建安装启动、`unit-test` 与 `NanoIMJourney` 回归命令，并补充隔离库待决权限卡与非空样本数据构造指引 | `design.md:230-246`；已实测核实 `win.nanoim.ios`、`$WT_ROOT/data/im_service.sqlite3` 及本机模拟器标识符 | **closed** |
| `R1-R1` | 纳入针对性 `CrewdenParityUITests` 用例至「本次审查安排」、Runbook 与 M2/M3 退出标准 | `design.md:208-209, 237, 244, 255-256` | **closed** |
| `R1-R2` | 补充 `NanoTheme.butter = Color("Butter")` 与聊天卡片 `.textSelection(.disabled)` | `design.md:13, 15, 56, 114, 149` | **closed** |

---

### Issues

无（0 CRITICAL / 0 WARNING）。

---

### Recommendations

- **`R2-R1`**（实施提示，非阻塞）：`design.md:35` 描述 `Features/Me/ComputerUpdate.swift` 时写作“`ComputerUpdateSection` 及更新确认 sheet”，实际代码中该文件的第二个视图是 `ComputerInstallView`（`ComputerUpdate.swift:98`，使用 `Form {}`）。M3 实施时请按真实符号名一并将 `ComputerUpdateSection` 与 `ComputerInstallView` 迁出 `Section`/`Form`；此外，M1 过渡期内旧 `AgentEditorFields` 仍会调用已卡片化的 `AgentWorkerPolicySection`，仅在 M1 暂态影响未迁移的 `AgentCreateView` 观感（不影响编译），M2 迁移 `AgentCreateView` 后即自然闭合。


### Author Resolutions

- **`R2-R1` (`accepted` · 非阻塞润色，保留已审冻结产物不重开复审)**：确认 `ComputerUpdate.swift:98` 的 `Form {}` 视图符号为 `ComputerInstallView`，已记入本决议供 M3 实施者与 `ComputerUpdateSection` 一并迁出 `Form {}`；M1 过渡期 `AgentCreateView` 暂沿用旧 `AgentEditorFields` 并在 M2 完成统一收口。
