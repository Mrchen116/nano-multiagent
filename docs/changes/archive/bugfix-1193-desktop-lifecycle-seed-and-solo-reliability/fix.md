# bugfix-1193-desktop-lifecycle-seed-and-solo-reliability

## 现象与背景

`apps/desktop`（Rust 桌面壳）在 Windows 生命周期、种子/OTA 解包、后台保活监督、Solo IM 进程清理与网络配置以及系统打开动作上存在以下根因缺陷：

1. **非交互子命令失败弹出阻塞弹窗导致安装器/升级死锁（我方 P1-1）**：
   - `main.rs` 仅对 `--prepare-seed` 禁用致命错误弹窗；当 `DesktopGatewayHost.exe` 以 `--stop` 停止旧壳或运行 `--headless-host` 发生错误时，`show_fatal_startup_dialog` 经 `powershell.exe` 弹出模态 `MessageBox`，导致无界面升级永久阻塞。
   - `config/diagnostics.rs` 在 Windows 上通过 `powershell.exe` 拉起 `System.Windows.Forms.MessageBox`，依赖外部 PowerShell/CLR 与 `PATH`。
2. **Rust 种子与 OTA 缓存完整性盲信及覆盖冲突（外部 01 Rust + 我方 P1-3、P2-3）**：
   - `local_node/archive.rs` 硬编码 `C:\Windows\System32\tar.exe` 而非 `%SystemRoot%`/`%WINDIR%`。
   - `RuntimeArchive::install` 与 `updater/staging.rs` 仅检查 `runtimes/<sha>/.ready` 是否存在；若 runtime 槽位残留未就绪目录、失效 junction 或缺失核心资产/依赖边，`publish_seed_runtime` / `publish_seed_directory` 直接重命名目标已存在槽位导致永久失败。
   - `seed.rs` 与 `updater/staging.rs` 的版本快速路径仅做浅层 `.ready` 检查，不校验 `.ready` 摘要内容或 `layout.mjs verify`；`seed.rs` 在 `publish_version` 之前即写入 `.ready` 且从未执行 `layout.mjs verify`。
3. **后台保活远程节点锁内未复核导致已停/已移除工作区复活（外部 03）**：
   - `host_server/node_lifecycle.rs::start_background_remote_node_if_managed` 与 `lib.rs::spawn_managed_node_supervisor` 在获取 `node_lifecycle_lock` 后未重新核验当前 `host_config`（是否仍为前台工作区或仍开启 `keep_alive_in_background`）、`sessions` owner 与关机状态，可能唤醒刚刚关闭后台保活或已移除的工作区节点。
4. **Solo IM 清理未确认进程退出即删除 `.solo-im.pid`（外部候选 G）**：
   - `local_im/process.rs::terminate_os_pid_bounded` 返回 `()`、硬编码裸 `taskkill.exe` 且不确认进程已退出；`reap_persisted_solo_im` 与 `stop_managed_solo_im_blocking` 无条件删除 `.solo-im.pid`，失败时丢失残留 Solo IM 进程追踪。
5. **Solo 网络与 Tailscale 关闭/策略同步失败吞错并虚假返回 200（外部 15）**：
   - `local_im/tailscale.rs::disable_tailscale_serve_for_solo` 与 `local_im/network.rs::reconcile_or_inspect_solo_network` 吞掉 `serve --https=443 off` 及状态查询错误，并无条件清空 `tailscale_served_port`。
   - `host_server/solo_network.rs::handle_put_solo_network` 先落盘配置，对 `sync_solo_access_policy` 返回 `false` 或关闭 Tailscale 失败不回滚、仍返回 `200 OK`。
6. **Windows 路径揭示、斜杠规范化与 DeepLink 大小写（我方 P2-1、P2-5、P2-6）**：
   - `system_actions.rs::launch` 仍使用 `explorer.exe /select,"{target}"`，文件名含逗号时被拆参失败，未复用 `local_node/shell.rs` 的 `SHOpenFolderAndSelectItems`。
   - `local_node/shell.rs` 在调用 Win32 Shell API 前未将 `/` 规范化为 `\`。
   - `config.rs::DesktopCliOptions::parse_from` 区分大小写匹配 `crewden-desktop://`。

## 根因与修复方案

- **无界面模式禁弹窗 & Win32 原生提示框**：
  - `DesktopCliOptions::is_unattended()` 统一覆盖 `--prepare-seed`、`--stop`、`--headless-host`（含参数解析失败时的原始参数兜底），`main.rs` 据此禁止弹出阻塞弹窗。
  - `config/diagnostics.rs` 在 Windows 上直接调用 Win32 `user32::MessageBoxW`，移除 `powershell.exe` 依赖。
- **种子/OTA 完整性校验与损坏槽位自愈**：
  - `local_node/platform.rs` 新增 `resolve_windows_system_binary(name)` 按 `%SystemRoot%`/`%WINDIR%` 解析 `tar.exe` / `taskkill.exe`。
  - `local_node/archive.rs` 新增 `is_runtime_slot_healthy` 与 `retire_broken_runtime_slot`：校验 `.ready`、Node 可执行文件及 `dependencies.json` 边；发布前隔离损坏目录或直接移除失效 junction/symlink，再安全发布。
  - `local_node/publication.rs` 在 `verify_ready_ui_version_root` 中校验 64 位 SHA 槽位的 `.ready` 摘要与 `workspaces.json` 对应的 `runtime/layout.mjs`，并新增 `verify_ready_version_bundle_deep` 执行 `layout.mjs verify`；`publish_version` 允许在 `.release-manifest.json` 匹配当前 SHA 且深度校验失败时隔离损坏版本并重建；`seed.rs` 将 `.ready` 写入移至 `publish_version` + `layout.mjs verify` 之后，`updater/staging.rs` 快速路径改用深度校验与 `is_runtime_slot_healthy`。
- **后台保活锁内二次核验**：
  - `host_server/node_lifecycle.rs` 抽取 `should_supervise_workspace_now`（供 `start_background_remote_node_if_managed` 与 `lib.rs::spawn_managed_node_supervisor` 在 `node_lifecycle_lock` 内调用），严格复核未关机、工作区仍在活动或 `keep_alive_in_background == true`、Solo 运行门禁与 owner 一致性。
- **Solo IM 进程确认退出再删 PID**：
  - `local_im/process.rs::terminate_os_pid_bounded` 返回 `bool` 确认进程退出（Windows 使用 `resolve_windows_system_binary("taskkill.exe")`，Unix `SIGKILL` 后轮询确认）；`reap_persisted_solo_im` 与 `stop_managed_solo_im_blocking` 仅在确认退出后删除 `.solo-im.pid`。
- **Solo 网络与 Tailscale 错误传播与回滚**：
  - `disable_tailscale_serve_for_solo` 返回 `Result<(), String>`；`network.rs` 与 `tailscale.rs` 在 `serve off` 或状态查询失败时保留 `tailscale_served_port` 并上报错误；`handle_put_solo_network` 在 `serve off` 失败或 `sync_solo_access_policy` 返回 `false` 时回滚配置并返回 `502 Bad Gateway`。
- **Shell 路径与 DeepLink 大小写**：
  - `local_node/shell.rs` 暴露 `open_or_reveal_windows_path` 并在调用 `ILCreateFromPathW`/`ShellExecuteW` 前规范化 `/` → `\`；`system_actions.rs::launch` 直接复用之。
  - `config.rs` 改用 ASCII 大小写无关前缀匹配 `crewden-desktop://`。

## 回归验证计划

- 为全部 6 组修复补充 Rust 单元测试与集成测试（`config`、`local_node::seed_tests`、`local_node::tests`、`host_server::node_lifecycle`、`local_im::tests`、`host_server::tests::solo_network`）。
- 运行：
  - `cargo test --manifest-path apps/desktop/Cargo.toml`
  - `python3 scripts/check_source_size.py --base origin/develop`
  - `./scripts/docs-check`
  - `NANO_TEST_BASE_REF=origin/develop pytest tests/contract/test_runtime_dependency_contract.py tests/contract/test_test_naming_and_size_contract.py -q`
