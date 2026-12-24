# feat-1135: 智能体能力与设置保存体验重构（独立开关即时生效与跨端状态清晰化）

> 状态：Finalized（原型已完成三轮评审并获用户授权全流程推进实现与提 PR）
> 基线：`origin/develop @ 19c5d8090`
> 交互原型：[prototype.html](prototype.html)

## Relations

- Related: feat-645（Feature 联动与能力依赖完整性）
- Related: feat-657（Agent 停用开关——独立即时开关先例）
- Related: bugfix-1086（IM 吸收超时后的迟到配置回执）

## 原始需求

### 背景现场 1：Mac 桌面端「禅（nano-manager · macbook-air）」能力管理页（2026-12-23）

附件：`.nano-downloads/a_951349-image.png`

用户原话：

> 我知道了，因为没有开computer use。但是为啥我这个页面一直在跳，而且切不到其他页面。也无法保存。这是因为我本地版本旧？

### 背景现场 2：iPhone 端「Personal Agent · v26（mac-mini）」能力页（2026-12-23）

附件：`.nano-downloads/a_289a2e-photo-BF741FBE.png`、`.nano-downloads/a_61a80d-photo-F263DF63.png`

用户原话：

> 我想给这个agent computer use能力，但是他实际上保存不了，分析一下为什么？

> 这个问题应该跟上面那个问题一起解决吧？

### 核心产品方向拍板（2026-12-23）

用户引用以下讨论思路后给出明确要求：

> `[引用: 一个开关只办一件事。首次开启「电脑操作」，先说清允许哪个助手在哪台电脑上做什么。确认一次就提交，不用再到页底点「保存」。模型地址等必须一起校验的设置，才保留整组保存。]`
>
> 你说这个很有道理，感觉这个像是之前的历史遗留。之前就是一整个页面改完之后，要到最底下按保存。但是我看好像商业软件都是每个开关它是自己管自己的。
> 下面你讲那些，我不太确认这样设计好不好，你要不做一个原型吧。按照我们的Unit流程做原型。我觉得你要从一个成熟的商业软件的角度思考怎么样的用户体验

## 澄清记录

1. **原型评审第 1 轮（2026-12-23）**
   - 附件：`.nano-downloads/a_085b96-image.png`
   - 用户原话：
     > 这个点是表达什么？然后我想问是单纯这一个computer use是需要二次确认的吗？其他的Feature是不需要二次确认的，对吗？这个Feature有什么特殊性？为什么这个非要做二次确认？
     > 我觉得就干脆不用弹了，这个。
   - 结论：
     - 左侧智能体列表项尾端及顶栏 Tab **不增加无文字状态圆点**，避免与头像在线绿点混淆。
     - **包括「电脑操作」在内的全部能力开关统一“一拨即提交，不弹二次确认框”**；本机系统权限与 Chrome 配对由环境就绪分层展示，不在开关时做二次弹窗拦截。

2. **原型评审第 2 轮（2026-12-24）**
   - 用户原话：
     > 我觉得现在显示这个已同步到xxx，这个很奇怪。从用户的角度，用户会关注你同步到哪吗？用户是关注你这玩意生效还是不生效吧？
   - 结论：
     - 全部开关反馈统一采用用户结果语言（`生效中` / `等待生效 · 当前回复结束后生效，可先离开` / `✓ 已生效` / `✓ 已关闭` / `未生效`），移除「已同步到 xxx」「已提交」等内部过程词；仅在设备离线失败或缺少本机系统权限需要用户去对应电脑处理时才指明电脑名。

3. **原型评审第 3 轮与推进授权（2026-12-24）**
   - 用户原话：
     > 大概原型差不多了。给我概述下我们本次有哪几项修改吧
     > 首先你这个原型要改，根本没有按照我的skill的要求，我不知道哪些东西是新增的。
     > 我要睡觉了，你先自主推进实现，并验证好，提好pr，明天我再认真看
   - 结论：
     - 原型已按规范补齐可开关的「新增 / 改动 / 已取消 / 现有背景」变动标注并对齐 Mac/iPhone 基线。
     - 5 项范围定稿，获授权完成设计、设计审查、实现、验证并提交 PR 至 `develop`（不自动合并、不部署）。

4. **真实体验第 4 轮修订（2026-12-24）**
   - 用户原话：
     > 我在点computer use的时候，为啥其他也会一闪而过这个多一行，很奇怪。
     > 对啊，要改啊，改完让我测啊。我要成熟商业产品的体验
   - 结论：
     - **让系统排队，不让用户排队**：彻底移除同页其余能力卡片的变灰、禁用与“等待当前更改生效后可继续调整”提示行；允许用户连续拨动多个互不依赖的开关（如开启「电脑操作」后立即关闭「自动整理记忆」），由系统后台按助手 FIFO 排队顺序收敛。
     - **安静快提交**：常规快速生效（`< 1500ms`）的开关直接停在目标态，不闪「生效中」、不弹成功提示、不挪位；只有确实要等（`> 1500ms` 或进入 `waiting_idle`）或失败的那一项才在原位提示。
     - **精准异常区分**：单项明确失败仅回退该项并给原因与「重试 / 取消」，不影响其他成功或排队项；若只是断线、结果未知，先展示「核对中 / 正在核对是否生效…」拉取服务端状态对账，不误报失败。唯一阻止操作的情形仍仅为真实能力依赖或占用约束。

## 现状与根因依据

基于真实故障现场（`v2.12.0`）与 `origin/develop @ 19c5d8090` 源码核实：

1. **整页单通道 + `GET /settings` 在 `pending` 期间丢弃目录 + 迟到回执未主动收敛**
   - `packages/dsh-integration/src/index.ts:1287` 对非模型改动无超时等待 `scopes.whenIdle(agentId)`，耗时轮次（如禅 94 秒）必撞 IM 45 秒 RPC 超时落入 `503 config_apply_pending`。
   - `apps/im-server/src/control-routes.ts:377` 在 `pendingOperation != null` 时跳过读取 `live_capabilities` 与 `live_models`，直接返回 `live_capabilities: null`，导致两端能力目录丢失。
   - `apps/im-server/src/gateway.ts:81` `onLateReply` 仅打印日志，未在节点完成迟到 `agent.config.apply.result` 后主动触发恢复提交与前端推送。
2. **Mac / Web 端锁死导航且顶部黄条每秒跳动**
   - `agent-detail-page.tsx:1540, 2302`：`saving=true` 时路由拦截静默 `blocker.reset()` 且离开弹窗恒隐藏、左侧切智能体和「发消息」被禁用，导致点哪都切不走。
   - `agent-detail-page.tsx:1844`：1 秒轮询每次 `isFetching` 卸载/重挂顶部黄条「刷新状态」按钮，且 `use-agent-settings-state.ts:50` 与 `agent-detail-page.tsx:1458` 形成双重 1 秒轮询，导致整页每秒上下跳动。
3. **iOS 端在 `pending` 期间清空目录并锁死操作**
   - `AgentConfigView.swift:1350, 1476`：`loadFullSettings()` / `reconcile()` 在 `pending_operation != nil` 时直接把 `capabilities` 覆写为 `nil`，导致 `Features` 整块消失、`Tools / Skills` 误报 `Catalog unavailable`，且刷新时禁用 `Back`。
4. **「开关已开」与「本机环境就绪」混为一谈**
   - 开启「电脑操作」后未区分助手侧配置已生效与 macOS 辅助功能/录屏权限是否就绪，用户易误判桌面操作已立即可用。

## 验收标准

### Requirement: 能力与自动化开关采用单项直接提交，整组校验设置保持独立保存栏

#### Scenario: 能力管理与自动化开关一拨即提交，无二次确认与页底整页保存栏
- **GIVEN** 用户在 Web / Desktop「能力管理」「自动化」或 iOS「Capabilities / Automation / Tools / Skills」查看在线节点上的智能体
- **WHEN** 用户拨动任一能力开关（含「电脑操作」在内的全部 Features、单个 Tool 或 Skill）
- **THEN** 不弹出二次确认框，也不要求滚动到页底点击整页「保存修改」；页面直接提交该单项变更并在该项原位展示状态
- **AND** 能力管理页底部不渲染整页保存栏；试图关闭被已开启 Feature 或活跃任务/定时占用的必需依赖时，仍沿用 `feat-645` 保留原状态并浮层轻提示

#### Scenario: 模型、执行模式与基本资料保留整组保存且与能力开关解耦
- **GIVEN** 用户打开智能体「基本设置」（Web 齿轮页 / iOS Assistant settings）
- **WHEN** 用户修改基本资料或模型/备用模型/推理强度/执行模式
- **THEN** 仅在基本设置页存在未保存更改时呈现底部保存栏并整组校验提交；未修改基本设置时操作能力页开关不会顺带保存或丢失基本设置草稿

### Requirement: 节点忙碌或延迟确认时，后台自动收敛，页面不跳动、不清空目录、不阻断离开

#### Scenario: 助手忙碌期间提交能力开关，快速进入单项「等待生效」且允许随时离开
- **GIVEN** 目标智能体正在执行一个耗时回复轮次，节点在线
- **WHEN** 用户在 Mac / Web 或 iPhone 拨动「电脑操作」开关，随即点击「发消息」、切到「聊天」/其他智能体或 iOS 点击「返回」
- **THEN** 界面不会锁死路由或弹出拦截框，用户可立即离开继续聊天；仅目标开关项原位显示 `等待生效` 与 `当前回复结束后生效，可先离开`，卡片高度固定、零跳动
- **AND** 节点侧不丢弃该配置，待当前轮次空闲后自动完成应用并上报 IM；IM 自动收敛提交（无需用户手动点击刷新），并通过实时事件流向在线客户端广播更新
- **AND** 若用户当时不在能力页，客户端以不遮挡聊天输入区的浮层轻提示通知生效结果；回到能力页时该开关已直接呈现最新生效状态

#### Scenario: 等待确认期间保持两端能力目录完整可见，不再误报 Catalog unavailable
- **GIVEN** 某智能体存在处于 `pending` 状态的配置操作且所属节点在线
- **WHEN** Web / Desktop 或 iOS 加载或刷新该智能体的 `GET /im/v1/agents/:agent_id/settings`
- **THEN** IM 仍返回 `live_capabilities`（及可用 `live_models`）和带 `changed_keys`、`reason`、`started_at` 的 `pending_operation`
- **AND** iOS `Capabilities` 页面保留完整 `Features` 列表与 `Tools / Skills` 真实已启用计数，不将其清空为 `Catalog unavailable`，且顶部 `< Back` 保持可用
- **AND** Mac / Web 端不再渲染每秒闪跳的顶部黄条；左侧智能体列表和顶栏 Tab 不叠加无文字状态圆点

### Requirement: 状态文案以用户结果为导向，安静生效、系统排队、精准区分「还在等」「核对中」「需要你处理」

#### Scenario: 连续拨动互不依赖开关由系统排队，安静生效不闪烁、不锁定其他项
- **GIVEN** 用户在 Web / Desktop 或 iOS 操作任一能力开关
- **WHEN** 用户拨动一个或多个互不依赖的能力开关（如开启「电脑操作」后紧接着关闭「Dreaming · 自动整理记忆」）
- **THEN** 未被触碰的其余能力卡片不变灰、不禁用、不新增占位/提示行、不挪位；快速生效时开关直接停在目标态，不闪烁「生效中」或成功提示
- **AND** 仅在确实耗时或进入 `waiting_idle` 时，只在动过的开关旁显示 `等待生效 · 当前回复结束后生效，可先离开`；离开至聊天页后后台队列仍自动顺次落盘
- **AND** 某一项明确失败时仅回退该项至上次确认态并就地给出原因与「重试 / 取消」；若只是断线结果未知，则先展示「核对中」并与服务端核对结果而不误报失败；全程不出现「已同步到 xxx」「已提交」等内部过程文案，仅节点离线或本机缺系统权限时指明电脑名

#### Scenario: 「电脑操作」区分助手开关已生效与宿主机桌面权限就绪状态
- **GIVEN** 目标智能体已开启「电脑操作」，所属节点在线
- **WHEN** 节点上报 `desktop_permissions` 显示 macOS 缺少「辅助功能」或「录屏」权限（或桌面驱动未就绪）
- **THEN** 「电脑操作」开关仍保持开启（如实反映助手权限已允许），同时 Mac / Web 在现有「你的 Chrome」上方展示「本机桌面权限」分层状态与处理指引，iOS 在「电脑操作」行内展示简明缺权限提示，不把配置开关伪装成失败，也不掩盖本机尚不可操作桌面的事实

## 范围与非目标

- **在范围**：
  - `packages/product-contracts`：向后兼容扩展 `pending_operation` 细粒度元信息与 `catalog.desktop_permissions`，同步更新生成契约（含 `NativeHTTPValidation.js`）。
  - `packages/personal-assistant` / `packages/dsh-integration` / `apps/node`：配置操作忙碌期快速返回 `pending` 并在后台继续 `whenIdle` 完成后主动回报 IM；在 `agent.capabilities.resolve` 附带非阻塞只读 `desktop_permissions` 快照。
  - `apps/im-server`：`GET /settings` 在 `pending` 期间保留 `live_capabilities` 与结构化 `pending_operation`；迟到/异步 `agent.config.apply.result` 自动触发 `recover` 收敛并通过用户事件流广播 `agent.config.updated`。
  - `src/IM/frontend`（Web / Desktop macOS & Windows 共享）：能力与自动化页单项即时提交、卡片固定高度状态槽、移除页底保存栏与闪跳黄条、解除 `pending` 离开拦截、全局后台生效轻提示、`本机桌面权限` 分层就绪行。
  - `src/IM/ios`：原生 `AgentConfigView`（含 `Capabilities` / `Automation` / `Tools` / `Skills`）单项即时提交、修复 `reconcile`/`loadFullSettings` 清空 `capabilities` 缺陷、保留目录与 `< Back` 可用性、行内状态与缺权限提示、实时事件收敛。
  - `docs/specs/im/agents-nodes.md`（及受影响随包手册若涉及旧保存说明）同步更新。
- **非目标**：
  - **不包含**另一话题讨论中的 Agent 在线绿点健康状态规范与模型网络重试机制。
  - 不新增 `computer_use` 二次确认弹窗，不在左侧智能体列表/顶栏 Tab 加状态圆点。
  - 不改变模型/引擎切换校验、`feat-645` 依赖保护规则或 `feat-657` 停用开关语义；不修改任何生产节点配置、系统权限或自动合入部署。
