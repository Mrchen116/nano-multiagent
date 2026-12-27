# bugfix-1047-desktop-windows-paths-splash-and-tray: Review

## 范围与版本

- 本次问题与需求位置：[fix.md](fix.md)（`DESK-3`、`DESK-4a`、`DESK-6b`、`DESK-10`、`DESK-11`、`DESK-14b`）
- `executed_base`：`origin/develop`（`773e252c16f0a97f12421c27328f0bc380b24c0d`）
- `validated_at`：`5429321c4cd0a464ef31264a2be64905b9fc8fbd`
- `effective_base` / `effective_through`：`773e252c16f0a97f12421c27328f0bc380b24c0d` / `5429321c4cd0a464ef31264a2be64905b9fc8fbd`（归档提交仅移动 `docs/changes/` 文档并新增本审查记录，产品 Rust 源码与 `validated_at` 完全一致）
- 整体结论：`Approved`

## 审查结果

| 审查项 | 能力、执行者与模式 | 判断 | 证据与说明 |
|---|---|---|---|
| `DESK-3`、`DESK-4a`、`DESK-6b`、`DESK-14b` Windows 逐字路径安全剥离、资源管理器原生定位/外链 `ShellExecuteW` 与防锁重命名 | `change-code-review`（独立 Stage 4 审查 `win-desktop`，R1 `full` @ `5429321c4`） | `pass` | 受审版本 `5429321c4cd0a464ef31264a2be64905b9fc8fbd`：`strip_windows_verbatim_prefix` 按字节前缀安全剥离 `\\?\<Drive>:` 与 `\\?\UNC\`（含中文路径无越界、保留 `\\?\Volume{...}`），且在 `authorize_and_resolve_workspace_read` 的 `canonical_root` 越界校验之后执行；Windows `open_or_reveal_windows_path` 采用短生命周期 STA `SHOpenFolderAndSelectItems` + `ShellExecuteW`，`open_external_url` 改用 `ShellExecuteW`，`cache_seed_asset` 接入 `rename_with_retry`；单测与 `x86_64-pc-windows-gnu` `--locked` 类型检查通过 |
| `DESK-10` & `DESK-11` 首启准备页 `<script>` 注入转义/失败后动态日志拉取与托盘主线程派发/勾选回滚/错误反馈 | `change-code-review`（独立 Stage 4 审查 `win-desktop`，R1 `full` @ `5429321c4`） | `pass` | `escape_inline_script_json` 转义 `<` 与 `U+2028`/`U+2029`，`build_context_payload` 在失败态附带最新 `host_log_tail`/`solo_log_tail`（通过 `valid_context_reply` 契约校验）且轮询保持已展开日志面板；`TauriUiCoordinator::login_autostart_changed` 经 `run_on_main_thread` 派发，`execute_tray_lifecycle_action`、`execute_tray_login_toggle` 与 `set_managed_login` 全分支回滚托盘勾选、弹窗提示错误并刷新上下文；单测全部通过 |
| 五端对齐、架构边界与契约层增量核对（corrected-delta） | `change-code-review`（独立 Stage 4 审查 `win-desktop`，R1 `corrected-delta` @ `5429321c4`） | `no spec delta` | `Cargo.toml`/`Cargo.lock` 未改动，不改变跨端 HTTP/WS 外部契约；`docs_check.py`、`check_platform_parity.py` 与测试契约门禁全部通过 |

## Findings 与关闭

- 无存活 findings（独立 Stage 4 代码审查 R1 `0 CRITICAL / 0 WARNING`）。

## 桌面原生验收

桌面操作范围：外链与协议

| 桌面操作 | 客户端 | 验收 | 受审提交 | 系统输入 | 最终观察 | 证据或原因 |
| --- | --- | --- | --- | --- | --- | --- |
| 外链与协议 | macOS WKWebView | 缺口 | — | — | — | 本次仅将 Windows 分支 `open_external_url` 从冷启动 `powershell.exe` 替换为 Win32 `ShellExecuteW`（macOS `/usr/bin/open` 分支与协议白名单校验未变）；当前自动化批次未启动独立 macOS WKWebView 原生窗口交互会话 |
| 外链与协议 | Windows WebView2 | 缺口 | — | — | — | 当前 macOS 开发宿主无可用 Windows WebView2 交互桌面会话（已通过 `x86_64-pc-windows-gnu` `--locked` 类型检查核验 `ShellExecuteW` 与 `SHOpenFolderAndSelectItems` Win32 调用签名） |

## 流程收口

- 重要目标和关键设计覆盖：`DESK-3`、`DESK-4a`、`DESK-6b`、`DESK-10`、`DESK-11`、`DESK-14b` 全部闭环并由独立测试与 Windows 目标交叉类型检查覆盖。
- 开放问题：无
- 最终 delta 校对：`no spec delta`（修复实现偏离，使其对齐 `docs/specs/im/desktop-client.md` 既有工作区打开、首启准备诊断、托盘自启同步与默认浏览器外链打开契约）。
- 版本变化后保留 / 补验的判断与依据：归档提交仅移动 `docs/changes/bugfix-1047-desktop-windows-paths-splash-and-tray/` 至 `docs/changes/archive/` 并写入本 `review.md`，产品源码与 `validated_at`（`5429321c4`）零差异。
- 关键旅程录屏：不适用（不涉及主窗口前端 React 视觉布局或共享交互变更，桌面外链原生覆盖已在上方《桌面原生验收》表记录）。
- 测试资源回收结果：临时编译缓存 `.worktrees/.cargo-target-desk21` 与交叉检查生成的临时 schema 文件均已清理并核实不存在，未启动常驻后台服务。
- 交付范围与剩余事项：归档至 `docs/changes/archive/bugfix-1047-desktop-windows-paths-splash-and-tray/`，推送 `unit/bugfix-1047-desktop-windows-paths-splash-and-tray` 并创建指向 `develop` 的 PR，保留干净的开发 worktree 供审查与合入。
