# bugfix-1036-im-windows-sqlite-loopback-and-watchdog: Review

## 范围与版本

- 本次问题与需求/设计位置：`docs/changes/archive/bugfix-1036-im-windows-sqlite-loopback-and-watchdog/fix.md`
- 实际 `executed_base` / `validated_at`：`04a90a67da432541866cde2e14cd3817442bce2d` / `7aba067d98806f3a912bfb7ce1a58f56cc643d0d`
- Reviewed HEAD：`7aba067d98806f3a912bfb7ce1a58f56cc643d0d`
- 最终 `effective_base` / `effective_through` 与保留依据：基线 `04a90a67da432541866cde2e14cd3817442bce2d`；自独立审查版本 `7aba067d98806f3a912bfb7ce1a58f56cc643d0d` 后仅补入 CI 收敛修正（将 `Gateway.broadcast()` 中 `agent.work.updated` 的逐接收人 `canViewAgentWork` 查询收敛为循环前单次批量查询 `workProjectViewerIds` 以满足 `O(1)` SQL 复杂度契约、同步更新 `selfhost-bootstrap.test.ts` 同端口 `[::1]` 回环对等断言、将新增单测按职责拆分为两个 `< 400` 行的测试文件），并已完成针对性补验，独立审查结论完整保留。
- 整体结论：Approved

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| `IM-2` & `IM-3` Windows `:memory:` 非法冒号路径消除、`Usage` Worker/SQLite 异步关闭等待与只读 `timeout: 5000` | `change-code-review`（独立审查：`@pr-reviewer-core`，full） | pass | 受审版本 `7aba067d98806f3a912bfb7ce1a58f56cc643d0d`：`work-sync.ts`、`server.ts`、`usage*.ts` 在 `:memory:` 下不再构造 `:memory:.*` 路径并在 `onClose` 回收临时目录与等待 `Usage` Worker/SQLite 句柄关闭，正式文件库路径与统计协议不变；新增单测与 `usage-*.test.ts` / `work-sync.test.ts` 通过 |
| `IM-4` & `IM-8` 本地回环 `127.0.0.1` / `localhost` / `[::1]` 默认 `publicUrl`、Origin/CSP 对等及静态资源 `isFile()` 防护 | `change-code-review`（独立审查：`@pr-reviewer-core`，full） | pass | `main.ts:125` 与 `server.ts:122-154,370-376,719-739` 仅在 `loopback_http` 下互认同端口三类回环地址并以 `statSync(file).isFile()` 拦截带点目录 `EISDIR`；`solo-access-policy.test.ts`、`selfhost-bootstrap.test.ts` 与 `windows-sqlite-and-loopback.test.ts` 通过 |
| `IM-5`、`IM-6` & `IM-12a` 项目级 Work WS 实时广播、Watchdog 审批卡失效与活跃重放过滤、`Gateway.replay()` 批量头像投影 | `change-code-review`（独立审查：`@pr-reviewer-core`，full） | pass | `gateway.ts` 在 `Gateway.broadcast()` 循环前单次预取 `workPersonalBinding` 与 `workProjectViewerIds` 保持 `O(1)` SQL 复杂度，结合 `server.ts:824-856` 超时置 `invalidated`、按 `running` `UNION` 活跃 `worker_permission_cards` 过滤重连重放及单次批量查询人类头像；`notification-parity.test.ts`、`watchdog.test.ts`、`worker-policy.test.ts`、`agent-privacy-visibility.test.ts` 与 `project-work-ws-and-watchdog-permissions.test.ts` 通过 |
| 架构依赖边界与契约一致性（corrected-delta） | `change-code-review`（独立审查：`@pr-reviewer-core`，full） | no spec delta | 纯 IM Server 内部生命周期、安全头对等与广播/超时缺陷修复，未改变客户端协议；`pytest tests/contract/test_runtime_dependency_contract.py -q`（16 passed）与 `docs_check.py` 通过 |

### 关键场景复核

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| usage/Web | retained | src/IM/frontend/src/features/usage/usage.test.tsx | 仅修复服务端 `Usage` Worker/SQLite `:memory:` 路径、关闭等待与只读 `timeout: 5000`，未修改 `im-usage-http` 接口字段、同意状态机或 Web 统计开关交互 |
| usage/iOS | retained | src/IM/ios/Tests/UsageTelemetryTests.swift | 服务端统计授权与上报 HTTP 契约完全未变，iOS 原生统计同意与上报客户端逻辑保持适用 |

## Findings 与关闭

无存活 findings（0 CRITICAL / 0 WARNING）。

## 流程收口

- 重要目标和关键设计覆盖：已完整覆盖 `IM-2`、`IM-3`、`IM-4`、`IM-5`、`IM-6`、`IM-8` 与 `IM-12a` 全部 7 项缺陷修复，严格保持正式文件库落盘路径、回环安全边界、`WorkerPermissionCards` 活跃期重放与客户端统计协议不变量。
- 开放问题：无
- 最终 delta 校对：无需更新 `docs/specs/`（`no spec delta`）。
- 版本变化后保留 / 补验的判断与依据：独立审查版本 `7aba067d98806f3a912bfb7ce1a58f56cc643d0d` 后，针对远端 CI 三项检查做了局部收敛补验：(1) `gateway.ts` 将 `agent.work.updated` 的 `project` 可见性判定从逐接收人调用 `canViewAgentWork` 收敛为广播循环前单次 SQL 批量查询 `workProjectViewerIds`，经 `notification-parity.test.ts`（3 vs 25 接收人 SQL 次数恒为 13）与 `project-work-ws-and-watchdog-permissions.test.ts`（项目成员可收、非成员不可收、3 vs 15 接收人 `O(1)` 不变）双重验证；(2) `selfhost-bootstrap.test.ts` 同步更新同端口 `[::1]` 回环互认与 CSP `ws://[::1]:<port>` 断言并通过；(3) 原单测拆分为 `windows-sqlite-and-loopback.test.ts`（169 行）与 `project-work-ws-and-watchdog-permissions.test.ts`（331 行），通过 `test_new_test_files_under_400_lines` 门禁。其余受审实现与边界均未变动，原审查结论完整保留。
- 关键旅程录屏：不适用（纯后端存储生命周期、回环安全头、WS 广播授权与 Watchdog 清理修复，无客户端界面改动）。
- 测试资源回收结果：测试临时目录与 Worker 线程均在用例结束后完整回收，无残留后台进程；开发 worktree `.worktrees/bugfix-1036-im-windows-sqlite-loopback-and-watchdog` 按规保留至 PR 合入后清理。
- 交付范围与剩余事项：分支推送并向 `develop` 创建 PR，等待远端 CI 与人工合入。
