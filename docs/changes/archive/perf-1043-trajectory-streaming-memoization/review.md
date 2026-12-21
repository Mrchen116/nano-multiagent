# perf-1043: 原生轨迹流式记忆化与轮询去重 — 独立审查记录

## 范围与版本

- **Change Unit**: `perf-1043-trajectory-streaming-memoization`（Full `perf` unit，覆盖 `TRAJ-1`）
- **需求与方案**: [motivation.md](motivation.md)、[design.md](design.md)、[design-review.md](design-review.md)
- **executed_base**: `04a90a67da432541866cde2e14cd3817442bce2d` (`origin/develop`)
- **Reviewed HEAD**: `47476590980009fe29c3ae40b7f9cda42638e062`
- **validated_at**: `47476590980009fe29c3ae40b7f9cda42638e062`
- **effective_through**: `47476590980009fe29c3ae40b7f9cda42638e062`（其后仅写入审查收口记录并归档至 `docs/changes/archive/`）
- **整体结论**: Approved

## 审查结果

| 审查项 | 能力 | 判断 | 证据与说明 |
|---|---|---|---|
| `TRAJ-1` 流式增量与长会话分页窗口记忆化、请求序号归属与子执行导航不变量 | `change-code-review` | `pass` | 受审版本 `47476590980009fe29c3ae40b7f9cda42638e062`：`TrajectoryView.tsx.patch` 分离 `windowedHistory` 并从 `finalized`/`timelineTurns` 移除整份 `inspection` 依赖，`coordinateLayout` 保持首条请求匹配与未变 `turn`/`group`/`cell` 引用，`useRunNavigation` 以 `areTrajectoryRunsEqual` 稳定轮询引用；5 个单测文件 14/14 用例、`typecheck`、`build` 与 `test_trajectory_fork_materialization.py` 全部通过 |
| 流式 token 增量、`O(C + R)` 坐标索引与 2s 空闲轮询性能收益核验 | `performance-review` | `pass` | 60 `eventNodes`（`historyStartIndex > 0`）真实 `TrajectoryView` 连续 8 次流式文本 token 增量及 2 次 2s 空闲 `readRuns` 轮询期间，`deriveTrajectoryLayout` 与 `coordinateLayout` 额外重算次数均为 0；200 步基准下 100 次 token delta 布局耗时从 82.14 ms 降至 3.21 ms，`coordinateLayout` 200 次耗时从 159.63 ms 降至 24.53 ms |
| 契约层增量与跨包边界核对（corrected-delta） | `change-code-review` | `no spec delta` | 纯 `@nano/trajectory-ui` 内部分叉渲染记忆化优化，未改动外部接口、`upstream.json` 基线或 `docs/specs/im/agent-work.md` 用户契约；`test_runtime_dependency_contract.py`（16 passed）与 `check_platform_parity.py` 通过 |

## Findings 与历史问题闭环

1. `R1-C1`（CRITICAL，`closed`）：首轮提交 `6c52af476` 在 `eventNodes.length > 50`（`historyStartIndex > 0`）时仍因 `inspection` `useMemo([completeInspection, historyStartIndex])` 重新执行 `.slice`/`.filter` 生成新数组引用。已在 `474765909` 提取独立 `windowedHistory` `useMemo` 并补齐 60 节点组件级回归测试，经独立审查者 `pr-reviewer-ui` R2 复验确认关闭。

## 流程收口

- **审查结论**: Approved
- **开放问题**: 无
- **关键旅程录屏**: 不适用（纯内部渲染记忆化与空闲轮询引用保持，无新增界面或交互流程变化）
- **资源与工作树**: 无临时常驻进程；保留开发 worktree `/Users/czj/Repos/nano-multiagent/.worktrees/perf-1043-trajectory-streaming-memoization` 供 PR 审查与合入后统一清理。
