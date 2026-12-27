# bugfix-1180: 修复 Antigravity ACP 降级启动误报、审批期追问竞态与中途退出的错误诊断 — 审查记录

- **Change Unit**: `bugfix-1180-agy-acp-startup-and-permission-queue` (Bugfix lite)
- **Executed Base**: `3dbb2bb09fba971a0163576e54f7ad631888a597`
- **Pre-Fix Reviewed HEAD**: `e3f29a654a280f62ed2487284e6f2f1d7a589270`
- **Reviewed HEAD (`validated_at`)**: `9d89284e55eddfd901caf7f84e4343681e20ba7a`
- **Reviewer**: Independent Code Reviewer (`change-code-review`, subagent `321ba6ba-2d02-49bc-a37c-73082375a834`)
- **Overall Verdict**: `Approved`

## 审查结果表

| 维度 | 判断 | 依据 |
|---|---|---|
| Antigravity 降级启动重启重试 | pass | `runAcpV1Worker` 仅对 `isAntigravity && mode` 的 `AntigravityDegradedStartupError` 执行最多 3 次（`[200, 400]ms`）重拉；每次重试前可靠 `await proc.close()`；认证错、RPC 错、自定义 ACP、验证模式及 `AbortSignal` 立即失败不重试；保住不回退 `default` 的不变量并在耗尽后报告实际 `availableModes` |
| 审批期非阻塞队列与竞态兜底 | pass | `pendingPermissionIds` + 单调 `seq` 排序队列保证非阻塞 `cli.send()`、允许/拒绝取消原 prompt 两种路径下的严格 FIFO 送达，以及 `waiting for a permission or question answer` 不污染主轮次与 token 统计；首轮发现的 F1/F2/F3 均已闭环并补齐回归用例 |
| 中途 `exited (0)` 诊断清晰化 | pass | `formatAcpUnexpectedExitError` 覆盖裸 `exited (0)` 及带 stderr 尾缀场景，保持 `state = 'failed'`（绝不误标 `completed`），不影响 `stopping`、非零退出及空闲热池退出 |
| 代码规模、测试覆盖与 Spec Delta 校对 | no spec delta | `acp-driver.ts`（796 行）与 `acp-driver-helpers.ts`（366 行）通过 `check_source_size.py`（0 阻断）；6 个测试文件 60/60 通过（含 11 项新增稳定性回归用例）；本修复为内部 ACP 驱动容错与诊断增强，无对外契约变更 |

## 审查发现处置

- `[HIGH][F1]` `acp-driver.ts`：`stop()` 在 `events.active && inFlightPrompts === 0`（退避等待窗口）时发送 `session/cancel` 给空闲进程导致等待 60s 超时。已在 `9d89284e5` 修复为立即 `flushAssistant()` + `endSessionTurn('interrupted', ...)`，并新增回归测试验证 527ms 内完成（**closed**）。
- `[MEDIUM][F2]` `acp-driver.ts`：多条在途追问连续被拒时 `deferredPrompts.unshift(...)` 会反转 FIFO 顺序。已在 `9d89284e5` 引入单调 `nextPromptSeq`、`insertDeferredPromptOrdered` 与 `flushingDeferred` 门控，并新增双追问连续被拒 FIFO 回归测试（**closed**）。
- `[LOW][F3]` `acp-driver.ts`：`waitRetries + 1` 与 `hasFlushableDeferred()` 存在 off-by-one 跳过第 4 次 1200ms 退避且后续权限完成不会解泊已 park 的追问。已在 `9d89284e5` 引入显式 `parked` 标志与 `unparkDeferredPrompts()` 修复（**closed**）。
- `[LOW][F4]` `acp-driver-helpers.ts`：`formatAcpUnexpectedExitError` 原正则 `/exited \(0\)\s*$/` 漏匹配带 stderr 的 `exited (0): ...`。已在 `9d89284e5` 改为 `/\bexited \(0\)(?::|\s*$)/` 并新增带 stderr 退出的回归测试（**closed**）。

## 流程收口

- **总评**: `Approved`
- **开放问题**: 无
