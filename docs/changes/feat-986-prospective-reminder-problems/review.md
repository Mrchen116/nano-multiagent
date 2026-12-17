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

## PR #771 复审增量

本节更新前一轮的基线、验证结果和跨会话限制。合并 develop 的 `d14150f2a`，合并提交为 `588d77360`，修复版本为 `efd39b784`。合并后先加入失败用例，17 项中 3 项失败，分别观察到再次提交、未出队即判失效、发出内容为 `NO_REPLY` 的群消息。修复后原用例 17 项全部通过，随后扩大真实链路和拒收覆盖。

| 验证目标 | 真实执行的路径 | 模拟或控制的部分 |
| --- | --- | --- |
| 原群聊和普通回复、静默、跨会话丢回执 | `apps/node/tests/schedule-delivery-native.test.ts` 运行 DSH 子进程、schedule_create、宿主 SQLite、Node 投递、原生接收记录和 SingleThread。接收后丢弃一次响应，重开调度数据库并改绑。核对只提交一次、仅一条含提醒的模型请求，正常回复回到群聊，静默轮次在完成后仍无发送事件 | 回环 Anthropic 接口、逻辑时间、IM relay 和无关任务服务。丢回执和改绑均由测试触发，没有启动第二套引擎 |
| 拒收、重试与异步删除 | `schedule-delivery.test.ts`、`host-scheduler.test.ts` 运行真实调度器、数据库、绑定及历史检查，覆盖重启、跨周期、离线查询、明确拒收、暂停和编辑 | 控制回执、运行时和异步返回时机 |
| 队列与改期 | DSH 在阻塞的模型请求期间真实入队。CLI 的 `cli-main-contracts.test.ts` 使用真实运行时、入队与消费事件、SQLite 和等待检查。IM 的 `prospective-waiting.test.ts`、`evaluation-logical-clock.test.ts` 核对待消费不关闭、同 ID 延期以及到期关闭 | CLI 不调用真实模型可执行程序。IM 服务层的排队测试注入检查结果，与两种运行时的凭据测试分层执行 |

独立代码与集成审查在 `efd39b784` 发现历史入队记录会让取消或重启后的计时器永久保持待消费。新增测试中，正常出队通过，取消和重启失败。`4cafa4b0e` 改为核对 CLI 实时队列，三项均通过。独立复验另用同一 SQLite 创建新 CLI 实例，确认清空队列后不再返回待消费凭据，同时保留原接收记录。代码与集成复审 Approved。该结论不覆盖真实模型和 Web 旅程。

本轮 executed_base 和 effective_base 为 `d14150f2a`，validated_at 和 effective_through 为 `4cafa4b0e`。定向 Vitest 14 个文件共 129 项通过。Python 客户端契约和测试文件规范共 13 项通过。工作区构建和类型检查通过，最后的 CLI 改动另行构建和类型检查通过。客户端生成物与五端对齐检查通过。复跑命令如下。

```sh
pnpm exec vitest run prospective apps/im-server/tests/task-execution.test.ts packages/personal-assistant/tests/task-execution.test.ts task-graphs host-scheduler cli-main-contracts schedule-delivery evaluation-logical-clock runtime-rpc.test.ts thread-reply-approval packages/personal-assistant/tests/single-thread.test.ts --maxWorkers=2
NANO_TEST_BASE_REF=upstream/develop pytest -q tests/contract/test_client_contract_parity.py tests/contract/test_test_naming_and_size_contract.py
```

当前版本的外部模型、Web 用户旅程与归档仍待完成。原会话的接收证据持久不可用时，调度器会继续等待，不能保证及时补发。到旧检查时间复核任务是否应关闭，卡片原先保存的检查时间可能仍显示旧值。

上游另一个已归档的 `feat-986-task-notices-inbox` 与本 PR 的编号相同。`./scripts/docs-check` 和 `scripts/check_change_unit_archived.py` 均报告重复编号。保留已发布的 PR 分支，未改动上游归档，等待维护者确定编号处理方式。整体仍为 Blocked (Inconclusive)。
