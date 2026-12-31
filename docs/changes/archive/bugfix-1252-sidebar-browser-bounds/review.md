# bugfix-1252-sidebar-browser-bounds: Review

## 范围与版本

- 问题与修复记录：[fix.md](fix.md)
- executed_base：`upstream/develop`（`44680a87c`）
- validated_at：`5081160b1`（首轮 `f7074765e` 由独立审查者全量审查，提出 2 个 warning 与 3 个 suggestion，修复后于 `66ec50ba6` 完成 closure 复审；随后维护者在 PR #1052 提出 3 项问题，在 `5081160b1` 修复并由独立审查者 `reviewer1252` 复审 Approved）
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 空白页/恢复/重试是否彻底去掉 `{0,0,420,600}` 占位坐标并等待有效 viewport rect；乐观 live 切换/回滚与竞态保护；WS 客户端签名缓存与 onopen 重放；`eventsClient` state 化与 effect 依赖；测试有效性 | `change-code-review` / 独立只读 subagent `reviewer2`（full @ `f7074765e`） | `pass` | 首轮提出 2 个 warning（`renderBrowserView` 的 `useCallback` 缺 `eventsClient` 依赖；`ensureLive` 在等待前就置 `liveInitializedTabRef` 导致 StrictMode 销毁重跑后漏开）与 3 个 suggestion（回滚未恢复 title、`clearCachedBounds` 未清 desiredBounds、测试覆盖缺口），均已在 `66ec50ba6` 修复；核心方向获认可。 |
| 增量 `66ec50ba6` 的 closure 复审：5 项 findings 是否关闭、是否引入新问题 | `change-code-review` / 独立只读 subagent `reviewer2`（closure @ `66ec50ba6`） | `pass` | 5 项全部确认关闭，无剩余阻塞项；复跑相关单测 4 文件 25 passed、`npm --prefix src/IM/frontend run build` 通过、`scripts/check_source_size.py` 阻断 0（host-panel 799 行）。非阻塞备注：propagation 测试依赖 bootstrap 状态刷新、ensureLive 等待测试未包 StrictMode、`stop()` 未重置 `lastFocus`（存量行为）。 |
| 维护者 review 增量 `5081160b1`：P1 重试等待有效坐标前不 `show`、P2 连续两次拒绝回滚到已确认状态、P3 关闭标签清理 bounds 缓存及三组回归测试 | `change-code-review` / 独立只读 subagent `reviewer1252`（full @ `5081160b1`） | `pass` | 三点均确认修到并覆盖主要入口与竞态；复跑相关单测 4 文件 24 passed、`check_source_size.py` 阻断 0（host-panel 800 行 ≤ 上限 800）。非阻塞建议：混合场景（慢的允许请求 + 快的 403 请求）迟到成功响应被 stale guard 忽略时原生窗口可能短暂残留；会话撤销路径不经过 close interceptor；host-panel 已到 800 行零余量。 |

## Findings 与关闭

- **Warning 1（已关闭）**：`desktop-sidebar-host-panel.tsx` 的 `renderBrowserView` `useCallback` 依赖缺 `eventsClient`，client 就绪或重建后子组件可能继续拿旧的/已停止的 client。修复：依赖补 `eventsClient`，并新增 host-panel propagation 测试（`66ec50ba6`）。
- **Warning 2（已关闭）**：`ensureLive` 在 `await waitForViewportBounds()` 之前就置 `liveInitializedTabRef`，StrictMode 销毁重跑时可能无人再调用 open。修复：改为拿到有效 rect 且通过 `disposed`/`navSeq` 检查后再置 ref（`66ec50ba6`）。
- **Suggestion 3（已关闭）**：blocked-internal-port / invalid-scheme 回滚未恢复被乐观更新改掉的 title。修复：`titleRef` 记录原 title 并在回滚时恢复（`66ec50ba6`）。
- **Suggestion 4（已关闭）**：`clearCachedBounds()` 未清理 `desiredBounds`，已关闭 tab 的条目会一直重放。修复：同步删除对应 tab 的 desiredBounds 缓存（`66ec50ba6`）。
- **Suggestion 5（已关闭）**：测试补强——回滚顺序与标题恢复断言、host-panel `eventsClient` 传播到 `sendBounds` 的测试、`ensureLive` 等待有效 rect 的测试、`stop()` 清理重放缓存的断言（`66ec50ba6`）。
- **维护者 review P1（已关闭）**：重试时在有效坐标就绪前发出 `show`（`pendingOpenTabRef` 区分等待首次打开与已可显示，成功后才置初始化标记；`ensureLive` 遇到 pending 直接返回）。回归测试：`sidebar-browser-nav-generation.test.tsx` 零尺寸重试用例。
- **维护者 review P2（已关闭）**：连续两次打开均被拒时回滚到第一次请求的临时状态（`rollbackSnapshotRef` 记录首次 optimistic 前最后已确认状态，后续 pending 提交不覆盖；驳回时用快照回滚）。回归测试：`sidebar-browser-nav-generation.test.tsx` 两次 403 用例。
- **维护者 review P3（已关闭）**：标签关闭后连接建立仍重放该标签 bounds（host-panel 的 tab-close interceptor 在浏览器 tab 关闭时 `clearCachedBounds`）。回归测试：`sidebar-browser-closed-tab-replay.test.tsx` 真实 client + 关闭后 onopen 重放为 0 / 新开 tab 仍重放。
- 当前存活 Findings：无。

## 流程收口

- 重要目标和关键修复覆盖：空白页/恢复/错误重试入口不再以占位坐标创建子 WebView，等 `.sidebar-browser-viewport` 实测出有效 rect 才 open；侧栏 events WebSocket 断连/重连不再丢 bounds；`eventsClient` 就绪即触发 bounds 同步。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对（适用时）：no spec delta
- 多端说明：`Platform-Parity-Exempt`（仅修改 Desktop 侧栏内嵌浏览器共享前端逻辑与单测，不改共享契约或原生协议；macOS/Windows 共用同一前端代码，Web 无原生子 WebView，iOS 无对应实现）。
- 测试资源回收结果：仅用本机前端依赖与独立 venv 验证，无后台进程或临时文件残留。
- 交付范围与剩余事项：分支 `unit/bugfix-1252-sidebar-browser-bounds` 的变更单元归档于 `docs/changes/archive/bugfix-1252-sidebar-browser-bounds/`，PR #1052 目标 `develop`，等待远端 CI 与维护者复审。限制：未在 Windows 真机运行 Tauri 窗口复现/验收子 WebView 位置（维护者提出的「WebView2 失败后调整侧栏宽度再重试」真机实测待本机 Windows 打包工具链就绪后补做），当前证据为单测与构建门禁；混合场景（慢的允许请求 + 快的 403 请求）迟到成功响应的原生窗口兜底为后续可跟进项。
