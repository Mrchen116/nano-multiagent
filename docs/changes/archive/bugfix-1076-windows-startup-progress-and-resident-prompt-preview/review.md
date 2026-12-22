# Review: bugfix-1076-windows-startup-progress-and-resident-prompt-preview

- **Verdict**: Approved
- **Reviewed HEAD**: `6cdfd2f38cadb7197cc6b9a41cc89b22b0e330a2`
- **Reviewer**: Independent Code Reviewer (`change-code-review`, read-only subagent)

## Verdict Summary

| 审查维度 | Verdict | 说明 |
|---|---|---|
| 总体结论 | `pass` | 初版评审（Round 1–2）与新增老用户离线缓存秒开升级评审（Round 3–4）的全部 Findings 均已闭合，零残余阻断或开放问题 |
| 需求与根因覆盖 | `aligned` | W1（Solo 180s 硬上限、子进程早退即失败、分阶段进度与 30s 温和安抚 + 次要日志/重试操作）、W1-Returning（老用户 Solo 离线缓存 <1s 秒开主界面、`/im/v1/*` 与刷新快速 503、无整页重载平滑 `offline_cached -> online` 升级与零重复离线提示）及 A3（常驻 `prompt.preview` 复用、30s 常驻快失败驱逐、180s Windows 冷启动兜底）全部对齐 |
| 与 `origin/develop` 合入一致性 | `pass` | `80c4d03e8` 完整保留 #864（异步静态 I/O、`read_file_tail_utf8`、日志轮转与宿主卫生）和 #860（`activeHomes` 保护常驻与活跃巡检目录、`missing_lease` 回收），同时保留本单全部改动 |
| Desktop Rust 老用户秒开与快速 503 | `pass` | `has_returning_solo_session()` / `can_boot_solo_offline_cache()` 严格校验 `seed_ready`、非空 `refresh_token`、`membership_status == "active"` 与 `valid_desktop_boot`；全新安装与未解包/坏缓存保留加载页；`Starting`/`Failed` 期间 `/im/v1/*`、`/im/v1/auth/*` 与 `/im/ws/*` 立即返回 503 JSON 且不清理本地会话；老用户就绪仅发上下文更新跳过 `reload_webview` |
| 前端 Solo 启动监控与无刷新上线 | `pass` | 1.5s 温和轮询 + `crewden:host-context-updated` 即时唤醒 + `requestSeq` 防陈旧回写；`starting -> ready` 同步可能回退端口的 `imOrigin` 并自动调用 `retryOfflineSessionNow()`（含 `pendingRetry` 闭合在途 503 竞态），零刷新零卸载零丢草稿；重试即收起并清空旧日志尾；通过 `subscribeDesktopBootContext` 消除 render 阶段 `setState`；日志标题中英本地化 |
| 常驻 Preview 隔离与 Windows 巡检预算 | `pass` | 常驻 worker 运行于独立 `slot.home`（不锁工作区目录或串漏 `.env`），绕过 `WorkspaceOwner` 与 `hmr.watchConfig` 监听器并保持 `dsh-agent-context` 语义，超时立即终止驱逐并释放槽位；`product-contracts`（150s+30s / 30s resident / 205s node / 210s RPC）至 `desktop` 六层完全一致 |
| 契约与生成校验文件 | `pass` | `desktop-http.ts`、`generated_desktop_http.rs` 与 `NativeHTTPValidation.js` 一一对齐，`pnpm run check:client-contracts` 通过 |
| 回归测试充分性 | `pass` | 覆盖 Desktop Rust 14 项单测（含老用户秒开/全新安装/坏缓存/未解包/快速 503/恢复代理与 Splash VM 测试）、前端 24 个 Vitest 文件（156/156，含草稿保留、fallback 端口同步、30s 安抚、失败日志收起/清空与重试、`pendingRetry`）及后端/契约 5 个 Vitest 文件（23/23） |

## Review Rounds

1. **Round 1 (`1d2b8680e`) — Changes Requested**:
   - Finding 1 (`high`): 常驻 preview 仍经过 `WorkspaceExtensions.owner()` 为每个 `agentHome`/`isolatedAgentHome` 创建持久化 `WorkspaceOwner` 与 `hmr.watchConfig` 监听器（Windows 下可导致目录锁定与 `EBUSY`）→ 已在 `resident-catalog.ts` / `workspace-tools.ts` / `agent-config.ts` / `index.ts` 为标准与隔离新建预览提供 `directContextOverride` 绕过 `WorkspaceOwner` 与文件监听器，并保留 `dsh-agent-context` 开关语义。
   - Finding 2 (`high`): 常驻 preview worker 以首个请求的 `input.cwd` 启动（Windows 锁定工作区目录且泄漏 `.env`）→ 已改为 `canPromoteResident ? undefined : input.cwd`，隔离在 `slot.home` 中运行。
   - Finding 3 (`high`): `spawn_solo_workspace_startup` 在启动中重试时，已取消的旧任务仍可能写入 `Failed`/`Ready`、执行回滚或重载 webview → 已在锁内重设状态并在关键路径增加 `*cancel_rx.borrow()` 取消围栏。
   - Finding 4 (`medium`): 切服与保活切换路径直接写 `SoloStartupState::Ready` 未清理 `solo_startup_progress`，切回 Solo 未重置进度 → 已统一改用 `set_solo_ready()` 并在切回 Solo 时重置进度。
   - Finding 5 (`low`): 加载页 `retry-btn` 缺少 `ctxSeq += 1`、预调用驱逐失败未记录 `recordOutcome`、超时测试 25ms 依赖环境耗时 → 已全部补齐并改为确定性 800ms 延迟 vs 120ms 超时。
2. **Round 2 (`9208c419d`) — Approved**:
   - 初版 5 项 Findings 全部闭合。
3. **Round 3 (`91eea6595`, 合并 `origin/develop` 并新增老用户 Solo 离线缓存秒开) — Changes Requested**:
   - Finding 1 (`high`): `applySoloContext()` 未同步 Solo IM 回退端口变更后的 `ctx.im_origin` 至 `window.__CREWDEN_DESKTOP__`，可能导致后续 `systemActionEpoch()` 报 `409 Desktop session changed` → 已在同 epoch 下同步 `imOrigin: ctx.im_origin` 并补齐单测。
   - Finding 2 (`medium`): 展开本机日志后点击重试时，`showActions` 隐藏但旧日志面板仍残留且旧日志尾未清空 → 已按 `soloShowActions && logsExpanded` 门控并在重试时收起且清空 `hostLogTail`/`soloLogTail`，并补齐单测断言。
   - Finding 3 (`medium`): `useDesktopSoloStartupMonitor()` 在 render 阶段同步调用 `syncDesktopSoloStartupFromBoot()` 触发 Zustand `setState` → 已移出 render，改为通过 `desktop-context.ts` 的 `subscribeDesktopBootContext()` 在 render 外同步并加 `updatingBootFromSelf` 防重入。
   - Finding 4 (`low`): `formatDesktopSoloLogDetail()` 硬编码中文日志标题 → 已在 `zh.json` / `en.json` 增加 `soloLogLabel` / `hostLogLabel` 并从组件传入本地化文案。
4. **Round 4 (`6cdfd2f38`) — Approved**:
   - Round 3 全部 4 项 Findings 均已关闭，零残余阻塞项。

## 桌面原生验收

| 桌面操作 | 客户端 | 验收 | 受审提交 | 系统输入 | 最终观察 | 证据或原因 |
|---|---|---|---|---|---|---|
| 外链与协议 | macOS WKWebView | 不涉及 | `6cdfd2f38` | 无 | 无外链或深链协议改动 | `host_server.rs` diff 仅在加载页重试回填上下文时透传原有 `deep_link_error` 字段，并新增老用户 Solo SPA 放行与快速 503 逻辑，未改动外链打开或深链协议处理，`seed_preparation_splash_surfaces_deep_link_confirmation_errors_and_switch_flow` 保持通过 |
| 外链与协议 | Windows WebView2 | 不涉及 | `6cdfd2f38` | 无 | 无外链或深链协议改动 | `host_server.rs` diff 仅在加载页重试回填上下文时透传原有 `deep_link_error` 字段，并新增老用户 Solo SPA 放行与快速 503 逻辑，未改动外链打开或深链协议处理，`seed_preparation_splash_surfaces_deep_link_confirmation_errors_and_switch_flow` 保持通过 |

## 流程收口

- 开放问题：无
- 归档状态：已归档至 `docs/changes/archive/bugfix-1076-windows-startup-progress-and-resident-prompt-preview/`
