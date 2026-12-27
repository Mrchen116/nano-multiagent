# refactor-1058: Desktop 本机工作区纯本地鉴权与极简零按钮路径直点体验 — 技术方案

> 对齐: motivation.md v1

## Changelog

## 现状分析

### 涉及范围

- `apps/desktop/src/host_server.rs`：承载 `/desktop/v1/workspace/open`（`handle_workspace_open`）、`/desktop/v1/workspace/file-meta` 与 `/desktop/v1/workspace/file-read`（共用 `authorize_and_resolve_workspace_read`）、`/desktop/v1/workspace/html-preview`（`handle_workspace_html_preview`）以及 `/desktop/v1/local-node/inspect`（`handle_local_inspect`）。当前除能力 Cookie 与 `local-admin` 本地校验外，还串行调用 `authenticate_caller`（`lan::check` + `GET /im/v1/auth/me`）及 `desktop_http::WORKSPACE_AUTHORIZE`（`POST /im/v1/agents/:agent_id/workspace/authorize`）。
- `src/IM/frontend/src/features/auth/auth-fetch.ts`、`src/IM/frontend/src/desktop/use-desktop-local-agents.ts`、`src/IM/frontend/src/features/chat/artifacts/artifact-context.tsx`：分别负责前端统一请求封装、本机受管节点归属 Agent 映射缓存以及右侧 Artifact 工作台按账号隔离状态。当前在 `sessionMode === "offline_cached"` 且 `accessToken === null` 时会短路返回合成 `503`、停用 `local-node/inspect` 查询，并在重连获发 `accessToken` 时因 `accountKey` 跳变清空已打开的本地文件标签。
- `src/IM/frontend/src/desktop/workspace-path-actions.tsx` 及四处工具/Work 渲染入口（`native-tool-detail.tsx`、`tool-detail-renderers.tsx`、`agent-work-presenters.tsx`、`sidebar-agent-work-view.tsx`）与样式（`desktop.css`、`sidebar-agent-work.css`）：当前通过 `WorkspacePathActions` 在每条路径或 `file://` 链接旁渲染 `预览`、`打开文件`、`在 Finder/资源管理器中显示` 三个按钮。

### 既有约束

- **跨包与宿主安全红线（`AGENTS.md` / `SPEC.md`）**：回环 HTTP 端点必须继续通过 `verify_capability_guard` 校验同源与 `crewden_desktop_cap` 能力 Cookie，阻断任意外部网页或跨源标签页请求；退出登录、账号切换与服务切换必须通过 `sessions.by_origin` 清理与 `context_epoch` 递增立即使在途操作与 HTML 预览票据失效；本地路径解析必须保持 `owner_id` 归属比对、`realpath` / `fs::canonicalize` 的 `workspace_root` 包含关系以及可执行后缀禁止 `open` 直跑。
- **向后兼容约束**：`apps/im-server` 的 `POST /im/v1/agents/:agent_id/workspace/authorize` 路由及 `packages/product-contracts` 协议定义保留不动，确保尚未升级的旧版 Desktop 客户端继续可用，且不触发无关生成契约漂移。
- **前端克制体验约束**：工具路径行与聊天 `file://` 链接严禁保留行内附加按钮或尾部文件夹图标；Web 浏览器端与远端节点 Agent 的渲染结构与语义保持不变。

### 可复用能力

- **复用 `HostSharedState::sessions.by_origin` 本地会话身份真源（沿用 `read_history` 同款模式）**：`host_server.rs` 在登录、注册、配对、刷新与本机团队自举时均已将 `{ user_id, owner_id, cached_user, ... }` 持久化至 `sessions.by_origin[storage_key]`，并在 `clear_auth_session_for_origin`（退出或远端明确 `401` 吊销）时立即移除该项、递增 `context_epoch` 并清空 `workspace_html_tickets`。直接从该表解析当前 `storage_key` 的本地调用者身份即可在零网络往返下严格区分已登录拥有者、外来账号与未登录态。
- **复用 `apps/node/src/local-admin.ts` 的 `resolveLocalWorkspaceTarget` 与 `inspectConfiguredLocalNode`**：两者本来就是纯本地磁盘/IPC 操作，不发任何远端 IM 请求，已完整实现 `config.value.node.user_id !== input.ownerId`（`403 foreign_owner`）、`agent_id` 归属检查、`realpath` 符号链接越界拦截与 `isBlockedDesktopOpenPath` 可执行文件拦截。
- **复用右侧 `ArtifactContentView` 既有顶栏与空态工具操作**：`artifact-content-view.tsx` 对 `kind: "desktop_workspace"` 标签已在顶部工具栏及目录/受限预览卡片内提供 `artifact-local-refresh`、`artifact-local-reveal`（在 Finder/资源管理器中显示）与受 `blocked_external_open` 保护的 `artifact-local-open-external`（用系统默认应用打开），因此移除聊天与工具行内三按钮不会损失任何操作能力。

### 相关历史

- `feat-999` 与 `bugfix-1008-desktop-system-actions` 引入了右侧 Artifact 工作台本地直读、沙箱 HTML 预览票据及聊天/工具路径旁的 `WorkspacePathActions` 三按钮；
- 在途 PR #841（`bugfix-1047-desktop-windows-paths-splash-and-tray`）在 `host_server.rs` 的 `handle_workspace_open` 与 `authorize_and_resolve_workspace_read` 的 `spawn_blocking` 尾部剥离了 Windows `\\?\` 逐字前缀；本单修改位于这两个函数进入 `spawn_blocking` 之前的鉴权前置段，与 PR #841 行号区间天然隔离，可无冲突自动合入。

## 架构总览

```mermaid
sequenceDiagram
    participant UI as Desktop WebView (Chat / Tool / Work)
    participant AF as authFetch (online & offline_cached)
    participant Host as Desktop Rust Host (127.0.0.1)
    participant Admin as Node local-admin (Disk / Local IPC)

    UI->>AF: GET /desktop/v1/local-node/inspect
    AF->>Host: Loopback fetch (same-origin + crewden_desktop_cap)
    Host->>Host: verify_capability_guard + sessions.by_origin[storage_key]
    Host->>Admin: Inspect(owner_id)
    Admin-->>UI: Managed local agent map (0 IM requests)

    UI->>UI: Click file:// link or WorkspacePathLink
    UI->>AF: POST /desktop/v1/workspace/file-meta & file-read (or /open)
    AF->>Host: Loopback fetch (0 IM round-trip, works offline)
    Host->>Host: verify_capability_guard + context_epoch + local session owner_id
    Host->>Admin: ResolveWorkspace(owner_id, agent_id, path, mode)
    Admin-->>Host: Canonical path inside workspace_root
    Host->>Host: Pre-read fs::canonicalize containment + is_file()
    Host-->>UI: Read-only Artifact preview / OS Finder·Explorer action
```

上述时序展示了去除远端 `WORKSPACE_AUTHORIZE` 与 `/im/v1/auth/me` 往返后，从本机 Agent 识别到点击路径预览/定位的全链路均闭合在本地回环宿主与 `local-admin` 边界内。

## 关键决策

1. **Desktop 本机工作区端点与本机节点 `inspect` 统一采用纯本地宿主会话身份校验，彻底移除远端 `WORKSPACE_AUTHORIZE` 往返。**
   - **理由**：本机工作区文件物理存储在用户当前电脑上，真正的安全边界是：① 防止外部网页跨站调用本地回环宿主（由 `verify_capability_guard` 同源 + `crewden_desktop_cap` 保护）；② 防止未登录、已退出或同机切换为非拥有者账号越权读取原拥有者工作区（由宿主 `sessions.by_origin[storage_key]` 当前有效会话 + `context_epoch` + `local-admin` 的 `owner_id` 匹配保护）；③ 防止符号链接穿越工作区或直接点击执行恶意脚本（由 `ResolveWorkspace` + Rust 读前二次 `fs::canonicalize` + `isBlockedDesktopOpenPath` 保护）。移除远端 IM 往返同时消除了离线不可用与 `open` / `file-meta` 失败策略不一致（`DESK-12`）两类缺陷。
   - **拒绝备选**：仅在网络超时时对 `WORKSPACE_AUTHORIZE` 降级放行（Option B）——在线时仍付出无意义的远端 HTTP 延迟，遇到弱网超时反而比完全断网更慢，且未解决 `authenticate_caller` 本身依赖 `GET /im/v1/auth/me` 与 `lan::check` 的离线阻塞。
   - **风险与缓解**：① 若移除对 `desktop_http::WORKSPACE_AUTHORIZE` 的调用，生成模块 `generated_desktop_http.rs` 中的上游常量在宿主内不再被引用；通过在 `host_server.rs` 的 `pub(crate) mod desktop_http;` 标注 `#[allow(dead_code)]`，既保持零编译警告，又无需改动 `packages/product-contracts` 或 `apps/im-server` 兼容路由；② 当宿主尚未持久化 `sessions.by_origin[storage_key]`（例如仅注入内存 `Authorization: Bearer` 令牌而未经过桌面登录持久化的测试或桥接调用）时，`authenticate_local_session_caller` 在检测到携带 Bearer 头时回退 `authenticate_at` 校验当前 `context_epoch` 下的实时 `IM_ME` 身份（无本地会话且无 Bearer 头仍立即返回 `401`），而在本地持久化会话存在时始终零网络往返直取本地身份。

2. **前端 `authFetch` 仅对纯本地只读/工作区 Desktop 回环路径在 `offline_cached` 下直通，不改变远端 IM 接口的离线快速短路契约。**
   - **理由**：在 `offline_cached` 且无 `accessToken` 时，对 `/desktop/v1/local-node/inspect` 与 `/desktop/v1/workspace/{open,file-meta,file-read}`（仅当 `accountEnabled(user)` 为真时）直接发起同源回环请求，不等待远端 `forceRefreshSession()` 超时也不返回合成 `503`；同时将 `ArtifactWorkspaceProvider` 的 `accountKey` 绑定为 `(accessToken || sessionMode === "offline_cached") ? user?.id : undefined`，保证离线打开的工作台文件标签在网络恢复换取新 `accessToken` 时不会闪烁丢失，而退出登录或换号仍立即清空。
   - **拒绝备选**：对所有 `/desktop/*` 路径一律绕过 `authFetch` 离线守卫——像 `/desktop/v1/attachment/save` 等仍需下载远端受保护 IM 附件的操作在离线时理应维持一致的离线失败语义，精细白名单更安全。

3. **移除 `WorkspacePathActions` 三按钮组件，以零按钮、零尾部图标的 `WorkspacePathLink` 与纯净 `DesktopWorkspaceFileLink` 统一承接直点交互。**
   - **理由**：符合现代桌面 IM 与 IDE 的直觉体验——路径与文件链接本身即入口，点击即在右侧 Artifact 工作台预览（外层调用 `e.stopPropagation()` 避免误触折叠工具卡片），次级系统级动作（Finder/资源管理器定位、默认应用打开）统一收敛在右侧工作台顶栏；当处于无 `ArtifactWorkspaceProvider` 的独立设置 Work 页时，点击自动回退为安全本地 `open`/`reveal` 并仅在异常时展示行内 `role="alert"` 反馈。

## 接口与数据流

1. **Rust 纯本地会话调用者解析（`apps/desktop/src/host_server.rs`）**：
   - 新增内部辅助函数 `authenticate_local_session_caller(state: &HostSharedState, headers: &HeaderMap) -> Result<(String, String, u64, VerifiedAuthIdentity), Response>`：
     1. 调用 `verify_capability_guard(state, headers)?` 与 `require_seed_ready(state)?`（`authorize_and_resolve_workspace_read` 与 `handle_workspace_open` 同步校验活跃 bundle）；
     2. 在同一读锁顺序下读取 `host_config` 的 `(storage_key, runtime_im_origin, context_epoch)` 与 `state.sessions.read().unwrap().by_origin.get(&storage_key)`；
     3. 若当前 `storage_key` 无持久化会话，或 `user_id` / `owner_id` 为空，立即返回 `401 Unauthorized`；若 `cached_user["membership_status"]` 明确存在且不为 `"active"`，返回 `403 Forbidden`；
     4. 返回 `(storage_key, runtime_im_origin, context_epoch, VerifiedAuthIdentity { user_id, owner_id, ... })`，全程零 `lan::check`、零 `IM_ME`、零 `WORKSPACE_AUTHORIZE` 网络请求。
   - `handle_workspace_open`、`authorize_and_resolve_workspace_read` 与 `handle_local_inspect` 均切换为该纯本地校验入口，保留 `ResolveWorkspace` 执行前后的 `context_epoch` 一致性复核、Rust 二次 `fs::canonicalize` 边界校验、`meta.is_file()`、`Cache-Control: no-store`、`X-Content-Type-Options: nosniff` 与沙箱 HTML 预览票据机制。

2. **前端离线直通与零按钮路径组件（`src/IM/frontend/src/`）**：
   - `auth-fetch.ts`：新增 `isOfflineLocalDesktopRequest(apiPath)` 匹配 `/desktop/v1/local-node/inspect`、`/desktop/v1/workspace/open`、`/desktop/v1/workspace/file-meta`、`/desktop/v1/workspace/file-read`；当 `initialSession.sessionMode === "offline_cached" && !initialToken && accountEnabled(initialSession.user) && isOfflineLocalDesktopRequest(apiPath)` 时直接 `return send(null)`。
   - `use-desktop-local-agents.ts`：`enabled` 条件放宽为 `isDesktopClient() && Boolean(user && accountEnabled(user) && (accessToken || sessionMode === "offline_cached"))`。
   - `artifact-context.tsx`：`userId` 选择器更新为 `(s.accessToken || s.sessionMode === "offline_cached") ? s.user?.id : undefined`。
   - `workspace-path-actions.tsx`：
     - 删除三按钮渲染与 `WorkspacePathActions`；
     - 导出 `WorkspacePathLink({ path, agentId, code })`：在非 Desktop、空路径或当前 Agent 不属于 `useDesktopLocalAgentMap()` 时原样返回 `<code>{path}</code>` 或 `<span>{path}</span>`；在本机节点所属 Agent 下返回无边框、无背景胶囊、无尾部图标的行内下划线按钮 `.desktop-workspace-path-link`（`code` 为真时内部保留 `<code>{path}</code>` 单宽字体），点击 `e.stopPropagation()` 后优先 `artifactWorkspace.openArtifact({ kind: "desktop_workspace", ... })`，无 `artifactWorkspace` 时调用 `openDesktopWorkspacePath`（可执行后缀自动传 `action: "reveal"`，其余传 `"open"`）；
     - 简化 `DesktopWorkspaceFileLink`：移除旁侧 `<WorkspacePathActionsInner />`，仅保留单个干净的 `<a className="im-md-link">` 链接与失败时的行内 `role="alert"` 提示。
   - 更新 `native-tool-detail.tsx`、`tool-detail-renderers.tsx`、`agent-work-presenters.tsx`、`sidebar-agent-work-view.tsx` 全部路径展示点改用 `WorkspacePathLink`，移除 `sidebar-agent-work-view.tsx` 底部重复的 `.saw-tool-path-actions` 块，并清理 `desktop.css`（`.desktop-path-row`、`.desktop-path-actions`）与 `sidebar-agent-work.css`（`.saw-tool-path-actions`）死样式。

## 五端对齐矩阵

| 平台 | 处置方式 | 受影响范围与理由 | 下游验证投影 |
|---|---|---|---|
| `Web` | `native-sync` | 共享前端源码移除本机路径三按钮并接入 `WorkspacePathLink` / `offline_cached` 回环分流；普通浏览器下保持纯文本/`<code>` 零按钮不可点击展示 | 前端组件与路由单测、`npm --prefix src/IM/frontend run build` |
| `Desktop (macOS)` | `native-sync` | `apps/desktop/src/host_server.rs` 收敛为纯本地零 IM 往返工作区鉴权与离线会话身份解析，主窗口 WebView 复用零按钮路径直点体验 | `cargo test --locked --lib`、前端桌面单测与构建产物截图核验 |
| `Desktop (Windows)` | `native-sync` | 与 macOS 共享 `host_server.rs` 纯本地鉴权及 WebView 路径直点交互（含 UNC `file://` 与可执行脚本回退定位） | `cargo check --locked --target x86_64-pc-windows-gnu`、`message-pane.test.tsx` Windows UNC 用例 |
| `iOS` | `platform-exempt` | 原生 SwiftUI 客户端不托管桌面本机 Node 文件系统直读或 Finder/Explorer 打开能力，且未修改共享 IM HTTP 契约 | `check_platform_parity.py`、`pnpm check:client-contracts` |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | `apps/node` 的 `local-admin inspect` 与 `resolve-workspace` 本已是纯本地 `owner_id` 与 `realpath` 校验，无需改动代码 | Rust 宿主联调 `local-admin` 单测 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| G1：纯本地工作区安全边界、离线链路、零按钮路径交互与契约校对 | 1. 移除远端 `WORKSPACE_AUTHORIZE` 后，同源能力 Cookie、`context_epoch`、未登录/已退出 `401`、外来拥有者 `403`、`realpath` 越界拒绝、可执行后缀拦截与沙箱 HTML 预览是否严密无漏，且与 PR #841 无合入冲突？<br>2. `offline_cached` 离线态从前端 `authFetch`、`useDesktopLocalAgentMap`、`ArtifactWorkspaceProvider` 到 Rust 宿主本地会话解析是否真正端到端打通？<br>3. 全部 5 处前端入口（`DesktopWorkspaceFileLink`、`native-tool-detail.tsx`、`tool-detail-renderers.tsx`、`agent-work-presenters.tsx`、`sidebar-agent-work-view.tsx`）是否彻底消除行内三按钮与尾部图标，同时保留工作台顶栏定位/打开与设置页独立回退？<br>4. `docs/specs/im/desktop-client.md` 归并结果与实现是否一致？ | `change-code-review`（Stage 4 独立审查） | `cargo test --locked --lib --manifest-path apps/desktop/Cargo.toml`、`cargo check --locked --target x86_64-pc-windows-gnu`、前端 Vitest 定向套件、`npm --prefix src/IM/frontend run build`、`pnpm check:client-contracts`、`pnpm inventory:contracts`、`git merge-tree` 及生产构建画面截图 |

**关键旅程录屏**: 不录：本次重构收敛桌面本机工作区纯本地鉴权并移除本地路径旁冗余的 3 个行内按钮，交付前由更新后的前端构建画面截图交用户直接确认视觉呈现，无需单独录制跨页面视频。

## 契约层增量 (delta-spec)

- `im/desktop-client`: 更新 [`docs/specs/im/desktop-client.md`](../../../specs/im/desktop-client.md) 中 `Requirement: Desktop 对本机节点所属 Agent 提供原生轨迹与工作区文件本地直读，并兼容远端节点与多端同步` 下的场景 `一键在右侧 Artifact 工作台只读预览或在本地打开本机工作区文件与目录`（对应 delta 文件 [`specs/im/desktop-client.md`](specs/im/desktop-client.md)，Requirement 总数保持 `22` 不变）。

## 风险与回退

- **风险 1：退出登录或切换工作区后残留内存凭证导致越权访问本机工作区。**
  - 缓解：不引入任何独立于 `HostSharedState::sessions.by_origin` 的新会话缓存；`clear_auth_session_for_origin` 与工作区切换本就原子清理 `sessions.by_origin`、递增 `context_epoch` 并清空 `workspace_html_tickets`，新增 Rust 回归单测覆盖远端 IM 关闭状态下的本机拥有者直读、退出登录即 `401`、外来账号 `403`、符号链接越界 `403` 与可执行文件 `open` 拒绝。
- **风险 2：工具折叠卡片内点击路径误触外层展开/收起按钮。**
  - 缓解：`WorkspacePathLink` 使用独立 `<button type="button">`（不嵌套在 `<button className="im-work-tool-head">` 标题触发器内，仅位于已展开的详情区域）并在 `onClick` 显式调用 `event.stopPropagation()`。
- **回退方案**：整单还原 `refactor-1058` 提交即可恢复原行为，零持久化数据副作用。

## 一次性部署迁移

无。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 无常驻服务（库单测与前端静态构建） | 无 | 无 | `cargo test --locked --lib --manifest-path apps/desktop/Cargo.toml` 与前端 Vitest / `vite build` 退出码为 `0` |

**Review 驱动方式**: 在专属 worktree 内独立核对 `git diff origin/develop...HEAD`，运行 Rust 桌面宿主库单测（含远端 IM 已关闭条件下的纯本地回环 HTTP 实调测试）、`x86_64-pc-windows-gnu` 类型检查、前端 Vitest 套件（`desktop-workspace.test.tsx`、`artifact-workspace.test.tsx`、`artifact-thread-mobile.test.tsx`、`sidebar-agent-work.test.tsx`、`message-pane.test.tsx`）与 `src/IM/frontend` 生产构建及仓库门禁脚本。

**验收前置**: 无。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| `M1-local-workspace-ux-and-auth` | Desktop 纯本地工作区鉴权、离线直通与零按钮路径直点体验 | 无 | G1 | `apps/desktop/src/host_server.rs`、`src/IM/frontend/src/features/auth/auth-fetch.ts`、`src/IM/frontend/src/desktop/{use-desktop-local-agents.ts,workspace-path-actions.tsx,desktop.css,desktop-workspace.test.tsx}`、`src/IM/frontend/src/features/chat/components/{native-tool-detail.tsx,tool-detail-renderers.tsx,message-pane.test.tsx}`、`src/IM/frontend/src/features/chat/artifacts/{artifact-context.tsx,sidebar-agent-work-view.tsx,sidebar-agent-work.css,artifact-workspace.test.tsx}`、`src/IM/frontend/src/features/settings/agents/agent-work-presenters.tsx`、`docs/specs/im/desktop-client.md` | `[reviewer]` 聊天 `file://` 链接与全部工具/Work 详情路径在 Desktop 本机节点 Agent 下无任何行内附加按钮或尾部图标，点击直接打开右侧 Artifact 工作台预览（独立设置页安全打开/定位），Web 与非本机节点保持纯文本/`<code>`，且远端 IM 离线（`offline_cached`）时端到端可用、未登录/外来账号/越界/可执行直开均被严密拦截；<br>`[worker]` `cargo test --locked --lib`、`cargo check --locked --target x86_64-pc-windows-gnu`、前端相关 Vitest 与 `npm --prefix src/IM/frontend run build`、`pnpm check:client-contracts`、`pnpm inventory:contracts`、`./scripts/docs-check`、`check_platform_parity.py`、`check_desktop_acceptance.py` 及与 `unit/bugfix-1047-desktop-windows-paths-splash-and-tray` 的 `git merge-tree` 无冲突检查全部通过。 |
