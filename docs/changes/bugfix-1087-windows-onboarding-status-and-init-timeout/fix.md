# bugfix-1087: 修复 Windows 慢机首次设置第 2 步卡在「正在读取模型服务…」及 `configuration-inspector` ~53s `startup_stalled`

## Relations

- Related: bugfix-1076-windows-startup-progress-and-resident-prompt-preview, refactor-1019-resident-capability-catalog

Platform-Parity-Exempt: 本单修复 Node 侧 `ModelSetup` / `WorkerModelCatalogManager` 冷启动非阻塞快照与 `packages/dsh-integration` 的 `ConfigurationInspector` `initialize` 阶段超时及 Windows 启动静默阈值，并同步补齐 Web `PersonalAgentDialog` 在 `main_runtimes` 冷启动省略期间的轮询与加载态；Desktop（macOS / Windows）共享同一 Web 前端产物，iOS（`PersonalAssistantSetup.swift:273-279,492,510`）已有每 5 秒自动轮询自愈，无需改动共享契约、IM 服务端或原生客户端源码。

## 原始报告

Windows 复测 N2 反馈两处已核实的根因：

1. `packages/dsh-integration/src/configuration-inspector.ts` 在 `runtime.health` 完成并注销 `configuration.startup.progress` 监听后，进入 `stage = 'initialize'` 仍调用 `timer = armStartup()`，给不会发出进度通知的 `worker.rpc.request('initialize', ...)` 套了 30s 的 `startup_stalled` 定时器，导致慢速 Win10 VM（`runtime.health` ~23s）在 ~53s 必触发 `catalog_timeout` (`timeout_reason=startup_stalled`)，150s 的 Windows `startupMs` 预算未生效；同时需检查 `runtime.health` 期间原生模块加载静默超过 30s 时的 Windows 预算是否合理。
2. 首次设置第 2 步调用 `setupNode(node_id, { action: 'status' })` 时，`apps/node/src/model-setup.ts` 虽跳过 DSH catalog，但仍无条件同步 `await this.mainRuntimes.snapshot()` → `ensureAuthProbed`，在冷启动时同步执行外部 CLI 可执行文件与认证探测并与并发 `ConfigurationInspector` 抢占慢速磁盘/CPU，拖慢 `status` 返回数十秒，导致第 2 步一直停留在「正在读取模型服务…」且禁用“添加服务”与“继续”。

## 现象 / 复现

- 在慢速 Windows 10 VM 上首次启动并进入配置巡检时，若 `runtime.health` 耗时约 23s，随后 `initialize`（无进度通知）超过 30s，将在约 53s 报 `catalog_timeout`（`timeout_reason=startup_stalled`）；若 `runtime.health` 期间单次原生模块或大包加载静默超过 30s，也会提前触发 `startup_stalled`。
- 在冷启动节点上打开首次设置第 2 步时，`action: 'status'` 被外部 CLI 冷探测（`probeExecutables` + `ensureAuthProbed`）同步阻塞数十秒，前端持续显示「正在读取模型服务…」。

## 根因

1. `packages/dsh-integration/src/configuration-inspector.ts` 第 692 行在 `unsubscribe()` 注销进度监听、`stage = 'initialize'` 后仍复用依赖进度事件续命的 `armStartup()`（Windows `startupIdleMs` 默认取 `workerMs = 30_000`），而未改为受 `startupDeadline`（`startupMs` 总上限）约束的硬截止定时器；且 `runtime.health` 阶段的 Windows `startupIdleMs` 直接复用 30s 的 `workerMs`（仅占 150s `startupMs` 的 20%，低于 POSIX 7s/20s = 35% 的比例）。
2. `apps/node/src/worker-models.ts` 的 `WorkerModelCatalogManager.snapshot()` 在冷启动（`lastProbes` 为空或 `authCache` 缺失）时会同步等待 `probeExecutables()` 与 `ensureAuthProbed()`；`apps/node/src/model-setup.ts` 对 `action: 'status'` 直接等待 `mainRuntimes.snapshot()`，导致已保存模型服务与静态目录被冷探测阻塞。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| M1-fix | `initialize` 阶段是否不再误套 `startup_stalled` 且仍受 `startupMs` / `request_deadline` 上限约束；Windows `runtime.health` 60s 静默阈值是否合理且不影响 POSIX 或 `inspectionTimeouts` 契约；`ModelSetup` 的 `action: 'status'` 是否冷启动非阻塞、避免伪造 `auth_probe_failed`、去重单飞探测且不破坏 `snapshot()` / `refresh_cli` / 既有测试 | change-code-review | 见 `review.md` 与下方验证记录 |

**关键旅程录屏**: 不录：核心改动位于 `packages/dsh-integration` 与 `apps/node` 后端超时/冷启动快照逻辑，`personal-agent-dialog.tsx` 仅补充冷启动 `main_runtimes` 省略时的 2s 轮询与「正在读取可用引擎…」文案守卫，由真实子进程巡检超时测试、Node 单元测试及前端 `personal-agent.test.tsx` 回归覆盖。

## 修复

1. **`packages/dsh-integration/src/configuration-inspector.ts`**：
   - 新增并导出 `defaultStartupIdleMs(windows, workerMs)`：POSIX 保持 `workerMs`（7s，占 20s `startupMs` 的 35%）；Windows 在 `runtime.health` 启动进度静默阈值上采用 `Math.max(workerMs, 60_000)`（60s，占 150s `startupMs` 的 40%），避免杀毒扫描或慢速 VM 单次同步原生/大包加载静默超过 30s 就误判 `startup_stalled`，同时不放宽 `workerMs` / `residentMs` / `nodeMs` / `rpcMs` 契约，且仍比 `startup_limit`（150s）早 90s 拦住真卡死。
   - `inspection.start` 日志在受管冷启动时附带 `startup_idle_ms`，便于排查后续 Windows 现场日志。
   - `stage = 'initialize'`（`runtime.health` 已完成并注销 `configuration.startup.progress` 监听）不再调用依赖进度事件续命的 `armStartup()`，改为 `armDeadline(startupDeadline, 'startup_limit')`：使用 `startupMs` 剩余预算（若调用方传入更早的 `deadlineAt` 仍按 `request_deadline` 提前中止），彻底消除 Windows ~23s + 30s ≈ ~53s 误触发 `startup_stalled` 的缺陷，并继续在 `initialize` 结束后为 `catalog` / `preview` 保留完整的 `managedWorkerMs`（Windows 30s / POSIX 7s）。
2. **`apps/node/src/worker-models.ts`、`apps/node/src/model-setup.ts`、`apps/node/src/main.ts`**：
   - `WorkerModelCatalogManager` 新增 `resolveInitialProbes()` 单飞去重冷启动可执行文件探测（且不覆盖已完成 `refresh()` 写入的更新 `lastProbes`），以及 `hasWarmAuthCache()` 与 `cachedSnapshot()`：在冷启动（`lastProbes` 为空或任一可用内置 CLI 尚未写入匹配 `resolved_path` 的 `authCache`）时立即发起单飞后台预热并返回 `undefined`，避免阻塞请求或伪造 `auth_probe_failed`；在热态（包括超过 60s TTL 的陈旧缓存）下于 `await ensureLoaded()` / `await loadAcpLaunches()` 后二次复核 `lastProbes` 与 `hasWarmAuthCache()` 以防竞态回退阻塞路径，随后通过 `allowStaleWhileRevalidate: true` 立即返回缓存目录并在后台刷新；后台冷预热完成且至少有一个非 `dsh` 运行时得到明确认证状态（`!== 'unknown'`）时触发一次 `onAuthChangedCallback`。
   - `ModelSetup` 的 `mainRuntimes` 依赖增加可选 `cachedSnapshot?()`；除 `action: 'refresh_cli'` 继续等待 `refresh()` 外，其余读取/回包路径（含 `action: 'status'`）优先调用 `cachedSnapshot()`（未提供时保持原有 `snapshot()` 兼容语义），使首次设置第 2 步立即返回已保存模型服务与静态目录而不被冷启动外部 CLI 探测阻塞数十秒。
   - `apps/node/src/main.ts` 为 `ModelSetup` 接入 `cachedSnapshot: () => workerModelCatalog.cachedSnapshot()`。

3. **`src/IM/frontend/src/features/personal-agent/personal-agent-dialog.tsx`**（独立审查 Round 1 `medium` #1）：
   - 当 `setup` 返回 `models: []` 且 `main_runtimes` 尚为 `undefined`（冷启动预热尚未完成）时，按 `2000ms` 轮询并在 `!runtime` 期间继续展示「正在读取可用引擎…」，避免纯 CLI 用户误见「所选电脑没有可用引擎…」。iOS `PersonalAssistantSetup.swift:273-279,492,510` 已有每 5 秒自动轮询自愈。

## 验证

- 构建（`tsc`）：`packages/product-contracts`、`packages/cli-runtime`、`packages/channels`、`packages/personal-assistant`、`packages/dsh-integration`、`apps/node` 全部零错误通过。
- Vitest（均在独立 `HOME=/tmp/nano-1087-test-home` 下运行）：
  - `packages/product-contracts/tests/inspection-timeouts.test.ts`：2/2 passed；
  - `packages/dsh-integration/tests/configuration-inspection-deadlines.test.ts`：既有 11 项 + 新增 `defaultStartupIdleMs` / 慢 `initialize` 超过 `startupIdleMs` 但仍在 `startupMs` 内成功 / 挂死 `initialize` 报 `stage: 'initialize', timeout_reason: 'startup_limit'` 全部通过（14/14）；
  - `packages/dsh-integration/tests/configuration-inspector.test.ts`：14/14 passed；
  - `packages/dsh-integration/tests/resident-prompt-preview.test.ts`：2/2 passed；
  - `apps/node/tests/model-setup-cold-status.test.ts`（新增 216 行）：3/3 passed；
  - `apps/node/tests/resident-catalog-and-swr.test.ts`：4/4 passed；
  - `apps/node/tests/cli-main-node-bootstrap.test.ts`：5/5 passed；
  - `apps/node/tests/model-setup.test.ts`：24/24 passed；
  - `apps/node/tests/worker-models.test.ts` & `apps/node/tests/worker-models-bridge.test.ts`：8/8 passed。
- 前端（`src/IM/frontend`，独立 `npm ci --offline`）：
  - `tsc -b`：零错误通过；
  - `vitest run src/features/personal-agent/personal-agent.test.tsx src/features/onboarding/onboarding-page.test.tsx`：54/54 passed（含新增 `keeps checking and avoids false missing-engine help while cold main_runtimes probe is pending`）。
- 门禁脚本（`GITHUB_BASE_REF=develop`）：
  - `pytest tests/contract/test_test_naming_and_size_contract.py tests/contract/test_runtime_dependency_contract.py`：18/18 passed；
  - `scripts/check_platform_parity.py --base-ref develop --head-ref unit/bugfix-1087-windows-onboarding-status-and-init-timeout`：通过；
  - `scripts/check_desktop_acceptance.py --base-ref develop`：通过（涉及桌面操作：无）。
  - （`scripts/check_change_unit_archived.py` 将在独立审查收口并归档至 `docs/changes/archive/bugfix-1087-windows-onboarding-status-and-init-timeout/` 后执行。）
