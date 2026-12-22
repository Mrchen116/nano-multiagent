# refactor-1094 设计审查

## Round 1

### Metadata

- reviewer: Codex /root/design，独立 Gate 2 reviewer
- target: unit/refactor-1094-stream-sync-guards @ 3dfb6d8fed36601d385e9010cb872b98ecf0fb12，motivation.md v1 与 design.md
- review_mode: full
- mode_reason: 首轮，核对交接 Step 1A 第 3 项、现状、架构、全部决定和 M1
- started_at: 2026-12-23T00:20:11+09:00
- completed_at: 2026-12-23T00:21:27+09:00
- duration: 76s

### Verdict

Approved

0 CRITICAL / 0 WARNING

### Coverage 与证据

- **用户流**。核对 apps/im-server/src/gateway.ts:117、222、260–264、1784、1882–1990 及 server.ts:976–983。六个关闭码覆盖用户连接。升级前 HTTP 拒绝、节点心跳超时和节点替换应独立保留。Web 由 realtime/user-stream/index.ts:43 组装，user-stream-runtime.ts:850–900 负责准入、挤出、连续拒绝及冷却。iOS ChatStore.swift:479 实例化 UserStream，UserStream.swift:28–76 从真实 socket 取错误及关闭码，取消、既有 APIError 与 HTTP 限流优先。共享值、各端自行穷尽处理能保留 iOS 1008 与 Web 的差异。未知输入仍走原普通失败。
- **工作记录**。apps/node/src/main.ts:1505、2420 启动 PA WorkSync。IM server.ts:638 注册路由，work-sync.ts:226–263、284–397 经 work.ts:45、work-records.ts:393–505 解码并追加。PA work-sync.ts:143–145、174–200、246–301、333–393 证明状态、detail 和请求位置共同决定隔离资格。保留 GET 游标拒绝不隔离，批次和分片仅对确认的 403 scope_not_allowed 执行原宽限与恢复。400 只缩批与可隔离两组有明确边界，401、错配、未知拒绝和 429 仍走原暂停或退避。共用协议值能去掉三组重复集合，重试和游标仍归 PA。
- **配置检查**。apps/node/src/main.ts:305 组装 ConfigurationInspector。configuration-inspector.ts:522–539、644–715 显示 resident、受管与非受管三类预算。健康检查结束即取消进度订阅，故受管 initialize 必须排除 startup_stalled。阶段决定可选原因，定时器与同步检查共用截止时间，且保留更早请求期限、相等时原因、插件只收紧和清理，符合 gateway/agent-capabilities.md:1303–1310。
- **约束与增量**。对照 im/auth-tenancy、gateway-relay、agent-work、ios-client 和上述 Gateway 契约，未改线值、权限、恢复或可见语义，no spec delta 合理。穷尽表和 switch 均可满足目标。共享协议归 product-contracts，Swift 复用 scripts/generate-client-contracts.ts，桌面两端共享 WebView。notifications.rs:1729–1733 仍为独立原生分支，原值保留。没有扩大 Node RPC、桌面 HTTP 生成器或 Step 2 范围，无迁移。
- **M1 与审查安排**。单一里程碑可同步迁移生产调用者、原生生成物和测试。要求漏项、非法阶段的编译失败与合法对照，并以真实 WS、PA 同步、Swift 分类与连接、检查子进程回归判定行为。现有 work-sync.test.ts 的游标/单条复核/分片、UserStreamHandshakeTests 和 ChatConnectionContinuityTests、configuration-inspection-deadlines 的慢初始化正反例能承接。五端矩阵、生成检查、inventory、类型检查和原 CI 边界合理。只收紧内部协议分类和阶段约束，未引入或改变用户旅程、UI、模型输入、工具语义或安装载体，无需新增专项、原型或录屏。本轮仅审设计，尚未执行实施验收。

### 历史问题闭环

首轮，无历史问题。

### Issues

无。

### Recommendations

- R1-R1 可把同一个 403 scope_not_allowed 分别送入游标查询和上传，复用已有测试对比，防止迁移后误把隔离放进通用 HTTP 请求层。
