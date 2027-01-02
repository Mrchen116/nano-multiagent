# Gate 4 Review Record — `feat-1279-desktop-notification-modes`

- **Change Unit**: `feat-1279-desktop-notification-modes`（Desktop 三档桌面通知弹窗模式、托盘/菜单栏快捷暂停与 macOS 顶部菜单栏未读红点）
- **Branch**: `unit/feat-1279-desktop-notification-modes`
- **受审版本**: `87c3f404a`（`validated_at: 87c3f404a`, `origin/develop` `7ef65066d` ... `87c3f404a`）
- **Reviewer**: 独立 Gate 4 审查子代理（`76e10ba4-de46-4657-9bcd-2614b3bb1c5b`）
- **执行能力组合**: `change-code-review`（`full` + `corrected-delta`）+ `frontend-experience-review` + `product-journey-review`
- **最终结论**: **`Approved`**（`0 CRITICAL`, `0 WARNING`, `0 INFO`）

## 审查结果汇总

| 能力 | 受审提交 | 判断 | 独立结论与关键证据 |
| --- | --- | --- | --- |
| `change-code-review`（含 `corrected-delta`） | `a3d8ba550` | `Pass` | Round 1 发现的 `F-2`（磁盘写入失败回滚回归测试缺失）已在 `a3d8ba550` 补齐并闭环；三档过滤、托盘双向与回滚、macOS 7 处原子红点、`shell_protocol` 契约均闭环；`docs/specs/im/desktop-client.md` 与 `docs/specs/im/spec.md` 增量契约判定 `aligned` |
| `frontend-experience-review` | `a3d8ba550` | `Pass` | Round 1 发现的 `F-1`（未定义 CSS 类名与 `osHint` 间距）已在 `a3d8ba550` 改用 `.settings-muted` / `.settings-error-text` 并补齐间距；独立目视检查 `1280×840` 截图（`01`–`07`）与录制视频确认信息层级、Crewden 用色、保存失败红色错误态、旧壳降级与 Web 隐藏均成立 |
| `product-journey-review` | `a3d8ba550` | `Pass` | 覆盖 `/settings/general` 四场景连续旅程录制与隔离启动 Windows 原生 `crewden-desktop.exe`（冷启、403 鉴权、配置持久化、`--stop` 回收）；物理 Win32 托盘右键 / Action Center Toast 与 macOS 真机硬件限制如实记入下方桌面原生验收表 `缺口` |

## 1. 审查轮次与 Findings 闭环

### Round 1（受审提交 `c1ec2491b` → `Changes Requested`）
- **代码与增量契约**：三档过滤（`all` / `important` 仅放行 `mention` 与 `chat_permission` / `none` 零弹窗）、状态栏/角标/任务栏高亮/点击直达保留、托盘暂停无损恢复先前档位、持久化失败回滚与 `zh`/`en` 本地化同步、macOS 原子 `TrayIcon::set_icon_with_as_template` 覆盖 7 处状态路径、`shell_protocol`（macOS `16→17`、Windows `17→18`）与 `window-bridge` 契约均闭环；`corrected-delta` 对 `docs/specs/im/desktop-client.md` 与 `docs/specs/im/spec.md` 判定 **`aligned`**。
- **Findings**：
  1. `F-1`（`WARNING` / `CONFIRMED`）：`src/IM/frontend/src/features/settings/account/desktop-notification-preferences.tsx` 使用了未定义的 `settings-inline-hint` / `settings-inline-error` 类名，且 `osHint` 在块级容器中 `margin: 0` 紧贴第 3 个单选卡片下边框。
  2. `F-2`（`WARNING` / `CONFIRMED`）：`apps/desktop/src/notifications/preferences.rs` 中的 `tray_pause_preserves_important_tier_persists_to_disk_and_rolls_back_on_write_error` 未注入真实磁盘写入失败并断言回滚与 `ui_bridge` 重推。

### Round 2 闭环复审（补丁范围 `c1ec2491b..a3d8ba550` → **`Approved`**）
- `F-1` **closed**：改用既有 `.settings-muted`（旧壳升级提示配 `var(--im-surface-2)` 圆角容器）、`osHint` 增加 `margin: 10px 0 0`、错误提示改用 `.settings-error-text`（`var(--im-danger)`、`margin: 8px 0 0`）；刷新 `1280×840` 截图（`03-desktop-none.png`、`05-old-shell-upgrade-hint.png`、`07-save-error-state.png`）目视确认排版间距、旧壳提示与红色错误态均清晰准确。
- `F-2` **closed**：注入跨平台磁盘写入失败（以非空目录替代 `host-config.json`），实测验证 `set_notification_popup_mode` 失败不改内存、`toggle_pause_notification_popups` 失败不改内存并重新发射旧档位事件以回滚托盘勾选。

## 2. 自动化与契约验证证据

- `pnpm build`、`pnpm typecheck`、`pnpm run check:client-contracts`：全部通过（exit 0）。
- `cargo test --manifest-path apps/desktop/Cargo.toml --lib`：289 passed, 0 failed, 2 ignored（含新增 `notifications::preferences::tests::*`、`host_server::tests::notification_preferences::*`、`taskbar_badge_tests::*`；F-2 补强后复跑 `notifications::preferences::` 3/3 通过）。
- `src/IM/frontend`：`npx vitest run src/features/settings/account/desktop-notification-preferences.test.tsx src/features/settings/general/display-preferences-card.test.tsx src/features/settings/settings-center.test.tsx` 通过；`npm run build`（`tsc -b && vite build`）通过。
- `pytest tests/contract/test_runtime_dependency_contract.py tests/contract/test_test_naming_and_size_contract.py`：19/19 通过；`test_desktop_packaging.py::test_desktop_shell_protocol_versions` 通过。
- 治理脚本：`scripts/change_unit_ids.py check`、`scripts/check_source_size.py --base origin/develop`（0 阻断）、`scripts/check_platform_parity.py --base-ref origin/develop` 通过。

## 3. 关键旅程录屏交付说明

- **受审提交**：`a3d8ba550`
- **视口与环境**：桌面 WebView 视口 `1280×840`（`zh-CN`），覆盖 4 条关键旅程（三档切换与保存失败错误态、托盘实时同步与切页重进保鲜、旧版桌面壳降级提示、普通 Web 浏览器隐藏）。
- **本机交付目录（不入仓）**：`C:\Users\Administrator\.cache\nano-evidence\journeys\feat-1279-desktop-notification-modes\`（含 `01-desktop-three-tier-modes.webm`、`02-tray-sync-and-route-reentry.webm`、`03-old-shell-upgrade-hint.webm`、`04-web-mode-hidden.webm`、`screenshots/01`–`07` 与 `README.md`）。

## 4. 桌面原生验收表

桌面操作范围：通知、托盘

## 五端对齐留痕

| 场景/端 | 判断 | 测试 | 理由 |
| --- | --- | --- | --- |
| settings/Web | retained | src/IM/frontend/src/features/settings/agents/agent-edit.test.tsx | 桌面通知弹窗模式为 Desktop 专属本机配置，普通 Web 浏览器明确隐藏该卡片，既有助手设置页行为不变 |
| settings/iOS | retained | src/IM/ios/Tests/AgentContractsTests.swift | 桌面通知弹窗模式仅控制 macOS / Windows 桌面端本地弹窗与托盘/菜单栏红点，iOS 通知由系统推送设置独立控制，无需改动 iOS 端 |

| 桌面操作 | 客户端 | 验收 | 受审提交 | 系统输入 | 最终观察 | 证据或原因 |
| --- | --- | --- | --- | --- | --- | --- |
| 通知 | Windows WebView2 | 缺口 | — | — | — | 本机已隔离运行 `crewden-desktop.exe`（`c1ec2491b`）核验冷启、WebView2 宿主就绪、未授权 `PUT` 返回 403、`host-config.json` 冷启保活与 `--stop` 退出；但 `--isolated-root` 依契约（`notifications/dismiss.rs:42`）主动抑制真实 Windows Action Center Toast 以免污染已安装 `work.crewden.desktop`，完整真机系统横幅与点击唤起需交互式安装版 Windows 桌面人工复核 |
| 通知 | macOS WKWebView | 缺口 | — | — | — | 本机为 Windows 开发环境，无 macOS 硬件执行 `NSUserNotification` / `UNUserNotificationCenter` 真机观察；三档过滤逻辑由跨平台 Rust 单测覆盖，macOS 编译与单测由远端 GitHub CI 校验 |
| 托盘 | Windows WebView2 | 缺口 | — | — | — | 本机已隔离启动 `crewden-desktop.exe` 验证宿主与系统托盘初始化无异常退出及配置保活，但当前无头自动化会话无法模拟物理右键点击 Win32 任务栏通知区域菜单勾选「暂停桌面弹窗」；托盘状态机、回滚与本地化同步已由 Rust 单测与 WebView 旅程录屏覆盖，真机右键交互待人工桌面复核 |
| 托盘 | macOS WKWebView | 缺口 | — | — | — | 本机为 Windows 开发环境，无 macOS 硬件目视核验顶部菜单栏 `NSStatusItem` 原子模板图标与未读红点切换及勾选状态；`render_tray_icon_for_platform` 与 `TrayIcon::set_icon_with_as_template` 逻辑已由跨平台单测及 macOS CI 校验 |
