# bugfix-1061: 桌面端本机工作区启动就绪超时上限放宽与慢机轮询退避 — 独立审查记录

## 范围与版本

- 审查范围见 [fix.md](fix.md)，涵盖 `apps/desktop/src/local_im.rs` 中 Solo IM `/health` 与本机节点 `.gateway-state.json` 就绪超时策略、环境变量诊断覆盖边界、自适应轮询退避、剩余截止预算钳制与回归测试。
- executed_base: 8c622a52b9e2add9727ff97fef242de42794c1ec
- validated_at: e0fc0881ea85fb0af67c8eb9b536bb106b4121aa
- effective_base: 8c622a52b9e2add9727ff97fef242de42794c1ec
- effective_through: e0fc0881ea85fb0af67c8eb9b536bb106b4121aa
- 整体结论：Approved

## 审查结果

| 审查项 | 能力 | 判断 | 证据与说明 |
|---|---|---|---|
| Solo IM `/health`（90s）与本机节点（60s）超时策略、环境变量覆盖钳位与剩余预算控制 | `change-code-review`，独立审查者 `Independent Code Reviewer (bugfix-1061)` | `pass` | 受审版本 `e0fc0881ea85fb0af67c8eb9b536bb106b4121aa`：`local_im.rs` 默认超时放宽至 90s/60s，支持 `CREWDEN_SOLO_IM_HEALTH_TIMEOUT_SECS` / `CREWDEN_SOLO_NODE_READY_TIMEOUT_SECS` 并钳位 `1..=600` 秒、非法值回退默认值；R2 引入 `checked_duration_since` 将单次 `/health` 探针超时钳制为 `remaining.min(1200ms)` 并钳制轮询休眠，消除越界与 Windows 回环重传竞态 |
| 启动响应与生命周期不变量（快启动、提前退出、`EADDRINUSE` 重试、`cancel_rx`、超时清理、`--locked`） | `change-code-review`，独立审查者 `Independent Code Reviewer (bugfix-1061)` | `pass` | 前 2 秒保持 `80ms`/`150ms` 快速轮询，2 秒后退避至 `250ms`/`300ms`；子进程提前退出、`EADDRINUSE` 换端口与 `cancel_rx` 取消均即时生效；超时后正确终止子进程并删除 `.solo-im.pid`；`Cargo.toml`/`Cargo.lock` 未改动 |
| 单元测试与端到端进程回归测试覆盖及并发隔离 | `change-code-review`，独立审查者 `Independent Code Reviewer (bugfix-1061)` | `pass` | `local_im::tests`（8 passed, 0 failed, 2.06s）验证默认值/钳位/退避、独立不监听挂起子进程 1s 超时后的 `（1 秒）` 动态文案、`.solo-im.pid` 清除及 `!crate::is_os_pid_alive(child_pid)` 真实终止校验、600ms 慢启动成功与提前退出快失败；动态临时端口避免并发冲突；R1 全量桌面库测试 122 passed, 0 failed |
| `fix.md` 一致性与契约校对（corrected-delta） | `change-code-review`，独立审查者 `Independent Code Reviewer (bugfix-1061)` | `no spec delta` | `fix.md` 与最终 diff 及原始日志完全一致，所有调用方兼容，无对外产品契约变化 |

## Findings 与关闭

- **F1（Medium，已关闭）**：首轮 `4ccd410d5` 的端到端测试 Case 1 使用 `host.state.is_solo_process_running()`（超时路径尚未写入 `state.solo_im`）且 400ms 预算使 `as_secs()` 截断为 `0`。`e0fc0881e` 改为独立不监听脚本写入真实 `process.pid` 并采用 `Duration::from_secs(1)`，显式断言 `等待本机工作区服务就绪超时（1 秒）`、`!paths.solo_im_pid_path().exists()` 及 `!crate::is_os_pid_alive(child_pid)`，经独立复验关闭。
- **F2（Medium，已关闭）**：首轮 `/health` 探针固定 `.timeout(1200ms)` 未按剩余截止预算钳制，且 Case 1 的 400ms 预算与 900ms mock 延迟在 Windows WinSock SYN 重传下存在竞态。`e0fc0881e` 改用 `checked_duration_since` 钳制探针与轮询休眠时长，并将 Case 1 永不监听脚本与 Case 2（600ms 延迟）彻底解耦，同时补充 `stdin` EOF 优雅退出监听，经独立复验关闭。

## 流程收口

- 重要目标和关键设计覆盖：W1 对应 Solo IM 与本机节点冷启动超时上限放宽、慢机退避与严格截止控制全部完成，两轮独立审查闭合全部 findings 并获 `Approved`。
- 开放问题 / pending / inconclusive：无。
- 最终 delta 校对：no spec delta。
- 版本变化后保留 / 补验的判断与依据：`4ccd410d5..e0fc0881e` 仅收紧探针/休眠剩余时间钳制与测试 Case 1/2 隔离，R1 未改动项（常量/环境变量/退避/调用方/无 spec delta）保留有效，改动部分在 `e0fc0881e` 经独立复验通过。
- 关键旅程录屏：不录（桌面宿主 Rust 后台进程启动超时与轮询退避修复，无前端界面改动）。
- 测试资源回收结果：临时共享 Rust 构建目录 `.worktrees/.cargo-target-bugfix-1061` 已删除回收，未遗留后台进程；开发 worktree 依规则保留至 PR 合入后清理。
- 交付范围与剩余事项：归档 unit、推送分支并向 `develop` 提交 PR，等待远端 Windows/macOS CI 验证后由人工审查与合入。
