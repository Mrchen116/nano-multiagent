# feat-907: Global / PA Thread 直交 Worker 协作

## Relations

- Related: [feat-617](../archive/feat-617-agent-interactive-responses/spec.md)（OpenUI 交互式回复的初心为降低理解负担、无损承载复杂信息与交互，本需求让掌握一手事实的 Worker 直接产出 OpenUI 交付）
- Related: [feat-882](../archive/feat-882-delegation-discipline-and-worker-computer-use/spec.md)（既有一级 Worker 端到端负责与委派纪律，本需求在其基础上扩展可选的 Thread 直交模式）

## 原始需求

> 看看这个对话的开头部分，我本来是在生产上和禅对的，我想让禅帮我做。最后还是体验很差，导致不得不在这边做，在这边做很快就对齐完落地了。这里面主要的因素当然是模型，gpt 6.2 sol high没有gemini neon high的沟通能力强。但是我相信我们的系统也有一些问题。帮我分析下

> 这块要思考怎么解决。引入openUI卡片，motivation你可以翻看之前的unit文档。绝对不是说让信息有损，相反，是为了更好呈现

> 帮我参考一下我竞品呗。dsh super agent，以及各种开发类的super agent，orchestrator类的agent，personal agent，看能不能找到别人的解决思路

> 很有启发，我想深入看raft的做法，你先本地拉raft的最新代码。给我稍微展开一点讲讲

> 先不讨论别的，就聚焦在worker和主agent的问题。……然后，这种直交给worker和用户对话，我没接触过，总感觉会导致一些上下文不一致的问题。我临时想到一点疑问：
> 1. worker获得了哪些工具？怎么给worker提供
> 2. memory也给worker吗，比如用户问到一些关于全局的问题，worker不知道
> 3. 主agent能在worker工作期间被动收到thread内我和worker之间的沟通吗，还是说必须主动读

> thread内有多人参与，比如在群里，raft这种也支持吗

> 我觉得我们也先别说“3 个真实边界/粗糙点”，先看看我们怎么能学习他们的做法，跟我们结合

> 你说的这个方案大概ok。
> 我想清楚这个问题了。
> 其实就是主agent 和 worker和会话 三者上下文交接之间的损失的问题。也就是三者两两有双向关系，6个关系
> ……
> 我没说全，你帮我分析下三者双向六条边，分析两个方案的优劣，就很清晰怎么设计了。然后在worker在thread工作长期和用户沟通并工作这个场景，worker和会话用户的双向无损是最重要的。

> 现在讨论下，我们这套机制要应用到global和pa上的。pa原本的一些权限约束设施，你看看怎么处理给worker？……是不是额外还要给pa的worker一大堆原本给pa的约束？

> 我不想给worker内搞太复杂的这些机制，worker还是聚焦在干活，，要不然就别搞role和memory进去了，是不是就可以简化很多

> ok，开始

## 澄清记录

- Q0（Worker 是否注入主 Agent 的 `ROLE.md` 与 `MEMORY.md`）：
  A：不注入 `ROLE.md` 和 `MEMORY.md`（用户最终拍板：「我不想给worker内搞太复杂的这些机制，worker还是聚焦在干活，，要不然就别搞role和memory进去了，是不是就可以简化很多」）。Worker 聚焦执行与当前 Thread 沟通，不直接写记忆文件；缺全局记忆或跨会话约定时向主 Agent 求助，结束时回传值得记住的事项交由主 Agent 决定是否沉淀。

- Q1（PA 含外部成员的群 Thread 在首版是否支持直交）：
  A：采用推荐方案——首版支持「Global 全部 Thread（私聊 + 群聊）+ PA 的主人私聊 Thread」；PA 含外部成员的群 Thread 暂由主 PA 统一出站，保持既有单作用域出站防泄密审查闭环，后续按需独立演进双作用域审查。

- Q2（用户在已移交 Thread 中是否新增前端专属顶栏状态条与停止按钮）：
  A：采用推荐方案——首版不新增前端专用 Thread 顶栏状态条；沿用现有聊天 Thread 界面与 Work 面板，用户看到的是同一 Agent 身份的直连回复、OpenUI 卡片与附件，可通过既有 Work 面板查看实时轨迹，并在 Thread 内用显式停词或 `/stop` 中止交还；专属前端顶栏状态条留作后续 UI 迭代。

- Q3（Worker 运行长回合或用户想叫停时的兜底策略）：
  A：「这follow raft」——首版沿用 Raft `worker_v1` 模式的双道兜底：显式停词（如 `stop`、`cancel`、`never mind`、`停`、`停下`、`先停`、`别做了`、`不用了`、`算了`、`取消`）立即中止 Worker 当前回合并归还 Thread 给主 Agent；用户在被移交 Thread 发出的消息若 2 分钟内未获 Worker 回复或表情回应，自动退回主 Agent 补答一次并通知 Worker 不再重复回答该条消息。

## 现状与参考边界

- **现状痛点**：当前 Nano Global / PA 模式下，所有用户对话均由主 Agent 独占收发，后台 Worker 只能向主 Agent 汇报（见 [global-agent.md](../../specs/gateway/global-agent.md)）。在长周期调研、架构对齐与多轮研发场景下，形成「用户 ↔ 主 Agent ↔ Worker」两跳有损中转：一方面主 Agent 单窗混杂多事项持续膨胀、响应变慢；另一方面掌握一手源码与调研结论的强 Worker 无法直接向用户交付完整对比与 OpenUI 交互呈现，主 Agent 二次压缩重写常导致关键论据、选项和待确认问题被裁切或过度过滤。
- **既有契约保留**：
  - [global-agent.md](../../specs/gateway/global-agent.md) 中的主时间线跨聊天认知、普通后台 Worker 委派、`read_worker` 只读观测与既有工具审批继续保持；
  - [personal-agent.md](../../specs/gateway/personal-agent.md) 中的 PA 专属高危控制（代主人发言、观察源变更、Agent 创建、安全事件通告）与外部群出站防泄密审查边界保持不变，绝不下放给 Worker。
- **参考边界**：借鉴开源项目 Raft `v1.45.0` 的 `worker_v1` 会话直交、双向互斥、结构化回传、停词硬中止与 2 分钟超时回退机制；完整的多竞品对照、Raft 深度拆解、三节点双向六条边损益分析与 Nano 取舍推导记录见 [调研与架构思考](research.md)。参考用于理解目标体验与边界取舍，具体接口与持久化由本仓 `design.md` 依 Nano 架构红线独立设计。

## 用户场景

### 场景 1：私聊发起长周期专项任务，进入 Thread 与强 Worker 无损直连对齐
用户在与 Global Agent（如「禅」）或自己的 PA 的 1:1 私聊主时间线提出一个需要多轮调研、架构对齐与落地验证的复杂需求。主 Agent 识别出这是一项长周期专项工作，在用户原消息下开启一条专属 Thread 并将其移交给后台 Worker，简要告知用户在 Thread 内继续对齐细节，随后主 Agent 自己回到主时间线继续承接其他日常事务。

用户点进该 Thread 后，看到的仍是同一 Agent 的头像与名字，但每一句追问、纠偏、截图或附件都直接送达正在读代码、跑验证的 Worker，无需主 Agent 二次转述。调研完成后，Worker 直接在该 Thread 内给出清晰的人话结论、带多层切换与选项拍板的 OpenUI 交互卡片以及完整文档/截图附件，信息无损、节奏顺滑。用户退回私聊主时间线聊其他话题时，仍由主 Agent 直接响应，互不干扰。

### 场景 2：Global 群聊多人 Thread 协作，不污染群主时间线与主 Agent 上下文
在一个多人工作群里，多名成员（包含多个人类和其他 Agent）围绕某个专项议题开启了一条 Thread 并邀请某个 Global Agent 参与。该 Global Agent 将这条群 Thread 移交给 Worker 承接，而群主时间线仍由主 Agent 守着。

Thread 内多人连续讨论、追问实现细节或贴图反馈时，所有消息均携带真实发送者身份直达该 Worker，Worker 直接以同一 Agent 身份在 Thread 内答复、交付 OpenUI 对比页或附件，不会把大量讨论噪音灌入主 Agent 的全局上下文；同时主 Agent 也不会在同一条 Thread 里抢答制造重复或自相矛盾的回复。

### 场景 3：三节点六条边上下文一致性闭环（缺全局记忆、聊出范围、进展同步、结束反哺）
由于 Worker 不持有主 Agent 的长期记忆，也不直接修改记忆文件，系统通过轻量的上下行协作保持一致：
1. **途中缺全局背景**：用户在 Thread 里突然问起「按我们上次在另一个聊天里定的发布约定来做」，Worker 意识到自己没有该全局记忆，在后台向主 Agent 求助；主 Agent 查清后把相关背景喂回给 Worker，Worker 顺畅接续回答用户，不编造也不强猜。
2. **途中聊出本专项范围**：用户在 Thread 里顺口说「对了，顺便帮我把昨天那个 iOS PR 合了吧」，Worker 识别出超出当前 Thread 事项范围，不越权接管，原话转告主 Agent 另行承接，并在 Thread 内如实说明已转交。
3. **关键拐点同步进展**：每当用户改变方案方向、拍板核心决定或任务卡住时，Worker 更新一行静默进展给主 Agent（不打断主 Agent 干活）。即使用户切回主时间线随口问「那个专项现在什么进展」，主 Agent 也能准确作答，不会答非所问。
4. **结束交还与记忆反哺**：任务完成或阶段收尾时，Worker 主动交还该 Thread，向主 Agent 提交清晰的结果摘要与值得长期记住的新偏好/结论；Thread 恢复由主 Agent 直接承接，主 Agent 按自身规则沉淀长期记忆。

### 场景 4：显式停词硬打断、2 分钟未回复兜底与异常自动回流（沿用 Raft 兜底）
- **显式停词**：Worker 正在执行较长回合或方向跑偏时，用户在 Thread 内直接发送停词（如「停」「算了」「取消」「stop」等，含停词后紧跟标点的短句），系统立刻中止该 Worker 当前回合、收回 Thread 控制权并交还主 Agent，避免叫不停。
- **2 分钟未回复兜底**：Worker 正在执行耗时的工具操作，用户在 Thread 内发来新消息；若超过 2 分钟 Worker 既未在 Thread 回复也未给出回应，系统自动将该消息回弹给主 Agent 补答一次，并告知 Worker 无需再重复回答该条消息，避免把用户干晾着。
- **异常/主动收回不丢消息**：无论 Worker 崩溃、节点重启、超时结束，还是主 Agent 主动收回/停止该 Worker，Thread 控制权都自动回到主 Agent，Worker 尚未回复的用户消息按原顺序回流给主 Agent 继续处理，不丢失任何一句话。

### 场景 5：边界保护与既有能力保持
- 主时间线（私聊主时间线或群主时间线）永远不可被移交给 Worker，确保跨话题对话与全局入口始终由主 Agent 掌控。
- PA 参与的含外部成员群 Thread 首版不可移交给 Worker 直接发言，保持既有主 PA 统一出站与防泄密审查闭环。
- 不绑定 Thread 的普通后台 Worker、既有 Work 面板实时轨迹查看、以及 Worker 工具权限审批卡全部保持原有行为不变。

## 验收标准

### Requirement: 可选的 Thread 直交移交与移交范围保护
Global Agent 与 PA 可按需将单条受支持的 Thread 移交给后台 Worker 直接对话，同时保持不移交 Thread 的普通后台 Worker 行为不变，并拒绝越界移交。

#### Scenario: Global Agent 将私聊或群聊 Thread 移交给 Worker
- **GIVEN** 存在一个 Global Agent，且私聊或群聊中存在一条具体 Thread
- **WHEN** 主 Agent 为该专项任务启动或委派 Worker 并指定移交该 Thread
- **THEN** 该 Thread 后续的新消息直接路由给该 Worker 处理，不再在主 Agent 侧产生普通未读催办
- **AND** 主 Agent 可继续在私聊或群聊的主时间线正常响应其他消息，互不阻塞

#### Scenario: PA 将主人 1:1 私聊内的 Thread 移交给 Worker
- **GIVEN** 存在一个已绑定的 PA，且主人与其 1:1 私聊中存在一条具体 Thread
- **WHEN** 主 PA 将该主人私聊 Thread 移交给后台 Worker
- **THEN** 主人在该 Thread 内可直接与该 Worker 多轮往来并收到同一 PA 身份的回复
- **AND** 主 PA 仍独占管理主时间线及所有 PA 专属高危能力（代主人发言、观察源策略、Agent 创建与安全事件通告）

#### Scenario: 拒绝移交主时间线或 PA 外部群 Thread
- **WHEN** 主 Agent 尝试将私聊主时间线、群聊主时间线，或 PA 参与的含外部成员群 Thread 移交给 Worker
- **THEN** 系统明确拒绝该移交请求并说明原因，不产生任何 Thread 控制权转移
- **AND** 原会话继续由主 Agent 正常收发处理

#### Scenario: 普通后台 Worker（未移交 Thread）行为不变
- **WHEN** 主 Agent 启动不绑定任何 Thread 的普通后台 Worker
- **THEN** 该 Worker 仍仅在后台执行并向主 Agent 汇报结果，不获得任何对外聊天发言能力

---

### Requirement: 被移交 Thread 内的双向无损直连与并发互斥
在 Thread 移交期间，用户与 Worker 之间双向无损直连，Worker 可直接产出完整文字、OpenUI 交互卡片与图片/文件附件，且主 Agent 不会与 Worker 在同一 Thread 内并发抢答。

#### Scenario: 用户与 Worker 在 Thread 内多轮直连对话并收到 OpenUI / 附件交付
- **GIVEN** 一条受支持的 Thread 已移交给 Worker（覆盖 DSH 与外部 CLI 运行时）
- **WHEN** 用户在该 Thread 内连续追问、上传图片或文件，并要求给出方案对比或交互式选择
- **THEN** 用户的完整消息与附件直接进入该 Worker，无需主 Agent 转述
- **AND** Worker 直接以同一 Agent 身份在该 Thread 内回复清晰文字、可正常渲染的 OpenUI 交互卡片或文件/图片附件，不经主 Agent 二次压缩改写
- **AND** 群聊 Thread 中多个参与者（多个人类或其他 Agent）的发言均保留真实发送者身份直达该 Worker

#### Scenario: 移交期间主 Agent 不并发抢答且可只读查看与收回
- **GIVEN** 一条 Thread 正由某个 Worker 持有
- **WHEN** 主 Agent 尝试直接向该 Thread 发送普通消息
- **THEN** 系统拒绝该并发发送并提示其应向 Worker 传话或先收回 Thread，避免同一 Thread 出现主 Agent 与 Worker 抢答或自相矛盾
- **AND** 主 Agent 仍可只读查看该 Thread 历史记录，也可随时主动收回控制权或停止该 Worker

---

### Requirement: 轻量化 Worker 边界与三节点上下文一致性闭环
直交 Worker 不注入主 Agent 的 `ROLE.md` / `MEMORY.md`、不直接修改长期记忆；通过求助、越界上抛、静默进展与交还反哺维持主 Agent、Worker 与用户之间的上下文一致。

#### Scenario: Worker 缺少全局记忆或跨会话约定时向主 Agent 求助
- **GIVEN** 一条 Thread 已移交给 Worker，且 Worker 上下文不包含主 Agent 的长期记忆与其他聊天记录
- **WHEN** 用户在 Thread 内问及主 Agent 长期记忆中的偏好、其他聊天的约定或只有主 Agent 掌握的背景
- **THEN** Worker 不会编造该背景，而是向主 Agent 发起求助并在获得主 Agent 补充信息后继续在 Thread 内回复用户

#### Scenario: 用户在 Thread 内提出超出本专项的新需求
- **GIVEN** 一条 Thread 正由 Worker 专注于某项专项任务
- **WHEN** 用户在 Thread 内顺带提出与当前专项无关的新事项
- **THEN** Worker 不越权接管或修改其他会话/任务，而是将用户原话上抛给主 Agent 承接，并在 Thread 内如实说明

#### Scenario: 关键拐点静默同步进展，主 Agent 在主时间线被问起时不答错
- **GIVEN** Worker 在被移交 Thread 内与用户达成方案拍板、方向变更或遇到阻塞，并更新了最新进展摘要
- **WHEN** 用户切回主时间线向主 Agent 询问该专项的最新状态
- **THEN** 主 Agent 无需在普通讨论期间被高频唤醒，也能基于最新进展摘要（或按需只读查看 Thread）准确回答当前状态

#### Scenario: Worker 完成或挂起交还 Thread 并反哺值得记住的信息
- **WHEN** Worker 完成任务或阶段收尾，主动交还该 Thread
- **THEN** Thread 控制权立即归还主 Agent，后续用户在该 Thread 的新消息直接恢复由主 Agent 处理
- **AND** 主 Agent 收到 Worker 的结果摘要以及值得长期记住的事项说明，由主 Agent 自行决定是否更新长期记忆

---

### Requirement: 沿用 Raft 模式的停词硬打断、2 分钟未回复兜底与异常自动回流
系统为被移交 Thread 提供确定性的用户控制与故障恢复护栏，避免长回合晾着用户、叫不停 Worker 或异常丢消息。

#### Scenario: 用户发送显式停词立即中止 Worker 并归还 Thread
- **GIVEN** Worker 正在持有某条 Thread 并执行中
- **WHEN** 人类用户在 Thread 内发送显式停词（如「停」「停下」「先停」「别做了」「不用了」「算了」「取消」「stop」「cancel」「never mind」，或以停词紧跟标点开头的短句）
- **THEN** 系统立即中止该 Worker 当前回合、解除该 Thread 的移交状态并将控制权归还主 Agent
- **AND** 主 Agent 收到明确的中止交接通知并接管后续对话；包含停词但非停止意图的普通问句（如「stop the build?」）不会误触发硬中止

#### Scenario: 人类消息 2 分钟未获 Worker 回复时自动回弹主 Agent 补答
- **GIVEN** Worker 正持有某条 Thread（无论正在运行长回合还是空闲未回）
- **WHEN** 人类用户在 Thread 内发送一条非停词消息，且 2 分钟内 Worker 既未在该 Thread 回复也未给出回应
- **THEN** 系统自动将该消息回弹给主 Agent 并开放一次补答机会，由主 Agent 在 Thread 内及时响应用户
- **AND** 同时通知该 Worker 不要再重复回答该条消息，且同一条消息不会重复回弹第二次

#### Scenario: Worker 异常退出、重启或被主 Agent 主动收回时自动回流未答消息
- **GIVEN** Worker 持有某条 Thread，且队列中存在尚未回复的用户消息
- **WHEN** Worker 进程异常退出、节点重启恢复或主 Agent 主动收回/停止该 Worker
- **THEN** 系统自动解除该 Thread 的移交绑定，将该 Thread 归还主 Agent
- **AND** Worker 尚未回复的用户消息按原始顺序回流给主 Agent 处理，不静默丢失

---

### Requirement: 兼容既有界面、Work 可观测性与工具权限审批
首版沿用既有聊天 Thread 与 Work 面板体验，不新增前端专属状态条，且既有安全审批链路不受破坏。

#### Scenario: 用户通过既有 Thread、Work 面板与审批卡完成全流程交互
- **GIVEN** 一条 Thread 已移交给 Worker
- **WHEN** 用户在 Web、Desktop 或 iOS 打开该 Thread 对话、打开既有 Work 面板查看执行过程，或触发需要人工确认的工具操作
- **THEN** Thread 内以同一 Agent 身份正常显示回复、OpenUI 卡片与附件，无需新增专用顶栏状态条
- **AND** 既有 Work 面板继续展示该 Worker 的执行轨迹，工具权限审批仍独立弹出由主人确认，不依赖主 Agent 空闲

## 范围与非目标

- **在范围**：
  - Global Agent（私聊 Thread 与群聊 Thread）及 PA（主人 1:1 私聊 Thread）的可选 Thread 直交 Worker 机制（同时覆盖 DSH 与外部 CLI 运行时）。
  - 持久化 Thread 移交路由、入站直投、主 Agent 并发写锁、按需只读与收回/停止回流。
  - Worker 侧聚焦当前 Thread 的最小作用域协作工具（读/回当前 Thread 含 OpenUI 交互卡片与图片/文件、结构化上报主 Agent、带 `worth_remembering` 的交还）及外部 CLI Worker 的 `nano-interactive-ui` Skill 可用性保障。
  - 沿用 Raft 模式的显式停词硬打断、2 分钟未回复回弹主 Agent 兜底与异常/重启自动回流。
  - 相关随包内置 Skill / 文档（如 `nanoassistant-docs`、`nano-ongoing-work` 等受影响指引）同步。
- **非目标**：
  - 不允许移交私聊主时间线或群聊主时间线。
  - 首版不支持 PA 含外部成员的群 Thread 直交（留作后续独立演进双作用域出站防泄密审查）。
  - 不向 Worker 注入主 Agent 的 `ROLE.md` 或 `MEMORY.md`，也不允许 Worker 直接写长期记忆文件。
  - 首版不在 Web / Desktop / iOS 前端新增专属 Thread 顶栏状态条或停止按钮。
  - 不支持 Worker 再委派下级一级 Worker（禁止套娃），也不下放任何 PA 专属高危能力（代主人发言、观察源变更、Agent 创建、安全事件通告）。
  - 不引入 Raft 式的独立版本化 HTML Artifact 审阅平台或 `Side Ask` / `View Context` 系统。
