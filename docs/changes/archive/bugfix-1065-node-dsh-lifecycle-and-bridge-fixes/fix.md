# bugfix-1065: 修复 Node/DSH 分区休眠唤醒死锁、巡检 spawn 残留、Windows 锁误抢占与 Solo→Team 免密导入问题

## Relations

- Related: bugfix-1064-onboarding-model-setup-and-stream-fixes, feat-910-align-dsh-model-settings

## 原始报告

基于最新 `develop`（`7ce7b2c6f`）的系统性缺陷审计，定位到 7 个确切、无产品决策争议的 Node 与 DSH 运行时缺陷：

1. `reclaimDormantOrdinaryIfEmpty()` 调用 `RuntimeSupervisor.shutdown()` 永久置 `stopping = true`，导致 `ordinary` 休眠后永不可唤醒（抛 `Agent is disabled`），且在有 API provider 的节点上触发 Relay 重连时连带瘫痪存活的 CLI Agent。
2. `runtime-partitions.ts:470` 未排除 `partition.state === 'dormant'`，导致休眠态 `ordinary` 执行带 `initialRole` 的 `configuration.prepare`（含零 API 团队节点 Solo→Team 首次导入助手）被误判为崩溃恢复中而永久阻塞。
3. 零 API / 纯 CLI 节点取消自定义模型验证或 `ModelSetup.stop()` 时，仍无条件调用 `model.setup.cancel`（及 `model.setup.cancelVerify`），强行唤醒休眠中的 `ordinary` DSH。
4. `model-setup.ts` 的 `discover()` 直接调 `this.runtime.request` 绕过 `requestRuntime()`，本机 DSH 不可用时被误报为 `connection_failed` 而非 `verifier_unavailable`。
5. `solo-bridge.ts` 从本机团队导入免密自定义模型服务时，将占位凭据 `nano-local-proxy` 误标为 `credential_stored: true`（导致后续换地址被误拦），且在目标团队已有同名服务真实密钥时会被占位凭据覆盖。
6. `packages/dsh-integration/src/configuration-inspector.ts` 在子进程 `spawn` 失败（`pid === undefined`）时仍写入缺少 `pid` 的 `inspection.json`，且 `terminateWorker()` 直接 rethrow `worker.exited` 跳过目录清理，永久毒化该节点所有后续巡检（重启 Gateway 也不自愈）。
7. Windows 下 `apps/node/src/lifecycle.ts` 的 `isProcessIdentityAlive()` 遗漏 `currentWindowsBootFileTime()` 异常降级，导致 `boot-filetime` 超时（15s）后落入外层损坏清理分支并用过期 `dirStat` 误抢占活动 Gateway 进程锁。

## 现象 / 复现

- 启动 `ordinary` 后删除或切走最后一个 DSH Agent 触发回收休眠，再唤醒 DSH 或触发 Relay 重连 → `Error('Agent is disabled')`。
- 零 API 团队节点处于 `ordinary.state === 'dormant'` 时执行带 `initialRole` 的 `configuration.prepare` → 抛出 `Runtime recovery pending; initial ROLE outcome may be unknown`。
- 休眠节点在自定义 API 探测阶段点击取消 → 唤醒 `ordinary` DSH。
- `ConfigurationInspector.launch()` 遇到 `spawn` 错误（如无效 `cwd` / 权限受限）→ 残留缺少 `pid` 的 `inspection.json`，后续全部 `inspect()` 永久抛 `catalog_cleanup_failed`。
- Windows `boot-filetime` 探测失败/超时 → `reapDeadProcessLockUnlocked()` 与 `reapDeadGuardDir()` 误删活动锁文件。
- Solo→Team 导入免密自定义服务 → 团队配置出现 `credential_stored: true` 或覆盖团队已有真密钥。

## 根因

1. `RuntimeSupervisor` 仅有一次性终态 `shutdown()`，未提供可再次 `start()` 的休眠停止方法 `suspend()`，且 `reclaimDormantOrdinaryIfEmpty()` 未与并发 `startPartition('ordinary')` 串行化。
2. `runtime-partitions.ts:470` 以 `!partition.runtime.available` 概括崩溃恢复，未区分主动休眠 `partition.state === 'dormant'`；`solo-bridge.ts:1211` 在写入 provider 前对休眠分区空跑 `deps.runtime.start()`。
3. `runtime-partitions.ts:423` 对 `model.setup.cancel` / `model.setup.cancelVerify` 同样触发休眠分区拉起；`model-setup.ts` 未记录当前操作是否使用常驻 DSH（仅 `login` 持有 DSH 事务）。
4. `model-setup.ts:discover()` 未复用 `requestRuntime()`。
5. `solo-bridge.ts:mergeImportedSoloModels` 未区分占位凭据 `nano-local-proxy` 与真实密钥。
6. `configuration-inspector.ts:305` 未校验 `typeof pid === 'number'` 即写 `inspection.json`，`terminateWorker()` 未捕获无 `pid` 时的 `worker.exited` 拒绝。
7. `lifecycle.ts:185` 未对齐 `ownedState()` 的 `.catch(() => null)` 降级，且 `reapDeadProcessLockUnlocked()` / `reapDeadGuardDir()` 将探测错误与文件损坏混在同一 `catch` 中并复用过期 `mtimeMs`。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| M1-fix | `RuntimeSupervisor.suspend()` 与终态 `shutdown()` 并发边界、`reclaimDormantOrdinaryIfEmpty()` 回收/重唤醒与 Relay 重连、`dormant` 下 `initialRole` 与 `cancel`/`cancelVerify` 路由、`discover` 错误映射、`solo-bridge` 占位凭据保护、`ConfigurationInspector` spawn 失败清理、`lifecycle.ts` Windows 锁探测降级是否均正确闭合且无回归 | change-code-review | `packages/dsh-integration/tests/supervisor.test.ts`、`packages/dsh-integration/tests/configuration-inspector.test.ts`、`apps/node/tests/runtime-partitions.test.ts`、`apps/node/tests/model-setup.test.ts`、`apps/node/tests/solo-bridge-models.test.ts`、`apps/node/tests/lifecycle.test.ts` 与 `pnpm --filter @nano/node... build` |

**关键旅程录屏**: 不录：纯 Node / DSH 后台生命周期、巡检清理、进程锁与 Solo→Team 桥接修复，无界面交互改动。

## 修复

1. **可重唤醒休眠 `suspend()` 与回收串行化**：
   - `packages/dsh-integration/src/client.ts`：为 `RuntimeSupervisor` 新增可再次 `start()` 的 `suspend()` 方法（与 `terminated`/`suspending` 状态隔离；`start()` 以 `while (this.suspending)` 等待进行中的挂起；`stopOwned()` 排空在途 `this.starting`；仅在 `stopOwned()` 成功后才复位 `stopping`/`restarts`/`client`/`retiring`，失败时保留子进程归属供后续 `shutdown()` 回收；终态 `shutdown()` 保持不可重入）。
   - `apps/node/src/main.ts`：向 `PartitionRuntime` 暴露 `suspend: () => supervisor.suspend()`。
   - `apps/node/src/runtime-partitions.ts`：`reclaimDormantOrdinaryIfEmpty()` 以 `while (this.starting.has('ordinary'))` 等待并发启动，调用 `suspend()` 而非 `shutdown()`，且仅在 `suspend()` 成功且无并发唤醒/新增 DSH Agent 时才将 `ordinary` 置为 `dormant`。
2. **休眠态 `initialRole` 与取消/导入边界**：
   - `apps/node/src/runtime-partitions.ts`：`configuration.prepare` 携带 `initialRole` 时仅在 `!partition.runtime.available && partition.state !== 'dormant'` 时判定为崩溃恢复阻塞，休眠态正常走按需唤醒；对 `model.setup.cancel` 与 `model.setup.cancelVerify` 在 `ordinary` 休眠/不可用时直接返回 `{}`，不唤醒 DSH。
   - `apps/node/src/model-setup.ts`：记录 `activeAction`，仅当 `activeAction === 'login'` 时才在取消/`stop()` 路径调用 `model.setup.cancel`；将 `discover()` 的 `model.setup.credential` 与 `model.setup.discover` 统一改为 `this.requestRuntime(...)`，保留 `verifier_unavailable` 分类。
   - `apps/node/src/solo-bridge.ts`：`mergeImportedSoloModels` 识别占位凭据 `nano-local-proxy`，既不覆盖 `.credentials.yaml` 中已存在的团队真实密钥，也保护目标团队配置中的遗留内联 `api_key`，且新导入免密自定义服务保持 `credential_stored: false`；`createDaemonModelImporter` 在 `ordinary` 处于 `dormant` 时不再空跑 `deps.runtime.start()`。
3. **`ConfigurationInspector` spawn 失败清理**：
   - `packages/dsh-integration/src/configuration-inspector.ts`：`launch()` 仅在 `typeof slot.worker.process.pid === 'number'` 时写入 `inspection.json`，否则直接等待 `slot.worker.exited`；`terminateWorker()` 在无 `pid` 时吞掉 `worker.exited` 拒绝，确保 `rm(slot.home)` 完整清理目录。
4. **Windows 进程锁探测失败保守降级**：
   - `apps/node/src/lifecycle.ts`：`isProcessIdentityAlive()` 对 `currentWindowsBootFileTime()` 增加 `.catch(() => null)` 对齐 `ownedState()`；`reapDeadGuardDir()` 与 `reapDeadProcessLockUnlocked()` 将文件解析失败与进程存活探测失败解耦（探测失败保守视为存活，不误抢占），兼容 `null` JSON 标记并重做 `stat` 核对当前 `mtimeMs`。

## 验证

- `pnpm --filter @nano/node... build`：6 个工作区包全部编译通过。
- `pnpm exec vitest run packages/dsh-integration/tests/supervisor.test.ts packages/dsh-integration/tests/configuration-inspector.test.ts apps/node/tests/runtime-partitions.test.ts apps/node/tests/model-setup.test.ts apps/node/tests/solo-bridge-models.test.ts apps/node/tests/lifecycle.test.ts apps/node/tests/node-windows-and-ready-fixes.test.ts`：7 个测试文件、89 个用例全部通过（涵盖 `suspend` 正常/并发/失败、`dormant` 回收/取消/`initialRole`、自定义验证取消与 `discover` 错误分类、免密导入凭据与遗留内联密钥保护、`createDaemonModelImporter` 休眠跳过、spawn 无 PID 清理、以及锁存活探测失败保守降级与 `null` JSON 标记回归测试）。
- `python3 -m pytest -q tests/contract/test_runtime_dependency_contract.py`：16/16 通过。
