# bugfix-1239-work-stop-race-and-task-card-poll

## 1. 背景与问题（R3-09 + R3-10）

前端在助手 Work 停止操作跨助手切换及聊天历史任务卡离屏轮询场景中存在两处缺陷：

1. **R3-09：切换助手后，前一个助手 A 晚到的停止/取消响应会污染助手 B 的 Work 停止状态并错发操作 ID**
   - `src/IM/frontend/src/features/settings/agents/agent-work-controls.tsx` 中 `useWorkStopAction` 虽然在 `useEffect([agentId])` 重置了本地状态，但 `dispatchFrozenStopRequest` 在 `await workRequest(workHttp.stop / cancel)` 之后没有任何请求序号（`seq`）、当前 `agentId` 或挂载态校验，`FrozenStopTargetSnapshot` 也未记录 `agentId`。
   - 当用户在助手 A 的停止请求尚未返回时切换到助手 B，A 的晚到响应（或异常 `catch`）会写入 B 的 `stopState` 与 `pendingStopOpRef.current`，并触发陈旧的 `onRefresh()`；随后在 B 页面点击「查询结果」还会把 A 的 `operation_id` 发往 B 的 `/work/stop` 或 `/work/cancel` 端点。
   - `src/IM/frontend/src/features/settings/agents/agent-profile-page.tsx` 渲染 `<AgentWorkPanel agentId={activeAgent.agent_id!} ... />` 缺少 `key={activeAgent.agent_id!}`，直接从 Work 切到另一助手 Work 时复用了同一面板实例。
   - `src/IM/frontend/src/features/settings/agents/agent-work-wait.tsx` 中 `TurnStop` 在异步 `workRequest` 完成后缺少卸载与 `agentId`/请求序号保护。

2. **R3-10：已删除或无权查看（`null`）的离屏历史任务卡仍每 3 秒轮询一次**
   - `src/IM/frontend/src/features/tasks/task-graphs-api.ts` 中 `useTaskCardNodes` 的 `enabled` 判断为：
     `enabled: (query) => nearby || (query.state.data?.status !== "done" && query.state.data?.status !== "closed")`
   - 当任务卡滚出视口（`nearby === false`）且缓存数据为 `null`（403/404/已删除不可用）或 `undefined`（失败/未加载）时，`query.state.data?.status` 为 `undefined`，判断为 `!== "done" && !== "closed"`（即 `true`）。导致大量离屏不可用历史任务卡始终保持 `active`，被 `useTaskGraphStreamInvalidation` 每 3 秒的 `refetchQueries(..., { type: "active" })` 及每次窗口聚焦反复轮询。

## 2. 根因修复方案

1. **按 `(userId, agentId)` 作用域与单调序号 `seq` 隔离 Work 停止回执**（`agent-work-controls.tsx`、`agent-profile-page.tsx`、`agent-work-wait.tsx`）：
   - `FrozenStopTargetSnapshot` 显式绑定 `agentId`；在模块级以 `(userId, agentId)` 维护轻量级停止回执表与订阅集合，每次派发分配全局单调递增 `reqSeq`，并在 `workHttp.stop` / `workHttp.cancel` 始终使用 `frozen.agentId` 构造请求。
   - 异步返回后校验当前登录用户与 `current.latestSeq === reqSeq`：陈旧或被更新操作覆盖的晚回执直接丢弃；A 切到 B 后 A 的晚回执仅更新 A 的条目，绝不污染 B 的 `stopState`、不调用 B 的 `onRefresh`、不把 A 的 `operation_id` 发往 B；用户切回 A 时可恢复 A 的 `stopping`/`pending` 状态并针对 A 的端点查询结果。
   - 在 `agent-profile-page.tsx` 为 `<AgentWorkPanel>` 补充 `key={activeAgent.agent_id!}`，确保 Work→Work 跨助手切换彻底隔离面板实例状态。
   - 在 `agent-work-wait.tsx` 为 `TurnStop` 补充 `mountedRef`、`activeAgentIdRef` 与 `requestSeqRef` 保护，卸载或切换后不再写入状态或触发 `refresh()`。

2. **收紧离屏任务卡 `enabled` 谓词，暂停不可用/未加载/终态离屏轮询**（`task-graphs-api.ts`）：
   - 将 `useTaskCardNodes` 的 `enabled` 收紧为：当 `nearby === true` 时保持启用；当 `nearby === false` 时仅对已知非终态卡片（`Boolean(status && status !== "done" && status !== "closed")`）保持 `active`。
   - `null`（不可用/已删除/无权）、`undefined`（失败/未加载）以及 `done`/`closed` 卡片离屏后立刻变为 `inactive`，停止 3 秒轮询与窗口聚焦重拉；重新滚入视口（`nearby` 变为 `true`）或收到 `im:task-access-reset` 后立即恢复拉取。

## 3. 验证计划

- 新增回归测试 `src/IM/frontend/src/features/settings/agents/work-stop-race-and-task-card-poll.test.tsx`（<= 400 行），覆盖：
  - R3-09：A 停止在途切 B 后 A 晚到 `pending` 不污染 B、切回 A 可继续在 A 端点查询原 `operation_id`；A 上更旧操作的晚回执不覆盖更新操作；`AgentProfilePage` 直接 Work→Work 切换隔离与 `TurnStop` 卸载保护。
  - R3-10：100 张不可用（`null`）任务卡滚出视口后推进 9 秒（3 次 3 秒 tick）零额外请求；离屏活跃非终态卡仍正常轮询；不可用卡滚回视口（`nearby = true`）立即恢复拉取。
- 运行 `npx tsc -b --noEmit` 与现有测试（`agent-work-controls.test.tsx`、`agent-profile-page.test.tsx`、`agent-work-panel.test.tsx`、`sidebar-agent-work.test.tsx`、`message-task-cards.test.tsx`、`people-directory-page.test.tsx`）。
- 运行仓库门禁：`check_source_size.py`、`check_change_unit_archived.py`、`check_platform_parity.py` 与 `test_test_naming_and_size_contract.py`。

Platform-Parity-Exempt: 仅修复 Web/Desktop 共享前端的助手 Work 停止状态隔离与离屏不可用任务卡轮询策略，不涉及共享协议、IM 服务端或 iOS 原生代码变更
