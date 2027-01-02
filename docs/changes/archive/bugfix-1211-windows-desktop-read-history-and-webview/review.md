# Code Review: `bugfix-1211-windows-desktop-read-history-and-webview`

- **Reviewed HEAD**: `cedb169b2b63240e83eafd4a74fad25ccb2ec232`
- **Validated At**: `cedb169b2b63240e83eafd4a74fad25ccb2ec232`
- **Base Ref**: `origin/develop` (`f663052a2`)
- **Reviewer**: Independent Code Reviewer (`b08aed29-454d-4f66-8afa-a6317a70c6fc`)
- **Spec Delta**: `no spec delta`

## Review Results

| 维度 | 审查者 | Verdict | 关键结论 |
|---|---|---|---|
| 代码架构、正确性与 8 项修复完整性 | Independent Code Reviewer (`b08aed29-454d-4f66-8afa-a6317a70c6fc`) | Approved | 逐文件核查全部 20 处变更，确认 BUG-W01（63 字符 compact 文件名 + 旧 199 字符透明读写迁移清扫 + Windows `>240` UTF-16 `\\?\` 回退）、BUG-W14（登出/切号/移团队先记录 `pending_cleanup_uuids` 再主线程 `clear_all_browsing_data` + `close`，后后台退避删目录并由下次冷启动兜底）、BUG-W15（Windows `ScaleFactorChanged` 按新 DPI 重算物理像素边界 + 前端 `sendBounds` 去重键含 `devicePixelRatio`）、BUG-W17（`add_child` 失败在注册 `CloseRequested` 前即时关闭空白 `"main"` 窗口 + WebView2 Runtime 缺失错误转译为可操作指引）、BUG-W18（缓存目录锁定删除失败时推迟写入 `WebviewUiCacheMarker`）、BUG-W19（补齐 `NavigationStarting` 与 `SourceChanged` 同步 SPA/hash 地址栏并保持错误页保护）、BUG-W20（共享独立 COM STA 线程 + `PCWSTR::null()` 默认动词调用 `ShellExecuteW`）与 BUG-W29（保留尽力 `:Zone.Identifier` 写入同时以追踪记录/句柄 identity/mtime/size/非重解析点与安全扩展名白名单校验打开、`create_dir_all` + Windows `5/32/33` 发布重试、`ProcessFailed` 仅致命退出触发销毁、`"check_update"` 调度至主线程）全部准确闭环；0 surviving findings。 |
| 跨平台边界与并发安全 | Independent Code Reviewer (`b08aed29-454d-4f66-8afa-a6317a70c6fc`) | Approved | 所有 Windows 专属 API（`fs_path`、`volume`、`shell_execute_windows_sta`、`profile_cleanup`、`resync_visible_bounds_for_scale_factor`、`windows.rs` 与 Windows 单测）均具备严格 `#[cfg]` 门禁，macOS/Linux 编译无未使用导入或死代码风险；无锁顺序反转、无 COM STA/MTA 冲突、无并发竞态；与并行任务（自定义 ACP、移除工作区/停节点逻辑、Docker 迁移导出、Windows 任务栏未读角标）零代码重叠。 |
| 独立验证与仓库门禁 | Independent Code Reviewer (`b08aed29-454d-4f66-8afa-a6317a70c6fc`) | Pass | 独立复跑 Windows 实机 `cargo test --locked`（`read_history` 13、`webview_cache` 1、`sidebar_browser` 11、`sidebar_state` 3、`system_actions` 5、`tray::tests` 5、`local_node::tests`、`host_server::tests::sidebar` 1、`host_server::tests::history` 3，集成测试 `attachment_transfer` 9 + `instance_lock` 1，全部通过，受改文件 0 编译器警告）、前端 Vitest（`sidebar-browser.test.tsx` & `sidebar-shell.test.tsx`，2 文件 14 用例通过）、`scripts/check_source_size.py`（阻断 0 份，既有超限基线文件均净缩减，新增测试文件均 `<= 400` 行）。 |

## 桌面原生验收表

| 桌面操作 | 客户端 | 验收 | 受审提交 | 系统输入 | 最终观察 | 证据或原因 |
| --- | --- | --- | --- | --- | --- | --- |
| 外链与协议 | macOS WKWebView | 不涉及 | — | — | — | 本次 `ShellExecuteW` COM STA 与 `:Zone.Identifier` 改动均严格限定在 `#[cfg(target_os = "windows")]` 路径，macOS `/usr/bin/open` 与 `com.apple.quarantine` 路径零变更 |
| 外链与协议 | Windows WebView2 | 缺口 | — | — | — | 真机打包桌面已验证安装、首启与附件流转；人工在真机桌面点击外部链接/协议与 exFAT/NAS 卷打开需后续桌面交互会话补验 |
| 托盘 | macOS WKWebView | 不涉及 | — | — | — | 托盘 `check_update` 主线程调度与 `add_child` 失败防空白窗清理均面向 Windows WebView2 竞态与初始化错误，macOS 托盘行为无变更 |
| 托盘 | Windows WebView2 | 缺口 | — | — | — | 已完成 Windows 10 125% DPI 真机安装/首启/覆盖升级与单测验证；人工点击系统托盘“检查更新”与缺失 WebView2 Runtime 弹窗需独立交互会话补验 |

## 流程收口

- **归档路径**: `docs/changes/archive/bugfix-1211-windows-desktop-read-history-and-webview/`
- **开放问题**: 无
