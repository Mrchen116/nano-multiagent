# bugfix-1082-unify-dreaming-work-projection: Review

## 范围与版本

- 问题与修复记录：[fix.md](fix.md)
- executed_base：`origin/develop`（`9088db43e`）
- Reviewed HEAD：`b08239fe3d580e2e518f2d7293248404afbffaca`（Round 1 初审 → 修复全部 4 项 `WARNING` 与相关建议并补充测试后经同一独立审查者完成 Round 2 闭环复审）
- effective_base / effective_through：`origin/develop`（`9088db43e`） / `b08239fe3d580e2e518f2d7293248404afbffaca`
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| DSH `dreaming-*` 授权与隔离不变量、PA 统一明细投影与分页幂等封口、设置页死链修复及聊天右侧栏 Dreaming 对齐 | `change-code-review`（独立只读 `research` subagent `f1979930-aa8b-4a85-a3ca-30f39a8ddf30`，Round 1 → Round 2 closure） | `pass` | Round 1 检出 4 项 `WARNING`（0 `CRITICAL`），全部于 `b08239fe3` 修复并补齐回归单测，同一独立审查者 Round 2 复核确认 0 surviving blocking findings，裁决 `Approved`；`descendants.test.ts` 5/5、`dreaming-runtime.test.ts` 6/6、`dreaming-incomplete-runtime.test.ts` 12/12、`knowledge.test.ts` 9/9、`node-work-store.test.ts` 6/6、`global-work-recovery.test.ts` 19/19、`work-sync.test.ts` 13/13、`local-work-direct.test.ts` 5/5、`work-progress.test.ts` 1/1、`agent-work-panel.test.tsx` 57/57、`sidebar-agent-work.test.tsx` 7/7、`test_runtime_dependency_contract.py` 16/16 全部通过 |
| 权威规范一致性校对（`docs/specs/im/agent-work.md`） | `change-code-review`（独立只读 `research` subagent `f1979930-aa8b-4a85-a3ca-30f39a8ddf30`） | `aligned` | `docs/specs/im/agent-work.md` 第 108、302–304 行与实现（DSH/CLI 统一 Dreaming 明细投影、`dreaming-git-status` 修复反馈、全部页落盘后封口、`native_trajectory_supported === true` 门控、右侧栏对齐与隔离不变量）一致 |

## Findings 与关闭

- **WARNING #1**（`closed`）：`packages/dsh-integration/src/index.ts:337-338` 原先对未知非 `dreaming-*` 子 ID 也执行 `await knowledge`。已修复为先短路 `child.startsWith('dreaming-')` 再 `await knowledge`，Round 2 复核关闭。
- **WARNING #2**（`closed`）：`src/IM/frontend/src/features/chat/artifacts/sidebar-agent-work-stream.ts:140-146` 实时 `turn_end` 未同步保留 `model_id` 且缺少 `origin === "dreaming"` 与安全非负整数守卫。已按 `apps/im-server/src/work-records.ts:716-722` 对齐修复，Round 2 复核关闭。
- **WARNING #3**（`closed`）：`packages/personal-assistant/src/knowledge.ts:121-175` 在多轮分页中仅于末页读 `modelRuns`，可能丢失前序已结束轮次的失败提示。已改为跟踪 `endedTurns` 与跨页 `emittedFailures` 去重集合，在轮次结束页或末页发出对应失败提示，并补齐回归单测覆盖，Round 2 复核关闭。
- **WARNING #4**（`closed`）：`CLI → DSH` 热切换后的历史 CLI Dreaming 轮次当前仍随 `WorkView.native_trajectory_supported` 判定。已在 `fix.md` 明确记录该边界作为后续按会话维度精细化跟进项；纯 CLI、`undefined` 与 `DSH → CLI` 均严格 fail-closed，Round 2 复核关闭。
- **SUGGESTION 闭环**（`closed`）：已补充 `descendants.ts` 注释、侧边栏 `feedbacks` 统计 / `结果回执` 延迟加载标签 / Dreaming `任务输入` 标签与加载中提示，同步更新 `docs/specs/im/agent-work.md`，并补齐 4 处单测断言。
- 当前存活阻塞 Findings：无。

## 流程收口

- 重要目标和关键修复覆盖：DSH 与外部 CLI Dreaming Work 明细投影已统一，DSH `dreaming-git-status` 3 次校验修复反馈完整可读，`session.work.children` 隔离不变量保持不变，设置页死链按钮按 `native_trajectory_supported === true` 修复，聊天右侧栏 Dreaming 阶段标题、内联明细与轨迹入口已对齐。
- 开放问题：无
- 最终 delta 校对：`aligned`（`docs/specs/im/agent-work.md` 已同步）。
- 测试资源回收结果：全部测试均在临时目录中执行并自动回收，无后台常驻进程或未提交构建产物；开发 worktree 保留至 PR 合入后清理。
- 交付范围与剩余事项：分支 `unit/bugfix-1082-unify-dreaming-work-projection` 推送远端并创建目标为 `develop` 的 PR，不自行合并 PR、不删除 worktree。
