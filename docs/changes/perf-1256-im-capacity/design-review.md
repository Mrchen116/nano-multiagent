# perf-1256 设计审查

## Round 1

- reviewer target 为独立 reviewer /root/design，工作树 im1256，HEAD 1e48c9e3e，审查 motivation v1、design 初版与 M1–M5 骨架。
- review_mode 为 full。mode_reason 为首次 Gate 2，含 performance-review、product-journey-review 的设计检查。
- started_at 为 2026-12-30T01:06:15+08:00，completed_at 为 2026-12-30T01:08:17+08:00，duration 为 123 秒。
- Verdict 为 Issues Found，0 CRITICAL / 3 WARNING。

### Coverage 与证据

- 生产装配从 apps/im-server/src/main.ts:127 经 server.ts:330,379,458–459 进入 createServer、文件 SQLite、Messaging 和 Gateway。单中心按现有同步提交顺序优化，不改变 IM 依赖方向或引入另一套权限模型，适合在用户指定的新分支逐 feature 合并验证。五个目录仅含占位文件，与设计阶段一致。
- M1 对照 messaging.ts:2383,2420–2430,2449–2474 与 gateway-delivery-receipts.ts:53,493。真人批量送达和已读、移出群的分母修正、Agent 事实有不同入口。沿用空失效提示和权威逐人读取可保持 conversations-messages.md:126–157 的分母、实时刷新、多端和不误报规则。Web use-chat-stream.ts:251 与 iOS ChatEventProcessor.swift:288 均消费会话提示。机制待收口见 R1-W1。
- M2 对照 messaging.ts:588–616,2144–2151、conversation-access.ts:63–94 和 schema.sql:664 起。joined 候选可借用 readableConversationIds 中按用户收窄的思路，但后者会含未加入的公开群，须沿用既定 scope、隐藏筛选和 conversationRowAccess。PA 触发器只观察指定终态，按成员找绑定并保留消息排除、话题关注、去重及版本，符合现有职责。新旧库同义与 50k 无关会话是合理回归场景。
- M3 对照 server.ts:969–998，过期检查可复用 gateway-user-events.ts:112 的有效会话批查，保留空闲心跳和关闭。来源限流时序见 R1-W2。M4 对照 gateway.ts:607 → chat-streaming.ts:69–85 → message-records.ts:188–194，增量有同事务鉴权、重传键、既有文本 UTF-16 长度、事件持久化和提交后发布，复用本次 SQL 与候选可行，保留 gateway-relay.md:59–77 幂等和终态 FTS。不能把重传 ACK 计成新正文。
- 未新增用户操作、模型输入、客户端字段或一次性人工迁移。两种后端实现只要维持可见结果与恢复，现有 spec 均可验收，no spec delta 合理。依照 journey-recording.md 的后端去重与投递例，无原型与录屏需要。M5 选用真实协议、独立审查与隔离数据方向合理，验收缺口见 R1-W3。本轮未实施或实测，不将预调查算作达标。

### Issues

- R1-W1 — 关键决策 1、Milestones A/B。待通知集合与同事务定向事件二选一未决，前者引入 schema、启动恢复与关闭职责，后者需定义受众。gateway-user-events.ts:99–115 允许在线定向，但 :298–358 重放按会话查询，先判断 2000 条上限再投递。只限在线可能使千人一起恢复时再收近百万条失效提示。请选定策略，说明两类真人入口的提交与崩溃恢复、在线和重放受众、游标推进及重连放大验证，标清与 M2 schema 和 M4 广播实现的共享文件归属或先后。
- R1-W2 — 关键决策 3、M3。gateway-user-stream.ts:71–105 在升级前计来源配额，升级后消费票据。直接放宽当前桶会同时放宽无效票据，不能据此断言仅扩大已认证出口。请明确配置适用请求及边界，区分认证前保护和有效会话接入，明确登录与刷新是否涉及（identity-routes.ts:311–315）。验收应同时覆盖默认超额 429 与 Retry-After、配置下集中重连、无效或复用票据和撤权。
- R1-W3 — Runbook、M5 退出标准。每路 10 次/s 是探索值，100 路最低持续增量、混合时列表与真人回执负载均未定，可能挂空流或只做发送也能通过。请给出基准档最低负载和同条件前后对照，区分真实节点 WS 上行到用户收到及恢复、内部合成指标。正式装配名称为 createServer。说明如何验证 1000 个独立连接完成 resume（gateway-user-stream.ts:124 的 ready 早于 replay 完成）、按到达时间计时、排空并核对漏发和重复，以及最低档未达标时回到相应 feature 优化。否则不能从孤立短测判断用户要求的停止条件。

### 历史问题闭环

首次审查，无历史问题。

### Recommendations

无额外建议。

### Author Resolutions

- R1-W1 accepted，决策 1 选择事务待办，写明提交后投递、重放、恢复与文件归属。
- R1-W2 accepted，决策 3 明确指定 IP 的升级前预算、登录与刷新范围、保留保护和测试。
- R1-W3 accepted，Runbook 写明真实双向 WS、最低混合档、就绪判据、排空和比较方法。磁盘基线要求在决策 4 加入受限组提交。

## Round 2

- reviewer target 为独立 reviewer /root/design，工作树 im1256，HEAD 1e48c9e3e，motivation v1 与带 Author Resolutions 的 design 修订版。
- review_mode 为 delta。mode_reason 为三个已知问题的定向修订，另有 M4 内部受限组提交，扩大检查至节点上行、同事务授权、重试、广播、关闭与压测路径。外部接口、需求、里程碑和架构边界未变。
- started_at 为 2026-12-30T01:09:02+08:00，completed_at 为 2026-12-30T01:09:48+08:00，duration 为 46 秒。
- Verdict 为 Approved，0 CRITICAL / 0 WARNING。

### Coverage 与证据

- retained_from: Round 1。M2 候选、PA 触发器、现行契约、平台范围、无人工迁移和不录屏依据没有变化，仍沿用 R1 证据。五个里程碑的交付顺序与独立集成分支符合用户诉求。
- 决策 4 位于 gateway-node-stream.ts:36–79 的注册屏障、连接限额与逐帧 request_id 应答之间，Gateway.handle 最终校验回包，gateway.ts:607 调用 streaming。chat-streaming.ts:69–85 的当前单帧函数自开事务并发布，context.ts:81–114 为同步 BEGIN IMMEDIATE 与按连接有界语句复用。组提交需要共享授权、增量幂等和落事件逻辑，由外层拥有事务和提交后发布，不能直接嵌套原事务。设计已明确单帧保存点、当前连接及权限复核、非增量前冲刷、按提交顺序发布与 ACK、失败不报成功、关闭排空，保留直接调用语义。未改协议、持久性或节点生命周期边界，适合在 IM 内完成。
- performance-review 与 product-journey-review 检查了设计覆盖范围和证据路径。磁盘耗时为作者报告的优化依据，本轮没有重测，不代表候选版本已达标。

### 历史问题闭环

- R1-W1 closed。Author Resolution 采用事务待办。决策 1 限定大群按会话和作者去重，固定窗口事务内落会话提示及删待办，在线只发仍可读的作者设备，重启恢复。与 gateway-user-events.ts:99–115,298–358 的在线定向及会话重放兼容，恢复按窗口计数。M1、M2 修改区域和 M4 接口衔接明确。
- R1-W2 closed。Author Resolution 明确精确 IP 白名单作用于认证前预算及登录、刷新。决策 3 承认无效票据也使用该预算，保留默认和单目标约束、不放宽代理来源判定，符合 context.ts:50–56 和 gateway-user-stream.ts:71–105 的现实时序，验收包含超限、票据失效及撤权。
- R1-W3 closed。Author Resolution 增加真实双向 WS 与最低混合档。gateway-user-stream.ts:146–154 同步处理 resume 后的 ping，可凭相同连接后续 pong 与实际收发核对就绪。Runbook 以 createServer、文件库和 1000 身份持续至少 60 秒，设定真人 50/s 含送达、列表至少 2/s、100 路各至少 5 增量/s，含排队并排空查重，要求基线对照和失败继续迭代。满足测量边界与停止判据。

### Issues

无新增问题。

### Recommendations

- R2-R1。gateway-node-stream.ts 按节点连接限制每分钟 3000 帧、同时在途 16 帧。建议给注册、心跳和终态留出额度，记录实际连接分布和 1013 关闭数，避免误判容量瓶颈。
- R2-R2。M4 故障测试可把无效帧夹在两个合法增量中，再另测外层 COMMIT 失败，核对发布、ACK、重试后正文和幂等键。

### Verdict

Approved — 0 CRITICAL / 0 WARNING

## Round 3

- reviewer target 为独立接手的 /root/revision，工作树 im1256，HEAD 8216f88fe 加未提交的 design.md Changelog 和 M5 混合写入调整。原 reviewer 已参与 M3 实施，本轮独立读取 motivation v1、R1–R2、设计差异及实际装配入口。
- review_mode 为 delta。mode_reason 为单中心 IM 内部的提交范围变化，覆盖 M1、M3、M4 与 M5 的交界，用户目标、公开协议、里程碑与交付分支均不变。
- started_at 为 2026-12-30T01:28:20+08:00，completed_at 为 2026-12-30T01:29:37+08:00，duration 为 78 秒。

### Coverage 与证据

- retained_from: Round 2。沿用 R2 已核实的 M2、来源配额、平台和迁移边界。新增调度不引入界面或模型交互，不涉及一次性迁移，仍可用真实收发和恢复验证，无需新原型或录屏。
- main.ts:127 → server.ts:330,458–459 按中心实例装配 Messaging、Gateway。delta-commits.ts 已有同步外层事务、逐项保存点、按条数和字节限批及提交后发布，gateway.ts:385,697–699 在非增量和关闭前冲刷。由 Messaging 持有共享队列可以覆盖该实例下两类入口，复用相同刷盘和隔离机制，不跨库合批。M5 新窗口针对共用队列，原 M4 上限针对原有增量专队列。关闭仍需在 server.ts:1002–1008 停通知及关闭库之前排空。
- messaging.ts:1315–1415,2449–2480 与 receipt-notifications.ts:35–68 显示普通发送、批量回执目前各自开事务，且伴随发布或定时调度。混合队列应统一拥有事务，沿用发送者、权限、幂等指纹、当前参与者与回执单调条件，保留额外语义的直接路径。identity.ts:1154–1176 的身份及空间复核可独立于团队资料投影。设计已要求同一轮重验、提交前无发布、逐项隔离、外层失败全回滚与有序发布，覆盖上述约束。对照 conversations-messages.md:126–158,763–770,970–982，另一个逐请求落盘且等价的实现仍满足原契约，no spec delta 合理。
- performance-review 与 product-journey-review 按设计阶段核对。648 次提交耗时是作者的瓶颈线索。M5 延续 1000 独立身份、真实双向 WS 与 HTTP 回执、文件库、持续混合负载、含排队分位值、排空对账与重连，新增混合错误、撤权、重试与持久化重放，能覆盖扩大提交范围的风险。本轮只审查设计，未验证实现或容量达标。

### 历史问题闭环

- R1-W1 closed。Author Resolution 采用事务待办。M5 保留回执资格和持久化，未变更合并提示及恢复策略。
- R1-W2 closed。Author Resolution 区分认证前配额与有效身份。M5 只缩减资料投影，仍要求在写入时复核身份与资格。
- R1-W3 closed。Author Resolution 确定最低混合档、就绪与排空条件。M5 沿用相同 Runbook，未用早期采样替代验收。

### Issues

无新增问题。

### Recommendations

- R3-R1。混合测试可在同一批中穿插真人消息、回执和增量，触发 messaging.ts:1838–1851 的后续派发并核对在线游标与重放。外层提交失败时同时检查延迟取消隐藏的暂存与通知定时器，防止回滚后残留。

### Verdict

Approved — 0 CRITICAL / 0 WARNING

## Round 4

- reviewer target 为独立 reviewer /root/revision，工作树 im1256，HEAD 8216f88fe 加未提交的 design.md「M5 存储与访问投影」。
- review_mode 为 delta。mode_reason 为已有单中心文件库及同次调用读取调整，检查范围包括数据库打开、索引读写者、鉴权及时区重试，沿用既有混合负载和延迟门槛。
- started_at 为 2026-12-30T02:05:56+08:00，completed_at 为 2026-12-30T02:06:55+08:00，duration 为 60 秒。

### Coverage 与证据

- retained_from: Round 3。共享提交队列的逐项隔离、提交后发布、关闭与恢复要求不变。没有新增跨包依赖、模型、客户端或可见旅程变化，无需新增原型、录屏或 spec delta。
- server.ts:379 → db.ts:18–21,46–47 在打开中心库时设置连接参数、执行 schema.sql。schema.sql:566–567,877–878 的消息类型索引并非唯一约束。message-records.ts:160,167 对每帧落事件，只在按消息读取创建事件时指定精确类型。保留消息时间与会话游标索引，可分别服务 server.ts:923 的最新进展、message-search.ts:63–64 的历史读取和 gateway-user-events.ts:301–331 的重放。新索引先建再移除旧索引，原版 schema 可补回旧索引，无需人工迁移。缓存和自动检查点留在主连接，保持 FULL，不动事件事实。
- chat-streaming.ts:43–61,197、messaging.ts:396–403 和 conversation-access.ts:154–174 给出会话、Agent 范围、成员、已转移私聊的校验位置。复用限定在同次同步操作，不可跨同批请求沿用权限。Web chat-api.ts:260–276 发送 sender、timezone 及幂等键，messaging.ts:1410–1423,1499–1507 在重试命中后保留原消息时区，时区改变才写入并通知节点。相同值混批、改变走独立路径符合 auth-tenancy.md:279–296。
- performance-review、product-journey-review 仅核对设计及已有材料。.tmp/trial4.log 记录 60334 ms、1000 用户连接、100 节点、3000 发送和送达、30000 增量、120 次列表读取。正文、偏移和重连回放核对通过，发送 P95 209 ms 触发预算失败。该结果支持继续调优，未证明检查点是唯一瓶颈。沿用真实 HTTP/WS、文件库、排队计时和原预算，对齐 Web 载荷后仍须复测。本轮未跑测试或压力脚本。

### 历史问题闭环

R1-W1、R1-W2、R1-W3 的 Author Resolutions 分别为事务回执待办、明确接入预算及固定混合负载。R4 不改回执、准入、就绪和排空要求，trial4 仍按原预算判失败，均保持 closed。

### Issues

无新增问题。

### Recommendations

- R4-R1。比较检查点设置时使用相同 Web 载荷和账号初始时区，记录多轮尾延迟与 WAL 峰值，避免把负载差异或一次磁盘抖动归因给索引调整。

### Verdict

Approved — 0 CRITICAL / 0 WARNING

## Round 5

- reviewer target 为独立 reviewer /root/gate2，im1256 集成分支 HEAD 99c943b95 与未提交的续作 M6–M9。
- review_mode 为 full。mode_reason 为新需求、准入保证、并行范围和验收负载已变化，更换 reviewer 后重新核实产品入口和历史问题。
- started_at 为 2026-12-31T00:32:56+08:00，completed_at 为 2026-12-31T00:34:27+08:00，duration 为 92 秒。

### Coverage 与证据

- 用户要求维持原有体验、迭代至原集成分支，由用户合入 develop。设计保留单中心 SQLite 与公开 HTTP/WS，延用既有可重试语义。此次不涉及模型输入、客户端交互决策、跨包依赖和一次性部署迁移，无需原型、录屏或部署提示词。
- M6。server.ts:466–467 在 preClose 调用 Gateway.shutdown，数据库到 :1008 才关闭。gateway.ts:702–711 只冲刷已有写入，gateway-node-stream.ts:58–109 等待注册、处理和异常路径仍可进入 Gateway。入口先停止接收、再排空 chat-commits.ts:42、最后拆连接，异步继续点复查状态，能覆盖晚到帧与提交后 ACK 不确定性。按 gateway-relay.md:59–77 验证重连重试不重复。HTTP 在途路径仍需结算。
- M7。bench/capacity-server.mjs:13–65 真实创建中心与文件库，用户私聊 dm 和 Agent 私聊 stream 分离。capacity.mjs:118–143,242–253 的节点只等本人请求 ACK，真人发送不覆盖节点入站。补充 Runbook 与 motivation 要求三档独立持续、实际向含 Agent 会话发信并对账投递和回执，沿用固定到达率、排队计时、就绪、排空、终态和恢复检查。performance-review 和 product-journey-review 按设计模式核对公开入口、隔离环境与原始产物，未执行压力测试或验收实现。
- M8。gateway-user-stream.ts:39–62 淘汰与 gateway.ts:265–273 撤权可复用 browser-connections.ts:4–34 按用户维护的索引，仍以 session 为撤权边界。receipt-notifications.ts:54 固定插入语句可复用连接级缓存，逐人事实、提交和定时重验不变。文件旧库两次启动、五设备及逐人回执检查覆盖升级和恢复。并行时 M8 负责淘汰、按用户关闭，M6 负责停服，M9 负责准入，同文件不同区域，组合树仍需复查。
- M9。context.ts:58–79、identity-routes.ts:314–315,824–831,984–992、gateway-user-stream.ts:70–111 显示当前刷新与用户 WS 都会命中来源预算。identity.ts:1248–1300,1337–1364 支持复用真实会话与有界冷却。设计在续期前扣额、升级后仍原子验票，保持代理、Origin、登录口和失败退避。实际集中验证应覆盖未配置出口下刷新、取票、恢复、收发以及超额后的恢复。契约缺口见 R5-W1。

### 历史问题闭环

R1-W1 closed，Author Resolution 的事务待办仍用于回执。R1-W2 closed，精确 IP 既有预算由 context.ts 维护，续作新增有效凭据分层。R1-W3 closed，原 Runbook 的最低混合档和按身份就绪、排空检查保留。

### Issues

- R5-W1。design.md:49 的旧版 no spec delta 与 :98 续作拟归并的保证适用范围不同。按 docs/specs/CONTRIBUTING.md:22–27 应有 specs/im/auth-tenancy.md 增量，审查时缺失。现有 auth-tenancy.md:208–216 只保证来源与目标保护，无法判断已认证用户是否应免受同一出口无效请求挤占。请补充共享出口恢复的可观察保证，保留来源防护、凭据校验与超额重试语义，允许等效配额实现。

### Recommendations

- R5-R1。M7 以节点实际收到的中继消息 ID 和对应回执独立对账。区分 transport ACK 与业务送达，避免沿用 capacity.mjs:121–129 忽略非请求帧的统计方式。

### Verdict

Issues Found — 0 CRITICAL / 1 WARNING

### Author Resolution

补充 specs/im/auth-tenancy.md，明确有效恢复与无效请求隔离，超限不撤销会话以及恢复行为。

## Round 6

- reviewer target 为独立 reviewer /root/gate2，im1256 HEAD 99c943b95 及未提交的 specs/im/auth-tenancy.md 和 Round 5 Author Resolution。
- review_mode 为 closure。mode_reason 为仅补齐 R5-W1 指向的 M9 契约，设计边界和验收安排不变。
- started_at 为 2026-12-31T00:34:45+08:00，completed_at 为 2026-12-31T00:35:00+08:00，duration 为 16 秒。

### Coverage 与证据及历史问题闭环

- R5-W1 closed。Author Resolution 追加共享出口恢复保证。已核实 specs/im/auth-tenancy.md 的 ADDED Requirement 镜像 current 同名 area，保留 auth-tenancy.md:208–216 来源保护和原有两个场景。办公网场景覆盖无效请求已耗尽预算时的 Cookie 和程序会话恢复、取票重连和失效票据拒绝。单设备或账号场景覆盖 429、Retry-After、不撤销、其他账号隔离与窗口后恢复。不同存储或预算数值的等效实现均可按相同消费者结果核验。其余范围沿用 Round 5 证据。

### Issues

无。

### Recommendations

无新增建议。

### Verdict

Approved — 0 CRITICAL / 0 WARNING
