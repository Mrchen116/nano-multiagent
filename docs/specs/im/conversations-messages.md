# IM - Conversations and Messages Specification

> 对齐: feat-1270
> 上级: [IM Specification](spec.md)

## Purpose

会话、消息、外部 channel 影子会话、消息顺序、群会话和 fork 的 IM 契约。

## Requirements

### Requirement: 损坏的互动卡片只影响所属消息的互动内容

#### Scenario: 历史记录中混有无法读取的互动卡片
- **WHEN** 用户读取历史页、定位上下文、话题或消息详情，其中一条消息的互动卡片不符合现行协议或存储结构损坏
- **THEN** IM MUST 保留消息 ID、正文、顺序与分页游标，正文为空时提供不可交互的可读提示。其余正常消息和卡片照常返回。
- **AND** 不返回损坏卡片、私有草稿或动作注册表，损坏的互动提交快照按缺失处理。展示提示不改变原始发布的同键重试结果。

### Requirement: 会话列表预览互动卡片与群消息发送者

最新消息包含互动卡片且无正文或附件文件名可供预览时，IM MUST 返回卡片类型及其初始视图的首个非空 `Title`（如有）。Web 和 iOS 会话列表显示本地化的「互动卡片」，有标题时附上该标题。已保存的卡片也适用。关键词搜索片段仍取自命中的内容。

群聊的真人或 Agent 消息有预览内容时，Web 和 iOS MUST 用「发送者: 内容」显示正文、附件或互动卡片的列表预览。发送者使用该消息的公开显示名，保留外部渠道和代发消息的身份。

### Requirement: 私聊名称按实际查看者投影

未手动改名的站内私聊 SHALL 在参与者视角显示对方的当前公开名称，在观察者视角显示双方名称，以「 ↔ 」连接。自定义群名、历史既有群名和外部渠道提供的会话名保持原值；新建未命名站内群聊遵循 [站内未命名群聊按全体成员动态命名，手动命名后永久锁定](#requirement-站内未命名群聊按全体成员动态命名手动命名后永久锁定) 规则动态投影。名称只用于展示，不改写存储标题、会话 ID、成员、权限或路由。

#### Scenario: 用户与 PA 或普通 Agent 查看同一私聊
- **WHEN** 用户、PA 或普通 Agent 查询同一个私聊
- **THEN** 用户看到对方 Agent 名，Agent 看到对方用户名；Agent 与 Agent 私聊同样显示对方名字。
- **AND** 会话列表、详情、同步、搜索、Agent 的 list/describe/info/read/search 及 Inbox 使用同一命名规则，自定义标题下仍保留结构化参与者与发送者身份。

#### Scenario: PA 通过主人权限观察其他私聊
- **WHEN** PA 读取主人可访问、但 PA 自身不是参与者的私聊
- **THEN** 名称列出实际双方，不把主人的查看视角当作 PA 的视角；PA 自己参与的私聊仍显示对方名称。读取资格与原有观察关系不变。
- **AND** 已缓存的 Inbox 来源名在下一次来源查询或读取时刷新；已交付历史上下文不追溯重写。

### Requirement: Agent 新托管图片按会话保护且稳定可回看

IM MUST 将新托管 Agent 图片作为对应会话的受保护资源。访问遵循会话可见范围；历史回看不依赖 Agent 原文件或节点在线。普通新旧上传附件的承接以本文件“IM 托管聊天附件按会话成员关系读取”为准。

#### Scenario: 已交付图片持久回看
- **GIVEN** 会话已有新托管的 Agent 图片
- **WHEN** 原文件删除或覆盖、Gateway 重启或离线，用户刷新或重新登录
- **THEN** 有权用户仍看到交付时的同一图片。

#### Scenario: 地址不授予访问权限
- **WHEN** 未登录或无会话读取资格的用户请求新托管图片
- **THEN** 分别返回 401 或 404，不返回图片；有权用户正常读取。

#### Scenario: 会话 fork 保留图片
- **WHEN** 用户 fork 含图片的消息历史并随后删除原会话
- **THEN** fork 中仍可查看已复制消息的图片，且访问遵循目标会话权限。

### Requirement: Intelligent UI 可预览同一消息的受保护图片附件

#### Scenario: 卡片按布局展示已交付图片
- **WHEN** Web 或原生 iOS 用户打开通过 `AttachmentImage` 引用本消息图片附件的卡片
- **THEN** 图片按卡片布局显示，可点开原图，历史回看沿用消息所在会话的资源权限
- **AND** 同一图片已在卡片中显示时，附件区不重复展示

#### Scenario: 卡片或图像无法加载
- **WHEN** 客户端不能显示卡片内的图片
- **THEN** 同一消息的附件区仍提供原图入口

### Requirement: 会话消息与时间线条目响应字段稳定且按消息游标分页

前端经会话 endpoints 创建和读取消息；消息继续使用 Actor 语义并暴露 delivery status、sender type 与 attachments。历史读取的 `items` 是 typed timeline union，可包含普通 message 与独立 config boundary；`next_before_message_id` 继续作为消息游标。未知会话保持稳定 404。主时间线只包含没有话题根的消息；话题回复由话题读取返回。

#### Scenario: 分页客户端与既有客户端读取同一话题
- **WHEN** 用户打开话题或继续读取更早回复
- **THEN** 支持分页的客户端能按同一话题的游标连续读取回复。未传分页参数的既有调用者仍收到该话题的完整回复，所有读取均执行会话权限检查。

#### Scenario: 创建会话指定参与者 Actor
- **WHEN** 前端创建带参与者的会话
- **THEN** 返回会话 id，后续可据此读写消息

#### Scenario: 创建消息回显既有消息字段
- **WHEN** 前端创建用户或 Agent 消息
- **THEN** 响应继续包含既有 message id、conversation id、delivery status、sender type 与 attachments

#### Scenario: 并发创建会话
- **WHEN** 同一用户同时提交多个合法的创建会话请求
- **THEN** 对同一对联系人的普通私聊发起返回同一个会话；显式新建群或 fork 仍分别建立独立会话，所有会话均保留完整参与者列表

#### Scenario: 列时间线走 items 与消息游标信封
- **WHEN** 前端读取会话历史
- **THEN** 响应含 `items` 与 `next_before_message_id`
- **AND** 每个 item 由 type 明确区分 message 与 Agent 配置边界，面向浏览器的 boundary 只含定位与展示所需字段
- **AND** 话题回复不在这些 items 中，也不占据消息游标；已有话题的根消息带回复数和最后一条摘录

#### Scenario: 未知会话相关读写返回稳定 404
- **WHEN** 前端对不存在的 conversation id 读写消息或时间线
- **THEN** 返回既有 conversation not found 语义

#### Scenario: conversation 列表与 sync 暴露通用运行态
- **WHEN** 浏览器前端请求 conversation 列表或 sync 数据
- **THEN** 每个 conversation item 包含通用字段 `run_state`，取值至少支持 `"idle"` 与 `"running"`
- **AND** 该字段不带 distill 命名，可被其他功能复用

#### Scenario: 普通浏览器消息使用本人身份
- **GIVEN** 当前用户是该聊天成员
- **WHEN** 浏览器提交消息并尝试声明其他人的发送者身份
- **THEN** 消息不能冒充其他人、Agent 或 system；正常用户消息展示当前登录者。

#### Scenario: 纯人聊天不需要 Gateway
- **WHEN** 两个用户创建私聊或只有真人成员的群并收发消息
- **THEN** 消息正常持久化和实时呈现，不要求存在 Agent 或在线 Gateway。

#### Scenario: 群类型不由人数推断
- **WHEN** 用户明确新建只有本人和一个 Agent 的群
- **THEN** 仍创建群会话，可按群操作添加成员。


#### Scenario: 普通人际私聊默认显示对方名称
- **GIVEN** 两个真人的普通私聊尚未被明确改名
- **WHEN** 任一成员读取列表、详情或同步结果
- **THEN** 默认聊天名显示该查看者的对方；明确设置的共享名称继续对双方一致，fork 与 Skill 蒸馏聊天保留自己的标题。

#### Scenario: 聊天历史摘要与完整过程读取
- **WHEN** 客户端选择摘要视图读取聊天历史，随后展开某条已结束回复的过程
- **THEN** 历史先返回消息、审批状态和过程概况，按需读取同一消息的完整过程；普通客户端仍可按原方式读取完整历史。
- **AND** 过程详情必须符合当前会话读取资格，消息与会话不匹配或当前不可读时不能取到详情。

### Requirement: 真人发送的普通聊天消息提供逐人回执

#### Scenario: 聚合展示私聊与群聊回执
- **WHEN** 真人在 Nano 私聊向真人或 Global Agent 发送消息，或在群聊中发送普通消息
- **THEN** 消息发送者可辨认待送达、已送达和已读，并按收件人查看状态
- **AND** 群聊主时间线以发送时其他有收件资格的成员为范围；群话题回复只把当时关注该话题的人计入范围。因 Agent 协作范围、已失效（`is_stale=1`）或 PA 排除策略排除的目标不占分母；成员被移出群聊时同步清理其尚未送达（`status=0`）的回执记录，保留已送达/已读历史，并广播回执变更；全部计入范围内的人送达后才显示已送达，全部已读后才显示已读

#### Scenario: 外部 1:1 影子会话同步主人向 Global Agent 或 PA 的逐人回执
- **WHEN** 已绑定外部私聊通道（飞书或个人微信）的主人在外部 1:1 私聊向 Global Agent 或 Personal Agent 发送普通消息并镜像至内部 IM 影子会话，或直接在内部 IM 该 1:1 影子会话中发送消息
- **THEN** 内部 IM 影子会话中的主人消息同样提供逐人回执，按收件 Agent 的模型提醒送达与 `inbox` 实际读取事实依次从待送达推进至已送达与已读，并实时通知在线客户端刷新
- **AND** 外部群聊影子会话、非主人外部私聊消息、被协作范围或审批拦截跳过的消息以及 SingleThread 会话不生成逐人回执；Personal Agent 观察其他群聊或会话仍不改变原有已读状态

#### Scenario: 各收件人的状态独立推进
- **WHEN** 部分收件人确认收件或已读
- **THEN** 发送者可以查看这些人的最新状态，其他收件人维持最近一次已确认状态；Web、Desktop 与 iOS 的主聊天页、话题页及打开中的回执详情浮层在收到 `message.receipts_changed` 后均实时刷新，且 Web 收到 `message.reconciled` 时保留已有回执
- **AND** 对 Agent（含 DSH、External CLI 主引擎及话题直接委派直答 worker），已送达以本条消息的收件提醒或直答消息正文实际进入模型上下文、且该模型请求返回有效模型输出为准；仅持久入箱、进入调度队列或开始请求不能推进已送达。已读以模型实际取得完整正文且读取事实持久化为准（含外部 CLI 读取带光栅图片或脱敏消息、话题直答模型消费正文，以及 SingleThread 群聊真实模型输出后才推进已读）

#### Scenario: Agent 忙碌、离线或直答未消费时不提前显示送达与已读
- **GIVEN** 新消息已持久进入 Agent Inbox 或话题直答队列，但尚未进入模型上下文或模型尚未返回有效输出
- **THEN** 该 Agent 的回执保持待送达；节点在线、入队或传输确认不改变这一状态；若直答 worker 在模型收到前崩溃并回退至主会话 Inbox，不得误报已送达或已读
- **WHEN** 包含该条消息提醒或直答正文的模型请求返回有效内容
- **THEN** 仅推进该请求实际覆盖的消息，不把稍后到达、回复途中新到达或按范围取消的消息一起标记已送达/已读；重试与恢复重复证据不重复推进
- **AND** Inbox check、读取失败或只取得部分内容不产生已读回执

#### Scenario: 真人已送达覆盖实时、分页、重连同步与桌面后台
- **WHEN** 真人收件人通过实时事件、主时间线或话题分页、上下文定位/详情、冷启动或离线重连后的同步快照（含 `sync` 与 `syncCursor` 返回的 `pending_receipt_message_ids`），或 Desktop 缩至托盘后台通知流同步到消息
- **THEN** 客户端在解码并应用后向服务端确认已送达，发送者看到的该真人回执推进至已送达，但绝不因此误报已读

#### Scenario: 真人已读严格要求消息在前台聊天窗口可见区域出现
- **WHEN** 真人收件人在 Web、Desktop 或 iOS 处于失焦窗口、后台标签页/非活跃应用、被话题页/弹窗/底部输入框遮挡，或仅收到系统推送时收到新消息
- **THEN** 该消息最多推进至已送达，绝不向发送方上报已读；回到前台获焦且未遮挡后才对实际出现在可见区域的消息逐条上报已读（失败自动退避重试）
- **WHEN** 收件人打开长未读聊天/话题落底仅浏览底部若干条，或向上浏览/跳转定位查看中间未读消息，或在会话列表手动点击「标为已读」
- **THEN** 仅屏幕上实际露过面的消息向发送方推进为已读，未滑到的旧消息保持已送达；手动点击「标为已读」仅清除读者自己的未读红点，不向发送方上报已读；非群成员/访客不得推进历史回执

### Requirement: 真人与 PA 或 Global 私聊时显示最新消息的处理状态

#### Scenario: 私聊进度与气泡回执独立
- **WHEN** 真人在内部私聊给 PA 或 Global 发出普通消息
- **THEN** 发送者在消息流末尾看到对方头像和一行“消息已发出，等待对方接收…”，明确离线且尚未接收时显示“对方暂时离线，上线后将收到消息”，节点接单后显示“消息已接收，等待处理…”
- **AND** 只有正在处理该会话本条消息的执行才显示“正在思考…”。仅送达、已读或在其他会话工作均不触发。节点明确离线后不再显示思考状态，已接收的消息保留接收提示。原有逐人回执独立推进
- **AND** 群聊、真人私聊、单线程助手及外部影子会话不增加这行提示

#### Scenario: 最新消息收口
- **WHEN** 连发消息或更新处理进度
- **THEN** 原地更新最新消息的状态，不新增气泡，不因旧的待接收消息残留。收到对应回复或处理结束后移除，明确失败沿用原有错误提示

### Requirement: 聊天时间线支持非消息型 Agent 配置边界

IM 可在聊天时间线中持久化 `agent_config_changed` 条目。该条目不是用户、Agent 或 system message，不带发送者，不进入 Agent 对话上下文；它稳定锚在第一条实际采用新运行配置的用户消息之前。重复上报幂等，晚到也不改变锚定位置；持久数据不包含 prompt、完整 Agent 配置、secret、工具参数或变更字段明细。

#### Scenario: 配置边界随历史读取并锚在用户消息前
- **GIVEN** 某用户消息开始了首次采用新配置的回复
- **WHEN** 浏览器读取该聊天时间线
- **THEN** 返回唯一的配置边界，并紧邻显示在该用户消息之前

#### Scenario: 晚到与重复上报不改变结果
- **GIVEN** 锚点用户消息已持久化并可能已显示
- **WHEN** 同一配置边界晚到或被 Gateway 重试多次
- **THEN** 时间线最终只有一个条目，位置仍在锚点消息之前

#### Scenario: 配置边界不进入消息或 Agent 上下文
- **WHEN** 用户继续聊天或读取普通消息数据
- **THEN** 分界线不成为 user、agent 或 system message，也不被发送给模型
- **AND** 分界线不暴露 prompt、完整 Agent 配置、secret、工具参数或变更字段明细

### Requirement: 消息游标分页把配置边界与锚点作为原子时间线单元

消息历史 endpoint 返回 typed timeline items，同时保留 `next_before_message_id` 游标。分页 limit 继续按消息计数；某页包含锚点消息时必须同时包含其配置边界，分界线不单独消耗 message limit，也不会孤立在相邻页面。

#### Scenario: 锚点位于分页边缘
- **GIVEN** 配置边界锚定的用户消息正好是某页最早或最晚消息
- **WHEN** 浏览器按 message cursor 加载该页
- **THEN** 分界线与锚点在同一 response 中且顺序稳定

#### Scenario: 向前分页不重复分界线
- **WHEN** 浏览器连续加载当前页与更早页并合并时间线
- **THEN** 每个 stable boundary id 最多出现一次，message cursor 能继续定位更早消息

### Requirement: fork 复制 fork 点以前的配置边界并重锚

IM fork 复制源消息历史时，同时复制锚点在 fork 范围内的配置边界，并映射到目标会话中对应的新 message id。fork 操作本身不表示 Agent 配置更新，不额外生成边界。

#### Scenario: fork 点以前已有配置边界
- **GIVEN** 源单聊在 fork 点以前已有配置边界
- **WHEN** 用户 fork 到该点
- **THEN** 新单聊的复制历史包含同等边界，位于复制后的对应用户消息前

#### Scenario: fork 创建本身不新增配置边界
- **WHEN** 用户从一条回复 fork 出分支单聊
- **THEN** 除复制范围内既有边界外，不因 fork 动作新增“Agent 配置已更新”条目

### Requirement: 外部 channel 影子会话按外部身份幂等创建

IM 支持为 Gateway 创建带 `external_source` 和 `external_chat_id` 标记的影子会话,用于镜像外部 channel 中的聊天。1:1 私聊映射为 `direct` 类型,群聊映射为 `group` 类型。会话按 `(external_source, external_chat_id, agent_id, owner_id)` 幂等创建或查找;`agent_id` 使用 IM 现有 conversation agent 配置维度,不引入第二套 agent 身份来源。未手动改名的影子会话标题前缀优先使用目标 Agent 当前公开显示名（无显示名时回退 `agent_id`），在 Agent 或 Personal Agent 更新显示名时同步刷新未手动改名的影子会话标题。

#### Scenario: 外部 1:1 会话在内部 IM 有独立会话
- **GIVEN** Gateway 请求为 plato 的飞书 1:1 聊天创建影子会话
- **WHEN** IM 收到 `POST /im/v1/conversations/external/find-or-create`
- **THEN** 返回一个类型为 `direct`、标题为 `plato · feishu` 的会话
- **AND** 重复请求同一四元组时返回同一会话

#### Scenario: 外部群聊在内部 IM 有独立 group 会话
- **GIVEN** Gateway 请求为 plato 的飞书群「产品群」创建影子会话
- **WHEN** IM 收到 `POST /im/v1/conversations/external/find-or-create`
- **THEN** 返回一个类型为 `group`、标题为 `plato · 产品群 · feishu` 的会话
- **AND** 参与者包含 IM owner 和 plato agent

#### Scenario: 同一外部群绑定多个 agent 时生成多个独立会话
- **GIVEN** 飞书群「产品群」同时配置了 plato 和 luban
- **WHEN** Gateway 分别为 plato 和 luban 请求创建影子会话
- **THEN** IM 生成两个独立的 group 会话,标题分别为 `plato · 产品群 · feishu` 和 `luban · 产品群 · feishu`

#### Scenario: 影子会话默认标题使用 Agent 当前显示名并在 Agent 改名时同步
- **GIVEN** 目标 Personal Agent 或普通 Agent 的内部标识为自动生成 ID（如 `pa_...`），公开显示名为 `小助`
- **WHEN** Gateway 为其微信或飞书会话创建/同步影子会话，或主人随后修改该 Agent 的公开显示名
- **THEN** 未手动改名的影子会话标题显示 `<公开显示名> · wechat` / `<公开显示名> · feishu`（群聊保留中间群名），不直接把内部 `pa_...` 标识暴露为默认标题前缀；用户已手动改名的影子会话保留自定义标题

### Requirement: 外部 channel 用户消息可写入影子会话

IM 支持 Gateway 将来自外部 channel 的用户消息写入影子会话。消息按已注册 Gateway 的外部来源和发送者标识保存独立外部身份，并持久化 `sender_display_name`；直聊和群聊均显示原发送者名称。外部来源身份不冒充登录用户，也不出现在真人联系人目录。外部消息与普通 IM 消息共享读取、分页、权限和投递状态语义。

#### Scenario: 外部 1:1 用户消息保留原发送者身份
- **GIVEN** Gateway 写入一条 IM owner 从飞书 1:1 发来的消息
- **WHEN** 用户通过 REST 或 WebSocket 查看该会话历史
- **THEN** 该消息显示原发送者名称，不自动映射为 Gateway 管理者或当前浏览器用户

#### Scenario: 外部群聊消息显示原发送者名字
- **GIVEN** Gateway 写入一条 Alice 从飞书群发来的消息
- **WHEN** 用户通过 REST 或 WebSocket 查看该会话历史
- **THEN** 该消息显示为 Alice 发送

### Requirement: 外部 channel 用户消息实时出现

IM 将外部 channel 用户消息写入影子会话后,必须通过浏览器 user-stream 发出足以直接插入当前会话消息列表的 live 事件。打开中的影子会话不得依赖刷新历史才能看到飞书/Lark 用户刚发来的消息。该 live 事件必须携带消息正文、附件、发送者类型、发送者显示名、delivery status 和创建时间。

#### Scenario: 打开的影子会话不刷新即可看到飞书用户消息
- **GIVEN** 用户已经在浏览器打开 `plato · feishu` 影子会话
- **WHEN** Gateway 写入一条 IM owner 从飞书 1:1 发来的新消息
- **THEN** 浏览器通过 user-stream 收到 canonical `message.created` 或等效完整新消息事件
- **AND** 当前消息列表立即追加该用户气泡,无需刷新页面或重新进入会话
- **AND** 该气泡显示原发送者名称，与刷新历史后的身份一致

#### Scenario: 外部群成员 live 消息显示原发送者名
- **GIVEN** 用户已经在浏览器打开 `plato · 产品群 · feishu` shadow group
- **WHEN** Gateway 写入一条 Alice 从飞书群发来的新消息
- **THEN** 当前消息列表立即追加 Alice 的用户气泡
- **AND** live 显示名与刷新历史后的显示名一致

### Requirement: 外部 channel mention-only 消息可见

外部群聊中的 @Bot 是用户可见消息内容。IM 必须能持久化并实时显示 mention-only 和 mention+正文消息, 不得因为 Gateway 做 mention gate 而只保留去掉 @ 后的正文,也不得因为正文去除 mention 后为空而拒绝写入。Gateway 写入时应提供规范化非空内容(例如 IM mention wire 或 `@nano`)或等效结构化展示字段。

#### Scenario: 纯 @Bot 消息写入 shadow group
- **GIVEN** 用户在飞书群里只发送 `@nano`
- **WHEN** Gateway 将该消息写入 `nano · <群名> · feishu` shadow group
- **THEN** IM 接受该写入,不会返回空消息错误
- **AND** 浏览器当前消息列表中出现一条内容为 `@nano` 或等效 mention 展示的用户气泡

#### Scenario: @Bot 加正文保留 mention 展示
- **GIVEN** 用户在飞书群里发送 `@nano hi`
- **WHEN** Gateway 将该消息写入 shadow group
- **THEN** 浏览器当前消息列表中出现 `@nano hi` 或等效 mention chip + `hi`
- **AND** 不会只显示 `hi`

### Requirement: 外部 channel Agent 富消息按稳定来源身份原位调和

IM 接受 Gateway 为 external shadow conversation 提供的稳定 Agent 消息身份与 terminal 富时间线快照。相同会话和来源身份始终映射到同一消息：live 已建泡时原位补全，live 缺失时直接创建 terminal 消息。调和后的消息与普通 Agent 历史共享正文、思考/工具过程、可选 token usage、耗时、状态、分页与读取语义；中间气泡的 token usage 为空，最终气泡保留整轮累计 usage，与全程在线一致。

#### Scenario: live 已存在时调和原消息
- **GIVEN** external shadow conversation 中已有一条带相同来源身份的 live Agent 气泡
- **WHEN** IM 收到该气泡的 terminal 富快照
- **THEN** IM 保留原 message id 和时间线位置并补全其终态字段
- **AND** 不新增 plain 或第二条 Agent 气泡

#### Scenario: live 从未建立时创建完整 terminal 消息
- **GIVEN** IM 在整个 Agent run 期间不可达，没有建立 live 气泡
- **WHEN** Gateway 恢复后提交该逻辑气泡的 terminal 富快照
- **THEN** IM 创建一条已完成 Agent 消息，完整保留正文、思考/工具顺序与终态、逐气泡耗时、在线同口径的可选 token usage 和可用的 Kernel 消息身份
- **AND** 历史读取直接返回该终态，不伪造 running 过程

#### Scenario: 相同快照重复提交幂等
- **WHEN** Gateway 因 ACK 丢失或重启重复提交同一来源身份的 terminal 快照
- **THEN** IM 返回原 message id，持久历史仍只有一条消息

#### Scenario: 打开的会话实时收敛
- **GIVEN** 用户正打开目标 external shadow conversation
- **WHEN** 某条缺失或不完整的 Agent 消息完成调和
- **THEN** 浏览器 user-stream 收到以 `message_id` 为唯一主键、携带其余完整消息字段的 canonical 事件
- **AND** 当前气泡无需手工刷新即可在原位置收敛；刷新后内容、顺序与数量一致
- **AND** 浏览器不重演打字、工具运行中动画或原始等待时长

### Requirement: 外部 channel 会话元数据回环

IM 通过 WebSocket relay 把影子会话中的用户消息转发给 Gateway 时,必须携带该会话的外部 channel 元数据(`external_source`、`external_chat_id`、`agent_id`、`conversation_type`)以及触发来源标记 (`trigger_source`),使 Gateway 能够复用同一 agent 会话、识别影子 group,并按触发源决定回复去向。`external_chat_id` 指外部 channel 的 chat id,不是 IM conversation id。

#### Scenario: 内部 IM 消息被 Gateway 识别为 IM 来源
- **GIVEN** 内部 IM 中存在 `plato · feishu` 影子会话
- **WHEN** 用户在该会话中发送消息
- **THEN** Gateway 收到该消息后,将其识别为来自 IM 的触发
- **AND** agent 回复只留在 IM,不回写飞书

#### Scenario: 影子群聊消息携带 conversation_type
- **GIVEN** 内部 IM 中存在 `plato · 产品群 · feishu` group 影子会话
- **WHEN** 用户在该会话中发送消息
- **THEN** relay payload 携带 `conversation_type="group"`、`external_source="feishu"`、飞书 `external_chat_id` 和 `agent_id="plato"`
- **AND** Gateway 可按 group 路径触发 agent 回复

### Requirement: 外部 channel 影子会话不改变现有 IM 行为

外部 channel 影子会话和消息的加入不影响 IM 现有 direct/group 会话、普通用户消息、agent 消息渲染和权限模型。

#### Scenario: 普通直连会话不受外部 channel 影响
- **GIVEN** 用户与 plato 有一个普通直连会话
- **WHEN** 用户在飞书与 plato-bot 对话
- **THEN** 飞书同步产生的 `plato · feishu` 会话与普通直连会话保持独立,互不合并

### Requirement: 聊天流消息按时间顺序渲染，实时与刷新一致

聊天流中的消息按各自创建时刻先后渲染。该顺序在实时事件流到达时即生效，无需刷新，且与刷新页面（走历史拉取）后的顺序一致。

#### Scenario: 实时到达的 agent 回复按时间排在用户消息之后
- **GIVEN** 用户在会话里发了一条消息，其后 agent 产生一条更晚的回复
- **WHEN** agent 回复经实时事件流到达前端（无需刷新）
- **THEN** 用户消息在上、agent 回复在下，与刷新页面后的顺序一致；不会出现「回复气泡短暂排在用户消息之前」的错位

#### Scenario: 实时事件到达顺序与时间顺序不一致时仍按时间渲染
- **GIVEN** 两条消息的时间先后已定（由各自创建时刻决定）
- **WHEN** 它们的实时事件以与时间相反的顺序先后到达前端
- **THEN** 聊天流仍按创建时刻先后渲染，到达先后不影响最终顺序；时刻相同的消息有稳定确定的相对次序，不抖动

### Requirement: 用户可从单聊里某条已完成的 agent 回复 fork 出带历史的分支单聊

在「你 ↔ 单个 agent」的单聊里，用户可在一条已回复完成的 agent 消息上发起 fork，得到一个与同一 agent 的新单聊：新单聊带入从会话起点到该条回复（含）的全部消息，且 agent 在新单聊里带着这段历史的记忆继续对话。带入消息保留完整气泡形态与持久展示语义；其中结构化自进化 system 提示在分支中保持原更新对象和产生时的来源快照，并继续按分支浏览器的当前语言显示。fork 入口只出现在单聊中已完成的 agent 消息上；用户自己的消息、生成中的 agent 消息、群聊中的消息均不提供 fork。新单聊作为普通 direct-agent 单聊出现在会话列表，名称为 agent 名。

#### Scenario: 在已完成的 agent 回复上 fork 得到带历史的新单聊
- **GIVEN** 用户在与某 agent 的单聊里，有一条已回复完成的 agent 消息 M，且该 agent 在线
- **WHEN** 用户在 M 上发起 fork
- **THEN** 系统新建一个与同一 agent 的单聊，带入从会话起点到 M（含 M）的全部消息（顺序与原会话一致、保留完整气泡形态），M 之后的消息不带入；用户被自动带入该新单聊并可立即发消息

#### Scenario: 配置更新后无需先在源会话发消息即可 fork
- **GIVEN** 消息 M 由该 Agent 的旧配置产生，且新完整运行配置已在 fork 开始前保存完成
- **WHEN** 用户直接从 M fork，未先在源会话发起采用新配置的回复
- **THEN** fork 正常完成并保留截至 M 的历史；分支第一次新回复使用当前完整运行配置

#### Scenario: fork 执行期间配置再次更新时明确失败
- **GIVEN** fork 已开始但尚未完成目标分支绑定
- **WHEN** 该 Agent 的配置在此期间发布新版本
- **THEN** 本次 fork 明确失败并提示配置刚刚更新、请重试；未有独立用户内容的半成品会清除，等待期间已经接收的新用户内容必须保留

#### Scenario: fork 保留自进化 system 提示语义
- **GIVEN** fork 点以前存在一条结构化自进化 system 提示
- **WHEN** 用户完成 fork 并打开分支单聊
- **THEN** 分支历史中的该提示保留相同更新对象与产生时来源快照，并按当前界面语言显示
- **AND** 不退回需要解析的固定英文正文，也不因 Agent 后续改名改写该历史快照

#### Scenario: 分支单聊里 agent 记得到 fork 点为止的历史
- **GIVEN** 带入的历史里 agent 给过一条「分多点」的回复
- **WHEN** 用户在分支单聊里发「第二点再展开讲讲」（不重述第二点内容）
- **THEN** agent 的回复针对历史里那条回复的「第二点」展开，表明它带着历史上下文继续，而非从零开始

#### Scenario: 原会话不受 fork 影响、两线独立
- **GIVEN** 用户已从某会话 fork 出分支单聊并在其中继续对话
- **WHEN** 用户切回原会话
- **THEN** 原会话消息与对话状态完全不变，不出现分支单聊里的新消息；反之在原会话继续聊也不影响分支单聊

#### Scenario: fork 入口只在单聊已完成 agent 回复上出现
- **WHEN** 用户查看自己的消息、生成中的 agent 回复、或群聊中的任意消息
- **THEN** 这些消息上都不提供 fork 入口

### Requirement: agent 离线时 fork 不可用且给出明确提示

被 fork 的 agent 当前离线 / 不可用时，fork 操作不执行，用户得到明确反馈；正常失败清除本请求的空半成品或仅包含本次复制内容的分支；若等待期间已经接收独立用户内容，则保留该分支和内容，不能通过失败清理丢弃用户消息。已派发的远端 fork/binding 不由 IM 自动补偿。

#### Scenario: agent 离线时 fork 被拒并明确提示
- **GIVEN** 某 agent 当前离线
- **WHEN** 用户尝试在其历史回复上 fork
- **THEN** fork 不执行，用户看到「该 agent 当前不可用，暂时无法 fork」一类明确提示；会话列表里不新增任何单聊

#### Scenario: fork 中途失败不留孤儿会话
- **GIVEN** 校验通过、agent 在线、新会话已建并已委托内核侧 fork，但其后某一步（内核 fork 或展示历史复制）失败
- **WHEN** fork 流程结束
- **THEN** 用户看到 fork 失败提示；本请求的空半成品或仅包含本次复制内容的分支被回滚删除。等待期间已有新用户内容时保留分支及内容，不把未完成的 fork 声称为成功

### Requirement: 私聊提供会话菜单

#### Scenario: 从菜单访问会话操作
- **WHEN** 具有成员写入资格的用户在桌面或手机打开私聊顶部的会话菜单
- **THEN** 可选择重命名，并可继续进入原有 Agent 配置（该会话有对应 Agent 时）

### Requirement: 私聊可以按会话修改标题

#### Scenario: 修改已有私聊名称
- **GIVEN** 具有成员写入资格的用户打开一条自己可访问的私聊
- **WHEN** 用户修改会话名并保存
- **THEN** 聊天列表与聊天顶部展示新名，刷新后仍保留
- **AND** 消息记录和该会话的继续聊天能力保持

#### Scenario: 外部私聊后续同步保留手动改名
- **GIVEN** 用户已在 IM 中为外部渠道映射的私聊修改会话名
- **WHEN** 外部渠道后续消息再次同步到这条私聊
- **THEN** 用户设置的会话名保持，消息继续正常显示

#### Scenario: 同一 Agent 的其他会话保持原名
- **GIVEN** 用户和同一个 Agent 有两条私聊
- **WHEN** 用户修改其中一条的会话名
- **THEN** 另一条会话名和 Agent 名称不变

#### Scenario: 取消或提交空名称
- **WHEN** 用户取消改名或输入纯空白
- **THEN** 原标题保留；纯空白不能保存

#### Scenario: 保存失败可重试
- **WHEN** 保存会话名失败
- **THEN** 显示失败反馈并保留输入供重试，不把未保存的名字展示为已生效

### Requirement: Agent 使用用户设定的会话名

#### Scenario: 修改后读取会话
- **GIVEN** 用户已成功修改私聊会话名
- **WHEN** Agent 随后查询或读取该会话
- **THEN** 得到用户设定的新名称，并仍能正确回复这条会话
- **AND** 后续修改 Agent 显示名不覆盖用户设定的会话名

### Requirement: 聊天参与者身份在所有群保持一致
#### Scenario: 查询成员后联系或提及
- **WHEN** 用户或Agent查询聊天成员并私信或群内提及该成员
- **THEN** 使用同一稳定短身份触达同一对象，不要求使用另一套Agent配置身份
- **AND** 人与Agent的群内提及统一按聊天用户身份解析，非成员不触发Agent

#### Scenario: 外部聊天发送者没有 IM 身份映射
- **WHEN** 读取外部来源消息，现有记录未关联真实 IM 用户
- **THEN** 明确显示外部来源身份，不将代记账号作为可私信发送者；平台身份已知时保留该身份，未知历史只保留已知显示名，回复仍发往原聊天

### Requirement: Agent 私聊的投递记录不授予管理者聊天访问权
Agent 私聊的投递回执不授予成员资格。原聊天允许实际成员及[有观察资格的主人](auth-tenancy.md#requirement-agent-主人对协作私聊有只读观察权)读取（包括他人与本人全局助手的站内历史私聊）；观察者不能写入。全局 Work 的已记录内容仍按工作视图契约展示。

#### Scenario: 工作记录链接到 Agent 私聊
- **WHEN** owner 从工作记录打开自己 Agent 与另一个 Agent 的私聊
- **THEN** 有观察资格时可读取同一历史，但不成为成员；无观察资格的账号即使持有回执 ID 仍返回 404。

#### Scenario: 复用旧的随机归属私聊
- **GIVEN** 旧私聊恰含两个身份与实际 owner 可核实的 Agent
- **WHEN** 有资格的 owner 刷新聊天列表
- **THEN** 可读取原 conversation id 和已有消息，无需重新发言、重建或加入真人成员；不从旧 conversation owner 推断观察资格。

### Requirement: 群会话按成员关系管理，解散限创建者

前端经 `/im/v1/conversations/{id}*` 对一个已存在的群会话管理其成员与元数据：向群添加参与者（Actor）、移除某个参与者、修改群名、解散整个群。操作要求当前用户是群成员（非成员 404）。真人成员可改名、添加真人或自己管理的 Agent、移除非创建者成员或自己退出；普通成员不能将他人管理的 Agent 拉入任何群聊；创建者不可被移除。含「私有」（`owner_only`）Agent 的群聊必须保持私密且仅限同一创建者本人及其名下 Agent 共处，不允许混入外部成员；含「项目级」（`project`）Agent 的群聊必须保持私密（禁止公开可见），允许包含该助手管理者本人邀请的有效团队成员（非该助手管理者不得向含他人「项目级」Agent 的私密群添加外部真人成员扩圈），完整角色权限对照见 [统一权限矩阵](auth-tenancy.md#requirement-agent-与个人助手按统一权限矩阵控制发现会话轨迹与披露审核)。解散仅仍在群内的创建者可执行，非创建者被拒。这些能力让用户在内置 Web IM 里完成基本群治理，无需重建群。

#### Scenario: 向已存在的群会话添加参与者
- **GIVEN** 终端用户参与一个群会话，且账号下存在尚未加入该群的可用 Agent（公开群仅可添加「团队公开」Agent；含其他真人成员的私密群可添加本人「团队公开」或「项目级」Agent；仅含本人及本人名下 Agent 的私密群还可添加本人「私有」Agent）
- **WHEN** 前端 `POST /im/v1/conversations/{id}/participants` 带一组 Actor（`{type:"agent", id:"<agent_id>"}`）
- **THEN** 200 返回该会话快照，其 `participants` 含新加入的 Agent；此后该 Agent 能收发该会话后续消息，共同处于该私密群的有效团队成员自动取得与该「项目级」Agent 的目录可见、一对一私聊及 Work 查看资格，加入的真人成员可回看群已有历史

#### Scenario: 含私有或项目级助手的群聊边界与非主人拉群/扩圈拒绝
- **WHEN** 用户或调用方尝试向已包含任一「私有」Agent 的群会话添加其他真人成员、将「私有」Agent 添加到含外部成员或公开群、将「项目级」Agent 添加到公开群、非创建者尝试将可见的他人「项目级」/「团队公开」Agent 添加到另一个群会话，或非助手管理者尝试向已包含他人「项目级」Agent 的私密群添加新的外部真人成员
- **THEN** 服务端明确拒绝（公开群或私有助手成员互斥返回 409，非主人拉他人助手入群或向含他人项目级助手的私密群拉新外部成员返回 403 并说明仅助手管理者可邀请/扩圈）且群成员保持不变

#### Scenario: 项目级全局助手跨非重叠私密群加入时要求主人确认背景互通
- **GIVEN** 某全局模式（`work_mode = "global"`）的「项目级」Agent 已在一个含外部真人成员的未解散私密群中
- **WHEN** 主人本人在未附带跨群共享确认标志的情况下，尝试将该助手加入另一个外部真人成员集合不完全相同的私密群（或向当前私密群添加导致两群外部真人成员集合不完全相同的新成员、或新建此类私密群）
- **THEN** 服务端返回 409 `project_agent_cross_group_confirmation_required` 提示全局助手跨会话共享记忆与工作区；主人本人确认并附带 `confirm_project_context_share: true` 重试后成功完成入群

#### Scenario: 助手收紧为项目级或私有时自动退群与清理在途状态
- **GIVEN** 某 Agent 已加入公开群 G_pub、含外部成员的私密群 G_priv，以及仅含主人本人与同主人名下 Agent 的私密群 G_own
- **WHEN** 主人将该 Agent 从「团队公开」收紧为「项目级」，或进一步收紧为「私有」
- **THEN** 收紧为「项目级」时自动从 G_pub 移除而保留 G_priv 与 G_own；收紧为「私有」时自动从 G_pub 与 G_priv 移除而仅保留 G_own；在所有被移除群聊中同步清理该 Agent 的话题关注、未完成流式占位与待决权限请求，向原成员推送成员变更事件并撤销失权未消费任务上下文与发布系统通知（已完成历史消息保留可读）

#### Scenario: 重复添加已在群的参与者保持幂等
- **GIVEN** 某 agent 已是该群成员
- **WHEN** 前端再次 `POST /participants` 提交同一 agent
- **THEN** 成员不重复出现，会话快照参与者集合不变（不报 500）

#### Scenario: 添加请求为空或 agent 无法解析被拒
- **WHEN** 前端 `POST /participants` 提交空列表或无法解析为已知 agent 的 id
- **THEN** 400 拒绝，会话成员不变

#### Scenario: 非成员添加参与者返回 404
- **WHEN** 用户对自己未参与的会话 `POST /participants`
- **THEN** 404，不泄漏该会话存在

#### Scenario: 修改群名生效，空名被拒
- **WHEN** 前端 `PATCH /im/v1/conversations/{id}` 提交非空 `title`
- **THEN** 200 返回更新后的会话，会话列表与详情显示新群名
- **AND** 提交空 `title` 时不接受为新名（会话名保持原值）

#### Scenario: 会话参与者带 user_id 供成员管理
- **WHEN** 前端读取会话（`GET /conversations` 或写操作返回的快照）
- **THEN** 每个 participant 带 `user_id`（agent participant 的 `id` 是 agent_id，`user_id` 是其稳定 IM 用户标识），前端据 `user_id` 调移除端点

#### Scenario: 移除参与者后该成员从群消失并同步收敛项目级私聊资格
- **GIVEN** 群里有真人成员与「项目级」Agent
- **WHEN** 前端 `DELETE /im/v1/conversations/{id}/participants/{user_id}` 移除某成员或移除该「项目级」Agent
- **THEN** 204；该会话快照参与者集合不再含被移除者，被移除者不能再发言或接收成员消息流；若此次移除后某外部真人成员与该「项目级」Agent 不再共享任何未解散私密群，双方既有的一对一私聊同步转为只读（`write_blocked_reason: "agent_project_restricted"`）、撤销该私聊未消费任务上下文并关闭该成员对该助手的实时原生轨迹连接

#### Scenario: 仅创建者可解散群，非创建者被拒
- **WHEN** 会话创建者 `DELETE /im/v1/conversations/{id}`
- **THEN** 204，该会话移出日常列表，消息与任务保留为历史只读；未完成任务关闭，done/closed 保持；若解散的私密群使某外部成员失去与群内「项目级」Agent 的最后一个共同未解散私密群，双方历史一对一私聊同步转为项目级只读；历史按解散前冻结的成员与可见范围授权
- **AND** 非创建者发起同一请求时 403，会话不被解散

#### Scenario: 跨账号添加真人及自己的 Agent
- **GIVEN** 三个账号拥有不同的 Gateway 或没有 Gateway
- **WHEN** 群成员添加同事，各管理者添加自己管理的「团队公开」Agent（或在私密群添加本人管理的「项目级」Agent）
- **THEN** 成员跨账号、跨 Gateway 加入同一群；普通成员不能把他人管理的 Agent 加入群。

#### Scenario: 移除后在线与重连界面收敛
- **GIVEN** 用户被移出群或群已解散
- **WHEN** 用户在线收到更新或断线后重新连接
- **THEN** 该聊天从其已加入列表移除，客户端清理旧授权缓存并重读资格；私密群移出者不能继续读取，公开群访客可主动读取。解散后不产生新的群消息，具有历史资格者可从任务的历史入口回看。

### Requirement: 聊天偏好与已读状态属于当前用户

#### Scenario: 置顶与免打扰各自独立
- **GIVEN** alice 与 bob 同在一群
- **WHEN** alice 设置置顶或免打扰
- **THEN** 仅改变 alice 的聊天列表与通知偏好，bob 的偏好不变。

#### Scenario: 已读不消费他人的未读
- **GIVEN** 两人均有该群未读消息，其中包含一人尚未打开的群话题
- **WHEN** alice 打开聊天并读到当前主时间线消息
- **THEN** 只清除 alice 已看到的主时间线未读；她尚未打开的群话题未读还在，bob 的未读保留；同时到达、尚未展示的新主时间线消息仍保持未读。

#### Scenario: 旧状态随升级承接
- **GIVEN** 原用户已有聊天偏好和未读数量
- **WHEN** 部署 agent 按 unit 的迁移文档完成存量转换，升级并重新登录
- **THEN** 原用户的既有偏好和未读数量保留，其他用户的个人状态独立初始化；旧聊天、历史与 fork 链接继续可用。

### Requirement: IM 托管聊天附件按当前会话读取资格授权

普通新上传和 Agent 图片均是受保护聊天资源；URL 不授予读取资格。IM 自身托管的旧公开上传在部署时按文档一次性转换其原消息关联与引用，新版本只提供目标格式的资源服务。

#### Scenario: 普通图片与文件上传
- **GIVEN** 用户已参与一个聊天
- **WHEN** 用户上传普通图片或通用文件（如 `.csv`、`.zip`、`.yaml`、`.pdf`、`.svg`、`.html` 或未知扩展名文件）并发送消息
- **THEN** 具有[当前会话读取资格](auth-tenancy.md#requirement-数据面按登录身份聊天成员与资源管理归属确定访问)的人可预览和下载。未登录或无读取资格者持同一 URL 不能读取；全局 Work 可见不改变来源附件资格。
- **AND** 通用文件单文件上限 25 MiB、光栅位图（PNG/JPEG/GIF/WebP）保持 10 MiB，空文件（0 字节）被拒绝；非位图扩展名缺失或未知时按扩展名表或 `application/octet-stream` 归一化存储，不按白名单拦截通用格式。
- **AND** 所有附件下载均返回 `X-Content-Type-Options: nosniff`；非光栅位图（含 `.svg`、`.html`）额外强制返回 `Content-Disposition: attachment`（含清理后的安全 ASCII 回退文件名与 RFC 5987 UTF-8 文件名）与 `Content-Security-Policy: default-src 'none'; sandbox`（不被全局响应头覆盖），且 Web 聊天消息、草稿预览、互动卡片与 Work 卡片均按光栅位图判定内联渲染；光栅位图返回 `Content-Disposition: inline` 以保留原始文件名与后缀。
- **AND** Gateway 可经幂等会话附件接口（`POST/GET /im/v1/conversations/:id/attachments`，要求 `file=1`、`Idempotency-Key`、写权限与生命周期校验，独立 `file:` 键命名空间）为 Agent 上传和恢复通用文件附件。

#### Scenario: HTML 附件专用沙箱预览鉴权与边界
- **GIVEN** 会话中存在 `.html`、`.htm` 或 MIME 类型为 `text/html` 的已上传附件（排除 `.svg`、`.svgz`、`.xhtml`、`.mhtml` 与 `image/svg+xml`、`application/xhtml+xml`）
- **WHEN** 具备当前会话读取资格的有效真人登录成员请求 `GET /im/v1/conversations/:id/attachments/:resource_id/html-preview-url`，再通过返回的短时单附件预览地址加载 `GET .../html-preview`
- **THEN** `html-preview-url` 仅接受有效真人会话（拒绝 Gateway 机器凭据、未登录或无会话读取资格者），校验格式（非 HTML 返回 `415`）与 10 MiB 预览上限（超出返回 `413`），签发绑定 `(conversation_id, resource_id, sub, sid, epoch)` 且 120 秒有效的短时单附件预览令牌（不暴露用户登录 access token）
- **AND** `html-preview` 验签失败、过期或路径不匹配时统一返回 `401` 并带 `Cache-Control: private, no-store`；验签通过后仍实时核验当前登录会话有效性与会话读取资格（登出、改密、撤销会话、停用账号或失去会话资格后立即失效），返回 `Content-Disposition: inline`、`X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`、`X-Frame-Options: SAMEORIGIN` 与独立沙箱策略 `Content-Security-Policy`（含 `default-src 'none'`、`sandbox allow-scripts`、允许内联与 HTTPS 静态脚本/样式/字体/图片/媒体、禁止 `connect-src`/`object-src`/`base-uri`/`form-action`/`worker-src`、`frame-ancestors 'self'`，且不附带通配 CORS 头）
- **AND** 原有附件下载端点继续返回未修改原字节、`Content-Disposition: attachment` 与 `Content-Security-Policy: default-src 'none'; sandbox`

#### Scenario: 受保护视频附件短时令牌签发与 HTTP Range 流式播放
- **GIVEN** 会话中存在受支持的可播放视频附件（`.mp4`、`.m4v`、`.mov`、`.webm`、`.ogv`、`.3gp` 或对应白名单 `video/*` MIME，排除 `.html`/`.htm`/`.svg`/`.svgz`/`.xhtml`/`.mhtml` 及仅下载容器如 `.mkv`/`.avi`）
- **WHEN** 具备当前会话读取资格的有效真人登录成员请求 `GET /im/v1/conversations/:id/attachments/:resource_id/video-stream-url`，再使用返回的短时单附件地址发起 `GET` 或 `HEAD` 请求（含 HTTP `Range` / `If-Range`）
- **THEN** `video-stream-url` 仅接受有效真人会话（拒绝 Gateway 凭据、未登录或无会话读取资格者），校验格式（非受支持视频返回 `415`），签发与 HTML 预览域隔离的 HMAC-SHA256 `media_token`（绑定 `(conversation_id, resource_id, sub, sid, epoch)`，15 分钟有效）
- **AND** `video-stream` 对缺失、无效、过期或路径不匹配的令牌返回 `401`，验签通过后实时核验当前登录会话有效性与会话读权限（登出、改密、停用账号或失去会话资格后立即失效），支持 `GET`/`HEAD`、`Accept-Ranges: bytes`、`ETag`/`If-Range`、`206 Partial Content` 与 `416 Range Not Satisfiable`，全响应携带 `Cache-Control: private, no-store`、`X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer` 与 `Content-Security-Policy: default-src 'none'; sandbox`（正常流式响应额外带 `Content-Disposition: inline` 及白名单 `video/*` 类型），原有附件下载端点继续保持 `Content-Disposition: attachment` 与未修改原字节

#### Scenario: 支持的图片编码与声明不一致
- **GIVEN** 上传请求声明为现有支持的光栅图片类型（PNG/JPEG/GIF/WebP），内容具有受支持的图片签名
- **WHEN** 实际图片编码与声明类型不一致
- **THEN** 按探测到的真实编码保存附件类型，并将文件名后缀校正为对应格式，正常预览和下载不要求用户手工改名或转码
- **AND** 声明为光栅图片或调用图片专用接口但内容与魔数不匹配时仍返回 415 拒绝，不放宽既有访问、大小、容量和限流边界

#### Scenario: 旧公开附件经部署转换后继续回看
- **GIVEN** 旧消息保存了本 IM 的公开上传 URL
- **WHEN** 部署 agent 按迁移文档转换历史引用并升级，有读取资格与无读取资格者分别打开同一历史附件
- **THEN** 有资格者从原聊天的新受保护引用读取同一字节，无资格者无法读取；旧关联文件不丢失，没有消息关联的历史文件不再公开。
- **AND** 单独保存的旧 `/im/uploads` URL 不再提供文件、别名或重定向服务。

#### Scenario: 引用与 fork 不产生访问旁路
- **GIVEN** 用户持有自己无权读取的聊天附件 URL
- **WHEN** 尝试将该 URL 关联到自己的会话
- **THEN** 不会因此取得附件访问权；有来源访问权的合法 fork 则保留独立附件关联，删除源聊天不破坏 fork 回看。

#### Scenario: Agent 与 PA 跨会话转发有权读取的原生 IM 附件且重试幂等
- **GIVEN** Global Agent 或 PA 有权读取源会话中的原生 IM 附件
- **WHEN** 其经显式发布向有权写入的目标会话（含 PA 发往主人专属私聊）提交该原生附件 URL，或以相同 `operationId` 与原始跨会话 URL 重试
- **THEN** 服务端校验源会话读权限后将其复制到目标会话并写入目标消息的结构化 `attachments`，正文中的原生引用同步校权复制，重试幂等返回同一消息回执而不误报 `409`；无权读取源会话时仍返回拒绝

### Requirement: 上传与实时资源具有累计边界

#### Scenario: 上传累计超额与正常文件
- **WHEN** 用户或机器上传合法附件
- **THEN** 同时受单文件分层上限（通用文件 25 MiB / 光栅位图 10 MiB）、账号累计（1 GiB）和服务累计（10 GiB）限制；并发及断流不能绕过配额或永久占用未完成预留，超额给出可恢复反馈。
- **AND** 合法会话成员可继续上传、发送和回看限额内附件；非成员不能借附件 ID/URL 绕过会话权限。

#### Scenario: 当前聊天草稿中的附件失败反馈
- **WHEN** 附件因单文件大小、图片编码不匹配、累计空间、限流或网络问题上传失败
- **THEN** 在当前聊天草稿区对应文件显示原因及移除/适用的重试动作，正文及其他已上传文件保留，不伪装成已发送消息。
- **AND** 无法识别的图片内容与单文件超限（通用文件 25 MiB / 图片 10 MiB）分别说明；未知非图扩展名按 `application/octet-stream` 正常上传，不再报格式不支持。
- **AND** 存在失败文件时不静默忽略文件发送；可明确选择仅发送文字并保留全部未发送附件（文字立即作为本地乐观气泡发出并清空正文输入，失败附件保留在待发区），或移除失败项/重试成功后一起发送。限流按 Retry-After 等待；已提交的文字与就绪附件若消息发送失败，以消息流中的失败气泡保留本次提交内容并支持重试或删除，不阻塞输入框继续输入。

#### Scenario: 容量告警由管理员处理
- **WHEN** 账号累计或服务累计容量触顶导致附件上传被拒绝
- **THEN** 普通聊天用户仅见“暂时无法上传附件”，正常文字消息继续可发，不要求用户清理附件或联系管理员。
- **AND** 管理员在现有“策略”页的存储状态区查看容量告警并处理；普通成员不可读取告警中的容量明细和相关账号。容量恢复后上传恢复，不新增附件管理或计费平台。

#### Scenario: 超大请求与慢实时客户端
- **WHEN** 请求体、WS 帧、连接数或待发送缓冲超过配置上限
- **THEN** 有界拒绝、限流或断开，不持续无限堆积；正常客户端重连沿用既有重放语义并重新验证资格。

### Requirement: 公网入口与凭据保持限定范围

#### Scenario: HTTPS 入口与日志
- **WHEN** 用户从公网浏览器访问 IM
- **THEN** 只有预定的 IM Web/API/WS 经 HTTPS 开放，无额外身份产品登录；其他服务与本机控制入口不随之公开。
- **AND** 长期令牌、密码、渠道密钥和私钥不进入 URL/access log 或错误回显，客户端不能伪造受信代理来源。

### Requirement: 群类型具有明确默认值、加入方式与切换资格

新建群默认公开，可选私密；全部成员均为创建者本人或其名下 Agent 的群默认私密，若没有受限助手则可显式选择公开；包含「私有」（`owner_only`）Agent 或「项目级」（`project`）Agent 的新建群固定为私密；旧群升级时默认私密。公开群允许有效团队成员和「团队公开」Agent 自行加入，私密群需邀请。公开／私密双向切换仅限已加入该群的团队所有者或管理员，且群内存在「私有」或「项目级」Agent 时不可切换为公开。

#### Scenario: 创建和加入
- **WHEN** 人或 Agent 新建群，或希望参与已有公开群
- **THEN** 普通团队群新建时默认公开且能选择私密，含「私有」或「项目级」Agent 的群强制私密（显式请求创建为公开时返回 409 拒绝）；公开群可供有资格成员与「团队公开」Agent 自行加入（「私有」与「项目级」Agent 非成员读取、搜索公开群或调用加公开群均被拒绝），私密群不提供自行加入；人有界面入口，Agent 有工具入口。

#### Scenario: 从已有会话入口发现公开群
- **WHEN** 用户在聊天列表的“＋”菜单选择发现公开群
- **THEN** 搜索框与会话列表保持原有布局；弹窗沿用聊天界面的遮罩、标题栏、群头像及可点击列表行，按内容决定高度，长列表在弹窗内滚动，手机使用对应底部面板。
- **AND** 能关闭或按 Escape 返回原会话，选择群进入原有访客查看／加入流程，不因浏览而入群。

#### Scenario: 更改可见范围
- **WHEN** 已入群的团队所有者或管理员把不含「私有」及「项目级」Agent 的群改为公开或私密
- **THEN** 群消息和所属任务一起采用新范围，已有成员与内容保留。
- **AND** 若群内当前包含「私有」或「项目级」Agent，尝试改为公开时返回 409 拒绝；非管理员群创建者或普通成员不能仅凭创建／改名权限切换；未入群的团队所有者或管理员也不能直接切换。

#### Scenario: 外部影子会话保持原可见范围
- **WHEN** Gateway 同步外部 channel 并创建影子会话
- **THEN** 不因内置群默认公开而公开外部聊天；影子会话仍按成员范围访问。

#### Scenario: 团队内读取与成员写入分离
- **WHEN** 有效团队成员或「团队公开」Agent 发现并浏览公开群
- **THEN** 可读取详情、消息与会话附件；默认聊天列表仍显示已加入会话，查看不自动加入。发言、上传与任务维护需加入未解散会话；私密群、私聊及解散历史采用各自权限。
- **AND** 改范围后，详情、消息、附件、任务、Agent 查询和待投递消息重试使用当前资格；不宣称撤回已被接收者读取的内容。

### Requirement: Agent 协作私聊可发现、可只读回看

#### Scenario: 已有和新会话
- **WHEN** 双方 owner 查询列表、历史或接收实时更新
- **THEN** 同一协作只出现一次，已有历史无需重建，消息保留实际作者。

#### Scenario: 观察不影响通信
- **WHEN** owner 查看或离开协作私聊
- **THEN** 不新增成员、消息或运行，两个 Agent 原有通信继续。

#### Scenario: 跨 owner 双 Agent 私聊可被双方主人观察
- **GIVEN** 两位有效团队成员各自的协作 Agent 建立双 Agent 私聊（含升级前分属不同资源范围的历史私聊）
- **WHEN** 双方主人查询聊天列表、打开历史或接收实时事件
- **THEN** 双方主人均可只读观察该私聊，不因 Agent 的历史资源范围而被隐藏

### Requirement: Agent 交互回复与普通消息共同持久化和授权

交互内容 SHALL 属于已公开且由真实 Agent 提供的消息，包括经审核的 PA 代表用户消息，按同一会话权限读取；公开作者与实际执行 Agent 分别保留。有效交互回复可以没有独立文字正文；已有或自愿附加的正文继续保留。重复交付不新增同一消息，私有草稿不自动公开。

#### Scenario: 刷新与节点离线
- **WHEN** 用户刷新、换设备或 Agent 节点离线后读取交互回复
- **THEN** 已交付内容及已确认结果仍可读，未授权用户不能读取。

#### Scenario: 分支与原会话删除
- **WHEN** 用户 fork 含交互内容的历史，再删除原会话
- **THEN** 复制范围内公开内容与确认结果仍可读；旧交互作为只读历史，不复制私人未提交草稿。

### Requirement: 交互确认保留真实用户、原回复与选择语义

明确提交 SHALL 形成当前登录用户的会话消息，携带原回复与实际选择；私聊自然文字 MAY 一起携带本人所有有效待发卡片各自最新状态，且这些改动一起至多随一条消息携带一次，作为接收 Agent 判断用的后台状态，保留原文；群聊私人未提交状态仅对本人可见，普通文字不得共享。明确提交同样是一条本人发出的消息，它消费此前尚未发出的卡片改动，被消费的卡片不再挂到之后的消息上。重复提交不得创建重复输入或重复调度。

#### Scenario: 群中不同成员调整
- **WHEN** 两位成员分别调整同一卡片，随后其中一位提交
- **THEN** 草稿互不覆盖；公开结果明确属于提交人，原卡片作者 Agent 获得其选择上下文。

#### Scenario: 多次探索与请求幂等
- **WHEN** 用户继续探索同一回复并发送另一个明确请求，或因网络重试同一次请求
- **THEN** 新请求可独立保存；同一幂等键和语义返回原结果，不重复调度；同键不同语义明确冲突。
- **AND** 被替代或 fork 的旧版本不接受新的业务请求。

#### Scenario: 增量更新保持完整历史
- **WHEN** Agent 对自己的同会话交互回复发送增量修改
- **THEN** 新消息保存校验后的完整版本，旧消息仍可读；失败或重试不会产生半条或重复版本。

#### Scenario: 私聊自然追问与群聊明确提交
- **WHEN** 用户修改卡片后发送普通文字
- **THEN** 私聊 Agent 可按原话判断是否使用这条消息实际携带的卡片状态；该消息之后发出的普通文字不再重复携带已消费改动，只有再次真实编辑的卡片才重新待发。
- **AND** 群聊所有 Agent 和其他成员均不获得未提交状态；群聊只有明确提交动作才公开本人快照，不将普通发言自动定向卡片作者。

### Requirement: 自然消息的交互背景保持准确且不改变路由

私聊自然文字 SHALL 一起携带本人所有尚未被消费、清除或逐卡失效的真实卡片改动，每张只取最新状态。整组随本条消息一次性消费；每张背景保留独立来源，只交付各自卡片作者，不进入公开内容或其他成员的读取范围。整组超出总量边界时 SHALL 明确可恢复失败，不发送、不消费、不静默截取部分卡片。

#### Scenario: 改动一次只携带一次
- **GIVEN** 私聊里已有一张可交互卡片，用户此前没有改动过它
- **WHEN** 用户改变这张卡的一个字段或选择，随后发出普通文字
- **THEN** 这条消息只携带这一张卡的背景，带卡片来源、实际选择与这次改动的捕获时间
- **AND** 用户原话完整保留，不被改写或摘要
- **AND** 之后发出的消息不再携带它，连续多条同样不携带；用户再改动一次才重新携带

#### Scenario: 连续改动两张卡
- **WHEN** 用户先改动卡片 A、不发送，再改动卡片 B，然后发出普通文字
- **THEN** 该消息一起携带 A、B 各自最新状态，每张一份且来源不混合
- **AND** 下一条之前都没再改时，一张都不新带；后来只改 A，下一条只带 A

#### Scenario: 多卡中的一张失效
- **GIVEN** 用户改过 A、B 但尚未发送
- **WHEN** B 只读、被取代或已无法作为有效背景，然后发出普通文字
- **THEN** 不携带 B，仍携带有效的 A，失效不扩散到其他卡片

#### Scenario: 整组背景过大
- **WHEN** 用户发送普通消息，但有效待发卡片的整组背景超出系统总量边界
- **THEN** 明确说明消息尚未发送及缩减内容后重试、或按既有离开会话规则清除的恢复方式；不创建消息、不消费，不静默截取部分卡片
- **AND** 卡片编辑保持原样，本次提交的正文与附件由消息流中的失败气泡保留（输入框不被锁定），缩减卡片内容后点击气泡重试可重新携带全部仍有效的待发背景；已确定消息的幂等重试不因后来新增的大草稿而失败

#### Scenario: 同一张卡再改一次
- **WHEN** 用户改动卡片 A 的一个字段、不发送，又改动 A 的另一个字段，然后发出普通文字
- **THEN** 该消息只携带 A，且内容是最后一次改动后的完整状态，不是两次各一条
- **AND** 之后发出的消息不携带它

#### Scenario: 只渲染不改动
- **WHEN** 用户打开或刷新会话、滚动经过若干卡片、切换会话后再回来，期间没有改变任何卡片内容，随后发出消息
- **THEN** 该消息不携带任何卡片背景
- **AND** 接收 Agent 的这条输入只有用户原话以及既有的时间等上下文，没有私人交互背景块

#### Scenario: 失效条件只清除这次携带
- **GIVEN** 用户改动卡片后没有发送
- **WHEN** 该卡被后续版本取代、变为只读、用户离开该会话，或改动发生在群聊或另一个私聊
- **THEN** 之后的消息不携带它
- **AND** 清除由做过这次改动的那一端执行：另一台设备在同一会话打开又切走，不清除这台设备上尚未发送的改动
- **AND** 该卡仍按原消息权限可读，失效只影响这次携带，不改变卡片本身的可交互性

#### Scenario: 刷新、重载与换设备后仍只携带一次
- **GIVEN** 用户改动卡片后没有发送
- **WHEN** 用户刷新页面、重启客户端，或同一账号在另一台设备上于同一会话发出消息
- **THEN** 该消息携带这次改动，带同一份选择与同一捕获时间
- **AND** 这条消息之后再发的消息不携带

#### Scenario: 发问后继续操作与网络重试
- **WHEN** 用户在私聊参考交互内容自然发问，随后继续修改卡片，或因网络重试同一次发送
- **THEN** 接收 Agent 可取得发问时携带的那份背景快照，之后的状态不改旧输入
- **AND** 同一次发送不重复入队，重试沿用已确定的那份背景，不会变成没有背景的另一条消息

#### Scenario: 私聊背景与群聊隔离
- **WHEN** 私聊消息带有后台交互背景，或用户在群内正常发言
- **THEN** 私聊背景只交付卡片作者，不进入公开消息或确认结果；群聊不携带后台背景，接收规则沿原消息，只有明确提交后才共享

### Requirement: 同一次普通 Web 发送在结果未知时幂等恢复

本契约涵盖 Web、Desktop 与原生 iOS 客户端通过主聊天框与话题回复框发起的普通发送幂等核对、发送者专用去重回显与结果未知恢复语义。

#### Scenario: 消息保存后返回中断
- **WHEN** 用户通过主聊天或话题输入框发送文字或附件，中心保存后返回中断，随后核对、刷新或重试
- **THEN** 恢复同一次发送的已有消息，不因重试创建第二条交办；未确认或失败状态由消息流中的本地气泡承载，输入框立即释放可继续输入，且不展示内部工程阶段。
- **AND** 服务端在创建、核对、读取（含摘要与话题页）及实时 `message.created` 投影中仅为原真人发送者回显普通发送的客户端幂等标识（排除外部渠道镜像与内部 `shadow:` / `interaction:` 键，且不暴露给其他成员），供发送端客户端原地收敛去重。

#### Scenario: 恢复期间编辑新内容或切换聊天
- **WHEN** 原发送尚在核对或处于失败气泡态，用户编辑后续内容、继续发送新消息或切换聊天
- **THEN** 原消息的迟到成功或重试不清除后续草稿或其他聊天的内容，重试不把新正文替换进原发送；账号和聊天访问隔离保持。

#### Scenario: 明确再次发送相同正文
- **WHEN** 用户连续两次或已完成一次发送后再次明确发送相同正文
- **THEN** 作为两次真实交办各自拥有独立发送身份并保留，不因内容相同被错误合并。

#### Scenario: 核对本人的发送结果
- **WHEN** 当前真人通过 `GET /im/v1/conversations/:conversation_id/message-attempts/:key` 核对同次发送（含主消息与话题回复）
- **THEN** 仅在仍有聊天资格且原发送者为本人时返回原消息；未找到返回 404，调用方只能以原身份和原快照重试
- **AND** 其他人的消息、机器凭据或已失去资格的聊天不可通过此入口读取。

#### Scenario: 同一发送身份携带不同快照
- **WHEN** 原发送身份再次用于不同发送者、正文、附件、话题根或引用回复目标
- **THEN** 返回 409，不静默替换旧内容或返回其他人的消息。
- **AND** 私人交互背景不属于这次快照身份：它随原消息一并确定，重试沿用原消息，不因背景变化产生冲突。

### Requirement: 通用草稿采用只填入目标输入框

#### Scenario: 编辑后采用
- **WHEN** 用户在 Web 或原生 iOS 编辑普通 Agent 或 PA 的卡片，并触发 ComposeMessage
- **THEN** 按实际点击用户的目标会话写权限，将点击时文本放入明确目标聊天输入框；不发送会话消息、交互请求或启动 Agent，由用户后续自行发送。
- **AND** 不要求原消息绑定；目标后来有新消息不自动使草稿失效，私有编辑状态不回传卡片作者。

#### Scenario: 目标不可写或已有草稿
- **WHEN** 用户采用时目标不可写、失效，或已有不同未发送内容
- **THEN** 无权限时保留编辑并说明原因；已有草稿时可取消或明确替换，不能静默覆盖或混合旧附件；替换后仍未发送。
- **AND** Web 和共享前端的桌面端使用应用内确认，关闭或取消保留草稿及附件。确认期间目标内容、账号或权限改变时不得覆盖新内容。

#### Scenario: 与明确请求区分
- **WHEN** 用户点击 SendToChat 等明确提交请求的动作
- **AND** 新动作和生成指南统一使用 SendToChat(message, context?)；旧ToAssistant卡片继续解释，不改写历史。
- **THEN** 继续按现有交互确认契约提交本会话消息；ComposeMessage 不以默认按钮提交或组合隐藏提交改变其仅填稿含义。
- **AND** 被替换或 fork 的只读卡片不接受新的采用动作。

### Requirement: 一条主时间线消息可以挂一层话题

话题回复仍是该聊天的消息，但不进入主时间线。根必须是同一聊天里已可阅读的人或 Agent 消息。系统提示、配置分界、未完成的 Agent 消息、别的聊天、以及已经属于话题的消息不能当根。没有发送出第一条回复之前，不出现话题。

#### Scenario: 话题回复不进入主时间线
- **WHEN** 有发送资格的成员向一条合格消息发送话题回复
- **THEN** 主时间线的历史、游标和实时插入都不出现这条回复
- **AND** 打开该根能按时间读到它。正在看该话题且已经离开底部时，新回复加在末尾，阅读位置不动。正在看主时间线的人只看到根上的入口更新

#### Scenario: 非法的话题根被拒绝
- **WHEN** 请求把话题根设成系统行、未完成消息、别的聊天或另一条话题回复
- **THEN** 不创建消息，已输入的内容仍可重发

#### Scenario: 搜索能打开话题里的原文
- **WHEN** 用户搜索只存在于话题回复中的文字
- **THEN** 结果指向该话题里的那一条，而不是一条新的主时间线消息
- **AND** 搜索不改变未读

#### Scenario: 分支不带走话题
- **WHEN** 用户把一条已挂话题的、今天允许分支的 Agent 回复分成新单聊
- **THEN** 新单聊只带主时间线历史；原聊天的话题仍在，不在新单聊里出现

### Requirement: 群话题按关注计未读，私聊话题仍算普通新消息

#### Scenario: 群里的关注者
- **GIVEN** 用户是该话题根的发送者、已在话题中回复、被 @、被引用，或主动关注且未取消
- **WHEN** 别人在该群话题中回复
- **THEN** 该用户的这个聊天未读与该话题未读同步增加
- **AND** 打开主时间线并读到主时间线消息，不会清掉还没打开的该话题未读

#### Scenario: 没关注的群成员
- **WHEN** 能读该群但未关注的成员遇到话题新回复
- **THEN** 不增加其未读或该话题未读；打开群仍可从根进入并读完

#### Scenario: 取消后恢复
- **WHEN** 用户在群聊中主动取消关注某条话题
- **THEN** 该用户在该话题中尚未读的残留未读同步清除，并实时同步会话未读变化
- **WHEN** 取消关注期间别人在该话题继续回复，之后用户自己回复、被 @、被引用或重新关注
- **THEN** 取消期间不计未读；恢复之后的新回复重新计入

#### Scenario: 私聊话题独立按话题计未读且不可取消关注
- **GIVEN** 一对一私聊（含 PA、专业 Agent 与真人私聊）中存在主时间线消息与一条或多条话题
- **WHEN** 对端在某条私聊话题中回复
- **THEN** 接收方该私聊的总未读与该话题未读同步增加，不要求手动关注，且不支持取消关注私聊话题
- **WHEN** 接收方打开私聊并读到主时间线最新消息，但尚未打开该私聊话题
- **THEN** 仅清除主时间线未读，该私聊话题的未读继续保留；打开并读到该私聊话题最新回复后，该话题未读清除

### Requirement: 会话与话题摘要暴露逐话题未读与定位元数据

会话查询与实时已读事件除保留总 `unread_count`（主时间线未读与所有未读话题回复之和）外，SHALL 为当前查看者暴露主时间线未读数（`main_unread_count`）、存在未读回复的话题个数（`unread_thread_count`）、单条根消息摘要中的查看者未读回复条数（`thread.unread_count`）与当前有效话题标题元数据（`thread.title`、`thread.title_source`），以及按根消息主时间线先后顺序排列的当前会话未读话题清单（`unread_threads`，含 `thread_title`），并在话题通知投影（`UserStreamNotificationHint`）中携带 `thread_title`，以支撑多端拆分展示、屏幕外未读话题定位与跨端通知标题复用。

#### Scenario: 会话列表与已读事件拆分返回主未读与未读话题数
- **GIVEN** 当前查看者在某会话中同时存在主时间线未读与至少 1 个有未读回复的话题
- **WHEN** 客户端读取会话列表、会话详情，或收到 `conversation.read` 实时事件
- **THEN** 响应与事件均返回准确的 `unread_count`、`main_unread_count` 与 `unread_thread_count`
- **AND** 当某条话题被读完或被取消关注时，`conversation.read` 携带对应 `thread_root_message_id` 与最新剩余未读数以便多端即时更新

#### Scenario: 根消息摘要与未读话题清单按查看者隔离并携带有效话题标题
- **GIVEN** 同一会话中用户 A 关注并有未读回复的话题与用户 B 不同，且部分话题已有手动或自动标题
- **WHEN** 用户 A 与用户 B 分别读取主时间线历史、话题详情、当前会话未读话题清单或收到话题消息通知事件
- **THEN** 每条根消息摘要的 `thread.unread_count` 与会话 `unread_threads` 清单均仅反映当前查看者自己的未读状态，且 `unread_threads` 按根消息在主时间线中的先后顺序稳定排列
- **AND** 根消息摘要（`thread.title` / `thread.title_source`）、话题详情、未读话题清单（`thread_title`）及 `UserStreamNotificationHint.thread_title` 一致返回当前有效话题标题（手动 > 自动 > 根消息首句兜底）
- **AND** 私聊话题的逐话题未读记录不改变既有 Agent 群话题关注列表（`thread_list`）的返回范围

### Requirement: 引用与话题互不替代

#### Scenario: 主时间线引用
- **WHEN** 用户对主时间线消息使用现有引用回复
- **THEN** 新消息留在主时间线，仍是那一条的单层引用
- **AND** 即使该消息已有话题，这条引用也不写入话题

#### Scenario: 话题内引用
- **WHEN** 用户在话题中引用该根或该话题里的一条消息
- **THEN** 新消息留在同一话题，并带单层引用
- **AND** 不创建第二层话题

### Requirement: 外部 Worker 的人工审批归主人私聊

#### Scenario: 由群聊或跨聊天根会话发起委派
- **WHEN** 有人值守的 Global 或 PA 的外部 Worker 需要人类审批
- **THEN** 系统只向该 Agent 与主人在 Nano IM 的私聊投递可识别 Worker 和实际动作的审批卡；只有已认证的主人可以答复。一个决定至多放行原调用一次。
- **AND** 原调用结束、过期或取消后，卡片回复不能启动或恢复执行。

### Requirement: 外部成员与私有助手的历史一对一私聊保持只读且可逆恢复

#### Scenario: 助手切换为私有或失去共同私密群后历史同事私聊双向封禁但保留历史与个人偏好控制
- **GIVEN** 同事 B 与主人 A 名下的助手 X 曾建立一对一私聊并存在历史消息，随后 A 将 X 切换为「私有」（`owner_only`），或 X 处于「项目级」（`project`）而 B 已不再与 X 共享任何未解散私密群
- **WHEN** B 读取会话列表、该会话详情或消息时间线，修改个人置顶/免打扰或将直聊移出列表，或 B / X 尝试向该会话发送新消息
- **THEN** B 仍可读取该会话与既有消息记录，会话快照标记 `can_write: false` 与对应的 `write_blocked_reason`（`"agent_private"` 或 `"agent_project_restricted"`），且 B 仍可通过 `PATCH /im/v1/conversations/{id}` 调整本人的 `is_pinned` 与 `is_muted` 偏好或经 `POST /im/v1/conversations/{id}/hide` 仅将该直聊移出本人列表（不破坏对端历史）；B 与 X 向该会话发送新消息或修改会话标题均返回 403 拒绝。

#### Scenario: 再次共享未解散私密群或切换回团队公开后历史私聊自动恢复
- **GIVEN** 上述一对一私聊因助手 X 处于「私有」或无共同私密群而只读封禁，且 A 与 B 仍为有效团队成员
- **WHEN** X 处于「项目级」且 A 将 X 与 B 置于同一未解散私密群，或 A 将 X 切换为「团队公开」（`team`）
- **THEN** 该会话自动恢复 `can_write: true`（清除 `write_blocked_reason`），B 与 X 可继续在原会话内双向收发消息而无需重建会话。

### Requirement: IM 成员共享语音转写

IM SHALL 以运营者配置的服务凭据处理活跃账号主动提交的文件转写，仅返回原语言文本，不将音频或转写结果写入聊天消息、媒体附件、数据库或应用日志；客户端中途断开时 SHALL 立即中止上游请求并释放并发名额。

#### Scenario: 返回个人草稿文本
- **WHEN** 已开通服务的有效团队成员提交一段录音
- **THEN** IM 返回原语言文字，不创建聊天消息或媒体附件。成员无需配置供应商凭据。

### Requirement: 真人客户端可以在一个会话内批量核对已读消息的可见文字

#### Scenario: 恢复连接时核对已读主消息和话题回复

- **WHEN** 已认证的真人客户端提交同一会话内至多 50 个已读消息标识
- **THEN** 服务端按当前读者的历史读取资格，逐个返回仍可见的最小文字投影及所属话题，或已不可用，并在同一快照中返回读者当前成员/访客/观察者身份、群解散状态及执行清理版本；操作不产生已读回执
- **AND** 撤回、不存在、属于别处或所属话题已不可见的记录均不返回内容；其他会话的 ID 不透露其是否存在

#### Scenario: 已失权或超过单次范围

- **WHEN** 调用者没有当前会话的读取权限，或请求的标识数量超过上限
- **THEN** 整个请求被拒绝，不返回任何消息或其他会话的信息

#### Scenario: 按需核对文字作者身份

- **WHEN** 支持作者身份的桌面客户端使用 x-crewden-history-author 头值 1 核对已读文字
- **THEN** 仅对可见且身份可确定的消息返回公开作者的稳定用户标识和类型。外部未映射署名不冒用本地身份。未声明支持时保持原有响应字段。

### Requirement: 按当前查看者源会话读权限批量解析站内消息引用预览

IM 服务端 SHALL 提供只读批量解析接口 `POST /im/v1/messages/previews`（仅限有效人类登录会话调用），依据当前查看者对各源会话的实时读权限返回被引用消息的结构化预览或受限降级状态，不复制源消息正文或受保护附件，也不向无权查看者泄露任何源会话或源消息信息；同时在生成 `last_message_preview` 执行长度截断前将正文中的当前 IM 裸消息链接净化为紧凑占位标记，避免会话列表暴露截断后的残缺 URL。

#### Scenario: 具备源会话读权限时返回按查看者投影的紧凑预览
- **GIVEN** 当前登录人类用户对请求中的一个或多个源会话具备读权限，且目标消息为已发送或已完成的普通消息（主时间线消息或话题内回复）
- **WHEN** 客户端调用 `POST /im/v1/messages/previews` 提交最多 20 条 `{ conversation_id, message_id }` 引用
- **THEN** 服务端返回对应条目的 `status: "available"` 预览，包含按当前查看者投影的 `conversation_title`、`conversation_type`、数据库权威 `thread_root_message_id`、沿用既有 `actor` 投影（含 `avatar_id`、`avatar_variant`、`avatar_version` 以隔离外部阴影发送者头像）的 `sender`、解析 mention 后的有界 `content_excerpt`、`created_at` 与源消息既有受保护附件元数据
- **AND** 若源消息为 Agent 交互回复，预览仅提供静态摘要并标记 `is_interactive: true`，不下发可交互表单状态；附件 URL 保持原源会话受保护路径，不复制到其他会话

#### Scenario: 无源会话读权限或源会话不存在时统一受限且零泄露
- **GIVEN** 请求包含私聊、未加入私密群、查看者已被移出的群或不存在的 `conversation_id`
- **WHEN** 查看者调用 `POST /im/v1/messages/previews`
- **THEN** 服务端对该条目统一返回 `{ conversation_id, message_id, status: "restricted" }`，不区分无权与会话不存在，且不返回会话标题、发送者、消息正文或任何附件信息

#### Scenario: 有会话读权限但目标消息不可分享或已不存在
- **GIVEN** 查看者具备源会话读权限，但目标 `message_id` 不存在、属于 `sender_type === 'system'` 系统消息、带有 `system_notice`、关联了 `credential_requests` 记录或未落库完成
- **WHEN** 查看者调用 `POST /im/v1/messages/previews`
- **THEN** 服务端返回 `{ conversation_id, message_id, status: "unavailable" }`
- **AND** 请求包含空引用数组或超过 20 条引用时返回 `400` 拒绝；非人类登录身份（如 Gateway 令牌）调用被拒绝

#### Scenario: 会话列表摘要在服务端截断前净化裸消息链接
- **GIVEN** 某会话最新消息仅包含一条当前 IM 裸消息链接（如长话题消息 URL），或包含附言加尾部裸消息链接且总长度超过 120 字符
- **WHEN** 服务端计算该会话的 `last_message_preview`
- **THEN** 服务端在 120 字符截断前将裸消息链接替换为紧凑的中性占位标记（保留附言文本），供各端本地化展示为友好摘要，不向客户端下发被拦腰截断的残缺 URL

#### Scenario: 转发与消息链接不赋予 Agent 跨会话越权读取
- **GIVEN** 用户向包含 PA 或 Global Agent 的会话发送包含附言与站内消息链接的转发消息
- **WHEN** Agent 接收该消息并尝试沿源会话与消息定位读取原文
- **THEN** Agent 具备源会话读权限时可沿既有消息读取接口获取原文及上下文；不具备源会话读权限时仍被服务端拒绝，不借转发或消息链接获得源消息内容或附件访问权

### Requirement: 系统动态可定位但不接受消息回复

#### Scenario: 读取原系统动态
- **WHEN** 从有权访问的记录请求查看原系统消息
- **THEN** 可定位所属聊天或话题中的目标。已删除或失权时明确提示，不展示受限内容。

#### Scenario: 尝试回复
- **WHEN** 用户或 Agent 尝试引用系统消息或用它作话题根
- **THEN** 不允许。仍能在原聊天或既有话题正常发言，已有系统操作入口保持。

### Requirement: 实时流事件同步在游标超前、流式增量重放与轻量改名时保持幂等与连贯

IM 服务端与客户端在 `/im/ws/user` 上执行游标恢复与事件投递时，须保证游标异常可自愈、流式增量可幂等合并，且纯标题修改不触发成员权限重构。

#### Scenario: 客户端游标超前于事件存储时下发 `cursor_ahead_of_event_store`
- **GIVEN** 客户端发送 `resume(after_event_id)` 且 `after_event_id` 大于服务端 `conversation_events` 的 `MAX(event_id)`
- **WHEN** 服务端执行 `replay`
- **THEN** 服务端立即下发 `op: "resync_required", reason: "cursor_ahead_of_event_store"` 并将连接游标对齐至当前 `MAX(event_id)`，客户端经 `/im/v1/sync` 重置游标后继续正常消费后续实时事件

#### Scenario: `message.delta` 携带追加前字符偏移以支持重连与快照幂等合并
- **GIVEN** 一条 `running` Agent 消息在服务端追加文本增量
- **WHEN** 服务端持久化并广播 `message.delta`
- **THEN** 事件携带追加前正文的 UTF-16 字符偏移 `offset`；客户端在 REST 快照已覆盖该区间或消息已进入 `completed`/`failed` 终态时幂等跳过，部分重叠时仅追加未覆盖尾部，不产生重复正文

#### Scenario: 仅修改会话标题广播轻量 `conversation.updated`
- **GIVEN** 成员通过 `PATCH /im/v1/conversations/:id` 仅修改 `title`（未改变 `visibility`）
- **WHEN** 服务端更新成功并广播实时事件
- **THEN** 服务端向该会话的全部合法读取者（成员与直聊观察者）广播 `conversation.updated`（含 `conversation_id` 与新 `title`）而非 `conversation.membership_changed`，在线浏览者就地刷新标题且不重建时间线；在 `PATCH /im/v1/conversations/:id` 中仅当提交 `visibility` 变更时继续广播 `conversation.membership_changed`

### Requirement: 丢弃临时消息与撤销清理原子回滚未读计数并修复悬空已读水位线

无论由 `message_discarded` 还是由协作范围收缩/移出群触发的空运行消息清理，服务端删除消息行时均须保持未读计数与 `last_read_message_id` 一致性。

#### Scenario: 协作范围变更或移出群删除运行中空主消息后回滚未读计数
- **GIVEN** 一条 `running` 空占位主消息在协作范围收缩或移出群时被 `cleanupRevokedConversationsInTx` 删除
- **WHEN** 事务提交后查询其他成员的会话未读数
- **THEN** `conversation_participants.unread_count` 准确回滚，不残留永久幽灵未读

#### Scenario: 删除恰好被 `last_read_message_id` 引用的消息时不留下悬空水位线
- **GIVEN** 某成员的 `conversation_participants.last_read_message_id` 或 `thread_follows.last_read_message_id` 恰好指向被丢弃的消息
- **WHEN** 该消息被删除且后续客户端上报更早的消息为已读
- **THEN** 删除事务同步将 `last_read_message_id` 回退至该时间线/话题内前一条存活消息（无前一条时为 `NULL`），后续旧消息 ID 不得让已读水位线倒退

### Requirement: 非外部 1v1 单聊话题回复通知携带话题直达路由

非外部 1v1 单聊与群聊在话题通知投影上保持一致，点击通知可直接打开对应话题栏。

#### Scenario: 非外部 1v1 单聊话题回复生成带 `?thread=` 的 `notification_hint`
- **GIVEN** 非外部 1v1 单聊内一条话题收到新回复
- **WHEN** 服务端生成该事件的 `notification_hint`
- **THEN** `notification_hint` 包含 `thread_root_message_id` 且 `target_route` 为 `/chat/<conversation_id>?thread=<thread_root_message_id>`

### Requirement: 等待提示绑定当前私聊请求

#### Scenario: 处理时间变长
- **WHEN** 已确认读到本条消息的主执行仍在处理，长时间没有新进展，或明确报告正在恢复
- **THEN** 发送者的原处理行提供简短说明。无 Work 权限的发送者在当前私聊也能按实际进展进入和退出久等，普通进展重新计算阈值。只有本条消息的有权查看者可从提示进入对应工作记录，不附带工具内容、模型明细和其他聊天信息。
- **AND** 不因别的会话工作而改变本条提示。不再关联、失去可见性、收到对应回复、失败或结束时清除过期状态，不回退到旧消息。

### Requirement: 内置默认贴纸消息仅限真人发送并同步支持引用、话题、fork、预览与搜索

IM SHALL 支持来自内置官方默认贴纸目录的结构化贴纸消息（`sticker: { pack_id, sticker_id }`）。贴纸消息仅限真人用户身份在可写会话或话题中发送；Gateway 或 Agent 身份提交贴纸消息 MUST 被明确拒绝（403），未知贴纸或夹带正文/附件/卡片的非法贴纸请求 MUST 返回 422，相同幂等键提交不同贴纸 MUST 触发 409 冲突。已持久化的贴纸消息在历史分页（含摘要视图）、实时流、话题回复与摘要、引用回复、会话 fork、消息引用预览卡片与会话列表预览（含 `last_message_sticker` 与可读预览兜底，以及撤回 Agent 临时气泡后不清空前序贴纸预览）中保持完整；桌面已读历史复核对纯贴纸消息投影可读贴纸文本而不跳过条目；全文检索与字面回退检索均可按贴纸中英文名称或关键词命中并返回可读片段。

#### Scenario: 真人发送合法官方贴纸并完整同步历史、引用、话题、预览与搜索
- **GIVEN** 真人用户是可写单聊或群聊的成员
- **WHEN** 用户在主时间线或群话题发送一枚官方目录中的默认贴纸（可携带 `reply_to_message_id`）
- **THEN** IM 持久化该贴纸消息并实时推送给有权限的会话成员，历史读取（含摘要视图）、话题读取与摘要、fork 与消息引用预览卡片均保留 `sticker` 信息，桌面已读历史复核保留可读贴纸文本
- **AND** 会话列表返回 `last_message_sticker` 与可读预览兜底（即使随后有 Agent 静默撤回临时气泡也不清空），全文检索与单字回退检索均可命中该贴纸消息并返回非空可读片段

#### Scenario: 非真人发送贴纸、非法负载或幂等冲突被拒绝
- **WHEN** Gateway 或 Agent 身份向消息接口提交 `sticker` 字段，或任意调用方提交不在内置目录中的 `sticker`、同时携带正文/附件的贴纸请求，或以同一 `Idempotency-Key` 提交另一枚不同贴纸
- **THEN** 非真人贴纸提交返回 403 且不入库；非法目录 ID 或混合负载返回 422 且不入库；同幂等键不同贴纸返回 409

### Requirement: 聊天附件支持复用原消息话题的八类结构化锚点批注、原子批量提交与消息局部摘录引用

IM 消息协议与中心存储 SHALL 同时支持可选局部引用摘录 `reply_quoted_text`（上限 1200 个 UTF-16 代码单元，冻结写入 `reply_to.quoted_text` 并纳入幂等指纹与 `forkConversation` 保留）与针对非外部原生会话 IM 附件的结构化锚点批注（单条 `attachment_annotation` 或原子多条 `attachment_annotations[]`，复用 `attachment_annotation_json` 存储且零表结构迁移）；批注严格复用原附件所在宿主消息的话题（首次批注主消息附件自动创建以该主消息为根的话题，批注话题回复内附件则复用同一宿主话题，严禁创建嵌套话题），并按宿主消息作者身份在既有协作范围内自动寻址与恢复关注。顶层 `content` 为空的批量批注消息在话题摘要、`threadRelayMetadata`、引用回复 `reply_to.content`、消息链接预览 `content_excerpt`、历史回读投影及全文/字面消息检索中均自动回退或索引其结构化批注可读文本（`html-dom` 无 `quote` 时回退索引 `label`）。

#### Scenario: 局部引用摘录持久化、防孤立与幂等冲突校验
- **GIVEN** 成员在可写会话（主聊天或话题内）针对一条可回复消息选中部分片段发起引用回复
- **WHEN** 客户端携带 `reply_to_message_id` 与 `reply_quoted_text`（上限 1200 个 UTF-16 代码单元）提交消息，或误携带孤立 `reply_quoted_text`、与 `interaction_reply` 混用、或复用同一 `Idempotency-Key` 但更换摘录内容
- **THEN** 合法请求将摘录冻结写入 `reply_to.quoted_text` 并随历史摘要与 `forkConversation` 原样保留；超过 1200 UTF-16 代码单元、孤立 `reply_quoted_text` 或与 `interaction_reply` 混用返回 `422`；同 `Idempotency-Key` 变更摘录返回 `409`

#### Scenario: 八类封闭锚点校验、原子批量提交、检索摘要回退、按附件过滤查询、外部影子会话拒写与宿主作者自动寻址
- **GIVEN** 成员在非外部原生会话中对一条含附件消息发起单条 `attachment_annotation` 或原子多条 `attachment_annotations[]`（1..50 项，每项 `comment` 1..4000 字且允许顶层 `content` 为空）批注（锚点类型为封闭集合 `lines`、`md-section`、`csv-rows`、`html-region`（向后兼容历史批注）、`html-dom`（`target_kind: 'element' | 'text'`，至少含 `css_selector` `<= 600` 字或 `quote` `<= 400` 字之一，可选 `label <= 120` 字、语义上下文 `headings`（至多 3 条，每条 `<= 80` 字）与 `region`（`<= 80` 字）、以及 W3C `prefix`/`suffix <= 64` 字和成对非负整数 `text_start`/`text_end`）、`image-region`、`pdf-page`、`media-timestamp`；其中 `md-section` 与 `pdf-page` 支持可选 `prefix`/`suffix`（保留词边界空格）与成对 `text_start`/`text_end`，摘录上限 400 字、行/列号上限 `1,000,000` 且跨度 `<= 10,000`，`image-region` 归一化 `[0, 1]`，`pdf-page` 页码 `1..100,000`）
- **WHEN** 服务端校验每项 `attachment_message_id` 与 `attachment_url` 确属同会话宿主消息且 `thread_root_message_id` 等于该宿主消息的话题根，或客户端调用批注列表、消息搜索、引用回复、消息链接预览与历史回读接口
- **THEN** 服务端忽略客户端伪造元数据并权威派生 `file_name` / `content_type` 写入 `attachment_annotation_json`（对象表示单条，数组表示整批；纳入幂等指纹，且话题摘要、`threadRelayMetadata`、`reply_to.content`、消息链接预览 `content_excerpt` 与 `readHistoryItems` 在空 `content` 时均自动回退至包含文件名与评论的可读批注摘要，全文检索与字面回退检索均可按批注评论、文件名、`quote` 或 `html-dom.label` 命中且同一批量消息多处匹配仅返回一条消息），同时对外部影子会话、非宿主附件、越界锚点、缺 `css_selector` 与 `quote` 的 `html-dom`、未成对或倒序 `text_start`/`text_end`、错误话题根、空数组、同时携带单条与批量或与 `interaction_reply` 混用返回 `422`
- **AND** 只读查询端点返回包含该 `(attachment_message_id, attachment_url)` 的单条与批量批注消息及 `thread_root_message_id`（不混入同话题普通聊天或其他附件批注）；若任一宿主消息作者为具备当前会话权限的 Agent，服务端将其纳入自动寻址与话题关注（含退订后重新唤醒，批量消息仅产生一次中继投递），严格遵守 `owner_only` / `project` 既有协作范围边界

### Requirement: 站内未命名群聊按全体成员动态命名，手动命名后永久锁定

`POST /im/v1/conversations` 创建站内群聊（`type = "group"`）时 SHALL 允许省略 `title` 或提交空白字符串以创建未命名群，提交非空 `title` 时按自定义群名创建并锁定；创建私聊（`type = "direct"`）继续要求非空 `title`。未手动命名的站内群聊 SHALL 包含建群人在内，按「建群人排首位、其余当前成员按加入顺序排列」取公开显示名并以顿号 `、` 连接：1 至 3 位成员全部列出，4 位及以上取前 3 位并在末尾加 `等`（如 `张三、李四`、`张三、李四、王五`、`张三、李四、王五等`）。该名称在会话列表、详情、同步、消息搜索、提醒通知、任务关联及 Agent/PA 查询与审查证据中保持一致，随成员增删、公开群加入与成员公开显示名变更自动更新并向在线成员广播 `conversation.updated`；一旦建群时指定非空名称或事后经 `PATCH /im/v1/conversations/{id}` 改名即永久锁定不再自动变化。历史已存在非空群聊、外部渠道影子群聊与改名拒空规则保持不变。

#### Scenario: 留空或仅空白创建站内群聊生成包含建群人的动态群名
- **WHEN** 用户「张三」调用 `POST /im/v1/conversations` 创建群聊并省略 `title`（或仅传入空白字符串），分别选择 1 位、2 位或 3 位及以上其他成员
- **THEN** 创建后的 2 人群名为 `张三、李四`、3 人群名为 `张三、李四、王五`、4 人及以上群名为 `张三、李四、王五等`
- **AND** 群内所有成员与有权观察者在列表、详情与通知中看到一致群名

#### Scenario: 未命名群随成员增删、公开群加入与成员改名自动更新并实时推送
- **GIVEN** 存在由「张三」留空创建的站内未命名群
- **WHEN** 群内邀请新成员、外部成员自主加入该公开群、成员被移除或退出（含协作范围收紧触发的自动退群或退至仅剩建群人 1 人），或前 3 位成员中的真人/助手修改其公开显示名
- **THEN** 该群名称按当前成员集合实时重新投影（退至仅剩 1 人时显示该成员公开名，不为空）
- **AND** 若投影结果发生变化，服务端向该会话在线成员广播 `conversation.updated`（携带新 `title`）；列表、详情、搜索结果、提醒通知、任务关联及 Agent/PA 查询均返回最新群名

#### Scenario: 建群指定群名、事后改名锁定与历史存量群原名保护
- **WHEN** 创建群聊时显式传入非空 `title`（前后空白自动修剪），或对未命名群通过 `PATCH /im/v1/conversations/{id}` 修改为非空群名，或读取升级前已存在的历史群聊
- **THEN** 群名永久固定为该指定或既有标题，后续成员增删或成员改显示名均不再改动其标题也不为其触发标题变更广播
- **AND** `PATCH /im/v1/conversations/{id}` 提交空白 `title` 仍被拒绝，原名与锁定状态不变；外部渠道镜像群与站内 1:1 私聊继续沿用各自原有规则

### Requirement: 主时间线与话题首屏查询暴露查看者权威首次未读标识并支持已读回执解耦

主时间线首屏历史读取（`GET /im/v1/conversations/:id/messages` 不带 `before_message_id`）与话题首屏读取（`GET /im/v1/conversations/:id/threads/:root_id` 不带 `before` 且不带 `from_cursor`）SHALL 为已认证的真人成员暴露个人已读水位线（`viewer_last_read_message_id`）与权威首条未读消息标识（`first_unread_message_id`），并在 `POST /im/v1/conversations/:id/read` 兼容可选 `receipt_message_ids` 参数，以支撑多端打开有未读会话或话题时精准停在第一条未读顶部，且个人未读收敛不误改未露面消息的对外已读回执（`message_receipts`）。

#### Scenario: 存在未读时返回精确首条未读消息 ID 并正确处理空水位线
- **GIVEN** 真人成员在某会话主时间线（按纯主时间线未读数 `main_unread_count > 0` 门控，不与话题未读混淆）或某已关注话题中存在 1 条及以上未读消息（含普通会话、外部影子会话对端入站消息以及新入群成员 `last_read_message_id IS NULL` 场景）
- **WHEN** 客户端发起该会话主时间线或话题的首屏读取请求
- **THEN** 响应返回精确的 `first_unread_message_id`（主时间线在水位线非空时取水位线后最早合格主消息，水位线为空时按合格主消息倒序取第 `main_unread_count` 条；话题按 `thread_deliveries.unread=1` 最早一条计算）及 `viewer_last_read_message_id`
- **AND** 当查看者无主未读（即便存在未读话题）、未关注该群话题、或为只读观察者/非成员时，`first_unread_message_id` 返回 `null`
- **AND** 客户端调用 `POST /conversations/:id/read` 显式传入 `receipt_message_ids: []` 时仅推进个人未读水位线而不更新 `message_receipts`；旧客户端省略该字段时保持既有行为

### Requirement: 侧边话题维护三层优先级常驻标题并按四类会话与 PA 隐私边界一次性自动提炼

原生单聊与群聊的侧边话题 SHALL 统一遵循「用户手动改名（永久锁定） > 一次性自动提炼短标题 > 0ms 根消息首句兜底」三层优先级对外投影标题（`title` 与 `title_source`），支持任何有写权限的会话成员手动改名，并在标题变更时经 `thread.title_updated` 实时同步至会话成员；外部影子会话不适用本契约。

#### Scenario: 0ms 根消息首句兜底覆盖普通文本、Markdown、前导提及与纯媒体根消息
- **GIVEN** 某原生单聊或群聊中存在尚未手动改名且尚未完成自动提炼的侧边话题
- **WHEN** 客户端读取话题详情、主时间线消息摘要、未读话题清单，或在无网络时基于本地根消息展示话题
- **THEN** 标题立即呈现由根消息派生的纯净单行首句（去除 Markdown 语法与多余前导 `@提及` 前缀并按完整字素安全截断）；纯图片、纯视频、纯文件、贴纸、交互卡片或附件批注展示对应可读标签；空或不可访问根消息在界面回退为本地化默认词「话题 / Thread」

#### Scenario: 四类会话按参与方当前 Harness 与 LLM 或经授权在线 PA 一次性提炼短标题
- **GIVEN** 某原生单聊或群聊话题尚未手动改名且尚无已就绪自动标题
- **WHEN** 人↔Agent 单聊、Agent↔Agent 单聊或有 Agent 参与的群聊话题收到首个实质性 Agent 回复；或人↔人单聊、纯真人群聊话题（未实际触发任何 Agent 路由）收到首条实质性真人回复且话题真人参与者存在在线、启用且对该会话及消息具备合法 PA 观察资格（遵循既有排除会话与联系人屏蔽边界）的 Personal Agent
- **THEN** 服务端通过所选 Agent 或授权 PA 所在节点以无工具只读隔离方式使用其自身当前 Harness 与 LLM 提炼简明短标题（携带头尾保留裁剪的根消息与近期回复、发送者角色及用于避重的会话名称），持久化后经 `thread.title_updated` 实时广播至具备会话阅读权限的在线用户（含只读观察者）
- **AND** 若首轮信息仍不足以辨识主题且模型显式返回 `needs_refinement`，服务端在下一条实质性回复到达时允许携带暂定标题执行至多一次有界精炼（不覆盖用户手动标题，失败时保留暂定标题）；最终就绪后后续回复均不再覆写该标题；同节点后台提炼受有界并发与有限重试约束，不阻塞聊天主流程

#### Scenario: PA 排除或屏蔽会话、无可用摘要方或提炼失败时静默保持根消息兜底
- **GIVEN** 某人↔人单聊或纯真人群聊话题中，所有真人参与方均无在线 PA 或该会话/联系人均被其 PA 排除/屏蔽；或参与 Agent 节点离线、超时、调用失败
- **WHEN** 该话题收到新回复
- **THEN** 被 PA 排除或屏蔽的会话不向该 PA 下发任何模型调用请求；离线或调用失败时不向用户返回错误，话题稳定展示 0ms 根消息首句兜底标题

#### Scenario: 手动改名永久锁定并跨端实时同步，只读与非法输入被拒绝
- **GIVEN** 用户对某原生会话拥有写权限（非只读观察者、非已解散会话、非 gateway 身份）
- **WHEN** 用户提交合法单行话题标题（修剪空白后 1 至 60 字素）至 `PATCH /im/v1/conversations/:conversation_id/threads/:root_id/title`
- **THEN** 服务端立即将其持久化为 `manual` 来源并广播 `thread.title_updated`，此后任何在途或后续自动提炼结果均不得覆盖该手动标题
- **AND** 空白、含换行控制符或超长输入返回 400；无写权限或外部影子会话返回 403/422 且不修改原状态

### Requirement: 真人用户可将非活跃 PA 主私聊的会话从个人列表移除并按可见动态自动重现

真人用户 SHALL 可通过 `POST /im/v1/conversations/:conversation_id/hide` 将除活跃/创建中个人助手（PA）固定主私聊之外的任意有读权会话从本人聊天列表移出，不破坏成员资格、历史消息、任务、Work、Agent 记忆、PA 旁观/排除或他人视角，并仅在新的可见动态或主动重开时自动重现；同时既有 `DELETE /im/v1/conversations/:conversation_id` SHALL 拒绝单方销毁活跃/创建中 PA 主私聊及任何他人可见的共享直聊。

#### Scenario: 幂等移出列表、清未读不伪造回执、多端收敛且保护活跃 PA 主私聊
- **GIVEN** 真人用户对某私聊（含只读历史、分支、外部影子）、群聊或「AI 协作」只读观察会话具备读取资格
- **WHEN** 用户调用 `POST /im/v1/conversations/:conversation_id/hide`
- **THEN** 若目标命中 `personal_agent_bindings.status IN ('active', 'pending')` 返回 `403 personal_assistant_chat_protected`，非真人身份调用返回 `403 human_viewer_required`，无读权会话返回 `404`
- **AND** 其余受支持会话幂等返回 `204`，写入 `conversation_user_hidden` 个人隐藏态，不删改 `conversation_participants`、消息、附件、任务、Work、Agent 记忆或 PA 旁观/排除策略；若当前用户为成员则取消本人置顶并清零本人主未读与话题未读（`last_read_message_id` 仅推进至最新非 `running` 消息，绝不推进 `message_receipts`），并在事务提交后向本人多设备（含 `conversation_historical_readers`）广播 `conversation.hidden`
- **AND** `GET /im/v1/conversations`（真人 `joined` 视图）与 `/im/v1/sync` 排除已隐藏会话；`GET /im/v1/conversations/:id`（返回 `is_hidden: true`）、`POST /im/v1/conversations/:id/read-history/reconcile`（返回 `is_hidden: true`）、消息搜索、消息引用预览、任务与 Agent/PA 内部查询（`work.ts`、`personal-agent.ts`）保持原有访问资格且只读打开不解除隐藏

#### Scenario: 仅因可见动态或主动重开精准唤醒并补算终态未读，隐藏态压制角标与提醒
- **GIVEN** 用户已将某会话移出个人列表（含助手回复 `running` 期间移出、静音会话或群聊）
- **WHEN** 该会话出现不同后台或交互事件
- **THEN** 仅当新的可见普通消息到达、运行中回复结算为 `completed`/`failed`、外部影子终态调和、群内已关注话题收到新回复、从联系人重开同一私聊（仅唤醒发起者）或在已隐藏会话中主动发消息时，服务端在事务内解除对应读者的隐藏记录并在事务提交后广播 `conversation.unhidden`（对 `running` 期间隐藏并在终态被唤醒的读者补算主时间线或话题未读，静音偏好保持不变）
- **AND** `running` 空占位（`turn_start`）、`message_discarded`（`NO_REPLY`）、系统维护行、外部 `context_only` 记录与未关注群话题回复绝不误唤醒；会话仍处于隐藏态期间，`notification-projector` 强制抑制提醒资格且不输出非零 `conversation_unread`

#### Scenario: 历史硬删除端点禁止单方销毁活跃 PA 或共享直聊
- **GIVEN** 调用方请求历史 `DELETE /im/v1/conversations/:conversation_id`
- **WHEN** 目标为 `active`/`pending` PA 固定主私聊，或存在除调用方外其他真人成员、非调用方名下普通/全局 Agent、其他历史读者或直聊观察者的直聊
- **THEN** 分别返回 `403 personal_assistant_chat_protected` 或 `403 direct_conversation_delete_forbidden` 且保留全部会话与消息记录；群聊维持仅群主软解散语义，单主人独占非 PA 直聊维持既有删除语义

### Requirement: 会话代办明确区分主人和执行 PA

#### Scenario: 创建团队并置顶
- **WHEN** 主人明确要求创建一位或多位数字员工、组建内部私密群并为自己置顶
- **THEN** 无新增敏感披露或额外权限时直接办理并报告，不因批量操作要求审批。由 PA 安排单次创建、建群、调整成员和置顶。需要已有目录授权的助手单独发卡，批准前不创建该助手。使用实际可用的本人助手，主人是群创建者，成员只包含本人和所选成员。受托 PA 不自动加入。置顶只影响主人的个人偏好。

#### Scenario: 操作已有群、公开群或话题
- **WHEN** 主人要求邀请、移除、加入、改名、关注或调整个人偏好
- **THEN** 按目标成员、群资格、资源权限及历史可见性执行。本人助手加入已有群且无新增敏感披露或额外协作授权时直接办，新增敏感历史访问或邀请他人先发卡审批。同名先区分。禁止自行放宽受限助手权限、移除已有成员以满足另一个请求或拉入主人无权管理的助手。
- **AND** 按主人要求操作本人状态与 PA 自己参与分别生效。PA 自主建群的成员限制不变，旁观不取得群写权限，代查不产生真人已读。

#### Scenario: 管理员调整群可见性
- **WHEN** 已加入群的管理员或所有者要求在公开与私密间切换
- **THEN** 在原群规则允许时，改为私密直接办并回报，改为公开须经本人点卡。未加入或群内存在限制公开的助手时不能借审批放宽原限制。

#### Scenario: 只准备技能提炼提示
- **WHEN** 主人委托主 PA 从本人有权使用的单线程对话准备技能提炼草稿
- **THEN** 主人核对来源和目标并批准后，在同一张卡展示实际生成的提示全文与目标私聊入口。未自动发送，不改动任一设备上的输入框。
