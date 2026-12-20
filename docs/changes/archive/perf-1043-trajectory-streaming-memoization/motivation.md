# perf-1043: 原生轨迹流式记忆化与轮询去重

## Relations

- Depends on: 无
- Blocks: 无
- Related: 客户端性能审计 `TRAJ-1`（`@nano/trajectory-ui` 流式布局重建与空闲轮询渲染开销）

## 原始诉求

> 修复 `TRAJ-1`：Nano Trajectory UI 分叉补丁在 `finalized` 与 `timelineTurns` 的 `useMemo` 依赖中引入了每次流式增量都会变化引用的 `inspection` 对象，导致上游针对 `partial` token 增量的布局记忆化失效；同时 `coordinateLayout` 在单元循环内对 `requests` 执行线性 `.find`（`O(C * R)`），且 `useRunNavigation` 每 2 秒轮询时无条件写入新数组引用，造成流式输出卡顿与空闲时每 2 秒一次全会话布局重建。

## 澄清记录

- Q1: 本次性能优化是否允许改变原生轨迹表格、时间轴、请求检查器或子执行（`TrajectoryRun`）发起入口的展示与交互行为？
  A: 不改变任何用户可见展示、聚焦与跳转语义；严格限制在 `packages/trajectory-ui` 分叉的 `TrajectoryView.tsx.patch`、`navigation-model.ts`、`use-run-navigation.ts` 及配套单测内完成。

## 现状痛点

基于 `origin/develop`（`04a90a67da432541866cde2e14cd3817442bce2d`，Node v24.22.1，macOS arm64）实测与代码取证：

1. **流式 token 增量触发全会话双重布局重建**：上游 `TrajectoryView.tsx` 特意将 `inspection` 与 `partial` 排除在 `finalized` 依赖之外（仅保留 `nodes`、`eventLocations`、`partialTurn`、`partialStep`、`runningCalls`、`requests`、`inspection.systemPrompts`、`callSchemas`、`t`），并将 `timelinePartial` 剥离文本内容，使纯文本/思考 token 增量仅更新 `streamingCells`。但 `packages/trajectory-ui/patches/TrajectoryView.tsx.patch` 将整份 `inspection` 放入 `finalized` 与 `timelineTurns` 依赖，导致每次 `partial` token 增量都全量重跑 `deriveTrajectoryLayout`、`withLaunches` 与两次 `coordinateLayout`。在 200 步会话（400 个 `eventNodes`、201 条 `requests`）基线下，连续 100 次流式文本 token 增量耗时 **82.14 ms**（触发 100 次全量布局构建与 200 次坐标扫描）。
2. **`coordinateLayout` 线性请求查找与全树浅拷贝（`O(C * R)`）**：`packages/trajectory-ui/src/client/navigation-model.ts` 在每次调用时对 `runningCalls` 与所有 `assistant\0<turn>\0<step>` 单元格逐个执行 `snapshot.requests.find(...)`，且无条件克隆所有 `turn`、`group` 与 `cell` 对象（破坏 `appendTrajectoryPartialLayout` 对未变历史轮次的引用复用）。200 步未定序会话连续执行 200 次 `coordinateLayout` 耗时 **159.63 ms**。
3. **空闲 2 秒轮询无条件失效记忆化**：`packages/trajectory-ui/src/client/use-run-navigation.ts` 每 2000 ms 调用 `navigation.readRuns`，即使返回空列表或内容完全未变的 `TrajectoryRun[]`，也无条件执行 `setRuns(value)` 写入新数组引用，导致已结束或空闲会话每分钟触发 30 次无意义的全会话 `finalized` + `timelineTurns` + `executionFocus` 重算。

## 目标状态

1. 在同一 `turn` / `step` 且块结构签名不变的流式文本与思考 token 增量期间，`finalized` 与 `timelineTurns` 触发 **0 次**重算（仅 `partialSearchTurns` / `streamingCells` O(1) 更新当前流式单元格）；上述 200 步会话 100 次 token 增量的布局耗时从 **82.14 ms** 降至 **<= 10 ms**（实测候选版本 **3.21 ms**）。
2. `coordinateLayout` 仅接收 `{ eventNodes, runningCalls, requests }`，预先以 `${turn}\0${step}` 构建 `Map`（复杂度从 `O(C * R)` 降至 `O(C + R)`），并保留未发生 `sourceSeq` 变化的 `turn` / `group` / `cell` 对象引用；同口径 200 次执行耗时从 **159.63 ms** 降至 **<= 40 ms**（实测候选版本 **24.53 ms**）。
3. `useRunNavigation` 在 2 秒轮询返回结构相等的 `TrajectoryRun[]` 时保持原 `runs` 与 `run` 引用不变（空闲轮询 **0 次**冗余重渲染）；当任意 `TrajectoryRun` 字段（如 `state`、`endSeq`、`endedAt` 或新增子执行）变化时立即刷新。

## 用户侧验收标准（不变性）

现在用户在 Web 与 Desktop 的 Agent 工作记录中切换到「原生轨迹」页签时，可实时观看正在流式输出的思考、回复与工具调用，查看时间轴范围高亮，并通过行级「查看本次执行 ↗」跳转或筛选子 Agent / Dreaming / 记忆整理执行范围；变更后上述全部可见行为保持不变，且长会话流式观看与静置查看更流畅。

### Requirement: 流式轨迹实时展示与坐标归属保持不变

#### Scenario: 正在流式输出的会话持续追加回复与工具调用
- **GIVEN** 用户打开一个包含历史轮次与当前正在执行的 `turn/step` 的原生轨迹视图
- **WHEN** 模型连续推送流式文本/思考 token 增量，或发起新的 `runningCalls` 与新 step 请求
- **THEN** 实时流式内容在表格末尾逐帧更新，历史轮次、时间轴聚焦范围以及进行中工具/助手记录与所属请求 `startSeq` 的坐标归属与变更前一致

### Requirement: 子执行导航、范围聚焦与状态轮询更新保持不变

#### Scenario: 会话静置轮询与子执行状态跃迁
- **GIVEN** 用户正在查看带有子 Agent 或后台维护（Dreaming / 记忆与技能复盘）发起记录的原生轨迹会话
- **WHEN** 后台 2 秒轮询返回未变化的运行列表，随后某个子执行状态从 `running` 变为 `completed` 或新增子执行记录
- **THEN** 未变化期间视图焦点、折叠态与时间轴选区保持稳定不闪烁；子执行状态变化或新增后，行级状态文案、发起徽标与执行范围高亮及时更新，与变更前一致

## 影响范围

- `packages/trajectory-ui/patches/TrajectoryView.tsx.patch`
- `packages/trajectory-ui/src/client/navigation-model.ts`
- `packages/trajectory-ui/src/client/use-run-navigation.ts`
- `packages/trajectory-ui/tests/` 单测与回归验证

不触及 `packages/dsh-trajectory-viewer`、`packages/product-contracts`、`apps/im-server`、`src/IM/frontend` 或 `src/IM/ios`。

## 迁移与回滚策略

纯前端内存计算与 React 记忆化依赖收敛，无持久化数据、传输协议或配置变更。若发现任何特定轨迹快照下时间轴聚焦或子执行徽标刷新遗漏，可直接回退本单元提交恢复原补丁行为。
