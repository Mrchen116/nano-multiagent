# feat-1208-permission-approval-card-ux: Review

## 范围与版本

- 本次问题与需求/设计位置：[spec.md](spec.md)、[design.md](design.md)、[design-review.md](design-review.md)（Gate 2 Round 3 `Approved`）
- 实际 `executed_base` / `validated_at`：`b08bb7521d05993e6d1d7560203003660b290ec6`（`origin/develop`） / `7982d8e3523ca23bbca7488d0a2e89334c369467`（Round 1 `992b6a0697a029cf397f953008fd0a228bbe2ae6` → Round 2 闭环 `7982d8e3523ca23bbca7488d0a2e89334c369467`）
- 最终 `effective_base` / `effective_through` 与保留依据：`f036f6da808e1fc45bbaa1db573f7e9188c3c0c4`（合入最新 `origin/develop`，仅包含无关的 `feat-1206` 桌面端目录选择器与 CI 调整，与本单实现文件零冲突） / 当前归档提交 `HEAD`
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 代码正确性、架构边界、安全脱敏、跨端向量一致与全部 4 份 delta-spec 最终校对 | `change-code-review` · 独立审查者（`8d2599e0-ff84-4395-83b2-6043f5678faa`）· Round 1 `full` (`992b6a069`) → Round 2 `closure` + `corrected-delta` (`7982d8e35`) | `pass` (`Approved`) | 全部 6 条发现（`CR-1`..`CR-6`）及 `UX-1`/`UX-2` 均已逐条核实关闭；Vitest 5 suites 29 tests、`pytest tests/contract/test_runtime_dependency_contract.py` (17/17)、`docs-check`、`check_source_size.py` (0 阻断)、Xcode `PermissionPresentationParityTests` (3/3) 通过；4 份 delta-spec 均判定 `aligned`。 |
| 权限审批卡视觉自明性、轻卡片风格融合、五终态区分、中英文与 390×844 移动端布局及 Work 视图体验 | `frontend-experience-review` · 独立审查者（`78188c71-1446-460b-b730-b94adc33d9ba`）· 隔离活栈独立实测 (`992b6a069`) + 补丁核实 (`7982d8e35`) | `pass` (`Approved`) | 独立驱动活栈 `http://127.0.0.1:59280` 截取 `rev-01`..`rev-13`（桌面中/英 1280×800、手机 390×844 零横向溢出、右侧 Work 栏与完整 Work 页、旧版裸 JSON 历史卡及 `cancelled`/`unavailable` 终态），确认零重复灰气泡、零裸 JSON、过夜超时自明性达标；两条体验建议 `UX-1`/`UX-2` 已在 `7982d8e35` 补齐。范围边界：原生 iOS 视觉渲染未在模拟器实拍，iOS 通过 Swift `NanoIMTests` / `PermissionPresentationParityTests` 共享向量与模型解码覆盖。 |
| 真实 ACP v1 主引擎超时自动收口、账本闭环、方案 A 拒绝附说明、迟答拒绝与刷新历史保真 | `product-journey-review` · 独立审查者（`78188c71-1446-460b-b730-b94adc33d9ba`）· 隔离活栈独立实测 (`992b6a069`) | `pass` (`Approved`) | 独立在 `/chat/c_bha7j7` 触发真实 ACP `设计主席`（`ask_timeout_sec: 10`）写工作区外 `brief.md`：① 10s 超时后卡片就地沉淀为「已超时 · 未执行」、目标文件未创建、`cli-ledger.sqlite3` 完整记录 `tool/call -> system/notice -> tool/result(isError) -> assistant/message -> turn/end`、超时后迟答 `POST` 返回 `HTTP 409 worker_request_expired`；② 移动端方案 A 展开拒绝说明、回车不误提交、点击拒绝后 `im_service.sqlite3` 持久化 `decision_reason` 且 `cli-ledger.sqlite3` 收到用户理由；③ 刷新 `?view=summary` 完整保留 22 项审批字段零退化。范围边界：单线程 `ToolCallsPanel` 非拒绝终态徽标由单测与集成测试覆盖。 |

### 跨端场景对齐检查（Platform Parity Retained）

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| people/Web | retained | src/IM/frontend/src/features/people/people-directory-page.test.tsx | 本单仅修改 `apps/im-server/src/messaging.ts` 的会话列表权限审批卡预览与消息搜索摘要，未改动 people 目录接口、成员可见性契约或前端 people 页面。 |
| people/iOS | retained | src/IM/ios/UITests/LocalFirstLaunchUITests.swift | 本单仅修改 `apps/im-server/src/messaging.ts` 的权限审批卡预览与搜索摘要，未改动 people 目录接口或原生 iOS `PeopleView`。 |

## Findings 与关闭

| ID | 严重度 / 证据状态 | 位置与根因 | 修复与独立关闭依据 |
|---|---|---|---|
| `CR-1` | `WARNING` / `confirmed` | `conversation-actions.ts`、`permission-presentation.ts`、`ChatPermissionPresentation.swift`、`ChatMessageView.swift`：允许类决策未忽略已填理由导致已允许卡片误显红色拒绝说明，且 iOS `reasonSheet` 显示英文原始 `option.label`。 | `7982d8e35` 在 IM 提交端、TS/Swift 呈现层与 iOS `submit` 均严格限定仅 `deny` 携带并展示 `decision_reason`，iOS `reasonSheet` 改用 `localizedOptionLabel`；新增共享向量 `allow_once_ignores_stale_decision_reason` 与 E2E 用例；独立审查者 Round 2 核实 `closed`。 |
| `CR-2` | `WARNING` / `confirmed` | `conversation-actions.ts`、`permission-presentation.ts`、`ChatPermissionPresentation.swift`：`submitted` 拒绝态下用户理由重复渲染为 `contextReason` 与 `decisionReason`，且更新旧卡时覆盖原 `reason` 触发背景。 | `7982d8e35` 在提交前将旧 `card.reason` 保存在 `request_reason`，并在 TS/Swift `contextReason` 将 `submitted` 拒绝态与 `resolved` 拒绝态一致排除；新增共享向量 `submitted_deny_no_duplicate_context_reason`；独立审查者 Round 2 核实 `closed`。 |
| `CR-3` | `WARNING` / `confirmed` | `cli-main-runtime.ts:2800-2814`：`rel.startsWith('..')` 误判工作区内 `..notes.md`，且泛型 `target` 误促发非文件工具标为 `outside_workspace`。 | `7982d8e35` 改用 `sep` 边界判定并仅对显式 ACP `locations` 或文件类工具提取路径计算越界；新增 `cli-main-approval-timeout.test.ts` 回归用例；独立审查者 Round 2 核实 `closed`。 |
| `CR-4` | `WARNING` / `confirmed` | `messaging.ts:2029`：`searchMessages` 对升级前已落库的旧版裸 JSON 权限审批卡直接拼正文片段，可能暴露裸 JSON。 | `7982d8e35` 对独立/旧版权限审批消息按查看者语言以 `presentPermissionRequest(...).previewText` 生成可读搜索摘要；新增中/英文搜索回归断言；独立审查者 Round 2 核实 `closed`。 |
| `CR-5` | `WARNING` / `confirmed` | `AgentWorkView.swift:1075-1117`：原生 iOS `AgentWorkPermissionView` 未区分活跃在线 `pending` 与历史/离线残留 `pending`，全部以橙色标为历史记录。 | `7982d8e35` 透传 `turnActive`、`online`、`canManage` 与聊天跳转回调，活跃在线 `pending` 展示待确认提示及负责人跳转（非负责人展示等待管理者提示），历史/离线 `pending` 改为中性 `NanoTheme.muted` 样式；独立审查者 Round 2 核实 `closed`。 |
| `CR-6` | `INFO` / `confirmed` | `dsh-integration/tests/approval.test.ts` 缺少单线程超时 `timed_out` 与 `expiresAt` 断言；`design.md` Decision 1 未同步已登记的 `./permission-presentation` 浏览器安全子路径导出说明。 | `7982d8e35` 补齐 `approval.test.ts` 断言并更新 `design.md` Decision 1；独立审查者 Round 2 核实 `closed`。 |
| `UX-1` | `WARNING` / `confirmed` | `messaging.ts:471` 会话列表权限审批预览硬编码 `'zh'`，英文界面仍显中文预览。 | `7982d8e35` 读取 `users.locale` 生成对应中/英文会话预览与搜索摘要，并通过 `worker-permission-cards.test.ts` 覆盖与 Group 1 复核。 |
| `UX-2` | `WARNING` / `confirmed` | `global.css:6690` 桌面端短目标终态审批卡收窄导致状态徽标换行。 | `7982d8e35` 在 `@media (min-width: 640px)` 增加 `min-width: min(360px, 100%)` 保持桌面端卡片宽度与单行标题栏一致，经 Group 1 复核。 |
| `PJ-1` | `INFO` / `confirmed` | 作者首版 `08-sidebar-work-zh.png` 与视频末帧点击了 `本会话文件` 标签而非 Agent Work 侧边栏。 | 已由 Group 2 独立经 `identity-card-open-work-sidebar` 实测 `rev-07-real-sidebar-work-zh.png` 确认通过，并在录屏 `README.md` 注明。 |

当前无开放、阻塞或存活 findings。

## 流程收口

- 重要目标和关键设计覆盖：标准 ACP v1 优先 + 全运行时兼容的自然语言权限语义模块（TS + Swift 跨端共享向量一致）、独立审批卡五终态紧凑审计形态与零重复灰气泡、方案 A 轻量拒绝说明全链路透传、`cli-main-runtime` 本地 `askTimeoutSec` 超时收口与 `cli-ledger.sqlite3` 闭环、DSH `single_thread` 超时精准分类与工具过程面板区分、历史旧卡零迁移升级（聊天气泡/会话预览/消息搜索/通知提示）、Web/Desktop/iOS/Work/Sidebar Work 跨端统一均已完整覆盖并验证。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对（适用时）：全部 4 份 delta-spec（`gateway/tool-approval.md`、`im/tool-timeline.md`、`im/agent-work.md`、`im/ios-client.md`）均经 Group 1 Round 2 `corrected-delta` 校对为 `aligned`，已归并至对应 canonical specs 并同步更新 `docs/specs/im/spec.md`（`tool-timeline.md` Requirement 计数 `9 -> 10`）。
- 版本变化后保留 / 补验的判断与依据：在 `7982d8e35` 之后完成了零冲突 `origin/develop`（`f036f6da8`）同步、canonical specs 归并、以及按用户评审意见移除宿主基于路径猜测的 `outside_workspace` 原因文案（仅在上游明确提供 `request_reason` 时展示原因条，ACP 未提供原因时省略不展示），并重跑受影响全套前后端、契约与 iOS `PermissionPresentationParityTests` 共享向量测试通过。
- 关键旅程录屏（适用时）：已交付 1 条 1280×800 H.264 MP4（时长 `00:33`，1× 原速，基于 `992b6a069` 录制，之后 `7982d8e35` 仅修边界与桌面最小宽/英文预览，未改变所录主流程行为），原件与章节说明保存在 `~/.cache/nano-evidence/journeys/feat-1208-permission-approval-card-ux/01-permission-approval-timeout-and-work.mp4` 与 `~/.cache/nano-evidence/journeys/feat-1208-permission-approval-card-ux/README.md`。
- 测试资源回收结果 / 例外保留项、owner 与回收触发（适用时）：已执行 `./scripts/e2e-down.sh --wt /tmp/nano-e2e-feat-1208` 停止全部隔离进程并删除 `/tmp/nano-e2e-feat-1208` 与 `/tmp/nano-ios-feat-1208`，已核实目录不存在；仓外录屏目录 `~/.cache/nano-evidence/journeys/feat-1208-permission-approval-card-ux/` 按规范保留供 owner 审阅后自行清理；开发 worktree `.worktrees/feat-1208-permission-approval-card-ux` 按规则保留至 PR 合入后清理。
- 交付范围与剩余事项：分支 `unit/feat-1208-permission-approval-card-ux` 已基于最新 `origin/develop`（`f036f6da8`）完成全部实施、Gate 4 独立审查、canonical specs 归并与 archive 门禁；待用户确认后可推送分支并创建目标为 `develop` 的 PR（不自动 merge）。
