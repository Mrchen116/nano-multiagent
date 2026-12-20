# bugfix-1042: iOS 工作停止错误透传与冷启动离线后个人助手栏自动恢复

## Relations

- Related: `feat-1006`

## 原始报告

> Phase 1 客户端审计 `IOS-4`：
> `AgentWorkView.stop` silently masks network/HTTP failures as `"Stop result unconfirmed"`, and `ChatListView.readPersonal` never recovers after cold-offline launch.
> 1. Tapping "Stop" on an active Agent turn in iOS `AgentWorkView` while offline or after permission loss (HTTP 401/403/404/500) displays `"停止结果待确认"` ("Stop result unconfirmed") as if the stop was accepted, instead of surfacing the failure.
> 2. Launching iOS while briefly offline causes `ChatListView.readPersonal()` to silently swallow the error (`catch { }`), leaving the pinned Personal Assistant entry absent from the top of the Chat tab even after `store.connection.isOnline` recovers (until manual pull-to-refresh).

## 现象 / 复现

1. **停止工作失败被误报为“停止结果待确认”**：
   - 在 iPhone 上打开正在自动重试或运行中的助手工作记录（`AgentWorkTurnView`），断网或使当前账号失去该助手管理权限（服务端返回 `403` / `404` / `409` / `500`），点击「停止本轮」→「确认停止」。
   - 请求抛出 `URLError` 或 `APIError`，未在服务端登记停止，但界面却展示平淡提示「停止结果待确认」（`Stop result unconfirmed`），不展示任何错误横幅，用户误以为停止指令已被服务端接收。
2. **冷启动断网恢复后聊天列表顶部缺失个人助手入口**：
   - 在飞行模式或短暂无网状态下冷启动 iOS 客户端进入「聊天」页（`ChatListView`）。
   - `.task { await readPersonal() }` 请求 `GET /im/v1/personal-agent` 失败并被静默吞掉，`personal` 保持 `nil`；随后网络恢复、`UserStream` 重连成功（`store.connection.isOnline == true`）并同步普通会话列表，但顶部个人助手专属入口（尤其是尚未创建会话的「继续设置个人助手」引导行或未出现在当前页的绑定行）始终不出现，直到用户手动下拉刷新。

## 根因

1. **`AgentWorkTurnView.stop`（`src/IM/ios/NanoIM/Features/Agents/AgentWorkView.swift:613-625`）**：
   - 该功能由 `feat-1006`（提交 `04a45f03cdb5`，《iOS 同步主执行等待、聚合详情和停止确认》）引入，原始设计意图是：客户端生成幂等 `operation_id` 调用 `POST /im/v1/agents/:agent_id/work/stop`；当 IM 中心已持久化受理停止请求但与节点 RPC 暂时超时返回 HTTP 200 `{"status": "pending"}` 时，客户端以同一 `operation_id` 再查一次结果，若仍未确认才向用户如实展示「停止结果待确认」（绝不能用新 `operation_id` 重复下发取消指令）。
   - 缺陷在于实现使用 `try? await client.send(...)` 将网络异常与确定性 HTTP 错误（`401`/`403`/`404`/`409`/`500`）全部抹平为 `nil`，不仅对确定性 `4xx` 盲目重发第二次 POST，更在最终 `result == nil` 时用 `WorkStopReply(status: "pending").feedback` 兜底，把“请求根本未送达或已被服务端拒绝”伪装成“服务端已受理、结果待确认”。
   - **修复必须保住的不变量**：同一停止操作固定复用同一个 `WorkStopRequest.operation_id`；当服务端首次已返回 HTTP 200 `{"status": "pending"}` 时，二次只读跟进查询若遇瞬时网络抖动仍应保留 `"pending"`（「停止结果待确认」），仅在请求本身失败或收到确定性 `APIError` 时通过 `ErrorNotice` 与 `agentError(_:)` 展示真实错误，且确定性 `4xx`（除 `408`/`429`）不重复发送第二次请求。
2. **`ChatListView.readPersonal`（`src/IM/ios/NanoIM/Features/Chat/ChatListView.swift:205-218, 243-250`）**：
   - 自 iOS 客户端初始接入（提交 `0aec8f24d9c6`）起，`ChatListView` 仅在视图首次挂载 `.task`、收到匹配 `personal?.binding?.agent_id` 的 `.crewdenContactStatus` 通知（`personal == nil` 时无法命中 `guard let paAgentID = personal?.binding?.agent_id`）以及手动 `.refreshable` 时调用 `readPersonal()`，未像 `ThreadView`（`ThreadView.swift:404`）那样监听 `store.connection.isOnline` 从离线恢复在线，导致冷启动断网后 `personal` 永久停留在 `nil`。
   - **修复必须保住的不变量**：瞬时网络错误期间保留已加载的 `personal` 状态不被清空，`403` 无权限时仍清空 `personal = nil`，恢复在线时仅在 `personal == nil` 下补拉一次，不制造轮询循环。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| G1 | 1. `AgentWorkTurnView.stop` 是否严格区分“服务端已受理返回 `pending`”与“离线 / HTTP 拒绝错误”，保住同一 `operation_id` 幂等重查不变量并通过 `ErrorNotice` 展示 `agentError`？<br>2. `ChatListView` 冷启动离线失败后在 `store.connection.isOnline` 恢复在线时是否自动补拉 `readPersonal()`，且保住 `403` 清空与瞬时错误不抹除既有状态？ | `change-code-review` | 独立审阅代码 diff，并在隔离 iOS Simulator 上运行 `./src/IM/ios/scripts/build.sh test`（含新增 `WorkStopAndPersonalReconnectTests` 单元回归与既有 `AgentWorkParityTests` / `ChatConnectionContinuityTests` 全量回归） |

**关键旅程录屏**: 不录：本单为 iOS 原生错误提示透传与断网恢复状态补拉的窄 bugfix lite，逻辑分支与协议幂等性由 `NanoIMTests` 确定性断言与完整 `./src/IM/ios/scripts/build.sh test` 覆盖，不涉及新视觉布局或跨端新交互设计。

## 修复

Platform-Parity-Exempt: iOS-specific SwiftUI error propagation in AgentWorkView.stop and cold-offline recovery in ChatListView.readPersonal; Web already surfaces stop errors and reconnects via TanStack Query.

1. **`AgentWorkTurnView.stop`（`src/IM/ios/NanoIM/Features/Agents/AgentWorkView.swift`）**：
   - 新增 `@State private var stopError: String?`，在停止区域有错误时渲染 `ErrorNotice(message: stopError)` 并在下一次发起停止前清空旧错误。
   - 抽取 `performWorkStop(target:send:)` 与 `isRetryableStopError(_:)`：单次停止操作固定构造并复用同一个 `WorkStopRequest`（同一 `operation_id`）；对确定性 `4xx`（排除 `408`/`429`）立即失败并通过 `agentError(failure)` 呈现真实错误，不重复发送第二次请求；对瞬时传输或 `5xx`/`408`/`429` 错误允许以同一 `operation_id` 重试一次；仅当首次请求已获服务端 HTTP 200 `{"status": "pending"}` 确认而二次跟进查询遇瞬时网络错误时保留 `"pending"`（「停止结果待确认」），彻底消除将离线或权限拒绝误报为「停止结果待确认」的缺陷。
2. **`ChatListView.readPersonal`（`src/IM/ios/NanoIM/Features/Chat/ChatListView.swift`）**：
   - 新增 `.onChange(of: store.connection.isOnline)` 监听，当 `shouldRecoverPersonalState(isOnline:personal:)` 为真（`isOnline && personal == nil`）时自动触发一次 `await readPersonal()`，恢复冷启动断网后缺失的顶部个人助手专属栏。
   - 抽取 `resolvePersonalState(existing:fetch:)`，保持 `403` 清空 `personal = nil`、瞬时错误保留已加载 `existing` 状态的不变量。

## 验证

- 新增 `src/IM/ios/Tests/WorkStopAndPersonalReconnectTests.swift`（5 个单测用例）：覆盖断网停止失败透传与同一 `operation_id` 复用、`403` 确定性拒绝单次快速失败、首次瞬时断连二次同 `operation_id` 恢复成功、首次服务端确认 `pending` 后二次查询超时的 `pending` 保持，以及冷启动离线后 `isOnline` 转真自动补拉个人助手栏与 `403` 清空。
