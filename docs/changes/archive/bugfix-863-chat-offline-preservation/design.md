# bugfix-863: As-built Design

## 实现范围

- Base: `639493aae` (`origin/develop`)
- 受影响模块：`src/IM/frontend/src/features/chat/`、`src/IM/frontend/src/features/auth/`、`src/IM/frontend/src/features/settings/account/`、`src/IM/frontend/src/realtime/user-stream/`、`src/IM/frontend/src/i18n/`、`docs/specs/im/web-chat-ux.md`

## 最终结构

### 核心状态流

```
ChatWorkspacePage (conversationId, selfUserId)
  ├── conversationDetailQuery (refetchOnWindowFocus: false, staleTime: 0)
  ├── cachedConversation = conversationDetailQuery.data
  ├── 明确撤权 (403/404) 或显式 WS membership_changed/deleted
  │     └── 立即清空缓存 + 退场 (closeDeniedConversation) 或 gate 复核 (finally 必清)
  └── 非撤权瞬时错误 (503 / 断网 / 401 续期 retry→503)
        ├── 已有 cachedConversation: 保持 <MessagePane> 挂载（消息、滚动、草稿不动）
        │     └── 顶部统一重连条提示，online / WS recovery 静默复核对齐
        └── 无 cachedConversation (冷打开): <PendingConversationPane>
              ├── 离线 → "当前离线，联网后读取历史消息" + 立即重试
              └── 瞬时失败 → "暂时无法加载聊天，请检查网络后重试" + 重试
              └── online / WS recovery 自动重拉进入聊天
```

### 关键决策

| 决策 | 原因与约束 | 代码定位 |
|---|---|---|
| `activeConversation` 不再依赖 `conversationDetailQuery.isSuccess` | TanStack Query 后台刷新失败会把 `isSuccess` 置假但保留 `data`；改以 `cachedConversation` + `!accessDenied` + `membershipReady` 门控，同时保留阅读锚点首次拉取保护 | `src/IM/frontend/src/features/chat/chat-workspace-page.tsx` |
| `recheckActiveMembership({ gate })` 分离静默恢复与显式变更，`finally` 清理 `checkingMembership` | 避免每次 WS 重连先把 `<MessagePane>` 闪白，且根治 503 抛错跳过清理导致 `membershipReady` 永久为 `false` 卡死 | `src/IM/frontend/src/features/chat/chat-workspace-page.tsx` |
| `authFetch` 在 401 续期 `retry` 返回 `503`，聊天 `isAccessDenied` 收窄为 `403/404` | 防止后台久置 JWT 过期叠加强弱网时误把会话踢出侧边栏并销毁草稿 | `src/IM/frontend/src/features/auth/auth-fetch.ts`, `src/IM/frontend/src/features/chat/chat-workspace-page.tsx` |
| `user-stream-runtime` 前台唤醒 / `online` 对 `OPEN` 连接发 `ping` 并设 5s 探活超时 | 快速识别休眠唤醒遗留的半开 TCP 僵尸连接并自动重建同步 | `src/IM/frontend/src/realtime/user-stream/user-stream-runtime.ts` |
| 补齐 `AccountSecurityCard` stale-while-error 兜底 | 消除全仓最后一处后台刷新失败卸载已加载卡片的反模式 | `src/IM/frontend/src/features/settings/account/account-security-card.tsx` |

## 失败路径、风险与回滚

- **风险**：若用户在断网期间被移出群聊且切回本次会话刚看过的该群，会在联网前短暂看到断网前已看过的内存记录；一旦网络恢复、首次复核返回 `403`/`404` 或权威 `listConversations()` 确认移除，立刻清空并退场。该取舍已与产品负责人明确确认。
- **回滚**：纯前端逻辑与文案改动，无后端协议或持久化 schema 变更，回滚对应提交即可恢复。

## Canonical 文档影响

- 已直接同步 [docs/specs/im/web-chat-ux.md](../../../specs/im/web-chat-ux.md) 中「实时连接短暂闪断静默自愈，持续断网时以低打扰顶部条提示并响应恢复」场景条款。
