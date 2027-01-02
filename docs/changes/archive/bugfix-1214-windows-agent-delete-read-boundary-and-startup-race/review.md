# Code Review: `bugfix-1214-windows-agent-delete-read-boundary-and-startup-race`

- **Change Unit**: `bugfix-1214-windows-agent-delete-read-boundary-and-startup-race` (Bugfix lite)
- **Base Ref**: `origin/develop` (`32d57427cbccfff1c804edfd4669fb104004888f`)
- **Pre-Fix Reviewed HEAD**: `da422883b679591fef9a437d71cdb456e43c783c`
- **Reviewed HEAD**: `e976f06e4e27a384cbf423e1532fb23829e25781`
- **Validated At**: `e976f06e4e27a384cbf423e1532fb23829e25781`
- **Reviewer**: Independent Code Reviewer (`21c29c28-0ab4-4a53-b7ae-258c6feeb288`)
- **Spec Delta**: `no spec delta`
- **Overall Verdict**: `Approved`

## Review Results

| 维度 | 审查者 | Verdict | 关键结论 |
|---|---|---|---|
| BUG-E01 Windows 永久删除 Agent 句柄释放（`document-memory.ts`、`knowledge/runtime.ts`、`workspace-tools.ts`、`agent-config.ts`、`dsh-integration/src/index.ts`、`agent-lifecycle-host.ts`） | Independent Code Reviewer | Approved | 逐行核查 `DocumentMemory.closeAgent`、`KnowledgeRuntime.stopAgent`、`WorkspaceExtensions.disposeAgent`、`ConfigurationScopes.disposeAgent`、`NanoRuntime` 按 `agentId` 索引的 `unregisterPresets` 与 `agent-lifecycle-host.ts` 的 `agentHome` 透传：`agent.disable` 与 `agent.deletion.purge` 完整关闭目标 Agent 的 `MemoryDocuments` 递归 watcher、注销其全部 preset scope 并关闭无其余挂载的 `WorkspaceOwner`（含 `host.hmr.watchConfig` watcher），且在共享工作区有其他存活 Agent 挂载时保持 `owner.mounts.size > 0` 绝不误关，也不干扰同进程存活兄弟 Agent（`dsh-app-boot` `PluginPackages.dispose()` 仅在栈顶匹配时恢复钩子，不破坏兄弟解析器）。复审发现并修复了 `WorkspaceExtensions` 在 `unregisterPresets` 后遗漏回退路径挂载键、并发 `attach()`/`manage()` 绑定到正在关闭 `WorkspaceOwner` 及 `unregisterPresets` 异常/并发清理顺序 3 处边界缺陷（`e976f06e4`）；真机实测 `agent-deletion-windows-handles.test.ts` 与 `agent-deletion-native.test.ts` 全部通过。 |
| BUG-E02 会话切换 1 帧跨会话 `/read` 400（`chat-workspace-page.tsx`、`use-message-read-boundary.ts`） | Independent Code Reviewer | Approved | `ChatWorkspacePage` 对 `directReadThroughId` 增加 `streamState.conversation_id === displayConversation.id` 守卫；`useMessageReadBoundary` 将 `conversationId` 规范化至主会话 ID（兼容 `:thread:` 线程视图），过滤非当前会话的残留消息，在全量残留外部消息帧上抑制上报，并在 `useLayoutEffect` 随 `conversationId` 切换重置 `lastReadRef.current = null`（同时在 `useEffect` 依赖补齐 `conversationId`），不抑制正常首次加载或同会话内已读水位推进。`read-boundary-switch.test.tsx`、`visible-read-receipts.test.tsx` 与 `draft-sidebar-scroll-fixes.test.tsx`（3 文件 16 用例）全通过。Platform-Parity-Exempt: Web/Desktop shared React read-boundary hook; iOS has its own ChatVisibleReceiptTracker。 |
| BUG-E03 IM Server CSP `connect-src` IPv6 字面量修正（`apps/im-server/src/server.ts`） | Independent Code Reviewer | Approved | `addCspConnectHost` 仅跳过方括号包裹的 IPv6 字面量（如 `[::1]:<port>`），保留 `'self'`（覆盖同源 HTTP/WS 包含 `[::1]`）、`ws://localhost:<port>`、`ws://127.0.0.1:<port>` 以及 `soloMode` 下全部合法非 IPv6 动态主机，且不改变 `allowedBrowserOrigins` 的 `http://[::1]` 回环对等；`selfhost-bootstrap.test.ts` 与 `windows-sqlite-and-loopback.test.ts` 全通过。 |
| BUG-E04 新建 Agent 启动期 `agent_disabled` 竞态（`agent-lifecycle.ts`、`agent-configuration-service.ts`、`main.ts`） | Independent Code Reviewer | Approved | `NodeAgentLifecycle.seedCreated(agentId)` 仅在 `this.options.snapshot(agentId)` 为空时写入 `{ desired: 'enabled', revision: 1, observed: 'enabling', applied_revision: 0 }`，绝不绕过 `this.synchronized` 启动门禁，也绝不覆盖已有或已禁用快照；后续中心下发权威 `agent.lifecycle.apply`（包括 `revision >= 1` 的启用或禁用）均因 `prior.revision > state.revision` 为假而正常接管。`agent-create-lifecycle-race.test.ts` 与 `agent-lifecycle.test.ts` 全通过。 |
| 跨分支隔离、构建、类型与仓库门禁 | Independent Code Reviewer | Pass | 核对与并行 Unit 1210/1211/1212/1213 改动清单严格 **0 重叠**；独立复跑全量 `pnpm build`、`pnpm typecheck`、`pnpm inventory:contracts`（6576 observations，0 errors）、`scripts/check_source_size.py`（1309 份生产源码，0 阻断；`server.ts` 保持 1008 行、`index.ts` 保持 2472 行）、`pytest tests/contract/test_runtime_dependency_contract.py -q`（17 passed）、`scripts/check_platform_parity.py`（18 changed files verified）及全部受影响前后端 Vitest 套件（后端 6 文件 31 用例 + 前端 3 文件 16 用例）均通过。 |
| 契约 Delta 与平台对等 | Independent Code Reviewer | no spec delta | Bugfix lite 缺陷修复，无新增或破坏性产品契约变更。`fix.md` 已补充 `Platform-Parity-Exempt:` 说明（`BUG-E02` 为 Web/Desktop 共享 React `useMessageReadBoundary` 竞态，iOS 使用独立原生 `ChatVisibleReceiptTracker`；`BUG-E03` 为 IM Server HTTP CSP 响应头修正），通过 `check_platform_parity.py` 校验。 |

## Findings

1. **[MEDIUM][F1][已修复 `e976f06e4`] `packages/dsh-integration/src/workspace-tools.ts` & `packages/dsh-integration/src/index.ts` — `WorkspaceExtensions.disposeAgent` 回退路径遗漏与并发关闭竞态**：
   - `agent.deletion.purge` 先执行 `unregisterPresets`（触发 `ctx.effect` 清理 `this.mounts` 与 `owner.mounts`）再调用 `configuration.disposeAgent(agentId, targetHome)`；若某历史 Agent 曾通过回退路径（如 `<workspace>/.nanoassistant`）挂载，传入 `configuration.agentHome(agentId)` 将无法命中 `this.owners` 中已解绑的 key；且在 `await owner.close()` 边界缺少 `owner.closed` 标记与 `this.owners.get(key) === pending` 比对，可能令共享工作区并发 `attach()`/`manage()` 拿到正在关闭的 `WorkspaceOwner`。
   - 已在 `e976f06e4` 修复：在 `WorkspaceExtensions` 中按 `agentId` 记录已挂载的 `canonicalAgentHome` 并在 `disposeAgent` 中并入清理目标且删除记录；为 `WorkspaceOwner` 增加 `closed` 标志并在 `activeOwner()` / `manage()` 中重取或拒绝已关闭实例；在 `index.ts` 中先取出并删除 `this.unregisterPresets.get(agentId)` 再逐个 `await unregister()`。复跑构建、类型检查与删除/生命周期 Vitest 套件确认 **closed**。
2. **[HIGH][F2][已修复 `e976f06e4`] `docs/changes/archive/bugfix-1214-windows-agent-delete-read-boundary-and-startup-race/fix.md` — 缺少 `Platform-Parity-Exempt:` 声明导致平台对等门禁失败**：
   - 本单修改了 `apps/im-server/src/server.ts` 与 `src/IM/frontend/src/features/chat/`（命中 `SHARED_CLIENT_TRIGGER_PREFIXES`），原 `fix.md` 未声明豁免理由导致 `scripts/check_platform_parity.py` 报 3 项 `[CLIENT_PARITY_MISSING]`。
   - 已在 `e976f06e4` 为 `fix.md` 补充 `Platform-Parity-Exempt:` 说明（涵盖 Web/Desktop 共享 React 钩子与 iOS `ChatVisibleReceiptTracker` 的分工及 IM Server CSP 响应头修正），实测 `check_platform_parity.py` 通过（0 违例），确认 **closed**。

## 流程收口

- **归档路径**: `docs/changes/archive/bugfix-1214-windows-agent-delete-read-boundary-and-startup-race/`
- **总评**: `Approved`
- **开放问题**: 无
