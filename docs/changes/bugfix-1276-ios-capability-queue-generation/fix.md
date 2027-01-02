# bugfix-1276: iOS 能力开关后台队列补充会话代次保护并清理登出静态缓存

## Relations

- Related: `#951`, `feat-1135` (PR #936)

## 原始报告

> #951：iOS 登出/切服后旧能力设置请求迟到，仍可能写回已清空的状态。
>
> 退出登录、切换服务器或会话失效时，`NanoIMApp.swift` 通过 `clearChat()` 调用 `AgentCapabilityQueueStore.shared.resetAll()`；但 `AgentCapabilityQueueStore.swift` 缺少会话代次（generation）与在途任务取消约束，导致迟到请求会重新写入旧会话状态：
> 1. `resetAll()` 无代次计数，且未取消在途 `drain` / `reconcileInBackground` 任务；
> 2. 迟到 PATCH 成功回执通过 `runtimes[agentID] ?? rt` 复活旧 runtime，且若新会话复用相同 `agentID` 会误删新会话 `.applying` 项；
> 3. 登出取消在途请求（`CancellationError` / `URLError(.cancelled)`）落入断连兜底分支，复活旧状态并再发后台 GET；
> 4. 迟到后台 GET 同样通过 `reconcileFromServer` 重建旧状态；
> 5. `ActiveAgentConfigScreen.cachedDisplayNames` 与 `ActiveAgentConfigScreen.cachedDesktopContext` 未在 `clearChat()` 中清理。

## 现象 / 复现

在 iOS 端对某助手切换能力开关后（PATCH 或后台核对 GET 仍在途中）立即退出登录、切换服务器或触发会话失效：
1. `clearChat()` 调用 `AgentCapabilityQueueStore.shared.resetAll()` 清空字典，但未递增代次也未取消在途 `Task`；
2. 旧请求恢复返回时，`drain()` 经 `runtimes[agentID] ?? rt` 将旧账号的 `rt`（含旧 `client`、回调、`serverBase`、`committedWhileDetached`）写回全局单例，甚至过滤掉新账号同名 `agentID` 正在 `.applying` 的开关；
3. `Session.signOut()` 调用 `invalidateRequests()` 触发的取消错误未被识别，落入 `else` 断连分支将项目标为 `.verifying` 并用旧 `client` 发起二次后台 GET；
4. `reconcileInBackground()` 的迟到 GET 返回后调用 `reconcileFromServer()` 重建旧账号状态；
5. `ActiveAgentConfigScreen.cachedDisplayNames` / `cachedDesktopContext` 残留旧会话缓存。

## 根因

1. **直接根因**：`AgentCapabilityQueueStore` 作为应用级单例（`shared`）跨页面存活，却没有单调会话代次（`sessionGeneration`）与在途任务登记表；`drain()` 在 `await performPatchConfig` 恢复后无代次校验且用 `runtimes[agentID] ?? rt` 回写，`catch` 块将取消错误归入未知断连；`reconcileInBackground()` / `reconcileAllInBackground()` / `busyRevealTask` 同样缺少代次守卫；`clearChat()` 漏清 `ActiveAgentConfigScreen` 两项静态缓存。
2. **原始设计意图与必须保住的不变量**：
   - `feat-1135`（PR #936）将队列提升至应用级单例，旨在支持用户离开设置页返回聊天后，已排队的开关继续在后台串行提交与收敛（`backgroundQueueSurvivesDetachAndDrainsRemainingToggleInChat`、`stackedViewTokenDetachDoesNotClobberIncomingViewAndStaleReconcileIgnoresOldVersion` 等不变量必须 100% 保留）。
   - 单例应**跨页面存活，但绝不跨账号/跨服务器存活**：`resetAll()` 之后，任何旧代次的迟到成功、错误、取消或后台 GET 均不得写回状态、触发旧回调、污染新会话或发起新请求。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| 独立代码审查 | 1. `sessionGeneration` 与 `activeTasks` 在 `resetAll()`、`drain()`、`reconcileInBackground()`、`reconcileAllInBackground()`、`busyRevealTask` 的每个 `await` 恢复点是否完整覆盖，是否存在旧代次漏网回写、触发回调或误删新会话同名 `agentID` 队列项的路径？<br>2. `CancellationError` / `URLError(.cancelled)`（含先于 `resetAll()` 到达的同代次竞态）是否均被安全吞掉而不落入 `.verifying` / 后台 GET 分支，且不破坏真实网络断连（`TransportDrop`）转 `.verifying` 的既有行为？<br>3. `clearChat()` 清理 `ActiveAgentConfigScreen.cachedDisplayNames` 与 `cachedDesktopContext` 是否完整，是否保留跨页面后台队列继续提交与收敛的既有行为？<br>4. Swift 语法、并发隔离（`@MainActor` / `CheckedContinuation`）与新增测试断言是否严谨完整？ | `change-code-review` | 独立审查者审阅完整 Swift diff 与上下文；远端 `Mini iOS` CI 在 macOS Xcode 环境执行 `AgentCapabilityQueueStoreTests` 完整测试集（本机 Windows 无本地 Xcode/模拟器，以远端实跑结果为编译与单元测试最终验证）。 |

**关键旅程录屏**: 不录：缺陷为登出/切服并发取消竞态的内部状态管理修复，无 UI 布局或视觉变化；以 `AgentCapabilityQueueStoreTests` 确定性延迟请求回归用例与远端 `Mini iOS` CI 实跑作为决定性证据。

## 多端说明

Platform-Parity-Exempt: 仅修复 iOS 原生单例 `AgentCapabilityQueueStore` 与 `NanoIMApp.clearChat()` 的登出/切服会话代次保护与静态缓存清理，不改动共享契约、IM 服务端或 Web/Desktop 前端代码（Web/Desktop 使用基于 `userId` / `inspectionScope` 隔离的 React Query 缓存，无此 Swift 单例状态泄漏问题）。

## 修复

- [`src/IM/ios/NanoIM/Features/Agents/AgentCapabilityQueueStore.swift`](../../../../../src/IM/ios/NanoIM/Features/Agents/AgentCapabilityQueueStore.swift)：
  - 新增单调递增 `sessionGeneration: UInt64` 与在途任务表 `activeTasks: [UUID: Task<Void, Never>]` 及 `launchTrackedTask` 辅助方法，统一纳管内部派生的 `drain` 与 `reconcileInBackground` 任务；
  - `resetAll()` 自增 `sessionGeneration`（`&+= 1`），取消全部 `busyRevealTask` 与 `activeTasks` 并清空全部状态；
  - 在 `drain()`、`reconcileInBackground()`、`reconcileAllInBackground()` 及 `busyRevealTask` 的每个 `await` 恢复点严格校验 `sessionGeneration == capturedGeneration`（及 `!Task.isCancelled`），失配立即退出，杜绝旧请求写回 `runtimes`、触发回调、污染新会话或发起二次后台 GET；
  - 在 `drain()` 的 `catch` 分支显式识别 `CancellationError` / `URLError(.cancelled)` / `NSURLErrorCancelled`，安全重置在途标志、移除被取消的 `.applying` 项并通知本地状态回落到 `serverBase` 后直接返回，既不落入未知断连 `.verifying` 兜底分支、不发起后台 GET，也不在同代次取消（如 `Session.updateLANAddress()`）时残留永久 `.applying` 僵尸项；同时保留真实传输异常走 `.verifying` 核对的行为。
- [`src/IM/ios/NanoIM/App/NanoIMApp.swift`](../../../../../src/IM/ios/NanoIM/App/NanoIMApp.swift)：
  - `clearChat()` 中同步清理 `ActiveAgentConfigScreen.activeAgentID`、`ActiveAgentConfigScreen.activeViewToken`、`cachedDisplayNames` 与 `cachedDesktopContext`。
- [`src/IM/ios/Tests/AgentCapabilityQueueStoreTests.swift`](../../../../../src/IM/ios/Tests/AgentCapabilityQueueStoreTests.swift)：
  - 新增 4 个确定性回归测试（3 个基于 `CheckedContinuation` 的延迟请求回归 + 1 个同代次取消竞态回归），覆盖迟到 PATCH 成功 / `CancellationError` / `URLError(.cancelled)` / `APIError`、同代次取消清理 `.applying` 且不触发 `.verifying`/GET、迟到后台 GET，以及新会话复用同一 `agentID` 时旧请求不覆盖 `serverBase` 也不误删新队列项。

## 验证

- 本地（Windows）：通过 `scripts/change_unit_ids.py check`、`scripts/docs_check.py`、`scripts/check_platform_parity.py`、`scripts/check_source_size.py` 与独立代码审查；
- 远端（macOS Xcode `Mini iOS` CI）：将在 PR 上运行完整 `NanoIMTests`（含 `AgentCapabilityQueueStoreTests` 全部既有与新增测试）确认编译与全部断言通过。
