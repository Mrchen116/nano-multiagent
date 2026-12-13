# perf-958 本机 IM 空闲负载与桌面恢复方案

对齐 [motivation](motivation.md) v1。

## Changelog

## 现状分析

### 涉及范围

IM 的 event-delivery.ts 每 250 ms 按全局时间取 50 条，既有索引需要 node_id 前缀。event-sources.ts 只有一处持久化新增，提交后立即定向 drain。gateway.ts 注册成功经 server.ts 接到 initializeNode。停用源、删除源、停用 Agent 各自同步清理队列。Desktop 的 notifications.rs 由 host_server.rs 启动一份，watch 只选当前团队。lib.rs 多团队保活按 storage key 去重，后台管理节点与 Solo IM，不额外启动通知流。

### 既有约束

节点确认与鉴权沿用既有连接。IM 不执行 Agent。只动通知流重连、令牌与外部事件调度。回执选择和增量同步留给并行单元，统计、定时任务、心跳、主动筹划和随包 Skill 不变。

### 可复用能力

已有 (node_id,status,created_at) 索引与注册、入队触发覆盖队列的生产入口。Desktop 复用 refresh_stored_session_serialized 的持久化、当前团队校验、并发轮换和撤权处理，使用现有 IM_ME 查询当前角色。每次尝试都申请新的一次性 WS 票据。

### 相关历史

feat-828 定义事件确认，feat-921 引入本机托管，feat-934 处理申请列表长连过期。前两者的队列和保活语义保持，后者的续期能力扩展到通知流读请求。

## 架构总览

持久队列仍为真相。入队或注册时立即按节点读取，内存只跟踪后续批次与未确认投递。通知流保持首次快照、恢复校准和原游标，握手连续失败时复用当前授权，拒绝后有界续期。

## 关键决策

- 消除全局 SQL。沿用 250 ms 补批和 15 s 重发时限，仅对有后续工作且在线的节点执行索引查询。每节点一次最多处理 50 条，未确认满批时等确认或超时，防止无界并发。离线前的在途不占别的节点窗口。
- 保留每轮断线的权威快照。messaging.ts 中静音变更及部分已读只广播临时帧，不推进 max_event_id。只查游标会漏更新。每两秒一次重连依旧校准未读与待审核，移除重复刷新和同一失效凭据再次回退。全量快照本身的成本与增量接口归并行单元。
- 连接尝试复用的 access 只在守护任务内存，切换或退出立即丢弃。持续失败时用 /auth/me 验证当前用户、角色和语言，首次取证或过期交给宿主轮换。令牌不能跨身份和团队使用。

## 接口与数据流

1. 启动覆盖已有在线连接。注册重置该节点在途并立即 drain，Webhook 提交后同样定向触发。只在发送前查来源与代际。按节点记录满批、在途时间，ACK 先验证节点与行，再更新并允许补批。掉线依赖持久行与注册补投，stop 回收定时器及内存。无新表或全局索引。
2. 同次连接的管理员基线、全量校准、申请票据与握手后复查共用有效 access。保留对实时变更的跟踪。长连读取 401 经串行刷新后替换令牌并重试一次，403 不用旧令牌回退；常规 /sync 不可用仍保留原会话回退。连续握手失败不重复写入凭据。会话变化可中断重试等待。保留 resync_required 及事件去重语义。

## 五端对齐矩阵

| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| Web | platform-exempt | 无前端、HTTP 或事件格式变化，IM 回归 |
| Desktop (macOS) | native-sync | Rust 宿主重连、切换与续期 |
| Desktop (Windows) | native-sync | 共用同一 Rust 守护任务，跨平台 CI 检查 |
| iOS | platform-exempt | 不消费宿主令牌和节点投递帧 |
| Node (macOS / Windows / Linux) | shared | 原注册、事件、确认协议，重连补发验证 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 负载与恢复 | 空闲成本、投递、生命周期、恢复时效、权限及凭据是否满足首文档 | change-code-review + product-journey-review 实施后独立审查 | 同一编组复核 patch、前后探针、构建产物的真实回环 IM 与桌面宿主登录和断线恢复、Webhook 到网关确认，受控失效及计数作为补充。共享定位见 M1 验证记录 |

关键旅程录屏不适用。后台执行路径无新画面、操作或布局，依据真实请求、角标状态、投递帧和数据库结果验收。

## 契约层增量 (delta-spec)

- IM gateway-relay.md 的持久补投与代际约束，desktop-client.md 的多团队、未读恢复，auth-tenancy.md 的程序续期均为 no spec delta。无模型输入、用户协议或权限变化。

## 风险与回退

注册或重试遗漏会滞留，旧凭据可能导致拒绝。测试跨批、重连及失效，按首文档回退，不恢复旧凭据。

## 一次性部署迁移

无。

## Runbook for Reviewer

无独立常驻服务。临时回环探针启动构建后的 createServer 与 crewden-desktop --headless-host --isolated-root 临时目录 --im-origin 回环地址，状态通过 /desktop/internal/status 校验，宿主内部 shutdown 和 app.close() 停止。仅用本轮临时身份与随机端口。重跑使用 M1 交接的临时脚本和独立目录。前置为 Node 24.22.1、pnpm 11.7、Cargo，pnpm --filter @nano/im-server build 与 cargo build --manifest-path apps/desktop/Cargo.toml。窄验证用 pnpm exec vitest run apps/im-server/tests/event-sources.test.ts 与 cargo test --manifest-path apps/desktop/Cargo.toml --lib notifications。重连故障由回环代理控制，校验授权、角标和新事件，另查保活分支及宿主测试。无需外部账号。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 空闲投递与恢复 | 无 | 单组 | apps/im-server/src/event-delivery.ts、apps/desktop/src/notifications.rs 及相关测试 | [reviewer] 三个 Scenario 的补发、恢复和切换不退化。[worker] 两种空闲队列零 SQL，跨批和超时不丢，四次握手一次初始轮换，过期可再续，记录 HTTP、SQL、CPU、RSS、I/O、投递和恢复时延与边界。 |
