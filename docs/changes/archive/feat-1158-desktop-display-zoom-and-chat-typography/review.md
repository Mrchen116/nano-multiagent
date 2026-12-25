# feat-1158-desktop-display-zoom-and-chat-typography: Review

## 范围与版本

- 本次问题与需求/设计位置：[spec.md](spec.md)、[design.md](design.md)、[design-review.md](design-review.md)
- 实际 `executed_base` / `validated_at`：`7a24312f57da4230abac94f504084816e5aaa3ae` / `7e368cd5bd04c871f066ac5a90364cf2d5121437`（G2 独立实测提交为 `5adefe38bf298cb9383d78a193345ce6e5d77f92`，G1 Round 2 闭环复审覆盖 `5adefe38b..7e368cd5b`）
- 最终 `effective_base` / `effective_through` 与保留依据：`origin/develop` (`4c922bb25746109334aa60215e349639976704a6`) / `a4628f9026174ebb2112861be44900fd8ce702cc`（无冲突 rebase；上游增量仅含 PR #936 `feat-1135` 智能体设置保存与 `bugfix-1159` 文档，与本单账号设置「界面与显示」、聊天默认排版及桌面缩放零语义冲突；G1 补丁 `5adefe38b..7e368cd5b` 仅涉及写盘失败回滚、纯只读 getter 去副作用、`startsWith("darwin")` 及单测补充，不改变 G2 已实测视觉与交互行为，故 G2 `Approved` 结论保留有效）
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| G1：桌面缩放契约、宿主持久化、语言同步、坐标换算与前端接线正确性；delta-spec 与实现校对 | `change-code-review` + `corrected-delta`（独立审查者 `f91958aa`，Round 1 `full` @ `5adefe38b` → Round 2 `closure` @ `7e368cd5b`） | `pass` | `check:client-contracts`、`inventory:contracts`、`check_source_size.py`（阻断 0 份）、`docs_check.py`、`pytest tests/contract/test_runtime_dependency_contract.py`（16 passed）、`cargo test --lib`（174+ passed，含 `display_zoom` 4 项与 `stream_locale_fallback_respects_explicit_display_locale`）、Vitest（`desktop-display-zoom.test.tsx`、`display-preferences-card.test.tsx`、`sidebar-browser.test.tsx`、`account-page.test.tsx` 等全绿）；2 份 delta-spec 均判 `aligned`；3 项 findings 全部 `closed`。限制：本机为 macOS，Windows WebView2 仅代码与单测覆盖。 |
| G2：聊天默认排版、账号设置「界面与显示」卡片视觉协调与自明性 | `frontend-experience-review`（独立审查者 `31c477f0`，实施模式 @ `5adefe38b`，`retained` 至 `a4628f902`） | `pass` | 独立审阅 Web/macOS 全部 10 张截图与 78.7s 原生录屏并直连隔离 Web（`http://127.0.0.1:52591`）核对 DOM 计算样式：主/话题头像与连发 spacer 均为 `32px`、发送者姓名 `13px`、正文 `14px`、`--im-font-sans` 含微软雅黑、未改 `#f6f6f6` 底色与 `-5px` 连发间距；Web 卡片仅显示语言；Desktop 单行 34px 缩放控件齐整无折行，125% 空输入框无多余滚动条。 |
| G2：桌面原生缩放、顶栏 View 菜单同步、重启保留与右侧内置浏览器焦点/几何隔离真实旅程 | `product-journey-review`（独立审查者 `31c477f0`，实施模式 @ `5adefe38b`，`retained` 至 `a4628f902`） | `pass` | 独立驱动隔离 macOS `crewden-desktop`（PID `32447`，`--isolated-root /tmp/crewden-feat1158-iso`）：核验 `AXMenuBar` 无重复 View 菜单且保留 `Toggle Full Screen`；菜单与前景 `⌘= / ⌘- / ⌘0` 步进 `80%–150%` 并在边界禁用菜单项、同步落盘 `host-config.json`；中英切换实时刷新顶栏 `显示 ↔ View`；冷重启恢复 `125%` 与中文菜单；右侧内置浏览器聚焦 `⌘= / ⌘-` 仅缩放到 `110%/125%` 不影响主窗口，`100%/125%/140%` 下 6px 蓝框四边严丝合缝贴合。 |

## 多端对齐保留声明

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| account/iOS | retained | src/IM/ios/UITests/LocalFirstLaunchUITests.swift | 本单非目标明确不改动 iOS 客户端（iOS 跟随系统动态字号与系统语言，无独立主窗口界面缩放与桌面端「界面与显示」卡片需求）。 |

## 桌面原生验收表

桌面操作范围：快捷键、全屏、通知

| 桌面操作 | 客户端 | 验收 | 受审提交 | 系统输入 | 最终观察 | 证据或原因 |
|---|---|---|---|---|---|---|
| 快捷键 | macOS WKWebView | 实测 | `a4628f902` | 隔离 `crewden-desktop`（`5adefe38b` PID 32447 全流程 + `a4628f902` PID 52059 复核，1280×840）主界面前景 `⌘=` / `⌘-` / `⌘0`、macOS 顶栏唯一「显示 / View」菜单项（含中英切换与边界禁用态），以及右侧内置浏览器网页聚焦时 `⌘=` / `⌘-` | 主窗口按 80%–150% 离散档位等比缩放/复位并落盘 `host-config.json`（`a4628f902` 复测 `100 → 110 → 100`），冷重启后保留 `125%` 与中文顶栏菜单；右侧内置浏览器与主窗口快捷键焦点完全隔离，100%/125%/140% 下 6px 蓝框四边零错位贴合 | `/Users/czj/.cache/nano-evidence/journeys/feat-1158-desktop-display-zoom-and-chat-typography/01-desktop-zoom-and-typography.mp4`、截图 `04~10-*.png`，以及独立审查者 `31c477f0` 现场与 `a4628f902` 候选包实测复核 |
| 快捷键 | Windows WebView2 | 缺口 | — | — | — | 本机为 macOS，无可用 Windows 交互真机环境，未执行 Windows WebView2 真机交互实测（Windows `Ctrl + / - / 0`、小键盘键码与 `sidebar_browser/windows.rs` 路径已通过源码审查及 Rust/Vitest 单测覆盖） |
| 全屏 | macOS WKWebView | 实测 | `a4628f902` | 隔离 `crewden-desktop`（`5adefe38b` PID 32447 及 `a4628f902` PID 52059）打开顶栏「显示 / View」子菜单并检查原生菜单树 | 原地扩展既有 `View` / `显示` 子菜单后未产生重复子菜单，系统原生 `Toggle Full Screen` / `Enter Full Screen` 菜单项完整保留在缩放项与分隔线下方 | `/Users/czj/.cache/nano-evidence/journeys/feat-1158-desktop-display-zoom-and-chat-typography/01-desktop-zoom-and-typography.mp4` 及 `cua-driver` 对 `a4628f902` 顶栏菜单树实测输出 |
| 全屏 | Windows WebView2 | 不涉及 | — | — | — | Windows 桌面端不设传统顶栏菜单条，本次未改动 Windows 窗口全屏能力 |
| 通知 | macOS WKWebView | 不涉及 | — | — | — | `apps/desktop/src/notifications.rs` 仅新增 `apply_stream_locale_if_unset` 保护本机显式 `display_locale` 不被流重连覆写，未改动系统通知触发、分类、权限或点击跳转逻辑 |
| 通知 | Windows WebView2 | 不涉及 | — | — | — | 同上，`apps/desktop/src/notifications.rs` 仅保护本机显式 `display_locale`，未改动 Windows 系统通知行为 |

## Findings 与关闭

- **G1-F1**（`apps/desktop/src/display_zoom.rs:122-133`，`medium`，`CONFIRMED`）：`update_display_preferences` 在 `write_private_json` 成功前直接修改内存 `host_config`，磁盘写失败会导致内存与磁盘/WebView 分裂。
  - **Resolution**：提交 `7e368cd5b` 改为克隆 `next_cfg`、写盘成功后再提交 `*cfg = next_cfg`，并新增 `persist_failure_leaves_in_memory_config_and_ui_bridge_unchanged` 单测。
  - **独立关闭**：G1 Round 2（`f91958aa` @ `7e368cd5b`）复核 diff 并实跑通过，状态 **`closed`**。
- **G1-F2**（`sidebar-browser.test.tsx` & `apps/desktop/src/notifications.rs`，`medium`，`CONFIRMED`）：缺失 `SidebarBrowserView` 缩放 bounds 换算/`rAF` 重同步 Vitest 单测及 `notifications.rs` `display_locale` 优先级 Rust 单测。
  - **Resolution**：提交 `7e368cd5b` 抽出 `apply_stream_locale_if_unset` 并补充 `stream_locale_fallback_respects_explicit_display_locale`（Rust）与 `scales viewport CSS pixels by Desktop display zoom factor and re-syncs bounds in rAF on zoom events`（Vitest）。
  - **独立关闭**：G1 Round 2（`f91958aa` @ `7e368cd5b`）实跑通过，状态 **`closed`**。
- **G1-F3**（`src/IM/frontend/src/desktop/desktop-display-zoom.ts:67-73`，`low`，`PLAUSIBLE`，可选）：只读 getter 顺带覆写 `cachedZoomPercent`。
  - **Resolution**：提交 `7e368cd5b` 改为纯只读返回，并顺带采纳 G2 建议将 `display-preferences-card.tsx` 平台判断改为 `platform?.startsWith("darwin")`。
  - **独立关闭**：G1 Round 2（`f91958aa` @ `7e368cd5b`）确认，状态 **`closed`**。
- **存活 Findings**：无（0 项）。

## 流程收口

- 重要目标和关键设计覆盖：聊天默认排版微调（32px 头像与连发 spacer、13px 发送者姓名含群聊可点击人名与侧边话题、14px 正文、Windows 微软雅黑字体栈、保留 `#f6f6f6` 气泡底色与 `-5px` 连发间距）、账号设置「界面与显示」卡片（Web 仅语言，Desktop 语言 + 单行 7 档缩放控件）、Desktop 80%–150% 本机持久化主窗口缩放（首帧 `desktopBootPayload` 水合、全路由快捷键含小键盘、macOS 原地扩展唯一 `View/显示` 子菜单并随语言实时刷新、热更新与重启保留、与右侧内置浏览器焦点与几何坐标换算隔离）均已完整实现并独立验证。
- 开放问题 / pending / inconclusive：无。
- 最终 delta 校对（适用时）：`specs/im/desktop-client.md` 与 `specs/im/web-chat-ux.md` 均经 G1 独立审查判 `aligned`，已归并至 `docs/specs/im/{desktop-client,web-chat-ux}.md` 并同步更新 `docs/specs/im/spec.md` 计数（`Desktop Client`: `27 → 28`、`Web Chat UX`: `67 → 68`）。
- 版本变化后保留 / 补验的判断与依据：`5adefe38b → 7e368cd5b` 仅含写盘失败回滚、纯只读 getter、`startsWith("darwin")` 与单测，G1 完成闭环复审，G2 实测结果保持有效；无冲突 rebase 至 `origin/develop`（`4c922bb25`）后仅含无关上游提交，在最终归档提交上全量复跑契约、类型、Rust、Vitest、多端对齐、桌面验收、源码规模与文档检查。
- 关键旅程录屏（适用时）：已交付 `/Users/czj/.cache/nano-evidence/journeys/feat-1158-desktop-display-zoom-and-chat-typography/01-desktop-zoom-and-typography.mp4`（`78.7s`，`1470×956`，基于 `5adefe38b`，与说明 `README.md` 及 `01~10-*.png` 一并留存本地缓存，不入库、不写入 PR）。
- 测试资源回收结果 / 例外保留项、owner 与回收触发（适用时）：隔离 `crewden-desktop` 进程、本地探测页 `127.0.0.1:52599`、隔离目录 `/tmp/crewden-feat1158-iso` 及 worktree 隔离 E2E 栈（`./scripts/e2e-down.sh`）均已彻底回收并核实无残留监听端口与进程；开发 worktree 按规则保留至 PR 合入后由合入者清理。
- 交付范围与剩余事项：推送 `unit/feat-1158-desktop-display-zoom-and-chat-typography` 并创建目标为 `develop` 的 PR，等待 CI 与用户授权后合入；不自动 merge。
