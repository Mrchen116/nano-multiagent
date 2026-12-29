# 设计审查

## Round 1

- reviewer target: /root/gate2（独立 reviewer，5806b4f80 + 工作树设计与骨架）
- review_mode: full
- mode_reason: 首轮，覆盖全量需求与设计
- started_at: 2026-12-29T18:50:51+09:00
- completed_at: 2026-12-29T18:51:49+09:00
- duration: 58s
- Verdict: Issues Found（0 CRITICAL / 1 WARNING）

### Coverage 与证据

- 需求与现状。spec 三场景覆盖存量回查、持续静默更新、观察只读与本人仍可写、右栏文件和主人确认停止。apps/im-server/src/conversation-access.ts 的 observerOwners 真人分支只认 pa_owner，conversationRowAccess 先区分成员，conversationReaderIds 与 readableConversationIds 共用观察判定。messaging.ts 搜索使用后者。动态读取能覆盖存量，需按设计让批量查询也取得 work_mode 与 external_source。无需迁移或部署提示词。
- 架构与边界。复用服务端资格判定可以避免新增成员污染写权及通知。保留 PA、双助手、交接历史及外部影子隔离。task-context-access.ts:48–52 的 personalSourceAccess 另查主人参与历史或 PA 自身访问，新增真人观察不应扩大代理来源。无工具或模型输入变更，实施按方案核查代理路径。
- 契约增量。docs/specs/im/auth-tenancy.md:183、298 与 conversations-messages.md:460 的读取范围可按设计补充真人与 Global 例外，保留双 Agent 情形。web-chat-ux.md:769、ios-client.md:214 的观察分类、搜索、个人移出与静默规则可沿用。按资格与用户结果定义，不绑定查询实现。
- 前端与旅程。use-chat-artifacts.ts:142–158 从参与者派生可管理候选，sidebar-launcher.tsx:38–44 打开单个 Work，复用右栏且不改顶部双头像，无新增交互选择需要原型。隔离 Web 录屏计划覆盖历史到附件、Work 与真实停止结果，配合服务端负例。未提前认定产品体验通过。
- 单 M1-observation 无并行冲突，骨架只含 .gitkeep，双轨退出标准对应上述目标。平台验收投影见下。
- 历史问题闭环无，首轮。

### Issues

- R1-W1 — design.md 缺少「五端对齐矩阵」。docs/development/change-workflow.md:52–64 要求所有新 Full unit 逐端说明，scripts/docs_check.py:953–964 会拒绝缺节。当前只写 Web 录屏与 iOS 分类复核，无法区分两端 Desktop 如何共享该证据及 Node 的排除依据。补齐规定五行，明确两端主窗口共享范围、iOS 分类/静默回归方法和 Node 边界即可，无须重复录屏。

### Recommendations

无。

### Author Resolutions

R1-W1 accepted。已按 Nano change-workflow 第 52–64 行在 design.md 末补充五端对齐矩阵及验证方法。

## Round 2

- reviewer target: /root/gate2（同一独立 reviewer）
- review_mode: closure
- mode_reason: 仅追加平台验证矩阵，需求、实现边界和里程碑沿用 Round 1。
- started_at: 2026-12-29T18:52:26+09:00
- completed_at: 2026-12-29T18:52:43+09:00
- duration: 17s
- Verdict: Approved（0 CRITICAL / 0 WARNING）

### Coverage 与历史问题闭环

R1-W1 closed。Author Resolution 为 accepted，补齐 design.md 末尾五端对齐矩阵。独立运行 scripts/docs_check.py 的 parse_platform_parity_matrix 得到 5 行、0 问题。Web 覆盖真实旅程，macOS 与 Windows 主窗口复用相同前端且无原生操作。iOS 已指定现有分类、只读、静默的三个 Swift 文件与服务端契约回归，Node 保留原控制协议并在现场验证停止。符合平台边界。

### Issues 与 Recommendations

无。

### Author Resolutions

R2 核对通过，无遗留问题。
