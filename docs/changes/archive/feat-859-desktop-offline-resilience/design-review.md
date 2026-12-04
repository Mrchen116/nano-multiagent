# Design Review: feat-859-desktop-offline-resilience

## Round 1

### Metadata

- **reviewer**: `change-design-reviewer` (independent subagent, Antigravity)
- **target**: `docs/changes/feat-859-desktop-offline-resilience/{spec.md,design.md,specs/im/{web-chat-ux,auth-tenancy,desktop-client}.md,M1-offline-resilience/.gitkeep}`
- **review_mode**: `full`
- **mode_reason**: Gate 2 首轮独立审查，按规范执行全量审查（现状与真实接线核实、关键决定、架构边界、前端体验与原型边界、delta-spec 锚点与保留项、审查编组、Runbook 与 Milestone）。
- **started_at**: `2026-12-03T19:37:28+09:00`
- **completed_at**: `2026-12-03T19:46:30+09:00`
- **duration**: `9m 02s`

### Verdict

**Issues Found** — `3 CRITICAL` / `4 WARNING`

### Coverage 与证据

1. **现状与真实产品组装入口核实**：
   - 共享契约与代码生成：已核实 `packages/product-contracts/src/desktop-local-wire.ts`（L91–97）、`packages/product-contracts/src/im-identity-http.ts`（L23–29）、`scripts/render-desktop-local.ts`（L13–111）、`scripts/generate-desktop-http.ts`（L114, L224–230）与 `apps/desktop/src/generated_desktop_local.rs`（L127–140）。实测 `validator()` 可正常为 `identityUser.nullable().optional()` 生成无循环依赖的 Rust 校验函数，且 browser-safe 导入符合 `tests/contract/test_client_contract_parity.py:245-259`。
   - Desktop 宿主：已核实 `apps/desktop/src/config.rs`（L592–604 `StoredSessionEntry`）与 `apps/desktop/src/host_server.rs`（`apply_server_switch` L961–995、`persist_auth_session_from_im` L1843–1888、`clear_auth_session_for_origin` L1890–1905、`refresh_stored_session_serialized` L1973–2029、`inject_desktop_boot_script` L2346–2372）。核实未登录时 `refresh_stored_session_serialized`（L1985–1987）本地直接返回 `401` 而非访问上游；切换服务（L961）保留各 `im_origin` 的 `sessions.json` 记录。
   - 前端鉴权、壳层与聊天接线：已核实 `src/IM/frontend/src/app/{router.tsx,App.tsx,providers.tsx}`、`app/shell/{app-shell.tsx,user-menu.tsx}`、`features/auth/{auth-store.ts,auth-session.ts,auth-fetch.ts,auth-api.ts,require-auth.tsx,membership-page.tsx,login-page.tsx,auth-page-frame.tsx,auth-page.css,user-timezone.ts,use-auth-config.ts}`、`features/home/public-home-page.tsx`、`desktop/{desktop-context.ts,desktop-server-bar.tsx,desktop-server-switch-modal.tsx,desktop-node-onboarding-banner.tsx}`、`features/chat/{chat-local-db.ts,chat-workspace-page.tsx,use-membership-cache.ts,components/pending-conversation-pane.tsx,components/conversation-sidebar.tsx,components/personal-agent-entry.tsx,components/avatar-blob-store.ts}`、`realtime/user-stream/{user-stream-runtime.ts,index.ts,connection-notice.tsx}`、`styles/global.css`。发现 `AppShell`/`UserMenu`/`ContactAvatarSource`/`useUserTimezone`/`avatar-blob-store` 门控缺口（`R1-C1`）、`LoginPage` 切服栏缺失（`R1-C2`）、`personalAgent` 5s 轮询闪断误报（`R1-W1`）、缓存清理误清/漏清边界（`R1-W2`）及重连定时器生命周期缺口（`R1-W3`）。
2. **关键决定与架构判断**：
   - **职责与依赖方向**：修改严格收敛于 `packages/product-contracts`、`apps/desktop`、`src/IM/frontend`，未触及 `apps/im-server`、`apps/node` 或 DSH 运行时，满足 `AGENTS.md` 架构红线与零持久令牌红线（`docs/specs/im/auth-tenancy.md:47`）。
   - **既有能力复用**：复用 `chat-local-db.ts`（v2→v3 增加 `chat_snapshots` 单记录原子覆盖）、`PendingConversationPane`、`AuthPageFrame` + `DesktopServerBar`、`useMembershipCache` 方向合理，无冗余抽象；但挂接 `AppProviders` 订阅清理时未区分「退登/撤权/停用」与「切服/成员状态升级」（见 `R1-W2`）。
   - **Agent Context 影响**：确无模型可见上下文、工具、协议字段或内置 Skill 变化，无需加载 Agent Context 专项。
3. **前端体验与原型边界判断（设计模式）**：
   - **原型边界**：所有受影响界面均复用既有 `AuthPageFrame`、`DesktopServerBar`、`.im-stream-notice`、`PendingConversationPane` 与侧栏空态槽位，无需要通过视觉原型仲裁的新信息架构或布局决定，跳过 `prototype.html` 符合原型边界。
   - **体验设计核查**：发现两处直接影响用户目标的体验方案缺陷——`LoginPage` 恢复失败态未展示 `DesktopServerBar` 且缺少 `online` 自动恢复（`R1-C2`），以及 `ChatWorkspacePage` 侧栏 `personalAgent` 5s 轮询在短暂闪断时仍弹出原图 1 投诉的「个人助手暂不可用 · 重试」（`R1-W1`）。
4. **Delta-Spec 核对**：
   - `specs/im/web-chat-ux.md`：锚定 `docs/specs/im/web-chat-ux.md:165` 准确，完整保留全部 4 条既有 Scenario 并新增 2 条 Scenario，表述未过度绑定实现参数（如未把 5s/200 条硬编码进契约）。
   - `specs/im/auth-tenancy.md` 与 `specs/im/desktop-client.md`：锚点正确，但 `MODIFIED Requirements` 仅截取了局部 Scenario，遗漏 17 条仍适用的既有 Scenario（`R1-C3`）。
   - `docs/specs/im/spec.md` 标记 `no spec delta` 合理（无新增/删除 area 或 Requirement 数量变化）。
5. **审查编组、五端矩阵、Runbook 与 Milestone**：
   - 五端对齐矩阵（`design.md:204-212`）完整覆盖 5 行，符合 `scripts/check_platform_parity.py` 双向检查规则；无一次性部署迁移需求。
   - 审查编组（G1 代码/契约/安全 + G2 同栈隔离 E2E 真实浏览器与 Desktop 模拟验收）与风险匹配，无不必要拆组。
   - Runbook 命令中 `npx vitest run tests/contract/` 与仓内实际契约检查脚本不符，且缺 `@nano/product-contracts` 构建步骤；正文中两处前端类型名与实际契约不符（`R1-W4`）。
   - 里程碑单 M1 拆分合理，骨架 `M1-offline-resilience/.gitkeep` 合规，无预填 tasks/progress；M1 文件范围需随 `R1-C1`、`R1-C2`、`R1-W2` 补全受影响文件。

### 历史问题闭环

无（Round 1 首轮审查）。

### Issues

#### `R1-C1` [CRITICAL] `offline_cached` 挂载 `<App />` 时未门控壳层与全局远端请求，`AppShell` 与 `avatar-blob-store` 破坏离线保壳及联网恢复

- **位置**：`docs/changes/feat-859-desktop-offline-resilience/design.md` Key Decision 2（L87–90）、§3 `ChatWorkspacePage` 接线（L184–190）、Milestones M1 范围（L258）。
- **证据**：
  - `design.md:88` 提出在 `offline_cached`（`user !== null && accessToken === null`）下通过 `enabled: Boolean(selfUserId && accessToken)` 门控远端查询，并在 `authFetch` 拦截 `offline_cached && !accessToken`，使后台仅运行单飞 `refreshTokens()`，待 `accessToken` 落地后所有查询自动激活。
  - 但 `design.md` 仅在 `ChatWorkspacePage`（L185）规划了 `isOnlineAuth` 门控，遗漏了 `<App />` 挂载时同时激活的 5 处远端请求（均未列入设计及 M1 文件范围）：
    1. `src/IM/frontend/src/app/shell/app-shell.tsx:39,59-64`：`const authed = useAuthStore((s) => Boolean(s.user))` 直接驱动 `useQuery({ queryKey: ["chat", "conversations"], queryFn: listConversations, enabled: authed })`。它与 `ChatWorkspacePage` 共用同一 queryKey `["chat", "conversations"]`，即使 `ChatWorkspacePage` 设了 `enabled: isOnlineAuth`，`AppShell` 仍会立即触发 `listConversations()` 并将共享查询置为 `isError`。
    2. `src/IM/frontend/src/features/chat/components/avatar-blob-store.ts:41-85,110-123,167-171`：`useUserAvatarUrl` 无 `accessToken` 门控，冷启动渲染缓存列表时会立即对所有真人头像调用 `authFetch` 并将失败项写入 `failedKeys`。更严重的是，`resetFailedAvatarBlobs()` 仅调用 `notifyListeners()`，对 `useSyncExternalStore` 返回的快照仍是 `null`（`Object.is(null, null)` 不触发重渲染）且不改变 `useEffect` 依赖 `[userId, avatarVersion]`，导致离线渲染过的真人自定义头像在联网恢复后仍卡在首字母圆章、不会自动重新拉取。
    3. `src/IM/frontend/src/app/providers.tsx:38-44`：`ContactAvatarSource` 使用 `enabled: !!user && accountEnabled(user)`，未校验 `accessToken`。
    4. `src/IM/frontend/src/app/shell/user-menu.tsx:29`：`useQuery(createNodesQuery)` 未受 `accessToken` 门控，离线挂载立即失败，且因 `enabled` 未经历 `false → true` 切换，联网后不会自动重拉。
    5. `src/IM/frontend/src/features/auth/user-timezone.ts:12-40`：`useUserTimezone` 仅依赖 `[userId]`，离线挂载立即发送 `PATCH /im/v1/me/timezone` 且联网拿到 `accessToken` 后不会补报。
  - 同时，`design.md:88` 未明确 `authFetch` 拦截 `offline_cached && !accessToken` 时的契约（是返回合成 `503` JSON `Response` 还是抛错；注意 `auth-fetch.ts:24-25` 约定不抛错以便调用方处理，且不能走 `401` 路径，否则会进入 `forceRefreshSession()` 因 `!accessToken` 直接返回 `signed_out`（`auth-session.ts:227`））。
- **未修后果**：离线冷启动挂载 `<App />` 时仍会并发触发一连串失败请求并污染共享 `["chat", "conversations"]` 查询状态，且缓存列表中的真人头像在恢复联网后长期无法自动恢复显示。

#### `R1-C2` [CRITICAL] `LoginPage` 与 `PublicHomePage` 的恢复失败与 `offline_cached` 路径存在切服入口缺失和路由错配

- **位置**：`docs/changes/feat-859-desktop-offline-resilience/design.md` Key Decision 5（L102–103）、§2（L170–174）、Milestones M1（L258）。
- **证据**：
  - `design.md:173` 写明：`PublicHomePage`（`/`）在 `desktop && !user && hydrationError` 时跳转 `/login`（保留完整登录框架与切服栏）。
  - 核查 `src/IM/frontend/src/features/auth/login-page.tsx:108-155`：`LoginPage` 在 `!signOut && !hydrated` 时于 L108–125 提前返回，仅渲染 `<AuthAlert>` 和手动刷新按钮，**位于 L155 的 `<DesktopServerBar />` 根本不会渲染**，且无 `online` 自动重试。
  - 当 Desktop 在 `sessions.json` 存在旧会话但无 `cached_user` 且 `localStorage` 为空（例如从 `2.5.0` 升级后首次离线启动、或缓存被清理）时，`handle_im_auth_refresh` 代理上游返回 `503` → `hydrationError = true` → `/` 跳转 `/login` → 落入 L108–124 分支，用户既看不到当前服务地址，也没有「切换服务」入口，直接违背 `spec.md:53,137` 与 `specs/im/desktop-client.md:15`。
  - Web 端直接打开 `/login` 遇断网时，同样落入 `login-page.tsx:108-124` 的旧恢复块，未复用 `<AuthRecoveryScreen>`，缺少联网自动重试。
  - 当 Desktop 完全无已存会话（`hasStoredSession === false`）且断网启动时，`apps/desktop/src/host_server.rs:1985-1987` 本地返回 `401` → 跳转 `/login` 呈现表单与 `<DesktopServerBar />`，此时由 `useAuthConfig`（`use-auth-config.ts:52-60`）报错 `configError`，但 `useAuthConfig` 目前也不监听 `online` 自动恢复。
  - 此外，`login-page.tsx:126` 判定 `if (!signOut && !loginSubmitted.current && user && accessToken)` 才自动跳转 `/chat`；若用户处于 `offline_cached`（`user !== null, accessToken === null`）访问 `/login`，将被误留登录表单页而非进入 `/chat` 或 `/membership`。
- **未修后果**：Desktop 用户在离线恢复失败时被困在无切服入口的页面（被失效服务地址卡死），且 `/login` 在未登录断网与 `offline_cached` 两条路径下均与 `spec.md` 场景 3/5 契约偏离。

#### `R1-C3` [CRITICAL] `specs/im/auth-tenancy.md` 与 `specs/im/desktop-client.md` delta-spec 遗漏 17 条仍适用的既有 Scenario

- **位置**：`docs/changes/feat-859-desktop-offline-resilience/specs/im/auth-tenancy.md`（L6–26）、`docs/changes/feat-859-desktop-offline-resilience/specs/im/desktop-client.md`（L6–15）。
- **证据**：
  - 按本仓 `MODIFIED Requirements` 整块替换归并规范（对照 `docs/changes/archive/feat-852-observer-quiet-reporting/specs/im/desktop-client.md` 与 `docs/changes/archive/feat-854-auth-oauth-email-recovery/specs/im/auth-tenancy.md`），修改既有 Requirement 时必须保留该 Requirement 下全部仍然适用的 Scenario。
  - `specs/im/auth-tenancy.md` 锚定 `docs/specs/im/auth-tenancy.md:12-77`（原含 14 条 Scenario），但仅保留了 2 条既有 Scenario 并新增 1 条，**遗漏其余 12 条仍适用 Scenario**（L16–44 的注册/登录/程序 refresh/保留身份/公司资格/第三方账号/并发登出重启，以及 L56–77 的 30 天滚动续期/跨站边界/续期响应丢失/重启失效/旧 JWT Cookie 升级）。
  - `specs/im/desktop-client.md` 锚定 `docs/specs/im/desktop-client.md:105-136`（原含 6 条 Scenario），但仅保留了 1 条既有 Scenario，**遗漏其余 5 条仍适用 Scenario**（L107–126 的主窗口原生通知、只读观察不通知、不叠加 InAppToast、公网 HTTPS 与外部唤起切服确认，以及 L132–135 的聊天附件传输中断与大文本预览）。
- **未修后果**：交付阶段按 delta-spec 归并回 canonical specs 时将误删 17 条有效契约 Scenario，造成规范大面积回退。

#### `R1-W1` [WARNING] 侧栏 `personalAgent` 5 秒轮询在短暂闪断时仍会弹出「个人助手暂不可用 · 重试」，未覆盖原图 1 与场景 1

- **位置**：`docs/changes/feat-859-desktop-offline-resilience/design.md` §3 `ChatWorkspacePage` 接线（L184–190），对应 `spec.md` 原始需求附图 1（L11）与场景 1（L59–63）。
- **证据**：
  - `src/IM/frontend/src/features/chat/chat-workspace-page.tsx:408` 对 `personalAgent` 设置了 `retry: false` 且页面可见时每 5 秒轮询一次（`refetchInterval: () => document.visibilityState === 'visible' ? 5000 : false`）。
  - `chat-workspace-page.tsx:1835-1837` 渲染逻辑为：`{personalAgent.isError && <div className="pa-entry pa-notice">个人助手暂不可用 · 重试</div>}` 与 `{personalAgent.data !== undefined && <PersonalAgentEntry ... />}` 并列显示，**没有判断 `personalAgent.data === undefined`**。
  - 因此在已在线正常使用期间，只要发生 1–2 秒短暂闪断且恰逢 5s 轮询（仍在 WS 5s 静默宽限期内），`personalAgent.isError` 会立刻置真，在侧栏顶部弹出「个人助手暂不可用 · 重试」——这正是 `spec.md:11` 用户附图 1 反馈的两个症状之一。`design.md` 仅按 `isOnlineAuth` 门控查询，并未修复已有 `personalAgent.data` 时的错误横幅闪烁问题。
- **未修后果**：1–2 秒网络抖动期间虽然顶部 WS 横幅静默了，但左侧栏仍频繁闪出「个人助手暂不可用 · 重试」，直接破坏场景 1「整个过程界面不闪烁…用户几乎无感知」的验收目标。

#### `R1-W2` [WARNING] 本地缓存清理在切服、成员状态升级、宿主后台吊销与未登录标签页登出场景下存在误清或漏清

- **位置**：`docs/changes/feat-859-desktop-offline-resilience/design.md` 可复用能力（L35）、§2 `readBootCachedProfile`（L126–129）、§3 `ChatWorkspacePage` 接线（L186–188）。
- **证据**：
  - **漏清（Desktop 宿主后台吊销）**：`design.md:127` 约定 `boot.hasStoredSession === false` 时清理 `im_cached_profile_v1` 并返回 `null`，但未同时清理该账号在 IndexedDB 中的 `chat_snapshots`（当后台通知守护进程在主窗口关闭期间遇 401 清掉 `sessions.json` 时，IndexedDB 列表快照将残留）。
  - **漏清（冷启动/未水合标签页收到登出）**：`src/IM/frontend/src/app/providers.tsx:68-77` 仅在 `previousUserId !== null` 时按账号清理。若某标签页停留在 `/login`（`previousUserId === null`）收到 `BroadcastChannel` `"logout"` 或执行 `logout()`，仅依赖 `AppProviders` 的 `previousUserId !== null` 分支会漏清 `im_cached_profile_v1` 与 `chat_snapshots`。
  - **误清（成员状态升级）**：`app/providers.tsx:68` 在 `previousMembership !== state.user?.membership_status` 时也会触发（例如个人空间用户申请加入团队 `none → pending` 或获批 `pending → active`，此时 `previousUserId === nextUserId && accountEnabled(state.user)` 仍为真）。若把 `clearCachedProfile()` 无条件挂入该分支，会清掉当前有效在线用户的资料快照。
  - **误清（Desktop 切服 S1 → S2）**：`src/IM/frontend/src/desktop/desktop-server-bar.tsx:52-59` 与 `desktop-server-switch-modal.tsx:89-96` 先调用 `useAuthStore.getState().clear()` 再调用 `updateDesktopBootContext({ imOrigin: updated.im_origin })`。`clear()` 执行时 `desktopScopedKey()` 仍指向 S1，若 `clear()`/`AppProviders` 无条件删除当前 origin 的持久化快照，切换服务会误删原服务 S1 的本地列表缓存（而 `host_server.rs:961` 与 `specs/im/desktop-client.md:12` 均要求切服保留原服务会话与隔离数据，仅在退登/切号/撤权时清除）。
  - **竞态（IDB 晚到覆盖在线同步）**：`design.md:186` 仅说明挂载时若无内存数据则异步读 IDB 灌入 QueryClient；若未在 `await loadChatListCache(selfUserId)` 返回后**再次检查** `queryClient.getQueryData(key) === undefined` 及 `useAuthStore.getState().user?.id === selfUserId`，联网正常启动时较慢的 IDB 读取可能把已返回的服务端最新列表覆写回旧快照。
- **未修后果**：出现后台撤权后 IDB 残留、成员升级丢失离线资料快照、Desktop 切服误删原服务缓存，或正常联网启动时列表被旧缓存倒灌。

#### `R1-W3` [WARNING] `UserStreamRuntime` 5 秒宽限期定时器与 `offline_cached` 后台重连循环的生命周期边界未收口

- **位置**：`docs/changes/feat-859-desktop-offline-resilience/design.md` Key Decision 2（L88）、§2（L130–168）、§4 `user-stream-runtime.ts`（L193–197）。
- **证据**：
  - `src/IM/frontend/src/realtime/user-stream/user-stream-runtime.ts:318` 在每次 `beginConnection()` 开头调用 `clearTimers()`。若将 `graceTimer` 放进 `clearTimers()`，1s 后的首次重连就会清掉 5s 宽限期定时器；一旦 `beginConnection()` 在 `ensureSession()` 或 `sync()`（最多 10s 超时）中挂起，宽限期永远不会按时触发顶部状态条。设计须明确 `graceTimer` 与 `disconnectedSince` 跨重连尝试存活（仅在 `onopen`、`cooldown` 或 `invalidateConnection()` 时清除），且 `graceTimer` 到期时若当前正在尝试连接（`retryTimer === null`），`retryAt` 应安全回退为 `pendingRetryAt ?? Date.now()`。
  - `design.md:151` 规定 `refreshTokens()` 返回 `401 / 403` 时清缓存退回 `/login`，但现网 `src/IM/frontend/src/features/auth/auth-session.ts:185` 仅判断 `error.status === 401`（不含 `403`）。
  - `design.md:88,156` 在 `auth-store.ts`/`auth-session.ts` 引入模块级 `offline_cached` 指数退避重连定时器（2s→30s）与 `window` `online` / `document` `visibilitychange` 监听，但未写明：① `offline_cached` 时 `hydrated` 的取值（须为 `true` 避免 `RequireAuth`/`PublicHomePage` 重复触发 `hydrate()`）；② `setSession()`、`clear()`、`logout()` 与 `revision` 变更时取消该定时器并解绑全局事件监听（防止登出后继续轮询及污染单测隔离）；③ 联网刷新返回 `200` 但 `!accountEnabled(user)`（停用/待审批）时不写入或立即清理 `cached-profile` 与 `chat_snapshots`。
- **未修后果**：慢断网场景下 5s 断连提示延迟到 10s+ 才出现；`403` 凭据拒绝陷入无限重试而非清理退登；退登或单测清理后后台 `refresh` 定时器与全局事件监听泄漏。

#### `R1-W4` [WARNING] Runbook 契约测试与构建命令失实，且设计中两处前端类型名与实际契约不符

- **位置**：`docs/changes/feat-859-desktop-offline-resilience/design.md` §3（L179–180）、Runbook for Reviewer（L249）、Milestones M1（L258）。
- **证据**：
  - `design.md:249` 给出 `npx vitest run tests/contract/` 作为跨边界契约校验命令。经核实，`tests/contract/` 目录下全部为 Python `pytest` 文件（`test_client_contract_parity.py`、`test_runtime_dependency_contract.py` 等），不存在 Vitest 用例。仓库根 `package.json:12,15` 的实际契约验证与构建命令为：
    - `pnpm --filter @nano/product-contracts build && pnpm --filter @nano/product-contracts typecheck`（必须执行，因为 `src/IM/frontend/package.json:17` 消费 `@nano/product-contracts/lib/*.{js,d.ts}` 导出产物）；
    - `pnpm run check:client-contracts`（执行 `tsx scripts/generate-client-contracts.ts --check && tsx scripts/generate-desktop-http.ts --check`）；
    - `pnpm test packages/product-contracts` 与 `pytest tests/contract/`。
  - `design.md:179` 引用了 `Conversation.updated_at`，`design.md:180` 引用了 `PersonalAgentResponse`；核查 `packages/product-contracts/src/im-chat-http.ts:26-36` 与 `src/IM/frontend/src/features/personal-agent/personal-agent-api.ts:5`，`Conversation` 无 `updated_at` 字段（应按 `last_message_at ?? created_at` 排序），个人助手状态类型为 `PersonalAgentState`。
- **未修后果**：下游 worker/reviewer 按 Runbook 执行会漏跑真实契约门禁或因未重编 `@nano/product-contracts` 导致前端类型检查报找不到新字段。

### Recommendations

- **`R1-R1`**：`<AuthRecoveryScreen>` 渲染 `<AuthPageFrame>` 时建议传入 `intent="login"`（而非默认的 `"membership"`），以继承 `src/IM/frontend/src/features/auth/auth-page.css:265-316` 中针对 Desktop 紧凑/缩放视口（`max-height: 719px` 或 `max-width: 767px`）的单栏自适应样式，避免小窗下切服栏与重试按钮发生挤压或溢出。
- **`R1-R2`**：`scripts/render-desktop-local.ts:107` 仅生成 `valid_desktop_boot(&Value)` 而无独立的 `valid_cached_user(&Value)` 函数；建议在 `design.md:118` 明确 `inject_desktop_boot_script` 的容错方式（例如先组装带 `cachedUser` 的候选 `payload`，若 `!valid_desktop_boot(&payload)` 则将 `payload["cachedUser"]` 置为 `Value::Null` 后再 `assert!`，或先用 `desktop_http::ProgramSessionUser` 反序列化预检），避免实现时额外修改代码生成器。

### Author Resolutions

- **`R1-C1` (`accepted`)**：已补齐 `<App />` 挂载时全部 6 处全局/壳层远端调用的 `Boolean(user && accessToken)` 门控（`app-shell.tsx`、`avatar-blob-store.ts`、`providers.tsx` `ContactAvatarSource`、`user-menu.tsx`、`user-timezone.ts`、`chat-workspace-page.tsx`），并在 `avatar-blob-store.ts` 引入 `online` 与 `retryRevision` 依赖确保联网后失败头像自动重载；同时在 `design.md` 关键决策 2 与 §2 明确 `authFetch` 拦截 `offline_cached && !accessToken` 时返回合成 `503` JSON `Response`（不抛错、不进入 `401` 路径），并将全部受影响文件补入 M1 范围与退出标准。
- **`R1-C2` (`accepted`)**：在 `design.md` 关键决策 5 与 §2 明确抽出共享 `<AuthRecoveryScreen>`（复用 `<AuthPageFrame intent="login">` 含 `<DesktopServerBar />`、`role="alert"`、主重试按钮与 `online` 自动重试），统一接入 `RequireAuth`、`MembershipPage` 及 `LoginPage` 的 `!signOut && !hydrated && hydrationError` 分支；修正 `LoginPage` L126 在 `offline_cached` 态自动跳转 `/chat` 或 `/membership`；并在 `useAuthConfig` 补充 `error === true` 时的 `window` `online` 自动重试。
- **`R1-C3` (`accepted`)**：已对照 `docs/specs/im/auth-tenancy.md:12-77` 与 `docs/specs/im/desktop-client.md:105-136` 完整补回遗漏的 17 条仍适用既有 Scenario（`specs/im/auth-tenancy.md` 完整保留 14 条既有 + 新增 1 条；`specs/im/desktop-client.md` 完整保留 6 条既有并扩展断网冷启动/未登录恢复条款）。
- **`R1-W1` (`accepted`)**：在 `design.md` 关键决策 4 与 §3 明确 `ChatWorkspacePage` 侧栏 `personalAgent` 5 秒轮询在 `personalAgent.data !== undefined` 时追踪连续失败次数，单次 1–2s 抖动保持静默不闪出「个人助手暂不可用 · 重试」，仅首次冷加载无数据失败或连续失败 `>= 2` 次才展示侧栏重试条，同步纳入 M1 退出标准与 G2 验收。
- **`R1-W2` (`accepted`)**：在 `design.md` 关键决策 3、§2 与 §3 精确拆清缓存生命周期边界：① Desktop `boot.hasStoredSession === false` 同时清理 `im_cached_profile_v1` 与当前 origin 的 `chat_snapshots`（`forgetAllOriginChatListCaches()`）；② `useAuthStore.clear(options?: { preservePersistence?: boolean })` 默认清理持久化快照（含未水合 `/login` 标签页登出兜底），Desktop 切服（`desktop-server-bar.tsx`、`desktop-server-switch-modal.tsx`）传 `{ preservePersistence: true }` 保留原服务缓存；③ `AppProviders` 成员状态升级（`previousUserId === nextUserId && accountEnabled(user)`）不清理本地持久化快照；④ `ChatWorkspacePage` 异步读 IDB `await` 后二次复检 `!disposed && userId === selfUserId && getQueryData(key) === undefined`。
- **`R1-W3` (`accepted`)**：在 `design.md` §2 与 §4 明确收口定时器与鉴权边界：① `UserStreamRuntime` 的 `graceTimer` 与 `disconnectedSince` 独立于 `beginConnection()` 的 `clearTimers()`，仅在 `onopen`、`cooldown` 或 `invalidateConnection()` 重置，宽限期到期时以 `pendingRetryAt ?? Date.now()` 安全回退；② `startRefresh()` 同时将 `401` 与 `403` 视为明确凭据拒绝；③ `offline_cached` 显式设 `hydrated: true`，并在 `setSession()`、`clear()`、`logout()` 与 `revision` 变更时取消后台退避定时器并解绑全局 `online`/`visibilitychange` 监听；④ `refresh` 返回 `200` 但 `!accountEnabled(user)` 时不写入并清理 `cached-profile` 与 `chat_snapshots`。
- **`R1-W4` (`accepted`)**：已将 `design.md` Runbook 修正为仓内真实契约命令（`pnpm --filter @nano/product-contracts build && pnpm --filter @nano/product-contracts typecheck && pnpm run check:client-contracts && pnpm test packages/product-contracts` 与 `pytest -m "not e2e" -q tests/contract/`），并将正文中类型名修正为 `last_message_at ?? created_at` 与 `PersonalAgentState`。
- **`R1-R1` (`accepted`)**：`<AuthRecoveryScreen>` 采用 `<AuthPageFrame intent="login">` 继承 Desktop 紧凑视口样式（`design.md` §2）。
- **`R1-R2` (`accepted`)**：`inject_desktop_boot_script` 采用组装候选 `payload` 后用 `generated_desktop_local::valid_desktop_boot(&payload)` 预检、失败则回退 `payload["cachedUser"] = Value::Null` 再 `assert!` 的方式，不改动代码生成器（`design.md` §1）。

## Round 2

### Metadata

- **reviewer**: `change-design-reviewer` (independent subagent, Antigravity)
- **target**: `docs/changes/feat-859-desktop-offline-resilience/{design.md,specs/im/{auth-tenancy,desktop-client}.md}`
- **review_mode**: `delta`
- **mode_reason**: 本轮仅修订 `design.md` 及两份 delta-spec 以闭环 Round 1 全部 7 项问题与 2 项建议，需求（`spec.md`）、整体架构边界、单 M1 拆分与 `specs/im/web-chat-ux.md` 均未变化；按 `delta` 模式核实全部历史问题闭环及新增设计细节（全局门控、`clear(options)`、`AuthRecoveryScreen`、PA 轮询降噪、定时器回收、Runbook 命令与两份 delta-spec 恢复项）并检查波及影响。
- **started_at**: `2026-12-03T19:54:41+09:00`
- **completed_at**: `2026-12-03T19:55:35+09:00`
- **duration**: `54s`

### Verdict

**Approved** — `0 CRITICAL` / `0 WARNING`

### Coverage 与证据

- **本轮变化与波及核实**：
  - **壳层/全局在线门控与 `authFetch` 契约**：核实 `design.md` 关键决策 2（L89–92）、§2（L143–145, L186–192）与 M1 范围（L291）已覆盖全部 6 处 `<App />` 远端请求方，并对照 `src/IM/frontend/src/features/settings/agents/agent-create-queries.ts:5-15` 核实 `createNodesQuery` 无自带 `enabled` 属性，可安全展开为 `{ ...createNodesQuery, enabled: Boolean(user && accessToken) }`；`authFetch` 合成 `503` JSON `Response` 契约、`forceRefreshSession()` 放宽条件及 `avatar-blob-store.ts` 的 `online` + `retryRevision` 依赖均已闭合。
  - **恢复页与 `/login` 路径**：核实 `design.md` 关键决策 5（L106–107）与 §2（L193–199）已用共享 `<AuthRecoveryScreen>`（复用 `<AuthPageFrame intent="login">` + `<DesktopServerBar />` + `online` 自动重试）统一收口 `RequireAuth`、`MembershipPage` 及 `LoginPage` 的 `!signOut && !hydrated && hydrationError` 分支，补齐 `LoginPage` L126 `offline_cached` 重定向与 `useAuthConfig` 联网自动重试。
  - **缓存生命周期、PA 轮询降噪与定时器边界**：核实 `design.md` 关键决策 3–4（L94–104）、§2（L130–142）、§3（L205–217）与 §4（L221–230）已闭合全部边界，包括 `hasStoredSession === false` 连带清理 `forgetAllOriginChatListCaches()`、`clear({ preservePersistence: true })` 保护 Desktop 切服、成员状态升级不误清快照、IDB `await` 后二次复检、PA `personalAgent.data !== undefined` 时连续失败 `>= 2` 次才展示侧栏重试条、`graceTimer` 独立于 `beginConnection()` 的 `clearTimers()`、`401/403` 一致拒绝、`offline_cached` `hydrated: true` 及后台恢复定时器/监听回收。
  - **Delta-Spec 完整性**：经脚本对照 canonical specs 逐条核验：`specs/im/auth-tenancy.md` 完整保留原 Requirement 全部 14 条既有 Scenario（0 遗漏）+ 新增 1 条（共 15 条）；`specs/im/desktop-client.md` 完整保留原 Requirement 全部 6 条既有 Scenario（0 遗漏）。
  - **Runbook、类型名与宿主预检**：核实 `design.md:118, 123, 205-206, 278-282, 291` 已修正 `@nano/product-contracts` 构建/类型/契约测试与 `pytest -m "not e2e" -q tests/contract/` 命令、修正 `last_message_at ?? created_at` 与 `PersonalAgentState` 类型引用，并采纳 `R1-R1` / `R1-R2`。
- **未受影响项**：
  - `spec.md` 需求覆盖与非目标、`specs/im/web-chat-ux.md`、`docs/specs/im/spec.md` `no spec delta`、跨包依赖边界（不触及 DSH/Node/IM Server）、原型边界判断（无需 `prototype.html`）、五端对齐矩阵结构、无一次性部署迁移及单 M1 拆分均未变化 — `retained_from: Round 1`（原审查证据继续有效）。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮证据 | 状态 |
|---|---|---|---|
| `R1-C1` | 补齐 6 处全局/壳层 `accessToken` 门控、`avatar-blob-store` `online`+`retryRevision` 重载及 `authFetch` 合成 503 契约，补全 M1 范围 | `design.md` L89–92、L143–145、L186–192、L291；核实 `agent-create-queries.ts:5-15` 兼容 `{ ...createNodesQuery, enabled }` | `closed` |
| `R1-C2` | 抽出共享 `<AuthRecoveryScreen>`（`intent="login"` + `DesktopServerBar` + `online` 自动重试）覆盖 `RequireAuth`/`MembershipPage`/`LoginPage`，修正 `LoginPage` `offline_cached` 跳转与 `useAuthConfig` `online` 重试 | `design.md` L106–107、L193–199、L291 | `closed` |
| `R1-C3` | 对照 canonical specs 完整恢复 `auth-tenancy.md`（14 既有 + 1 新增）与 `desktop-client.md`（6 既有）全部仍适用 Scenario | 脚本比对 `docs/specs/im/{auth-tenancy,desktop-client}.md` 与两份 delta-spec，`missing = []`（`14 -> 15`、`6 -> 6`） | `closed` |
| `R1-W1` | `ChatWorkspacePage` 对已有数据的 `personalAgent` 5s 轮询采用连续失败 `>= 2` 次阈值抑制 1–2s 瞬时抖动报错，纳入 M1 退出标准与 G2 验收 | `design.md` L79、L102–104、L214、L247、L291 | `closed` |
| `R1-W2` | 拆清 `hasStoredSession === false` 清 IDB、`clear({ preservePersistence })` 区分切服与退登（含未水合标签页兜底）、成员升级不误清及 IDB `await` 后二次复检 | `design.md` L36、L94–100、L131–142、L209–213、L291 | `closed` |
| `R1-W3` | `graceTimer` 与 `clearTimers()` 解耦及 `pendingRetryAt ?? Date.now()` 回退；`startRefresh()` 覆盖 `401/403`；`offline_cached` 显式 `hydrated: true`、停止控制器与 `!accountEnabled` 清理 | `design.md` L136–139、L157–173、L221–226、L291 | `closed` |
| `R1-W4` | 修正 Runbook 契约构建与测试命令（`@nano/product-contracts`、`check:client-contracts`、`pytest tests/contract/`）及 `last_message_at ?? created_at` / `PersonalAgentState` 类型名 | `design.md` L118、L205–206、L278–282、L291 | `closed` |

### Issues

无。

### Recommendations

无。
