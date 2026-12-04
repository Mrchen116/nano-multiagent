# bugfix-863: Review

## 范围与版本

- 问题与设计文档：[fix.md](fix.md)、[design.md](design.md)
- 基线：`639493aae`（`origin/develop`）
- 分支 / Worktree：`unit/bugfix-863-chat-offline-preservation`（`/Users/czj/Repos/nano-multiagent/.worktrees/bugfix-863-chat-offline-preservation`）

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 聊天状态机、认证 401 续期、WS 探活与安全卡片改动审查 | 独立只读审查子代理（`9bde433b-4f40-4370-b527-1983a64521b3`） | 检出 2 项 `major` + 4 项 `minor`（全部已关闭） | 确认 403/404 与显式 `membership_changed`/`deleted` 撤权清理语义、冷打开鉴权门控及定时器回收均无回归；6 项 findings 已全部修正并复测 |
| 真实隔离服务与真实浏览器断网/恢复复测 | 实施者隔离 E2E（`scripts/e2e-up.sh` + Chromium Playwright + `scripts/e2e-down.sh`） | **pass**（4/4 场景通过） | 实测：后台/聚焦 503 保聊天与未发草稿无「聊天不可访问」、离线切未缓存会话诚实离线提示、离线切回已看过会话立即显示记录与草稿、联网自动加载未缓存会话 |
| 自动化构建、全量单测与规范门禁 | `tsc -b` + `vite build` + Vitest + `docs-check` + `check_platform_parity.py` + `check_change_unit_archived.py` | **pass** | 158 文件 / 1541+ 用例全绿，0 TypeScript 错误，文档与五端豁免检查全部通过 |

## Findings 与关闭

1. **F1 (`major`) — 非门控 `recheckActiveMembership()` 覆盖进行中的门控检查会永久卡死 `checkingMembership`**
   - 位置：`src/IM/frontend/src/features/chat/chat-workspace-page.tsx`
   - 闭环修复：移除清理 `setCheckingMembership(null)` 前的 `gate &&` 守卫，由最新一次完成的检查无条件释放门控；在 `chat-background-recovery.test.tsx` 新增并发覆盖回归用例。

2. **F2 (`major`) — 上翻历史或锚点会话在离线切回后，重新联网拉取瞬间会触发 `waitingForFreshAnchor` 卸载已挂载 `<MessagePane>`**
   - 位置：`src/IM/frontend/src/features/chat/chat-workspace-page.tsx`
   - 闭环修复：新增 `mountedVisitKeyRef` 记录当前账号+会话访问是否已挂载；仅首次渲染前才应用 `waitingForFreshAnchor`，已挂载会话绝不因后续联网重拉被卸载。

3. **F3 (`minor`) — `authFetch` 在并发登出或切号导致 `startRefresh` 返回 `"retry"` 时误转成 `503`**
   - 位置：`src/IM/frontend/src/features/auth/auth-fetch.ts`
   - 闭环修复：仅当 `initialUserId && useAuthStore.getState().user?.id === initialUserId` 时才将 `"retry"` 转为瞬时 `503`，登出/切号仍透传原始 `401`；同步更新 JSDoc。

4. **F4 (`minor`) — `docs/specs/im/web-chat-ux.md` 第 142 行仍保留“连接恢复先复核访问”的旧表述**
   - 位置：`docs/specs/im/web-chat-ux.md:142`
   - 闭环修复：与第 191–194 行统一为“断网或连接恢复期间保留已加载会话并在后台复核，收到明确撤权后立即关闭”。

5. **F5 (`minor`) — `chat-background-recovery.test.tsx` 聚焦不重拉断言与 `invalidateQueries` 合并在同一 `act` 内**
   - 位置：`src/IM/frontend/src/features/chat/chat-background-recovery.test.tsx`
   - 闭环修复：拆分断言，先验证 `focus`/`visibilitychange` 后 `detailCalls === callsBeforeFocus`，再验证 `invalidateQueries` 触发 503 仍保留聊天和草稿。

6. **F6 (`minor`) — 死代码 `continuousVisits`/`visits`、离线缓存详情无历史时 `historyStatus` 为空、`user-stream-runtime` 丢弃连接后的迟到 `onmessage`**
   - 闭环修复：移除无用的 `continuousVisits`/`visits` 状态；`historyStatus` 改为 `(!activeConversation || !historyReady)`；`nextSocket.onmessage` 校验 `currentGeneration !== generation || socket !== nextSocket`。

当前无存活 findings。

## 流程收口

- 测试资源回收：隔离 E2E 栈已通过 `./scripts/e2e-down.sh` 停止，端口 `62702` 已核实释放，worktree 无临时运行产物残留。
- 开发 worktree `/Users/czj/Repos/nano-multiagent/.worktrees/bugfix-863-chat-offline-preservation` 按规则在 PR 合入前保留，合入后清理。
