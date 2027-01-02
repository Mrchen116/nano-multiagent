# bugfix-1215: 修复 Windows 安装器覆盖升级在 RedirectionGuard 下触发 `--prepare-seed` FATAL 退出与静默无重启问题

## Relations

- Related: bugfix-1125-windows-update-recovery, bugfix-1193-desktop-lifecycle-seed-and-solo-reliability, feat-835-private-desktop-release

## 原始报告

用户在 Windows 上从 0.4.9 客户端通过应用内「重启并更新」升级至 0.5.0（基线 `58207f50b`）时必现失败：

> 现象：0.4.9 客户端点应用内下载 0.5.0 更新 →「重启并更新」→ 应用退出后不再启动（无窗口、进程不在）。宿主日志只有一条 `[FATAL] Staged version bundle is missing ui/frontend/index.html or runtime`，必须手动重新运行旧版可执行文件才能恢复。
> 同一 FATAL 在宿主日志中自 12-24 起反复出现至少 8 次（12-24 / 12-25 / 12-26 / 12-28）。
> 隔离命令行手动执行 `crewden-desktop.exe --prepare-seed --seed-archives-dir <seed>` 2 次均成功。

用户拍板（产品方案选择）：
- 选择 **方案 B**：保留 Inno Setup 6.7 默认的 `RedirectionGuard=yes` 安全基线，将 `--prepare-seed` 从 `CrewdenDesktop.iss` 的 `PrepareToInstall` 移除；Setup 仅负责停止旧宿主与覆盖安装文件，由随后拉起的新版 `CrewdenDesktop.exe` 在普通用户进程内完成运行环境解压、校验与指针切换（与 macOS 升级流保持一致）。
- 同步补齐 `publish_version` 缺失路径与底层 `io::Error` 日志诊断，以及 Windows PowerShell 升级助手在 Setup 停止旧宿主后失败退出的兜底恢复逻辑。

## 现象 / 复现

1. **真实升级链路**：0.4.9 宿主通过 `start_windows_upgrade` 以 `/VERYSILENT /SUPPRESSMSGBOXES /NORESTART /NORESTARTAPPLICATIONS` 启动 0.5.0 `Crewden-Desktop-Setup-x64.exe`。Inno Setup `PrepareToInstall` 先调 `DesktopGatewayHost.exe prepare-overwrite` 停止旧宿主，再调 `{tmp}\CrewdenDesktop.exe --prepare-seed --seed-archives-dir "{tmp}"`。
2. **本机 Windows 10 22H2 (19045.6466) 实测复现**：
   - 使用标准非管理员令牌（`runas /trustlevel:0x20000`）创建 `rt_sha -> backing` 与 `stage\runtime -> rt_sha` 两个 NTFS junction。
   - 未开 RedirectionGuard：`GetFileAttributesExW` / `CreateFileW` / `File.Exists` 对 `stage\runtime\node.exe` 全为 `True`（`err=0`）。
   - 开启 `SetProcessMitigationPolicy(ProcessRedirectionTrustPolicy=16, EnforceRedirectionTrust=1)` 后：无论单层 `rt_sha\node.exe` 还是双层 `stage\runtime\node.exe` 全部失败，精确返回 **Win32 error 448 (`ERROR_UNTRUSTED_MOUNT_POINT`)**，`File.Exists=False`。
3. **静默消失原因**：`--prepare-seed` 为 `is_unattended() == true` 不弹致命错误窗，Inno Setup 在 `/VERYSILENT /SUPPRESSMSGBOXES` 下中止退出；PowerShell 升级助手只在 `$setup.ExitCode -eq 0` 时重开客户端，而旧宿主已被前一步停掉，导致应用无窗口无进程且无任何提示。

## 根因

1. **Inno Setup 6.7.1 默认启用 RedirectionGuard 并由子进程继承**：`CrewdenDesktop.iss` 使用 `PrivilegesRequired=lowest`，普通用户（UAC Medium IL）创建的 `runtimes/<sha>` 与 `version_stage/runtime` 均被 NTFS 标记为非管理员 junction。Setup 子进程 `{tmp}\CrewdenDesktop.exe --prepare-seed` 及其子进程 `node.exe` 继承了 `EnforceRedirectionTrust=1`，任何穿越这些 junction 的文件元数据/打开调用均被内核以 `ERROR_UNTRUSTED_MOUNT_POINT`（448）拦截。
2. **回归触发点（2026-12-23 `78e42eed0` 与 2026-12-27 `df83f2451`）**：
   - `apps/desktop/src/local_node/publication.rs:123` 新增 `stage.join(node_rel_path()).is_file()`，穿越 `stage/runtime` junction 时触发 error 448，且 `Path::is_file()` 静默吞错返回 `false`，抛出 `Staged version bundle is missing ui/frontend/index.html or runtime`（恰好吻合日志自 12-24 开始爆发）。
   - 即使绕过该处，同一路径下还有 3 处同样穿越非管理员 junction 的检查：`seed.rs:358` 的 `layout.mjs verify`、`seed.rs:367` 的 `verify_ready_ui_version_root`、`archive.rs:21` 的 `is_runtime_slot_healthy`。
3. **为何 CI 与手动隔离复现未命中**：命令行手动跑 `--prepare-seed` 与 `cargo test` 不是 Inno Setup 子进程（无 RedirectionGuard）；GitHub-hosted Windows runner 以管理员（High IL）身份运行，其创建的 junction 被 NTFS 视为受信任。

原始设计意图与修复必须保住的不变量：
- 保留 Inno Setup 默认 `RedirectionGuard=yes`，不弱化安装器安全缓解策略。
- 保留 `PrepareToInstall` 中 `DesktopGatewayHost.exe prepare-overwrite`：存在活跃更新 worker 时仍拒绝覆盖安装，旧宿主保持运行并向用户展示可重试错误。
- 新版 `CrewdenDesktop.exe` 启动时由既有 `host_server.rs` → `sync_seed_desktop_defaults` / `reconcile_ready_seed_bundle` / `spawn_seed_unpack_worker` 在正常用户进程内完成新 seed 解包、校验、`desktop-active.json` 与 `desktop-ui-active.json` 指针推进及陈旧待更新状态清理，既有登录会话、节点身份与工作区数据完整保留。
- 保留 `--prepare-seed` CLI 子命令与 `prepare_installer_seed` 能力（供非 RedirectionGuard 场景与既有测试使用）。
- Windows 应用内升级取消或旧宿主仍在运行时失败，不重复拉起新客户端（维持 `windows_upgrade_reopens_desktop_only_after_successful_setup` 契约，且由仍存活的旧宿主记录 `Installer launch failed` 日志并展示重试）；仅当 Setup 非零退出且发起升级的旧宿主进程已结束、原可执行文件仍存在时，兜底重开已回滚的原客户端，避免应用静默消失。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| M1-fix | 1) `CrewdenDesktop.iss` 移除 `--prepare-seed` 后是否保留 `RedirectionGuard` 默认值与 `prepare-overwrite` 保护且无残留未使用资源；2) `publication.rs` 错误日志是否准确区分缺失路径与底层 `io::Error`；3) `installer.rs` 升级助手在旧宿主存活失败与旧宿主已退出失败两种分支是否均符合契约且无竞争/泄露；4) `installer-lifecycle.ps1` 与单测是否同步覆盖 | change-code-review | `cargo test --manifest-path apps/desktop/Cargo.toml --lib local_node`、`pytest tests/unit/test_desktop_packaging.py`、`scripts/docs_check.py`、`scripts/check_platform_parity.py`、`scripts/check_change_unit_archived.py` |

**关键旅程录屏**: 不录：本次为 Windows 安装器 `PrepareToInstall` 阶段移除 RedirectionGuard 冲突步骤、宿主发布校验报错增强与升级助手失败恢复修复，无前端界面或交互流程新增；新版启动准备页复用既有实现。

Platform-Parity-Exempt: 本次修复仅涉及 Windows 安装器（`packaging/desktop/windows/`）及桌面宿主本地发布校验日志与 Windows 升级助手（`apps/desktop/src/local_node/`），macOS 升级原本即不在安装器内执行 `--prepare-seed` 而是由新版启动时解包，Web、iOS 与 Node 无受影响行为或契约变化。

## 修复

- **移除 Inno Setup `PrepareToInstall` 中的 `--prepare-seed`（方案 B）**：
  - `packaging/desktop/windows/CrewdenDesktop.iss`：移除 `PrepareToInstall` 中提取压缩包到 `{tmp}` 并调用 `{tmp}\CrewdenDesktop.exe --prepare-seed` 的步骤以及已废弃的 `en.PrepareFailed`/`zh.PrepareFailed` 自定义文案；完整保留 Inno Setup 6.7 默认 `RedirectionGuard=yes` 与 `DesktopGatewayHost.exe prepare-overwrite`（存在活跃更新 worker 时仍拒绝覆盖）。升级后由外侧正常用户进程拉起的新版 `CrewdenDesktop.exe` 在无 RedirectionGuard 的上下文内完成 seed 解压、校验与指针切换（与 macOS 一致）。
- **增强发布校验错误诊断**：
  - `apps/desktop/src/local_node/publication.rs`：新增 `ensure_staged_bundle_file`，改用 `fs::metadata` 分别校验 `stage/runtime/node.exe`（Unix 为 `runtime/bin/node`）与 `stage/ui/frontend/index.html`，失败时明确打印缺失路径与底层 `io::Error`（含 Windows `os error 448` 等），区分“不存在/访问被拦截”与“非普通文件”，不再由 `Path::is_file()` 静默吞错。
- **加固 Windows 升级助手失败恢复与进程句柄防护**：
  - `apps/desktop/src/local_node/installer.rs`：新增 `start_windows_upgrade_with_parent_pid`（默认传入当前宿主 PID）。PowerShell 升级助手在启动 Setup 前通过 `GetProcessById` + 读取 `$parent.Handle` 显式固定旧宿主内核句柄防止 PID 复用；当 `$setup.ExitCode -ne 0` 且发起升级的旧宿主仍在运行时维持不重开（由旧宿主展示重试）；仅当旧宿主已退出且回滚后的原可执行文件仍存在时兜底重开原客户端并保留原非零退出码，`finally` 中释放 `$setup` 与 `$parent` 句柄。
- **同步回归测试与 Windows 生命周期烟测**：
  - `packaging/desktop/windows/installer-lifecycle.ps1`：调整覆盖升级烟测与方案 B 对齐——先完成官方包覆盖安装与策略文件替换，再通过 `$cacheBlock` 阻塞新版 `--headless-host` 启动解包，经 `/desktop/internal/status`（`x-crewden-reload-token`）验证 `seed_error` 报错且原 `.desktop-active.json` 不被覆写，移除阻塞后经 `/desktop/v1/seed/retry` 重试恢复至 `ready: true`、指针切换与官方网关上线。
  - `apps/desktop/src/local_node/installer_tests.rs`（从 `apps/desktop/src/local_node/tests.rs` 拆出独立安装与发布测试模块，满足单文件 800 行上限）：包含既有 `windows_upgrade_reopens_desktop_only_after_successful_setup` 及新增 `publish_version_reports_exact_missing_file_and_os_error`、`windows_upgrade_recovers_rolled_back_desktop_only_when_parent_host_already_exited`（覆盖父进程存活、父进程启动后被 Setup 停止并退出、父进程已提前退出三类分支）。
  - `tests/unit/test_desktop_packaging.py`：新增断言确保 `CrewdenDesktop.iss` 不再包含 `--prepare-seed`、`PrepareFailed` 或 `RedirectionGuard=no`。

## 验证

- `cargo test --manifest-path apps/desktop/Cargo.toml --lib local_node`（含 `NODE_PATH` 指向 workspace `apps/node/node_modules`）：**20 passed, 0 failed**（含新增 `publish_version_reports_exact_missing_file_and_os_error`、`windows_upgrade_recovers_rolled_back_desktop_only_when_parent_host_already_exited` 及既有 `windows_upgrade_reopens_desktop_only_after_successful_setup`、`installer_preparation_uses_packaged_layout_tools_when_reusing_a_runtime`、`seed_retry_repairs_cached_archives_from_bundle`、`seed_withholds_ready_when_layout_verify_fails_and_recovers_damaged_ready_slot`）。
- `cargo test --manifest-path apps/desktop/Cargo.toml --lib updater`：**17 passed, 0 failed**（1 ignored：需已构建 IM 监听）。
- `python -m pytest -q tests/unit/test_desktop_packaging.py -k "inno_setup or windows_desktop_offers"`：**3 passed**。
- Inno Setup 6.7.3 `ISCC.exe /O- /DMyAppVersion=0.5.0 CrewdenDesktop.iss`：**Successful compile (0.047 sec)**，0 警告/错误。
- PowerShell AST 解析 `packaging/desktop/windows/installer-lifecycle.ps1`：**0 parse errors**。
- 本机 Windows 10 Pro 22H2 (19045.6466) 复现实验：`runas /trustlevel:0x20000` 创建非管理员单层/双层 junction，未开 RedirectionGuard 全部 `True`；启用 `SetProcessMitigationPolicy(ProcessRedirectionTrustPolicy=16, EnforceRedirectionTrust=1)` 后全部失败并返回精确 Win32 error `448` (`ERROR_UNTRUSTED_MOUNT_POINT`)。
- `python scripts/check_platform_parity.py --base-ref origin/develop --head-ref HEAD` 与 `python scripts/check_change_unit_archived.py`：均通过。
