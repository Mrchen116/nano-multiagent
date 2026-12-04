# bugfix-863: 聊天放后台唤醒、断网与重连期间保留已加载界面，仅明确撤权时退场

## Relations

- Related: [docs/specs/im/web-chat-ux.md](../../../specs/im/web-chat-ux.md)

## 原始报告

> PR 634之后还是会从正常界面莫名其妙突然跳到 [截图：右侧只剩 `禅` 标题 + `聊天不可访问 重试`，消息和输入框全没了] 这个啊，断网就断网了，有提示不就完了吗，为啥要直接没掉了啊？？为啥这个问题修了这么多次还是出现。用户没有任何动作，放在后台，过一会打开就出现这个。而且是刚打开还能看到，闪一下出现这个。

## 现象 / 复现

1. 已登录 Web / Desktop，打开任意会话（如「禅」），聊天记录与输入框正常显示。
2. 应用置于后台一段时间后切回前台（伴随短暂断网、休眠唤醒或服务 503 抖动）。
3. 切回瞬间先看到原聊天记录，紧接着闪一下整块 `<MessagePane>` 被卸载，退化为 `<PendingConversationPane>` 并展示「聊天不可访问 重试」。
4. 若触发路径为 WS `onRecovery` → `recheckActiveMembership()` 抛错，页面会永久卡死在该错误态，即便网络恢复也不会自动切回聊天。

## 根因

1. **渲染门控把「后台刷新失败」等同于「会话不可用」**：`chat-workspace-page.tsx` 的 `activeConversation` 强依赖 `conversationDetailQuery.isSuccess`（历史源自 `c957f9a14`），且 `conversationDetailQuery` 配置了 `staleTime: 0`、`retry: false` 且未关 `refetchOnWindowFocus`（默认 `true`）。TanStack Query 后台刷新单次失败即将 `isSuccess` 翻为 `false`、`isError` 翻为 `true`（尽管 `data` 仍在），直接卸载 `<MessagePane>` 并把普通网络/503 错误渲染成「聊天不可访问 重试」。
2. **WS 恢复路径先卸载视图且抛错卡死**：`recheckActiveMembership()` 一上来就 `setCheckingMembership(active)`（把 `membershipReady` 置 `false` 卸载 `<MessagePane>`），遇到 503/断网时 `throw error` 跳过了 `setCheckingMembership(null)`，导致 `conversationDetailQuery.enabled` 永久为 `false` 无法自愈。
3. **后台久置 401 续期弱网误判撤权**：`auth-fetch.ts` 在 `401` 后调用 `forceRefreshSession()` 遭遇瞬时网络错误返回 `{ status: "retry" }` 时透传了原始 `401`，而聊天页 `isAccessDenied` 把 `401` 当作会话级撤权处理。
4. **全仓漏网与半开连接**：`account-security-card.tsx` 仍存在 `securityQuery.isError || !security` 卸载卡片反模式；`user-stream-runtime.ts` 在前台唤醒时未对处于 `OPEN` 状态的半开僵尸连接做心跳探活。

**必须保住的不变量**：
- 屏幕上已经呈现的正常聊天内容、阅读位置与未发送草稿，绝不因窗口聚焦刷新失败、WS 重连、断网或 token 续期瞬时失败而被卸载或误报「聊天不可访问」。
- 断网期间切回本次会话已加载过的聊天直接展示已有记录；切到从未加载正文的聊天诚实提示离线/网络加载失败（非「聊天不可访问」），联网后自动加载恢复。
- 仅服务端明确返回无权限（403/404）或推送 `conversation.membership_changed` / `conversation.deleted` 时，立即清理缓存并退场提示「此聊天已不可访问。」。

## 修复

- `src/IM/frontend/src/features/chat/chat-workspace-page.tsx`：
  - `activeConversation` 改为基于账号作用域内已缓存的 `conversationDetailQuery.data` 保持挂载，不再因后台刷新失败使 `isSuccess` 变假而卸载 `<MessagePane>`；保留首次打开与阅读定位/锚点在在线拉取中的精度保护。
  - `conversationDetailQuery` 设置 `refetchOnWindowFocus: false`；`detailError` 仅在无已加载会话数据时生效并拆分为诚实网络加载失败文案（`chat.messagePane.detailLoadError`），离线无缓存展示 `offlineHistory`，不再复用「聊天不可访问」。
  - `recheckActiveMembership()` 拆分静默后台复核（默认不置 `checkingMembership`）与显式成员变更门控（`{ gate: true }`），并将 `setCheckingMembership(null)` 放入 `finally` 根治永久卡死；`window` `online` 恢复时自动复核，冷打开失败自动自愈。
  - `isAccessDenied` 收窄为仅识别 `403` / `404`；同步保护 `showContext` 与 `locator` 在已有时间线时不因后台刷新失败误伤。
- `src/IM/frontend/src/features/auth/auth-fetch.ts`：`401` 触发 `forceRefreshSession()` 返回 `status === "retry"`（瞬时网络错误）时返回可重试 `503`，不再透传误导性 `401`。
- `src/IM/frontend/src/features/settings/account/account-security-card.tsx`：改为 `securityQuery.isError && !security`，有数据时原地保留卡片并展示非阻断 `role="status"` 重试提示。
- `src/IM/frontend/src/realtime/user-stream/user-stream-runtime.ts`：切回前台或触发 `online` 且连接仍显示 `OPEN` 时发一次 `ping` 探活，5 秒内未收到服务端帧则判定半开死连接并立即重建。
- `docs/specs/im/web-chat-ux.md`、`src/IM/frontend/src/i18n/{en,zh}.json` 及回归测试同步更新。

Platform-Parity-Exempt: Shared Web/Desktop React frontend resilience fix; iOS native Swift and Node daemon do not use TanStack Query or web authFetch.

## 验证

- 自动化检查：`npx tsc -b`、`npx vite build`、Vitest 全量套件（含新增 `chat-background-recovery.test.tsx` 及更新后的 `chat-workspace.integration.test.tsx`、`auth-fetch.test.ts`、`user-stream.test.ts`、`stale-while-error-settings.test.tsx`）、`./scripts/docs-check`、`python3 scripts/check_platform_parity.py`。
- 真实隔离浏览器验收：使用 `scripts/e2e-up.sh` + 真实 Chromium 复测已加载聊天断网/503 聚焦与切会话恢复，结束后 `scripts/e2e-down.sh` 回收。
