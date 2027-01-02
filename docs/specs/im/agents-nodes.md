# IM - Agents and Nodes Specification

> 对齐: feat-1270
> 上级: [IM Specification](spec.md)

## Purpose

首次安装与模型/助手引导、Agent 配置中心、外部 channel 控制面、节点绑定、节点状态、runtime 能力解析、用户维事件流和配置 RPC 的 IM 契约。

## Requirements

### Requirement: 创建助手时可选择统一且可辨认的角色头像

#### Scenario: 创建与恢复
- **WHEN** 用户首次设置 PA、创建 PA 或创建普通 Agent
- **THEN** Web 提供已预选且可更换的头像，直接使用默认形象即可完成创建。PA 与普通 Agent 的轮廓可辨。
- **AND** IM 随创建请求保存可选的 `avatar_variant`（整数 0–23），恢复已受理的待确认请求时保留原选择。头像属于 IM 身份资料，不进入执行配置请求及其运行时指纹。

#### Scenario: 在不同聊天入口识别同一角色
- **WHEN** 用户查看绑定、联系人、会话成员、提及候选或历史与实时消息
- **THEN** 各入口使用同一头像；未选头像的已有 Agent 按稳定 ID 获得默认形象，改名后仍保持。头像可以相同，姓名仍显示。
- **AND** Web IM 按身份 ID 展示头像，消息、已读回执和搜索结果可使用不同尺寸。同名身份各自保留所选头像。成员离群后，历史回执仍能识别原收件人。
- **AND** PA 代主人发言时保留主人的身份呈现。

### Requirement: 旧 approval_mode 只读退场，由统一 runtime_mode 承接每助手权限模式

历史内置 DSH 助手的旧字段 `approval_mode` 退场为兼容只读字段（不可再通过 UI 或 API 新增/改写 `cc`/`dsh` 规则），由统一两级权限模式契约（节点级 `gateway.runtime_default_modes` + 每助手 `runtime_mode`）取代，详见本文件末尾「节点与每助手统一权限模式（`runtime_mode`）」。

#### Scenario: 旧字段只读兼容与统一入口承接
- 创建和编辑页不再暴露旧 `approval_mode` 选择器，改由统一 `runtime_mode` 选择器承接内置 DSH 三档（`手动确认` / `智能守护（推荐）` / `本地全自动`）与外部 CLI / 自定义 ACP 原生权限模式。历史旧配置 `approval_mode=cc` 保留原只读兼容运行态直至用户主动切换为 `runtime_mode`；显式尝试改写旧 `approval_mode` 返回 `422 approval_mode_locked`。
#### Scenario: 下一轮采用选择
- 同引擎内切换 `runtime_mode` 保留原会话上下文；进行中的整轮与已发出的人工审批保持原请求，聊天历史保留。
#### Scenario: 保存未成功
- **WHEN** 节点离线、版本冲突或应用结果尚未确认
- **THEN** 按既有配置 operation 语义显示失败或待确认，不宣称候选模式生效；恢复后可继续操作。
#### Scenario: 继承项显示实际生效模式
- `runtime_mode = null` 表示跟随所属电脑该引擎的默认权限模式，各入口统一展示实际生效模式名称与风险等级（历史 `approval_mode=cc` 未迁移前保持兼容读取，不静默改写）。

### Requirement: Agent 配置页可设置有序备用模型，且默认不占地方

Agent 新建页与编辑页的主模型选择器仍在原位置。备用模型是紧挨该选择器的次要入口：默认收起，不把表单撑高；未展开时仍能看出已配备用数量。展开后从该节点可用模型目录按优先级添加与主模型不同的模型，保存后再次打开顺序不变。清空备用并保存后与从未配置等价。自动切换不会改写页面上保存的主模型。

#### Scenario: 默认折叠，主模型选择仍是重点
- **WHEN** 打开 Agent 新建页或编辑页
- **THEN** 主模型选择器仍在原位置，可单独完成「这个 Agent 用哪个模型」
- **AND** 备用模型区域默认收起，不把表单撑高到需要滚动才能看到主模型以外的常用项

#### Scenario: 展开后按序添加备用并保存
- **GIVEN** 该 Agent 所在节点有多个可用模型
- **WHEN** 用户展开备用区域，按优先级加入一个或多个与主模型不同的模型并保存
- **THEN** 再次打开该 Agent 编辑页时，展开后仍看到同一顺序的备用列表
- **AND** 未展开时仍能看出已配备用数量，不必先展开才能知道配没配

#### Scenario: 清空备用后与从未配置等价
- **GIVEN** 某 Agent 已保存过备用列表
- **WHEN** 用户把备用全部去掉并保存
- **THEN** 该 Agent 不再有备用链

#### Scenario: 自动切换不改写编辑页主模型
- **GIVEN** 某聊天已经自动改用备用模型
- **WHEN** 用户打开该 Agent 的编辑页
- **THEN** 主模型选择器与备用列表仍是保存过的配置

### Requirement: Agent 配置中心可读可改，版本乐观锁，新运行配置由既有聊天下一轮新回复采用

前端经 `/im/v1/agents/*` 读写 Agent 展示与运行配置，配置以 `profile_version` 乐观锁持久化。展示字段更新立即反映在 UI；model、有序 `model_fallbacks`、其可空 `reasoning_effort`、skills、tools 与运行 features 等配置由 Gateway 在每个既有聊天下一轮新回复开始时采用，并保持该聊天历史。完整配置不在已进行的整轮中切换。Global 或个人助手主动切换主引擎或模型先验证候选，再有界结束可中断主轮并交接；可调用工具的取消选择例外地立即收缩，新增工具仍等待当前执行空闲后的完整配置应用，不中断已开始的工具调用。IM 自有字段在 live 快照合并时仍以持久值为准。公开 Agent profile 和能力目录都不提供 `system_prompt` 或上游请求参数。缺省或空的 `model_fallbacks` 与从未配置等价。

本次取消选择若会撤销仍被开启 Feature、有效业务责任或正在执行的工具调用需要的能力，保存先被拒绝；只有通过依赖与占用校验的变更才进入上述生效流程。普通运行中不因此阻止无关配置更新。

#### Scenario: 读配置暴露稳定字段集
- **WHEN** 前端读取 Agent 配置
- **THEN** 响应保留既有稳定配置字段、可空 `reasoning_effort`、有序 `model_fallbacks` 及 profile version
- **AND** 角色正文通过独立 ROLE 接口读取，配置不含 `custom_prompt` 或 `system_prompt`

#### Scenario: 新离线请求不产生配置操作
- **GIVEN** Agent 所属节点当前不可达
- **WHEN** 用户或客户端提交新的配置修改
- **THEN** 页面禁用提交，服务端拒绝该请求且不创建新候选操作或修改已提交配置
- **AND** 先前已经接受的操作继续使用原操作标识确认结果，不因断线被删除或标成功

#### Scenario: PATCH 经 Gateway 可恢复 apply 后持久化运行配置并保持乐观锁
- **GIVEN** 节点当前可达，且没有阻止本次修改的未确认操作
- **WHEN** 前端带当前 profile version 保存配置
- **THEN** IM 先持久化候选 configuration operation，并取得 owning Gateway 对完整候选配置的成功 apply operation 结果，再持久化 profile
- **AND** 成功响应与随后读取反映持久值；过期 version 被拒且不覆盖新值

#### Scenario: 既有聊天下一轮新回复采用成功保存的运行配置
- **GIVEN** 某聊天已形成历史且当前没有新回复在开始
- **WHEN** 用户成功更新 Agent 运行配置后回到该聊天发消息
- **THEN** 下一轮新回复使用更新后的模型、备用列表和推理强度，并延续原聊天历史

#### Scenario: 保存的推理强度必须属于 Gateway apply 时的有效模型目录
- **GIVEN** Agent 明确选择模型 M，或继承 Gateway 的平台默认模型 M
- **WHEN** 前端保存 M 的推理强度
- **THEN** Gateway 在 apply 时以 M 的当前能力验证该选择并确认其本地配置已落地后，IM 才持久化
- **AND** 当目录已更新而该强度失效时返回冲突、不写新 profile，也不表示保存成功

#### Scenario: 保存的备用模型必须属于 Gateway apply 时的有效模型目录
- **GIVEN** 该节点当前可用模型目录
- **WHEN** 前端保存 `model_fallbacks`
- **THEN** Gateway 在 apply 时确认每一项都在目录中、与当时有效主模型不同，并去重保序
- **AND** 目录外的项返回冲突、不写新 profile

#### Scenario: Gateway 成功 apply 后 IM 乐观锁失败会恢复 Gateway 原配置
- **GIVEN** Gateway 已成功 apply 一个候选 Agent 配置
- **WHEN** IM 以该请求的 profile version 持久化时发现并发配置已先保存
- **THEN** IM 在返回冲突前请求 Gateway 恢复之前已确认的完整配置，前端不显示候选配置已保存

#### Scenario: 已落盘但 ACK 丢失的配置操作可恢复而不伪装旧值成功
- **GIVEN** IM 已保存一个 Agent 配置 operation，Gateway 已落盘候选配置和 applied receipt
- **WHEN** ACK frame 丢失、连接重连或 IM 在 profile 持久化前重启
- **THEN** IM 使用同一 operation id 重试或查询 Gateway operation status
- **AND** 结果仍不可确认时 API 返回结构化 `503 config_apply_pending`（可含 `operation_id`、`changed_keys`、`reason`、`started_at`），不把旧 profile 显示为已经保存的当前配置；节点重连同样自动触发未决操作收敛
- **AND** 完整请求已收到后，HTTP 连接允许等待既有节点确认流程返回；不因短于该流程的 socket 空闲超时提前断开。请求体接收时限与大小限制继续生效。

#### Scenario: 独立能力开关单项即时提交与忙碌等待非阻塞收敛
- **GIVEN** 节点在线且用户位于「能力管理」或「自动化」页
- **WHEN** 用户拨动任意独立能力开关（含 `computer_use`、其他 Features、自动化开关、单项 Tool 或 Skill）
- **THEN** 通过依赖与占用校验后立即以服务端已确认配置为基线乐观切换并提交该项变更，无二次确认弹窗，能力管理页不显示底部整页保存栏；基本资料、模型/引擎/推理强度与 Heartbeat 间隔表单保留整组保存且互不干扰
- **AND** 若助手正在执行回复，节点在进入 `apply` 阶段后短宽限内快返 `pending`（`reason: waiting_idle`）并在后台完成应用后主动向 IM 上报 `agent.config.apply.result`；IM 收敛落账后广播 `agent.config.updated`，前端原位或以非遮挡后台轻提示更新结果；在 `applying`/`waiting_idle`/`verifying` 期间开关保持可交互、允许用户随时反拨并按最后一次选择排队收敛，晚到的旧成功回执不使开关回跳，已被更新选择覆盖的旧失败回执静默丢弃不残留过期红字
- **AND** `pending_operation` 存在期间，`GET /im/v1/agents/:agent_id/settings` 优先复用在线节点同连接已缓存的 `live_capabilities` 与结构化 `pending_operation`；同连接冷缓存时发起只读实时能力目录探测以返回真实 `live_capabilities`（仅在线探测失败/超时或离线时回退只读展示快照，展示快照仍不授予能力写许可），前端（Web/Desktop/iOS）不清空工具/技能目录、不整片锁死能力开关、不阻断离开或切去聊天，也不因后台刷新造成垂直布局跳动
- **AND** 配置拒单透传结构化 `error_code`；主运行引擎从内置切换至外部引擎时，`changed_keys` 以 `main_runtime` 为首并排除系统附带关闭的 `feature:plugin_management`

#### Scenario: 电脑操作开关与本机桌面权限分层呈现
- **GIVEN** 节点能力目录携带只读 `desktop_permissions` 快照且 `computer_use` 已开启
- **WHEN** macOS 节点缺少「辅助功能」或「屏幕录制」权限
- **THEN** 「电脑操作」开关保持开启态，页面分层展示「本机桌面权限」缺项说明并指名运行电脑，提供「重新检测」入口以 `GET /im/v1/agents/:agent_id/settings?refresh=1` 绕过缓存刷新权限状态

#### Scenario: 配置接口遇到代理错误页面
- **WHEN** 加载或保存 Agent 配置时，代理返回 HTML 或其他非业务 JSON 错误
- **THEN** 页面显示当前语言的简短服务器响应提示和 HTTP 状态，保留正在编辑的内容，不展示代理页面源码，也不自动重发修改请求
- **AND** 业务 JSON 中的待确认状态、冲突原因与操作标识继续用于原有恢复流程

#### Scenario: 创建 Agent 的已应用结果丢失后可恢复
- **GIVEN** Gateway 已创建并为某 create operation 持久化 applied receipt
- **WHEN** IM 未收到 create ACK 或在写入 profile 前重启
- **THEN** IM 通过该 operation status 得到 canonical Agent payload 后创建 profile
- **AND** 同一 operation 重试不会在 Gateway 创建第二个 workspace 或第二次发布配置
- **AND** 若旧的 `gateway_applied` 创建操作在连接目录迁移后出现工作区路径文本变化或 `workspace_is_default` 缺失，IM 经实时节点配置核实当前工作区一致后安全收敛该笔操作并清除待认领标记，绝不以历史创建回执倒灌覆盖已迁移的现行配置

#### Scenario: live 合并保留 IM 自有字段
- **GIVEN** 持久 profile 含 IM 自有运行字段
- **WHEN** IM 拉取并合并 Gateway live snapshot
- **THEN** live payload 省略这些字段时不把持久值清空

#### Scenario: heartbeat cadence 返回真实配置值
- **WHEN** 前端读取某 Agent 的 heartbeat cadence
- **THEN** 返回该 Agent 的真实 `heartbeat.every` 配置值；未配置时体现为默认 `30m`

### Requirement: Agent 用户角色约定唯一入口与系统配置预览

#### Scenario: 查看与编辑用户角色
- **WHEN** 管理者在Web或iOS创建、查看或编辑Agent
- **THEN** 只提供角色约定入口，不提供独立Custom Instructions，不读写custom_prompt。ROLE 通过独立版本接口持久化，普通配置 API 不覆盖其正文；Web 配置页统一通过 Save Agent 提交本页已修改字段。

#### Scenario: 稳定系统配置预览
- **WHEN** 管理者查看提示词预览
- **THEN** 展示适用系统角色与所选能力；PA服务默认指导由系统提供。已有助手预览只读该助手已保存的 ROLE.md；新建预览不读取其他助手的角色。两者均不把未保存的角色草稿视为已生效内容，不展示记忆和聊天。

#### Scenario: 一次性迁移退休用户配置
- **WHEN** 获授权部署新版
- **THEN** 按unit部署提示词将应保留的旧用户指令归入ROLE，去除旧字段；产品不自动迁移或兼容读取custom_prompt/system_prompt。

### Requirement: Agent 配置保存与聊天实际采用状态分离

IM 持久化 Agent 配置并用 `profile_version` 做乐观锁；保存成功表示新的期望配置可供 Gateway 同步，不表示所有既有聊天已经采用。名称、头像、描述等展示字段不会被解释为模型上下文缓存边界。运行配置真正应用到某个聊天时，由 Gateway 单独上报实际采用事实。

#### Scenario: 运行配置成功保存后由各聊天惰性采用
- **GIVEN** 同一 Agent 有多个既有聊天
- **WHEN** 用户成功保存会改变后续模型请求的配置
- **THEN** IM 持久化新配置并通知 Gateway
- **AND** 不在保存时向所有休眠聊天批量插入配置边界

#### Scenario: 纯展示字段保存不产生运行边界
- **WHEN** 用户只修改 Agent 名称、头像或描述并保存
- **THEN** 配置读取反映新展示信息，但既有聊天不出现上下文缓存边界

#### Scenario: 保存失败不产生实际采用事实
- **WHEN** Agent 配置因版本冲突、校验或网络错误未保存
- **THEN** IM 不产生配置已采用的聊天边界，既有配置保持权威
- **AND** 配置页仅在保存或冲突处理区反馈同一次失败。版本冲突时可先核对最新配置，保留草稿或明确放弃，不自动覆盖。

### Requirement: Agent 配置页可管理 skill_view 工具

前端在 Agent 配置页把 `skill_view` 作为普通可选工具呈现;未显式配置工具白名单的 Agent 默认启用它, 显式白名单仍精确表达用户选择。

#### Scenario: 新建 agent 时默认选中 skill_view
- **WHEN** 用户在 IM 新建 PA agent 并进入工具选择区域
- **THEN** `skill_view` 出现在可选工具列表中
- **AND** 默认处于选中状态

#### Scenario: 用户取消 skill_view 后保存配置
- **WHEN** 用户在 agent 配置页取消选择 `skill_view` 并保存
- **THEN** IM 持久化该 agent 的显式工具白名单
- **AND** 白名单不包含 `skill_view`

#### Scenario: 已显式配置工具白名单的 agent 不自动选回 skill_view
- **GIVEN** agent 已持久化显式工具白名单,且其中不包含 `skill_view`
- **WHEN** 用户再次打开该 agent 配置页
- **THEN** `skill_view` 显示为未选中

### Requirement: PA 产品说明书 skill 可默认启用和关闭

Gateway 当前版本提供产品说明书 skill 时，IM 把它作为普通全局 skill 呈现在 Agent 配置中。新建 Agent 默认不禁用产品说明书；已有 Agent 的 Skill 禁用名单保持权威，资源刷新不改写选择。

#### Scenario: 新建 Agent 默认选中产品说明书

- **WHEN** 用户在在线节点下新建 PA Agent 并查看 skill 选择
- **THEN** 产品说明书出现在全局 skill 列表中并默认选中

#### Scenario: 已有显式选择不因升级改变

- **GIVEN** 某 Agent 已在禁用名单中关闭产品说明书
- **WHEN** Gateway 升级、刷新内置资源并重新连接 IM
- **THEN** 该 Agent 原有禁用选择保持不变，产品说明书显示为未选中

#### Scenario: 用户关闭或重新开启产品说明书

- **WHEN** 用户在 Agent 配置中取消或重新选中产品说明书并成功保存
- **THEN** 该 Agent 后续新回复分别不再使用或恢复使用产品说明书

### Requirement: Skill 使用统计 API

浏览器前端可按 Agent 查询 Skill 使用统计；IM 通过在线 Gateway 读取对应 Agent 的运行态使用数据，离线时以前端可处理的方式降级。使用统计独立于 Skill 自进化开关。

统计只计入新版统计逻辑启用后的新使用，并明确首次计数时间；旧版总数和调用样本不回填。按产品 Agent 归属持久累计和最近 30 个 UTC 日的趋势；最近调用引用仅为证据样本，截断不得改变累计/趋势或其他 Agent 的记录。窗口及统计起点之前的日期不显示为已确认零调用。

#### Scenario: 关闭自进化时统计正常使用
- WHEN Agent 关闭 Skill 自进化后使用同一 Skill 超过 60 次
- THEN 新累计和对应日期趋势完整计数并跨重启保留，仍遵循调用去重。

#### Scenario: 共享 Skill 分别计数
- WHEN 多个 Agent 使用共享 Skill，早期调用引用已被后续样本挤出
- THEN 每个 Agent 的新统计保持，仅展示自身新调用引用。

#### Scenario: 旧记录与新统计起点
- WHEN 旧 Skill 尚未产生新版计数
- THEN 显示尚无新调用，不把旧累计或截断样本当成新统计。
- WHEN 产生新使用
- THEN 从实际首次新使用起累计，明确展示统计起点与 UTC 日期窗口。

#### Scenario: 查询 agent 的 skill 使用统计
- WHEN 浏览器前端请求 GET /im/v1/agents/:agentId/skills/usage 或设置页的 usage section
- THEN 返回该 Agent 的 Skill 使用数据，包含 name、source、state、use_count、last_used_at、session_refs 以及新统计起点/日期窗口。
- AND source 至少支持用户创建、历史会话蒸馏、自动创建、自动批量优化与 unknown。

#### Scenario: agent 离线时查询 skill 统计
- WHEN Agent 不在线或 Gateway 无法到达
- THEN 设置页只展示带新版起点/日期字段的缓存，并明确来源和采集时间；旧 usage 缓存视为不可用。直读接口保留离线不可用语义。
- AND 在线旧形状或读取失败也不得将旧计数默认包装为新统计。

#### Scenario: 累计超过当前窗口
- WHEN 早期新调用移出最近 30 日窗口
- THEN Web/iOS 新累计仍保留，窗口调用数单独标明；图表使用服务端 UTC 日期，起点前桶在 Web 标为未纳入统计、在 iOS 省略，无新统计显示空态。

### Requirement: HEARTBEAT.md 只读预览与 cron 任务管理经 WS RPC 代理到 gateway（feat-394-M13 决策 G）

IM 进程**绝不**直读 gateway 侧 workspace 文件（IM 与 gateway 可跨机）。相关 endpoint 均经 WS RPC 将请求委托给目标节点 gateway，由 gateway 读写其本地 workspace 后回包，IM 做路由转发与离线降级。

#### Scenario: 获取 HEARTBEAT.md 预览内容
- **WHEN** 前端 `GET /im/v1/agents/{id}/heartbeat-md`
- **THEN** 200 返回 `{content: string, node_online: bool}`；节点在线时 content 为 `HEARTBEAT.md` 内容 （文件不存在则空串）；节点离线或 RPC 超时时 `{content:"", node_online:false}`

#### Scenario: 列 cron 任务经 RPC 代理
- **WHEN** 前端 `GET /im/v1/agents/{id}/cron/jobs`
- **THEN** 在线成功时 200 返回 jobs 数组；节点离线或超时时返回明确不可用错误，不以空数组冒充无任务，也不直读 gateway 侧文件

#### Scenario: Web 概览和自动化管理当前计划
- **WHEN** 主人在概览或自动化查看当前计划
- **THEN** 展示已取得列表中仍有效（`active`）与已暂停（`paused`）的计划并清晰区分「运行中 / 已暂停」状态；到达计划时间但尚未投递的 `active` 计划仍保留，不能仅按时间隐藏；已结束（`ended`）历史记录不在当前计划列表展示
- **AND** 使用标准日历重复规则（`rrule`）创建的周期任务展示为人类可读的规律描述，仅单次（如 `COUNT=1`）标为单次，不得将重复 `rrule` 误标为「单次」；无运行中或已暂停计划时显示“暂无待执行的定时任务”；离线快照继续显示来源提示，不宣称实时状态
- **AND** `active` 任务分层展示任务信息与带时区的下次执行时间；`paused` 任务在下次执行槽位明确显示「已暂停（恢复后继续）」而非陈旧或过期的原触发时间戳，窄容器改为上下排列；详情默认收起执行指令和原始规则（含 `rrule` / `cron` 原文），取消操作位于详情内并沿用当前可信状态保护；本页不新增手工暂停/恢复或创建/编辑表单
- **AND** 页面隐藏已结束记录不删除底层历史，也不表示后续工作执行成功；列表沿用现有查询刷新机制

#### Scenario: 删 cron 任务经 RPC 代理
- **WHEN** 前端 `DELETE /im/v1/agents/{id}/cron/jobs/{job_id}`
- **THEN** 204 表示删除成功；节点离线或 RPC 超时返回明确不可用错误，只有已确认 job_id 不存在才返回 404

#### Scenario: 离线查看已取得内容
- **GIVEN** 页面已成功取得 HEARTBEAT.md 或提示词预览，或 IM 曾成功取得该 Agent 的任务列表
- **WHEN** 节点失联或再次读取失败
- **THEN** 页面保留已取得的文件预览或最后同步任务列表并标明时间，禁止重新生成预览与删除任务
- **AND** 新页面没有取得文件预览时显示暂时无法获取，不能把离线响应中的空内容当作空文件；真实成功空结果仍可显示为空

#### Scenario: Web 概览管理当前计划
- 主人在概览查看已启用的当前计划，自动化独占定时开关，且不论开关状态都能查询已保存安排。两处共用完整当前列表和详情、取消，限 active / paused，不含 ended；保留上一版 RPC、时区、重复规律、暂停说明、来源、只读、空态和取消保护。

### Requirement: Agent 创建必须挂在已绑定且在线的节点下,workspace_root 仅在创建时由节点确定

前端在节点下创建 Agent(`POST /im/v1/nodes/{node_id}/agents`):IM 校验该节点已绑定、归属当前
owner；经网关 `agent.create` 由节点分配或校验 workspace root，成功回传 canonical
`workspace_root` 与 `workspace_is_default` 后 IM 才持久化 `AgentProfile`。创建页初态告知默认自动分配，有模板和非空 Agent ID 时直接展示目标 Gateway 返回的真实默认路径，无需展开；用户不修改时不发送该展示路径。在 Web、iOS、Desktop 远端节点或不支持原生目录选择的旧版 Desktop 壳中，用户点击「自定义路径」后页面原地显示预填该默认路径的自定义输入框，只有编辑态的非空输入才作为 custom root 原样发给 Gateway；在支持 `directoryPicker` 能力的 Crewden Desktop 且目标节点为本机节点时，默认态提供「选择文件夹」一键呼出操作系统原生目录选择窗口（取消保留默认态），选定后进入自定义态回填规范化绝对路径并保留可编辑输入框与「更换」「使用默认路径」，未手动改写前原地展示温和提示并直接携带 `confirm_existing_workspace: true` 一次提交完成创建，手动改写后则恢复既有已有目录二次确认，切换节点时自动重置自定义路径与确认态。未知节点在 owner 门禁处 404，重复 `agent_id` 409。

IM 为每个尚未落 profile 的创建请求先持久化一个仅限该请求的 `create_operation_id`，并把它随
`agent.create` 发送给目标 Gateway。Gateway 仅把已持久化的 operation id 写入新 Agent 本地配置，
在 `agent.created` 和后续 `node.register.agent_create_operations` 中原样回传。若 Gateway 已落地而
`agent.created` 响应丢失，只有同一 owner、node、agent 与请求内容的重试，且 Gateway 回传同一
operation id、已持久化 root/provenance/display identity 时，才能原子认领那条待认领 profile；成功
认领后 operation 与待认领标记都清除。普通 `node.register` 首见 profile、预配置 Agent 和任意
operation-id 广告都不是可认领证据；任意一次正常 profile 更新也会清除未认领标记。

#### Scenario: 打开 Web 创建页时即可填写身份
- **WHEN** 用户从 Agent 列表打开创建页，节点列表或所选节点的能力目录仍在加载
- **THEN** 用户可以填写 名字、Agent ID 与角色约定；配置加载完成或失败后重试，已输入的身份信息保留
- **AND** 页面在确认可用节点与配置后开放提交；无绑定设备时提供设备管理入口
- **AND** 浏览器可用 `GET /im/v1/nodes?include=creation_capabilities` 随列表取得默认在线节点已确认的创建配置。仅同一所有者与当前有效连接的缓存可被附带；未命中时字段缺省，再按所选节点读取能力。

#### Scenario: 切换创建节点仍以全局模式创建
- **GIVEN** 用户在创建页填写助手信息
- **WHEN** 用户切换到另一个可创建 Agent 的节点
- **THEN** 不显示模式选择器，最终创建请求使用全局模式

#### Scenario: 创建页显示真实默认路径并原地编辑
- **GIVEN** 当前 owner 在非本机原生目录选择场景（Web、iOS、Desktop 选中远端节点，或不支持原生目录选择的旧版 Desktop 壳）选中在线节点 `node-1` 并填写 Agent ID A
- **WHEN** 页面取得节点能力
- **THEN** Workspace 区直接显示 `default_workspace_template` 以 A 展开的真实默认路径，不显示默认/自定义
  模式选择器、重复节点 ID 或重复 outcome 文案
- **WHEN** 用户点击「自定义路径」
- **THEN** 原地显示自动聚焦的自定义路径输入框，且初始值为该 ID 对应的默认路径

#### Scenario: Desktop 为本机节点一键唤起原生目录选择器并一次创建已有目录
- **GIVEN** 用户在支持 `directoryPicker` 能力的 Crewden Desktop（macOS 或 Windows）打开新建 Agent 页面，且当前选中的目标节点为本机节点
- **WHEN** 用户在默认态点击「选择文件夹」并在系统原生目录选择窗口中取消
- **THEN** 工作区保持默认自动创建态且不显示错误提示，已填身份信息保留
- **WHEN** 用户点击「选择文件夹」并在系统原生窗口选定本机文件夹 P 后直接点击「创建 Agent」
- **THEN** 页面切入自定义态并回填规范化路径 P，保留可编辑输入框及「更换」「使用默认路径」，原地展示温和提示（不覆盖已有文件、助手后续可读写此目录文件）而不要求先拦截勾选，一次提交即完成创建
- **WHEN** 用户在原生选定 P 后手动改写输入框内容，或将目标节点切换为另一台电脑
- **THEN** 手动改写立即撤销原生免拦截确认（指向已有目录时按既有流程触发二次勾选确认）；切换节点时工作区自动重置为目标节点的默认自动分配，不将本机路径带入远端节点

#### Scenario: 在已知节点创建返回带 node_id+workspace_root 的配置
- **GIVEN** 当前 owner 名下一个已知节点 `node-1`
- **WHEN** 用户不修改默认路径并创建 Agent
- **THEN** 201 返回与 `GET .../config` 同形的配置体,`node_id == "node-1"`、`workspace_root` 为节点回传值、`workspace_is_default` 反映是否默认路径、`profile_version == 1`

#### Scenario: 修改预填路径后创建自定义 workspace
- **GIVEN** 用户把预填路径修改为 P，P 尚不存在且父目录存在并可用
- **WHEN** 用户完成创建
- **THEN** 201 返回 Gateway canonicalized 的 `workspace_root == P`、`workspace_is_default == false`

#### Scenario: 自定义路径由节点校验并在已有目录前确认
- **WHEN** P 的父目录不存在或不可用，或 P 存在但不是目录
- **THEN** 不创建 AgentProfile，页面在路径字段说明 Gateway 返回的稳定错误原因
- **WHEN** 用户通过手动输入或手动改写指定路径 P 且 P 是已有目录
- **THEN** 第一次提交不创建并明确提醒；用户确认后才创建，且不覆盖已有文件
- **AND** 同一节点的多个 Agent 可共享同一 canonical workspace 目录（各自状态隔离在独立 `~/.nanoassistant/agents/<agentId>/`），不再按 workspace 唯一性拦截创建

#### Scenario: 重复 agent_id 与未知节点被拒
- **WHEN** 前端以已存在的 `agent_id` 再次创建
- **THEN** 409 `{detail:"agent_id already exists"}`
- **WHEN** 前端向不存在的 `node_id` 创建
- **THEN** 404 `{detail:"node_id not found"}`(owner-scope 门禁先于网关派发拦下)

#### Scenario: 丢失创建响应可由同一 durable operation 恢复一次
- **GIVEN** IM 已为 owner O 在节点 N 创建 Agent A 保留 operation X，Gateway 已持久化 A 但
  `agent.created` 响应在 IM 落 profile 前丢失
- **WHEN** Gateway 重连并以 `agent_create_operations[A] == X` 注册，O 以同一创建内容重试
- **THEN** IM 仅在 Gateway 回传同一 X、root/provenance 与已注册镜像一致且 display identity 不变时
  原子认领 A，并返回 201
- **AND** 认领后任意重复创建仍返回 409

#### Scenario: 常规注册或 profile 更新不可成为创建恢复凭据
- **GIVEN** A 是普通 `node.register` 首见 profile、预配置 Agent，或其 profile 已通过 PATCH 正常更新
- **WHEN** 任意用户对 A 发送创建请求，或 Gateway 广告不存在/不匹配的 operation id
- **THEN** IM 返回 409，不派发恢复式创建，也不改变 A 的 owner、root、provenance 或展示字段

#### Scenario: 初始角色与创建结果一致
- **WHEN** 用户通过客户端或PA提交带initial_role的创建请求
- **THEN** 仅在目标 Agent 私有目录 `~/.nanoassistant/agents/<agentId>/ROLE.md` 实际保存该角色后才确认创建成功；正文不得超过2,000 UTF-16单元。未填写时保持角色未设置，不因共享已有工作区与其他 Agent 的 `ROLE.md` 冲突。
- **AND** 初始角色仅在持久创建意图中保留，不成为长期配置副本。重复请求必须匹配同一初始角色，创建完成后的恢复不覆盖后续用户编辑。
- **AND** 每个新 Agent 拥有独立的私有 `ROLE.md`，共享已有工作区不会触发与其他 Agent 的角色冲突。普通配置更新不能提交 initial_role。

### Requirement: 桌面 Agent 页面提供连续导航，并保护新建草稿

桌面端从 Agent 列表或节点入口进入新建页，以及打开或切换既有 Agent 详情时，保持 Agent 导航栏。详情请求处于 loading 或 initial error 时，导航栏仍可用，内容区显示局部 loading/error 状态与可重试操作；移动端保持单栏流程。用户一旦编辑新建表单，任何站内离开操作都必须先确认，避免草稿因误触丢失。

#### Scenario: 桌面端两个新建入口保持 Agent 导航
- **WHEN** 用户在桌面端打开 `/settings/agents/new` 或 `/settings/nodes/{node_id}/agents/new`
- **THEN** 新建页显示已有 Agent 的导航栏，并可在未编辑表单时直接切换
- **AND** 移动端仍只显示单栏创建流程

#### Scenario: 桌面端详情切换期间保持 Agent 导航
- **WHEN** 用户在桌面端打开或从一个 Agent 切换到另一个 Agent，详情请求处于 loading 或返回 initial error
- **THEN** Agent 导航栏保持可见且可切换，内容区仅显示该 Agent 的局部 loading/error 状态
- **AND** error 状态提供重试操作，移动端仍只显示单栏内容

#### Scenario: 有草稿时确认站内离开
- **GIVEN** 用户已编辑新建 Agent 表单但尚未提交
- **WHEN** 用户通过 Agent 导航、取消、应用导航、用户菜单或浏览器后退离开页面
- **THEN** 页面要求确认退出，取消确认后保留当前草稿
- **AND** 用户确认后才进入原目标

#### Scenario: 响应式切换保留编辑现场
- **GIVEN** 用户正在创建或配置 Agent，或填写已打开的通道连接表单
- **WHEN** 窗口宽度跨过桌面与移动布局边界
- **THEN** 当前草稿与仍适用的已打开表单保留，不因布局切换被重置或自动提交。

### Requirement: node.register 首见 agent 时以上报种子值落库，且不伪造创建恢复凭据（bugfix-404-M2 / bugfix-467）

IM 处理 `node.register` 时,对帧中**首次出现**(无既有 profile)的 agent,以帧内种子值落库: `workspace_root` 与 `workspace_is_default` 分别只取 `agent_workspaces` 与 `agent_workspace_is_default` 的 Gateway 声明；旧帧缺失任一值时保存为未知(`null`)，绝不从 IM 的 home 或 Agent ID 推导路径。skills / tool_allowlist 取 `agent_skills` / `agent_tool_allowlist` 上报值，且 Skill 选择模式仅接受 `explicit_denylist`：若帧内携带 `explicit_allowlist` / `default_discovery`，或省略 `agent_skills_selection_modes` 却携带非空 `agent_skills`，IM 必须拒绝该注册（防止旧节点白名单被静默反转为禁用名单）；仅当帧未携带 `agent_skills` 或为空数组且省略 mode 时按 `explicit_denylist` + 空列表落库。已存在 profile 的用户配置保持不被注册改写；仅尚未知的 workspace root/provenance 可由后续 Gateway 声明补全。帧可选的 `agent_create_operations` 仅在该 agent 首见、值对应 IM 已保留的同一 node/agent 创建 operation 时写入待认领标记；它不改变普通注册的语义，也不凭自身创建或重开恢复资格。

#### Scenario: 首见 agent 用上报值落库
- **GIVEN** IM 中无 agent X 的 profile
- **WHEN** 收到 `node.register`,`agent_workspaces["X"]` 为非默认绝对路径 P, `agent_skills["X"]` 为禁用技能列表 S、`agent_skills_selection_modes["X"]` 为 `explicit_denylist`, `agent_tool_allowlist["X"]` 为工具列表 T
- **THEN** agent X 的 profile 落库 workspace_root=P、skills=S、skills_selection_mode=`explicit_denylist`、tool_allowlist=T, `GET /im/v1/agents` 广播 P 且 `workspace_is_default=false`

#### Scenario: 已确认的 profile 不被重注册改写
- **GIVEN** agent X 的 profile 已存在、其 workspace root/provenance 已由 Gateway 确认(含用户特意清空的 skills / tool_allowlist)
- **WHEN** 再次收到 `node.register`(无论帧内上报何值)
- **THEN** profile 的 workspace_root / skills / tool_allowlist 均保持既有值

#### Scenario: 注册声明与固定工作模式冲突
- **GIVEN** Agent 已有创建时确定的工作模式
- **WHEN** Gateway 注册声明与其冲突
- **THEN** 注册返回明确的冲突原因，原工作模式保持，失败的连接不被登记为在线
- **AND** 修正声明后可以正常注册

#### Scenario: 旧帧未声明 workspace 时保持未知
- **GIVEN** IM 中无 agent Y 的 profile
- **WHEN** 收到不含 `agent_workspaces` / `agent_skills` / `agent_tool_allowlist` 字段的 `node.register`
- **THEN** agent Y 的 `workspace_root` 与 `workspace_is_default` 均为 `null`,skills / tool_allowlist 落库为空且 `skills_selection_mode` 为 `explicit_denylist`

#### Scenario: 拒绝旧模式或省略模式却携带非空技能列表的注册种子
- **GIVEN** 某节点在 `node.register` 帧中上报了 `explicit_allowlist` / `default_discovery`，或省略了 `agent_skills_selection_modes` 却携带非空 `agent_skills`
- **WHEN** IM 校验该 `node.register` 帧
- **THEN** IM 拒绝本次注册并返回明确校验错误，不将该非空技能列表静默按 `explicit_denylist` 落库

### Requirement: agent workspace_root 创建后不可经配置更新修改（bugfix-404-M2）

agent 的 workspace_root 在创建时确定(`agent.create` 由节点分配 / `node.register` 种子),update config 接口不含该字段(请求中出现也被忽略),且任何配置更新都不改变已存的 workspace_root。

#### Scenario: 配置更新不重置 workspace_root
- **GIVEN** agent X 的 profile workspace_root 为非默认路径 P
- **WHEN** 调用 update config 接口修改其他字段(如 default_model),payload 不含 workspace_root
- **THEN** 返回成功,workspace_root 仍为 P

#### Scenario: update config 携带 workspace_root 被忽略
- **GIVEN** agent X 的 profile workspace_root 为 P
- **WHEN** 调用 update config 接口,payload 含 `workspace_root: Q`(Q ≠ P),其余字段合法
- **THEN** 返回成功,其余字段按 payload 更新,workspace_root 仍为 P

### Requirement: 每个 AgentProfile 一一对应一个 IM users 行,响应恒带非空 user_id

每个 `AgentProfile` 有且只有一个 `users.username = "agent:" + agent_id` 的行(创建时同事务建,历史缺失者读路径 lazy bootstrap)。因此前端只要看到一个 agent 行,就能拿到稳定非空的 `user_id`,据此把 Agent 作为会话 participant 加入,不会被会话创建端点以"未知 user"400 拒绝。

#### Scenario: 列 agent 恒带可作 participant 的 user_id
- **WHEN** 前端 `GET /im/v1/agents`
- **THEN** 每个 agent 行带非空 `user_id`;以该 `user_id` 作 `participant_ids` 创建 direct 会话被接受

### Requirement: 设备绑定把节点归属到当前用户

Gateway 和其全部 Agent 由同一个有效账号管理；绑定与整体换绑要求本机持有设备身份的操作者明确确认及目标账号有效，不额外要求团队所有者或管理员批准。

#### Scenario: 首次绑定与同账号重试
- **WHEN** 本机发起绑定，有效账号在网页确认目标账号（全新空设备无需再在终端重复确认）
- **THEN** 节点及全部 Agent 归属该用户；响应可辨认操作、设备、接收人和当前状态，缺少必填信息明确失败。
- **AND** 同一操作重试幂等，不重建身份、配置或重复初始化渠道。

#### Scenario: 已绑定设备整体交接
- **WHEN** 有权操作本机的人将 Gateway 确认交给另一有效账号
- **THEN** node、全部 Agent 及相关配置/渠道管理权一起转移，身份、工作记录和本机 workspace 保留；接收人须为本团队有效成员，Agent 连同其 Work/轨迹转归接收人管理并保持原协作范围档位。双端确认明确说明助手工作历史随设备转交；旧管理者及旧机器连接失去相应控制权。
- **AND** 交接事务内，在变更 Agent 归属之前，系统找出全部包含被转移 Agent 且当前参与者均为旧管理者或其名下 Agent 的旧管理者私有会话（覆盖真人与 Agent 私聊、纯 Agent 双人私聊及私有群），为旧管理者持久记入独立的历史只读归属、将被转移的 Agent 移出参与者，并在单聊场景下清空去重键；此后旧管理者（含原本并非 participant 的纯 Agent 私聊场景，无论是两个同主人 Agent 均被交接还是仅交接其一）仍可在聊天列表、搜索与历史详情中只读查看原消息与附件（停用后仍按停用规则收回），新管理者与已移出 Agent 均不能读取、搜索或发送，后续新直聊不碰撞去重键也不复用旧历史；与他人共享的会话及任务图按既有成员与可见规则处理，接收人不因交接取得旧管理者私聊、附件或任务图的权限。新管理者不自动成为旧真人私聊的成员；其他成员只使用 Agent，不因此取得配置管理权。

#### Scenario: 旧管理者停用后仍可合法交接
- **WHEN** 旧 owner 已停用，但操作者可完成本机设备证明和新成员确认
- **THEN** 可以整体换绑，不要求先恢复旧 owner 或管理员额外批准；停用不会永久封禁物理设备。

#### Scenario: 抢绑、取消与中断
- **WHEN** 远端用户只知道 node_id，或重放旧操作/伪造本机确认
- **THEN** 不能绑定、换绑或替换该设备的登记身份。
- **WHEN** 确认前取消，或提交期间连接中断
- **THEN** 取消不改变归属；中断能核实并恢复同一提交结果，不出现部分 Agent 转移或旧账号继续控制的状态。

### Requirement: 注册修订与目录预热使用同一连接

#### Scenario: 首次设置读取刚预热的目录
- **WHEN** 已绑定节点在 `node.register` 携带可选非空 `model_revision`，IM 成功注册并预热目录，同一连接的首次设置状态报告相同修订
- **THEN** IM 可以复用仍有效的目录或共享进行中的预热；后续不同修订、无版本的能力变更通知或连接替换仍使旧目录失效。旧节点省略字段时仍可注册，并沿用首次观察模型修订时的失效行为。

### Requirement: 节点 runtime 能力按需向在线网关解析,不入库快照

工具候选合并 Gateway 的 PA 内置声明与对应上下文中已注册的工具：内置声明保持既有顺序及 default_on，其他注册工具去重追加、default_on=false；已有注册项携带真实描述，缺失 runtime 实例的内置声明仍保留。节点创建页使用共享目录，Agent 编辑页还包含该 Agent 私有目录（`~/.nanoassistant/agents/<agentId>/plugins/`）的专属插件工具并采用该 Agent 的同名覆盖；内置 Skills 在配置页归属 `global` 分组以保持既有三组展示体验。候选可见不代表已启用；选中状态和保存值仍由用户配置决定，不因新增候选而扩大已有白名单（含显式空集），global 固定基础工具规则不变。

新建/编辑 Agent 页需要的 runtime 候选项（skills / tools / models / features）由在线 Gateway 解析，IM 可在相同 owner、绑定、连接、Workspace 和配置版本下复用最长五分钟的内存候选缓存，IM 不在本地持久化该能力目录，也不据 IM 部署机文件系统推断。Agent 设置页可保留已成功取得的有限展示信息，供离线只读；这些信息带真实取得时间，不作为当前候选目录、保存校验或能力操作许可；缓存命中不伪造新的确认时间，涉及能力/环境变更的保存仍由运行时按真实候选校验。节点在线但能力目录解析超时或失败时，IM 可经零子进程的轻量内存目录接口（`node.models.catalog`）获取节点当前已配置模型与推理能力描述符并通过 `live_models` 返回给客户端，供非能力字段（默认模型、备用模型、推理强度与基础资料）保持可编辑与保存，同时保持 `live_capabilities: null` 对能力区块的保护。节点级 `GET /im/v1/nodes/{id}/capabilities`（agent 尚不存在时用）与 agent 级 `GET /im/v1/agents/{id}/capabilities` 都把网关返回的 `features` 和每模型安全的 reasoning descriptor 透传给前端；节点级响应另透传可选的 `default_workspace_template`，供创建页展示该 Gateway 的默认路径，IM 不自行推导。Skill 候选的 `location` 和可选 `source_group` 亦由 Gateway 解析；IM 只透传，不直读 Gateway Workspace。

#### Scenario: 节点能力含 features 列表供创建页渲染
- **GIVEN** 一个已知节点,网关在线
- **WHEN** 前端 `GET /im/v1/nodes/{id}/capabilities`
- **THEN** 200 返回 `{node_id, skills:[{name,description}], tools:[{name,description}], models:[...], platform_default_model, default_workspace_template?, features:[...]}`；网关 payload 无 features 时 IM 返回空 `features` 列表（优雅降级）

#### Scenario: 用户发现并启用新安装的共享工具
- **GIVEN** 在线 Gateway 已成功注册共享用户工具 T
- **WHEN** 用户打开该节点的新建页或其 Agent 的编辑页
- **THEN** 工具候选包含 T 及其注册描述，新建默认不选中 T；已有 Agent 未启用 T 时仍保持未选中
- **WHEN** 用户主动勾选 T 并保存
- **THEN** T 加入该 Agent 工具白名单，重新打开页面仍为选中，并按既有配置下一轮生效契约可用
- **WHEN** 用户取消 T 并保存
- **THEN** T 仍是候选但不在保存的白名单，后续会话按既有执行层权限契约拒绝未授权调用

#### Scenario: 工作区候选不跨 Agent 混入
- **GIVEN** Agent A 与 B 即使使用同一工作区，各有各自的私有插件工具
- **WHEN** 用户分别编辑 A 与 B，或打开其节点的新建页
- **THEN** 各编辑页只包含节点共享目录及自身私有插件工具，不跨 Agent 混入；节点新建页不借用 A/B 的私有插件目录
- **AND** 同名工具只显示一次，其描述与该 Agent 的实际覆盖一致

#### Scenario: agent 能力透传 features 五元字段
- **WHEN** 前端 `GET /im/v1/agents/{id}/capabilities`
- **THEN** 200 含 `features` 列表,每项携 `{key, label_i18n, help_i18n, default_on, available}`（可含 `requires_tool`）,由网关 FEATURE_REGISTRY 投影原样转发

#### Scenario: 可选模型列表每项携带其注册的 provider
- **WHEN** 前端 `GET /im/v1/nodes/{id}/capabilities` 或 `GET /im/v1/agents/{id}/capabilities`
- **THEN** 返回的 `models` 列表中每项带有它注册的 provider（例：`codex_oauth:gpt-5.5` → `openai_compat`，`kimiCoding:K2.6` → `anthropic`）,供 agent 配置页模型下拉展示格式

#### Scenario: 用户按有效模型能力选择推理设置
- **GIVEN** 创建或编辑页已取得在线节点能力（或在线轻量 `live_models`）
- **WHEN** 用户选择一个可调推理模型，或当前继承的 platform default 是可调推理模型
- **THEN** 页面只提供该 model descriptor 声明的 levels，新建或用户主动切换模型时可初始选择其 default；读取已有配置时保留已存强度及继承语义，不因刷新自动补值
- **AND** 继承 default 时保存的 `default_model` 仍为空，只持久化用户明确选择的强度
- **WHEN** 有效模型是 fixed、平台默认不可解析，或目录未声明推理能力
- **THEN** 页面分别显示固定思考、无法确定模型或不可配置说明，不提交不属于有效模型的强度

#### Scenario: 可选模型列表每项携带安全的推理能力
- **WHEN** 前端 `GET /im/v1/nodes/{id}/capabilities` 或 `GET /im/v1/agents/{id}/capabilities`
- **THEN** 若节点将模型声明为可调推理模型，model 含 `{kind:"selectable", default, levels}`；固定思考模型含 `{kind:"fixed"}`；未声明的模型不含 reasoning 字段
- **AND** 响应不含模型静态请求参数或上游密钥

#### Scenario: agent 能力的 skills 项携带 location 与来源分组
- **WHEN** 前端 `GET /im/v1/agents/{id}/capabilities`
- **THEN** 返回的 `skills` 列表中每项携带实际命中的 `location`（SKILL.md 路径，可空）
- **AND** Gateway 能确定来源时，该 Skill 同时携带 `source_group: "workspace" | "global" | "compatibility"`，供配置页分组
- **AND** 同一 Agent 的同名 Skill 只返回有序 roots 中最先命中的版本；多 Agent 聊天的 SlashPicker 使用会话成员 commands 投影的 opaque `skill_key` 区分不同节点／位置的同名 Skill，保留独立说明与来源 Agent；上述管理能力接口仍保留 `location`／`source_group`，成员候选不暴露本机路径

#### Scenario: 旧节点未提供来源分组时安全降级
- **GIVEN** 在线 Gateway 返回的旧 capability payload 不含 `source_group`
- **WHEN** 前端打开 Agent 配置页
- **THEN** Skill 候选仍可显示和逐项选择
- **AND** 页面不因缺少该可选字段崩溃或误报能力请求失败

#### Scenario: 技能禁用名单显示为灰色
- **GIVEN** Agent 配置使用 `explicit_denylist`，其中名称表示禁用的 Skill
- **WHEN** 用户打开配置页、保存后重新打开或刷新
- **THEN** 禁用名单中的候选 Skill 显示为灰色未选中，名单外显示为绿色选中，分组计数表示启用数量
- **AND** 编辑并保存后仍持久化禁用名称，保留暂时不可见的禁用名称。

#### Scenario: 无实时能力不误判已保存配置
- **GIVEN** 节点失联或本次能力读取失败
- **WHEN** 用户查看已保存的模型、推理强度、Features、工具和 Skills
- **THEN** 页面保留显式配置和最近确认的名称、来源与派生状态；未取得的信息明确未知
- **AND** 不因缺少目录显示强度不受支持、移除配置项或填入默认值；节点失联或存在未决操作时整页只读，历史展示信息不能用于开启能力编辑；节点在线仅能力目录超时时，依赖实时能力目录的「能力」区块仍保持只读，而经实时 `live_models` 确认的「基本资料」「模型与推理」「协作与权限」等轻量设置可编辑并保存

#### Scenario: 连续读取、精准失效与故障后恢复
- **WHEN** 同一 Agent 的设置被连续或并发读取
- **THEN** 已确认且仍有效的候选可复用；失效时并发读取合并为一次有界刷新，普通读不占有配置写锁
- **WHEN** IM 收到 `node.capabilities.changed` 通知
- **THEN** 若携带 `agent_id`，IM 仅失效该 Agent 及同节点共享同一 `workspace_root` 的 Agent 缓存，不触发后台 `preview` 探测；若为节点级变更，仅当该节点尚无已创建助手时在后台预热创建目录，已有活跃助手的常态节点按需懒刷新
- **WHEN** 构建超时或失败
- **THEN** settings 按 last-known 语义返回能力展示与错误码，同时在节点在线且无未决操作时通过轻量 `live_models` 维持模型可选；后续重试可以重新构建，一次失败不能要求重启聊天运行时
- **AND** 权限、配置、绑定或连接变化后的迟到结果不能解锁页面或覆盖新状态

### Requirement: Agent 配置页可按 Skill 来源分组批量调整选择

Agent 创建/编辑页在已有 Skill 来源分组内提供紧凑的批量选择和取消选择能力，同时保留单个 Skill 的独立选择。分组状态清楚反映当前草稿中该组可见 Skill 的未选、部分选择或全选状态；批量操作沿用既有 profile draft、保存、Gateway apply 与下一轮生效流程，不增加立即生效旁路或脱离分组的笨重全局操作区。

#### Scenario: 用户批量选择一个来源分组后继续逐项调整
- **GIVEN** Agent 配置页的一个 Skill 来源分组有多个可选 Skill
- **WHEN** 用户对该分组执行批量选择
- **THEN** 该组当前可见 Skill 一同进入配置草稿
- **AND** 用户仍可在保存前调整单个 Skill；开启 Feature 必需的 Skill 保持选中并以局部轻提示说明原因

#### Scenario: 用户批量取消部分已选分组
- **GIVEN** 某来源分组的全部或部分可见 Skill 已在配置草稿中选择
- **WHEN** 用户对该分组执行批量取消或修改其中一个 Skill
- **THEN** 页面保留开启 Feature 必需项，取消其余项，清楚反映未选、部分选择或全选的实际状态；有受保护项时用一条轻提示说明
- **AND** 不把尚未保存的草稿误显示为已在运行时生效

#### Scenario: 窄屏配置仍保持清晰的分组操作
- **GIVEN** 用户在窄屏浏览器打开 Agent 创建或编辑页
- **WHEN** 页面显示多个 Skill 来源分组和其批量选择能力
- **THEN** 分组标题、选择状态和单个 Skill 仍可辨认与触达
- **AND** 不出现脱离 Skill 分组、占据页面主要空间的独立批量操作区

### Requirement: 节点上线/心跳/超时实时反映到 owner 的浏览器看板

注册和心跳更新在线状态；注册上线及连接离线转换向节点 owner 广播 node.status_changed。当前连接关闭、超时或撤权时持久化 offline 并向 owner 广播；超时标记 last_error=heartbeat_timeout，且不撤销凭据。已打开页面实时反映状态；离线发送沿用明确失败语义。重连注册后恢复 online，旧连接的延迟关闭不覆盖新连接。关联 Agent 的已有状态消费者同步收到 agent.status_changed。Nodes、Chat 和 Agent detail 均显示真实状态，状态更新不覆盖未保存配置输入。广播严格按 owner 隔离。

#### Scenario: 节点注册广播 online 给本租浏览器
- **WHEN** 节点注册成功
- **THEN** owner 的浏览器收到 online 事件，其他 owner 不收到。

#### Scenario: 心跳超时翻 offline 并广播
- **WHEN** IM 检测到当前节点心跳过期
- **THEN** 数据库/API/owner 页面变为 offline，广播包含 heartbeat_timeout；重复清理不重复广播。

#### Scenario: 断开与恢复一致
- **WHEN** 当前连接断开后重新注册
- **THEN** 页面先离线后在线，恢复后正常收发；旧连接关闭不导致假离线。

#### Scenario: 编辑中收到状态变化
- **WHEN** 用户在 Agent detail 尚未保存编辑时节点离线或恢复
- **THEN** 状态标识实时更新，未保存输入仍保留。

#### Scenario: 浏览器恢复订阅时补齐错过的状态
- **GIVEN** 节点状态在浏览器 HTTP 刷新后、实时订阅恢复前改变
- **WHEN** 浏览器重新订阅
- **THEN** owner 的已打开页面收敛到节点及关联 Agent 当前状态，无需人工刷新；其他 owner 不收到这些状态。

### Requirement: Agent 通道页统一管理外部 channel 与安全凭据

Agent 详情页的“通道”页只管理可配置的外部 channel，不把内置 Web IM 列为 channel。页面和 REST 资源按 provider 通用建模；provider catalog 包含飞书（`feishu`）与个人微信（`wechat`），同一 Agent 每种 provider 最多一个实例，不同 provider 可同时并存。飞书向导给简短准备说明和开放平台入口；微信在 Web 端通过节点受控的二维码扫码与手机数字验证码确认完成绑定与重绑（服务端拒绝客户端直接经普通通道创建/更新接口提交明文微信凭据，仅允许通过节点扫码确认原子建档/重绑及以 `keep` 模式切换启停）。飞书 App Secret 只在新增或显式替换时提交，微信连接凭据在密封路径由扫码节点封装，兼容旧流程由 IM 以目标节点公钥封装；list/get/edit/setup 响应均不返回明文密钥、令牌或 envelope，Gateway 的普通 `config.yaml` 也不是该凭据的持久化位置。原生 iOS 客户端支持在添加入口区分飞书与微信（对微信给出前往电脑或网页端扫码绑定的明确指引），如实展示飞书与微信通道的提供商名称、绑定标识摘要与连接状态，并支持对两类通道执行启用、停用、重连与删除；原生 iOS 端不向微信通道展示飞书专属字段、表单或外链。

#### Scenario: 空态与添加入口不展示 Web IM 且支持多 provider 并存
- **GIVEN** 当前 Agent 没有外部 channel
- **WHEN** 用户在 Web 端打开“通道”页
- **THEN** 页面显示通用空态和“添加通道”，provider picker 包含飞书与微信，不展示 Web IM
- **AND** 已添加某一 provider 时 picker 将该项标为已添加并禁止同 provider 第二个实例，未添加的另一 provider 仍可继续添加

#### Scenario: 飞书向导提供轻量开放平台入口
- **WHEN** 用户选择添加飞书
- **THEN** 页面简要提示准备应用、Bot 与长连接，并提供 `https://open.feishu.cn/page/launcher?from=backend_oneclick`
- **AND** App ID/App Secret 缺失时在字段处提示，不提交连接请求

#### Scenario: Web 端微信扫码与数字验证码绑定、取消恢复及禁传明文凭据
- **GIVEN** 目标 Agent 所属节点在线且已登记节点凭据公钥
- **WHEN** 用户在 Web 端选择添加微信（或对已有微信通道点击重新扫码），用手机微信扫描二维码并在需要时输入手机显示的数字验证码完成确认
- **THEN** 页面依次反映待扫码、已扫码待确认、数字验证码输入（含校验失败就地提示重试）或二维码过期刷新状态；确认成功后保存微信通道并展示掩码绑定标识摘要与连接状态，浏览器全程不接收明文令牌
- **AND** 用户在确认前取消或关闭弹窗时，节点立即终止本次扫码轮询，不产生半成品通道或破坏既有已保存通道
- **AND** 客户端若绕过扫码流程直接向通道创建或更新接口提交 `wechat` 明文凭据，服务端明确拒绝写入

#### Scenario: 原生 iOS 端查看与管理微信通道并提供添加引导
- **GIVEN** 用户在原生 iOS 客户端打开某 Agent 的外部通道页
- **WHEN** 用户点击添加通道并选择微信，或查看已绑定的微信通道
- **THEN** 选择添加微信时展示前往电脑或网页端扫码绑定的清晰说明，不误入飞书专属编辑表单；若飞书尚未添加仍可正常添加飞书
- **AND** 已绑定的微信通道以「微信」分组展示掩码绑定标识与真实连接/离线状态，支持启用、停用、重连与删除，不展示飞书 App ID、飞书编辑表单或飞书开放平台权限外链，并在登录失效时提示前往网页端重新扫码

#### Scenario: channel 列表读取失败不伪装成空态
- **WHEN** IM 无法读取当前 Agent 的 channel resources
- **THEN** 页面显示失败原因和重试入口，不显示“尚未配置”的空态

#### Scenario: 已保存密钥不可读取且 App ID 换绑必须换密钥
- **GIVEN** 飞书或微信 channel 已保存加密凭据
- **WHEN** 用户再次读取、启停或编辑该 channel
- **THEN** 响应只表明 `secret_configured=true`，不返回明文或 envelope；启停切换可沿用 `keep` 保留原加密凭据
- **AND** 飞书 App ID 改变时 keep 被拒，必须同时 replace App Secret；通过 IM 新建/更新不会把凭据写入 Gateway `config.yaml`

#### Scenario: 节点尚未登记 credential public key
- **GIVEN** IM 从未取得目标节点的 credential public key
- **WHEN** 用户新增 channel、替换飞书密钥或发起微信扫码绑定
- **THEN** IM 拒绝凭据写入并说明需让节点至少上线一次以建立安全存储
- **AND** 不把该错误误报成飞书或微信凭据无效

#### Scenario: Web 外部连接
- 通道管理移入设置的外部连接，原接入、凭据、权限与恢复规则不变。

### Requirement: 外部 channel desired state 与 runtime state 分离并自动收敛

IM 持久化用户期望的 channel 配置，Gateway 上报实际连接和诊断状态。保存成功只代表 desired state 已提交；请求在线被接受后节点断线或 Gateway 尚未应用时显示“配置已保存，等待节点应用”，不能伪造已连接。节点重连后 IM 下发完整 manifest 自动收敛。启用、停用、编辑、重连和删除均经同一资源生命周期；内部 revision 只用于并发/CAS，不作为用户可见版本。删除先保留无凭据 removal receipt，实际停止失败可重试；影子会话和历史不随 channel 删除。

#### Scenario: 新离线渠道操作被拒绝
- **GIVEN** Agent 所属节点当前离线
- **WHEN** 用户新增、编辑、启用、停用、重连、删除 channel 或重试删除
- **THEN** 页面禁用入口和已打开弹窗中的提交，服务端拒绝新操作，不改变 desired 配置、凭据、revision 或删除回执
- **AND** 用户仍能阅读已有配置、最后状态及诊断，取消弹窗；不承诺节点本地渠道已停止

#### Scenario: 已接受的渠道变更在重连后继续收敛
- **GIVEN** 渠道变更已被接受，随后节点断线或结果尚未确认
- **WHEN** 节点恢复连接
- **THEN** 原 manifest 和删除回执继续确认实际结果，无需再次提交
- **AND** 页面在确认前保留待应用或待确认状态，不把旧连接状态当作本次操作成功

#### Scenario: 删除等待实际停止且保留历史
- **GIVEN** channel 已产生外部影子会话
- **WHEN** 用户确认删除
- **THEN** desired 配置和凭据被删除，但 removal receipt 在 Gateway 确认停止前保持可见
- **AND** stop 失败显示具体原因与重试入口；成功后 channel 从列表移除，既有影子会话和聊天历史保留

#### Scenario: 停用、重新启用和手动重连
- **GIVEN** 一个已连接 channel
- **WHEN** 用户确认停用
- **THEN** 页面等待 Gateway 实际停止后显示 disabled，配置和凭据继续保留
- **WHEN** 用户重新启用或在节点在线时手动重连
- **THEN** 无需重填未变化的 secret，页面显示连接进度和真实终态；手动重连不改变 desired 配置

#### Scenario: transient removal feedback 随 receipt 生命周期收敛
- **GIVEN** 已有 removal receipt 未确认且节点离线，页面显示等待节点并禁用 retry
- **WHEN** 节点恢复后用户再次在线 retry，或后台成功令 receipt 消失
- **THEN** 旧离线等待提示立即清除；receipt 消失时相关临时错误也清除，页面进入通用空态

### Requirement: 外部 channel 状态提供可操作的 provider 诊断

连接状态和权限诊断分层展示。基础收发可用但权限不完整时 channel 保持降级可用并标为“连接受限”；页面逐项展示缺失权限、受影响能力和修复方向。只有完整、可信的 provider probe 才能断言某权限缺失；probe 失败或返回信息不完整时显示“权限状态暂时无法确认”，不能猜测缺失。凭据、Bot、长连接或 runtime 失败显示具体可操作原因，节点离线时已观测状态明确标成 last-known。

#### Scenario: 部分权限缺失时降级使用并解释影响
- **GIVEN** 飞书基础消息可收发，但某项租户权限未授权
- **WHEN** 用户查看 channel 状态
- **THEN** 页面显示“连接受限”而不是连接失败，并列出 raw scope、受影响能力和修复方向
- **AND** 缺普通群消息权限时明确说明群聊背景上下文不完整

#### Scenario: probe 不完整时不伪造缺失权限
- **GIVEN** 基础连接可用，但权限接口失败、字段缺失或只得到用户级授权
- **WHEN** 页面展示诊断
- **THEN** 显示“权限状态暂时无法确认”和重试建议，不把任何 scope 断言为确定缺失

#### Scenario: 连接失败与节点离线快照可区分
- **WHEN** App 凭据无效、Bot 未启用、长连接不可用或 runtime 启动失败
- **THEN** 页面显示具体失败原因和下一步，不要求用户查终端日志
- **AND** 节点离线时 connected/limited/failed 只显示为最后已知状态，不冒充当前结论

#### Scenario: 旧 runtime 状态不能逆序覆盖当前状态
- **GIVEN** IM 已接收某 channel 当前配置和 runtime incarnation 的较新状态
- **WHEN** 旧 revision、旧 incarnation 或较小 status sequence 的状态迟到
- **THEN** IM 拒绝旧状态，页面不从已恢复/失败的当前事实回退到旧 connecting 或 connected

### Requirement: 设置 detail 页工具勾选态按存储真值渲染

Agent 创建与设置 detail 页的工具区域默认处于折叠状态并显示当前启用工具计数摘要；展开后完整展示当前已启用运行时的全量工具（包含静态可选工具、`cordis_inspect_list` 与 `cordis_inspect_query`、当前模式基础固定工具，以及当前已启用工作区插件提供的工具）。静态可选工具按存储的 `tool_allowlist`（含升级前存量配置对 `plugin_management` 的平滑承接）渲染勾选态：合法空名单不按默认值回填，运行模式固定项与已启用插件工具按当前有效运行态渲染，不再按 capabilities `default_on` 显示为默认全开；用户勾选或取消静态可选工具只读写纯净的静态 `tool_allowlist`（不混入模式固定工具名或工作区插件工具名）。空名单在 single_thread 且无开启 Feature 依赖业务工具时合法；有固定项或开启 Feature 时不能借空集绕过依赖保护。全量工具列表中，全部三类不可直接单切解除的受控工具（基础固定工具「基础」、已启用 Feature 依赖工具「特性依赖」、工作区插件工具「插件」——含开启锁定与 `plugin_manager` 关闭时的关闭锁定态）均以浅紫柔和底色的锁定视觉样式与锁标呈现（不使用深紫或高饱和紫实心填充），与普通可自由开关工具清晰区分。

#### Scenario: 默认折叠摘要与展开查看全量现役工具及三类受控锁定视觉态
- **WHEN** 用户在 Web 或原生 iOS 打开 Agent 创建或配置页
- **THEN** 工具区域默认折叠并展示当前有效启用工具计数摘要
- **WHEN** 用户展开工具区域
- **THEN** 完整展示当前已启用运行时的全部工具，包括静态可选工具、`cordis_inspect_list`、`cordis_inspect_query`、运行模式基础固定工具与当前已启用插件（含系统内置可选插件及工作区自装插件）注册的工具；已关闭插件的工具不出现在列表与计数中
- **AND** Web 与 Desktop 全量工具列表中，基础固定工具（「基础」）、已启用 Feature 依赖工具（「特性依赖」）与已启用工作区插件工具（「插件」）呈现浅紫柔和锁定开启态与锁标，`plugin_manager` 关闭时的工作区插件工具（「插件」）呈现柔和灰锁定关闭态与锁标；所有锁定项保持可点击反馈（不使用禁用禁行光标），搜索框同时支持按工具名、来源标签与插件名过滤

#### Scenario: 存储为空全不亮
- **GIVEN** single_thread agent 的存储 `tool_allowlist` 为空且依赖工具的 Feature 均关闭
- **WHEN** 打开该 agent 的设置 detail 页并展开工具区域
- **THEN** 可选业务工具均不亮，当前运行模式固定能力与仍处于启用态的 `dsh-agent-context` 内部工具保持选中

#### Scenario: 显式清空保存后保持
- **GIVEN** single_thread agent 当前启用若干工具且依赖工具的 Feature 均关闭
- **WHEN** 用户取消全部可选工具勾选、保存、刷新页面
- **THEN** 可选业务工具保持全部不亮，且提交与持久化的 `tool_allowlist` 不混入固定工具或工作区插件工具名

### Requirement: Gateway 声明 Agent workspace 的路径与 provenance

`workspace_root` 与 `workspace_is_default` 都是 owning Gateway 对其本机配置和文件系统的声明。IM 只展示、持久化和转发已声明的值，既不展开自己的 `~`，也不以固定目录规则判定默认 workspace。创建时 Gateway 返回 canonical root 与 provenance；普通 `node.register` 首见时 Gateway 种子同样可建立该镜像。旧 profile 或旧帧尚未声明时，读 API 返回 `null` 表示待节点确认；任何必须把路径作为 Gateway RPC 输入的操作返回 `409 workspace_root is pending gateway registration`，不以 IM 主机路径代替。

#### Scenario: 未知 workspace 以等待节点确认展示
- **GIVEN** 一个旧 profile 或旧 Gateway register 未提供 workspace root/provenance
- **WHEN** 前端读取 Agent 配置或列表
- **THEN** `workspace_root` 与 `workspace_is_default` 均为 `null`
- **WHEN** 前端请求该 Agent 的 capabilities、prompt preview、heartbeat、cron 或 skill usage
- **THEN** IM 返回 `409 workspace_root is pending gateway registration` 且不派发带猜测路径的 RPC

#### Scenario: 显式外部 workspace 保持 Gateway 声明
- **GIVEN** Gateway 上报任意显式外部代码仓路径 P 且 `workspace_is_default=false`
- **WHEN** IM 返回该 Agent 的配置
- **THEN** `workspace_root` 为 P、`workspace_is_default` 为 false，且 IM 不改写 P

### Requirement: Agent 配置页以单一 Workflow 工具选择管理完整能力

#### Scenario: Workflow 默认未选择
- **WHEN** 用户新建 Agent 或查看没有显式启用 Workflow 的 Agent
- **THEN** 工具选择器显示 `Workflow` 可选项但不默认选中

#### Scenario: 选择 Workflow
- **WHEN** 用户勾选 `Workflow` 并成功保存 Agent
- **THEN** 页面只以现有工具 pill 的选中态显示已选择真值，不增加工具说明、独立开关或嵌套设置
- **AND** 该 Agent 下一轮在 Web/外部 IM 完整获得 Workflow 能力

#### Scenario: 取消 Workflow
- **WHEN** 用户取消 `Workflow` 并成功保存 Agent
- **THEN** 页面显示未选择真值
- **AND** 该 Agent 下一轮完整失去 Workflow tool、prompt、commands 与 ultracode 入口

### Requirement: Agent 可辨认原生群聊同伴的执行节点身份

节点信息受现有会话与设备信息的可见范围约束。Agent 查询自己已加入的原生群聊时，可获取可见同伴的节点 ID 和允许查看的设备显示名。显示名可重名，节点 ID 可用于比较。

#### Scenario: 无法确认节点归属

- **WHEN** 群成员的执行节点未知或当前 Agent 无权查看
- **THEN** 该成员不返回节点身份。

#### Scenario: 归属已知但设备离线

- **WHEN** 当前 Agent 查询有权限查看的群成员，而该成员的已知节点离线
- **THEN** 仍能获取已知节点 ID，设备显示名在存在且允许查看时一并返回。

### Requirement: Agents 列表可辨认归属设备，状态由头像角标表达

Agent 目录、详情与创建页导航中的条目沿用同一设备名称优先级，与电脑页的别名或设备名一致；在线状态由头像角标表达。桌面将设备与稳定标识紧凑排列，移动端保留归属标注；不因节点离线丢失已知设备名称。个人助手公开联系人未提供设备信息时不伪造归属。

#### Scenario: 多设备与别名
- **GIVEN** 当前账号有多台设备且各有若干 Agent，其中设备可设置别名
- **WHEN** 查看 Agent 目录或详情、创建页的导航条目
- **THEN** 可辨认 Agent 的名称与已知设备归属，设备名称与电脑页一致。

#### Scenario: 离线与窄屏
- **WHEN** 已知归属设备离线，或用户在移动端查看列表
- **THEN** 已知设备名仍可见，在线状态与归属信息分别表达，长文本不挤出主要操作。

### Requirement: Agent 管理列表的名称和 ID 在各选择状态下可读

#### Scenario: 在桌面列表中辨认 Agent
- **WHEN** 用户在 Agent 设置首页、详情页或新建页浏览、悬停或选中列表条目
- **THEN** 各入口的显示名和 Agent ID 均清楚可读。

### Requirement: 新建仅支持全局模式，已有 Agent 保持原行为

暂时关闭单线程新建入口，创建页不显示模式选择，仅新建全局助手；请求未携带模式时按全局模式创建。既有 Agent 的模式、聊天绑定与工具面板不因缺省值变化而改变。

#### Scenario: 新建全局 Agent
- **WHEN** 用户创建 Agent 并使用默认模式
- **THEN** 创建结果保留该选择，后续跨聊天工作按全局方式进行

#### Scenario: 未选择模式时的缺省结果
- **GIVEN** 用户打开创建页未触碰工作模式，或创建请求未携带工作模式
- **WHEN** 用户提交创建
- **THEN** 创建出的 Agent 为全局模式，跨聊天工作按全局方式进行
- **AND** 创建页不显示工作模式选择，服务端拒绝明确指定 single_thread 的新请求，包括 PA 代建和个人空间复制

#### Scenario: 保留单 Thread 方式
- **WHEN** 用户使用已有单线程助手或恢复已受理的单线程操作
- **THEN** 继续使用当前各聊天独立工作的行为

#### Scenario: 不提供模式切换
- **WHEN** 用户查看或编辑一个已创建 Agent 的配置
- **THEN** 可以辨认其模式，但不能将其改成另一种模式

### Requirement: 浏览器经用户维 WebSocket 接收和重放当前成员事件

浏览器以当前 active 账号的 Bearer access 调 `POST /im/v1/auth/ws-ticket` 取得短时一次性票据，再经 `/im/ws/user?ticket=...` 建用户事件流。缺失、非法、过期、已消费的票据或不匹配的 Origin 被拒绝；不能使用旧 JWT 查询串/子协议或 user_id 绕过。票据绑定当前 session 和资格，登出/停用后不能继续使用；长期 JWT 不进入 WS URL。
握手后发 `{op:"resume", after_event_id:N}` 即回放该用户当前有权读取的聊天范围内、`event_id > N` 的事件帧
(`op:"event"`),当前不可读的聊天事件不投递；个人节点／配置事件仍只向 owner 发送。`GET /im/v1/sync` 给出会话列表快照 + 全局 `max_event_id`,供前端在
`resync_required` 后对齐游标。浏览器短暂断网或登录凭证自动更新后,使用当前登录身份恢复连接和游标;
账号切换后不再接收前一账号事件。

#### Scenario: 无效票据与旧认证方式被拒
- **WHEN** 浏览器连接缺少有效 ticket，票据过期/重复消费，或仅提供旧 token/user_id
- **THEN** 连接被服务端关闭(policy violation),收不到事件帧

#### Scenario: 合法票据连接并 resume 回放成员事件
- **GIVEN** 已授权用户在自己会话里发过消息
- **WHEN** 浏览器以当前会话新领的一次性 ticket 连上后发 `{op:"resume", after_event_id:0}`
- **THEN** 收到 `op:"event"` 帧,含 `message.sent`、`message.delivered` 等 `event_type`;仅包含当前身份可访问的事件

#### Scenario: sync 返回快照与全局游标
- **WHEN** 前端 `GET /im/v1/sync`
- **THEN** 200 含 `items`(会话列表)与 `max_event_id`(无事件时为 0)。Web 建连或重新同步时使用 `?view=cursor`，经相同账号资格检查后只返回同一个 `max_event_id`。

#### Scenario: 长时间登录后短暂断网自动恢复
- **GIVEN** 用户已在 Web IM 持续登录一段时间
- **WHEN** 浏览器网络短暂中断后恢复
- **THEN** 浏览器以当前有效登录身份新领 ticket 后恢复用户流,继续收到本账号的新事件,无需退出后重新登录

#### Scenario: 切换账号后只接收新账号事件
- **WHEN** 用户退出账号 A 并登录账号 B
- **THEN** 浏览器停止接收 A 的事件,后续用户流只交付 B 当前可读范围内的聊天事件及其个人事件

#### Scenario: 票据签发失败与资格撤销
- **WHEN** 浏览器票据请求被拒、限流或当前成员停用
- **THEN** 显示可行动的重新登录/等待/成员状态反馈，不重试长期 JWT 旁路，不无限快速重连；停用或退出后旧连接停止投递。

#### Scenario: 回放窗口取决于本人可读的待补事件
- **WHEN** 已连接用户提交游标后恢复，而其他不可读聊天在断线期间产生大量事件
- **THEN** 只以当前可读的待补事件判断是否能回放；窗口内的事件按事件 ID 恢复，无可读缺口时无需全量刷新。
- **AND** 本人可读的积压超量或已过期时仍提示重新同步，并经当前资格重新读取。首次零游标只判断数量。

### Requirement: Agent 概览与会话页展示真实已知信息

概览反映已保存配置；会话页只从当前用户已经有权查看的会话中列出与该 Agent 关联的聊天，不扩大读取权限。页面区分已确认空结果、加载和读取失败，保留必要的只读、权限与操作后果说明。

#### Scenario: 助手主页发消息
- **WHEN** 桌面或手机用户查看有权私聊的助手
- **THEN** 入口统一显示「发消息」，保留聊天图标，打开私聊而不代发内容，保留离开确认。

#### Scenario: 从概览进入配置
- **WHEN** 主人打开 Agent 概览
- **THEN** 可查看已保存的身份、模型与工作区信息，并进入配置；不把未保存草稿或历史读数表述为当前运行事实。

#### Scenario: 查看关联聊天
- **WHEN** 主人打开 Agent 会话页
- **THEN** 页面按最近活动列出用户可见且与该 Agent 关联的聊天，可搜索标题并进入原聊天；消息预览将 mention 转成可读名称。
- **AND** 查询失败提供重试且不伪装为没有聊天，成功但无匹配时显示空结果。

#### Scenario: 从列表认识助手与进入配置
- **WHEN** 用户在 Web 或桌面 Agent 目录选择自己的助手
- **THEN** 默认进入概览，看到已保存的身份、用途、模型、协作范围与设备状态，技术信息可以展开。聊天和配置就近可达，配置提供分组定位。直接打开原配置路径仍进入配置，工作深链保持定位。
- **AND** 概览不将草稿或离线保存信息当作当前执行事实，其他人的资料不开放管理字段。原关联聊天的筛选、失败及权限规则保持不变。
- **AND** 有未保存的修改时，进入工作或概览等其他页面必须先确认。留在原页保留草稿，确认放弃后再回来只显示已保存值。

### Requirement: 登录用户可发现人和 Agent，管理配置保持个人归属

#### Scenario: 从目录直接发起聊天
- **WHEN** 有效账号按名字、用户名或稳定 ID 搜索联系人
- **THEN** 可辨认自己名下全部可用 Agent（含「团队公开」「项目级」与「私有」）；有效团队成员还可辨认其他有效团队成员（含公开 `@username`）、其设为「团队公开」的普通/全局 Agent 与已激活 PA、以及当前与本人共同处于至少一个未解散私密群的「项目级」普通/全局 Agent并直接私聊，不要求已有 Gateway、好友申请或额外逐人授权；他人设为「私有」的 Agent 与 PA 以及未与本人共享未解散私密群的他人「项目级」Agent 不出现在目录或单联系人查询结果中；无匹配时显示空结果。

#### Scenario: 公开与同项目 Agent 资料与配置分开
- **GIVEN** 另一位有效团队成员管理的普通/全局 Agent 处于「团队公开」，或处于「项目级」且查看者当前与其共享至少一个未解散私密群，或已激活 PA 处于「团队公开」
- **WHEN** 有效团队成员浏览该 Agent 资料
- **THEN** 能看到名字、管理者、在线状态、协作范围标识及工作模式（普通/全局 Agent 显示已知设备名，全局普通 Agent 可进入 Work；他人公开 PA 不暴露设备名与私人 Work），能向该 Agent 发消息；当管理者对应的用户为当前可见非本人团队成员时，还可从管理者字段直接向该真人同事发起私聊；不能读取完整配置、凭据或保存管理修改
- **AND** 若该他人 Agent 处于「私有」档位、或处于「项目级」但查看者不在任何共同未解散私密群中、或属于他人「私有」PA，非管理者访问其资料或全局 Work 均返回不可访问。

#### Scenario: 一个人多 Gateway，单台离线
- **WHEN** 用户绑定多台 Gateway，其中一台离线
- **THEN** 可辨认各 Agent 所属设备与在线状态，其余设备和人际沟通正常；设备及其 Agent 仍只有原管理者管理。

### Requirement: 托管 IM 提供连续首次设置

新个人用户可从连接电脑、连接模型、定义首个助手一路进入真实聊天。连接电脑步骤在支持桌面客户端的平台上同时提供「下载完整 Desktop 客户端」与「仅安装轻量后台节点」两套并存入口；命令行/本地 Agent 安装指引与轻量后台安装器继续保留，所有安装材料均针对当前 IM 且不包含用户密码或模型凭据。进度由真实节点、模型和助手状态恢复；已有用户不被强制重新引导。

#### Scenario: 短窗口完整完成设置

- **GIVEN** 首次设置步骤的表单内容超过当前窗口高度
- **WHEN** 用户在桌面或手机上继续填写设置
- **THEN** 可纵向滚动到完整表单、保存与继续操作，不因屏幕高度被截断。

#### Scenario: 安装并恢复
- **WHEN** 用户运行页面提供的安装方式并确认设备绑定
- **THEN** 页面显示本人电脑并继续模型步骤；重复安装/刷新不重建身份或丢失数据。
- **AND** 首次连接确认展示当前账号和电脑，并以连接成功引导继续设置；只有整机交接使用设备转移文案，不将首次连接描述为转移。绑定页与首次设置使用聚焦的设置页头，分别呈现账号确认与电脑端连接进度，实际提交完成前不展示连接成功。

#### Scenario: 有指导的助手创建与冷启动检查恢复
- **WHEN** 用户完成电脑绑定与模型验证后选择名称、角色形象与协作范围并提交创建个人助手（包括 Windows 电脑首次冷启动能力检查耗时较长的场景）
- **THEN** 系统在电脑已配置模型上线与模型保存变更后后台预热并复用已确认的节点能力目录，避免创建时重复拉起冷检查子进程，在单次创建操作内落地独立助手与工作目录，进入尚无消息的私人对话；空态建议不冒充真实回复
- **AND** 首次设置用个人助手、电脑和模型等用户可理解的称呼；创建前的连接摘要优先展示模型显示名，不以内部服务标识代替模型名称
- **AND** 当提交创建遇到电脑离线、能力检查暂不可用/超时或节点正在确认应用结果时，保留已填写的名称、头像与协作范围草稿，并按实际状态分别给出离线恢复、能力准备中稍后重试或按同一创建请求核对结果的可行动提示
- **AND** 已持久化的首次创建仍在确认时，留在该向导的用户可以等待原操作完成并进入原私聊。自动确认只恢复当前账号、在线电脑、绑定 ID 和请求键匹配的创建。离开创建步骤、电脑离线或真正失败时停止自动确认，并保留手动恢复入口。

#### Scenario: Windows 用户从 IM 下载并连接工作电脑
- **GIVEN** 用户使用 Windows 10 或 Windows 11 x64，电脑上没有 Node.js 或 WSL。
- **WHEN** 用户从当前 IM 下载 Windows 安装包，双击安装并确认要连接的电脑和账号。
- **THEN** 用户无需终端或系统开发环境即可在同一 IM 看见电脑在线，连接模型、创建助手并收到真实回复。
- **AND** 当前服务尚未提供对应版本时，页面说明可稍后重试；下载或唤起电脑端后，仅实际连接的电脑可以进入下一步。

#### Scenario: 连接电脑并列提供完整 Desktop 客户端与轻量后台节点入口
- **WHEN** 用户在首次设置选择 macOS 或 Windows 10/11 x64 连接电脑
- **THEN** 页面同时提供「下载完整 Desktop 客户端」（macOS 标明支持 Apple Silicon 并引导 Intel Mac 选用轻量后台节点；支持下载安装包及通过桌面协议带入当前 IM 地址打开）和「仅装轻量后台节点」（保留终端/本地 Agent 脚本或 Windows 轻量后台安装器）两套可选路径，Linux/WSL 展示后台脚本路径
- **AND** 当某平台的 Desktop 安装包尚未发布时，该入口如实说明暂不可用并允许切换至轻量后台节点路径，仅实际完成绑定并上线的电脑可推进下一步
- **AND** 接入协议安全边界（`https://`、本机回环 `http://`，或管理员显式开启私网 HTTP 支持下的 RFC1918/RFC4193/`.local` 地址）对 Desktop 客户端与 Unix 后台节点脚本统一生效，公网明文 `http://` 始终拒绝开放任何安装与连接入口
- **AND** 在私有源按需仅发布部分平台（例如仅发布 Windows Desktop 与 Linux x64，未发布 macOS）时，页面按实际已发布平台收敛呈现：不对未发布系统暴露必败安装命令，终端用户界面使用简洁通俗的未提供/暂未开放提示（不暴露服务端环境变量或部署实现细节，运维诊断原因由接口状态字段、`/install.sh` 响应与运维文档提供）；在内网私网 HTTP 或私有源部署下，Windows 轻量入口引导用户使用 Windows Desktop 客户端并提供快捷切换，公网 HTTPS 官方源下原有 Windows 轻量入口保持兼容

### Requirement: 页面完成模型连接

节点 owner 可选择内置服务商、填写自定义 API（支持 `OpenAI Chat Completions`、`OpenAI Responses`、`Anthropic Messages` 与 `Gemini API`），或启动可选的原生 Codex 授权；API 接入为默认路径，不自动扫描开发者代理配置。状态区分等待、验证、成功和失败。已有服务编辑首错即停。新增服务仅在超时或无法标准验证后允许显式接受风险，例外保存不算验证成功，凭据不回显或进入安装材料。Web 和 Desktop 的 API 验证区分显示本机验证器无法启动、准备超时、模型请求超时，以及脱敏后的上游失败原因（鉴权失败、接口路径不可用、Anthropic 地址末尾误带 `/v1`、模型不可用、限流/额度不足、上游服务异常、网络不可达或空响应）。

#### Scenario: 验证与失败恢复
- **WHEN** 用户测试连接
- **THEN** 以节点实际模型请求结果显示可用或对应的脱敏修复建议（不回显密钥或敏感请求头）；等待、失败、重试不丢失电脑绑定、当前草稿或原可用连接。

### Requirement: API 接入与日常模型服务管理共用电脑上下文

#### Scenario: 局域网团队分批升级节点凭据保护
- **WHEN** 成员在支持的 Web、Desktop 或 iOS 入口提交模型密钥、ACP 变量值、浏览器配对令牌、飞书密钥、微信验证码或本地监听凭据
- **THEN** 支持保护的客户端、IM 和节点自动使用密封路径。首次引导、获取模型、验证与保存同样覆盖，HTTP 团队无需增加操作。检查中和正常加密时不展示加密状态，旧版敏感输入和授权入口用灰色辅助文字说明升级后自动启用端到端加密，不加警告图标，保留填表帮助、离线和失败提示。IM 只转发密文与必要配置，节点负责解封与使用。兼容期仍允许旧协议经过 IM，原有安全来源限制不放宽。已选密封的同一设备在对应团队、账号、节点和用途下不得因失败转明文。失去密钥或连接时保留原流程的错误与恢复能力。管理员发放一次性密码重置链接不需要节点在线。

#### Scenario: 首次 API 接入
- **WHEN** 新用户打开模型接入步骤
- **THEN** 可在双页签中进入内置服务商与自定义 API 选择（并与本机外部引擎页签并存，明确说明先任选一种开始、日后随时可补充另一种），保持简洁单模型流程并支持四类协议（含 `Gemini API`，四类自定义协议均支持免密留空）、按协议查看准确地址示例与 Anthropic 末尾 `/v1` 提醒、填写模型并测试（内置目录模型自动继承推理能力）；订阅登录为可选路径，不要求开发者本机代理。

#### Scenario: 日常新增和编辑
- **WHEN** 用户从常驻模型服务入口选择自己的电脑（支持通过 URL `node` 参数预选指定电脑，并在带有安全站内 `returnTo` 回跳参数时显示上下文引导与返回原页入口）
- **THEN** 可查看、新增、编辑服务及多个模型；自定义 API 支持切换四类协议并同步更新地址示例（OpenAI 带 `/v1`、Anthropic Messages 不带 `/v1` 且输入末尾 `/v1` 时给出非阻塞提醒、Gemini 带 `/v1beta`，四类自定义协议均支持免密留空）、点击「获取可用模型」搜索勾选上游列表（保留不在候选中的已有手填模型与已编辑字段，失败或空态可回退手动填写）、在每个模型的「模型能力」中开关并编辑推理等级（Gemini 按四档固定值约束）；内置服务商模型保存后自动继承目录推理能力；密钥不回显，同源编辑留空可沿用原凭据，不向不同源地址发送原密钥；其他用户不能管理这些服务。
- **AND** 当所选在线电脑仅使用外部引擎、尚未配置任何 LLM API 时，空态清楚说明当前助手由本机外部引擎驱动，同时列出添加 LLM API 的两大用途（为全节点助手开启独立 AI 安全审核，或创建/运行内置引擎助手）；当某模型当前承担节点安全审核（自动默认或显式指定）时，列表中展示可辨认的安全审核标识。
- **AND** 电脑离线或未连接时明确显示恢复入口，不把无法读取呈现为无配置。
- **AND** Web 和桌面端在内置服务的模型列表与编辑页只读显示可调推理档位和默认值，固定模型标明自动控制，缺少档位信息时显示暂未获取。对可调模型提示到助手设置或聊天 `/effort` 切换。只读字段不随保存请求回传。具体档位由[节点能力](../gateway/agent-capabilities.md#requirement-每模型推理能力由-gateway-配置声明并安全上报)提供。
- **AND** 新增 API Key 服务仅列出适用于此鉴权方式的内置服务商，订阅登录保持独立。已有服务仍可编辑和删除。DeepSeek 官方直连不提供改址入口，旧官方服务按节点返回的来源匹配目录，保留原服务标识。旧代理继续使用原地址编辑入口。
- **AND** 编辑官方直连模型时只读展示官方上下文窗口、原生输出上限及输入类型，缺少信息时展示未知。仅在节点确认支持时，允许在「模型能力」输入正整数修改回复上限，清空或「恢复默认」后保存取消已设上限。保存仅发送型号、显示名和主动修改的回复上限。更换型号不带入另一型号的预算。旧节点可识别的较低上限仍只读展示。旧上下文或输入设置不再适用时，在服务列表提示，在编辑页说明仍保留旧值和自定义 API 入口。自定义 API 和旧代理仍能编辑能力。节点标记旧推理探测已更新时，在相应型号旁说明当前档位来源。

#### Scenario: 编辑模型服务的验证反馈
- **WHEN** 用户在 Web、桌面或 iOS 编辑服务
- **THEN** 说明验证范围遵循[节点的按实际变化验证规则](../gateway/agent-capabilities.md#scenario-按实际变化验证)，保存成功时不暗示全部模型都通过了本次试答。
- **AND** 验证失败保留草稿，可继续修改。展示节点返回的出错模型和 HTTP 状态。403 提示检查模型权限与服务访问策略。

#### Scenario: 未完成保存保留草稿
- **WHEN** 测试失败、取消、离线或版本冲突
- **THEN** 显示可行动反馈并保留当前草稿，不宣称保存成功，也不静默覆盖另一页面的修改。

#### Scenario: 依赖保护
- **WHEN** 用户试图移除被助手使用的模型或服务（含移除该电脑上最后一个 LLM API 服务商）
- **THEN** 依赖校验仅拦截仍配置为内置引擎（`main_runtime = "dsh"`）并引用该模型/服务的助手，或仍显式锁定引用该模型的节点级专用安全审核模型/显式 DSH Worker 默认配置，展示受影响项并要求先更换或解除指定后再删除；桌面和手机均可完成上述操作
- **AND** 仅使用本机外部引擎作为主运行引擎的助手不阻断移除该电脑上的最后一个 LLM API 服务商；若该移除会使电脑回归零 LLM API 状态，移除前明确提示移除后该电脑将暂停独立 AI 安全审核并退回基础规则保护，用户确认后允许安全移除，节点保持在线、DSH 分区在无在途审校后安全回落 `dormant` 且所有外部引擎助手继续正常运行

### Requirement: Web 与桌面端接入模型时可处理所选节点的网络代理

#### Scenario: 找到入口
- **WHEN** 在首次引导配置 API 或日常添加、编辑模型服务
- **THEN** 可以选择配置网络代理。测试、获取模型明确报告网络不可达或检测到系统代理需要 `407` 认证时，在错误处也能直接进入，鉴权等其他模型错误保留各自建议。

#### Scenario: 按节点管理与支持统一模式及认证代理
- **WHEN** 打开代理设置
- **THEN** 只有桌面端当前账号托管的同一本机节点可原地修改，读写桌面端本机全局统一网络代理（默认「跟随系统代理」、可选「手动代理」或「直接连接」），实时展示当前生效路线并清晰提示本机节点上的助手与本地命令行工具也会使用该代理。保存后免重启立即热生效，不再要求重启本机节点或中断在途任务；网页或无法管理时仍说明应在哪台节点设备处理，不代改其他节点。
- **AND** 手动模式支持配置带可选账号密码的 HTTP/HTTPS/SOCKS5 代理：在「代理地址」中直接粘贴含凭据的完整链接（如 `http://user:pass@host:port` 或 `socks5://user:pass@host:port`）时自动拆分为脱敏代理地址、可选代理账号与掩码代理密码；也支持分别手工填写地址、可选账号与掩码密码，并对账号密码中的特殊字符自动做标准编码；非法协议或含路径/查询/锚点的非法地址被一致拦截并保留草稿。
- **AND** 代理密码采用只写保护：重新打开设置时不回显明文密码，仅展示脱敏后的代理地址、可选账号及已保存密码状态；仅修改排除地址、代理地址或非空账号且密码留空时沿用已保存密码；显式清除已保存密码、清空原本非空的账号（且未输入新密码）或切离手动代理后不再沿用旧密码；并发修改冲突校验同步覆盖代理模式、账号与密码配置状态。
- **AND** 跟随系统代理遇到上游 `407` 认证需求时，在同一设置中支持就地填写并按当前系统代理地址绑定凭据。

#### Scenario: 继续连接
- **WHEN** 取消、保存失败或代理热生效保存成功
- **THEN** 原 API 草稿及未提交的密钥保留在当前表单，已存密钥仍不回显。明确区分代理保存与模型验证，允许直接重试，保留模型配置变更的冲突保护；错误提示不暴露明文代理密码。

#### Scenario: 首次选用本机 CLI
- **WHEN** 用户在首次引导选择本机 CLI
- **THEN** 可直接进入同一桌面端统一网络代理设置（支持三种模式、SOCKS5、粘贴拆分认证代理与 `407` 补填），网络异常可就地处理。无法确认原因时仅提供条件提示，未安装或未登录时仍说明相应处理方法。
- **AND** 代理热生效保存后自动触发一次 CLI 重新检测，保留仍有效的选择与当前步骤，明确区分代理保存与检测结果。失败可手动重试。取消不触发重新检测。

#### Scenario: 模型代理指引指向真实存在的「设置 → 通用与桌面 → 网络代理」
- **WHEN** 用户在模型配置页打开网络代理弹窗或查看代理说明
- **THEN** 指引路径明确指向「设置 → 通用与桌面 → 网络代理」，不再出现不存在的“左下角头像 → 网络代理”或“系统托盘 → 网络代理…”文案

### Requirement: IM 安装入口指定版本，程序包由独立发布源直接分发

#### Scenario: 安装当前服务选择的版本与受控自托管发布源
- **WHEN** 用户运行当前 IM 提供的安装方式或发起受管更新
- **THEN** 电脑按该 IM 当次提供的固定版本和校验信息，直接从默认官方 GitHub Release 或该部署与安装包共同声明的受信自托管发布源下载程序包；显式配置本地发布目录的部署严格固定所选清单版本、不随发布源 latest 变化选取其他版本，未配置本地目录的自部署实例按默认官方回退规则获取经校验的最新官方发布清单；外部发布源由电脑直接访问；管理员也可显式启用 IM 独立下载目录，从同一台 IM 直接分发本地已发布的 Desktop 与自包含离线 Unix Headless 文件，安装完成后仍连接目标 IM
- **AND** 发布源基地址默认要求加密 `https://`（仅本机测试回环或私有化部署显式受控允许的内网私网自托管源例外，且明文私网源禁止跨源重定向），下载路径或哈希与受信发布清单不一致时一律拒绝；配置了私有源基地址时，Unix 后台节点安装严格仅使用已发布的受信私有离线清单，绝不静默回退访问公网下载源

#### Scenario: 未配置本地发布目录的自部署实例默认复用官方发布清单并支持离线降级
- **GIVEN** 自部署 IM 未显式配置本地发布目录或私有发布源基地址
- **WHEN** 宿主机可访问官方 GitHub Release 且用户打开首页下载区或首次接入引导页
- **THEN** IM 非阻塞获取并经既定清单校验规则验证官方最新发布清单（首次冷启动期间对首访页面/安装接口做有界短等待以避免首访空态），自动展示对应平台客户端下载与指向当前 IM 的连接入口，无需管理员手工下载清单文件
- **WHEN** 宿主机处于离线内网或上游发布源不可达
- **THEN** IM 正常启动并保持所有聊天与节点功能可用，下载区如实显示暂未发布状态而不报错或阻塞请求
- **WHEN** 管理员显式配置了包含有效清单的本地发布目录
- **THEN** 实例优先使用本地发布目录中的清单，不被远端官方清单覆盖

#### Scenario: 下载失败保留原安装
- **WHEN** 指定程序包不可下载或校验失败
- **THEN** 明确显示重试方法，保留原安装与数据；不跳过校验、不切换未知版本，也不悄悄改经 IM 转发程序包。


#### Scenario: 普通部署保持安装版本
- **WHEN** 用户只要求合并代码、构建或部署更新
- **THEN** 不发布新的安装包，安装入口保留当前已验证版本；服务源码更新不自动切换安装版本。

#### Scenario: 明确发布命名版本
- **WHEN** 用户明确要求发布安装包并确定 `X.Y.Z` 版本号
- **THEN** 发布对应 `vX.Y.Z` Release，官方桌面候选和 IM 镜像的 Linux amd64、arm64 两端须对应此次版本和官方源码提交，材料缺失或不符时在上传安装包前停止。随发行提供的新装 Compose 默认固定到经核验的镜像摘要，允许显式覆盖。源码模板要求明确指定镜像。安装包内容经校验后才可供安装入口选择；已有版本不覆盖。
- **AND** 缺少确定版本号时不猜测或自动递增；现有已发布的 SHA 版本在被替换前仍可安装。

#### Scenario: 同一 IM 为不同电脑提供各自的受管版本
- **WHEN** 用户安装或请求更新一台受支持的电脑
- **THEN** IM 提供已验证且适用于该电脑的指定版本。该平台未发布或下载校验失败时显示可重试的结果；已安装的版本和数据仍可使用。

#### Scenario: 私有源按平台独立发布、校验与下线
- **WHEN** 管理员通过私有发布入口发布一组完整的 Desktop 或自包含 Unix Headless 离线文件（可在 Desktop 各端及 Linux x64 / Linux arm64 / macOS arm64 / macOS x64 中任选单个或多个子集），或单独下线其中某一平台
- **THEN** 发布工具仅校验所选平台的整组依赖、包内信任根一致性与同版本目录内同名文件的不可变性，并验证运行中的 IM 可读取该候选清单后才切换生效；缺少或损坏的文件具名报错，原当前版本仍可完整下载
- **AND** 不强制要求凑齐未选平台，单独下线某一平台后其余已发布平台的下载、安装与更新入口不受影响

### Requirement: Skill 配置保存取消项

#### Scenario: 新增技能与手动选择
- **WHEN** 用户创建或编辑 Agent 的技能选择
- **THEN** 勾选表示启用，取消项保存为 `explicit_denylist` 下的禁用名称；Workspace、全局、兼容来源使用相同规则
- **AND** 界面说明新技能默认启用，重新打开后已禁用项保持未选；暂时缺失的禁用名称不被丢弃

### Requirement: 配置 API 表达 Skill 禁用名单与旧选择模式

Agent profile 的公开配置、创建默认值与保存结果统一表达单一 Skill 禁用名单语义（`skills_selection_mode=explicit_denylist`）：`skills` 保存禁用名称，空列表表示默认启用全部已发现 Skill；勾选代表启用，单项或分组编辑保存取消项。Web、iOS、配置创建 API 与 PA 聊天创建（`agent_creation`）均默认初始化为空禁用名单。系统不再接受或兼容 `explicit_allowlist`、`default_discovery` 及在线 `skills/migrate` 迁移接口：HTTP 配置与预览入口收到旧模式或携带非空 `skills`/`skill_ids` 却省略模式时返回 `422` 校验错误；非 HTTP RPC 与持久化存储读取遇到未迁移的旧模式或缺失模式时返回明确校验错误，绝不静默反转。

#### Scenario: 显式空选择在配置页和后续回复中一致
- **GIVEN** 用户在 Agent 配置页显式取消所有 Skill 并保存成功
- **WHEN** 用户重新打开配置页或在既有聊天开始下一轮回复
- **THEN** 配置页显示保存时所有候选均未选择；之后新增名称默认启用
- **AND** 新回复不重新启用已保存的禁用名称

#### Scenario: 保存后聊天候选立即采用新选择
- **GIVEN** 用户已在既有聊天打开过 SlashPicker，浏览器仍缓存旧 Skill 候选
- **WHEN** 用户在 Agent 配置页成功禁用部分或全部当前 Skill 后立即回到该聊天
- **THEN** SlashPicker 重新解析候选，不在缓存有效期内继续显示已禁用 Skill

#### Scenario: 全入口默认初始化为空禁用名单并拒绝历史旧模式
- **WHEN** 用户通过 Web、iOS、配置创建 API 或 PA 聊天 `agent_creation` 创建独立 Agent（未显式禁用 Skill）；或外部调用方提交 `explicit_allowlist` / `default_discovery`，或在携带非空 `skills` / `skill_ids` 时省略 `skills_selection_mode`
- **THEN** 新建 Agent 均以空禁用名单（`explicit_denylist` + `[]`）落库并应用到节点，此后新增 Skill 默认可用
- **AND** HTTP 配置与预览入口拒绝上述非法模式请求并返回 `422`，非 HTTP RPC 与存储读取边界显式报错，已下线的在线 `skills/migrate` 接口不再暴露

### Requirement: 电脑端更新由 owner 主动发起并显示真实结果

在 Web IM 远端管理电脑时，电脑端更新由 owner 主动点击发起并如实反映阶段与结果；在 Crewden Desktop 本机客户端内，额外支持本机用户可随时开关的「自动保持最新」（默认开启后台静默预下载并在空闲或一键确认时平滑切换）。

#### Scenario: 查看并发起
- **WHEN** owner 查看电脑设置或聊天的本人电脑入口
- **THEN** 可发现该电脑可用版本及说明；在 Web 远端管理页点击更新后才下载、安装和重启，不重复确认，不影响其他电脑；在 Crewden Desktop 本机内则与桌面端更新状态及「自动保持最新」偏好保持一致。

#### Scenario: 等待与取消
- **WHEN** 新包已准备但电脑仍有任务
- **THEN** 显示任务结束后更新，切换前可取消；下载和等待不强制中断工作。

#### Scenario: 结果与恢复
- **WHEN** 用户刷新或重新打开更新页面
- **THEN** 显示实际阶段或结果；只有新版已上线才显示成功，只有旧版已恢复才显示已回退，失败可重试或进入明确恢复指引。

#### Scenario: 不可更新与旧安装
- **WHEN** 电脑离线、无新版、清单未发布、旧安装缺少能力、桌面端需升级外层客户端安装包或由源码运行
- **THEN** 分别显示通俗可理解的状态与适用入口：需要升级外层桌面客户端时引导在该电脑 Crewden Desktop 内一键下载安装新版客户端（不向桌面端展示终端命令行升级报错），旧独立节点或对应平台已发布后台安装脚本的离线节点在需要恢复时仅在当前服务确实提供对应平台安装入口时展示恢复命令（否则展示与当前部署一致的不可用原因），源码运行不会被网页更改部署。

### Requirement: 电脑管理 SHALL 以身份与实际可用性为首要信息并按需展开管理操作

#### Scenario: 日常浏览与按需管理
- **WHEN** 用户浏览「设置 → 节点」目录并点击任意本机或远端节点进入详情
- **THEN** 列表以统一紧凑目录优先显示名称、本机标识（如适用）、可用性、现用版本、助手数量与可执行动作，桌面端本机托管节点置顶于同一目录中，不再在列表页内联展开庞大的高级运行设置大卡片，也不对健康的已更新或源码部署节点渲染大块低价值提示条（仅在可操作更新、进行中、失败、需升级桌面端、需恢复或本机异常/冲突时显示紧凑提示条）
- **AND** 点击任意节点后进入设置中心内全宽统一「节点详情」子页（`/settings/nodes/:nodeId`），取代原先的 456px 右侧抽屉；名称编辑、环境变量、运行日志和连接诊断按需展开，普通离线不被原始错误码呈现为必须处理的更新故障，不可更新时不提供可执行的更新按钮

#### Scenario: 编辑失败与实时状态变化
- **WHEN** 用户在节点详情页改名时状态变化或保存失败
- **THEN** 未保存的名称输入保留；只有保存成功才改变详情标题与列表中的名称，离线时明确说明无法保存的原因

#### Scenario: 节点管理页与相邻设置页全站统一命名「节点」且不重复展示客户端更新卡
- **WHEN** 用户在 Web、Desktop 或移动端打开「设置 → 节点」、节点详情子页及相邻的「模型」、节点运行配置与诊断界面
- **THEN** 页面标题、副标题、空态、主操作按钮、连接引导与诊断提示统一使用「节点」（本机托管节点统一称「本机 / 本机节点」），不再混用「我的电脑 / 连接电脑」
- **AND** 节点页顶部不再重复展示桌面客户端更新卡，桌面客户端版本与更新控制统一归口至「设置 → 通用与桌面」

### Requirement: 电脑列表 SHALL 提供与当前服务一致的连接指引并区分空列表与读取失败

#### Scenario: 连接第一台或另一台电脑
- **WHEN** 用户从电脑页选择连接电脑。
- **THEN** 展示与当前服务首次设置一致的平台选择及「完整 Desktop 客户端 / 轻量后台节点」并存连接指引，并可返回列表；未发布对应安装包时明确说明不可用，不提供无效命令或失效链接。

#### Scenario: 读取失败
- **WHEN** 首次读取电脑失败或已有列表刷新失败。
- **THEN** 前者提供重试而非宣称没有电脑；后者保留已有列表并提示状态可能过时。

### Requirement: Agent 配置页展示 workspace 自动工具的实际可用状态

Agent 设置通过能力下的“插件”子页管理当前 Agent 的已安装 DSH 插件包（含系统内置可选插件如 `dsh-agent-context` 与工作区自装插件），包括没有工具、已停用和加载失败的插件。显示可读名称、描述、版本及真实运行状态，并提供开关、详情和（对可移除包的）卸载确认。能力页展开全量工具列表时如实呈现当前已启用插件提供的工具及其有效状态；工作区插件工具与运行模式固定工具均不因编辑保存无关配置而写入静态 `tool_allowlist`（历史配置曾混入的固定或上下文工具名在插件关闭时不触发缺失目录报错，并在下次保存时清除）。插件页开关或卸载完成结算后实时刷新当前 Agent 的能力与配置视图，无需手工刷新页面。插件页明确作用于当前 Agent 的私有插件目录（当前连接的 Agent Home 下的 `plugins/`），不再按 workspace 与其他 Agent 共享；关闭为整体停用且保留安装包，卸载为独立操作；均不重建聊天；插件页说明清晰告知「如需关闭该插件提供的工具，请在此页停用或卸载插件」，不再引导用户回「能力管理」单独关闭插件工具。

#### Scenario: 安装后查看与保存配置
- **GIVEN** Agent 已在 workspace 自助安装工具插件并启用生效
- **WHEN** 用户打开能力页展开全量工具列表，并修改保存无关配置
- **THEN** 插件页显示对应包已启用，能力页全量工具列表显示该插件提供的工具处于开启锁定态（带「插件」标签与锁标），且持久化静态 `tool_allowlist` 不添加插件工具或固定工具名

#### Scenario: 启停或卸载插件后切回能力页即时同步且不阻塞保存
- **GIVEN** 助手已保存过配置，且「插件」页包含系统内置可选插件 `dsh-agent-context` 或已启用的工作区自装工具插件
- **WHEN** 用户在「插件」页将其关闭或卸载（待操作结算完成），直接切回「能力」页查看并保存其他配置修改
- **THEN** 无需手动刷新页面，被关闭或卸载插件的工具立即从全量工具列表与启用计数中移除，页面不出现缺失工具或“目录未报告”错误，保存正常成功；重新开启插件后，其工具立即恢复显示在全量工具列表中

#### Scenario: 关闭管理能力
- **GIVEN** workspace 自装插件仍安装启用，但 Agent 的「插件开发与管理」及 `plugin_manager` 工具已关闭
- **WHEN** 用户重新打开插件页与能力页全量工具列表
- **THEN** 用户仍能在插件页查看及管理安装包；能力页将自装插件工具如实展示为未激活且锁定态（带「插件」标签与锁标），不把包启用等同该受限 Agent 可调用

#### Scenario: 不提供工具的插件仍可管理
- **WHEN** 用户打开插件页
- **THEN** 已安装的非工具插件也出现在列表中；可以关闭、重新开启、展开详情或确认卸载

#### Scenario: 开关和卸载即时提交且反馈准确
- **WHEN** 用户点击开关或确认卸载
- **THEN** 无需另存 Agent 表单；忙碌时显示等待，终态按实际运行结果展示，操作失败保留诊断和重试入口
- **AND** 仅当前 Agent 生效，同 workspace 的其他 Agent 与其他 workspace 均不受影响；卸载保留源码和用户文件

#### Scenario: 离线、空列表与中断可区分
- **WHEN** 无插件、读取失败或待执行操作期间节点重启
- **THEN** 页面分别显示空状态、无法确认或重新读取的实际状态，未完成操作可重试，不把离线或未知结果当成成功

#### Scenario: Web 查看工具与插件且插件页说明不自相矛盾
- **WHEN** 用户打开助手「能力 → 插件」页查看说明文案
- **THEN** 原工具列表归能力管理，内置引擎的插件页归能力二级，插件启停、卸载、刷新与实际工具可用状态要求保持
- **AND** 插件页说明明确告知「如需关闭该插件提供的工具，请在此页停用或卸载插件」，与能力管理页点击插件工具时的 2 秒轻提示动词保持一致，不再将用户导回「能力管理」关闭插件工具

### Requirement: Web 与原生 iOS SHALL 支持逐项选择默认关闭的 Goal 工具

#### Scenario: 默认及保存反馈
- **WHEN** 用户进入现有或新建 Agent 的能力配置
- **THEN** Features 中没有 DSH Goal 开关，普通工具列表中的 create_goal、get_goal、update_goal 默认不选；已保存的显式选择如实显示。
- **AND** 用户可分别选择或取消三个工具且互不联动，保存结果和生效时机沿用普通工具配置；失败不能展示已生效，Task 配置不受影响。

### Requirement: Web 与 iOS SHALL 使用一致的 Feature 依赖联动与轻提示

#### Scenario: 开启、关闭和独立重开
- **WHEN** 用户创建或编辑 Agent 的 Feature、工具或 Skill
- **THEN** 开启 Feature（含默认开启的「插件开发与管理」`plugin_management` 与全局模式的「主动筹划」`proactive_planning`）完整展开依赖；合法关闭默认撤销直接工具和 Skill 但保留共享及固定能力；随后单开工具（如单独启用 `cordis_inspect_list`）或 Skill 尊重最后选择，不反开 Feature
- **AND** 默认 Task 带出 Cron；关闭 Task 不级联关闭 Cron；Goal 与 Workflow 等独立工具保持各自工具选择，不设额外 Feature 开关

#### Scenario: 全局模式默认开启与独立启停主动筹划，单会话模式不暴露
- **WHEN** 管理者在 Web IM、Desktop 客户端或原生 iOS 新建或编辑全局工作模式（`work_mode === "global"`，含个人助手与普通全局数字员工）或编辑已有单会话工作模式（`work_mode === "single_thread"`）Agent
- **THEN** 满足「任务图」（`task_graph`）能力前提的全局模式 Agent 默认开启「主动筹划」（`proactive_planning`），并以符合其角色定位的说明展示开启与关闭后果（普通全局数字员工说明对话安静后原位记账、夜间围绕角色职责生成原会话待拍板候选卡及低噪跟进，关闭后停止自动记账与夜间提议立卡但保留已有任务图、正式记忆、角色约定与显式定时任务）；开启期间与「任务图」保持同一页面的依赖联动与轻提示
- **AND** Web 和桌面客户端默认展示简短用途，主动筹划详情按需展开，查看说明不会改变开关或产生未保存修改。
- **AND** 单会话模式 Agent 不显示且不持久化 `proactive_planning` 开关（编辑单会话模式 Agent 时关闭 `task_graph` 或 `cron_scheduling` 不受 `proactive_planning` 阻断）；所属节点不可达时沿用整页离线只读保护

#### Scenario: 阻止关闭或点击锁定工具时保留状态并轻提示
- **WHEN** 用户点击被开启 Feature、模式固定基础能力或真实业务责任需要的开关，或在全量工具列表中点击工作区插件工具（含已启用插件与未启用 `plugin_manager` 时的受限插件工具）
- **THEN** 开关保持原态且不闪动；操作附近轻提示说明先关闭哪个 Feature、前往「插件」页停用或卸载哪个插件、或说明其为基础固定能力/需开启 `plugin_manager` 方可激活，约 2 秒后自动淡出，无关闭按钮、不遮挡目标或抢焦点；提示作为独立浮层，不挤开控件、不改变列表换行或留下空位
- **AND** 重复点击延长同一提示，不堆叠；批量取消保留需要项，页面仍可编辑其他配置

#### Scenario: 保存重新校验且保留草稿
- **GIVEN** 页面预检后新增了有效责任或出现相关在途工作
- **WHEN** 用户保存关闭候选
- **THEN** 服务端重新检查并拒绝冲突关闭，页面恢复被阻止能力及其依赖，保留其他编辑并轻提示，不自动再次提交
- **AND** API 返回明确依赖、占用、资源缺失或状态无法确认原因；未确认成功不显示已生效

#### Scenario: 查询状态不泄露业务内容
- **WHEN** 有权限用户请求 Agent 能力使用状态
- **THEN** 仅返回本 Agent 的责任计数、相关忙碌能力与检查时间，不返回任务内容或他人数据；配置保存仍以最新权威状态复核

### Requirement: Agent 设置与外部渠道离线时保持可读并统一只读，恢复后刷新再解锁

#### Scenario: 离线首次打开或跨浏览器查看
- **GIVEN** 当前用户有权查看该 Agent，但节点不可达
- **WHEN** 用户打开整个 Agent 配置页及相关分区
- **THEN** 页面显示已保存配置和最后成功同步的展示信息、来源与时间，没有取得的信息明确暂时无法获取
- **AND** 模型与推理强度成对保留；插件、统计、任务和渠道的未知状态不伪装为空、关闭或失败，已同步工作历史仍可阅读
- **AND** 所有配置写入和节点操作禁用，阅读、展开、取消、放弃草稿及检查连接仍可用
- **AND** 独立的 Agent 停用控制例外：有权管理的真人仍可向 IM 提交持久停用意图；页面提示电脑离线、联网后会继续停用，尚未确认时不显示已停用，也不能重新启用

#### Scenario: 编辑中掉线并恢复
- **GIVEN** 用户已有未保存草稿或已打开的渠道编辑弹窗
- **WHEN** 节点失联并随后重新连接
- **THEN** 页面保留本页草稿并立即禁用修改和提交；重连先刷新当前配置、能力、相关资源版本和未确认结果，完成后才恢复相应操作；独立停用控制仍按生命周期权限和确认状态可用
- **AND** 刷新或历史数据均不自动提交草稿、不清空选择、不替用户补默认值；迟到的旧请求不能解锁页面
- **AND** 若版本或真实能力变化造成冲突，用户核对、调整或放弃后再主动保存，不能自动用新版本覆盖服务端内容

#### Scenario: 在线某一区域读取失败
- **GIVEN** 节点在线但某一设置分区的当前信息未取得
- **WHEN** 用户查看该分区
- **THEN** 页面保留最近确认内容、说明读取失败并允许重试；该分区未刷新成功前不可操作
- **AND** 独立分区不因统计等无关读取失败被禁用，历史信息不充当当前能力

### Requirement: 真人管理者可以独立启用和停用 Agent

#### Scenario: 从 Agent 顶部入口触发停用与一键启用
- **WHEN** 有权管理该 Agent（`user.owner_id === profile.owner_id`）的真人在 Web / 桌面端智能体页任一管理子页（概览、工作、能力、自动化、设置等）点击页头导航栏最右侧的「管理 ▾ → 停用助手」
- **THEN** 就地弹出轻量二次确认（锚定 Popover），简明说明停用后停止处理新消息与任务、不影响未保存配置草稿且可随时重新启用；取消则不做任何请求并留在原页
- **AND** 确认停用后立即提交持久停用意图，不需模型回答，不连带停止其他 Agent，也不提交或丢失当前未保存的配置草稿；空闲 Agent 同样进入停用
- **AND** 已确认停用后，导航栏最右侧原位变为品牌强调色一键「启用」入口（点击后直接提交重新启用，无需二次确认），并紧邻提供带文字的「删除助手」入口

#### Scenario: Web 列表与详情保持紧凑且停用状态可辨认
- **WHEN** 用户浏览 Web Agent 列表、详情侧栏或智能体详情任一子页
- **THEN** 列表与侧栏不逐项展示启停按钮，正常已启用状态不额外占行；已停用以名称旁的紧凑中性灰标签显示，且头像不叠加绿色在线圆点
- **AND** 页头第一行身份栏保持干净的「设置 + 发消息」，第二行导航 Tab 最右侧面向所有本人拥有的 Agent（普通、Global 与个人助手）集中提供跨子页常驻的管理与删除入口：运行中收纳为「管理 ▾」（含重启[支持时]、停用助手及带文字的「删除助手」），已停用态为品牌强调色一键「启用」并紧邻带文字的「删除助手」
- **AND** 设置页底部不再重复展示同义停用按钮，而是常驻与常规配置卡片风格一致的「删除助手」区块（左侧配置目录同步提供中性锚点，按钮文案全域统一为「删除助手」，不再使用无文字透明垃圾桶，也不因未停用、电脑离线或目标为个人助手而隐藏）
- **AND** 停用与删除进度、离线说明和失败重试在顶部状态区紧邻展示（重试直接发起，不叠加二次确认），不作为 Agent 状态标签
- **AND** 设备连通性与 Agent 可用性分主语表达：头像状态点与 Agent 状态标只反映 Agent 自身可用性，设备信息区以设备为主语独立展示宿主机连通性（如「设备在线 / 设备异常 / 设备离线」），不相互替代

#### Scenario: 非管理者和 Agent 自身
- **WHEN** 非管理者或 Agent 工具尝试改变开关，或非主人访客浏览他人公开资料与工作视图
- **THEN** 界面不展示启停与删除入口，服务端拒绝非授权操作，不能通过普通消息、任务或节点配置上报解除停用；原有可见性仍适用

### Requirement: Agent 目录提供已确认停用状态

已授权 Agent 联系人条目与助手目录摘要统一提供 `lifecycle_disabled`（停用意图已由节点在同一代次确认）与 `lifecycle_stopping`（停用意图已提交但尚未确认完成）布尔状态，个人助手在运行不可用时同步暴露不可用信号。列表、选择器、工作近况与导航依据同一状态优先级呈现，并随实时事件与断网重连同步刷新。

#### Scenario: 停用确认及重新启用
- **WHEN** 停用仍在进行、已确认，随后用户重新启用 Agent
- **THEN** 目录摘要的 `lifecycle_disabled` 依次为 false、true、false，`lifecycle_stopping` 依次为 true、false、false；仅可查看该联系人的用户能读取该摘要，且断网重连后可见 Agent 状态（含停用与重新启用恢复）能够恢复同步。

### Requirement: 确认执行停止后才显示已停用

#### Scenario: 在线清理
- **WHEN** 停用已受理但尚在清理执行
- **THEN** 操作区显示正在停用，头像立即熄灭绿色在线圆点且不提前在列表显示已停用标签，只有全部受管执行确认停止后才显示已停用

#### Scenario: 离线或清理失败
- **WHEN** 节点离线或无法确认全部受管活动停止
- **THEN** 节点离线时提示联网后会继续停用；在线清理失败时说明停用还未完成，并提供重试。确认前禁止新工作，也不能重新启用旧执行

#### Scenario: 设备在线但 Agent 停用
- **WHEN** 查看停用 Agent
- **THEN** 独立展示 Agent 停用状态和设备连通性（以设备为主语），头像不显示绿色在线圆点，工作与近况优先展示已停用，不用设备在线或空闲文案暗示它可以工作

#### Scenario: 停用期间在聊天发消息
- **WHEN** 用户打开含已停用或正在停用 Agent 的聊天或发送新消息
- **THEN** 聊天内按实际阶段明确说明该 Agent 已停用不会处理新消息（或正在停用暂不处理新消息），消息仍可保留和查看，消息下方不显示「等待对方接收…」；聊天中不另增生命周期操作

### Requirement: 重新启用保留资料且不自动恢复旧工作

#### Scenario: 明确启用
- **GIVEN** Agent 已确认停用
- **WHEN** 有权管理的真人重新启用
- **THEN** 可以处理新工作，历史、会话、文件和任务仍可访问
- **AND** 旧任务、子 Agent、Bash、审批、积压输出不自动恢复，错过的定时触发不补跑
- **AND** 旧任务只在新的真人明确恢复后继续，独立周期计划仅从未来触发点运行

### Requirement: 记忆是内置能力，客户端只控制自动 Dreaming

#### Scenario: 新建和已有 Agent 的文档记忆模式
- **WHEN** 用户在 Web 或 iOS 创建、配置 Agent
- **THEN** 不提供记忆总开关或技能创建开关，文档记忆模式的 Dreaming 默认开启并可单独关闭；关闭保留已有记忆读取和当前对话响应，暂停长期记忆自动更新；明确请求的手动整理仍由 Dreaming 完成。
- **AND** 保存与实际应用状态沿用已有配置反馈，失败保留草稿，不宣称已经生效。

#### Scenario: 临时旧模式
- **GIVEN** 节点文件选择旧记忆模式
- **WHEN** 用户查看或保存网页配置
- **THEN** 页面不呈现旧机制、模式切换、旧自进化说明或开关；无效的 Dreaming 控件不显示，保存其他设置不改变文件专属配置。

### Requirement: Skill 创建与后台自动自进化分离

#### Scenario: 在任务中保存成熟方法
- **WHEN** 普通 Agent 在任务中需要创建可复用方法
- **THEN** skill-creator 默认内置，无需通过 Feature 或 Skill 列表选择；受控写入仍按真实工具权限执行，其他 Skill 继续遵守原有选择。
- **AND** 页面不显示技能创建开关、skill-creator 复选框或替代的固定开启状态卡，用户不被告知普通任务结果已自动发布为 Skill；后台自动复盘保持暂停且不暴露 UI 控制/介绍。

### Requirement: 已保存配置的首次展示不等待节点能力检查

#### Scenario: 打开在线 Agent 配置
- **WHEN** 用户在 Web（Desktop 共享）或 iOS 打开配置页
- **THEN** 真实已保存配置先通过 `view=saved` 展示，同时并行通过轻量 `view=models`（纯内存 `node.models.catalog`，零能力检视子进程）快速取得节点可选模型与推理档位；首屏读取与轻量换模型均不等待临时能力检查
- **AND** 节点在线且存在 `pending_operation` 时优先复用同连接实时能力目录，冷缓存时触发只读实时能力探测取得真实 `live_capabilities` 而不整片锁死能力开关；涉及能力或环境字段的保存仍要求实时能力目录确认成功且展示快照不授予能力提交资格

#### Scenario: 首次能力确认失败
- **GIVEN** 本次已从服务端取得同一身份、在线节点和配置版本的已保存配置，且无进行中的配置操作
- **WHEN** 后台能力确认超时或失败
- **THEN** 页顶不展示阻断性全局报错条，而是在「能力」区块原位明确提示能力目录确认超时/失败；依赖实时能力目录的「能力」区块保持只读保护且阻止能力变更保存，不把能力缺失当成配置空值或填入新默认值
- **AND** 节点仍在线且用户仅修改非能力、非环境轻量字段（如基本资料、经 `live_models` 确认的默认模型/备用模型/推理强度、协作范围）时，允许直接保存（不受后台能力加载或退避重试阻塞）并由节点权威校验生效；若切换至尚未探测推理档位的模型，推理强度自动重置为继承（`null`）
- **AND** HTTP 401/403/404、节点断线、连接恢复或状态变化撤销该草稿准入；不以历史缓存重新解锁

### Requirement: 配置保存校验超时透传与目录超时退避自愈

#### Scenario: 配置保存校验超时以 504 透传并呈现准确提示
- **WHEN** 节点因能力检视超时（`catalog_timeout`）或检视并发满额（`catalog_busy`）拒绝配置保存
- **THEN** IM 服务端将其作为安全业务拒绝分别以 HTTP 504（`catalog_timeout`）与 HTTP 503（`catalog_busy`）返回，不落盘且不进入永久 pending
- **AND** Web（Desktop 共享）与 iOS 客户端清晰提示节点响应超时或节点繁忙、修改未保存并保留全部草稿，不再误报「暂时无法确认助手正在使用哪些功能」

#### Scenario: 在线目录刷新超时在能力区原位展示并透明退避自愈
- **GIVEN** 目标节点在线且无未决配置操作，Web（Desktop 共享）或 iOS 打开设置页时能力目录刷新返回 `display.error.code === "timeout"`
- **WHEN** 页面处于前台且节点保持在线
- **THEN** 页顶不渲染全局打扰横条（页顶仅保留节点离线、无权限、未决操作或全页模型亦不可用等整页级阻塞）；依赖实时能力目录的「能力」与「自动化」区块原位展示明确状态提示，不误标为离线摘要或笼统的等待确认
- **AND** 客户端自动按 3 秒、8 秒退避执行最多 2 次重拉（保留用户未保存草稿、不阻塞轻量字段保存、不形成无限重试风暴），重试期间明确提示「能力目录刷新超时，正在自动重试…」并保留手动「刷新状态」入口；一旦刷新成功即自动消除原位提示并恢复完整能力与自动化开关编辑，2 次后仍超时则停止自动重试并提示节点较忙、稍后点击刷新

### Requirement: 已确认配置在普通后台刷新时保持可编辑

#### Scenario: 普通刷新保留草稿
- **GIVEN** 已确认当前用户、Agent、节点连接和配置版本，且没有未确认操作
- **WHEN** 配置在后台刷新或用户从其他窗口返回
- **THEN** 既有已确认字段可查看和编辑，草稿不被覆盖；刷新状态可辨认。
- **AND** 保存前重新确认当前准入、版本和依赖；不能确认时保留草稿且不声称保存成功。

#### Scenario: 连接或准入失效
- **WHEN** 节点断线、用户身份或权限变化、版本冲突或操作仍待确认
- **THEN** 不使用过期数据授权提交；展示可辨认状态并保留允许保留的草稿。

### Requirement: 所有者可以永久删除本人拥有的普通、Global 或个人助手 Agent

#### Scenario: 运行中一步停止并永久删除与专用工作区选项
- **GIVEN** 真人所有者在 Web、桌面端或 iOS 打开本人拥有的普通 Agent、Global Agent 或个人助手（无论当前运行中还是已停用），且所属电脑在线并支持对应删除能力
- **WHEN** 所有者点击「删除助手」并在提交前阅读确认界面
- **THEN** 确认界面明确标出目标名称、若当前运行中将自动先停止任务再永久删除、将被永久清理的执行数据与保留为只读的 IM 历史（目标为个人助手时额外说明原私聊将取消置顶并保留为只读历史、删除后可随时重新创建个人助手），并允许取消而不改变原运行状态或未保存草稿
- **AND** 工作区默认保留；所有者可以单独选择删除已确认专属于目标的工作区，选择时显示目录；共享或不能确认专属的工作区保留
- **AND** 一次确认提交后，系统自动编排「停止 → 清理 → 删除」闭环，无需用户先手动停用再二次发起删除；同节点其他 Agent 不受影响

#### Scenario: 配置错误或运行异常的在线 Agent 仍可删除
- **GIVEN** 目标 Agent 因配置错误导致模型不可用、运行异常或能力目录刷新失败/超时，但所属电脑在线
- **WHEN** 所有者发起删除并确认
- **THEN** 删除流程不被配置或能力加载状态阻塞，能够正常完成停止与永久删除

#### Scenario: 权限不满足或电脑离线/版本不支持
- **WHEN** 操作者没有所有权或操作者是 Agent（含个人助手）
- **THEN** 界面不展示删除入口，服务端拒绝删除
- **WHEN** 操作者为真人所有者，但目标所属电脑离线、未完成创建的个人助手尚未激活，或节点版本尚不支持该类型 Agent 删除
- **THEN** 界面保留可见的「删除助手」入口（不可提交）并就地明确说明原因（如电脑重新上线后可删除、或更新电脑端后可删除），服务端拒绝提交

#### Scenario: 停止中、等待、失败和统一重试
- **WHEN** 已确认的一键删除操作处于停止中、等待节点、清理中，或在停止/清理任一阶段失败
- **THEN** 所有者在当前详情页内看到真实阶段状态、中文人话原因（原始技术错误收入默认收起的诊断信息折叠块）及原地动作（不卸载详情页跳白），且严格区分两阶段失败：
  - **未动数据前失败（`purged=false`，如停止超时或删除前核对未通过）**：节点自动回滚本机删除围栏，IM 按删除前运行态恢复 `agent_lifecycle` 与编辑/聊天可用性（不锁页），横幅提供「重试删除」与显式关闭提示（`DELETE /deletion`），底部删除卡片保持可见并复用「重试删除」；重试时串行重验当前资格与工作区 witness
  - **已进入破坏性清理后失败（`purged=true`，如文件句柄占用 `EPERM`）**：保持阻断态、禁止恢复使用，仅提供「重试完成清理」且重试跳过停止阶段直发清理
- **AND** 只有节点和中心均确认清理完成，才显示已删除
- **AND** Web / 桌面端详情在联系人条目先不可用时仍以已受理的删除进度为准；确认成功后直接返回 Agent 列表，目标立即从列表移除

#### Scenario: 存在未决配置变更时的安全免修直删与前置阻断
- **GIVEN** 目标 Agent 存在未决普通配置更新操作，且所属电脑在线并能通过实时删除预览确认安全删除范围
- **WHEN** 所有者查看删除入口并确认删除
- **THEN** 删除确认界面明示将一并取消或清理尚未确认的设置更改，提交与重试均与配置操作串行执行并允许直接完成永久删除（不返回 `409`）
- **WHEN** 目标 Agent 存在未决创建/恢复操作，或实时预览无法确认安全删除范围
- **THEN** 删除入口前置阻断并明确告知助手与文件均未被删除，不吐出裸 `409` 错误

#### Scenario: 删除完成后的旧聊天和新入口
- **WHEN** 删除完成后查看原聊天、共享任务或 Agent 列表
- **THEN** Agent（含个人助手）不再出现在可用列表、联系人或新聊天候选中，已有聊天不再向其投递工作并提示历史消息保留为只读、不再处理新消息，重连或重启不恢复它
- **AND** 原有 IM 消息、聊天附件、发送者身份与共享任务按原权限保留可读；有权用户打开已删除执行的旧链接时能看到记录已删除

### Requirement: Agent 配置页可直接编辑工作区角色约定

#### Scenario: 管理者直接读写角色
- **WHEN** PA 主人或独立 Agent 的管理者在 Web 或原生 iOS 打开使用文档记忆的 Agent 配置页
- **THEN** 页面可读取该 Agent 私有目录中的现行角色约定并提供编辑入口（即使与其他 Agent 共享同一 workspace 仍正常可编辑）。本人主动保存就是对这份约定的确认。
- **AND** 保存成功表示节点已保存 `~/.nanoassistant/agents/<agentId>/ROLE.md`。清空后页面显示未设置，主 Agent 恢复主动对齐。Web 使用页面底部的 Save Agent 统一提交角色及普通配置修改，不提供独立角色保存按钮；仅修改角色时不重提普通配置，放弃修改同时清除两类草稿。原生 iOS 保留既有保存交互。
- **AND** Web 先保存已修改角色，再保存已修改配置；角色失败保留两类草稿，配置失败保留配置草稿并显示错误，不把整个页面报为保存成功。重试只提交仍未保存的修改。

#### Scenario: 草稿超过角色约定长度上限
- **WHEN** 角色约定草稿超过 2,000 个 UTF-16 码元
- **THEN** Web 和原生 iOS 显示长度提示并禁用保存。直接提交超限内容时，服务端拒绝写入。

#### Scenario: 编辑期间角色变化或节点不可用
- **GIVEN** 用户有未保存的角色草稿
- **WHEN** 文件版本变化、读取失败、连接断开或保存结果未确认
- **THEN** 保留草稿，显示可确认的状态。获取当前版本后，由用户核对再主动保存，旧草稿不自动覆盖现行文件。

#### Scenario: 角色约定是管理者专用内容
- **WHEN** 非管理者浏览公开资料或请求角色设置
- **THEN** 不获得约定正文或编辑能力。节点当前无法读取时，页面不会将未取得的数据视为未设置。

Global 创建后的管理者私聊首屏引导，见[首次建立合作约定](personal-agent.md#首次建立合作约定)。

#### Scenario: 共用同一 Workspace 的两个 Agent 均可独立保存角色约定
- **GIVEN** 同一节点上 Agent A 与 Agent B 的 `workspace_root` 相同
- **WHEN** 管理员在 Web 或原生 iOS 分别编辑并保存 Agent A 与 Agent B 的角色约定
- **THEN** 两者均保存成功并分别独立生效，不再返回共享工作区不可编辑状态

### Requirement: Agent 协作范围决定哪些聊天新消息可以送达

各角色与档位的完整能力边界遵循 [统一权限矩阵](auth-tenancy.md#requirement-agent-与个人助手按统一权限矩阵控制发现会话轨迹与披露审核)。

#### Scenario: 创建、保存与查看
- **WHEN** 用户在 Web、Desktop、原生 iOS 创建或编辑普通/全局 Agent，或通过主 PA 代建普通/全局 Agent
- **THEN** 权限档位提供「团队公开」（`team`，默认）、「项目级」（`project`，仅共同未解散私密群成员可见、可私聊及查看 Work）与「私有（仅自己与名下助手）」（`owner_only`）三档，支持创建时直接选择任意一档，单纯切换该档位不在既有聊天时间线插入运行配置缓存分界线
- **WHEN** 用户在首次设置引导、聊天弹窗、Web 或原生 iOS 配置页创建或编辑个人助手（PA）
- **THEN** 仅提供「团队公开」（`team`，默认）与「私有（仅自己与名下助手）」（`owner_only`）两档；尝试为 PA 提交 `project` 档位返回 422 拒绝。
- **WHEN** 本机托管团队的所有者（含 Solo 个人模式及已开启小团队模式）在 Web/Desktop 查看一名已有普通数字员工的配置页
- **THEN** 「协作可见范围」区域在 Solo 个人模式下对已有普通数字员工保留只读展示（显示当前为「私有」，新建助手页与 PA 仍保持隐藏），并在右侧提供克制的次级「分享给同事」按钮（已开团态保留原三态下拉并在旁侧提供「分享给同事 / 获取分享链接」按钮），点击后呼出聚焦该数字员工的「邀请同事」弹窗并预勾选升级为「团队公开」；个人助手（PA）配置页不提供此一键分享按钮

#### Scenario: 项目级档位的动态圈内协同与圈外隔离
- **WHEN** 普通或全局 Agent 处于「项目级」（`project`）
- **THEN** 在尚未加入任何含其他成员的私密群时仅创建者本人及同创建者名下 Agent 可见可联系；当创建者本人将其拉入未解散站内私密群后，共同处于该私密群的有效团队成员可在该私密群内及一对一私聊中与其双向沟通并查看其全局 Work；禁止将其拉入公开群、禁止将含该助手的私密群改为公开群、禁止非创建者将其拉入其他群，且该助手在非主人外部渠道单聊外不接收无项目归属的外部消息。

#### Scenario: 私有档位的内部协同与对外双向隔离
- **WHEN** 普通 Agent 或 PA 处于「私有」（`owner_only`）
- **THEN** 对其他团队成员隐藏目录、个人名片关联展示、公开资料与全局 Work；允许接收创建者本人、同一创建者名下其他 Agent 发来的一对一私聊（及已绑定创建者的飞书/微信单聊），以及仅含同一创建者本人与其名下 Agent 的私密专属群消息与话题回复，并允许在上述内部会话中正常回复与主动发言（其中私有 PA 向同创建者名下 `project` 或 `team` 助手发送消息与附件须经出站披露审核）
- **AND** 其他团队成员无法向其新建私聊或将其拉入含外部成员的群聊；该助手（含 PA 自身发言与代表主人发言）向任何外部成员或含外部成员的会话发送消息、创建外部会话或加入公开群均被拒绝；私有 PA 对主人已参与且未排除会话的静默旁观能力按 [personal-agent](personal-agent.md#requirement-双向主人消息可用于协助) 保持有效。

#### Scenario: 放宽风险确认与收紧/恢复范围
- **WHEN** 主人将已处于「私有」（`owner_only`）的助手切换为「项目级」或「团队公开」
- **THEN** 界面按助手类型给出准确提示（全局普通助手说明此前私有阶段积累的记忆、工作区与全局 Work 将对同项目或团队成员可见；单线程普通助手说明将开放对应范围成员发现、对话及后续运行涉及的工作区内容；个人助手说明将开放团队成员发现与联系而私人 Work 与记忆仍仅主人可见），服务端要求携带显式放宽确认后才保存生效；取消确认则保持「私有」不变
- **WHEN** 设置成功从「团队公开」收紧为「项目级」
- **THEN** 该助手自动退出所有既有公开群，保留已加入的私密群；当前未与其共享任何未解散私密群的外部成员历史一对一私聊转为只读并停止递送未消费积压与待办上下文，已共享私密群的成员继续保持群聊、一对一私聊与 Work 访问
- **WHEN** 设置成功从「团队公开」或「项目级」收紧为「私有」
- **THEN** 该助手自动退出所有包含其他团队成员（或公开可见）的既有群聊，仅保留主人与同主人名下 Agent 的私密专属群；越出私有范围且尚未交给模型的外部积压消息停止递送，恢复后也不补发；此前与其他团队成员建立的一对一私聊保留历史可读但双向禁止继续发消息，后续重新共享私密群（处于「项目级」时）或切回「团队公开」后该一对一私聊自动恢复可收发。

### Requirement: 节点拥有者可通过网页引导完成日常 Chrome 配对且凭据不落中心服务

#### Scenario: 电脑详情与助手电脑操作特性的就地配对引导与能力边界说明
- **WHEN** 节点拥有者在 Web IM 或 Desktop 客户端查看统一全宽节点详情页（`/settings/nodes/:nodeId`）中的日常 Chrome 配对区、访问 `/settings/nodes?pair_browser=1` 或 `/settings/nodes?pair_browser=<nodeId>` 深链（聊天中点击该链接在应用内路由跳转：定向指定在线节点或仅有一台在线节点时直接进入该节点详情页并展开配对引导弹窗，多台在线节点且未指定时停留在节点列表供明确选择而不猜测），或在新建/编辑助手时开启「电脑操作」运行特性（`computer_use` Feature；连接尚未升级的旧节点时按工具选择回退兼容）
- **THEN** 中英文入口简述登录态与独立浏览器的区别，连接前在引导弹窗中明确说明连接后助手可在后台标签页操作该 Chrome 浏览器（打开网页、点击、输入、读取页面与截图）并复用已登录网站会话，未连接或无需个人登录态时使用干净隔离浏览器（独立环境，不触碰个人浏览器数据）；拥有者触发引导连接时，节点在所选 Chrome Profile 自动打开官方扩展商店页并在检测到扩展安装后自动打开扩展 Token 管理页（已安装则直接打开 Token 管理页），拥有者手动粘贴 Token（支持粘贴 `PLAYWRIGHT_MCP_EXTENSION_TOKEN=…` 整行或裸值）即可免重启保存生效，并可随时断开连接
- **AND** 助手设置页中该配对引导卡片随「电脑操作」运行特性有效开启态（含存量老配置升级后保存前）就地呈现于特性网格下方全宽区域，不再归属于折叠的工具列表下方；与节点详情共用可选连接入口。未连接时说明独立浏览器与登录状态，连接或管理弹窗中展示权限、目标节点和操作，多个资料才供选择，失效可重新连接，断开需确认节点范围。深链展开时直接显示弹窗

#### Scenario: 瞬时直通不保存扩展凭据且跨租户隔离
- **WHEN** 客户端经 `POST /im/v1/nodes/:node_id/browser` 查询状态、启动引导、提交 Token 或断开配对
- **THEN** 仅该节点所属拥有者可调用，IM 以 `Cache-Control: no-store` 经在线节点通道瞬时转发，不将 Token 写入 IM 数据库、响应体或日志；节点离线、跨用户访问或不支持的平台分别返回明确状态。

### Requirement: Global / PA Agent 配置页提供渐进披露式后台执行引擎与单引擎模型配置

Super 模式的 Global 完整创建页及 Global / PA 编辑页以渐进披露方式呈现「后台执行引擎」配置：普通用户默认看到紧凑摘要并零负担继承所属节点已开放的全部兼容引擎（含既有内置引擎与节点已启用的本地自定义 ACP v1 引擎 `acp:<slug>`）；高阶用户可展开定制引擎子集、指定默认首选引擎，并按单个引擎从实时探测模型列表中选择默认模型覆盖、推理强度或收紧允许模型白名单；页面不提供任何手动输入模型 ID 的输入框，探测列表暂不可得（含小众自定义 ACP 引擎未上报模型列表）时在选择器原位给出清晰原因与刷新入口，历史已保存但不在当前探测列表中的模型 ID 清晰标示并允许清理或改选；节点关闭或删除某引擎、或节点离线时给出明确标示与保存保护；工作视图与活动弹窗优先展示持久化的 `runtime_display_name` 快照；SingleThread 模式不展示该配置区。

#### Scenario: 完整创建页选 Super 后默认收起摘要并继承节点开放引擎
- **GIVEN** 目标节点在线且已开放两个及以上执行引擎（可含本地自定义 ACP 引擎）
- **WHEN** 用户在完整创建页选择 Super 且不主动展开后台执行引擎设置
- **THEN** 后台执行引擎区默认收起为单行摘要，展示「跟随节点默认」、默认首选引擎（已开放兼容的同款主引擎优先，否则按节点默认顺序，自定义 ACP 展示其配置名称）与已启用引擎数，有兼容开放项时可直接创建

#### Scenario: 高阶展开定制引擎子集、首选引擎及单引擎纯列表模型配置
- **GIVEN** 用户在完整创建或编辑页选择 Super 且所属节点在线，目标引擎已探测出可用模型列表或为未上报模型列表的本地自定义 ACP 引擎
- **WHEN** 用户展开后台执行引擎区，勾选节点已开放引擎（含本地自定义 ACP 引擎）的非空子集、切换默认首选（仅剩 1 项时自动作为默认首选），或进一步展开单个引擎的模型设置选择默认模型覆盖、按所选模型支持档位覆盖默认推理强度、从探测列表中勾选允许模型白名单或点击恢复跟随节点默认
- **THEN** 界面仅允许从节点已开放集合与该引擎实时探测模型列表中选择并阻止取消到零个引擎；自定义 ACP 引擎以配置的显示名称与既有引擎并列展示；切换默认模型时自动清理不兼容的推理强度覆盖；页面不提供任何手动输入模型 ID 的文本框；保存经节点校验持久化生效
- **AND** 该 Agent 派出的自定义 ACP Worker 在工作视图与活动弹窗中准确呈现其 `runtime_display_name` 快照（即便非节点拥有者查看或该引擎后续改名/删除也不退化丢失）

#### Scenario: 节点关闭引擎、模型探测不可得、历史失效模型与节点离线时的清晰反馈与防误存
- **GIVEN** 某显式定制的 Super 模式 Global / PA Agent 启用了若干执行引擎（含本地自定义 ACP 引擎）
- **WHEN** 所属节点随后取消开放或删除其中某引擎、某外部引擎因未安装/探测失败/未上报模型列表暂无可用模型列表、该 Agent 历史保存了不在当前探测列表中的模型 ID，或打开编辑页时所属节点处于离线状态
- **THEN** 被节点关闭或删除的引擎明确标示为失效并阻止继续保存超范围配置，提供移除或恢复跟随默认的修正入口；外部引擎暂无可用模型列表时在选择器原位清晰说明原因，在线时提供「刷新可用模型」按钮，保持「跟随引擎默认」不受阻断且不展示手动输入模型 ID 的文本框；历史已保存但不在当前目录中的默认模型或白名单项明确标示并允许移除或恢复默认，但不支持手动新增任意模型 ID；节点离线时明确说明无法刷新最新引擎与模型目录并禁止基于陈旧目录保存修改；SingleThread 创建与编辑页始终不展示该配置区

#### Scenario: 后台引擎仅在 Super 生效
- **WHEN** 主人选择 Native 再切回 Super
- **THEN** Native 隐藏后台策略且不受其可用性限制，Super 恢复原配置和原有校验。

#### Scenario: PA 首次设置
- **WHEN** 用户在首次引导或聊天里的简化 PA 创建入口选择 Super
- **THEN** 说明后台执行引擎跟随节点默认，用户可在创建后的运行设置中定制。选回 Native 后隐藏说明。

#### Scenario: 主引擎选择与后台开放范围独立
- **WHEN** 新建或切换到 Super，或首次定制模型、白名单或推理强度
- **THEN** 主引擎不自动加入后台开放范围，须至少有一个兼容开放项。首次定制模型沿用当前有效首选，失效的显式首选须修订，不静默替换。

### Requirement: 节点拥有者可在 Web 节点详情在线管理后台执行引擎与工具审批模型并免重启生效

节点拥有者在 Web 与 Desktop 统一的设置中心全宽「节点详情」子页（`/settings/nodes/:nodeId`，以及原生 iOS 节点运行设置页）中，可对在线节点查看各执行引擎（含本地自定义 ACP v1 引擎）的本机安装与模型探测概况、新增/编辑/删除本地自定义 ACP 引擎（含显示名称、启动命令、逐行字面参数、可选启动模式与三态脱敏环境变量）、多选开启或关闭节点开放引擎、就地触发刷新可用模型，并按权威安全审核状态管理全节点「安全审核模型」（原“工具审批模型”）；修改经节点权威校验并免重启热生效；节点离线、升级切换/恢复中或非拥有者禁止修改；Desktop 本机节点在统一详情页内仅修改开放引擎、本地自定义 ACP 引擎或安全审核模型时同步免重启生效，代理、节点全局环境变量与进程生命周期仍在同一详情页内按各自语义清晰承载；`/settings/nodes?node=<nodeId>` 深链自动跳转至对应节点详情页并定位至运行设置区。

#### Scenario: Web 节点详情抽屉与 iOS 节点设置在线调整开放引擎、刷新模型与管理全节点安全审核模型
- **GIVEN** 节点处于在线可管理状态且当前用户为该节点拥有者
- **WHEN** 用户在「设置 → 节点」进入全宽节点详情子页（或原生 iOS 节点运行设置页），在带真实官方品牌图标的「AI 执行引擎」卡片直接拨动即时开关开启或关闭引擎、在独立「AI 安全与隐私把关」卡片直接切换「安全审核模型」（原生 iOS 按平台表单保存），或点击刷新模型（客户端发送 `Content-Type: application/json` 与 `{}` 请求体）
- **THEN** 页面在独立「AI 安全与隐私把关」卡片明确说明其覆盖 PA 协作防注入与防泄密审核、电脑操作自动审核及内置引擎工具自动审批，对内置与全部外部引擎助手均生效；当节点已有可用 LLM API 时默认提供去内部前缀的「自动选择」及已注册模型列表，当节点尚未配置任何 LLM API 时不展示空洞下拉框，而是直接展示「未启用独立 AI 安全审核（当前为基础规则保护）」及前往「模型」页的直达入口（返回时回到当前节点详情页）
- **AND** 刷新、引擎开关切换与安全审核模型切换均免重启即时生效（对应卡片标题行原位提示「已生效」，无需底部手动保存栏）且节点保持在线，不中断既有任务；新开放或缩减的引擎立即同步到该节点下各 Agent 设置页，解除显式安全审核模型覆盖后可顺利删除原被占用的模型；仅剩 1 个启用引擎时锁定开关并提示至少保留 1 个引擎；节点离线或升级切换中时只读禁用并保留上次已知状态，不将离线误报为未配置，非拥有者提交被服务端拒绝

#### Scenario: Web 节点详情抽屉与首次引导在线新增、编辑与删除本地自定义 ACP 引擎
- **GIVEN** 节点处于在线可管理状态、未处于升级切换中且当前用户为该节点拥有者
- **WHEN** 用户在「设置 → 节点 → 节点详情」或首次设置 Step 2 通过独立弹窗新增或编辑一个本地自定义 ACP 引擎（含只读连接探测 `POST /im/v1/nodes/:node_id/acp-workers/probe`、显示名称、引擎标识、启动命令、逐行字面参数、运行模式与三态自定义环境变量），或删除已有自定义 ACP 引擎
- **THEN** 新建弹窗采用两阶段流程：阶段 1 默认展示 `2×4` 官方品牌预设画廊（含 7 款常见本地 CLI 预设与「自定义工具 (ACP)」卡片），点选预设即展示一行命令摘要并将启动命令、参数、标识与环境变量收进渐进披露折叠区（选择自定义卡片自动展开；降噪自动生成的 `acp:<slug>` 并提供展开修改，不裸露自由文本 Mode），点击「测试并连接」执行只读探活不写盘；探测成功后进入阶段 2 展示模型回执与引擎原样上报的模式单选卡片（无 `description` 自动收缩单行，`name === id` 不重复；无模式引擎隐藏空下拉并提供折叠高级覆盖与 `-` 前缀 CLI 参数防呆）；探测失败置顶展示分类诊断并留在弹窗保留草稿，仅未登录或超时暴露次级「暂不验证，先保存配置」按未启用草稿安全暂存
- **AND** 编辑弹窗采用单页表单（不拆 Tab）与运行模式富下拉选择器（展示当前模式/说明或标红非法模式并提供一键修复；修改启动配置时置顶提示并保留底栏唯一「重新探测」）；非草稿提交保存采用节点先探后写，若保存期实时探活失败，服务端返回 `422 acp_worker_probe_failed`（绝不覆写既有配置/密文或产生不可用脏条目），弹窗保持打开、保留全部表单草稿并展示脱敏失败原因（新建阶段 2 遭遇 422 同时暴露次级「暂不验证，先保存配置」草稿兜底与返回阶段 1 修改；任意字段修改、切换品牌预设、重新探测或返回阶段 1 立即清除旧错误横幅；点「取消」后原引擎配置完好无损）；编辑已有引擎若仅修改显示名称（无论该引擎当前在线还是离线/草稿态），节点跳过实时探活直接更新且弹窗正常关闭
- **AND** 引擎列表行仅在自定义 ACP 显式配置了有效模式时轻量展示 `模式: <name (id) | id>` 标签（模式失效时由下方红字详情说明，不贴重复红胶囊）；变更经节点权威校验后免重启即时生效并触发运行态温和热更新；已保存的自定义环境变量仅回显键名与脱敏掩码状态，支持后续覆写或清除且不回显明文；若删除该引擎会导致节点开放引擎为零或仍被某助手用作主运行引擎则明确阻止并提示；删除或编辑不中断既有运行中 Worker；节点离线、升级中或非拥有者禁止修改并给出清晰提示

#### Scenario: Desktop 本机节点卡片区分免重启热更新与需重启的底层环境修改并同步呈现安全审核模型状态
- **GIVEN** Desktop 本机节点在线且存在活跃任务
- **WHEN** 用户在 Desktop 本机节点统一详情页拨动开放执行引擎即时开关、新增/编辑/删除本地自定义 ACP 引擎或切换独立「AI 安全与隐私把关」模型（未修改代理与节点全局环境变量）
- **THEN** 页面按权威 `guardrail` 状态同步呈现「安全审核模型」与零 API 直达引导；修改经本机桥接直接免重启热生效并在对应卡片原位提示「已生效」，不进入底部保存条、不重启节点进程也不弹出活跃任务重启确认；且仅局部同步引擎/安全审核状态而不覆盖页面内尚未保存的全局环境变量草稿
- **WHEN** 用户在「高级与诊断」修改节点全局环境变量并保存
- **THEN** 底部上下文浮动保存条出现并提示重启生效，继续执行原有的活跃任务重启确认与本地重启生效流程

### Requirement: 公网受权外部推送入口独立鉴权、令牌单次可见并经中继持久投递

IM 服务端提供独立于用户 JWT 的公网受权事件推送入口，每个自定义推送事件源拥有独立的随机访问令牌（服务端仅存不可逆校验摘要，明文仅在创建或轮换时展示一次），受限流保护，记录脱敏的最近拒绝统计供排障，并在校验通过后按目标 Agent 当前启停与生命周期代际持久化事件并经节点连接可靠中继。

#### Scenario: 受权外部推送受理并记录近期事件，无效或已停用/撤销凭据被拒
- **GIVEN** 用户为目标全局模式 Agent 创建并启用了一个自定义外部推送事件源，并在一次性展示弹窗中保存了访问令牌
- **WHEN** 外部系统携带该有效令牌推送一条 `silent_inbox` 或 `immediate_wake` 事件
- **THEN** IM 服务端受理该事件并中继至目标节点，近期事件列表可查对应投递模式与时间
- **WHEN** 请求缺失令牌、令牌错误、原令牌在轮换后失效，或事件源已被停用/删除
- **THEN** IM 服务端明确拒绝请求，不入队也不中继到节点，并仅累计脱敏的拒绝计数与时间（不记录原始正文或错误令牌）

### Requirement: 对话协助接入外部事件源须验证主人原始消息、固定投递主人私聊确认卡且不泄露凭据

用户可在与自己名下全局模式 Agent 的对话中请求接入或调整事件源，也可按 [Gateway PA 代表契约](../gateway/personal-agent.md#requirement-所有接收-agent-按-pa-所代表用户的权限理解协作请求) 由自己的 PA 在该 Agent 实际参与且可接收的同空间会话中以 PA 自身身份转达该请求；Agent 发起提案时必须携带原始请求消息引用并在服务端核验：该消息位于该 Agent 实际参与且按当前协作范围可接收的同空间会话中，且确为该 Agent 的 `owner_id` 本人直接发送（非本人身份代发），或经 IM 核实代表该 `owner_id` 的 PA 自身发言。提案卡片严格固定投递至所有者与该 Agent 的 1 对 1 原生私聊，采用宿主受控卡片结构并实时同步终态，必须经所有者本人在卡片上显式点击确认（或完成外部 OAuth 授权）后才真正写入生效，拒绝或取消不产生任何变更，且授权令牌与密钥永不以明文回显到聊天正文。

#### Scenario: 对话发起提案经主人确认后生效，取消则零变更
- **GIVEN** 所有者在与自己名下全局模式 Agent 的私聊中直接请求，或由所有者的 PA 在该全局模式 Agent 实际参与且可接收的会话中代表所有者请求接入 Gmail、创建自定义外部推送入口，或让 Agent 依据外部产品 SDK 文档编写本地监听脚本后挂载启用
- **WHEN** 服务端核验该原始请求消息归属与会话范围通过后，在所有者与该 Agent 的 1 对 1 原生私聊生成事件源接入确认卡片（本地监听卡清晰展示脚本启动命令、参数与工作目录），所有者点击确认并完成必要授权
- **THEN** 卡片终态同步更新为已确认，事件源立即创建并在「事件源」页签可见；若为自定义推送，访问令牌通过受保护的一次性弹窗向所有者展示而不进入聊天记录；若为本地监听，节点立即拉起对应受管监听进程
- **WHEN** 所有者在确认卡片点击取消或中途放弃 OAuth 授权
- **THEN** 卡片同步标记为已取消，服务端与节点不创建或修改任何事件源

#### Scenario: 非主人成员、他人 PA、跨无关私有会话或缺少有效消息引用的提案被服务端拒绝
- **WHEN** 非所有者的成员、另一位用户的 PA 或未获 IM 代表关系核实的普通 Agent 尝试诱导 Agent 发起事件源提案，或提案引用了目标 Agent 未参与/不可接收的其他私有会话中的 PA 消息，或提案缺少有效的原始请求消息引用
- **THEN** 服务端拒绝创建提案，不向任何人展示伪造的事件源确认卡片

### Requirement: IM 服务端承载 Gmail OAuth 2.0 授权回调并协调目标节点授权

IM 服务端为内置 Gmail 事件源提供 Google OAuth 2.0 授权发起、状态防重放校验与回调流程（服务端未配置 Google OAuth Client 时优雅提示不可用而不影响其他事件源），密封路径由节点持有一次性授权校验材料并直接兑换、封装刷新令牌，兼容旧授权仍由 IM 兑换后封装。两条路径均校验当前归属、授权尝试与来源版本，已失效的回调不得覆盖新授权，IM 持久化存储与客户端响应均不保存或回显明文令牌，并在节点上报授权失效时提供醒目的重新授权入口。

#### Scenario: 完成 Gmail OAuth 授权与失效后重新授权
- **GIVEN** IM 服务端已配置 Google OAuth Client 且目标节点在线
- **WHEN** 所有者在 Web/Desktop 发起 Gmail 事件源授权并同意权限
- **THEN** 回调校验防重放状态通过后，服务端将密文清单下发至目标节点，事件源进入运行状态并仅展示脱敏邮箱地址
- **WHEN** 节点后续上报 Gmail 授权失效
- **THEN** 「事件源」页签清晰展示失效原因与「重新授权 Gmail」入口，重新授权后无需重建事件源即可恢复监听

### Requirement: 助手设置页跨端提供「电脑操作」运行特性与专属 Skill 联动管理

#### Scenario: Web、Desktop 与 iOS 一致管理电脑操作特性及依赖保护
- **WHEN** 用户在 Web、Desktop 或 iOS 客户端新建普通助手（Global / SingleThread）或编辑未启用电脑操作的存量助手
- **THEN** Features 列表中展示默认关闭的「电脑操作」运行特性（`computer_use`）；关闭状态下专属 Skill `nano-computer-use` 不在可选 Skill 列表、离线配置摘要与聊天 SlashPicker 中作为已启用项展示，也不计入 iOS 的已禁用 Skill 计数
- **WHEN** 用户在具备电脑操作能力的节点上新建个人助手（PA）
- **THEN** 该 PA 默认开启「电脑操作」运行特性并联动启用 `computer_use` 工具与 `nano-computer-use` Skill（节点缺少必需工具或 Skill 时保持关闭不阻断创建），用户后续可在设置页随时关闭
- **WHEN** 用户开启「电脑操作」运行特性并保存
- **THEN** 自动联动启用 `computer_use` 工具与 `nano-computer-use` Skill，开启态下尝试在工具列表或 Skill 列表中单独关闭任一必需项时被阻断并明确提示依赖「电脑操作」特性；关闭特性后工具、Skill 与 Web/Desktop 就地配对引导卡同步撤回
- **WHEN** 用户打开升级前已通过工具白名单启用 `computer_use` 的存量助手设置页（且未在 Skill 禁用名单中显式禁用 `nano-computer-use`）
- **THEN** 「电脑操作」特性自动呈现为开启状态、`nano-computer-use` 呈现为已选中，且提示词预览与其他无关配置项编辑保存均不受阻塞
- **WHEN** 目标节点不具备电脑操作必需工具或专属 Skill
- **THEN** Web、Desktop 与 iOS 界面均明确标示该特性当前不可用并禁止新开启（若历史配置已误开则仍允许关闭），阻止保存无效的开启配置

### Requirement: 无 LLM API 的新用户可通过本机已就绪外部 CLI 或本地自定义 ACP v1 引擎完成首次引导并自由切换路径

托管 IM 与自部署 IM 的首次设置引导不再将填写 LLM API 设为唯一前置条件：`POST /im/v1/nodes/:node_id/setup`（`action: "status"` 与 `action: "refresh_cli"`）直接返回节点经零 Token 认证探针与 ACP v1 握手探测核实后的本机外部引擎就绪目录（`main_runtimes`）、权威安全审核状态（`guardrail`）与零 DSH 静态内置 API 服务商目录；首次引导 Step 2 清晰呈现「本机外部引擎（免 API 快速开始）」与「配置 LLM API（内置引擎 + 独立 AI 安全审核）」两种可并存驱动方式（说明先任选一种即可继续，日后随时可补充另一种），无 LLM API 的新用户可直接选用本机就绪的外部 CLI 或在 Step 2 页签内添加并探测本地自定义 ACP v1 引擎跳过 API 配置并完成个人助手创建，在 Step 3 补配轻量 LLM API 开启安全审核后仍锁定保留原选定的外部引擎不隐式切回内置引擎。

#### Scenario: 节点已检测到本机就绪外部 CLI 或自定义 ACP 引擎且无 LLM API 时在首次引导直接选用并创建个人助手
- **GIVEN** 新用户已完成电脑绑定且该电脑尚未配置任何 LLM API 服务商，但本机已安装并登录至少一个受支持的外部 CLI（如 Claude Code、Codex 或 Antigravity），或用户希望接入一个支持 stdio ACP v1 协议的本地自定义 Agent
- **WHEN** 用户在 Web 或 Desktop 进入首次设置的 Step 2 引擎接入步骤，直接选择已就绪引擎或在 Step 2 内点击「添加自定义 ACP 引擎」完成两阶段连接测试、模式选择并保存启用
- **THEN** 页面顶部以紧凑双页签并附简洁并存说明默认聚焦本机外部引擎页签，列出本机内置外部 CLI 与已配置自定义 ACP 引擎（显示名称与 `ACP` 标识）、就绪状态与可选模型；新增自定义 ACP 探测就绪后自动刷新并选中该引擎（若仅通过未登录/超时草稿暂存则保持未就绪、不推进创建）
- **AND** 选择就绪外部引擎无需填写 API Key 即可继续定义个人助手，创建时透传主引擎、模型与推理强度并进入私聊，发出首条消息可获得真实回复；已有就绪本机引擎时不常驻其他内置 CLI 的安装和登录引导

#### Scenario: 首次引导中的自定义 ACP 检测失败可以就地恢复
- **WHEN** 已配置的自定义 ACP 引擎在首次引导中启动超时、握手失败、未登录或命令不可用
- **THEN** 卡片展示具体的脱敏检测原因；用户无需跳过开箱即可编辑已有引擎或重新检测，检测中明确反馈等待状态
- **AND** 未就绪引擎不能用于推进创建；恢复就绪后更新目录并允许继续，保留绑定和已填草稿，编辑不改变引擎标识或清空未修改的秘密环境变量

#### Scenario: 节点同时无 LLM API 与无可用外部 CLI 时展示双路径并列引导并在就绪后无阻塞推进
- **GIVEN** 新用户已完成电脑绑定，该电脑既未配置 LLM API 也未检测到任何已登录的受支持外部 CLI
- **WHEN** 用户查看首次设置引导页 Step 2
- **THEN** 页面在同一视口内清晰并列呈现两条可并存接入路径：配置 LLM API 服务商，或在本机终端安装并登录受支持的外部 CLI（附各 CLI 未安装/未登录原因与「刷新检测」按钮）
- **AND** 用户在终端完成任意受支持外部 CLI 登录后点击「刷新检测」（`action: "refresh_cli"` 或刷新节点能力缓存），页面即时识别为就绪并允许直接进入 Step 3 创建助手，不丢失当前电脑绑定与已填草稿

#### Scenario: 已配置 LLM API 的用户与从 Step 3 补配轻量安全审核 API 的用户均保留所选主引擎
- **GIVEN** 电脑已配置 LLM API 服务商，或用户在首次设置 Step 3 为已选外部引擎点击「配置轻量 LLM API 开启审核（保留当前外部引擎）」
- **WHEN** 原有 API 用户走默认 API 路径，或外部引擎用户在补配子流程中完成轻量 LLM API 验证并保存
- **THEN** 原有 API 路径默认聚焦 API 页签，保持原有内置服务商、四类自定义 API 协议、测试连接、推理能力与创建助手体验
- **AND** 从 Step 3 进入轻量安全审核 API 补配子流程并在验证保存完成后，流程自动返回 Step 3 并锁定保留原选定的外部引擎及模型草稿（不隐式切回内置引擎），安全状态立即刷新为「独立 AI 安全审核已开启」

### Requirement: Agent 创建与编辑支持选择及随时热切换主运行引擎，并按引擎收敛能力项、展示切换风险提示

Web、Desktop 与原生 iOS 的 Agent 创建和编辑页面（覆盖 Global、PA 与存量 SingleThread 编辑）提供「主运行引擎」选择（`内置引擎 (LLM API)`、所属节点支持的本机外部 CLI `Codex` / `Claude Code` / `Antigravity` 以及节点已配置的本地自定义 ACP v1 引擎 `acp:<slug>`），支持随时热切换；选用外部引擎时，按引擎目录显示名称与已探测模型目录呈现模型与推理强度选择、隐藏 DSH 专属配置，并依据节点权威 `guardrail` 状态呈现真实安全审核状态与按协作面分级的知情提示；当节点尝试删除正被任意助手用作 `main_runtime` 的自定义 ACP 引擎时明确拦截并展示受影响助手提示。

#### Scenario: 在 Global、PA 创建与编辑页及已有 SingleThread 编辑页选择主运行引擎及 CLI 专属模型与推理强度
- **GIVEN** 所属节点在线且配置了 LLM API 与/或检测到本机已就绪外部 CLI
- **WHEN** 管理者在 Global、PA 的创建或编辑页面或已有 SingleThread 的编辑页面选择某个 `ready_for_main = true` 的外部 CLI 或自定义 ACP 作为主运行引擎
- **THEN** 模型选择区切换为该外部引擎已发现的可用模型纯列表（首项「跟随引擎默认」）及对应模型支持的推理强度选项，未安装或未登录的外部引擎如实标注原因并禁止提交
- **AND** 当节点同时具备 LLM API 与外部引擎时，同一节点下的不同 Agent 可分别独立使用内置引擎或不同的外部引擎，互不影响

#### Scenario: 选择外部引擎主运行引擎时隐藏 DSH 专属配置并按统一规则展示权限与安全审核状态
- **GIVEN** 管理者在创建或编辑页为某 Agent（普通 Global、PA 或已有 SingleThread）选择了外部引擎主运行引擎
- **WHEN** 表单渲染该 Agent 的能力与高级配置区
- **THEN** 表单自动隐藏不适用于外部引擎的 DSH 专属配置（备用模型链、DSH 工具审批策略、工作区 DSH 插件、DSH Workflow 等），不再要求配置这些字段即可保存；显式通过 API 提交这些非法字段时服务端返回 `422 unsupported_for_main_runtime`
- **AND** 普通 Global / SingleThread 仅在引擎选择器下方展示 1 行静默说明（常规工具遵循该外部引擎自身权限机制，节点已开启独立 AI 安全审核时电脑写操作同步受审，零 API 外部引擎下不展示 PA 隐私警告）；PA 编辑沿用下述基于权威 `guardrail` 状态的个人助手安全提示

#### Scenario: Web、Desktop 与原生 iOS 个人助手的安全审核提示
- **WHEN** 在首次设置、聊天创建弹窗或已有 PA 配置页中创建或编辑个人助手，且所属电脑权威安全审核状态为未开启（零 LLM API）
- **THEN** 本机单人精简态（Solo，无团队成员与外部协作）不展示针对回复同事或转发团队公开助手的隐私风险警告
- **AND** 团队工作区下选为「团队公开」时，默认展开一条醒目的风险告知卡，说明外部引擎本身不含独立 AI 入站防注入与出站防隐私泄露复查、当前为基础规则保护，并提供直达配置轻量 LLM API 且**保留当前外部引擎**的补配入口，不强制切换内置引擎也不硬性阻断创建或保存
- **AND** 团队工作区下选为「私有（仅自己与名下助手）」时，展示轻量知情提醒（说明仅在向名下团队公开或项目级助手转发时无额外 AI 隐私复查）及补配入口
- **WHEN** 所属电脑已具备可用 LLM API（权威安全审核状态为已开启）
- **THEN** 不论 PA 使用内置引擎还是任意外部引擎，均不展示“无隐私保护”警告，代之以清晰的已开启独立 AI 安全审核状态与当前生效审核模型

#### Scenario: 随时热切换主运行引擎前明示开启新上下文，遇活跃 DSH 专属任务时友好阻断
- **GIVEN** 一个已存在的 Agent 当前正在使用内置引擎（`dsh`）或某个外部引擎主运行引擎
- **WHEN** 管理者在编辑页将其主运行引擎切换至另一个已就绪引擎并点击保存
- **THEN** Global 和 PA 在保存区预告额度和可能中断当前处理，点击保存直接验证。仅存量 SingleThread 切换主引擎保留确认弹窗。切换前告知本次切换会保留身份、聊天记录、未读消息、职责、正式记忆、任务图、定时任务、已授权凭据、动态 MCP 与历史工作记录，但新引擎将开启全新对话上下文（仅按会话独立附带近期关键背景交接）
- **AND** 提交时 Global 与个人助手按真实回复验证约定检查候选并保护后台任务，SingleThread 保持原有等待策略。节点确认后展示生效的引擎配置；若从内置 DSH 切出时节点返回存在运行中的 DSH 专属后台子 Agent 或 Workflow，页面保留草稿并清晰提示待结束的活跃任务，不破坏原配置

### Requirement: IM 托管面向全局模式 PA 与普通长期数字员工的多实例外部事件源及归属权限隔离

IM 服务端与 Web/Desktop 客户端在 `global` 工作模式 Agent（包括 PA 与普通全局数字员工）的详情页提供「自动化」下的「事件源」管理入口，支持同一 Agent 绑定多个外部事件源（Gmail、通用外部推送、节点托管本地监听）。权限沿用既有 Agent 归属模型（严格由该 Agent 的 `owner_id` 管理，团队所有者与管理员不自动代管他人 Agent），分离展示期望配置与实时运行状态，节点离线时进入只读保护；对 `single_thread` 模式 Agent 明确拒绝创建事件源且不显示该管理页签。

#### Scenario: 私人 PA 与普通全局数字员工事件源遵循既有 Owner 边界
- **GIVEN** 某用户为自己的私人 PA 或名下全局模式团队数字员工配置了外部事件源
- **WHEN** 非该 Agent 所有者（`owner_id`）的其他团队成员（含所有者与管理员）尝试查询、创建、修改、停用、删除该事件源或查看其近期事件
- **THEN** 服务端明确拒绝该请求，不暴露任何事件源配置、推送地址或事件摘要
- **AND** 所有者本人在 Web/Desktop 自动化中的「事件源」子页中可完整查看状态、近期事件并执行管理操作；无事件源时展示清晰空态与双接入引导

#### Scenario: single_thread 模式 Agent 不支持挂载事件源
- **GIVEN** 某普通数字员工处于 `single_thread` 工作模式
- **WHEN** 查看其详情页或向服务端发起创建事件源请求
- **THEN** 详情页不展示「事件源」页签，服务端明确拒绝创建并返回需全局模式的提示

#### Scenario: 节点离线时保留期望配置只读展示并阻止变更
- **GIVEN** 目标 Agent 所属节点当前离线
- **WHEN** 所有者打开「事件源」页签
- **THEN** 页面顶部展示节点离线提示，保留最近保存的期望配置供只读查看并将运行状态标为可能滞后；新增、对话协助入口、编辑、启停、轮换令牌与删除操作均处于禁用保护

#### Scenario: 事件源授权失效或持续异常时仅实时更新事件源管理视图，不向主人聊天流直插原始系统报错
- **GIVEN** 某已启用事件源（如 Gmail 或节点本地监听）进入 `auth_expired` 或运行异常状态
- **WHEN** IM 服务端收到节点上报的异常状态帧
- **THEN** IM 服务端持久化最新状态与脱敏诊断并实时广播状态变更，使「事件源」页签立即展示异常/授权失效状态与恢复入口
- **AND** IM 服务端不再向所有者私聊直接插入携带原始错误堆栈的系统灰色报错消息，由节点唤醒后的 Agent 自主排查并在需要主人知情或操作时通过常规聊天消息（含可点击事件源设置页链接）自然沟通

#### Scenario: Web 从自动化管理事件源
- 事件源为自动化下全局助手主人专属子页，保留原诊断、恢复、授权回跳、私聊直达和单线程限制。

### Requirement: 新建助手按目标电脑推荐可用主引擎

#### Scenario: 自动选择与拒绝
- **WHEN** 手动新建、首次创建个人助手或主 PA 代建，含重新选择电脑
- **THEN** 默认使用有有效 API 模型的内置引擎，否则使用目标电脑首个主引擎就绪的外部 CLI 或自定义 ACP，无就绪项时不推荐且阻止创建。换电脑重新读取选择，不带入原电脑的模型与推理配置。
- **AND** PA 的 options 以 defaults.main_runtime 表达推荐，无可用项为 null。明确指定或跨团队克隆的主引擎在目标不可用时拒绝，不隐式改选。复用已受理操作不重新选择。

#### Scenario: 内置主模型显示与保存
- **WHEN** 在 Web、桌面或 iOS 新建助手、首次创建个人助手或配置主模型
- **THEN** 内置主引擎只提供电脑实际配置的 API 模型。仅一个时直接显示它，多个时提供具体选择。预选目录中有效的电脑首选模型，否则预选第一项。外部 CLI 与 ACP 保留跟随引擎默认。
- **AND** 内置引擎新建时保存具体模型，PA 代建的 defaults.default_model 也返回具体模型。之后电脑调整默认模型不改变已保存的主模型。

#### Scenario: 公开签名与简述独立
- **WHEN** 普通助手经界面、PA 或跨团队复制新建，含提供私人简述
- **THEN** 适用本页的非个人助手签名规则，有简述也按普通全局助手默认自动生成规则处理。只有明确手写签名才发布对应输入，清空后停止自动更新。

### Requirement: 非个人助手签名与原可见范围一致

#### Scenario: 设置与查看
- 主人在 Web 或桌面设置单行手写签名（最多 80 个字符），含主动清空，后续自动更新停止，切换主引擎也保留该选择。单线程仅手动，个人助手不显示。旧介绍未经主动选择不公开。仅可见该助手的人可在列表、资料、私聊顶部与聊天头像详情看签名，空值不占位。

#### Scenario: 主模型生成
- 普通全局助手创建、改名或角色内容实际变化时，自动模式由节点在后台调用当前主引擎生成。内置、Codex、Claude Code（含仅订阅）、Antigravity、自定义 ACP 都可使用，无需额外模型或配置。未写 ROLE 时留空，显式选择 AI 并保存可恢复自动更新。失败静默保留旧值，过期结果不覆盖新选择。旧介绍仅主人可见，可主动用作签名或开启自动生成。
- 名字与已保存 ROLE 只作数据。独立临时请求不复用聊天、记忆、工作区文件，不注入产品工具，无聊天留痕。原生支持时禁用工具，拒绝实际工具与权限请求。自动结果为单行、不超过 30 个字符，拒绝明显密钥，允许英文、专名、项目和业务术语。

### Requirement: Web 助手详情按用户目标组织
#### Scenario: 主人日常使用与管理
- 替代原分组。概览显示身份、可确认的全局工作状态、当前计划与相关工作入口。工作含既有工作与关联会话，单线程只提供会话。能力包含功能、技能工具、使用统计及可用插件。自动化管理定时任务与定期检查，全局助手可打开事件源。设置独立进入，包含资料、角色、模型、权限、设备与外部连接。设置、能力管理与自动化分别就地编辑，保留旧链接和工作权限边界。

#### Scenario: 按需理解工作、技能与接入方式
- **WHEN** 用户查看助手的日常工作与配置
- **THEN** 主人概览不展示大封面，非个人助手保存的非空签名在页头最多两行，可按需展开；概览仅从可确认的工作状态展示活动，工作动态并排展示可用的工作记录、派工关系和原生轨迹，单击切换。技能和工具使用一致的计数、管理入口与独立开关，可搜索并筛选已启用项，技能还可按来源查看。连接与插件保留真实范围与管理动作。角色无法读取时不宣称为空。

#### Scenario: 助手详情减少重复操作与提示
- **WHEN** 查看助手设置、能力管理或自动化
- **THEN** 无修改不常驻保存操作栏，修改、提交或等待确认时保留操作及必要状态，错误和保存结果可见。普通设置不再展示固定全局模式说明。
- **AND** 连接受限时集中说明只读影响，保留独立的错误、缓存与请求状态。自动化的定时计划可在已开启且已确认无计划时通过聊天安排。事件触发只展示一组添加和求助入口。

#### Scenario: 离开当前助手编辑页
- **WHEN** 普通助手或 PA 的主人在设置、能力管理或自动化有未保存的修改，尝试切换主次页签、打开聊天、切换或新建助手、返回列表、切换应用内模块或浏览器前进后退
- **THEN** 留在原页，标明哪一页有未保存的修改。继续编辑或取消不丢失内容且不执行目标动作，放弃修改并离开才去原目标，不提交；不能从别页提交之前的草稿
- **AND** 同页锚点、展开操作、未修改、修改后还原、明确保存成功或主动放弃后不弹框。保存与敏感变更原确认流程仍在本页，保存失败保留修改，不自动跳转；已受理待确认要明确离开不会撤回请求。刷新或关闭沿用浏览器原生保护能力。
- **AND** 只提交当前页及其必要联动。编辑后即使离线转只读仍保护；保存待确认允许明确离开并提示不撤回。聊天仅在同意离开后发起；工作记录原消息、执行定位和事件授权深链保留。

### Requirement: Web 普通助手创建与详情保持连续
创建页使用详情同一套助手形象和资料表达，未保存的名字、形象直接反馈。优先呈现身份、初始职责和协作范围。ID 在名字下方低强调展示，自动跟随名字生成，创建前可手改。保留既有权限和运行配置。

#### Scenario: 从创建草稿到新助手
- **WHEN** 用户起名选形象并填写角色
- **THEN** 无需逐项配置技能和工具即可按原默认创建，仍能在创建前检查节点、模型、工作目录和协作范围，成功后沿用原聊天或详情入口
- **AND** 可展开调整能力、技能、工具，收起不清空修改；原有草稿保护和错误反馈仍然有效

#### Scenario: 默认联动，手改后保留
- **WHEN** 起名“小麦”或“Code Reviewer”
- **THEN** 自动建议 xiaomai 或 code-reviewer，改名后更新，工作目录预览与创建载荷使用同一 ID。用户可以直接编辑；手改包括清空后不再联动。只有聚焦不算手改。
- **AND** 本地已知重名可建议递增数字后缀；真实冲突不自动再次创建。无法生成时允许手填。既有待确认请求不得改变。

### Requirement: 管理者可独立测试模型及重启 Global 与个人助手

#### Scenario: 测试与重启分开
- **WHEN** 管理者在 Web、Desktop 或 iOS 的当前配置行选择「测试模型」
- **THEN** 告知少量额度开销，允许取消。用已保存配置独立试答并反馈结果，不保存草稿、切换或中断工作，不提供风险强行通过。
- **WHEN** 从助手详情的「管理」选择「重启助手」
- **THEN** 说明当前处理会中断、将尝试继续未完成的工作及保留聊天、记忆和文件。确认后不先试答，不提交草稿，区分已重启、已发起续做、拒绝和结果未知，不承诺模型健康。管理菜单保留停用确认，停用后直接启用。非管理者不可操作，离线、正在更新或无法安全中断时不得报成功。

### Requirement: 创建和变更主引擎前由所属电脑验证真实回复

#### Scenario: Global 或个人助手创建、替换引擎、模型或 API 连接信息
- **WHEN** 用户提交候选配置
- **THEN** 事前说明对象和可能的少量额度开销。验证可取消，不重复提交。同次同候选已通过的真实试答必须复用，未试答的模型不能复用。验证通过后进入应用，节点确认后才提示生效。浏览和非执行配置变更不触发验证。

#### Scenario: 取消、超时或失败
- **WHEN** 验证未通过
- **THEN** 保留草稿和原运行，过期结果不能应用。说明可确认的原因和后续操作。仅验证超时或无法标准验证时可在提示风险后显式选择仍然切换。应用被拒绝或结果待确认时据实区分。

#### Scenario: 编辑 API 连接草稿
- **WHEN** Web、Desktop 或 iOS 用户更新地址或密钥
- **THEN** 同一提交自动衔接验证和确认，验证中取消或离开不保存，只有原操作能确认。明确提示可能使用少量额度和应用结果，风险例外保存不得显示为已验证。

#### Scenario: 已明确的应用拒绝与重启失败
- **WHEN** 已知助手被停用、引擎未就绪、命中删除围栏、工作区路径不可用、能力依赖/占用冲突、连接验证或重置失败
- **THEN** 底栏及能力卡片按主动作展示已确认的人话原因与可执行下一步（命中删除围栏时提供直达删除状态入口，并支持跨设置子页切换聚焦），原始错误码与异常文本收纳在默认收起的可展开诊断信息中，不将未映射业务码退化为笼统的「请检查电脑连接和模型设置」
- **AND** 停留在目标 Agent 任意设置子页时不重复弹出右上角失败浮层；离开设置页后，后台结算浮层按 `main_runtime > model > feature > tool > skill > profile` 主动作优先级展示人话结论，不把切换外部引擎附带关闭的 `plugin_management` 当作主语

### Requirement: Global 与 PA 的执行架构
#### Scenario: 选择与了解架构
- **WHEN** 主人在 Web、桌面或 iOS 创建、编辑 Global 或 PA
- **THEN** 主引擎旁独立选择 Native / Super。新建默认 Native，原有助手默认 Super，SingleThread 不展示。圆形问号以同一组任务对比谁负责工作和可选子 Agent，宽屏并排、窄屏纵排，关闭不改草稿。
#### Scenario: 切换预告与恢复
- **WHEN** 主人切换已保存的架构
- **THEN** 保存前预告开启新上下文和历史保留。忙碌时说明如何结束工作或收回话题，明确拒绝时保留草稿可重试，结果未定时显示待确认并恢复原操作。

### Requirement: 电脑操作权限引导与故障恢复
#### Scenario: 区分网页可用与实际缺失的 Mac 权限，以及 Windows 免权限就绪态
- **WHEN** 助手开启「电脑操作」且运行在在线 macOS 或 Windows 节点上，客户端展示其能力页
- **THEN** macOS 节点权限齐备（`ready`）时保持安静不弹警告卡；缺少权限（`needs_permissions`）时区分说明当前可操作网页以及操作 Mac 应用实际缺少的权限项，明确指示在系统设置中勾选「Cua Driver」；在运行该助手的本机 Mac Desktop 提供一键「打开系统设置」且切回窗口自动复检（不依赖手动「重新检测」），在 iPhone 或其他设备上明确指明目标电脑名并在回前台时自动刷新。
- **AND** Windows 节点无系统隐私权限项，`ready` 时保持安静不弹卡，`starting` 时提示组件正在准备中；Linux 等不支持桌面控制的节点不展示桌面权限或恢复卡片。
#### Scenario: 双平台组件未启动时提供一键重试恢复
- **WHEN** macOS 或 Windows 节点的 `desktop_permissions.state` 为 `start_failed` 或 `not_installed`
- **THEN** 卡片与生效提示均不引导用户手工安装或寻找 `CuaDriver`，而是提供「重试」按钮调用 `POST /im/v1/nodes/:node_id/desktop-control/ensure` 触发节点修复并刷新能力状态（Windows 不展示 macOS 系统权限项或「打开系统设置」入口）。

### Requirement: 主 PA 可受托直接暂停一条已有监听

#### Scenario: 明确暂停与调整事件源分开
- **WHEN** 主人直接要求自己的主 PA 只暂停一条已确定、本人有权管理的事件源
- **THEN** 校验主人原话、目标、版本及工具授权后，仅停用该监听并报告实际状态和漏收影响，不要求再次点卡。离线时区分已保存与节点已停。
- **AND** 该动作不改写配置或脚本、不删除或重新启用来源，不接受外部事件授权。对话提案仍须本人确认，不得把接入、变更或授权伪装成暂停。

#### Scenario: 需要本人在设置中登录或取令牌
- **WHEN** 接入或重新授权渠道、登录 Gmail 或轮换 webhook 令牌需要本人完成
- **THEN** PA 在私聊直接提供对应设置入口和影响，不要求为打开设置先批准。卡片可以取消或过期，登录和取令牌仍在本人入口完成。仅按原对象的实际结果报告完成。


### Requirement: 节点与助手设置统一配置全引擎权限模式并严格隔离主人隐私

IM 中心服务、Web 与 Desktop 节点/助手设置页统一承载两级权限模式：
1. 节点设置页各引擎行（内置 `dsh`、Codex、Claude Code、Antigravity 与自定义 ACP）统一提供行内默认权限模式选择器，热更新 `PATCH /im/v1/nodes/:node_id/runtime-settings` 的 `runtime_default_modes` 并推送 `node.capabilities.updated`。
2. 助手创建页与设置页在模型区域下方统一展示 `RuntimeModePicker`（默认跟随所属电脑设置，可选该引擎全部合法模式；DSH 仅展示 `手动确认` / `智能守护（推荐）` / `本地全自动`，隐藏 `auto-cc` 与 `auto-dsh`；外部引擎展示原生模式名与风险级别）；切往高权限档位（`elevated`）前弹出确认弹窗（团队/项目共享助手附带共享范围提醒），降级零弹窗。
3. 跨主引擎切换时自动重置 `runtime_mode = null`；继续拒绝通过已停用的 `approval_mode` 字段写入 `cc` 或改写旧策略（返回 `422 approval_mode_locked`）；非法或节点不支持的 `runtime_mode` 返回 `422` 与 `supported_modes`。
4. 助手摘要（`GET /im/v1/agents`）、配置详情与 `agent.config.updated` 实时事件携带 `runtime_mode`、`effective_runtime_mode`、`effective_runtime_mode_label`、`effective_runtime_mode_risk` 与 `mode_apply_timing`；所有权限模式字段仅对助手主人返回，不暴露给非主人成员。

#### Scenario: 升级至高权限档位触发确认，降级零摩擦
- **GIVEN** 主人在助手设置页编辑一个 `collaboration_scope = 'team'` 的内置助手（当前 `smart`）
- **WHEN** 主人选择 `本地全自动（full-auto）`
- **THEN** 界面弹出高权限确认弹窗并显式提醒该助手对团队共享及产品安全红线保持独立；确认后才写入；随后从 `full-auto` 降回 `smart` 或 `ask` 无需弹窗确认
