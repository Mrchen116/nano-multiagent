# Review: bugfix-1076-windows-startup-progress-and-resident-prompt-preview

- **Verdict**: Approved
- **Reviewed HEAD**: `9208c419df87e9c32e7e3418af8bf43a4ccbb813`
- **Reviewer**: Independent Code Reviewer (`change-code-review`, read-only subagent)

## Verdict Summary

| 审查维度 | Verdict | 说明 |
|---|---|---|
| 总体结论 | `pass` | Round 1 提出的 5 项 Findings（3 high / 1 medium / 1 low）已在 Round 2 全部干净闭合，无残余阻断或高危问题 |
| 需求与根因覆盖 | `aligned` | W1（Solo 180s 硬上限、子进程早退即失败、分阶段进度与 30s 温和安抚 + 次要日志/重试操作）与 A3（常驻 `prompt.preview` 复用、30s 常驻快失败驱逐、180s Windows 冷启动兜底）全部对齐 |
| 常驻 Preview 隔离与并发安全 | `pass` | 常驻 worker 运行于独立 `slot.home`（不锁用户工作区目录或串漏 `.env`），标准/新建预览绕过 `WorkspaceOwner` 与 `hmr.watchConfig` 监听器并保持 `dsh-agent-context` 语义，超时立即终止驱逐并释放槽位，异常退出无缝回退冷启动 |
| Solo 启动状态机与重试并发 | `pass` | `spawn_solo_workspace_startup` 与 `handle_solo_retry` 已加取消围栏与切服/保活进度清理，加载页 `retry-btn` 递增 `ctxSeq` 避免旧轮询回写 |
| Windows 巡检预算端到端对齐 | `pass` | `product-contracts`（150s+30s / 30s resident / 205s node / 210s RPC）、`dsh-integration`、`node`、`channels`、`im-server`、`desktop`（`WINDOWS_INSPECTION_RPC_SECS = 210`）六层完全一致 |
| 契约与 Spec Delta | `no spec delta` | 本单为内部巡检超时预算收紧、常驻 preview 进程复用与 Desktop 加载页 UX 增强，未变更公开产品协议或客户接口 |
| 回归测试充分性 | `pass` | 覆盖 `inspection-timeouts`、`im-proxy-budget`、`resident-prompt-preview`（含无目录污染、新建预览复用、崩溃回退、确定性超时驱逐）、`resident-catalog-and-swr`、`configuration-inspector`、`configuration-inspection-prewarm`、`configuration-inspection-deadlines`、`node-rpc`、`catalog-reads` 及 Desktop Rust 单测 + Splash VM 测试 |

## Review Rounds

1. **Round 1 (`1d2b8680e`) — Changes Requested**:
   - Finding 1 (`high`): 常驻 preview 仍经过 `WorkspaceExtensions.owner()` 为每个 `agentHome`/`isolatedAgentHome` 创建持久化 `WorkspaceOwner` 与 `hmr.watchConfig` 监听器（Windows 下可导致目录锁定与 `EBUSY`）→ 已在 `resident-catalog.ts` / `workspace-tools.ts` / `agent-config.ts` / `index.ts` 为标准与隔离新建预览提供 `directContextOverride` 绕过 `WorkspaceOwner` 与文件监听器，并保留 `dsh-agent-context` 开关语义。
   - Finding 2 (`high`): 常驻 preview worker 以首个请求的 `input.cwd` 启动（Windows 锁定工作区目录且泄漏 `.env`）→ 已改为 `canPromoteResident ? undefined : input.cwd`，隔离在 `slot.home` 中运行。
   - Finding 3 (`high`): `spawn_solo_workspace_startup` 在启动中重试时，已取消的旧任务仍可能写入 `Failed`/`Ready`、执行回滚或重载 webview → 已在锁内重设状态并在关键路径增加 `*cancel_rx.borrow()` 取消围栏。
   - Finding 4 (`medium`): 切服与保活切换路径直接写 `SoloStartupState::Ready` 未清理 `solo_startup_progress`，切回 Solo 未重置进度 → 已统一改用 `set_solo_ready()` 并在切回 Solo 时重置进度。
   - Finding 5 (`low`): 加载页 `retry-btn` 缺少 `ctxSeq += 1`、预调用驱逐失败未记录 `recordOutcome`、超时测试 25ms 依赖环境耗时 → 已全部补齐并改为确定性 800ms 延迟 vs 120ms 超时。
2. **Round 2 (`9208c419d`) — Approved**:
   - 全部 5 项 Findings 均已关闭，零残余阻塞项。

## 桌面原生验收

| 桌面操作 | 客户端 | 验收 | 受审提交 | 系统输入 | 最终观察 | 证据或原因 |
|---|---|---|---|---|---|---|
| 外链与协议 | macOS WKWebView | 不涉及 | `9208c419d` | 无 | 无外链或深链协议改动 | `host_server.rs` diff 仅在加载页重试回填上下文时透传原有 `deep_link_error` 字段，未改动外链打开或深链协议处理，`seed_preparation_splash_surfaces_deep_link_confirmation_errors_and_switch_flow` 保持通过 |
| 外链与协议 | Windows WebView2 | 不涉及 | `9208c419d` | 无 | 无外链或深链协议改动 | `host_server.rs` diff 仅在加载页重试回填上下文时透传原有 `deep_link_error` 字段，未改动外链打开或深链协议处理，`seed_preparation_splash_surfaces_deep_link_confirmation_errors_and_switch_flow` 保持通过 |

## 流程收口

- 开放问题：无
- 归档状态：已归档至 `docs/changes/archive/bugfix-1076-windows-startup-progress-and-resident-prompt-preview/`
