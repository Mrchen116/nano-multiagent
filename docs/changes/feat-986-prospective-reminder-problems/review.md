# 前瞻记忆提醒可靠性审查

## 范围与版本

- 需求见 [spec.md](spec.md)，原会话、回执、删除和改期边界见 [design.md](design.md)。
- executed_base 为 `303b7ace4`，首轮代码为 `6ad2b3d77`。复核代码 validated_at 为 `e2fed44a0`，effective_base 和 effective_through 对应上述基线及复核版本。后续 6cdf340a8 仅补齐生成的 iOS 共享校验资源和设计矩阵，独立审查确认仅增加两项内部可选字段，保留代码审查结论，effective_through 延至 6cdf340a8。
- 整体结论为 Blocked (Inconclusive)。当前保留活动单元和上游草稿 PR。

## 审查结果

| 问题 | 能力 | 判断 | 证据 |
| --- | --- | --- | --- |
| 原会话、拒收、并发删除、改期 | change-code-review 独立复核 | pass | 独立代码与集成审查 Approved。41 项定向用例、原生 DSH 场景和跨包 SQLite 复验均通过。 |
| 定时触发的请求上下文 | agent-context-review 独立复核 | inconclusive | 本地替身模型的 DSH 请求含原群聊历史，未出现私聊标记。项目配置的模型端点不可用，缺少真实模型轨迹。 |
| 改期后用户可见状态和原会话发言 | product-journey-review 独立复核 | inconclusive | SQLite 和逻辑时钟覆盖旧、新检查时刻。群聊发言验证至模拟 IM 接口，缺少 Web 实际联调与修前修后录屏。 |

## Findings 与关闭

首轮独立审查发现的问题均在 e2fed44a0 复测关闭。未遗留阻塞代码问题，既有产品规范仍适用。

| 编号 | 触发条件与影响 | 复核入口 |
| --- | --- | --- |
| R1 | 引擎切换导致原会话与当前会话不同，确认删除后仍无法回收等待 | `packages/personal-assistant/tests/task-execution.test.ts` 检查原会话和迁移来源，`evaluation-logical-clock.test.ts` 核对跨网关传递 |
| R2 | 重试跨过下次触发时间时，周期提醒丢失原发生点 | `packages/cli-runtime/tests/host-scheduler.test.ts` 用同一 SQLite 目录重启，核对忙和响应丢失两条路径 |
| R3 | 其他到期卡的检查尚未返回时，已检查的安排可能改期 | `apps/im-server/tests/prospective-waiting.test.ts` 在同批两项间改期并复核终态 |
| R4 | 宿主定时输入缺少原生来源，普通文本没有送回聊天 | `apps/node/tests/schedule-delivery-native.test.ts` 检查 DSH 工具调用、模型历史、定时凭据和模拟 IM 发言，`schedule-delivery.test.ts` 检查 CLI 事件 |

## 流程收口

- 本地工作区构建和类型检查通过。定向 Vitest 选取 13 个文件共 91 项，首轮 90 项通过，1 项在 30 秒处超时。保留原时限单跑 prospective-waiting-recovery.test.ts，3 项均通过。
- Python 契约首轮 212 项通过。生成客户端资源后，指定 NANO_TEST_BASE_REF=upstream/develop 复跑两个涉及的文件，12 项通过，覆盖原有两项失败。pnpm check:client-contracts 和五端对齐检查通过。
- 生成文件相对上版仅增加 bound_session_id 及 rebound_from_session_id 两个可选字段，未修改 Swift 交互。
- 同一会话中重试沿用原输入 ID。回执未知后立即跨引擎换会话时，尚未验证能否跨会话去重。
- 复核边界为原定检查时间到达后的决策。若提前停用或删除远期安排，旧检查时间之前不会因本修复主动轮询。远端检查和本地写入不能组成跨服务原子事务。
- 未运行外部模型和 Web 验收，未生成修前修后录屏。保留上述两项专项和归档检查，未授权合并。
- 测试使用临时 SQLite、回环模型服务与 DSH 子进程，测试结束后释放。保留当前开发分支，等待上游评审。
