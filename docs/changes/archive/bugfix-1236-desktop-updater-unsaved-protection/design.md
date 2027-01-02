# bugfix-1236 Desktop 后台自动更新未保存保护设计

> 对齐 [spec.md](spec.md)

## 现状分析

- `src/IM/frontend/src/features/chat/components/composer-draft-store.ts` 持有全部会话及话题的 `ComposerSnapshot`，但 `toPersistedEntry` 刻意排除 `uploads`（包含不可序列化的 `File` 对象），且未暴露跨会话易失性上传订阅接口。
- `src/IM/frontend/src/desktop/use-desktop-unsaved-form.tsx` 由 `DesktopRouteAttentionLayout` 和 `AppShell` 共同调用 `useDesktopAttentionReporter()`，旧实现仅维护单一 `lastReportedSignature` 字符串，未防并发乱序，也无失败重试与隐藏态 `keepalive` 兜底。
- 6 处可编辑设置/任务表单组件各自维护本地编辑态与提交态，均未接入 `useDesktopUnsavedForm`。

## 架构与核心设计

### 1. 跨会话/跨话题易失性上传全局状态（`composer-draft-store.ts`）

- 新增导出：
  - `hasAnyVolatileComposerUploads(): boolean`：扫描全部 `stores` 内所有主聊天与 `thread/...` 快照，检查是否存在 `status === "queued" || status === "uploading" || status === "failed"` 的上传条目。
  - `subscribeVolatileComposerUploads(listener: () => void): () => void`：在 `writeComposerSnapshot`、`syncStoreFromExternalStorage`、`clearComposerConversationDraft`、`forgetComposerConversation`、`forgetComposerUser`、`resetComposerStores` 处触发状态比对，仅在布尔态变化时通知订阅者。
- 在 `use-desktop-unsaved-form.tsx` 中将 `useHasDesktopUnsavedForm()` 聚合为 `dirtySources.size > 0 || hasAnyVolatileComposerUploads()`，同时订阅表单脏源集合与易失性上传变更，使任何路由下（包括离开聊天页后）都维持后台更新阻断。

### 2. 单飞期望态/确认态注意力协调器（`use-desktop-unsaved-form.tsx` + `desktop-api.ts`）

- `desktop-api.ts`：`hostFetchJson` 与 `reportDesktopAttention` 增加可选客户端参数 `options?: Pick<RequestInit, "keepalive">`，不改变任何 HTTP 路径、请求体或响应契约。
- `use-desktop-unsaved-form.tsx`：以模块级单飞协调器统一管理 `desiredAttention`、`confirmedSignature`、`attentionInFlight`、`attentionRetryAttempt` 与退避定时器，支持 `DesktopRouteAttentionLayout` 与 `AppShell` 同时挂载时的引用计数去重：
  - **单飞序列化**：`attentionInFlight === true` 时不并发发起第二个常规 POST；在途请求完成后若 `confirmedSignature !== desiredAttention.signature`，立即发起最新期望态的 POST。
  - **失败退避与自动收敛**：请求失败不更新 `confirmedSignature`；若在途期间期望态已更新则立即派发最新态，否则按 `[300, 600, 1200, 2400, 5000]` ms 退避重试，直至确认或全部 reporter 卸载。
  - **事件加速与隐藏兜底**：挂载首个 reporter 时监听 `focus`、`online`、`desktopWindowEvents.context`、`subscribeDesktopBootContext`、`visibilitychange` 与 `pagehide`。在前景恢复/网络恢复/上下文变化且存在未确认差异时立即取消退避并重发；在 `visibilityState === "hidden"` 或 `pagehide` 且期望 `has_unsaved_form = true` 尚未确认时，发送尽力而为的 `keepalive: true` POST（且在常规请求仍在途时不提前覆盖 `confirmedSignature`，防止旧请求回包造成误判）。

### 3. 补齐 6 处未注册表单

- `desktop-network-proxy-dialog.tsx`：`DesktopNetworkProxyEditor` 在早退分支之前调用 `useDesktopUnsavedForm(isDirty || saving)`；代理密码仅留存内存态，绝不写入草稿持久化。
- `node-runtime-settings-section.tsx`：调用 `useDesktopUnsavedForm(dirty || busy)`。
- `custom-acp-worker-modal.tsx` + `custom-acp-env-fields.tsx`：抽取纯函数 `hasCustomAcpModalUnsavedState` 判定新增/编辑弹窗脏态与探测/提交态，并保持 `custom-acp-worker-modal.tsx` 源码行数 `<= 800` 行红线。
- `agent-channels-panel.tsx`：`ChannelDialog` 针对表单渠道（比对 `initialProviderForm`）与微信扫码/PIN 校验流调用 `useDesktopUnsavedForm(dialogFormDirty || pending)`。
- `task-editor.tsx`：`TaskEditor` 比对各字段初始基线及 `expiresDirty` / `note` / `busy`，调用 `useDesktopUnsavedForm(isDirty || busy)`。
- `account-security-card.tsx`：仅针对邮箱绑定与密码修改内联表单状态及对应 mutation 调用 `useDesktopUnsavedForm(inlineSecurityFormDirty)`，不触碰 OAuth 绑定逻辑。

## 五端对齐矩阵

| 平台 | 处置方式 | 受影响范围与理由 | 下游验证投影 |
|---|---|---|---|
| `Web` | `native-sync` | 修改 `src/IM/frontend/src/` 内共享前端草稿存储、Desktop 注意力上报器及 6 处设置/任务表单组件（Web 环境下 `isDesktopClient()` 返回 `false`，无行为副作用） | 前端 vitest 定向回归与 `tsc -b --noEmit` |
| `Desktop (macOS)` | `shared` | 直接复用 `src/IM/frontend` 构建产物；Rust 宿主 `handle_v1_attention` 与 `maybe_auto_apply_when_hidden` 已消费 `has_unsaved_form`，无需协议或原生改动 | 同 Web 前端测试覆盖 Desktop boot context 路径 |
| `Desktop (Windows)` | `shared` | 与 macOS 复用同一套 `src/IM/frontend` WebView 包与 loopback `/desktop/v1/attention` 接口 | 同 Web 前端测试（含 `win32-x64` boot context 用例） |
| `iOS` | `platform-exempt` | 原生 iOS 客户端不运行 Desktop 后台热更新器，也不调用 `/desktop/v1/attention` 协议 | 无 |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | Node 守护进程不承载桌面 WebView 或 `/desktop/v1/attention` 上报逻辑 | 无 |

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 正确性与回归 | R3-08 全量易失性上传与 6 处表单覆盖、R3-19 单飞有序性与失败退避收敛、源码行数红线与类型检查是否全部通过 | change-code-review，实施后 | 前端 vitest 定向套件（含新增 `desktop-unsaved-protection.test.tsx`）、`tsc -b --noEmit`、`check_source_size.py` 与 `check_platform_parity.py` |

## 风险与回退

- 风险点：多实例挂载 `useDesktopAttentionReporter` 导致重复监听或测试间模块状态泄漏。通过引用计数监听器与 `resetDesktopAttentionReporterForTest` 完整重置 epoch/timer/listeners 消除。
- 回退方案：改动局限在前端模块，无持久化格式或 HTTP 协议破坏性变更，可直接 revert 提交回退。
