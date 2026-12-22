# perf-1091 独立验收

## 范围与版本

- 首轮执行基线 d1040208c，受审版本 7daca5921。复验执行基线 b3cf8c755。
- validated_at: de3cab20241e6e90009a74a8f65339ec8088dcb5。
- effective_base b3cf8c755，effective_through de3cab202。随后仅归档、补充记录及修正采样分母，详见 [M1](M1-ios/progress.md)。
- 整体结论 Approved。承接 motivation 全场景及 design M1。验收范围限代码与开发 CI 行为。

## 审查结果

| 问题 | 能力与模式 | 判断 | 决定性证据与限制 |
|---|---|---|---|
| 可信调度、失败和失联阻断 | change-code-review 独立 reviewer /root/review full | pass | 复核 owner 同仓、attempt、merge、回执与完整 hosted 门禁。Action 直接执行 shell 验证错误信号、失联与 fail |
| 健康候补、保护和归因 | 同一 reviewer full + closure | pass | 复算 8 个实际执行作业，核对沙箱和压力门槛。两项反例复验及独立 14 项通过，最终专用 86 项。受控信箱证据见 M1 |
| 版本兼容和重跑 | 同一 reviewer full | pass | 旧版只读原回执，历史 #879 attempt 复用、CLI databaseId 与 GitHub job 重跑文档，未重跑外部作业 |
| 集成 | 同一 reviewer patch | retained | 50b85b163 同步 b3cf8c755 后调度相关文件无额外变化。上游桌面、IM、Node 不改调度身份或守护。对照 32 个上游路径、本单 12 及组合 44，原 iOS 全范围均在 |
| 产品契约 | 同一 reviewer full | no spec delta | 测试调度独立于产品、模型信息和随包 Skill，长期说明归 testing.md |

## Findings 与关闭

首轮要求修订。两条均为已证实的调度时序问题，由主执行者在 50b85b163 修正，独立 reviewer 在 de3cab202 复验关闭。

- R1-1 无关 jobs 请求超时丢弃已读候选。单 run 隔离 gh 子进程错误，保留排序、独立鉴权及终检。test_unrelated_listing_timeout_keeps_seen_candidate 先红后绿。
- R1-2 GitHub 复核时 worker 已空闲却沿用旧快照。复核后再读取 ready 与完成状态。test_ready_during_final_github_recheck 先红后绿。

## 流程收口

- 开放问题：无
- 最终 delta 校对通过。归档后观察本次 PR，Mini 未部署。
- 无产品画面或录屏。测试使用临时文件与本地模拟，无常驻进程或线上改动。保留开发 worktree 待合入。
