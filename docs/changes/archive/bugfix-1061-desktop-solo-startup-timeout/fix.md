# bugfix-1061: 桌面端本机工作区启动就绪超时上限放宽与慢机轮询退避

## Relations

- Related: feat-921-desktop-local-solo-workspace, bugfix-1050-desktop-windows-solo-im-lan-and-ipc

## 原始报告

Windows 10/11 实测报告（`nano-windows-bug-report-2026-12-21.md`）记录本机工作区启动就绪超时问题（W1）：

> **W1：本机工作区就绪等待固定为 15 秒，过短**
> 桌面端准备好运行环境后启动本机工作区服务，只等 15 秒就判定失败，并停掉服务。界面停在“本机工作区未能启动”，错误为“等待本机工作区服务就绪超时（15 秒）。”，有“重试启动”“查看本机日志”“加入团队”按钮。
> 失败后没有 node 进程，`~/.nanoassistant/solo-im/` 下没有 `im.sqlite3`，`im-server.log` 为 0 字节，18011 端口未监听。说明服务在完成初始化之前就被杀掉了。
> 在同一台 Win10 上，用桌面端相同的环境变量、独立数据目录和端口手动启动同一个 im-server，`/health` 在 271536 ms 返回 200；Win11 上同样手动启动，约 66 秒后 `/health` 成功。Win11 上桌面端启动也在 15 秒超时。

## 现象 / 复现

- 在低配机器、机械硬盘、软件模拟 VM 或 Windows Defender 首次扫描 `node.exe` 及原生依赖（`better-sqlite3` / `sharp`）导致冷启动慢于 15 秒的 Windows 环境下，Solo IM 子进程仍在正常加载模块尚未开始监听，桌面宿主即在 15 秒时强杀进程并进入“本机工作区未能启动”失败页。
- 用户点击“重试启动”或重启客户端后沿用同样的 15 秒上限，持续陷入超时循环。
- 紧随其后的本机节点上线等待（`connections/solo-local/.gateway-state.json`）硬编码为 30 秒，在同类慢机冷启动场景同样偏紧。

## 根因

1. `feat-921-desktop-local-solo-workspace` 在 `apps/desktop/src/local_im.rs::start_and_rebootstrap_solo_im_process` 中将 `/health` 轮询截止时间写死为 `Duration::from_secs(15)`，且全程以固定 `80ms` 高频轮询，未考虑 Windows 慢盘、杀毒软件首次扫描或低配设备的冷启动耗时。
2. 同文件 `start_and_bootstrap_solo_for_bundle` 等待本机节点 `.gateway-state.json` 上线的截止时间硬编码为 `Duration::from_secs(30)`，且无受控的环境变量诊断覆盖能力。

原始设计意图与修复必须保住的不变量（溯源 `feat-921-desktop-local-solo-workspace`）：
- 快速硬件上的正常冷/热启动延迟不退化（前 2 秒仍保持 80ms/150ms 快速轮询，服务就绪即刻返回）。
- 子进程提前崩溃退出（`try_wait()` 返回 `Some`）或端口冲突（`EADDRINUSE` 重试其他端口）必须立即感知并失败/换端口，不得拖到超时上限。
- 用户点击退出或切往远端团队（`cancel_rx` 触发）必须立即中止等待并清理子进程。
- 不修改 `apps/desktop/Cargo.toml` 或 `Cargo.lock`（保持 `--locked` 构建）。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| M1-fix | Solo IM `/health` 与本机节点就绪超时上限（90s/60s）、环境变量覆盖边界校验、轮询退避策略、提前退出/取消早退与超时清理是否全部正确且无回归 | change-code-review | `cargo test --locked --lib --manifest-path apps/desktop/Cargo.toml`（含慢启动成功、超短超时清理与提前退出立即失败回归测试）+ `cargo check --locked --target x86_64-pc-windows-gnu` Windows 交叉编译检查 |

**关键旅程录屏**: 不录：桌面宿主 Rust 后台进程启动超时与轮询退避修复，无前端界面或交互改动。

## 修复

- `apps/desktop/src/local_im.rs`：
  - 将 Solo IM `/health` 默认就绪超时从 `15s` 放宽至 `90s`（`DEFAULT_SOLO_IM_HEALTH_TIMEOUT_SECS = 90`），将本机节点 `.gateway-state.json` 默认就绪超时从 `30s` 放宽至 `60s`（`DEFAULT_SOLO_NODE_READY_TIMEOUT_SECS = 60`）；同时支持经 `CREWDEN_SOLO_IM_HEALTH_TIMEOUT_SECS` / `CREWDEN_SOLO_NODE_READY_TIMEOUT_SECS` 诊断覆盖并钳位在 `1..=600` 秒，非法值安全回退默认值。
  - 拆分内部可测试入口 `start_and_rebootstrap_solo_im_process_with_timeout`，并将超时报错文案更新为反映实际生效秒数（`等待本机工作区服务就绪超时（{N} 秒）` / `本机节点未能在预期时间内就绪（{N} 秒）`）。
  - 增加自适应轮询退避（`solo_health_poll_interval`：前 2 秒保持 `80ms`，之后降频至 `250ms`；`solo_node_ready_poll_interval`：前 2 秒 `150ms`，之后 `300ms`），并按剩余截止预算钳制单次 `/health` 探针超时（`remaining.min(1200ms)`）与轮询休眠时长，兼顾正常硬件响应速度、严格截止时间控制与慢盘/杀毒扫描期间的 CPU/回环连接开销；子进程提前退出、端口占用重试与 `cancel_rx` 取消仍即时响应。
  - 新增单元测试 `solo_startup_timeout_defaults_clamping_and_poll_backoff` 与端到端进程测试 `solo_im_startup_waits_for_slow_boot_fails_fast_on_crash_and_cleans_up_on_timeout`，验证默认值/钳位/退避、独立不监听挂起子进程在 1s 预算超时后返回 `（1 秒）` 动态文案并清理 `.solo-im.pid` 且真实终止子进程 PID、慢启动子进程（600ms 延迟）在充足预算内成功就绪，以及子进程崩溃提前退出时在 90 秒默认上限下仍于数秒内立即失败。

- `apps/desktop/src/host_server.rs`（`render_seed_preparation_html`）：
  - 为本机工作区启动等待页增加分阶段渐进安抚文案（0–12 秒展示常规启动提示；12–35 秒提示首次启动或安全软件扫描可能需 30–60 秒；超过 35 秒告知服务仍在运行且最多等待 90 秒、并提示可先点击「加入团队」），点击「重试启动」时重置计时，避免慢机等待期间用户误以为卡死。
  - 新增 Node VM 测试 `seed_preparation_splash_updates_reassurance_copy_during_slow_solo_startup` 验证 0s / 15s / 40s 三阶段文案演进。

## 验证

- `git diff --check`：无空白或补丁格式异常。
- `cargo test --locked --lib --manifest-path apps/desktop/Cargo.toml -- seed_preparation_splash local_im::tests`：10 passed, 0 failed（含新增慢启动分阶段安抚文案 Node VM 测试及 8 项 `local_im` 回归测试）。
- `cargo test --locked --lib --manifest-path apps/desktop/Cargo.toml -- --skip real_node_dsh_web_fetch`：122 passed, 0 failed, 2 ignored（跳过项依赖 worktree 内 `pnpm install` 安装的 DSH 包，与本改动无关）。
- 说明：本改动不涉及 `#[cfg(windows)]` 专有代码与 `Cargo.toml`/`Cargo.lock` 变更；本机缺少 `x86_64-w64-mingw32-gcc` 无法交叉编译 `ring` C 依赖，Windows 原生目标编译与完整 `desktop` 测试由 PR 远端 CI 验证。
