# bugfix-998 · Gate 4 审查与验收记录

> **整体裁决**：`Approved`（独立 Gate 4 Round 2 复审 0 CRITICAL / 0 WARNING；全量 `NanoIMTests` 529/529 通过；隔离 iOS 模拟器完整候选 App 5 项核心旅程全部实测通过）。

## 范围与版本

- **Change Unit**：`bugfix-998-ios-thread-cache-rendering`
- **Reviewed HEAD**：`32e4466f4`（已合入最新 `origin/develop` `c25fbf06e`，包含 `bugfix-993` #779 并完成双侧业务语义核对）
- **改动范围**：仅 `src/IM/ios/`（生产 Swift 文件：`CachedThreadReply.swift`、`ChatRepository.swift`、`ChatStore.swift`、`ChatMessageView.swift`、`ThreadView.swift`、`NanoIMApp.swift`、`#if DEBUG` 专用无凭据测试夹具 `ThreadCacheUITestFixture.swift`；测试文件：`ChatRepositoryTests.swift`、`ChatLocalFirstTests.swift`、`ThreadViewCacheRenderingTests.swift`、`ThreadCacheJourneyUITests.swift`）及本 unit 文档与 `docs/specs/im/ios-client.md`。未改动 Web、Desktop、`apps/im-server` 或 `packages/product-contracts/`。
- **凭据排除与验证边界声明**：所有源码、测试、临时目录与记录均不包含任何配对码、真实登录令牌或会话材料。完整候选 `NanoIM.app` 原生模拟器旅程采用 `#if DEBUG` 隔离的无凭据本地合成传输（`NANO_UI_THREAD_CACHE_FIXTURE=1`，Release 编译剔除）搭配真实落盘 GRDB `v13` SQLite 与真实 `WKWebView` OpenUI 渲染，验证了真实点击、拖拽滚动、杀进程冷重启与断网恢复；**不覆盖真实服务端配对登录流程与线上 WebSocket 认证握手语义**（用户已明确授权无需真机测试，隔离模拟器实测通过即可合入 `develop`）。

## 审查结果

| 审查编组 | 能力 | 判断 | 范围与证据说明 |
| --- | --- | --- | --- |
| 代码与架构一致（含 `bugfix-993` 集成核对） | `change-code-review` | pass | 独立审查员先后完成初始实现审查（修复 `readThreadPage` 内存写入栅栏与在线瞬态错误重试）与合入 `origin/develop` 后的最终 Gate 4 审查。Round 1 检出 0 CRITICAL / 2 WARNING（W1 `readEarlier()` 前翻缺锚点恢复、W2 视口收缩时尾随贴底未监听 `visibleRect.height`）与 2 NIT；提交 `32e4466f4` 全部修复并补齐 `testViewportShrinkWhileFollowingTailKeepsLatestRepliesPinned`，Round 2 复审 **Approved（0 CRITICAL / 0 WARNING）**；确认保留 `bugfix-993` #779 全部草稿/上传/重编辑/只读标已读语义，且 `#if DEBUG` 边界与 `check-http-transports.py` 无违规。 |
| 契约与归并一致 | delta-spec alignment | pass | `specs/im/ios-client.md` 已原样合入 `docs/specs/im/ios-client.md` 的 `iPhone 优先读取话题文字并可离线重开` 章节，与 `bugfix-993` 的 `iPhone 能阅读和回复话题` 零冲突，与最终 `v13` 结构化缓存及渲染实现完全一致。 |
| 原生视觉与交互体验 | `frontend-experience-review` | pass | 独立审查员逐帧核查全部 11 张完整候选 `NanoIM.app` iPhone 17 Pro (iOS 26.4) 模拟器截图（`e2e-01` 至 `e2e-06c`）及录屏：无缓存首屏呈现正常根气泡 + 稳定加载态 + 稳定底栏；内存与冷启动磁盘命中首帧与在线态像素一致（垂直位移 0.02 pt、本人气泡水平位移 0.00 pt、底栏位移 0.00 pt）；富消息首帧以全宽无框布局渲染 Markdown 粗体、冷静 OpenUI 占位（在线加载中 / 离线只读预览）、两份 `.md` 附件、任务卡与引用块，联网后原位升级为真实 `WKWebView` OpenUI 卡片（`查离线`/`改别名`/`重连助手`），无裸纯文本闪现与红色错误条挤动。 |
| 完整候选 App 原生模拟器旅程 | `product-journey-review` | pass | 在独立隔离模拟器（iPhone 17 Pro, iOS 26.4）上以完整 `NanoIM.app` 连续通过 `ThreadCacheJourneyUITests` 全部 5 项用户旅程：1) 无缓存首次进入稳定加载并切到实时回复；2) 同会话内存 LRU 命中首绘与原位对齐；3) 真实手指上滑阅读历史同时等待延时 HTTP 完成并原位升级 OpenUI 不回拉到底部；4) `app.terminate()` 杀进程冷重启在线命中真实 `v13` SQLite 磁盘缓存；5) `app.terminate()` 杀进程冷重启离线无红条只读浏览 + 联网自动原位恢复。验证边界已明确标注：无凭据本地合成传输不覆盖真实登录或线上 WebSocket 认证语义。 |

## 自动化验证证据

1. **全量 `NanoIMTests`（提交 `32e4466f4`，iOS 26.4 隔离模拟器）**：
   - XCTest：**441 executed, 2 skipped (live contract server), 0 failures**（含 `ChatRepositoryTests`、`ChatLocalFirstTests`、`ThreadReplyWindowTests`、`ThreadViewCacheRenderingTests` 7/7 全部通过）。
   - Swift Testing：**88 tests in 9 suites, 0 failures**。
   - 合计：**529 tests executed, 0 failures**。
2. **完整候选 App 原生 UI 旅程（`NanoIMUITests/ThreadCacheJourneyUITests`）**：
   - 连续多次全绿通过（0 failures，含合并 `origin/develop` 及 `32e4466f4` 最终提交验证），无 `LazyVStack` 布局卡死。
   - 关键几何量测：内存缓存→在线 `tail.minY` `661.69 → 661.67`（Δ `-0.02 pt`）、`ok.minX` `268.00 → 268.00`（Δ `0.00 pt`）、`draft.minY` `790.00 → 790.00`（Δ `0.00 pt`）；冷启动磁盘缓存→在线同为 Δ `-0.02 pt` / `0.00 pt` / `0.00 pt`。
3. **静态与文档门禁**：
   - `python3 src/IM/ios/scripts/check-http-transports.py`：通过（exit 0）。
   - `scripts/docs_check.py`、`scripts/check_platform_parity.py --base origin/develop`、`scripts/check_change_unit_archived.py --base origin/develop`：归档提交后全绿通过。

## 流程收口

- **整体结论**：Approved
- **开放问题**：无
