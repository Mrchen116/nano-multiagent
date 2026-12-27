# bugfix-1098 Windows 评测本机控制和 Worker 回收

## 范围与版本

- 依据 [incident](incident.md) 三个场景与 [design](design.md) M1，覆盖实际控制端、评测插件、Python 入口、鉴权与隔离、超时和回收。
- executed_base: `4dad9a8f8d92055f9297bfdbcfde934c2fe2e83c`
- validated_at: `152980eb490b686eb6337f7a94778a14ef117969`
- effective_base: `c8498c97bbd232bb15beb999bc81c227f8f8c54b`
- effective_through: `e067a2856ea83e682213f292be0bdc25b8da1f45`
- 最终独立审查结论为 Approved。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 评测实例隔离、多连接和插件生命周期 | change-code-review，独立审查者 ipc_review，full 与 closure | pass | 独立逐名复核[原始分片](https://github.com/Mrchen116/nano-multiagent/actions/runs/51091637783) 19 项与 [Windows 2025 最终定向](https://github.com/Mrchen116/nano-multiagent/actions/runs/51112803823/job/157837354311) 19/19，10 文件共 32/32。实际 Memory、DolphinBench、HALO、共享 PA rig、Prospective 服务及 MCP 多 peer 关闭。错误接入拒绝，真实白盒导出 profile 与模型请求不含凭据标记。独立验证占用监听时拒绝初始化并在运行时日志保留 EADDRINUSE。 |
| 逻辑时钟、公开模式拒绝与可靠清理 | change-code-review，独立审查者 ipc_review，closure | pass | 冻结版独立复跑时钟及 Worker 两文件 7/7。Unix 0600、异常重启、活动 endpoint inode 不变、普通文件和符号链接保留。Windows 私有发现目录、错误凭据、同路径争用及预存目录哨兵回归。两端 Node 与 Python 真实往返验证单调与 settle 顺序。 |
| Python 标准流 Worker | change-code-review，独立审查者 ipc_review，closure | pass | 真实 HALO shutdown 和 DolphinBench init/close，UTF-8 和带空格路径，部分行超时、父子挂起和父先退出均核对 PID 清退。Windows 子进程在本次 Job 分配后才允许加载服务，POSIX 以创建的进程组清理。 |
| 截止时间与原有断言 | change-code-review，独立审查者 ipc_review，full | pass | [首轮](https://github.com/Mrchen116/nano-multiagent/actions/runs/51109107526) 原问题 17/19。另两项在 8s、10s 时没有进入模型。仅 Windows 两个测试准备预算改为 18s、20s，保留原调用数、进程退出、并发取消和复用断言，新增实际截止时间与 PID 校验。 [第二轮](https://github.com/Mrchen116/nano-multiagent/actions/runs/51110472620) 首次调用 8960ms、截止返回 18025ms；最终轮为 13395ms、18036ms，并发首调 12787ms。生产、全套及外层测试超时未变。 |
| 同步基线后的业务交集 | change-code-review，独立审查者 ipc_review，integration | pass | #884 的共享 Inspector 和 WorkSync、#887 夹具已核对。#883 在组合版本复核 EvaluationChat → Gateway → NodeRpc，任务状态与等待验证仍匹配连接、ID、回包类型及原有截止策略。独立复验 7/7，覆盖真实任务往返、过期拒绝、快照及模型工具隔离。实施者组合版策略、审批和 PA rig 52/52。 |
| 本地回归与防遗漏门禁 | 实施者自验 | pass | Node 24.22.1、Python 3.12，macOS 同十文件 32/32，Python runner、评测协议、依赖架构及命名测试 42/42。评测 tsc、Ruff、生成客户端、inventory 通过，组合版 inventory 实测 54 条 IM 请求全部挂载。命名检查首次默认选 origin/main 报无关存量，按 PR 目标 origin/develop 重验，未改门禁。 |
| 公开行为及评测口径 | change-code-review，独立审查者 ipc_review，最终校对 | no spec delta | 无评分、模型决策、权限契约、生产对话、随包 Skill 或公开 API 变化，保留既有时钟限制。运行说明更新至评测入口。 |

## Findings 与关闭

首轮版本 `10e1301bf` 的独立审查要求修改。实施者将两个反例在修复前复现，修复于 `cb0693c46`，审查者在 validated_at 独立复验关闭。

- R1-1，Unix 时钟进程异常退出后旧 socket 阻止重启。核实路径类型、拒绝连接、同一设备和 inode 后才能回收。SIGKILL 后再次监听成功，并验证新实例不能抢占活动地址。
- R1-2，Worker 收到 shutdown 后先以 17 退出，遗留自己的子进程。按实例拥有进程组或 Windows Job，主进程已退出时仍执行关闭。两平台分别验证父子挂起与父先退出。

## 流程收口

- 重要目标和关键设计覆盖：三类实际读写闭环与反例均核对。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对：no spec delta
- 版本变化后保留 / 补验的判断与依据：最终 Windows 运行 `0cce8359d` 到冻结版本只删除临时工作流，随后仅上游 #883 和本次归档文档，增量按上表实测，未重复 Windows 取证。
- 关键旅程录屏：不适用，无界面变化。
- 资源回收：本次临时实例和反例现场已回收，保留原始日志用于复核。
- 交付范围与剩余事项：仅本次离线评测与受控 E2E 时钟。未跑 Windows 全量六片、非 CI Windows 设备或真实模型。
