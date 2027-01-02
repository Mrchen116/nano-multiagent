# Code Review: `bugfix-1217-node-rpc-clock-skew-recovery-and-deleted-agent`

- **Change Unit**: `bugfix-1217-node-rpc-clock-skew-recovery-and-deleted-agent` (Bugfix lite)
- **Base Ref**: `origin/develop` (`f99394e576cf5573bcdbd2b01cbefa74b4f53122`)
- **Pre-Fix Reviewed HEAD**: `98ce3b172e1c125b41dc287deaeb452e74acb3d8`
- **Reviewed HEAD**: `fb8344529e23087d34b312f33ce88d0bc49fe387`
- **Validated At**: `fb8344529e23087d34b312f33ce88d0bc49fe387`
- **Reviewer**: Independent Code Reviewer (`d560b94b-dd03-45b1-9c41-4bf723685f48`)
- **Spec Delta**: `no spec delta`
- **Overall Verdict**: `Approved`

## Review Results

| 维度 | 审查者 | Verdict | 关键结论 |
|---|---|---|---|
| 跨机墙钟偏移免疫（`timeout_ms`、`authorization_timeout_ms`、`server_time_ms`、`clockSkewMs`） | Independent Code Reviewer | pass | `observedClockSkewMs = Math.round(Date.now() - serverTimeMs)` 符号与换算（`deadline_at + clockSkewMs - Date.now()`）精确无误，并在 `WebRelayConnection.receive()` 处理 `node.register` ACK 时同步写入以消除连续帧微任务竞态；新增字段均为可选且非严格，完整兼容新老 IM/Node 混部；`ConfigurationOperations` 将 `authorization_timeout_ms` 归一为本地 `authorization_deadline` 落盘，重试/恢复既不误报过期也不放宽 45s 窗口。 |
| `WebRelayConnection` 关联保真与诊断（`packages/channels/src/index.ts`） | Independent Code Reviewer | pass | `serverRequests` TTL 优先使用相对 `timeout_ms`（上限 `inspectionTimeouts(true).rpcMs`），老 IM 退回偏移修正后的 `deadline_at`；`inspectionReplies` 仍严格拒发过期检查回包，`rpcReplyTypes` 绝不再将回包 `request_id` 篡改为随机 UUID；偏差 `>= 30s` 输出 `clock_skew_ms` 诊断。`web-relay.test.ts`（25/25）覆盖 +120s 偏移下的现代、老 IM `setup` 与老 IM `node.capabilities` 检查帧。 |
| IM 侧 RPC 预算与未关联回包日志（`apps/im-server/src/node-rpc.ts`、`gateway.ts`、`gateway-registration.ts`、`control.ts`） | Independent Code Reviewer | pass | 所有携带 `deadline_at` 的命令同步下发相对 `timeout_ms`，注册 ACK 携带 `server_time_ms`，配置写请求携带 `authorization_timeout_ms`；`onUncorrelatedReply` 为被 `uncorrelatedReplies` 吸收的回包输出结构化日志而不破坏 `lateReply: 'correlated'` 或 `NodeRpc.accept` 返回语义。 |
| 节点控制面解耦与慢/失败 RPC 日志（`apps/node/src/relay-inbound.ts`、`node-rpc.ts`、`node-command-handlers.ts`） | Independent Code Reviewer | pass | `NODE_CONTROL_COMMANDS` 绕过 `connection.lifecycleSync` 并保留 `stopping()`、`updating()` 与 `trackAdmission` 屏障；带 `agent_id` 的命令在 `agentLifecycle?.synchronized` 时仅等待目标 Agent 自身 transition；`rpc_slow` / `rpc_failed` 诊断仅记录经 schema 校验的 `action` 与耗时字段，无密钥/PII 泄露。 |
| 启动期能力探测与超时必回包（`apps/node/src/capability-requests.ts`、`worker-catalog-service.ts`、`runtime-partitions.ts`） | Independent Code Reviewer | pass | 复审已修复首轮 F1：`waitForResidentPartition(candidate, signal)` 与 30s/15s `residentMs` 隔离并受外层请求 `signal` 约束，冷启动超过 `residentMs` 仍在 `deadlineAt` 内可平滑复用常驻分区，取消/超时不发孤儿 `configuration.catalog` RPC；`raceWithSignal` 保护 `inspect` 与 `[workerCatalogPromise, desktopPermissionsPromise]`，超时立即回包。 |
| 已删除/retired Agent 剔除与可恢复删除保护（`apps/node/src/runtime-partitions.ts`、`runtime-recovery.ts`、`runtime-hosts.ts`） | Independent Code Reviewer | pass | `isRetired` 与 `availableFor` 排除 `retired` Agent，`schedulePartitionRecovery` 跳过 `retired` 且遇 `agent_deletion_requested` 不再无限重试，`RuntimeSupervisor.initialize` 跳过其 `frozen_schedules`/`launching`/`ready` 并空值安全标记 `disabled`；复审已修复首轮 F2，保留 `!runtimePurged` 残留删除在 `onReady` 中的 `recoverStop`，避免崩溃恢复卡死在 `assertStopped`。 |
| Web & iOS 模型页状态与超时文案（`model-services-panel.tsx`、`ModelServicesView.swift`） | Independent Code Reviewer | pass | Web 与 iOS 均将「节点离线」与「节点在线但模型状态读取超时/失败」拆分为独立提示与重试动作，草稿与已保存配置保留，保存 504 超时展示明确提示；`models-page.test.tsx` 与 `guardrail-models-nodes.test.tsx`（36/36）通过。 |
| 契约 Delta 与平台对等 | Independent Code Reviewer | no spec delta | Bugfix lite 缺陷修复，协议均为向后兼容可选字段扩展，无破坏性契约变更；Web、iOS、Node 均已同步修改，Desktop (macOS/Windows) 共享 WebView UI 并已在 `fix.md` 声明 `Platform-Parity-Exempt`。 |

## Findings

1. **[HIGH][F1][已修复 `fb8344529`] `apps/node/src/capability-requests.ts` & `worker-catalog-service.ts` — `waitForPartitionStart` 落在 `residentMs` 硬超时内且取消后可能发孤儿 RPC**：
   - 首轮实现把 `waitForPartitionStart` 放在 `residentCatalog` 内部，导致 Windows 冷启动超过 30s（或在 150s `startupMs` 内）时被 30s `residentMs` 提前终止为 `catalog_timeout`，且启动完成后会向刚就绪的常驻分区发送孤儿 `configuration.catalog` RPC。
   - 已在 `fb8344529` 拆分为独立的 `waitForResidentPartition(candidate, signal)`（受外层 `signal` 与 `deadlineAt` 约束，在 `residentTimer` 之前执行），并补齐两个回归用例，复审确认 **closed**。
2. **[MEDIUM][F2][已修复 `fb8344529`] `apps/node/src/runtime-hosts.ts` — `onReady` 跳过未完成 `runtimePurged` 删除的 `recoverStop`**：
   - 首轮实现用 `activeAgents` 过滤 `onReady` 中的 `recoverStop`，可能导致删除中途崩溃重启的 Agent 无法二次确认停机并卡在 `assertStopped`。
   - 已在 `fb8344529` 恢复对 `!deletionLedger.read(agent.agentId)?.runtimePurged && desired === 'disabled'` 的 `recoverStop`，同时维持对 `launching`/`ready`/`frozen_schedules` 的排除，复审确认 **closed**。
3. **[LOW][F3][已修复 `fb8344529`] `apps/node/src/node-rpc.ts` & `packages/channels/src/index.ts` — 诊断 `action` 取自未校验入参与 `observedClockSkewMs` 微任务竞态**：
   - 改为从 `decodeNodeInput` 校验后的 `input` 读取 `action`；在补充老 IM `node.capabilities.resolve` +120s 偏移单测时一并发现并修复了 `observedClockSkewMs` 在 `.then()` 微任务中赋值导致紧邻帧读到 `0` 的竞态（改为在 `receive()` 同步记录），复审确认 **closed**。

## 流程收口

- **归档路径**: `docs/changes/archive/bugfix-1217-node-rpc-clock-skew-recovery-and-deleted-agent/`
- **总评**: `Approved`
- **开放问题**: 无
