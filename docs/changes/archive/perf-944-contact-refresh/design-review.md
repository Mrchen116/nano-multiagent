# perf-944 设计审查

## Round 1

### Metadata

- reviewer: Codex /root/perf944design，独立 Gate 2
- target: 0e326bbe6，工作树 design.md、M1-contact-refresh/.gitkeep，另对照 #724 f8504755a
- review_mode: full
- mode_reason: 首轮覆盖全部设计与验收计划。
- started_at: 2026-12-13T03:32:31+09:00
- completed_at: 2026-12-13T03:34:18+09:00
- duration: 107 s

### Verdict

Issues Found — 1 CRITICAL / 1 WARNING

### Coverage 与证据

- 需求与基线。对照 motivation.md 及 journeys/bugfix-943/scale-KkBlTlPl 的 README、multiNew.log、ui.mjs。10 个真实 WebSocket 中 8 个群内账号因他人置顶各取 20 页，普通消息的目录请求为零。原目录广播由脚本触发，授权变化仍须按 G1 走真实写入验证。1000 账号与 10 个浏览器的边界正确。
- 现状和架构。messaging.ts:1608–1634 的 PATCH 无条件调用 membership，偏好已有个人事件。混合写入保留两种通知，有助于保留 ChatWorkspacePage:1464 的即时重验。contacts.ts 的 candidates/visible 包含 owner、项目关系和按人裁剪的健康态，适合复用，合并收件人应以完整投影相同为准。identity-routes.ts:800–808 与 collaboration.ts:486–492 现有空广播位置可对照写前写后权限。按影响行计算、复用原鉴权与共享校验，职责合理。
- 契约。conversations-messages.md 的个人偏好、auth-tenancy.md 的发现矩阵、web-chat-ux.md 和 ios-client.md 的历史只读及个人菜单规则继续适用。im-user-events.ts 的空 data 严格校验、im-chat-frames.ts:261 的外层读取支持此兼容思路。可用等价内部传输保持用户行为，接受无长期产品 delta。无需部署迁移、Agent Context 审查或新原型。
- #724 组合。f8504755a 的 MentionDirectory 读取已有目录，useMembershipCache 另清理服务器已代入姓名的预览并重验详情与搜索。设计区分即时清除和延迟补读，要求组合验证，方向成立。下述恢复缺口同样影响组合。
- M1 单组覆盖服务端、共享契约和客户端，无并行冲突。G1 的真实 Web 用户旅程、性能对照、原生代次及契约测试和偏好短录屏与改动相称。此轮仅判断设计，不宣称已运行候选或完成跨端验收。

### 历史问题闭环

首轮，无历史问题。

### Issues

- **R1-C1 · CRITICAL** — design.md:32、36–39 的“断线继续用原有入口恢复”遗漏了快照与订阅之间的空档。Web user-stream-runtime.ts:464–501 先完成 signalRecovery 再建连和发 resume，chat-workspace-page.tsx:1450 在此前等待联系人重读。iOS ChatStore.swift:862–870 也先发目录失效再连流。gateway.ts:256 只投递到 ready 的连接，:430–475 的 resume 仅回放 conversation_events。若在目录读取完成后、订阅就绪前撤掉团队或项目可见性，新的空通知或增量均无法到达，原有机制可能在连接健康后继续显示旧名。请明确就绪与唯一一次权威恢复的顺序或等价连续性保证，保留会话回放前的授权保护。补入可控地在此间隙撤权的验证，确保恢复不依赖再次断线，且不为每次重连重复全量读取。
- **R1-W1 · WARNING** — design.md:38 仅按已有本人分区的查询设计 Web 应用范围。实际 App.tsx:17–33 在任务与 Agent 设置页挂载完整目录，但 task-focus-desk.tsx:131–135、637–642 的可见负责人候选另用 task-assignee-contacts，agents-list-page.tsx:22 另用 public-agents。仅更新 contacts 前缀会留下已撤权候选。另有 agent-detail-page.tsx:1313–1316 在保存成功后主动失效整个 contacts，发起人即便收到单行增量仍可能重取 20 页。请将这两类实际消费者与写入端失效纳入同一更新策略，优先复用已有按账号目录，验收覆盖打开的候选及真实单行保存的发起端计数。无需改动普通消息链路。

### Recommendations

无额外建议。

### Author Resolutions

- R1-C1 accepted。既有恢复先读目录再订阅，无法证明空档没有撤权。设计在同步与订阅间增加目录版本核对，仅不连续时补读。
- R1-W1 accepted。任务与公开助手查询不属于完整目录的同一键，单行保存还主动失效。补充统一消费者、写入端和验收要求。

## Round 2

### Metadata

- reviewer: Codex /root/perf944design，独立 Gate 2
- target: 0e326bbe6，工作树 design.md 的“恢复连续性与其他目录消费者”修订及 Round 1 Author Resolutions
- review_mode: full
- mode_reason: 恢复方案新增跨 IM、Web 与 iOS 的同步及 resume 共享字段，复核组装链路及整体约束。
- started_at: 2026-12-13T03:35:25+09:00
- completed_at: 2026-12-13T03:36:01+09:00
- duration: 36 s

### Verdict

Approved — 0 CRITICAL / 0 WARNING

### Coverage 与证据

- 复核 motivation.md 的个人偏好、增量、连续刷新与即时撤权目标。沿用 Round 1 已核实的 1000 人目录、200 人群和 10 个会话基线。设计继续将纯偏好交给本人事件，将混合 PATCH 和真实成员变化留给原有即时权限核验，不动普通消息。IM 复用可见性投影，客户端按账号维护完整目录、分页与派生视图，补读约 250 ms 合并，先隐藏撤权资料。#724 的正文、预览与搜索继续要求组合实测。
- 共享契约复核。im-chat-http.ts:275、293–294 的 syncCursor 与 sync 共享响应基础结构，im-chat-frames.ts:241–258、native-http-validation.ts:39–48 共用 resume 解析入口。可选标记与空失效均不授予权限，不含目标 ID，不依赖数据库迁移。既有偏好、权限、历史只读及通知规则未变，接受无长期产品 delta，无新增原型、部署或模型输入审查需求。
- M1 单组保留 G1、偏好短录屏、真实 IM 与浏览器、Swift 及性能对照要求，增加以下两项复核。此轮裁决限于设计可实施性，运行证据由 M1 交付。

### 历史问题闭环

- **R1-C1 · closed**。Author Resolution 接受同步空档问题。messaging.ts:1555–1563 两种同步响应共用 snapshot。Web user-stream/index.ts:52–59、user-stream-runtime.ts:464–501 和 iOS ChatModels.swift:401、ChatStore.swift:853–870、UserStream.swift:102–130 均可传递本次快照标记。gateway.ts:430–476 在同步回放完成后切到 ready。按修订方案，期间即使没有在线会话，目录写入也会轮换标记，差异只触发该连接纠正，之后由在线增量接管，无需改变会话回放保护。已要求测试空档撤权及标记一致不补读。
- **R1-W1 · closed**。Author Resolution 接受独立候选缓存及保存回调问题。App.tsx:17–33 已在任务和 Agent 页面提供按账号目录，public-agents.ts 已有类型投影。修订明确覆盖 task-focus-desk.tsx、agents-list-page.tsx 的独立查询及 agent-detail-page.tsx:1315 等写入端整表失效，即便保留独立缓存也须同步。打开候选、真实保存发起端计数、另一端与账号切换已纳入退出标准。

### Issues

无。

### Recommendations

无。

### Author Resolutions

Round 2 无待处理问题。保留双端恢复连续性与其他候选缓存复验。
