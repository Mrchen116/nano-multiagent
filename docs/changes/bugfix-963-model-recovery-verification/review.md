# bugfix-963 模型异常与记忆提交审查

## 范围与版本

- 依据 [复现、根因及 M1-fix](incident.md)，检查 DSH 启动环境、原生 CLI 恢复、普通失败终态和 Dreaming 重连。
- executed_base 82e6050000ccfac31a521da4370087f7a7a1e811，首轮 296d06db928127c5c8668d1b6b4919de02e120ee。
- validated_at: 7b9d222cfc32fdd3113d6f22e0d2179fece35d5f
- effective_base 82e605000，effective_through bd60c35ef。收尾重新读取 origin/develop，无基线增量。PR 后补验见下，产品代码未变。
- 整体结论：Approved。独立审查者 review（gpt-6.2-sol，high），主 Agent 归集。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 普通错误有界结束，连接故障仍保留父子轮次 | change-code-review，review，full + patch | pass | model-connection-retry.test.ts，原版延迟 502 复现。终版同样每次延迟 575 ms，缺结束标志与普通 502 均一次重试、两次请求、按输入读到 error。原 CI 的精确时间线未知。 |
| Dreaming 写一次、恢复与取消可结算 | change-code-review，review，full + patch | pass | final-recovery.log 6 项通过。真实 DSH 与 Bash，回环模型桩。工具成功，重试仍在 1/2，文件内容和 Git 提交唯一，取消和普通失败均有终态。 |
| 原生 CLI 的宿主配置和 DSH 工具隔离 | change-code-review，review，closure | pass | reviewer-closure.log 三种输入独立验证。原生 CLI 测试 final-cli.log 9 项通过，工具拿不到恢复变量或残缺配置。 |
| 既有调用方与契约 | change-code-review，review，增量集成核对 | no spec delta | Node 通过 RuntimeClient 启动，CLI 经 nativeCliEnvironment 恢复，DSH 仍负责重试。没有修改 RPC、提示、工具定义、记忆策略、权限或客户端消费。依赖契约 16 项通过。 |
| CLI 空闲休眠后会话丢失恢复 | change-code-review，review，PR patch | pass | 121ef979d..bd60c35ef，独立增加 160 ms 进程回收查询延迟，2/2 通过。见 hibernate-reviewer.log，原始失败和对照见 incident.md。 |

## Findings 与关闭

R1（medium，CONFIRMED），首轮 Changes Requested。296d06db9 的 client.ts 在保存原生环境后删除索引组。启动器提供完整组时，外部 CLI 丢失其 Git 配置。若节点仅覆盖计数，CLI 只恢复计数也会触发 128。见 reviewer-git-boundary.log 和 reviewer-git-layering.log。

7b9d222cf 在计算恢复数据前成组覆盖，使用工具环境会剔除的恢复变量。独立复验完整宿主组、节点局部覆盖、只有节点提供配置三种情形，前两种原生 CLI 恢复完整组，第三种不继承节点临时项，三种工具环境均无恢复数据且 Git 能正常解析。R1 closed，增量 Approved。记录位于本工作树 .tmp/963/。

PR 增量复审提交：bd60c35ef020c3ee8f43a08f0634323da4f06ab6

独立裁决 Approved。原先 150 ms 的单点读取可能早于驱动和网关关闭。改为等待真实休眠状态，保留同一会话丢失后的重建通知、重建内容与结果验证。仅测试改动，无新增问题，无契约增量，其他结论沿用。

## 流程收口

- 重要目标和关键设计覆盖：保留原轮次、普通预算、取消、原生 Git 提交与 CLI 原环境。首轮及补丁均经独立审查。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对：no spec delta
- 关键旅程录屏：进程级故障，无界面改动，用终态、实际工具与提交记录复核。
- 测试资源回收：隔离回环端口、临时 DSH 和独立探针目录均已回收。保留 PR 工作树与脱敏证据。
- 交付范围：仅 Draft PR。未测外部真实模型、物理合盖、生产环境或首发包，不执行合入与发布。
