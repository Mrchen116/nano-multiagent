# bugfix-1072: Desktop 磁盘 GC、安装器缓存清理、日志轮转、超时防护与 Windows 宿主卫生修复 — 独立审查记录

## 范围与版本

- 审查范围见 [fix.md](fix.md)，涵盖 A1（磁盘 GC）、Q2（`--prepare-seed` 清理待推广缓存）、B5（`handle_static_or_spa` 异步化与 UI bundle 缓存）、B6（日志尾读取、10 MiB `.prev` 轮转与失败页停轮询）、B7（更新轮询退避与去重）、B8（`quit::run` 分级硬超时）、B9（清单 15s 超时、5s `connect_timeout` 与手动重试代次接管）、B10（Windows Toast `clear_stale` 容错）、B15（启动临时文件清理、监管退避去重与 `Launcher.cs` 异步加载）。
- Reviewed HEAD: `e5348e86752df47132982cd4c68152774b0360b7`
- executed_base: `af4beb5c36c0f720f94309d309026e270f3e6091`
- validated_at: `e5348e86752df47132982cd4c68152774b0360b7`
- effective_base: `af4beb5c36c0f720f94309d309026e270f3e6091`
- effective_through: `e5348e86752df47132982cd4c68152774b0360b7`
- 审查者：Independent Code Reviewer（`change-code-review`，只读独立子代理）
- 整体结论：Approved

## 审查结果

| 审查维度 | 能力 | 判断 | 证据与说明 |
|---|---|---|---|
| 代码正确性与并发/锁边界（A1/Q2/B5/B6/B7/B8/B9/B10/B15） | `change-code-review` | `pass` | R2 增量 `e5348e86752df47132982cd4c68152774b0360b7` 关闭全部 R1 发现项（F1–F4 及 Low #1–#3）：启动 GC 串行持有 `updater.task_lock`、运行时 GC 保护在途 `seed-content-*`/`ota-rt-*`、Windows 大小写无关路径匹配、`local-admin` 按命令分级超时（180s Win / 120s macOS / 45s 快查）、`check_generation` 保护 `update-offers/` 磁盘写入、`Cache-Control: no-store` 全路径保留、C# 5 兼容 |
| 实现与 `fix.md` 对齐 | `change-code-review` | `aligned` | 14 个代码文件改动与 `fix.md` 所述 9 项修复及不变量逐项一致 |
| 长期 Spec 校对（corrected-delta） | `change-code-review` | `no spec delta` | 纯桌面宿主稳定性、GC、日志与容错修复，未改动对外协议或长期产品契约；F1 关闭后与 `service-lifecycle.md` 及 `desktop-client.md` 完全一致 |
| 回归测试覆盖 | `change-code-review` | `pass` | `cargo test --manifest-path apps/desktop/Cargo.toml --lib`（140 项相关单测含 11 项新增专项测试全部通过）、`desktop-windows-host.test.mjs` 通过、`test_desktop_packaging.py` 13 项非 `node_modules` 用例通过 |

## Findings 与关闭

- **Round 1（`57454e9ea45537e2feb04a8dc34585ed3a32a35d`）— Changes Requested**：
  - **F1（High，已关闭）**：`quit::run` 统一 45s 超时短于 `apps/node` 网关冷启动预算（Windows 120s / macOS 60s）及 `connect` 流程，可能误杀冷启动或误触发 OTA 启动推广回滚。已在 `e5348e867` 改为 `local_admin_runtime_timeout_for_os` 按命令分级（`Connect | Lifecycle | Config` 为 180s Win / 120s 非 Win，快查 45s）并补充回归测试。
  - **F2（High，已关闭）**：启动 GC 未持有 `updater.task_lock` 可能与 `spawn_updater_daemon` / `stage_hot_bundle` 并发竞争，且运行时 GC 未跳过在途 `runtimes/seed-content-*` / `ota-rt-*`。已在 `e5348e867` 通过 `spawn_startup_artifact_gc` 持锁串行并在 `!clean_stale_temps` 时保留在途 `seed-content-*`/`ota-rt-*`，补充回归测试。
  - **F3（Medium，已关闭）**：被手动重试接管的旧 `check_for_updates` 响应在代次校验前可能误删或覆盖 `update-offers/`。已在 `e5348e867` 于 `send().await` 后及磁盘删写前增加 `is_current_check_generation` 守卫，并扩展测试验证旧响应释放后不篡改状态与哨兵 offer 文件。
  - **F4（Medium，已关闭）**：`record_direct_child_name` 在 Windows 上大小写敏感匹配，盘符/目录大小写不一致时可能遗漏中间 `runtimes/<sha>` junction。已在 `e5348e867` 引入 Windows 大小写与分隔符规范化匹配并补充跨平台单测。
  - **Low #1–#3（已关闭）**：`cache/` 删除统一复用 `remove_dir_all_with_retry`；`spawn_online_node_update_poller` 瞬时异常 `continue` 路径同步退避；`fix.md` 更正 Solo IM 日志路径为 `solo-im/im-server.log`。
- **Round 2（`e5348e86752df47132982cd4c68152774b0360b7`）— Approved**：上述全部 findings 均已关闭，无存活问题。

## 桌面原生验收

桌面操作范围：通知

| 桌面操作 | 客户端 | 验收 | 受审提交 | 系统输入 | 最终观察 | 证据或原因 |
| --- | --- | --- | --- | --- | --- | --- |
| 通知 | macOS WKWebView | 缺口 | — | — | — | 本次 `apps/desktop/src/notifications.rs` 仅修复 Windows 专用 `windows_notify::clear_stale` 遍历历史 Toast 遇 COM/XML 异常提前中止的缺陷，未改动 macOS `macos_notify` 原生通知发送、点击或清理逻辑；当前自动化修复批次未启动独立 macOS WKWebView 交互窗口实测（跨平台遍历容错逻辑已由 `has_stale_toast_entry_continues_past_xml_errors_to_detect_stale_toasts` 单测覆盖） |
| 通知 | Windows WebView2 | 缺口 | — | — | — | 当前开发宿主为 macOS，无法直接运行 Windows WinRT `ToastNotificationManager` 与 Windows WebView2 真机桌面会话验证 `windows_notify::clear_stale` 的真实 COM XML 异常路径；已抽取跨平台 `has_stale_toast_entry` 逻辑并通过单测覆盖，真机实测与 Windows 编译留待 Windows CI / 候选包验收 |

## 流程收口

- 重要目标和关键设计覆盖：A1、Q2、B5、B6、B7、B8、B9、B10、B15 共 9 项桌面宿主卫生与稳定性修复全部完成并通过两轮独立 `change-code-review`（最终 Verdict：`Approved`）。
- 开放问题：无
- 最终 delta 校对：`no spec delta`（`aligned`）。
- 关键旅程录屏：不录（后端/宿主卫生与超时容错修复，由自动化回归测试覆盖，原生通知真机复验记入上表缺口）。
- 测试资源回收结果：隔离 worktree 内未启动持久后台服务，临时测试目录均由 `tempfile::tempdir()` 自动回收；开发 worktree 依规则保留至 PR 合入后清理。
- 交付范围与剩余事项：推送 `unit/bugfix-1072-desktop-gc-logs-timeouts-and-host-hygiene` 并向 `develop` 提 PR，等待远端 macOS/Windows CI（含 Windows Rust 与 `csc.exe` 编译测试）验证与人工合入。
