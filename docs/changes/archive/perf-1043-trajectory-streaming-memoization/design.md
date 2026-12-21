# perf-1043: 原生轨迹流式记忆化与轮询去重 — 技术方案

> 对齐: [motivation.md](motivation.md) v1

## Changelog

## 现状分析

### 涉及范围

- `packages/trajectory-ui/patches/TrajectoryView.tsx.patch`：Nano 维护的 `TrajectoryView.tsx` 视图分叉补丁，在官方 `deriveTrajectoryLayout` 与 `appendTrajectoryPartialLayout` 之上接入 `coordinateLayout`、`withLaunches`、`executionFocus` 与 `RunScope`。
- `packages/trajectory-ui/src/client/navigation-model.ts`：为缺少原生 `sourceSeq` 的流式助手/进行中工具单元格补齐请求起始序号（`coordinateLayout`），并将 `TrajectoryRun` 挂载到对应工具行或独立发起行（`withLaunches`）。
- `packages/trajectory-ui/src/client/use-run-navigation.ts`：通过只读 `navigation.readRuns` 每 2 秒同步当前会话关联的 `TrajectoryRun[]` 并解析当前聚焦 `run`。

### 既有约束

- 遵循 [SPEC.md](../../../../SPEC.md) 架构红线：`packages/trajectory-ui` 仅通过已声明的锁定版 `@deepseek-ai/dsh-client-ui-trajectory` 公开源码与 `materialize-fork.mjs` 补丁机制构建，不修改官方包或 `upstream.json` SHA-256 基线，确保 `tests/contract/test_trajectory_fork_materialization.py` 契约全绿。
- 不改变任何外部接口、`TrajectoryRun` 契约或 `packages/dsh-trajectory-viewer` 桥接协议。

### 可复用能力

- 复用上游 `TrajectoryView.tsx` 已有的 `partialTurn`、`partialStep`、`timelinePartialSignature`、`timelinePartial` 与 `partialSearchTurns` 双轨拆分设计：结构未变的 token 增量只流经 `partialSearchTurns -> streamingCells`，历史与时间轴骨架由 `finalized` / `timelineTurns` 稳定承载。
- 复用 `materialize-fork.mjs --record TrajectoryView.tsx` 生成精确匹配的 unified diff。

### 相关历史

- `bugfix-712-trajectory-history-prepend` 确立了 `materialize-fork.mjs` 的受控补丁校验机制；本单元在此机制内仅调整 `TrajectoryView.tsx.patch` 的 `useMemo` 输入与 `navigation-model.ts` / `use-run-navigation.ts` 的本地计算。

## 架构总览

流式轨迹渲染拆分为「结构稳定层」与「token 增量层」：

- **Before**：`TrajectorySnapshot` 在每次 `partial` token 到达时生成新 `inspection` 引用 -> `finalized`（因依赖 `inspection`）全量重跑 `deriveTrajectoryLayout` + `coordinateLayout`（`O(C * R)`）+ `withLaunches` -> `timelineTurns`（因依赖 `inspection`）再次全量重跑 `coordinateLayout` -> `executionFocus` 重算时间轴跨度；同时每 2 秒 `useRunNavigation` 写入新 `runs` 数组引用，即使静置也触发上述整条链路。
- **After**：将长会话分页窗口切片 `{ eventNodes, requests }` 独立记忆化在 `[completeInspection.eventNodes, completeInspection.requests, historyStartIndex]` 上，保证 `historyStartIndex > 0`（`eventNodes.length > 50`）时流式 `partial` 增量不重新 `.slice`/`.filter` 生成新数组引用；`coordinateLayout` 仅消费 `{ eventNodes: nodes, runningCalls, requests }` 窄切片并以 `Map<"${turn}\0${step}", startSeq>` 预索引请求；`finalized` 依赖恢复为 `[nodes, eventLocations, partialTurn, partialStep, runningCalls, requests, inspection.systemPrompts, callSchemas, t, runs, sessionId]`，`timelineTurns` 在 `timelinePartial === null` 时直接复用 `finalized.turns`，非空时仅依赖 `[finalized, timelinePartial, t, nodes, runningCalls, requests]`；`useRunNavigation` 对轮询结果做结构相等比对，未变时保留原 `runs` 引用。

## 关键决策

1. **收敛长会话分页切片与 `finalized` / `timelineTurns` 依赖，移除整份 `inspection` 级联失效**
   - 理由：`completeInspection` / `inspection` 在每次流式文本/思考增量期间因 `partial.blocks[*].text` 变化而生成新对象引用。若 `historyStartIndex > 0`（`eventNodes.length > 50`）时按 `completeInspection` 重算 `.slice`/`.filter`，或 `finalized`/`timelineTurns` 直接依赖 `inspection`，都会在每个 token delta 击穿历史布局缓存。将分页窗口 `{ eventNodes, requests }` 独立记忆化于 `[completeInspection.eventNodes, completeInspection.requests, historyStartIndex]`，并向 `coordinateLayout` 传入 `{ eventNodes: nodes, runningCalls, requests }`、在 `finalized` 中仅依赖 `inspection.systemPrompts` 后，短会话与 `> 50` 节点的长会话在 token 增量期间均不再重跑历史布局。
   - 拒绝备选：在 `TrajectoryView` 外层对整个组件做节流——会人为增加流式文本首字与逐字显示的视觉延迟。
   - 风险：若新 step 开启导致 `requests` 或 `partialTurn`/`partialStep` 变化，或用户点击加载更早历史导致 `historyStartIndex` 变化，是否会漏刷？不会，因为 `completeInspection.eventNodes`、`completeInspection.requests`、`historyStartIndex`、`runningCalls`、`partialTurn`、`partialStep` 与 `timelinePartial` 均在对应依赖列表中。

2. **在 `coordinateLayout` 中使用 `${turn}\0${step}` `Map` 预索引首个 `assistant` 请求，并保留未变 `turn`/`group`/`cell` 引用**
   - 理由：将 `O(C * R)` 线性 `.find` 降为 `O(C + R)`；使用 `if (!requestsByStep.has(key))` 严格保持与原 `Array.prototype.find` 一致的首条匹配语义（兼容同 step 重试记录）；对 `sourceSeq` 已确定且未变化的单元保留原 `cell` / `group` / `turn` 引用，使 `timelinePartial === null` 时可直接复用 `finalized.turns`，且流式追加时保持历史轮次引用稳定。
   - 拒绝备选：使用 `WeakMap<RequestView[], Map>` 跨渲染缓存索引——单次 `O(R)` 构建 `Map` 在 200 条请求下仅需微秒级，且 `finalized` 记忆化生效后流式期间调用次数已降为 0，无需额外缓存状态。

3. **在 `useRunNavigation` 中以 `areTrajectoryRunsEqual` 保持轮询列表与 `verifiedRun` 引用稳定**
   - 理由：`TrajectoryRun` 为扁平值对象（`packages/product-contracts/src/trajectory.ts`），逐项比对已定义键值开销极小（通常 `< 20` 条），可彻底消除每 2 秒一次的空闲重渲染，同时在任意字段（如 `state`、`endSeq`、`endedAt`、`stopReason`）变化时精确触发更新。

## 接口与数据流

- `TrajectoryCoordinateSource`：`Pick<TrajectorySnapshot, 'eventNodes' | 'runningCalls' | 'requests'>`，兼容既有传入完整 `TrajectorySnapshot` 的调用方与测试。
- `coordinateLayout(turns, snapshot)`：先遍历 `snapshot.requests` 构建 `requestsByStep` `Map`，再遍历 `eventNodes` 与 `runningCalls` 构建 `calls` `Map`，最后仅对缺失 `sourceSeq`（`undefined` 或 `Number.MAX_SAFE_INTEGER`）且解析结果发生变化的单元格生成新对象。
- `areTrajectoryRunsEqual(previous, next)`：导出纯函数供单测直接验证，并在 `useRunNavigation` 的 `setRuns(previous => ...)` 函数式更新与 `useMemo` 包装的 `verifiedRun` 中使用。

## 五端对齐矩阵

| 平台 | 处置方式 | 受影响范围与理由 | 下游验证投影 |
|---|---|---|---|
| `Web` | `shared` | Web IM 原生轨迹 iframe 通过 `@nano/dsh-trajectory-viewer` 共享消费 `@nano/trajectory-ui` 构建产物 | `packages/trajectory-ui/tests/`、`pnpm --filter @nano/trajectory-ui build` |
| `Desktop (macOS)` | `shared` | 桌面端 WebView 原生轨迹视图复用同一 `@nano/trajectory-ui` 前端包 | 同 `Web` |
| `Desktop (Windows)` | `shared` | 桌面端 WebView2 原生轨迹视图复用同一 `@nano/trajectory-ui` 前端包 | 同 `Web` |
| `iOS` | `platform-exempt` | 原生 iOS 客户端仅提供原生工作记录与派工查阅，不嵌入 DSH 原生轨迹视图（见 `docs/specs/im/agent-work.md`） | 无 |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | 纯浏览器轨迹 UI 分叉渲染记忆化优化，不涉及节点运行时或轨迹传输协议 | `tests/contract/test_trajectory_fork_materialization.py` |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 轨迹 UI 性能与代码审查 | 流式 token 增量与 2s 空闲轮询是否消除冗余布局重算，且请求坐标归属、子执行徽标与分叉补丁契约完全不退化 | `change-code-review` + `performance-review`（实施后独立审查） | 核对 `TrajectoryView.tsx.patch`、`navigation-model.ts`、`use-run-navigation.ts` diff，复跑 `packages/trajectory-ui/tests`（含流式 delta 记忆化与 2s 轮询引用保持回归测试）、`typecheck`、`build`、`test_trajectory_fork_materialization.py` 及基线/候选基准测量 |

**关键旅程录屏**: 不录：纯内部渲染记忆化与空闲轮询引用保持，无新增界面、布局变化或用户交互流程改动。

## 契约层增量 (delta-spec)

- IM 工作记录与原生轨迹（[`docs/specs/im/agent-work.md`](../../../specs/im/agent-work.md)）及跨包分叉边界（[`SPEC.md`](../../../../SPEC.md)）：`no spec delta`。本次仅收敛 `@nano/trajectory-ui` 内部 `useMemo` 依赖、请求序号索引复杂度与相同运行列表的引用稳定性，不改变任何用户可见功能、权限或跨包协议。

## 风险与回退

- **风险**：手改 `TrajectoryView.tsx.patch` 行号偏移会导致 `materialize-fork.mjs` 严格校验失败。通过编辑 `src/client/generated/TrajectoryView.tsx` 并执行 `node materialize-fork.mjs --record TrajectoryView.tsx` + `pytest tests/contract/test_trajectory_fork_materialization.py` 彻底规避。
- **回退**：直接回滚本单元提交即可恢复原分叉补丁与导航逻辑。

## 一次性部署迁移

无。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 无常驻服务 | 不适用（纯前端库与补丁构建产物） | 不适用 | `pnpm --filter @nano/trajectory-ui typecheck && pnpm --filter @nano/trajectory-ui build` |

**Review 驱动方式**: 在本单元 worktree 内运行 `pnpm --filter @nano/trajectory-ui typecheck`、`pnpm --filter @nano/trajectory-ui build`、`pnpm exec vitest run packages/trajectory-ui/tests` 及 `pytest tests/contract/test_trajectory_fork_materialization.py -q`，直接验证补丁物化完整性、流式 token 增量零历史布局重算、2 秒轮询引用稳定性与请求坐标映射正确性。无需启动常驻 IM 或节点服务。

**验收前置**: Node v24.22.1、`pnpm`、Python `.venv`（仓库已就绪，无需外部账号或网络资源）。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 轨迹流式记忆化与轮询引用稳定 | 无 | 单组 | `packages/trajectory-ui/patches/TrajectoryView.tsx.patch`、`packages/trajectory-ui/src/client/navigation-model.ts`、`packages/trajectory-ui/src/client/use-run-navigation.ts`、`packages/trajectory-ui/tests/` | [reviewer] 流式回复实时更新、请求/工具序号归属及子执行状态轮询与变更前一致。[worker] 流式纯文本 token 增量期间 `finalized`/`timelineTurns`/`coordinateLayout` 重算次数为 0，200 步 100 次 delta 基准从 82.14 ms 降至 3.21 ms；`coordinateLayout` 改为 `O(C + R)` `Map` 索引（200 次基准从 159.63 ms 降至 24.53 ms）；`useRunNavigation` 2s 空闲轮询保持 `runs` 引用稳定；单测、`typecheck`、`build` 与 `test_trajectory_fork_materialization.py` 全绿。 |
