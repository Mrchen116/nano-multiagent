# perf-1256 千人 IM 容量设计

> 对齐 motivation.md v1

## Changelog

## 现状分析

### 涉及范围

apps/im-server 的 server 装配同步 SQLite、Messaging 和 Gateway。消息提交后按当前权限投影和回放，客户端以 receipts_changed 作为重新读取提示。详见 motivation 基线。

### 既有约束

IM 只用 product-contracts。保留私聊观察权、历史消息、PA 事实、回执资格、单调游标与当前权限。禁止以长期授权缓存、跳过持久化或减少必要交付换速度。

### 可复用能力

复用 message_receipts 权威、现有事件与 replay、conversationRowAccess、批量 session 校验和流式 ACK。通过 IM 内部模块隐藏 SQL 与调度，不引入新协议或外部基础设施。

### 相关历史

perf-666 已合并节点增量，bugfix-1070 已优化 FTS。追踪剩余同步成本，保持终态索引与搜索恢复。

## 架构总览

保持一个 IM 中心和一个写入顺序。将收件变化、可见候选查询、准入策略、增量投递分别局限在对应域。按数据规模优化真实路径，再用独立负载驱动验证组合。多副本需要跨实例游标和节点路由，当前先验证单中心。长期事件增长先测量、记录预算，保留可恢复事实，不引入未经契约确认的历史裁剪。

## 关键决策与接口数据流

1. 人类高扇出群送达和已读事务中，以 (conversation_id,sender_user_id) 去重持久记录待发提示，首个待办开启固定约 200 ms 窗口。刷新时按会话合成无明细的标准事件并在同一事务删除待办，提交后只提示当前仍有权的受影响发送者各设备。重启扫描待办，失败重试；回放保留现有无明细的会话级失效提示。单聊、小群保持即时。M1 在 schema 的回执区、server 生命周期和 messaging 回执区实施，M2 在 PA 区、索引区和列表区并行。M4 保留 M1 的 Gateway 调用方式，交叉测试确认。 按提交顺序分配事件游标，验证重连提示数量按窗口收敛。
2. joined 列表先用按用户索引查参与、历史、拥有的 Agent/PA 候选，去重后再按既有规则过滤、排序、投影。PA 观察从当前参与者匹配有效绑定，保留排除、去重与生命周期判定。旧库与新库使用相同定义，增量索引与触发器在已有打开流程幂等处理。
3. 集中接入通过精确出口 IP 的显式运营白名单扩大该来源 WS 握手和票据查询预算（包含无效票据，绝不依据未验证头部）。登录和刷新相同策略。默认来源限额不变，单来源额度有界，不得把共享反代直接配置成出口；保留目标、票据、每人连接数、代理信任与密码计算保护。定期 guard 复用批量查询。恢复状态优先减少重复工作，现有协议必须下发的状态不省略。 验证默认 429 与 Retry-After、无效及重用票据、撤权和集中恢复。
4. 流式写入在同一同步事务中校验当前写者、代际、会话，复用现有连接级有界编译缓存，缩小读写列和投递候选范围，不缓存授权结论。保留 UTF-16 offset、幂等键、重放与终态全文。实测独立磁盘 FULL 每 100 增量需 237 ms。允许 Gateway 对同轮或短窗口（不超过 10 ms，限定条数与字节）的并发增量做组提交，单帧 savepoint 隔离错误，刷盘前复核节点连接和权限，后续非增量先冲刷，提交后按序发布与 ACK，提交失败不得发成功，关闭排空。直接同步调用保留语义。持久化安全配置保持默认。
5. 增加可独立运行的容量驱动。文件库、真实 HTTP 和用户 WS、合成会话与节点流，分开报告内部测量。固定到达率计时包含排队，记录有效样本、错误、尾延迟、送达计数与资源。针对发现继续在相应 feature 上补验，分支逐个合入 codex/perf-1256-im-capacity。

## 契约

no spec delta。conversations-messages 的回执承诺是发送者实时看到准确状态，失效通知次数不构成契约；auth-tenancy 保持来源及账号限流，gateway-relay 保持断线恢复和流式顺序。无模型可见内容、工具或随包技能变化，无一次性部署迁移。

## 五端对齐矩阵

| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| Web | shared | 同一 HTTP/WS 回执与会话读取 |
| Desktop (macOS) | shared | WebView 与后台复用事件 |
| Desktop (Windows) | shared | 同一同步游标及接入 |
| iOS | platform-exempt | 保持 Swift 已消费的事件与回执查询字段，服务端合并重复刷新 |
| Node (macOS / Windows / Linux) | shared | 同一增量与确认协议 |

## 本次审查安排

| 编组 | 能力 | 问题与证据 |
|---|---|---|
| IM | change-code-review、performance-review、product-journey-review | 实现、权限、恢复、收发一致性与负载，核对各 M 测试和隔离服务端 HTTP/WS 脚本原始结果 |

后端优化无新增 UI 决策或操作路径，不录屏。已有用户旅程用真实协议和数据库核对。没有模型行为改动。

## Runbook

在独立 worktree 用锁定 pnpm 依赖编译 product-contracts，运行 IM Vitest 定向及扩展套件。M5 使用本机环回临时端口、唯一临时目录与合成账号会话，启动 createServer，HTTP 使用有效登录态取票、用户 WS resume、真实 Gateway WS 注册上行、收发与恢复核验、排空并关闭回收。审查者可独立重跑，原始产物在 worktree 忽略目录。混合目标连续至少 60 秒，1000 在线、50 消息/s（含接收侧 HTTP 送达回执）、列表至少 2 次/s、100 路 Agent 各至少每秒 5 次增量，探索 10 次/s。核对计划与实际计数、正文、零丢失和 motivation 分位值，计时含排队，混合未过继续优化。群回执、50k 会话与 1000 PA 另作放大测试。相同环境及输入比较基线与候选的群广播、查询、流式开销，报告边界。 每个独立身份在 resume 后再收 pong 方算就绪。用唯一消息标记和流 offset 排空核对重复与遗漏。

## Milestones

独立可回退的 feature，以分支隔离，M1/M2 分别改 messaging.ts 的回执和列表区域，合并时检查交叉影响。

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1-receipts | 大群回执 | 无 | A | messaging 回执、通知及测试 | [reviewer] 准确可恢复 [worker] 重试、崩溃与帧数 |
| M2-directory | 会话及 PA 候选 | 无 | A | messaging 列表、schema/db 及测试 | [reviewer] 权限排序和观察一致 [worker] 50k 会话与旧库 |
| M3-admission | 企业接入 | 无 | A | identity、用户流准入、server guard | [reviewer] 集中接入及防滥用 [worker] 限流与撤权回归 |
| M4-stream | 流式投递 | 无 | B | gateway、message-records、chat-streaming、数据库辅助及测试 | [reviewer] 正文顺序与恢复 [worker] 幂等、权限和吞吐 |
| M5-capacity | 可重复容量验证与调优 | M1–M4 | C | IM 负载驱动及瓶颈所在路径 | [reviewer] 千人并发收发 [worker] 真实连接、延迟、边界和资源核验 |
