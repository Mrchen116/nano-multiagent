# perf-1128 启动性能审查

## 范围与版本

- executed_base / effective_base 为 cfb8f292e。初版 48df81c24 以来新增 #912 的 WorkspaceOwner 首挂载去重，已在同步后的组合树重建并运行真实进程和工作区回归。
- validated_at: 4678a7474，effective_through: 4678a7474，首次审查 fc12a4b55，后续只归档文档。
- 总评 Approved。需求见 motivation.md，M1 见 design.md。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 并发启动、失败恢复与快照时序 | 独立 code reviewer 全量及增量审查 | pass | runtime-partitions.test.ts 两入口先后顺序在基线均缺少提前启动，修复后只启动一次。personal-runtime-recovery.test.ts 真实子进程普通失败后已退出且重试成功，原有末次重启测试通过。 |
| CLI 故障隔离 | 同一独立 reviewer closure | pass | 两种顺序分别阻塞 CLI，定向 PA 均已单次就绪，CLI 拒绝只影响 Relay。 |
| 性能 | 作者实验、独立 reviewer 核对原始时序 | pass | macOS Node 24.22.1 编译后的 RuntimePartitions 与两个真实 RuntimeSupervisor，独立 profile，空普通分区和一名绑定助手，同时调用 startAgent 和 start。以 configurationBusy 切换串行对照。串行、重叠、重叠、串行的 PA ready 为 1980、947、950、1739 ms。重叠两组 PA 分别 2、2 ms 创建，普通 ready 894、898 ms 后取快照，938、941 ms 同步完成。只代表本机进程实验。 |
| 生命周期、权限及恢复 | 作者回归，独立 reviewer 检查调用链 | pass | Node 和 integration 构建通过。单 worker 运行 runtime-partitions、personal-runtime-recovery、agent-lifecycle、relay-session、device-pairing、device-binding、workspace-owner 七组 63 项通过，含配置回放、初始 ROLE、防止注销后重连及重新配对。 |
| 长期契约 | 独立 reviewer 校对 | no spec delta | 不改变模型内容、停用确认、对外就绪及按需启动契约。 |

## Findings 与关闭

C1，首次审查发现 Relay 先到会让定向 PA 继承 CLI 故障。旧实现对照和新增测试均复现。4678a7474 保留混合节点原 Relay 顺序，独立复验通过。设计 R1-C1 的 pending 回放环由配置忙时保留原顺序与并发保护关闭。

## 流程收口

- 开放问题：无
- 无 UI 操作改变，采用真实进程时序，无录屏。Windows 整机由委派方联验。#916 尚未组合，集成需保留 ordinaryOptional 和跨引擎删除。
- 真实进程及测试临时目录由测试回收。交付中文草稿 PR，依赖由实施者在验证后回收，工作树保留到合入。
