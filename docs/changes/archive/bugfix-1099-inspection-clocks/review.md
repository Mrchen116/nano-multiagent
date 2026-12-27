# bugfix-1099 配置检查期限回归审查

## 范围与版本

- 审查 incident.md 与 design.md 的 M1，含真实启动、初始化上限、取消与清理。
- executed_base: 78388b111afdeeb843e03dc63075a4c45514c31d
- validated_at: 35bb4a368889c2a7b10ddaab0667ed369f016b53
- effective_base 为 78388b111，effective_through 为 35bb4a368。复查 origin/develop 未新增改动，后续仅归档。
- 整体结论为 Approved。

## 审查结果

本机原始输出在 /private/tmp/nano-1099-evidence。Node 24.22.1、pnpm 11.7.0，冻结依赖后构建 @nano/dsh-integration 及其依赖，完整运行 configuration-inspection-deadlines.test.ts。反例是隔离验证，未修改受审实现。

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 首次故障所在阶段 | change-code-review /root/review 独立 full | pass | [原第 4 片](https://github.com/Mrchen116/nano-multiagent/actions/runs/51091637783/job/157762927021) 挂起用例在 startup 失败，另一项耗时短于注入时间。旧测试在真实子进程启动前置增加 3 秒阻塞，两项 2502/2501 ms 即报 startup_stalled。相同前置在新测试上三项通过，见 baseline.log 与 delayed.log。 |
| 真实 Windows 时钟 | change-code-review /root/review 独立 full | pass | [Windows 2025 取证](https://github.com/Mrchen116/nano-multiagent/actions/runs/51108514842/job/157822282903) 完整 15/15。loaded 2143 ms、ready 10281 ms，相隔 8138 ms 超过测试静默期。挂起从启动到失败 20002 ms，明确 initialize / startup_limit。取消在真实帧到达后触发，2316 ms 报取消、2396 ms 清理完成。三个场景均验证 released、cleanup.done 和空目录。 |
| 强度、取消与反例 | 实施者自验与 /root/review 独立 mutation | pass | deadlines.log 15/15，原 25 秒外层限制与无进展、进展、插件、请求和真实检查断言保留。mutant.log 将初始化误套 armStartup，两项失败。审查者独立把总预算改为从初始化重新计算，21255 ms 被上界拒绝，见 /private/tmp/nano-1099-review.Lz3PZu/reset.log。上界容忍 1 秒调度误差，不能保证检出小于容差的重置。 |
| 相邻失败 | change-code-review /root/review 独立 full | pass | recovery.log 本机 4/4。#880 在显式恢复 POSIX 租约时失败，未进入实际检查，内部身份判据未确定。#885 同文件 4/4，失败见 [usage-http](https://github.com/Mrchen116/nano-multiagent/actions/runs/51097873131/job/157785049645) 与 [relay-recovery](https://github.com/Mrchen116/nano-multiagent/actions/runs/51097873131/job/157785049754)。未改租约、短路径、虚拟时钟或 #887 文件。 |
| 证据与门禁 | 实施者自验，独立审查复核 | pass | Windows checkout 5dab9cd434629080a95ad7824180981198c0f731 至受审版本仅删除 verify-1099.yml。测试和产品字节相同，未全跑 Windows 六片。生成契约、integration typecheck、18 项架构和命名检查通过。首次 inventory 缺少其他包的构建产物，补建余下六包后 54 条 HTTP 探测无未挂载项。 |
| 最终契约 | change-code-review /root/review 独立 full | no spec delta | 产品时限、采样频率、运行进程、工具和模型语义均未改变。测试采用现有托管 POSIX 的 7 秒与 20 秒对照，未改线上 Windows 时限。 |

## Findings 与关闭

无存活 findings。历史 Windows 慢初始化的失败阶段是基于耗时的推断。此次 Windows 独占运行没有重现完整分片的 CPU 负载，另以本机受控慢启动验证前置时钟。

## 流程收口

- 重要目标和关键设计覆盖：真实运行时、两项时钟与回收、相邻归因和负例均核对。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对：no spec delta
- 版本变化后保留依据：取证到受审仅移除临时工作流。归档不改执行内容。
- 关键旅程录屏：测试专用调整，无界面或用户操作变化，不适用。
- 测试资源回收：子进程和临时目录由 fixture 释放，Windows 作业确认无残留根目录。保留证据和 PR 工作区供复核，合入后按项目规则移除。
- 交付范围：develop 草稿 PR，远端结果另查。不合入、不发布、不部署。
