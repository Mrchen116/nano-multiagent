# Gate 4 审查与验收记录 — `feat-1154-chat-image-window`

- **Change Unit**: `feat-1154-chat-image-window`（聊天图片独立查看、连续切图与手势缩放）
- **基线提交 (`effective_base`)**: `origin/develop` (`7a24312f57da4230abac94f504084816e5aaa3ae`)
- **受审版本 (`Reviewed HEAD` / `effective_through`)**: `ecc1ae485f6195b4245449f6ac47e0f43894fc64`
- **独立审查者**: 未参与本轮实现的独立 Gate 4 综合审查者（`change-code-review` + `frontend-experience-review` + `product-journey-review`）
- **最终裁决**: **`Approved`**（Round 2 复审通过，0 个未关闭阻塞项 / 0 个未关闭警告项）
- **`corrected-delta` 校对结论**: **`aligned`**（已将 `specs/im/web-chat-ux.md` 与 `specs/im/desktop-client.md` 合并至 canonical specs）

## 独立审查结果汇总

| 审查能力 | 执行者 | 受审版本 | 判断 | 关键结论与证据范围 |
| --- | --- | --- | --- | --- |
| `change-code-review` | 独立 Gate 4 审查者 | `ecc1ae485` | PASS | 全 4 层改动（`im-server`、`product-contracts`、Rust Desktop、Web 前端）与 `corrected-delta` 完全对齐，0 CRITICAL / 0 WARNING；全部单测、契约与文档闸门实跑通过 |
| `frontend-experience-review` | 独立 Gate 4 审查者 | `ecc1ae485` | PASS | 亲自核验真实 macOS 双窗截图与浏览器全态截图，兑现 v3 Light Native Studio 浅色通透画廊风、内容优先紧边距、单层 38px 融合顶栏、无重模糊清透暗幕与一体化悬浮毛玻璃 Dock |
| `product-journey-review` | 独立 Gate 4 审查者 | `ecc1ae485` | PASS | 真实 `im-server` 托管生产 `dist/` 的 Chromium + WebKit 双引擎 J1–J7 全通（锚点漂移 `0.08 CSS px`）；真实 macOS 隔离候选包主窗点图→38px 顶栏拖窗→左方向键切图→`Cmd+W`→撤权关窗全闭环 |

## 审查轮次摘要

### Round 1 (`556734163`) — `Changes Requested`
独立审查者发现 4 个 CRITICAL、3 个 WARNING（及 `G4-W4` 归档表待补）与 2 个建议项：
- `G4-C1`: `closeLightbox` 使用 `requestAnimationFrame` 延迟归还焦点且撤权时保留 dialog，导致既有 `message-image.test.tsx` 3/11 失败。
- `G4-C2`: `apps/desktop/src/tray.rs` 在 `notify_host_context_updated()` 中无条件关窗，LAN/节点监管/代理等常规后台更新会误杀用户看图窗。
- `G4-C3`: `im:conversation-invalidated` 仅挂在 `ChatImageStreamProvider`，主窗切离 `/chat` 后撤权无法传播，且主聊天与话题并存时重复广播。
- `G4-C4`: 首轮 macOS `.app` 脚本绕过主窗点图入口，且 `ArrowLeft` 切图超时、38px 顶栏拖窗未验证。
- `G4-W1`: `ensure_image_viewer_window` 并发建窗缺互斥锁，`Destroyed` 回调未守卫滞后清空。
- `G4-W2`: `zoom-math.ts` `clampCenter` 简化为 `[0, 1]`，偏离 `design.md` 的 `halfX/halfY` 严边界裁剪。
- `G4-W3`: `offline_cached` 瞬态无 `accessToken` 被误判为 `revoked`。
- `G4-R1`: 普通真人消息与围栏代码块被扫描 Markdown 图片；`G4-R3`: 宿主机磁盘空间不足。

### Round 2 (`ecc1ae485`) — `Approved` (`closure`)
全部 Round 1 finding 已修复并在冻结提交 `ecc1ae485` 上由独立审查者逐项核验闭环：
- `G4-C1` → **closed**：改为同步恢复触发器焦点与撤权即关页内 Lightbox，`message-image.test.tsx` 恢复 11/11 PASS。
- `G4-C2` → **closed**：移除 `notify_host_context_updated()` 无条件关窗，新增 Rust 回归单测（3/3 PASS）。
- `G4-C3` → **closed**：新增常驻 `<ChatImageInvalidationBridge />` 挂于 `App.tsx`，单测覆盖离开聊天页单次传播。
- `G4-C4` → **closed**：独立窗口挂载与条目就绪自动聚焦 `rootRef`；在真实隔离 macOS Candidate `.app` 全链路实测通过（零吞错）：主窗点击 `城南店.png` 弹 `840×580` 原生窗 → 38px Overlay 顶栏拖窗 `(315,104)→(388,147)` → `ArrowLeft` 切图同步标题 `城北店.png · 1 / 2` → `Cmd+W` 仅关看图窗保主窗 → 二次点图重开后 `invalidate` 自动关窗。
- `G4-W1` / `G4-W2` / `G4-W3` / `G4-R1` → **closed**：补齐互斥锁与 `ACTIVE_WINDOW_GEN` + `compare_exchange`、`availW/availH` `halfX/halfY` 严边界裁剪、`offline_cached` 瞬态保护及普通真人消息/围栏代码块过滤，并补齐单测。

## 专项独立结论

- **代码与架构审查 (`change-code-review`)**: PASS（`pnpm run check:client-contracts`、`tsc -b`、前端相关 6 组 41/41 测试、`im-server` SPA 1/1 测试、Rust `image_viewer` 3/3 测试、`docs_check.py`、`check_source_size.py` 0 阻断、`check_platform_parity.py` 全部实跑通过）。
- **前端视觉与体验审查 (`frontend-experience-review`)**: PASS（亲自检视真实 macOS 双窗截图与浏览器全套状态截图，完全兑现用户定稿的 v3 Light Native Studio 浅色通透画廊风、内容优先紧边距、单层 38px 融合顶栏、无重模糊清透暗幕与一体化悬浮毛玻璃 Dock）。
- **产品旅程审查 (`product-journey-review`)**: PASS（真实 `im-server` 托管生产前端 `dist/` 的 Chromium 与 WebKit 双引擎 J1–J7 全通，偏心缩放锚点漂移 `0.08 CSS px`；真实 macOS Candidate `.app` 全链路闭环）。

## 桌面原生验收表

| 桌面操作 | 客户端 | 验收 | 受审提交 | 系统输入 | 最终观察 | 证据或原因 |
| --- | --- | --- | --- | --- | --- | --- |
| 快捷键 | macOS WKWebView | 实测 | ecc1ae485 | 隔离候选包主窗点图打开看图窗后，对聚焦看图窗发送真实左方向键与 Cmd+W | 左方向键切换前一张并同步原生标题为 城北店.png · 1 / 2；Cmd+W 仅关闭看图窗且主窗保持打开（实体外设滚轮与触控板手势未由物理硬件驱动） | M1-chat-image-window/evidence/macos-app-check.md |
| 快捷键 | Windows WebView2 | 缺口 | — | — | — | 当前环境无可用 Windows 交互宿主机，未在真机实测 |
| 外链与协议 | macOS WKWebView | 缺口 | — | — | — | 已实现同源回环导航拦截与新窗拒绝，未在原生看图窗内触发真实外链点击 |
| 外链与协议 | Windows WebView2 | 缺口 | — | — | — | 当前环境无可用 Windows 交互宿主机，未在真机实测 |
| 拖放 | macOS WKWebView | 缺口 | — | — | — | 已实测顶部 38px 融合标题栏原生拖窗位移 (315,104) 至 (388,147)，但未从 Finder 向看图窗执行真实文件拖入验证 |
| 拖放 | Windows WebView2 | 缺口 | — | — | — | 当前环境无可用 Windows 交互宿主机，未在真机实测 |

## 交付录屏与仓外证据索引

- 关键旅程录屏（Chromium `1440×900`，直连真实 `im-server` 托管构建，时长 `11.4s`，含 J1–J7）：`~/.cache/nano-evidence/journeys/feat-1154-chat-image-window/01-web-desktop-chat-image-viewer.mp4`
- 录屏章节说明与完整截图索引：`~/.cache/nano-evidence/journeys/feat-1154-chat-image-window/README.md`
- 真实 macOS Candidate `.app` 原生双窗截图与日志：`~/.cache/nano-evidence/journeys/feat-1154-chat-image-window/macos-real-native-main-window.png`、`macos-real-native-viewer-window.png`、`macos-real-app-journey.log`
