# refactor-1058: Desktop 本机工作区纯本地鉴权与极简零按钮路径直点体验 — 设计评审

## Round 1

- **Reviewer**: `pr-reviewer-ui` (`change-design-reviewer`)
- **Target**: `docs/changes/refactor-1058-desktop-local-workspace-ux-and-auth/{motivation.md,design.md,specs/im/desktop-client.md}` @ `fa6d84a4ffe2d522fc2d46e741817cf232a38eb9`
- **review_mode**: `full`
- **mode_reason**: R1 首次独立设计评审，完整核对桌面宿主纯本地工作区安全边界、离线端到端闭环、全部前端路径渲染入口、与在途 PR #841 隔离边界、五端对齐矩阵、审查安排及 delta-spec。
- **started_at**: `2026-12-21T17:32:30+09:00`
- **completed_at**: `2026-12-21T17:36:15+09:00`
- **duration**: `3m45s`

### Verdict

Approved (0 CRITICAL, 0 WARNING)

### Coverage 与证据

1. **宿主安全边界与离线端到端链路核实**：对照 `apps/desktop/src/config.rs:1166-1180`（`StoredSessionEntry { user_id, owner_id, cached_user, ... }`）、`apps/desktop/src/host_server.rs:849-990, 2598-2605, 3273-3355, 3660-3745, 4685-4785, 5411-5430` 以及前端 `src/IM/frontend/src/features/auth/auth-fetch.ts:83-103`、`src/IM/frontend/src/desktop/use-desktop-local-agents.ts:15-37` 与 `src/IM/frontend/src/features/chat/artifacts/artifact-context.tsx` 逐处核实：`authenticate_local_session_caller` 同时接管 `handle_local_inspect`、`handle_workspace_open` 与 `authorize_and_resolve_workspace_read`，消除 `WORKSPACE_AUTHORIZE`、`IM_ME` 与 `lan::check` 远端往返，同时完整保留 `verify_capability_guard`（同源 + `crewden_desktop_cap`）、活跃 `context_epoch`、`sessions.by_origin[storage_key]` 非空会话与 `membership_status == "active"` 核验（`clear_auth_session_for_origin` 登出立即清零）、`ResolveWorkspace` `owner_id` 归属与 `realpath` 包含关系、可执行脚本 `open` 拦截、Rust 二次 `fs::canonicalize` + `is_file()` 以及沙箱 HTML 预览票据；前端 `authFetch` 精细白名单放行 4 个纯本地回环路径并稳定 `ArtifactWorkspaceProvider` `accountKey`，端到端覆盖 `offline_cached` 离线态；`apps/im-server` 原 `workspace/authorize` 路由保持不动以向后兼容旧版桌面二进制，且修改区间与在途 PR #841（`spawn_blocking` 尾部 `\\?\` 剥离）无行级冲突。
2. **全部前端入口与克制体验核实**：全仓检索 `WorkspacePathActions` 确认全部 5 个源码入口（`workspace-path-actions.tsx:35,45,48,221`、`native-tool-detail.tsx:44,48,53,66`、`tool-detail-renderers.tsx:129,162,280,360,418,502,534`、`agent-work-presenters.tsx:159`、`sidebar-agent-work-view.tsx:684`）均已纳入方案范围且均位于已展开详情区（无嵌套 `<button>` 结构冲突）；移除行内三按钮与尾部图标、改由链接/路径文本本身直点打开右侧 `ArtifactContentView`（保留工作台顶栏定位/打开与独立设置页回退），直接兑现用户“零按钮、零尾部图标”的交互要求。
3. **五端对齐矩阵、审查安排与 delta-spec**：`## 五端对齐矩阵`（`Web`、`Desktop (macOS)`、`Desktop (Windows)` 为 `native-sync`，`iOS` 与 `Node` 为 `platform-exempt`）通过 `check_platform_parity.py`；`specs/im/desktop-client.md` 精确锚定既有 Requirement 与 Scenario 标题（Requirement 数保持 `22` 不变），259 份受管 Markdown 通过 `docs_check.py`。

### 历史问题闭环

无（R1 首轮评审）。

### Issues

无（0 CRITICAL, 0 WARNING）。

### Recommendations

- **`R1-R1`（可选前端排版与命中范围细节，不阻断）**：在 `tool-detail-renderers.tsx` 的组合文案处（如 `ReadCard` 的 `path · 行号范围`、`AgentCard` 的 `结果文件`、`WorkflowCard` 的 `scriptPath` 字段），建议仅将路径字符串本身包裹在 `<WorkspacePathLink />` 内，保持前后标签/行号元数据为普通文本不带下划线；同时为 `.desktop-workspace-path-link` 设置 `text-align: left; word-break: break-all;`，防止深层绝对路径在窄工具卡片或右侧栏 Work 面板内横向撑破容器。
- **`R1-R2`（可选 CI 门禁防踩坑提示，不阻断）**：M1 新增或拆分测试文件时注意单文件 `< 400` 行软上限（`tests/contract/test_test_naming_and_size_contract.py::test_new_test_files_under_400_lines`），并在提交前实跑 `python3 scripts/check_desktop_acceptance.py --base-ref origin/develop --head-sha HEAD` 核实是否命中 `ACTION_PATTERNS` 桌面操作范围。

### Author Resolutions

- **`R1-R1` 已采纳**：在 `tool-detail-renderers.tsx`（`ReadCard`、`WriteCard`、`AgentCard`、`WorkflowCard` 等组合行）仅将路径字符串本身包裹在 `<WorkspacePathLink />` 内，保持标签与行号/字节元数据为无下划线普通文本；并在 `.desktop-workspace-path-link` 上设置 `text-align: left; word-break: break-all; overflow-wrap: anywhere;`。
- **`R1-R2` 已采纳**：新增离线与零按钮交互测试文件严格控制在 `< 400` 行以内，并在提交前执行 `test_test_naming_and_size_contract.py` 与 `check_desktop_acceptance.py` 校验。
