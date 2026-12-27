# Gate 2 Design Review — `refactor-1019-resident-capability-catalog`

## Round 1 (2026-12-19, `design.md` v1)

### Verdict
Changes Requested

### Blocking Findings
1. **`R1-C1` [CRITICAL]**：模板采样未指定 `createScope(host, {})` + `await probe.dispose()`（缺少 `kScope` 会直接写入 `layers.global` 与 `dsh-base` 的 `send_message` 冲突并污染在线 Agent）；`ContextRolloverEngine` 未隔离 `compaction` 域会覆盖主进程 `compaction` 服务；`Cron.apply` 内部 `scoped.inject` 为异步子 fiber，需显式等待 `nanoScheduleOwner` 注入栅栏。
2. **`R1-C2` [CRITICAL]**：`CapabilityRequests.catalog` → 常驻 DSH `configuration.catalog` → 反向 RPC `configuration.inspect` 双跳会丢失 `AbortSignal` / `deadlineAt` / `requestId` / `nodeCatalog`，且失败时会被外层 catch 触发二次冷启；同时 `residentCatalog` 漏传 `freshDefaultWorkspace` 且冗余传 `providers`。
3. **`R1-C3` [CRITICAL]**：`ConfigurationInspector` 成功路径异步 `release(slot)` 若将已完成 flight 留在 `this.flights` 且允许 `finish()` 置 `abort`，会导致 200ms 窗口内同 key 请求进入 `waitForRelease` 无限微任务递归；且需明确 `pendingReleases` 排队等待 `maxWorkers` 及 `configuration-inspector.test.ts:46-47, 217-219` 同步清理断言的适配。
4. **`R1-C4` [CRITICAL]**：4 项等价与安全边界缺口：① `!config.workspace` 时 `contextTools` 不应标 `source_group: 'workspace'`；② `dsh-agent-context` 禁用判定需同时覆盖 `dependencies['dsh-agent-context']`（对齐 `agent-context.ts:15-21`）；③ `isIsolatedPreviewHome` 需严格对齐 `index.ts:829`（新建 `preview` 无 `agentHome` 不应扫描目标目录遗留 `.nanoassistant/plugins` 或 `workflows`）；④ 共享 `host` 上的 `globalPluginTools` 须按 `config.extensions.global` 与 `freshDefaultWorkspace` 过滤防跨 Agent 泄漏。
5. **`R1-W1` [WARNING]**：`WorkerModelCatalogManager` SWR 后台刷新须将 `persist()` 移入每 runtime `run` 内部、加按 runtime 单调递增 `authGeneration` 防止与 `refresh()`/`removeRuntime()` 覆盖竞态、在 `main.ts` 避开 `relay` TDZ，并在 `onAuthChanged` 时同时触发 `fanOutWorkerCatalog()` 与 `notifyImCapabilitiesChanged()`。
6. **`R1-W2` [WARNING]**：`motivation.md` Scenario 3 关于“已停用且含已安装私有插件的助手不启临时进程”的表述与 `design.md` / delta-spec 存在矛盾，需统一口径。

### Non-Blocking Notes
- `R1-R1`：`GlobalMode.apply` 需传完整 `{ mode, executionMode, personal }` 以保证 `read_worker` 及描述逐字节等价。
- `R1-R2`：Parity Test 需覆盖 `preview()` 全 feature 开启口径下 `toolAllowlist: undefined` 与显式 `toolAllowlist` 两种配置。
- `R1-R3`：跨 spec 核对确认 `docs/specs/gateway/agent-capabilities.md` 为唯一需更新的 canonical spec；五端对齐矩阵与 G1/G2 审查安排合规。
- `R1-R4`：常驻目标分区查找应使用 `runtime.partitions.get(RuntimePartitions.key(candidate))` 而非 `forAgent`。

## Round 2 (2026-12-19, `design.md` v2)

### Verdict
Approved

### Verification Summary
- **`R1-C1` Closed**：`design.md` 明确使用 `createScope(this.host, {})` + `await probe.dispose()`、`ContextRolloverEngine` 独立 `compaction` Symbol 隔离、以及 `Cron` 唯一 `probeId` + `nanoScheduleOwner` 注入栅栏，`GlobalMode` 完整传入 `{ mode, executionMode, personal }`（`R1-R1`）。
- **`R1-C2` Closed**：`catalogInput` 增加可选 `residentOnly?: boolean`，常驻不符时在 < 2ms 返回 `resident_catalog_ineligible`（符合 `sanitizeRpcData` 校验规则）且不走反向 RPC；`CapabilityRequests.catalog` 保留完整 `AbortSignal`/`deadlineAt`/`requestId`/`nodeCatalog` 回退隔离检视，不二次冷启，双路径同步写入 `modelReasoningCache`，并按 `runtime.partitions.get(RuntimePartitions.key(candidate))` 定位分区（`R1-R4`）。
- **`R1-C3` Closed**：异步 `release(slot)` 状态机完整闭环（`flight.completed` + 完成即移出 `flights` + `pendingReleases` 排队等待 `maxWorkers` + `close()` 全量收敛 + POSIX 成功路径 `immediate: true` 跳过 150ms sleep），并将 `configuration-inspector.test.ts:46-47, 217-219` 适配纳入风险与里程碑退出标准。
- **`R1-C4` Closed**：4 项等价/安全边界（`!config.workspace`、`dsh-agent-context` 含 `dependencies` opt-out、`isIsolatedPreviewHome` 对齐 `index.ts:829,835`、`globalPluginTools` 防泄漏）及 `preview()` 全 feature 选择口径（`R1-R2`）全部闭合。
- **`R1-W1` & `R1-W2` Closed**：`WorkerModelCatalogManager` SWR 落盘内移、`authGeneration` 防覆盖、`setOnAuthChanged` 避开 `relay` TDZ 且同步触发 `fanOutWorkerCatalog()` 与 `notifyImCapabilitiesChanged()`；`motivation.md` Scenario 3 已与 `design.md` / delta-spec 完全对齐。
