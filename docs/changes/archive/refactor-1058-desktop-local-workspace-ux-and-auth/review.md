# refactor-1058-desktop-local-workspace-ux-and-auth: Review

## 范围与版本

- 本次问题与需求/设计位置：[motivation.md](motivation.md)、[design.md](design.md)、[design-review.md](design-review.md)、[specs/im/desktop-client.md](specs/im/desktop-client.md)
- 实际 `executed_base` / `validated_at`：`a8b1ead5273c9b94e2145a3faffb164aeec393c6` / `b9311004f542a4f32bee34ac3e129058b3d00ce8`
- 最终 `effective_base` / `effective_through` 与保留依据：`a8b1ead5273c9b94e2145a3faffb164aeec393c6` / 当前分支 HEAD（受审提交 `b9311004f542a4f32bee34ac3e129058b3d00ce8` 之后仅在 `authenticate_local_session_caller` 补充“本地 `sessions.by_origin[storage_key]` 尚未写入但请求显式携带 `Authorization: Bearer` 时回退 `authenticate_at` 实时身份核验并复核 `context_epoch`”的窄兼容分支，本地会话存在时的零 IM 往返离线行为与未登录 `401` 语义不变，且已补跑全部 98 项常规单测、2 项 `--ignored` 端到端协议契约单测与 Windows 交叉检查通过）
- 整体结论：`Approved`

## 审查结果

| 审查项 / 编组 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| G1 纯本地工作区安全边界、离线端到端闭环与零按钮路径交互审查 | `change-code-review`（`pr-reviewer-ui`，独立审查，full） | `pass` | 受审版本 `b9311004f542a4f32bee34ac3e129058b3d00ce8`：`apps/desktop/src/host_server.rs` 通过 `authenticate_local_session_caller` 在零远端 IM 网络往返下对 `local-node/inspect` 与 `workspace/{open,file-meta,file-read}` 严格落实同源能力 Cookie、`host_config -> sessions` 锁序、当前工作区有效登录会话 `owner_id` 与 `membership_status == "active"` 校验、`context_epoch` 复核、`ResolveWorkspace` + Rust 二次 `canonicalize` 边界、可执行脚本直开拦截及沙箱 HTML 预览票据（保留 `apps/im-server` 兼容路由）；前端 `auth-fetch.ts`、`use-desktop-local-agents.ts` 与 `artifact-context.tsx` 打通 `offline_cached` 离线直读且保持重连标签稳定、登出即清空；全部 5 处前端入口（`DesktopWorkspaceFileLink`、`native-tool-detail.tsx`、`tool-detail-renderers.tsx`、`agent-work-presenters.tsx`、`sidebar-agent-work-view.tsx`）彻底移除行内三按钮与尾部图标并保留工作台顶栏操作与独立设置页安全回退；Rust 单测（98/98）、Windows GNU 检查、前端 Vitest 与构建及契约单测（18/18）全部通过 |
| 长期契约增量核对（`corrected-delta`: `docs/specs/im/desktop-client.md`） | `change-code-review`（`pr-reviewer-ui`，独立审查，full） | `aligned` | `docs/specs/im/desktop-client.md` 已与审批通过的 `specs/im/desktop-client.md` 精确归并（更新 `> 对齐: refactor-1058`，Requirement 总数保持 `22` 不变），准确刻画纯本地零远端 IM 往返鉴权、`offline_cached` 离线可用及零行内附加按钮/零尾部图标的路径直点交互；`docs_check.py`、`check_platform_parity.py` 与 `check_desktop_acceptance.py`（涉及操作 无）全部通过 |

## Findings 与关闭

无存活 findings（0 CRITICAL, 0 WARNING）。Gate 2 设计审查提出的两条可选建议（`R1-R1` 仅包裹路径字符串本身并保持标签/行号元数据无下划线及长路径折行；`R1-R2` 新增测试文件 `< 400` 行软上限及桌面验收检查）均已在 M1 实现中完整采纳并经独立代码审查核实通过。

## 流程收口

- 重要目标和关键设计覆盖：`motivation.md` 全部目标与不变性场景及 `design.md` 关键决策（纯本地零 IM 网络往返工作区与本机节点探测鉴权、`offline_cached` 端到端闭环与重连标签保持、聊天 `file://` 与全部工具/工作详情零按钮零尾部图标直点体验、向后兼容保留 `apps/im-server` 路由及契约归并）均已完整实现并经独立审查核实。
- 开放问题：无
- 最终 delta 校对：`aligned`（`docs/specs/im/desktop-client.md` 已完成归并并通过 `./scripts/docs-check` 校验）。
- 版本变化后保留 / 补验的判断与依据：针对 CI `Desktop wire contracts` 发现的无宿主持久化会话纯 Bearer 调用场景，在 `authenticate_local_session_caller` 补充 `sessions.by_origin[storage_key]` 缺失且存在 Bearer 头时的 `authenticate_at` 回退与 `context_epoch` 复核，补跑 `cargo test --locked --lib`（98/98）、`cargo test --locked --lib -- --ignored`（2/2，含 `desktop_node_cli_pipe_and_web_boot_roundtrip`）与 Windows `x86_64-pc-windows-gnu` 检查全部通过，其余前端与契约代码未变，独立审查结论完整有效。
- 关键旅程录屏 / 视觉核验：真实构建产物 AFTER 画面（零行内三按钮、零尾部文件夹图标，聊天 `file://` 链接与工具卡片路径直点打开右侧工作台）已交由用户视觉验收通过，随后已清理本地未跟踪 `src/IM/frontend/dist/` 构建产物。
- 测试资源回收结果：Rust 临时编译目录 `/tmp/cargo-target-desk-ux`、`windows-schema.json`、前端临时 `dist/`/`node_modules` 及单测临时目录/回环端口均已完整回收，已合入的前序 PR #841 worktree 已清理；当前 worktree `.worktrees/refactor-1058-desktop-local-workspace-ux-and-auth` 按规范保留待 PR 合入后清理。
- 交付范围与剩余事项：本变更单元全部范围已完成归档收口，无遗留事项。
