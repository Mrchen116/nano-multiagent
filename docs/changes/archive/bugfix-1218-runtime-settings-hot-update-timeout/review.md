# Code Review: `bugfix-1218-runtime-settings-hot-update-timeout`

- **Change Unit**: `bugfix-1218-runtime-settings-hot-update-timeout` (Bugfix lite)
- **Base Ref**: `origin/develop` (`f99394e57`)
- **Pre-Fix Reviewed HEAD**: `7b8899e166594e1d016ff7b0b71f0c84c9d9c347`
- **Reviewed HEAD**: `0333a0593072098698e27d00178b3f994e7634d1`
- **Validated At**: `0333a0593072098698e27d00178b3f994e7634d1`
- **Reviewer**: Independent Code Reviewer (`2178f890-3a0e-4275-b0b8-6fe486230ce4`)
- **Spec Delta**: `no spec delta`
- **Overall Verdict**: `Approved`

## Review Results

| 维度 | 审查者 | Verdict | 关键结论 |
|---|---|---|---|
| `WorkerModelCatalogManager.immediateSnapshot()` 与冷启动预热（`apps/node/src/worker-models.ts`） | Independent Code Reviewer | Approved | `hasCachedProbes()` 与 `startColdWarmup()` 的 `wasColdProbes` 判定确保冷态首次探测发现可用引擎后（即使 `auth_status === 'unknown'`）正确通知刷新；热态复用非阻塞 SWR `ensureAuthProbed`，冷态按 `resolved_path` 严格过滤 `authCache`，防止旧路径认证态泄漏。 |
| `installWorkerCatalog` 分区广播、超时围栏与免失活通知（`apps/node/src/worker-catalog-service.ts`） | Independent Code Reviewer | Approved | `applyNodeRuntimeSettings` 采用 `immediateSnapshot()` 避免阻塞于可执行/认证探测；仅修改 `tool_approval_model` 时跳过无谓的 `fanOutWorkerCatalog`；冷启动未预热时不向存活分区下发合成 `available: false` 而交由后台刷新；`runtime.workers.catalog.updated` / `runtime.approval.reviewer.updated` / `runtime.guardrail.updated` 均保留直接 `.request(...)` 调用并受 5s 单分区超时、1.5s 有界同步等待与 `approvalRevision` 围栏重试保护；`reclaimDormantOrdinary()` 改为异步执行；以 `notifyImCapabilitiesChanged()` 替代 `publishCatalogChange()` 避免误清热态 `ConfigurationInspector`。 |
| 本地 Bridge IPC 超时与不可达区分（`apps/node/src/local-admin.ts`、`apps/node/src/solo-bridge.ts`） | Independent Code Reviewer | Approved | `requestBridgeUpdateRuntimeSettings` 返回区分 `ok` / `error` / `timeout` / `unreachable` 的联合类型，默认超时放宽至 20s，超时回调先结算再销毁 socket，提前断连立即返回 `unreachable`，并通过 `socket.setEncoding('utf8')` 安全解码分片多字节 UTF-8；`updateLocalNodeConfig` 与 `solo-bridge.ts` 对 `timeout` 返回 `504 runtime_settings_bridge_timeout` 且不误触发整机服务重启或覆盖磁盘配置。 |
| Desktop Rust 宿主错误信封契约核验 | Independent Code Reviewer | Approved | 逐链路核查 `local-admin-cli.ts` -> `generated_desktop_local.rs`（`valid_admin_failure` 允许 `400..=599`）-> `local_node.rs` -> `host_server/node_lifecycle.rs` -> `checked_json_response` -> `desktop-api.ts`（`DesktopApiError`），`504` + `runtime_settings_bridge_timeout` 完整通过宿主与前端全部校验。 |
| Desktop 保存栏状态与错误提示（`use-desktop-local-node.ts`、`desktop-local-save-bar.tsx`） | Independent Code Reviewer | Approved | `localizeConfigSaveError` 为 `runtime_settings_bridge_timeout` 提供明确中英文提示（说明未重启本机服务）；`configMutation.onMutate` 清理旧错误与提示；保存栏在 pending 时锁定模式（防 10s `inspectQuery` 轮询导致重启中途文案回跳）、抑制旧错误红框、消除落定瞬间 1 帧 `.warn` 闪烁，并在重启（约 30–60 秒）与慢热更新（>4s，约 1 分钟）场景呈现清晰反馈。 |
| 回归测试覆盖与仓库门禁 | Independent Code Reviewer | Pass | 新增并实跑后端 6 组 Vitest（44 passed, 1 skipped）与前端 3 组 Vitest（20 passed），完整覆盖挂起 bridge 504、冷启动与路径失配认证过滤、真实 `guardrail.enabled=false` 异步 `reclaimDormantOrdinary`、`cli-main` guardrail 超时、审批重试与 `approvalRevision` 围栏、跨分片多字节 UTF-8 解码与保存栏各状态；`pnpm build`、`pnpm typecheck`、`pnpm inventory:contracts`（6,590 observations, 0 errors）、`scripts/check_source_size.py`（0 blocking）与前端 `npm run build` 全通过。 |
| 契约 Delta 与平台对等 | Independent Code Reviewer | no spec delta | Bugfix lite 缺陷修复，与 `docs/specs/gateway/tool-approval.md` 及 `docs/specs/im/desktop-client.md` 一致；`fix.md` 已声明 `Platform-Parity-Exempt:`（Desktop 本机节点专属设置与保存栏，Web/iOS 不管理本机守护进程桥接）。 |

## Findings

1. **[HIGH][F1][已修复 `0333a0593`] 冷启动 `immediateSnapshot()` 合成 `available: false` 污染存活分区并抑制后台探测**：
   - 修复：新增 `WorkerModelCatalogManager.hasCachedProbes()`，在 `startColdWarmup()` 中记录 `wasColdProbes` 并在冷态首次发现可用引擎时通知 `onAuthChangedCallback`；`applyNodeRuntimeSettings` 在 `!probesWarm` 时跳过向存活分区下发合成 `available: false` 并触发后台 `refreshWorkerCatalogAndBroadcast('always', ...)`。复审确认 **closed**。
2. **[MEDIUM][F2][已修复 `0333a0593`] `immediateSnapshot()` 未过滤 `resolved_path` 失配的 `authCache` 且热态跳过非阻塞 SWR**：
   - 修复：热态（`probes.length > 0 && hasWarmAuthCache(probes)`）直接调用非阻塞 SWR `ensureAuthProbed(probes, false, { allowStaleWhileRevalidate: true })`；冷态严格按 `probe?.available && probe.resolved_path === entry.resolvedPath` 过滤 `authCache`。复审确认 **closed**。
3. **[MEDIUM][F3][已修复 `0333a0593`] `DesktopLocalSaveBar` 重试期间保留红框 `.error`/`role="alert"` 及落定 1 帧 `.warn` 闪烁**：
   - 修复：`configMutation.onMutate` 清理旧错误与提示；派生 `showError = !configMutation.isPending && Boolean(saveError)` 与 `activeSlowPending = effectivePendingMode === 'hot' && slowPending` 消除重试红框与落定闪烁。复审确认 **closed**。
4. **[MEDIUM][F4][已修复 `0333a0593`] `reclaimDormantOrdinary` 测试未真实触发且缺少重试/围栏/冷启动/保存栏状态覆盖**：
   - 修复：补齐 `guardrail.enabled === false` 下真实调用 `reclaimDormantOrdinary`、审批推送重试与 `approvalRevision` 围栏、冷启动与路径失配、`cli-main` guardrail 超时、UTF-8 分片解码以及保存栏重试/轮询锁定/落定态全套单元测试。复审确认 **closed**。
5. **[LOW][F5][已修复 `0333a0593`] 分区失活清理审批重试定时器、超时先结算再销毁、UTF-8 流式解码与重启轮询防文案跳变**：
   - 修复：在 `markPartitionWorkerCatalogStale` 清理 `partitionApprovalRetryTimers`；超时回调先 `finish({ kind: 'timeout' })` 再 `socket.destroy()` 并改用 `socket.setEncoding('utf8')`；`DesktopLocalSaveBar` 锁定 `pendingMode` 并在 `isPending` 期间保持可见。复审确认 **closed**。

## 流程收口

- **归档路径**: `docs/changes/archive/bugfix-1218-runtime-settings-hot-update-timeout/`
- **总评**: `Approved`
- **开放问题**: 无
