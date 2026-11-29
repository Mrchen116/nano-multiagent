# bugfix-826 单线程 Gateway 重启遇到历史孤儿回执

## 原始报告

> 修复 Mini Gateway 在重启后被历史孤儿回执反复阻塞恢复的问题。
>
> 请用隔离测试确认真实失败路径、精确区分明确终结的回执与仍需重试的失败，保证继续恢复其他会话。
>
> 验收应证明历史终态回执缺失不会阻塞重启恢复、已有消息和投递记录保留，以及瞬时错误仍可重试。

## 现象 / 复现

v2.3.0 的 Mini 已注册并持续心跳，本地 Gateway 仍为 `ready=true, connected=false`。部署前备份中已有同一批 26 条候选。原消息存在，本地投递已确认、执行证据已终结，本地回执缺失，IM 已无相应任务。旧日志也出现过同类错误。任务何时消失尚无定论。

在基线 `61a245256` 用合成单线程会话复现。已确认的投递进入恢复候选，回执被拒绝后 `SingleThread.recover()` 抛出该错误。报告中的现场记录留在私有部署目录。

## 根因

[perf-748 的恢复设计](../perf-748-idle-session-recovery/motivation.md) 要求从持久事实找回待办，保留已完成的输入与交付。`NodeStore` 在本地回执状态与投递终态匹配时才移除派生候选。启动时注册等待生命周期同步，启用 Agent 时会等待单线程会话恢复。对已注册节点，IM 按节点和任务 ID 找不到回执目标时返回 404；WebSocket 在该请求的 error 帧中携带精确错误码。旧的回执路径只在请求正常返回后持久化进度，导致每次注册恢复尝试重复遇到同一拒绝，无法走到 connected 更新。

## 本次审查安排

独立代码审查核对错误分类、终态范围、本地持久化、后续会话和数据保留。以合成 SQLite 及故障注入覆盖可重试分支，以隔离进程重启验证注册与连接状态。

## M1-fix 修复

`276ccdf103a8` 在发送单线程终态回执的边界识别 IM 的明确拒绝。只有 completed / failed 收到类型为 RelayDeliveryError、delivery 为 rejected、code 精确等于 `relay task not found` 时，才继续写本地回执进度。使用既有事务触发器结束该输入的恢复义务。该检查点表示本地回执处理结束；IM 消息与投递状态由原有事实决定。

## 验证

- 修前，隔离栈用本地 recording provider 生成真实对话与回复，构造一个历史终态回执缺口后重启。注册及心跳成功，但本机 ready=true、connected=false，候选仍为 1，日志多次出现同一个缺失目标拒绝。
- 修后，`pytest -q tests/e2e/critical_paths/test_orphan_receipt_recovery_critical_path.py` 通过（45.14 秒）。同一节点连续两次重启完成注册恢复，候选保持为 0，聊天中的原消息和回复 ID、完整投递行保持一致。首轮并行负载下，测试在第二次重启的 15 秒观察窗超时；放宽等待到 60 秒后复测通过。判据始终是本地 connected 和持久状态。
- 六个 Vitest 文件共 66 项通过，包含 `session-recovery`、`single-thread`、`single-thread-batching`、`store`、`single-thread-recovery-native`、`node-connection`。故障注入覆盖其他会话继续恢复、后续批次重试未发送/超时/其他拒绝、非终态 sent 遇到同码仍报错。类型检查、客户端契约、iOS runtime 静态检查和文档检查通过。独立结论见 [review.md](review.md)。

## 部署注意事项

升级 Gateway 后正常启动即可通过既有回执写入收口历史数据，无需手工迁移。部署方只读核对 Mini 本机 ready 与 connected 都为 true、原先受影响的输入退出待恢复候选、原消息及投递记录保留。其他真实待办可以留在索引内。正式环境的结果由部署方记录。
