# feat-978 · 智能体停用刹车重设计（浅入口与防误触确认）

## Relations

- 承接并修正 [feat-942-agent-details](../feat-942-agent-details/spec.md)（Web/桌面助手详情改版）与 [feat-952-ios-agent-parity](../feat-952-ios-agent-parity/spec.md)（iOS 助手详情对齐）中停用入口下沉过深的问题。
- 关联 current specs：[docs/specs/im/agents-nodes.md](../../../specs/im/agents-nodes.md)、[docs/specs/im/ios-client.md](../../../specs/im/ios-client.md)、[docs/development/frontend-experience-cases.md](../../../development/frontend-experience-cases.md)。

## 原始需求

用户原话：

> 现在停用agent按钮在哪里，我找不到了

> 我本地看并没有
> （附截图：桌面端 Crewden 打开 Personal Agent「概览」页，顶部右侧仅展示设置齿轮图标与「发消息」按钮，页面主区域与顶部均无停用入口）

> 停用是一个非常重要的刹车，不要这么深。重新设计

## 澄清记录

- **入口覆盖范围**（用户选定原话）：`仅智能体页顶部常驻（Web/桌面 + iOS 同步），聊天页仍不放启停操作`
- **点击停用的确认方式**（用户选定原话）：`双端都加轻量二次确认（Popover/确认框），防顶部误触，重新启用仍一键直开`

### Agent 解读

- 「停用」的本质是主人对智能体运行与外发动作的**紧急刹车**（可逆、不丢历史与配置），不同于低频参数配置或不可逆的「永久删除」。
- 因此它需要满足两个看似相反的要求：**一眼找到、随时能踩**（不藏进设置深处或二级折叠菜单），同时**放在高频顶栏旁不易手滑误触**（通过清晰的视觉区隔 + 轻量二次确认解决）；而恢复正常使用的「启用」属于低风险恢复动作，仍一键直开。
- 列表页/侧栏仍保持克制，不铺满红色停用按钮；聊天页不放启停操作，只保留既有已停用提示。

## 现状与契约差异核查

1. **Web / 桌面端实现已退化且偏离现行契约**：
   - 现行 [agents-nodes.md](../../../specs/im/agents-nodes.md) 与 [frontend-experience-cases.md](../../../development/frontend-experience-cases.md)（「操作权重」）要求主人在智能体详情与工作视图中直接触达紧急停用控制。
   - `feat-942`（`bb67d33c2`）重构详情页后，顶部 `AgentIdentity` 右侧仅保留「设置」齿轮与「发消息」，工作视图 [agent-profile-page.tsx](../../../../src/IM/frontend/src/features/settings/agents/agent-profile-page.tsx) 移除了 `AgentLifecycleAction`；唯一入口沉至 [agent-detail-page.tsx](../../../../src/IM/frontend/src/features/settings/agents/agent-detail-page.tsx) 的「⚙️ 设置 (`?view=config`) → 滚动穿过 5 张配置卡片 → 最底部『设备与路径』下方」，且左侧快速目录无对应锚点。
   - 同时 [agent-detail-page.tsx](../../../../src/IM/frontend/src/features/settings/agents/agent-detail-page.tsx) 使用 `draft.owner_id === user.id` 判断可见性，而服务端 [agent-lifecycle.ts](../../../../apps/im-server/src/agent-lifecycle.ts) 与 iOS [AgentConfigView.swift](../../../../src/IM/ios/NanoIM/Features/Agents/AgentConfigView.swift) 均以 `user.owner_id === profile.owner_id` 鉴权；当账号的 `user.id !== user.owner_id` 时，Web 端合法主人也会完全看不到按钮。
2. **iOS 端入口同样偏深**：
   - [AgentsView.swift](../../../../src/IM/ios/NanoIM/Features/Agents/AgentsView.swift)（概览页）与 [AgentWorkView.swift](../../../../src/IM/ios/NanoIM/Features/Agents/AgentWorkView.swift)（工作页）将 `AgentLifecycleControls` 放在页面最底部，且传入 `groupDisableAction: true`，在 [AgentLifecycleView.swift](../../../../src/IM/ios/NanoIM/Features/Agents/AgentLifecycleView.swift) 中进一步收折进 `··· 管理助手` 二级菜单，点开后才出现「停用 Agent」。
3. **本次对现行契约的刻意调整**：
   - 现行 [agents-nodes.md](../../../specs/im/agents-nodes.md) 原规定 Web 端「立即提交停用，不需二次确认」。按本次用户决策，Web / 桌面与 iOS 统一为**停用触发轻量二次确认，重新启用一键直开**；设计阶段将在 delta-spec 中明确更新该条行为契约。

## 用户场景与验收标准

### Requirement: Web 与桌面端智能体页顶部常驻启停刹车

主人在智能体详情的任意视图中查看或监控自己管理的智能体时，无需离开当前子页、无需点进设置或长滚页面，即可在顶部身份操作栏直接触达启停刹车；同时保持列表紧凑、不重复同义控件，并与服务端拥有者权限完全一致。

#### Scenario: 跨所有管理子页顶部直接可达且不重复
- **GIVEN** 真人主人打开自己名下的个人助手或普通智能体（无论默认进入「概览」，或切换至「工作」「能力」「自动化」「设置」及下属子页）
- **WHEN** 用户扫视页面顶部身份栏
- **THEN** 顶部右侧操作区始终直接呈现清晰的启停刹车控件，视觉语义与「发消息」「设置」清晰区分、不抢主对话动作，也不再要求先点进「设置」再滚到底部
- **AND** 「设置」页底部不再重复展示同义的「停用 Agent / 启用 Agent」按钮；不可逆的「永久删除」仍保留在「设置」页深处（且仅对非个人助手在已确认停用后出现），与刹车分层隔离

#### Scenario: 宽窄屏与目录层级保持清晰
- **WHEN** 用户在桌面宽屏、较窄桌面窗口或移动 Web 宽度打开智能体页，或浏览智能体目录与左侧栏
- **THEN** 顶部身份栏在宽窄屏下均保持名字、状态与刹车按钮完整可读可点，不发生重叠、截断或把标题挤出视口
- **AND** 智能体目录与侧栏不逐行展示停用按钮，正常启用态不额外占行；已停用智能体在名称旁显示紧凑的「已停用」标识

#### Scenario: 权限判定与服务端一致
- **GIVEN** 当前登录账号满足服务端管理权限（`user.owner_id === profile.owner_id`，包含 `user.id !== user.owner_id` 的存量/迁移账号）
- **WHEN** 主人打开该智能体任意管理子页
- **THEN** 顶部启停刹车正常显示并可操作
- **AND** 非主人访客查看他人公开资料或获授权的工作记录时，不展示任何启停刹车入口

### Requirement: iOS 智能体概览与工作页提供顶部/首屏直达刹车

主人在 iOS 端打开自己管理的智能体概览页或工作页（例如观察到异常执行需要紧急停止）时，无需翻到页面底部或展开二级菜单即可直接触达刹车。

#### Scenario: iOS 概览页与工作页直达刹车
- **GIVEN** 真人主人在 iOS 打开自己名下的个人助手或普通智能体的「概览」页或「工作」页
- **WHEN** 用户在首屏或顶部操作区寻找停用控制
- **THEN** 无需滚动到底部，也不再收折在 `··· 管理助手` 二级菜单中，顶部/首屏即可直接点击触发停用（或处于已停用/停用中/重试态时原位展示对应状态与动作）
- **AND** 同一页面不重复展示两套同义启停控件；配置页与概览/工作页状态实时同步，非主人访客不展示该入口

### Requirement: 双端统一的轻量二次确认、一键重新启用与实时状态闭环

顶部高频操作区旁放置刹车既要防止误触，也要在确认后迅速生效并如实反映节点真实停止进度，不误导用户、不破坏草稿。

#### Scenario: 点击停用弹出轻量二次确认并独立提交
- **GIVEN** 智能体当前处于已启用状态
- **WHEN** 主人在 Web / 桌面或 iOS 点击顶部停用刹车
- **THEN** 就地弹出轻量二次确认（Web / 桌面为锚定 Popover 或轻量确认框，iOS 为原生确认提示），简明说明停用后将停止处理新消息与任务、稍后可随时重新启用
- **AND** 点击取消或关闭确认层时不做任何请求并留在原页；确认后立即提交持久停用意图，无需等待模型回复，也不自动提交或丢失当前页未保存的配置草稿，不连带影响其他智能体

#### Scenario: 停用中、节点离线与失败重试原位反馈
- **WHEN** 停用意图已受理但节点仍在清理、节点当前离线、或在线清理未能确认全部停止
- **THEN** 顶部刹车原位切换为「正在停用…」并清晰提示当前进度或原因（节点离线提示联网后会继续停用；在线清理失败提示停用未完成并提供「重试停用」按钮，点击重试直接发起而不叠加多余确认）
- **AND** 在节点确认当前代次全部受管执行停止前，不显示「已停用」标识，也不允许提前点击重新启用

#### Scenario: 已确认停用清晰可辨且重新启用一键直开
- **GIVEN** 节点已确认智能体停用
- **WHEN** 主人查看该智能体
- **THEN** 顶部身份区独立展示「已停用」标识与设备在线状态（不因电脑在线暗示智能体可工作），顶部刹车原位变为清晰的「启用」操作
- **AND** 主人点击「启用」时**直接提交**（无需二次确认），启用后可接收新工作，历史记录、会话与文件保持完整，旧任务与错过的定时触发不自动恢复或补跑

### Requirement: 聊天页与底层生命周期边界保持不变

#### Scenario: 聊天页不新增启停入口
- **WHEN** 用户在 Web / 桌面或 iOS 打开与智能体的私聊或群聊（无论智能体启用或已停用）
- **THEN** 聊天顶栏与菜单不新增停用或启用操作；智能体已停用时继续展示既有的只读停用提示

## 范围与非目标

- **范围**：
  - Web 与共用 Web 界面的 Desktop（macOS / Windows）智能体详情顶栏、工作视图、设置页去重、轻量二次确认、宽窄屏适配及 `owner_id` 权限判定对齐。
  - 原生 iOS 智能体概览页、工作页的顶栏/首屏直达刹车改造与配置页状态一致化。
  - 相关现行行为契约（`docs/specs/im/agents-nodes.md`、`docs/specs/im/ios-client.md`）及如有提及旧停用位置的随包产品说明同步核对。
- **非目标**：
  - 聊天页（私聊/群聊）不增加启停刹车入口。
  - 智能体列表页与桌面左侧栏不增加逐行停用按钮。
  - 不移动或改造「永久删除」入口位置与删除流程（仍留在设置页深处，须先停用再删除）。
  - 不变更后端生命周期 HTTP/WS 协议、节点停止执行语义或账号级停用流程。
