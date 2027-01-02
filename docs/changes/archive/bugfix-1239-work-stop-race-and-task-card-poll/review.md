# Review — bugfix-1239-work-stop-race-and-task-card-poll

- Reviewed HEAD: `b0f1dda51db98038c1b9e35312cb69b067473d6f`
- Validated At: `b0f1dda51db98038c1b9e35312cb69b067473d6f`
- Base: `origin/develop`
- 整体结论: Approved

## 审查结果

| 检查项 | 判断 | 说明与证据 |
|---|---|---|
| R3-09 独立代码审查与两轮闭环修复（Work 停止状态隔离、会话登出/重登隔离、序号防覆写与面板 key 隔离） | pass | 独立代码审查 Round 1 发现 3 项问题（`resetWorkStopReceipts()` 未接入 `providers.tsx` 且缺少 `authStore.revision` 校验、`onRefreshRef` 渲染期写入及 `observedTerminal` 未在重挂载终态时置位、`TurnStop` 原地切 `agentId` 未重置 `state`/`operation_id`），Round 2 复审进一步捕获 `authRevision` 与 `latestSeq` 守卫顺序竞态；均已在 `f07b172bd` 与 `b0f1dda51` 全部闭环修复并补齐登出重登防覆写回归测试。 |
| R3-10 代码与根因自审（离屏不可用任务卡停止 3 秒轮询） | pass | `useTaskCardNodes` 的 `enabled` 在 `nearby === false` 时仅对已知非终态状态（`status && status !== "done" && status !== "closed"`）保持 `active`，`null`/`undefined`/`done`/`closed` 离屏即静默，滚回视口立即恢复。 |
| Frontend TypeScript 与 Vitest 回归套件 | pass | `npx tsc -b --noEmit` 0 错误；7 个前端测试套件共 98 条用例全部通过（`work-stop-race-and-task-card-poll.test.tsx` 4/4、`agent-work-controls.test.tsx` 4/4、`agent-profile-page.test.tsx` 10/10、`agent-work-panel.test.tsx` 63/63、`sidebar-agent-work.test.tsx` 9/9、`message-task-cards.test.tsx` 4/4、`people-directory-page.test.tsx` 4/4）。 |
| 仓库治理、体积与多端门禁 | pass | `check_source_size.py`、`check_change_unit_archived.py`、`check_platform_parity.py` 与 `test_test_naming_and_size_contract.py`（新增单测 325 行 <= 400 行）全部通过。 |

## 多端旅程保留说明

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| people/iOS | retained | src/IM/ios/UITests/LocalFirstLaunchUITests.swift | 仅在 Web 侧为 AgentWorkPanel 补充 key={activeAgent.agent_id} 隔离跨助手切换状态，iOS 原生单栏助手主页不复用该 React 面板且已有 UITest 覆盖 |

## 流程收口

- 总评: Approved
- 开放问题: 无
- 归档状态: 已归档至 `docs/changes/archive/bugfix-1239-work-stop-race-and-task-card-poll/`
