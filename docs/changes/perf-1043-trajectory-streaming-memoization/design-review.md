# perf-1043: 原生轨迹流式记忆化与轮询去重 — 设计评审

## Round 1

- **Reviewer**: `pr-reviewer-ui` (`change-design-reviewer` + `performance-review`)
- **Target**: `docs/changes/perf-1043-trajectory-streaming-memoization/{motivation.md,design.md}` @ `6c52af4767483bc86bfd3480f1de41dea505d0d2`
- **review_mode**: `full`
- **mode_reason**: R1 首次独立设计评审，核对现状断言、关键决策、五端对齐矩阵、审查安排与契约边界。
- **started_at**: `2026-12-20T16:58:40Z`
- **completed_at**: `2026-12-20T17:01:30Z`
- **duration**: `2m50s`

### Verdict

Issues Found (1 CRITICAL, 0 WARNING)

### Coverage 与证据

1. **组装入口与方案核实**：`coordinateLayout` 窄切片 + `${turn}\0${step}` `Map` 预索引与引用保持、`useRunNavigation` `areTrajectoryRunsEqual` 2s 轮询去重、`## 五端对齐矩阵`（Web/Desktop `shared`，iOS/Node `platform-exempt`）、`no spec delta` 及补丁物化契约均合理且边界清晰。
2. **长会话窗口切片依赖缺口**：核对物化后 `TrajectoryView.tsx:40, 180, 186-209` 发现，当会话 `eventNodes.length > 50`（`HISTORY_PAGE_NODES = 50` 且非 `initialRunId` 视图）时，`historyStartIndex > 0` 会使 `inspection` `useMemo([completeInspection, historyStartIndex])` 在每次 `partial` token 增量时重新执行 `.slice` 与 `.filter`，生成新 `nodes`/`requests` 数组引用并继续击穿 `finalized` 与 `timelineTurns`。

### Issues

- **`R1-C1`（CRITICAL）— `historyStartIndex > 0` 时长会话窗口切片随 `completeInspection` 重建，仍击穿 `finalized`/`timelineTurns` 流式记忆化**
  - **位置**：`design.md`「架构总览 / 关键决策 1」及 `TrajectoryView.tsx.patch`（物化后 `TrajectoryView.tsx:186-209`）。
  - **证据**：`TrajectoryView.tsx:186-196` 在 `historyStartIndex > 0`（`eventNodes.length > 50`）时依赖整份 `completeInspection` 执行 `eventNodes.slice` 与 `requests.filter`，导致 `motivation.md` 目标场景（400 个 `eventNodes`）在真实组件内每次 token delta 仍产出新 `nodes`/`requests` 引用并重跑全量布局。
  - **未修后果**：超过 50 个事件节点的长会话（最需要流式记忆化的场景）在真实 `TrajectoryView` 中无法获得流式零重算收益。

### Recommendations

无。

### Author Resolutions

- **`R1-C1` accepted & fixed**：在 `TrajectoryView.tsx`（并同步记录至 `TrajectoryView.tsx.patch` 与 `design.md` 架构总览 / 关键决策 1）中将分页切片 `{ eventNodes, requests }` 独立提取为 `windowedHistory = useMemo(..., [completeInspection.eventNodes, completeInspection.requests, historyStartIndex])`，使 `historyStartIndex > 0` 的长会话在流式 `partial` token 增量期间同样保持 `nodes` 与 `requests` 数组引用恒定；同时将 `packages/trajectory-ui/tests/streaming-memoization.test.ts` 扩展至 60 个 `eventNodes`（`historyStartIndex > 0`），实测验证流式 token 增量与 2s 空闲轮询期间 `deriveTrajectoryLayout` 与 `coordinateLayout` 零额外重算。
