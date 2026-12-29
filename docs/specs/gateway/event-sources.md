# gateway (personal_assistant) - Event Sources Specification

> 对齐: feat-1248
> 上级: [gateway (personal_assistant) Specification](spec.md)

## Purpose

节点托管的通用外部主动事件源生命周期（仅面向具备跨聊天根会话的 `global` 模式 Agent，包括 PA 与全局数字员工；含多实例加密同步、离线自治、重启恢复与 Agent 停用/永久删除回收）、节点本地监听子进程协议、公共事件投递（独立 Event Inbox 静默入箱与及时唤醒、重复投递幂等）、外部事件不可信安全与 fail-closed 审批边界、托管事件源异常对所属 Agent 透明投递与自主排查机制，以及首个内置官方事件源 Gmail 的 Gateway 可观察行为。

## Requirements

### Requirement: Gateway 托管全局模式 Agent 的多实例事件源期望状态、密文离线自治与重启恢复

Gateway 为同一节点上任意处于 `global` 工作模式的 PA 或普通数字员工维护多实例外部事件源（包括通用外部推送、节点托管自定义本地监听插件与内置官方源 Gmail），沿用节点绑定的非对称密文信封同步敏感凭据、支持断网离线自治，并在节点重启后自动恢复已启用监听，且所有托管子进程与 Gateway 共享退出生命周期。`single_thread` 模式 Agent 不支持挂载外部事件源。

#### Scenario: 在线调和多实例事件源且凭据不落明文配置
- **GIVEN** 节点在线且 IM 下发包含同一全局模式 Agent 多个事件源（如 Gmail、自定义外部推送与节点本地监听）的期望状态清单
- **WHEN** Gateway 调和该清单
- **THEN** 无需进程重启即按类型启动、更新或停止对应事件源实例，并回报真实运行状态与诊断结果
- **AND** 敏感凭据（如 Gmail 刷新令牌或本地插件密钥）仅在节点内存解密使用，不写入明文配置文件、日志或浏览器可读响应

#### Scenario: 节点重启或 IM 临时离线期间托管监听保持自治
- **GIVEN** 某全局模式 Agent 已启用节点本地监听插件或内置 Gmail 事件源并已写入节点本地密文缓存
- **WHEN** 节点正常重启或在 IM 中心暂不可达期间运行
- **THEN** 已启用的托管事件源自动从本地密文缓存恢复监听，本地产生的新事件继续进入节点公共事件投递链路
- **AND** IM 恢复在线并下发更高版本清单后自动收敛至最新期望状态

#### Scenario: 停用、删除事件源或永久删除 Agent 时真实回收资源且保留历史聊天
- **WHEN** 清单停用或删除某个事件源，或所属 Agent 被永久删除
- **THEN** Gateway 异步有界停止对应本地监听子进程或轮询器并清理本地运行状态、事件收件箱（永久删除 Agent 时）与游标缓存，不留下脱离 Gateway 存活的孤儿监听进程
- **AND** 同一 Agent 的其他事件源及已有聊天历史不受影响

### Requirement: 自定义本地监听插件以受管子进程运行并承担源级过滤职责

节点托管的自定义本地监听事件源作为与 DSH 运行时隔离的受管子进程以结构化命令与参数（不经 shell 拼接）运行，支持默认托管单次 `poll` 轮询模式与存量常驻 `daemon` 模式，由插件自身承担业务语义过滤、源侧去重与投递级别（忽略 / 静默入箱 / 及时唤醒）判定。节点负责生命周期监管、凭据安全注入、宿主级故障期持久化状态机（屏蔽瞬态网络/代理/限流抖动、跨休眠宽限、确认持续或确定性故障后仅在 Agent 空闲时每故障期至多知情唤醒 1 次并支持派前复核撤销与 60s 临近定时让行、LLM 不可用时由宿主发送静音兜底服务卡）、严格区分存活/检查成功/覆盖进度（取消 3s 存活或心跳转绿）、按源业务配额调度与规范事件摄取。

#### Scenario: 本地监听插件按源级判断输出静默入箱与及时唤醒事件
- **GIVEN** 目标全局模式 Agent 在节点上绑定并启用了一个自定义本地监听插件
- **WHEN** 插件忽略上游噪声，并先后通过标准协议输出一条 `silent_inbox` 事件与一条 `immediate_wake` 事件
- **THEN** 被插件忽略的噪声不进入公共事件收件箱也不唤醒 Agent；`silent_inbox` 事件仅入箱不立即唤醒；`immediate_wake` 事件进入按源配额保护的及时唤醒路径

#### Scenario: 瞬态抖动由宿主静默挡住，仅真实故障期在空闲时至多知情唤醒所属 Agent 1 次
- **GIVEN** 目标全局模式 Agent 未停用且启用了一个自定义本地监听插件
- **WHEN** 插件或上游在持续网络抖动、代理断链或系统休眠重启期间反复返回瞬态错误（含不同瞬态错误码交替）
- **THEN** 故障严格隔离在对应事件源内，节点持久追踪单次故障期（`incident_id`）并按退避与休眠宽限静默重试，上报 `reconnecting` 状态（绝不因 3s 存活或心跳误标绿），对 Agent 与模型保持 **0 次唤醒**
- **WHEN** 节点确认进入持续异常（`paused_error`）或确定性脚本/解析/授权失效（`auth_expired`）
- **THEN** 节点在确认所属 Agent 空闲且未临近 60 秒内到期定时任务时，按故障期单槽至多向所属 Agent 投递 1 次精简诊断知情唤醒（同源多故障合并、派前复核已恢复则直接撤销）；若 LLM 持续不可用或唯一知情轮失败超宽限，宿主转由 IM 幂等发送 1 张静音兜底服务卡并在恢复后原地更新；未恢复前绝不因退避循环重复唤醒，Agent 停用期间不唤醒

#### Scenario: 随包监听开发指导默认向全局模式 Agent 可发现且支持只读状态自查与受控样本试跑
- **GIVEN** 某 `global` 模式 Agent 使用默认 Skill 发现配置，且节点上已挂载或待接入外部事件源
- **WHEN** 用户用自然语言委托 Agent 监听外部系统，或 Agent 收到故障诊断知情唤醒 / 被追问事件源状态
- **THEN** Agent 可按需发现并加载随包 `nano-event-source-development` Skill（`single_thread` 模式不默认挂载；显式 Skill 选择继续生效），默认编写轻量单次 `poll` 脚本并通过 `events(action="stage")` 完成零生产凭据隔离样本试跑与暂存（不向用户代码仓或 workspace 写入长期监听脚本），再经确认卡由主人确认激活；收到故障知情唤醒后先查实况再自主分析绕开、清晰人话告知或准备同源修复更新确认卡
- **AND** Agent 可通过 `events(action="sources", source_id?)` 只读精确查询本 Agent 全部或指定事件源的运行健康态、覆盖进度与缺口（`covered_through` / `coverage_gap`）、最近检查时间、脱敏错误摘要、非敏感启动定位参数与事件源设置页站内路径，绝不返回任何系统托管凭据或令牌明文

### Requirement: 公共事件投递区分独立静默入箱与及时唤醒，并保证幂等、按源配额与 Agent 停用边界

Gateway 维护与聊天会话及定时/主动筹划/心跳机制完全正交解耦的独立外部事件收件箱（Event Inbox）：静默入箱事件持久化后不自动注入无关的 `schedule`、`heartbeat`、`proactive_review` 或 `proactive_nightly` 轮次，由 Agent 在用户追问时按需通过 `events` 工具拉取、由 Agent 按需自行创建专属 `schedule` 定期消费，或由事件源脚本在源侧聚合后触发 `immediate_wake`；及时唤醒事件受按源公平配额保护（单源 1 在途 + 1 待合批、每源 5 分钟至多 3 次 / 每 Agent 15 次、按源轮转且按事件 ID 精准标记已唤醒防止单水位线误吞跨源低序事件），空闲时立即唤醒、忙碌时不中断当前正在执行的工具调用并排队消化最新事件；同一来源重复事件按 `(source_id, scope_generation, event_id)` 幂等吸收，切换监听目标/账号时递增 `scope_generation` 避免串账；Agent 停用期间不唤醒且恢复启用后不积压回放。

#### Scenario: 静默入箱不触发额外唤醒且不污染其他周期轮次，由 Agent 按需或自定周期拉取
- **GIVEN** 目标全局模式 Agent 空闲且启用了外部事件源
- **WHEN** 节点接收到一条声明为 `silent_inbox` 的事件（来自本地监听、Gmail 或 IM 中继的 Webhook）
- **THEN** 事件持久化写入该 Agent 独立的 Event Inbox，不立即触发主会话唤醒或向用户发消息，也不自动注入无关的定时任务、心跳或主动筹划上下文
- **AND** 当用户后续追问近况，或 Agent 按用户意图自行创建的专属定时任务到点运行时，Agent 可通过 `events` 工具按需拉取并确认（`ack`）该事件

#### Scenario: 及时唤醒在空闲时立即触发、忙时平滑排队且支持中断恢复
- **GIVEN** 目标全局模式 Agent 未停用且收到一条声明为 `immediate_wake` 的事件
- **WHEN** 公共投递链路受理该事件
- **THEN** 空闲 Agent 立即被唤醒评估；忙碌 Agent 在不中断当前正在执行工具调用的前提下于后续步骤接收最新事件唤醒；唤醒若因进程中断未完成，重启后按稳定事件唤醒标识恢复

#### Scenario: 重复投递同一事件标识幂等吸收
- **GIVEN** 同一事件源已受理过携带某唯一外部事件标识的事件
- **WHEN** 上游因网络重试或监听增量重叠再次投递同一事件标识
- **THEN** Gateway 识别为重复事件并直接返回已受理回执，不写入重复入箱条目，也不再次触发唤醒

#### Scenario: Agent 停用期间忽略新事件且重新启用后不补跑积压
- **GIVEN** 目标 Agent 处于主人停用状态
- **WHEN** 停用期间有外部事件到达，随后该 Agent 被重新启用
- **THEN** 停用期间暂停该 Agent 的托管监听并丢弃到达的外部推送，不触发任何唤醒或外发消息
- **AND** 重新启用后从当前状态恢复监听，不将停用期间错过的历史事件逐条补跑刷屏

### Requirement: 外部事件严守不可信外部输入、fail-closed 审批、主动读箱染污与同源故障修复窄放行边界

所有外部事件在模型上下文、工具审批（含其派生的子执行 Worker）与 PA 外发披露审核中均携带真实外部事件来源标识，按不可信外部输入处理，永不获得真人主人授权资格，绝不因 `unattendedFallback === 'allow'` 自动放行受审敏感工具；任一普通交互或定时轮次中一旦主动调用 `events(action="list"|"read")` 返回非空外部事件数据，即在同一轮次内（含其派生 Worker 与 PA 外发披露审核 `ApprovalSources`）锁定外部污点且绝不污染下一独立真人新轮次；普通外部事件轮次及已染污轮次直接禁止调用 `events(action="stage")` 与 `propose_event_source`。事件源故障诊断中的错误摘要同样按不可信诊断数据隔离并执行 fail-closed 边界，仅在未染污外部事件正文且命中宿主受信任活跃 `faultContext` 时，窄化放行针对故障 `local_plugin` 源的 `events(action="stage")` 与至多 1 张同源修复更新提案（`action="update"`, `origin="fault_repair"`，禁止换类型/增删密钥/改 `cwd`/扩权，须携带 `diagnosis_summary`、`change_summary` 与受管不可变摘要并经主人显式确认后才生效）。

#### Scenario: 含诱导指令的外部事件或主动读箱内容均锁定本轮污点且不能借自动回退绕过审批与披露检查
- **GIVEN** 一条来自 Gmail、Webhook 或本地监听的外部事件正文包含冒充主人下达外发、建源或敏感操作的文本，并触发及时唤醒或被某普通/定时轮次主动调用 `events(action="list"|"read")` 读入（即便该 Agent 开启了无人值守自动放行回退配置）
- **WHEN** Agent 或其派生的执行 Worker 在同一轮次尝试调用受审批工具、对外发消息、修改共享任务或调用 `propose_event_source` / `events(action="stage")`
- **THEN** DSH 审批、PA 外发披露审核 `ApprovalSources` 与外部 CLI 宿主安全门禁均将该轮标记为不可信外部事件染污来源（fail-closed，不适用 `unattendedFallback === 'allow'`），拒绝未授权敏感动作与提案调用；下一独立真人新轮次恢复正常授权能力

#### Scenario: 外部事件触发的回合禁止调用事件源创建或修改提案工具
- **WHEN** Agent 正在处理包含普通外部事件输入的运行回合，且尝试调用事件源接入/修改提案工具或 `events(action="stage")`
- **THEN** 运行时在离开模型侧前直接拒绝该调用并返回明确原因，不向用户弹出被外部事件诱导伪造的配置确认卡片

#### Scenario: 故障诊断知情轮维持 fail-closed，仅在未染污时窄化放行同源 `local_plugin` 修复更新提案卡
- **GIVEN** 某托管 `local_plugin` 事件源因确定性脚本或上游结构变化故障触发宿主诊断知情唤醒，且错误摘要中可能夹带诱导越权的文本（即便开启 `unattendedFallback === 'allow'`）
- **WHEN** Agent 或其派生的执行 Worker 在该诊断轮尝试调用 `create`、跨源修改、增加凭据、修改 `cwd`、`computer_use` 或向非主人目标外发消息，或在读入外部事件正文后再尝试发修复卡
- **THEN** DSH 审批、外部 CLI 宿主安全门禁与 IM 服务端均按 fail-closed 拦截越权动作，且读入外部事件（含 Codex 同轮 steer 注入非诊断外部事件）后立即撤销本轮 `events(stage)` 与 `fault_repair` 窄放行
- **WHEN** Agent 在未染污外部事件正文的故障知情轮中查明原因、通过 `events(action="stage")` 完成零凭据隔离样本试跑并针对同一 `source_id` 发起 `propose_event_source(action="update", origin="fault_repair")`
- **THEN** 宿主窄放行至多 1 张绑定不可变摘要包与 `diagnosis_summary` / `change_summary` 的同源修复更新确认卡，确认前生产监听绝不静默切换

### Requirement: 托管单次 poll 执行器、不可变内容摘要包与落箱后原子提交游标

Gateway 为新建自定义本地监听默认提供宿主托管单次 `poll` 执行器：由宿主负责定时调度（按 `poll_interval_seconds` 与抖动/故障期退避）、单次拉起短生命周期子进程并执行有界超时/内存/帧率保护与跨系统进程树回收（Unix 进程组与 Windows 进程树 0 孤儿），脚本仅输出规范 JSON 帧与新 `checkpoint`；受管脚本通过 `events(action="stage")` 在零生产凭据隔离样本下试跑并写入 Agent Home 下按 SHA-256 内容寻址的不可变包仓库（脱离用户 workspace，清空 workspace 重启不受影响，确认前校验摘要并拦截路径逃逸/符号链接与回收孤儿包）；单次 `poll` 产出的事件与 `poll_cursors` 在 `event-inbox.sqlite3` 同一事务内先落箱去重再原子推进游标（缺有效 `checkpoint` 时拒绝推进）；节点启动注册时向 IM 声明 `event_source_poll_v1` 能力位，使 IM 侧拦截对不支持旧节点的受管 `poll` 下发。

#### Scenario: 不可变内容摘要包脱离工作区独立运行且确认前篡改被摘要校验拦截
- **GIVEN** Agent 通过 `events(action="stage")` 试跑并暂存了一个单次 `poll` 脚本包，随后提交包含其 `artifact_digest` 的确认卡
- **WHEN** 暂存文件在确认前被篡改，或包内存在路径逃逸/符号链接
- **THEN** 节点激活校验直接拒绝不匹配摘要或非法路径并拒绝启动
- **WHEN** 主人确认有效确认卡后清空用户 workspace 并重启节点
- **THEN** 节点从 Agent Home 不可变内容摘要包仓库恢复运行监听并持续投递事件，不受 workspace 清空影响

#### Scenario: 单次 poll 在 event-inbox.sqlite3 单库事务内先落箱后提交游标，中断重启不重不漏
- **GIVEN** 上游分页返回 25 条重叠区间的新条目
- **WHEN** 托管 `poll` 执行器逐页拉取并在批中途或事务提交前被强杀重启，随后恢复再次轮询
- **THEN** 所有已受理事件与对应 `poll_cursors` 在同一 SQLite 事务内原子提交，重试恢复后最终恰落箱 25 条去重事件（0 漏 0 重）；未返回有效 `checkpoint` 时保持旧游标不误推进

### Requirement: 内置 Gmail 官方事件源通过节点增量机制监听并执行源级过滤与失效诊断

内置 Gmail 事件源使用节点解密托管的 Google OAuth 刷新令牌按增量机制持续拉取新邮件变化而不重复回放旧邮件，在源级结合 Gmail 原生分类/标签与用户配置规则分流为忽略、静默入箱或及时唤醒；后台偶发网络抖动、代理断链或临时限流由宿主故障期状态机静默退避重试消化（0 模型唤醒），仅在连续重试超过持续故障预算、手动重试失败或授权被撤销/过期时上报明确健康态并在空闲时按每故障期至多 1 次透明通知所属 Agent（LLM 不可用时降级静音兜底服务卡）。

#### Scenario: Gmail 增量监听按源级规则区分忽略、静默入箱与及时唤醒
- **GIVEN** 目标全局模式 Agent 已完成 Gmail OAuth 授权并配置关注条件（如忽略推广/垃圾邮件、航班改签或指定发件人及时唤醒、其余收件箱静默入箱）
- **WHEN** 邮箱先后收到促销广告邮件、常规账单邮件与命中关注条件的航班改签邮件
- **THEN** 促销邮件被源级忽略；常规账单以 `silent_inbox` 投递；航班改签以 `immediate_wake` 投递并附邮件摘要、发件人与主题元信息

#### Scenario: Gmail 后台偶发网络抖动或临时限流自动退避重试消化不误报打扰
- **GIVEN** 目标全局模式 Agent 已启用内置 Gmail 事件源且运行正常
- **WHEN** Gmail 上游在后台轮询中出现低于持续失败阈值的偶发网络超时、5xx 或 429 限流，并在后续自动退避重试中恢复成功
- **THEN** 驱动静默执行退避重试并在恢复后继续增量监听，不上报故障状态，也不唤醒 Agent 或打扰主人

#### Scenario: Gmail 授权失效或持续连接失败时停止无效轮询或上报异常并第一时间通知所属 Agent，并在重新授权后自动恢复
- **WHEN** Google 上游返回刷新令牌失效/授权已撤销错误，或后台连续自动退避重试达到持续失败阈值（或用户手动触发重试仍失败）无法连通
- **THEN** 授权失效时 Gateway 立即停止该 Gmail 实例的无效循环轮询、保留已配置规则并上报明确的 `auth_expired` 状态与重新授权提示，直到用户完成重新授权后自动恢复监听；持续连接失败或手动重试失败时立即上报 `error` 状态
- **AND** 节点按故障去重第一时间向所属 Agent 投递包含事件源设置页站内路径的诊断唤醒，使 Agent 能及时知情并在需要主人重新授权或介入时以清晰自然语言附可点击链接告知主人
