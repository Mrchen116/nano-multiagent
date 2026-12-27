# bugfix-1047: 修复 Desktop Windows 逐字路径与外链唤起、准备页日志注入及托盘菜单状态同步

## Relations

- Related: `feat-999`, `bugfix-1008-desktop-system-actions`

## 原始报告

> Phase 2 Master Audit Ledger Item 21 (`bugfix` lite):
> - `DESK-3` (#12): Strip Windows `\\?\` verbatim prefixes in `host_server.rs` workspace metadata and use `SHOpenFolderAndSelectItems` / `ShellExecuteW` in `local_node::open_or_reveal_workspace_path`.
> - `DESK-4a` (#12): Strip `\\?\` after `fs::canonicalize` in `local_node::resolve_dev_bundle`.
> - `DESK-6b` (#12): Use `rename_with_retry` in `local_node.rs:892` (`cache_seed_asset`).
> - `DESK-14b` (#12): Replace `powershell.exe` cold-spawn in `local_node::open_external_url` with Win32 `ShellExecuteW`.
> - `DESK-10` (#12): Escape `<` as `\u003c` when embedding `INIT` JSON into `<script>` in `render_seed_preparation_html` + expose post-failure `host_log_tail`/`solo_log_tail` in `/desktop/v1/context` when startup fails.
> - `DESK-11` (#12): Wrap `login_autostart_changed` in `app.run_on_main_thread`, revert tray `CheckMenuItem` checkmark on failure in `tray.rs` & `host_server.rs`, and surface tray node-lifecycle errors + `notify_host_context_updated()`.

## 现象 / 复现

1. **Windows 工作区文件定位/打开与源码模式路径异常（`DESK-3`、`DESK-4a`）**：
   - 在 Windows 上调用 `POST /desktop/v1/workspace/file-meta` 返回的 `resolved_path` 暴露 `\\?\C:\...` 或 `\\?\UNC\server\share\...` Win32 逐字前缀；若含 `\\?\`、空格或英文逗号（如 `C:\work\Q1,Q2\report.md`）的路径进入 `local_node::open_or_reveal_workspace_path`，`Command::new("explorer.exe").arg("/select,...")` 会因参数拼接与逗号切分导致打开错误目录或退回“文档”文件夹，且 `open`（`reveal=false`）误走 `explorer.exe` 而非 `ShellExecuteW`；
   - 在 Windows 开发源码模式下（`resolve_dev_bundle`），`fs::canonicalize` 生成的 `\\?\C:\...` 被写入 `.desktop-active.json`，导致基于 `.NET Framework 4.0` 编译的 `DesktopGatewayHost.exe` 在 `Path.Combine` 处抛出 `System.ArgumentException: Illegal characters in path`。
2. **Windows 首启种子缓存重命名竞争与点击外链冷启动卡顿（`DESK-6b`、`DESK-14b`）**：
   - `local_node::cache_seed_asset`（`local_node.rs:892`）使用裸 `fs::rename(&stage, cached)`，在 Windows Defender 实时扫描新写入归档时易触发 `ERROR_ACCESS_DENIED (5)` / `ERROR_SHARING_VIOLATION (32)` 导致首启准备失败；
   - Windows 上每次点击聊天外链调用 `local_node::open_external_url` 均冷启动 `powershell.exe -Command Start-Process`，带来 0.5–1.5 秒延迟且依赖 `PATH` 中存在 `WindowsPowerShell\v1.0`。
3. **首启准备页 `<script>` 未转义注入与失败后“查看本机日志”显示旧空日志（`DESK-10`）**：
   - `render_seed_preparation_html` 直接将 `init.to_string()` 拼入内联 `<script>`，一旦日志尾部、错误信息或已保存工作区名称含 `</script>`（如上游 HTML 报错页），即引发 JS 语法错误使 600ms 轮询与重试按钮全部瘫痪，永久卡在“正在准备运行环境…”；
   - `hostLogTail` / `soloLogTail` 仅在页面初次加载（T=0 仍在启动中）快照一次，`/desktop/v1/context` 未返回失败后的最新日志尾部，且每 600ms 轮询 `applyState` 还会强制隐藏 `#log-detail`，导致启动失败后点击“查看本机日志”看不到刚发生的错误输出甚至被轮询立即收起。
4. **系统托盘节点启停与开机自启菜单吞错、勾选失步与跨线程改 UI（`DESK-11`）**：
   - 未登录或 `local-admin` 失败时点击托盘“启动/重启/停止本机后台节点”静默无任何反馈，成功时也未调用 `notify_host_context_updated()` 刷新已打开的设置页；
   - 点击托盘“开机登录自启”时原生 `CheckMenuItem` 先自动翻转勾选，若 `desktop_active_path`、`resolve_active_bundle` 或 `set_managed_login` 预检失败，弹窗报错后托盘勾选仍停留在错误状态；
   - `TauriUiCoordinator::login_autostart_changed` 在后台线程直接调用 `item.set_checked` 与 `win.eval`，未通过 `app.run_on_main_thread` 派发。

## 根因

- **原始设计意图与必须保持的不变量**：
  - `feat-999` 与 `bugfix-1008-desktop-system-actions` 设计工作区本地预览/定位、首启无命令行准备页与常驻托盘菜单：工作区文件访问须严格保持 `canonical_path.starts_with(&canonical_root)` 的 `realpath` 越界防护，外链打开须严格限制 `http(s)://` 且不含内嵌凭据，准备页须在无前端构建包就绪前以单 HTML 自包含轮询恢复，托盘自启须与节点归属校验串行一致。
- **缺陷引入原因**：
  1. Windows `std::fs::canonicalize` 默认返回 `\\?\` 扩展长度路径，而多处调用点在完成 `starts_with` 校验后未剥离 `\\?\` 即直接对外序列化或传给不支持逐字前缀/逗号参数的 `explorer.exe`；`local_node::open_external_url` 早期采用 `powershell.exe` 过渡方案，未对齐 `system_actions.rs` 的 Win32 `ShellExecuteW`。
  2. `local_node.rs:892` 早于 `file_io::rename_with_retry` 统一治理，遗漏了重试替换。
  3. `render_seed_preparation_html` 未复用 `inject_desktop_boot_script`（`host_server.rs:5696`）的 `<` 转义逻辑，且 `build_context_payload` 缺少失败态日志尾部字段。
  4. `muda::CheckMenuItem` 在触发 `on_menu_event` 前已在系统层切换视觉勾选，而 `spawn_tray_login_toggle` 与 `set_managed_login` 的多个提早返回分支漏调 `login_autostart_changed` 回滚，且 `login_autostart_changed` 本身漏包 `run_on_main_thread`。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| G1：桌面宿主修复审查 | 1. Windows `\\?\` 剥离是否正确处理盘符与 `\\?\UNC\` 且不削弱 `canonical_root` 越界校验？<br>2. Windows `open_or_reveal_workspace_path`（`SHOpenFolderAndSelectItems` STA + `ShellExecuteW`）与 `open_external_url`（`ShellExecuteW`）在 `windows` 0.61 特性下能否零警告通过 `x86_64-pc-windows-gnu` 类型检查？<br>3. 准备页 `<script>` JSON 转义与失败态 `host_log_tail`/`solo_log_tail` 动态刷新及 `#log-detail` 展开保持是否闭环？<br>4. 托盘节点操作报错提示、`notify_host_context_updated`、自启勾选失败回滚与 `run_on_main_thread` 派发是否完整，且 `review.md` 已记录 `外链与协议` 双端《桌面原生验收表》？ | `change-code-review`（Stage 4 独立审查） | `cargo test --manifest-path apps/desktop/Cargo.toml`、`cargo check --manifest-path apps/desktop/Cargo.toml --target x86_64-pc-windows-gnu --tests`、`check_desktop_acceptance.py`、`check_platform_parity.py`、`./scripts/docs-check` |

**关键旅程录屏**: 不录：本次修复 Windows 系统路径/Shell 调用、准备页脚本转义与日志拉取及原生托盘菜单回调，不涉及主窗口前端 React 视觉布局变更，桌面外链原生覆盖按《桌面原生验收表》记录。

## 修复

1. **Windows 逐字前缀规范化与原生工作区定位/打开（`DESK-3`、`DESK-4a`）**：
   - 在 [`apps/desktop/src/local_node.rs`](../../../../apps/desktop/src/local_node.rs) 新增按字节前缀安全匹配的 `strip_windows_verbatim_prefix` 与 `normalize_windows_verbatim_path`（避免紧接 `\\?\` 的非 ASCII UTF-8 字符触发切片边界 panic），将 `\\?\C:\...` 规范化为 `C:\...`、`\\?\UNC\server\share\...`（大小写无关且含非空主机路径）规范化为 `\\server\share\...`，保留 `\\?\Volume{...}` 与普通 POSIX/Windows 路径不变；
   - 在 `local_node::resolve_active_bundle` 对源码开发目录 `fs::canonicalize` 结果调用 `normalize_windows_verbatim_path`，杜绝 `\\?\C:\...` 写入 `.desktop-active.json` 导致 `.NET Framework 4.0` `DesktopGatewayHost.exe` 抛出非法路径字符异常；
   - 在 [`apps/desktop/src/host_server.rs`](../../../../apps/desktop/src/host_server.rs) 的 `authorize_and_resolve_workspace_read`（保持原始 `canonical_path.starts_with(&canonical_root)` 越界拦截之后）、`handle_workspace_file_meta`、`handle_workspace_open`（同时规范化 `resolved_path` 与可选 `workspace_root`）及 `handle_solo_docker_export_reveal` 统一剥离 `\\?\` 逐字前缀；
   - 在 Windows 下重构 `local_node::open_or_reveal_workspace_path`：`reveal=false`（打开）直接调用 Win32 `ShellExecuteW(..., "open", ...)` 并校验句柄返回值 `> 32`；`reveal=true`（在资源管理器中显示）在短生命周期 STA 线程内初始化 COM（`CoInitializeEx` 失败时直接回退）并调用 `ILCreateFromPathW` + `SHOpenFolderAndSelectItems`（原生支持空格、英文逗号与 UNC 路径，不经 `explorer.exe` 命令行逗号切分），仅在根盘符等无父级项场景回退至 `GetWindowsDirectoryW()\explorer.exe /select,"<path>"`。
2. **首启种子缓存防锁重命名与 Windows 外链直接唤起（`DESK-6b`、`DESK-14b`）**：
   - 将 `local_node::cache_seed_asset`（`local_node.rs:892`）的裸 `fs::rename` 替换为 `crate::file_io::rename_with_retry`，消除 Windows Defender/索引服务瞬时文件锁导致的首启种子缓存失败；
   - 在 Windows 下将 `local_node::open_external_url` 从冷启动 `powershell.exe -Command Start-Process` 替换为直接调用 Win32 `ShellExecuteW(..., "open", ...)`，消除 0.5–1.5 秒 PowerShell/.NET 冷启动延迟及对 `PATH` 的依赖。
3. **准备页内联脚本安全转义与失败后动态日志拉取（`DESK-10`）**：
   - 在 `host_server.rs` 新增 `escape_inline_script_json`，对 `render_seed_preparation_html` 内联 `<script>` 中的 `INIT` JSON 转义 `<`（`\u003c`）以及 `U+2028`/`U+2029`，彻底阻断日志尾部或工作区名称含 `</script>` 时截断脚本导致轮询瘫痪；
   - 在 `build_context_payload`（`/desktop/v1/context`）中仅当 `seed_error.is_some()` 或 Solo 启动处于 `"failed"` 时附带最新 4 KB `host_log_tail` 与 `solo_log_tail`；准备页前端维护 `latestState`，在失败态下点击“查看本机日志”实时展示失败后的最新日志尾部，并在 600ms 轮询期间保持已展开的 `#log-detail` 不被强制收起且自动同步最新内容。
4. **系统托盘主线程 UI 派发、勾选回滚与节点操作错误反馈（`DESK-11`）**：
   - 在 [`apps/desktop/src/tray.rs`](../../../../apps/desktop/src/tray.rs) 将 `TauriUiCoordinator::login_autostart_changed` 的 `item.set_checked` 与 `win.eval` 统一封装进 `app.run_on_main_thread`；
   - 提炼可单测的 `execute_tray_lifecycle_action` 与 `execute_tray_login_toggle`：未登录、切换自启失败或 `local-admin` 失败时记录宿主日志并通过 `show_error_dialog` 明确提示用户，生命周期操作完成后调用 `notify_host_context_updated()` 刷新设置页状态；在 `execute_tray_login_toggle` 与 `host_server::set_managed_login` 的所有提前报错/预检不通过分支统一调用 `login_autostart_changed(get_desktop_login_autostart(paths))` 将托盘 `CheckMenuItem` 勾选状态回滚至真实系统自启状态。

## 验证

- `cargo test --locked --lib --manifest-path apps/desktop/Cargo.toml`：覆盖新增单测 `strips_windows_verbatim_drive_and_unc_prefixes_while_preserving_standard_paths`、`seed_preparation_splash_escapes_script_breakouts_and_exposes_post_failure_logs`、`tray_lifecycle_and_login_toggle_surface_errors_revert_checkmark_and_notify_context` 及桌面宿主全量库单测。
- `cargo check --locked --manifest-path apps/desktop/Cargo.toml --target x86_64-pc-windows-gnu`：完整交叉类型检查 `#[cfg(target_os = "windows")]` 下的 `ShellExecuteW`、`SHOpenFolderAndSelectItems` 与 `GetWindowsDirectoryW` 调用。
- `./scripts/docs-check`、`python3 scripts/check_platform_parity.py --base-ref origin/develop --head-ref unit/bugfix-1047-desktop-windows-paths-splash-and-tray`、`python3 scripts/check_desktop_acceptance.py --base-ref origin/develop --head-sha HEAD`：文档、五端对齐与《桌面原生验收表》（`外链与协议`）门禁检查通过。
