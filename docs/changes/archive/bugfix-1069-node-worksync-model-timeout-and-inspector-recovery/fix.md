# bugfix-1069-node-worksync-model-timeout-and-inspector-recovery

- **类型**：Bugfix lite
- **分支**：`unit/bugfix-1069-node-worksync-model-timeout-and-inspector-recovery`
- **基线**：`origin/develop`

Platform-Parity-Exempt: 仅修复 Node/PA/DSH 运行时内部稳定性缺陷（WorkSync 坏记录隔离、模型重试/超时收口、`ConfigurationInspector` 启动恢复），不涉及 Web/Desktop/iOS 客户端界面或共享前后端契约变更。

## 问题与根因

本次收口三项内网已证实的 P1 节点与 DSH 运行时稳定性问题：

1. **单条损坏的 Work journal 记录或异常批次导致整节点 `WorkSync` 永久瘫痪（Intranet #2 / A6）**
   - 写侧：`InboxStore.append()` 在 JSON 序列化之前校验对象（可能漏过 `NaN`/序列化变形），`appendAfterWork()` 写入 `work_waiting_facts` 前未校验 `decodeWorkEvent`，`rolloverJournal()` 回填历史会话元数据时未校验。
   - 读侧与同步侧：`InboxStore.journal()` 对单条历史坏行抛出未分类错误，导致 `WorkSync.synchronize()` 每轮在同一游标处反复崩溃，整节点所有 Agent 的 Work 同步被永久卡死；此外多事件批次中若包含一条被 IM 返回 `400 invalid_event` / `invalid_scope` 的记录，整批直接暂停导致无关 Agent 一起阻塞。

2. **Turn 永久卡在 `running` 且无任何错误（Intranet #3 / A7）**
   - `packages/dsh-integration/src/model-connection-retry.ts` 中 `attachModelConnectionRetry` 在 `connectionFailed` / `upstreamConnectionFailed` / `isModelStreamIdleTimeout` 上无限重试，没有最大重试次数和总时长预算。一旦当前 turn 执行过工具调用导致 `canSwitch()` 为 `false`，turn 会永久保持 `running`。
   - `apps/node/src/main.ts` 将所有 `model.check` RPC 统一转发给 `SingleThread.modelCheck`，导致 subagent 会话抛出 `Error('Unknown session')`，且 Global 主会话误入 `SingleThread.reconcile`。
   - `RpcPeer.request` 缺少可选超时，`ModelFallback.checkPublished` 缺少独立超时控制，`ModelFallback.schedule` 在流空闲超时后重试 `checkPublished` 的 `while` 循环缺少总预算，导致 host 失联或挂起时 turn 永久卡在 `switching`。

3. **`ConfigurationInspector.recover()` 遇缺失 `inspection.json` 的残留目录或 Windows 特权进程 PID 复用导致永久 503（Intranet A2）**
   - 路径 ①：节点若在 `prepareProfile` 阶段、写入 `inspection.json` 之前崩溃，重启后 `recover()` 读取 `inspection.json` 收到 `ENOENT`，直接抛出 `catalog_cleanup_failed` 且永不自愈。
   - 路径 ②：Windows 下 `processInfo()` 遇到高权限/系统进程复用旧 PID 时 `CommandLine` 为 `$null`，此前因 `command` 为空直接走到 `groupAlive(pid)` 抛出 `catalog_cleanup_failed`，永远无法到达基于进程启动时间的 PID 复用判定逻辑；同时 POSIX `processInfo()` 缺少进程启动时间判定支持。

## 修复方案

1. **WorkSync 写前校验与损坏记录隔离滚动恢复**
   - `packages/personal-assistant/src/inbox.ts`：
     - 导出 `WorkJournalCorruptError` 与 `QuarantinedWorkJournalEntry`，新增 `work_journal_quarantine` 审计表。
     - `append()` 先完成 JSON 序列化再做 `decodeWorkEvent(JSON.parse(body))` 校验；`appendAfterWork()` 在任何 SQLite 查询或延迟入队之前即执行序列化校验；`rolloverJournal()` 回填 `session_registered` 时逐条校验并跳过损坏的旧元数据。
     - `journal()` 检测 JSON/codec/seq 一致性，异常时抛出带 `seq`/`eventId`/`reason` 的 `WorkJournalCorruptError`。
     - 新增 `quarantineCorruptJournal(throughSeq, rejectedReasons?)`：在单事务中将未确认的坏行转存至 `work_journal_quarantine`，滚动生成新 `journal_id`，重播有效已注册会话并顺序保留其余未确认有效事件，保证与 IM `resolveSeqOffset` / `canonical_seq` 单调连续契约一致。
   - `packages/personal-assistant/src/work-sync.ts`：
     - 捕获 `WorkJournalCorruptError` 后通过 `onError` 上报带 `seq`/`event_id`/原因的告警，执行隔离滚动并切换新游标继续同步（单次同步内有界防护防止死循环）。
     - 多事件批次收到 IM `400` 校验错误时先退化为单事件提交，推进前置正常事件；若单事件仍被服务端以 `invalid_event` / `invalid_scope` 拒绝则隔离该单条记录并继续流转其他 Agent；保留 `409` / `413` / `local_journal_gap` / `invalid_cursor` 原有暂停语义。

2. **有界模型连接重试、`model.check` 会话路由修正与 RPC/Fallback 超时预算**
   - `packages/dsh-integration/src/model-connection-retry.ts`：为 `attachModelConnectionRetry` 增加最大重试次数（默认 8 次）与总重试时长预算（默认 5 分钟，支持构造选项与测试环境变量覆写）；超限后返回 `undefined` 结束重试，使 turn 以真实错误终止。
   - `apps/node/src/main.ts` 与 `packages/personal-assistant/src/single-thread.ts`：`model.check` 入口先检查会话是否属于活跃 `single_thread` 绑定，subagent 与 Global/history 会话直接返回 `{ published: false }`，不抛异常、不触发 `SingleThread.reconcile`。
   - `packages/dsh-integration/src/rpc.ts`、`packages/dsh-integration/src/index.ts`、`packages/dsh-integration/src/model-fallback.ts`：
     - `RpcPeer.request` 支持可选 `timeoutMs` 并在超时后清理 pending/timer，抛出 `RpcError(-32001)`；`index.ts` 对 `model.check` 启用 15 秒超时。
     - `ModelFallback.checkPublished` 增加独立超时保护（默认 15 秒），`ModelFallback.schedule` 重试循环增加最大次数（默认 5 次）与总时长预算（默认 120 秒），耗尽后以 `PERSISTENCE` 错误收口 `ModelRun`。

3. **`ConfigurationInspector` 残留目录清理与特权 PID 复用识别**
   - `packages/dsh-integration/src/configuration-inspector.ts`：
     - 跟踪活跃 `activeHomes`，在 `recover()` 中跳过正在使用的目录；读取 `inspection.json` 遇到 `ENOENT` 时安全删除孤儿目录、累加 `orphanTotal` 并记录 `reason: 'missing_lease'`，而对存在但损坏的 `inspection.json` 仍 fail-closed。
     - Windows `processInfo()` 在 `CommandLine` 为空但 `startMs` 有效时返回 `{ command: '', startMs, children }`，让 `recover()` 通过进程启动时间与 `inspection.json` 时间戳比对识别特权进程 PID 复用；POSIX `processInfo()` 通过 `LC_ALL=C ps -p <pid> -o stat=,lstart=,args=` 获取秒级下取整启动时间，并结合 `otherGroupMemberAlive(pid)` 安全判定 PID 复用。

## 回归测试覆盖

- `packages/personal-assistant/tests/work-sync.test.ts`：写侧 `append`/`appendAfterWork` 校验拒绝、损坏历史行自动隔离滚动恢复与同行 Agent 持续流转、多事件批次单条服务端 `400 invalid_event` 隔离。
- `apps/im-server/tests/e2e/work-registration-recovery.test.ts`：离线修复脚本回归 + 真实 IM 服务端在线自动隔离滚动恢复验证。
- `packages/dsh-integration/tests/rpc.test.ts`：`RpcPeer.request` `timeoutMs` 超时与后续请求隔离。
- `packages/dsh-integration/tests/model-timeout-recovery.test.ts`：工具调用后连接重试预算耗尽收口为真实错误；`model.check` 挂起触发超时并耗尽 `ModelFallback.schedule` 预算后以 `PERSISTENCE` 结束。
- `packages/personal-assistant/tests/model-fallback.test.ts`：`SingleThread.modelCheck` 对未知/subagent 与 Global 会话直接返回 `{ published: false }`。
- `packages/dsh-integration/tests/configuration-inspector-recovery.test.ts`：缺 `inspection.json` 孤儿目录自愈、损坏 `inspection.json` 仍 fail-closed、Windows 特权进程 `CommandLine=null` PID 复用恢复与旧子进程保护、POSIX PID 复用恢复。
