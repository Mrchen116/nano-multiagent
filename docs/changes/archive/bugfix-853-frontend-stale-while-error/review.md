# bugfix-853: Review

## 范围与版本

- 本次问题与需求/设计位置：[fix.md](fix.md)、[design.md](design.md)
- 实际 `executed_base` / `validated_at`：`f1958f1ff` / 首轮审查 `d0317b92a`、闭环复核 `68ab0affe`
- 最终 `effective_base` / `effective_through` 与保留依据：`f1958f1ff` / `68ab0affe`（文档归档 commit 仅增补 `docs/changes/archive/bugfix-853-frontend-stale-while-error/`，未改动代码）

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 16 处初版 stale-while-error 修复正确性、边界与全仓覆盖 | `change-code-review` · 独立只读审查子代理（`b50091b8-9e55-42c7-8a73-2890e0da839f`） · full (`f1958f1ff..d0317b92a`) | 检出 2 项 `major` 遗漏（已修复闭环） | 16 处初版文件全部正确；全仓审计另检出 `AgentCreatePage` 与 `ChatWorkspacePage` 2 处同类遗漏；`tsc --noEmit` 通过 |
| 2 项审查发现闭环复核 | `change-code-review` · 独立只读审查子代理（`b50091b8-9e55-42c7-8a73-2890e0da839f`） · closure (`d0317b92a..68ab0affe`) | **pass**（无存活 findings） | `agent-create-page.tsx`（L636–653, L891, L907）与 `chat-workspace-page.tsx`（L1695–1696, L1775–1788）及回归测试均经核验关闭；`tsc --noEmit` 通过，复用 `tsc -b` 与 5 文件 48/48 Vitest 通过结果 |
| Canonical spec delta 校对 | `change-code-review` · 独立只读审查子代理 · corrected-delta | **no spec delta**（aligned） | `docs/specs/im/agents-nodes.md` 已有列表 stale 提示、模型草稿保护与设置草稿保护既有条款，本次仅让剩余视图对齐既有契约 |
| 真实隔离服务与真实浏览器断网/恢复交互与视觉核验 | 实施者自检（`frontend-experience-review` 方法） · 真实隔离 E2E 栈 + Chromium 148（`d0317b92a`） | **pass**（覆盖 5 条核心旅程、桌面 1280×800 与移动 390×844） | 8 张真实截图核验：`ModelsPage` 3s 轮询 503 保草稿与恢复不跳回、`AgentsListPage`、`AgentProfilePage`/`AgentDetailPage`、`PeopleDirectoryPage`、`TaskFocusDesk`、`NodeRuntimeSettingsSection` 全部通过；说明：补丁 `68ab0affe` 的 2 项改动由 Vitest 回归测试与 `vite build` 覆盖，未重起第二次 E2E 栈 |

## Findings 与关闭

1. **F1 — `AgentCreatePage` 在窗口聚焦刷新失败时卸载 4 块已加载配置表单**
   - 位置：`src/IM/frontend/src/features/settings/agents/agent-create-page.tsx:636`（联动 L302, L485–500, L878, L894）
   - 触发条件与影响：填写 `/settings/agents/new` 超过 30s 后切窗返回，若 `nodesQuery` 或 `createStateQuery` 刷新失败，`{capabilities && !configurationError ? ... : configurationNotice}` 卸载全部配置表单，丢失表单局部 UI 状态并中断编辑。
   - 严重度 / 证据状态：`major` / `CONFIRMED`
   - Resolution（`68ab0affe`）：改为 `{capabilities ? ... : configurationNotice}`，在 `capabilities` 已加载时仅展示单一顶层 `role="status"` 重试卡片，向 `SkillSourceSelector` 与 `PillSelector` 传 `errorMessage={null}` 避免重复重试按钮与选择器卸载，同时保持提交按钮在 `configurationError` 期间禁用；在 `agent-create.test.tsx` 新增回归用例。
   - 独立关闭依据：独立审查者复核 `d0317b92a..68ab0affe` 判定 `closed`，`agent-create*.test.tsx` 全部通过。

2. **F2 — `ChatWorkspacePage` 5s 轮询失败时替换 PA 侧栏入口并卸载 `FirstUseWelcome`**
   - 位置：`src/IM/frontend/src/features/chat/chat-workspace-page.tsx:1775`（联动 L1695–1696, L1772）
   - 触发条件与影响：拥有 PA 的用户在 5s `/personal-agent` 轮询瞬时失败时，侧栏 PA 入口被替换为裸重试按钮且普通列表仍过滤 PA 会话导致 PA 不可达；新个人空间用户读 `<FirstUseWelcome>` 时也会因 `isSuccess` 变假而被卸载。
   - 严重度 / 证据状态：`major` / `CONFIRMED`
   - Resolution（`68ab0affe`）：`personalAgentEntry` 在 `personalAgent.data !== undefined && personalAgent.isError` 时同时保留 `<PersonalAgentEntry>` 与 `role="status"` 重试按钮；`showFirstUseWelcome` 改用 `data !== undefined`；在 `stale-while-error.test.tsx` 新增两项回归用例。
   - 独立关闭依据：独立审查者复核 `d0317b92a..68ab0affe` 判定 `closed`，`stale-while-error.test.tsx` 7/7 与 `chat-public-visitor.test.tsx` 2/2 通过。

当前无存活 findings。

## 流程收口

- 重要目标和关键设计覆盖：用户截图反馈的模型编辑丢草稿问题及全仓 18 处同类页面/组件全部修复，冷加载报错、过期提交保护与终态语义均保留。
- 开放问题 / pending / inconclusive：无阻塞问题；待用户审阅 PR #624 后自行决定合入。
- 最终 delta 校对：`no spec delta`（经独立审查者确认）。
- 版本变化后保留 / 补验的判断与依据：`d0317b92a` 的 5 条真实隔离 E2E 旅程与全量 1488 条 Vitest 证据在 `68ab0affe` 保持有效；`68ab0affe` 仅新增 `AgentCreatePage` 与 `ChatWorkspacePage` 2 处补丁，已补跑 `tsc -b`、`vite build`、相关 6 个测试文件（50/50 通过）并经独立审查闭环复核。
- 测试资源回收结果：隔离 E2E 栈已通过 `scripts/e2e-down.sh` 停止，实测端口（`58110`、`58290`、`58470`、`58685`）均已核实 `FREE`，所有临时 `WT_ROOT` 目录已移除（`Temp dir removed: YES`），无残留后台进程。
- 交付范围与剩余事项：分支 `fix/frontend-stale-while-error` 已推送并更新 PR #624（base: `develop`）；开发 worktree `/Users/czj/Repos/nano-multiagent/.worktrees/fix-frontend-stale-while-error` 按规则在 PR 合入前保留，待 PR 合入后再清理。
