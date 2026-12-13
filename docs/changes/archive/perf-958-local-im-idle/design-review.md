# perf-958 设计审查

## Round 1

### Metadata

- reviewer: Codex /root/design（独立 Gate 2）
- target: codex/perf-958-local-im-idle@68c48684a，基线 de5964070，motivation.md v1、design.md 与 M1
- review_mode: full
- mode_reason: 首轮，覆盖两条生产链路、三项用户场景和实施后验收方案
- started_at: 2026-12-13T19:58:05+09:00
- completed_at: 2026-12-13T19:59:48+09:00
- duration: 103s

### Verdict

Approved — 0 CRITICAL / 0 WARNING。结论限设计，不代表实现或产品旅程已通过。

### Coverage 与证据

- 核对审计第四、五节及本轮隔离基线原件。base/idle.log 显示十万条已投递历史每轮 14.540 ms，50 条离线待发时 101 次 SQL。before/load.log 的两组约 4 秒窗口分别为 16 和 1,616 次队列 SQL。before/ws.log 的四次握手有九次刷新、四次同步，连接后同步和回退均见 401。模拟授权与到期只能证明探针行为，设计另安排真实 IM 和构建的桌面宿主验证。
- 事件投递。apps/im-server/src/server.ts:610–659、839 组装、启动和停止投递器并按连接节点处理 ACK。gateway.ts:1424–1429 注册触发 event-sources.ts:348–364，后者另有 Webhook 提交即投递和手动重试入口（985–1020、716）。schema.sql:973 的节点、状态、时间索引适合定向读取。按在线节点补批与超时重发可绕开离线积压，单加全局索引仍会反复核对离线行。保留持久行、源停用和删除清理（event-sources.ts:590、633）、停用代际清理（agent-lifecycle.ts:99）与 Node 端代际、去重和确认（apps/node/src/main.ts:798–850）。调度归 IM，无新增执行器或协议。
- 断线校准与鉴权。apps/desktop/src/notifications.rs:1205–1439 的管理员查询会另行刷新，长连读取原有 access 过期后缺少续期。host_server.rs:3871–4003 已提供同凭据并发合并、落盘、撤权与 Solo 恢复，应共用此路径。IM 的 identity.ts:989–1008、1030–1046 和 identity-routes.ts 的 me、wsTicket 支持校验当前身份并按次签发票据。messaging.ts:1646–1659、1813–1828 所示偏好和部分已读变化不推进持久游标，保留快照可避免断线时角标失真。授权轮换减少与全量同步成本须分开验收，后者交并行单元。
- 团队切换。host_server.rs:158–181、747、3739 与 notifications.rs:1239–1287 为单一会话订阅和副作用身份校验。lib.rs:293–326 的后台保活目标按团队去重，负责托管 IM 和节点。按会话丢弃 access、可中断重试与保留该管理路径相容。未改心跳、定时和主动筹划、统计或随包 Skill。
- 对照 docs/specs/im/gateway-relay.md:376、desktop-client.md:116、310–316、auth-tenancy.md:14–44，三个场景守护现有结果。no spec delta 合理，批次与刷新次数只作为本次验证指标。无一次性数据迁移、外部接口或模型可见语义变化。无交互、布局或新画面决策，按 docs/development/journey-recording.md 中投递修复与基准适用范围，无需原型或录屏。
- M1 为单组，退出标准覆盖队列成本、跨批和重发、续期、恢复及切换。按 product-journey-review 检查证据方法，隔离构建产物登录、断线恢复与 Webhook 到真实网关确认配合故障注入、前后计数和状态观测，足以开展独立验收。M1 当前仅为占位，运行产物及测量留实施后复核。无权据此推断 Windows 实机或生产负载。

### 历史问题闭环

首轮，无历史问题。

### Issues

无。

### Recommendations

- R1-R1 报告恢复时区分短时握手失败与服务端限流。identity-routes.ts:872 现有每会话 60 秒 10 张票据限制，identity.ts:1172–1190 超额返回 429。程序续期沿用同一会话，四轮数据无法外推长断线。建议单列此基线边界，保留限流。
- R1-R2 测试满批在途时停用来源后同节点其他来源的新事件。以数据库仍在排队的行决定窗口占用，可防止已清理行拖延新事件直至 15 秒超时。

### Author Resolutions

- R1-R1 accepted。分开记录握手失败与票据限流，不绕过限流。
- R1-R2 accepted。每次定向读取按当前排队行重新判断窗口，并补来源停用回归。
