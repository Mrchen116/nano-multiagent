# Independent Code Review: `bugfix-1232-local-bridge-receipt-safety`

- **Change Unit**: `bugfix-1232-local-bridge-receipt-safety` (Bugfix lite)
- **Reviewer**: Independent Code Reviewer (Adversarial Review, fresh context)
- **Base Ref**: `origin/develop` (`4b4e800b07fefec67fcce6610f487b73691f0cac`)
- **Reviewed HEAD**: `cf04923bea27d342ccafeb172c31518d1bcff532`
- **Validated At**: `cf04923bea27d342ccafeb172c31518d1bcff532`
- **Spec Delta**: `no spec delta`
- **Overall Verdict**: `Approved`

## 审查结果

| 维度 | 审查者 | 判断 | 关键结论 |
|---|---|---|---|
| Desktop Rust 本地桥接回执安全（`local_bridge.rs` / `node_lifecycle.rs` / `node_admin.rs`） | Independent Code Reviewer | pass | 核实 `LocalBridgeCallOutcome::Unreachable` 与 `ReceiptLost` 边界：已将帧校验与序列化前移至 `connect_bridge_for_rpc` 之前（`prepare_local_bridge_frame`），连接前校验失败不再打开套接字，连接后所有写/读/解析错误均无歧义归类为 `ReceiptLost`。`runtime_settings_converged` 准确比对归一化后的 `worker_runtimes`、`tool_approval_model` 与 `environment`；`handle_local_config` 收敛成功返回 `200 OK` + `restarted: false`，未收敛 fail-closed `503`；ACP upsert/delete 均 fail-closed `503`。 |
| Node TS 桥接客户端与 `solo-bridge` 回执安全（`local-admin-bridge.ts` / `local-admin.ts` / `solo-bridge.ts`） | Independent Code Reviewer | pass | 核实 `sendBridgeRpcFrame` 在连接前完成 JSON 序列化并仅在 `connect` 后置 `writeStarted = true`。独立审查发现并修复 `requestBridgeImportModels` 与 `requestBridgeSyncAgentKnowledge` 原先在 `timeout`/`receipt_lost`/畸形回执时折叠为 `null` 导致 `solo-bridge.ts` 盲目回退直接覆盖磁盘配置与凭据的漏洞，改为仅在真实 `unreachable` 时返回 `null`，写后丢回执与超时分别 fail-closed 返回 `503`/`504`。 |
| 回归测试与门禁（`local_bridge_receipt_safety.rs` / `local-bridge-receipt-safety.test.ts`） | Independent Code Reviewer | pass | Cargo `host_server::tests::local_bridge` 7/7 通过；`@nano/node` build + typecheck 通过；Node Vitest 5 个测试文件（含新增 `requestBridgeImportModels` / `requestBridgeSyncAgentKnowledge` 写后丢回执 503 vs 未连接 `null` 用例）29 passed / 1 skipped；`check_source_size.py` 0 阻断，`check_change_unit_archived.py` 与 `check_platform_parity.py` 均通过。 |
| 契约与平台影响 | Independent Code Reviewer | pass | 仅加固 Desktop Host 与 `@nano/node` 本地 IPC 客户端，不改动共享 wire schema、IM 服务端或跨端 UI 契约，公开导出与返回类型完全向后兼容。 |

## Findings 与关闭

1. **已修复（High）**：`apps/node/src/local-admin-bridge.ts` 中 `requestBridgeImportModels` 与 `requestBridgeSyncAgentKnowledge` 此前对 `receipt_lost`、`timeout` 及畸形回执均返回 `null`，会导致 `apps/node/src/solo-bridge.ts` 在活守护进程场景下静默回退直接覆写 `.credentials.yaml` 与 `config.yaml`。已在 `cf04923be` 中改为 fail-closed 返回 `503`/`504` 错误结构，并保留真实 `unreachable` 的 `null` 离线回退，补齐单测验证。
2. **已修复（Medium）**：`apps/desktop/src/host_server/local_bridge.rs` 中 `call_local_bridge_rpc` 此前先建立 IPC 连接再校验请求帧，且按 `ErrorKind::InvalidInput` 区分连接后写错误；已在 `cf04923be` 中拆出 `prepare_local_bridge_frame` 在连接前完成校验与编码，消除无效连接与误判可能；同步在 `sendBridgeRpcFrame` 中将 `JSON.stringify` 前移至 `net.connect` 之前。

## 流程收口

- **归档路径**: `docs/changes/archive/bugfix-1232-local-bridge-receipt-safety/`
- **总评**: `Approved`
- **开放问题**: 无
