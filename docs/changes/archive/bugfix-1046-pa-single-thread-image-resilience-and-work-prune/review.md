# bugfix-1046-pa-single-thread-image-resilience-and-work-prune: Review

## 范围与版本

- 本次问题与需求/设计位置：`docs/changes/archive/bugfix-1046-pa-single-thread-image-resilience-and-work-prune/fix.md`（审计编号 `PA-4`、`PA-10`、`PA-12`）
- 实际 `executed_base` / `validated_at`：`04a90a67da432541866cde2e14cd3817442bce2d` / `b95c875b049a96c9f60ad0277d7a9a1bcad00dd8`
- 最终 `effective_base` / `effective_through` 与保留依据：`04a90a67da432541866cde2e14cd3817442bce2d` / `b95c875b049a96c9f60ad0277d7a9a1bcad00dd8`（仅执行归档文档落盘与目录迁移，无运行时代码变化，审查结论完整保留）
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| `PA-4` 单线程坏图分级容错与群暂存恢复 | `change-code-review`（独立审查者 `audit-verifier`，Stage 4 代码审查） | `pass` | 受审版本 `b95c875b049a96c9f60ad0277d7a9a1bcad00dd8`：`single-thread.ts` 与 `store.ts` 对后台/定时消息坏图内联降级文本占位符，对当前直达触发坏图发送幂等 `failed` 气泡与回执、原子还原 `group_background` 同批暂存消息并终结当前输入（断网不可达时保留重试），`purgeAgent` 同步清理 `image-failed:*` 回执；`single-thread-batching.test.ts` 实测通过 |
| `PA-10` Work 无轮次控制项裁剪与孤儿回复锚点清理 | `change-code-review`（独立审查者 `audit-verifier`，Stage 4 代码审查） | `pass` | `node-work-store.ts` 新增 `node_work_items_control_seq` 索引，`turns`/`view` 改为 `ORDER BY seq DESC LIMIT 100` 后反转为时间正序，`prune()` 按单 Agent `maxTurns` 回收旧 `turn_id=''` 记录并淘汰孤儿 `node_work_reply_anchors`；`node-work-store.test.ts` 实测通过 |
| `PA-12` SQLite 索引化忙闲与热路径查询 | `change-code-review`（独立审查者 `audit-verifier`，Stage 4 代码审查） | `pass` | `store.ts` 新增 `sessions_by_agent` 与 `inputs_non_terminal` 索引及 `hasActiveSingleThreadWork`、`activeInputTurn`、`latestInputTriggerSource`、`hasLaterSubstantiveInput`，消除 `SingleThread.busy` 与 `GlobalAgent` 热路径上的全量历史 `JSON.parse`，谓词与原语义严格等价；`store.test.ts` 实测通过 |
| 契约层增量核对（corrected-delta） | `change-code-review`（独立审查者 `audit-verifier`） | `pass` | `no spec delta`：使实现对齐既有 `docs/specs/gateway/relay-protocol.md` 图片降级契约与 Work 留存边界，不改变外部协议 |

## Findings 与关闭

无存活 findings（独立审查 0 项问题，无需返工）。

## 流程收口

- 重要目标和关键设计覆盖：`PA-4`、`PA-10`、`PA-12` 三项问题及五端对齐矩阵均已覆盖并通过独立验证。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对：`no spec delta`
- 版本变化后保留 / 补验的判断与依据：归档提交仅移动 `docs/changes/bugfix-1046-pa-single-thread-image-resilience-and-work-prune` 至 `docs/changes/archive/`，不涉及任何运行时代码改动，`b95c875b049a96c9f60ad0277d7a9a1bcad00dd8` 审查结论完全保留。
- 关键旅程录屏：不适用（节点侧单线程消息容错与 SQLite 查询/淘汰修复，无客户端 UI 交互改动）。
- 测试资源回收结果：单测使用 `:memory:` 与临时文件目录并在 `finally` 中全部关闭清理，未启动后台常驻进程。
- 交付范围与剩余事项：本单元全部范围已完成交付，无剩余事项。
