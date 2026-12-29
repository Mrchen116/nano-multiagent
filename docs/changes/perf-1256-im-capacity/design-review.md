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
