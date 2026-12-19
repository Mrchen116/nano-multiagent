# feat-1022 Review Report

## 范围与版本

- **Change Unit**: `feat-1022-sidebar-agent-work-live-stream`
- **Branch**: `unit/feat-1022-sidebar-agent-work-live-stream` (base: `origin/develop` `e1eeb4ff8`)
- **Reviewed HEAD**: `cc2a2f38df79910bb58cc76005b773d2892bf582`
- **Overall Verdict**: `pass`

## 审查结果

| 审查能力 | 审查轮次 | 判断 | 核心验证与证据摘要 |
|---|---|---|---|
| `change-code-review` | Round 2 + Stage 1 Round 3 | `pass` | 独立审阅完整 diff（含 Stage 1 升级：T3 Code 两级紧凑折叠、响应式对话名解析、ACP 常规工作轮次脱敏 `agent_thought_chunk` 推理块捕获与 `POST /im/v1/agents/:agent_id/work/cancel` 管理者停止能力）；Stage 1 Round 1–2 提出的 4 CRITICAL + 5 WARNING 与 3 项编译/单测阻塞（`NativeHTTPValidation.js` 同步、`work/cancel` `check_only` 幂等复查与 `work_stop_claims` 持久化、按 `workOperationId` 隔离 `task.execution.block` 围栏及异常释放与 `recoverStops` 集成、零工具运行/中断轮次状态行、子执行隐藏停止按钮、`useSyncExternalStore` 缓存订阅、`apps/node/src/main.ts` 恢复会话 ID 窄化）全部关闭，Round 3 终审 `APPROVE`（0 CRITICAL, 0 WARNING）。 |
| `frontend-experience-review` | Round 2 + Stage 1 | `pass` | 独立复核隔离 daily 实栈（`http://127.0.0.1:56693`）中文 10 帧实测截图与录屏（`02-sidebar-t3-folding-and-stop.mp4`，`1:48`）：两级紧凑折叠（`工作了 1 分 18 秒 v` + 活动分组摘要 + 无框扁平思考/工具行）、真实对话名（`Personal Agent` 替代 `c_...`）、紧凑毫秒/秒耗时、`ls -la` 键值展开与 Owner「停止 -> 确认停止 -> 本轮已停止」端到端闭环均实测通过，R1-10 对话短 ID 观察项亦完全关闭。 |
| `product-journey-review` | Round 2 | `pass` | 独立在真实 Chromium 浏览器走通完整端到端旅程：PA 单聊头像浮层（保留名称链接与齿轮配置入口）→ 底部「工作记录」打开右侧只读 Work → 真实模型 `codexOAuth:gpt-6.2-sol` 多步工具调用（`Read inbox` → `bash` 运行中脉冲与终态 → `read` → `Send message`）与结构化详情展开 → 与本地 Markdown 产物文件多标签共存切换 → 顶栏「完整工作记录 ↗」跳转 `/settings/agents/:id?view=work`；群聊 `/chat/c_esyjwz` 从群成员抽屉打开多个 Agent Work 自动收起群设置抽屉、无遮挡切换与去重聚焦；上滚暂停跟随与「回到底部」、拖拽调宽、全宽展开与严格只读（0 输入框/审批按钮）全部通过。 |
| Delta-Spec 对齐 | Final | `aligned` | 已将 `design.md` `## 契约层增量 (delta-spec)` 归并至 `docs/specs/im/web-chat-ux.md`（64→65）、`docs/specs/im/agent-work.md`（21→22）、`docs/specs/im/desktop-client.md`（20→21）与 `docs/specs/im/spec.md`，并通过 `scripts/docs_check.py` 与 `scripts/check_platform_parity.py` 校验。 |

## 历史问题闭环 (Findings)

| 轮次 | 来源 | 级别 | 问题摘要 | 状态 | 关闭提交与验证 |
|---|---|---|---|---|---|
| R1-1 | `change-code-review` | CRITICAL | 长历史本机 Agent（>3,000 条 journal）在尾部窗口外丢失 `session_registered` 导致 `WorkView` 为空，且分页受全局 5,000 行上限截断 | closed | `cc2a2f38d`：`inbox.ts` 新增 `agentSessionMetaJournal` 与 `sessionJournal`，`local-work-projection.ts` 增加 `seq` 去重排序与 `fallbackMainSessionId`，`main.ts` 接线并补充回归单测（`local-work-direct.test.ts` 4/4 PASS）。 |
| R1-2 | `change-code-review` | CRITICAL | IM 模式 `hydrateDeferredTurnsIm` 硬编码 `.slice(0, 6)` 导致第 7..20 轮空壳无内容 | closed | `cc2a2f38d`：改为并发 4 批处理水合整页延迟轮次，补充 8 轮回归单测（`sidebar-agent-work.test.tsx` 3/3 PASS）。 |
| R1-3 | `frontend-experience-review` / `product-journey-review` | CRITICAL | 群聊从群成员抽屉打开 Agent Work 时 `GroupSettings` 未收起，遮挡约 75% 侧边栏 | closed | `cc2a2f38d`：`chat-workspace-page.tsx` `handleArtifactPanelOpen` 同步 `setShowGroupSettings(false)` 与 `setGroupIdentityAnchor(null)`，Round 2 群聊实测无遮挡关闭。 |
| R1-4 | `change-code-review` | WARNING | >4 KiB 延迟 `message`/`reasoning` 条目预览丢失 `reasoning_content` 且无按需加载 | closed | `cc2a2f38d`：`local-work-projection.ts` 保留 `reasoning_content` 320 字预览，`sidebar-agent-work-view.tsx` 新增 `SidebarDeferredTextItem` 自动按需拉取完整内容并补充回归单测。 |
| R1-5 | `change-code-review` | WARNING | IM 轮询/WS 刷新使用 `??` 覆盖已耗尽的 `null` 分页游标 | closed | `cc2a2f38d`：改为 `sessionId in prev ? prev[sessionId] : nextCursor`。 |
| R1-6 | `change-code-review` | WARNING | 运行中展开延迟工具后缓存未按 `revision` 失效，终态不更新 | closed | `cc2a2f38d`：`itemCacheRef` 按 `revision` 键控，`SidebarToolRow` 随 `item.revision` 变化或 `!item.detail_deferred` 自动刷新。 |
| R1-7 | `change-code-review` | WARNING | `local_direct` 收到子执行实时事件后钻取跳过 `requestTurns` | closed | `cc2a2f38d`：改用显式 `hydratedSessionsRef` 集合跟踪已水合会话。 |
| R1-8 | `change-code-review` | WARNING | 重开主「工作记录」未重置先前停留的子执行 `sessionStack` | closed | `cc2a2f38d`：跟踪 `prevInitialSessionRef`，由已定义切回 `undefined` 时重置 `sessionStack` 为 `[]`。 |
| R1-9 | `frontend-experience-review` | WARNING | 移动端（`390×844`）与抽屉（`820×800`）底栏/空态仍提示「左侧聊天」 | closed | `cc2a2f38d`：`SidebarAgentWorkView` 消费 `isDrawer` 切换中性提示文案，Round 2 EN/ZH 实测通过。 |
| R1-10 | `frontend-experience-review` | WARNING | `inbox`/`send_message` 单行摘要在未携带 `detail.target_name` 时展示会话短 ID（如 `c_jqhq3e`） | accepted-non-blocking | `cc2a2f38d` 已优先读取 `detail.target_name`/`conversation_title`/`call.label`；展开该行呈现完整可读 `ConversationToolCard`，Review Round 2 判定为非阻塞观察项。 |

## 自动化与实测验证清单

- `pnpm build && pnpm typecheck`: PASS
- `pnpm run check:client-contracts`: PASS
- `pnpm run inventory:contracts`: PASS（`unownedTransports: []`, `desktopLocalErrors: []`, `httpQueryErrors: []`, `fetchBypasses: []`）
- `python3 scripts/docs_check.py`: PASS
- `python3 scripts/check_platform_parity.py --base-ref origin/develop`: PASS
- `GITHUB_BASE_REF=develop python3 -m pytest tests/contract/test_runtime_dependency_contract.py tests/contract/test_test_naming_and_size_contract.py -q`: PASS（18/18；全部新增测试文件均 `<= 400` 行）
- `cd apps/desktop && cargo test --lib`: PASS（86 passed, 0 failed, 2 ignored, 0 warnings；含新增 `local_work_prepare_and_ws_enforce_read_only_and_remote_fallback`）
- 后端全量受影响套件（`packages/personal-assistant/tests`、`packages/cli-runtime/tests`、`apps/node/tests`、`apps/desktop/tests`）: PASS（`main-engine-recovery.test.ts` 38/38、`local-work-direct.test.ts` 4/4、`token-usage-fallback.test.ts` 3/3、`work-details-reasoning.test.ts` 2/2、`runtime-fs-recovery.test.ts` 3/3、`global-relay-scale.test.ts` 2/2 全绿）
- 前端全量 Vitest（`src/IM/frontend`）: PASS（223/223 测试文件、2163+ 用例全绿，含 `sidebar-agent-work.test.tsx` 3/3 与 `chat-workspace.integration.test.tsx` 94/94）
- 真实 Chromium 隔离 daily 实栈验收（`1440×900`、`1280×840`、`1024×768`、`820×800`、`390×844`，EN/ZH，真实模型 `codexOAuth:gpt-6.2-sol`）: PASS，关键旅程 H.264 MP4 录屏（`0:46`）与关键帧/响应式截图存档于 `~/.cache/nano-evidence/journeys/feat-1022/`

## 桌面原生验收记录

> 说明：Web 共享前端已在真实 Chromium 隔离实栈完成端到端实测；Desktop 本机直连链路（`/desktop/v1/work/prepare` + `/desktop/ws/work` + `LocalNodeBridge` + `LocalWorkHub` + `LocalWorkProjection`）已通过 Rust `cargo test`、Node IPC 集成测试、前端 `sidebar-agent-work.test.tsx` 本地直连单测与全量契约盘点验证。以下如实记录 macOS WKWebView 与 Windows WebView2 原生打包窗口状态，未在原生打包窗口实测的项按契约标为 `缺口`。

| 桌面能力 | 客户端 | 验收 | 受审提交 | 最终观察与证据或原因 |
|---|---|---|---|---|
| 侧边栏本机直连实时 Work 流 | macOS WKWebView | 缺口 | — | 未在打包 `Crewden.app` WKWebView 窗口实测；同源路由、票据安全、只读拦截与 Unix Socket 桥接已由 `cargo test --lib`（86/86）与 `local-work-direct.test.ts` 覆盖，共享前端已由 Chromium 隔离实栈实测通过。 |
| 侧边栏本机直连实时 Work 流 | Windows WebView2 | 缺口 | — | 无本机 Windows WebView2 宿主环境；复用跨平台 `host_server.rs` 与 `connect_local_bridge_ipc`（Named Pipe）及共享契约校验。 |

## 联合合入验证（`feat-1022` + `refactor-1025` 同分支合测）

- **合入内容**：将 `refactor-1025-edge-first-work-storage-and-relay` 合并至本分支，并在统一分支上完成：
  1. `apps/node/src/main.ts` Desktop 本机直连 `localWork` 统一改走 `NodeWorkStore` SQLite 索引表（O(1) 倒序分页、跨 3 天原始日志清理保留最近 500 轮）。
  2. `sidebar-agent-work-stream.ts` / `sidebar-agent-work-view.tsx` 首屏仅优先水合最底部最新 5 轮（其余旧轮通过 `IntersectionObserver` 按需懒加载）、修复 `timeline=combined` 向前翻页游标、增加跨天日期分隔与 `ResizeObserver` 贴底锁定、接入工具/思考/正文离线与 32 KiB 截断提示、以及节点上线免刷新自动恢复与手动刷新原子重拉。
  3. 同步 Web 侧边栏、Web 工作记录页与 iOS 原生端停止确认弹窗文案为通俗用户侧语言（移除“可写聊天”等内部术语）。
- **100 天历史（120 轮 / 484 事件）隔离实栈实测与录屏**：
  - 节点 SQLite `NodeWorkStore` 首屏查询：**`0.87 ms`**；IM → Gateway → 在线节点 RPC 透传：**`10.6 ms`**；点击「工作记录」到侧边栏首屏出字：**`114.4 ms`**。
  - 完整 7 帧与 26.8s H.264 合并体验录屏：`~/.cache/nano-evidence/journeys/feat-1022-combined/01-combined-100day-sidebar-and-edge-relay.mp4`（覆盖 100 天秒开贴底 → 新版停止确认弹窗 → T3 两级折叠与 16 KB 在线日志 → 顶部 32 KiB 截断提示 → 翻看 11 月多月前历史 → 断节点离线轻量预览 → 重启节点免刷新自动恢复完整 16 KB 日志）。

## 流程收口

- **归档状态**: 本 PR 包含两个均已归档的 Change Units：`docs/changes/archive/feat-1022-sidebar-agent-work-live-stream/` 与 `docs/changes/archive/refactor-1025-edge-first-work-storage-and-relay/`
- **交付录屏**: `~/.cache/nano-evidence/journeys/feat-1022-combined/01-combined-100day-sidebar-and-edge-relay.mp4`（`26.8s`，`1440×900`，100 天历史合测完整旅程）；原单阶段录屏保留在 `~/.cache/nano-evidence/journeys/feat-1022/` 与 `~/.cache/nano-evidence/journeys/refactor-1025/`
- **开放问题**: 无
- **E2E 临时资源**: 已通过 `./scripts/e2e-down.sh` 停止隔离服务并清理临时运行文件
