# bugfix-1097 Windows 原生测试夹具审查

## 范围与版本

- 审查覆盖 [incident](incident.md) 两个 Requirement 及 [design](design.md) 的 M1。
- executed_base / effective_base 为 2e93250814f7647ff0500e0afd9cf27f99cd66ff。独立代码审查首轮 7ebfb7b8b，补丁 validated_at / effective_through 为 f9565834f4b94bc2761f348acea253338c5745fa。
- 整体结论为 Approved。最终变动限四个 DSH integration 测试、一个内部 helper 和本单文档。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 生成模块可加载及原生运行时行为 | change-code-review，独立 reviewer，full | pass | [基线](https://github.com/Mrchen116/nano-multiagent/actions/runs/51091637783) 模型 15、轨迹 7、图像 1、owner 3 共 26 例逐名比对。[首轮](https://github.com/Mrchen116/nano-multiagent/actions/runs/51099875878) 和 [分组复跑](https://github.com/Mrchen116/nano-multiagent/actions/runs/51101269227) 均覆盖原 26 例。真实 DSH 加载受控插件，保留禁止回退、单次效果、冷恢复、图片 full/delta/full 与 1/2/1 计数。 |
| 进程树、租约与 PID 复用 | change-code-review，独立 reviewer，full | pass | 分组运行 9e87d707e 的三种强杀用时 10016、6490、7812 ms，PID 复用 3886 ms。仅复用案例替代对应 PID 的 CIM 查询结果。两 PID 均在测试清场前退出，验证租约与下一次检查。每组另查无新增残留 Node 进程。 |
| 保留首个异常 | change-code-review，同一 reviewer，patch | pass | R1-1 已闭合，见下。[Windows 补丁运行](https://github.com/Mrchen116/nano-multiagent/actions/runs/51102657758) 7ae728f5e 与受审测试相同，fallback 15/15，macOS 同样 15/15。 |
| 现行平台保证与架构 | change-code-review，独立 reviewer，full + patch | no spec delta | POSIX 在重启前回收，Windows 在真实租约恢复后验证整树；中断清场在已终止、未删目录时暂停。客户端、生产配置检查、审批、工具和模型可见信息不变。 |
| 对照实验与项目检查 | 实施者自验，独立 reviewer 核对原件 | pass | macOS Node 24.22.1 四文件 39/39。裸盘符触发 ERR_UNSUPPORTED_ESM_URL_SCHEME，含空格与井号的路径转 URL 可加载。临时副本的双重效果 readread 被原断言拒绝。生成契约、inventory、指定基线的架构及测试规范 18 项通过。 |

## Findings 与关闭

- R1-1（WARNING，confirmed）。诊断请求被拒时原错误已保留，但 stdio 未断且不回应时，首轮模型测试的失败处理仍会挂起。独立 reviewer 使用 RpcPeer 复现。实施者在临时副本暂停实际运行时后抛出首错，修复前只得到整例 20 秒超时。f7eaf4a92 只给失败后的观察设置 1000 ms 上限。独立复核在 1.024 秒看到原始异常、cause 和诊断超时，成功路径及整例时限未改。已关闭。
- 已保留环境与运行差异。Windows 首轮四文件并行 38/39，未改的阻塞插件截止时间用例 15174 ms，基线 13933 ms。按原分片关系把轨迹和 Inspector 同组，审批、模型各一组，独立目录复跑 15 + 3 + 21 全过，该例 11940 ms。未放宽 6500 ms 业务断言及 15000 ms 整例时限，未证明高并发下始终满足整例时限。
- 首次仅构建 DSH 依赖时 inventory 缺其他包入口，补建相应包后通过。命名检查未给 PR 基线时计入旧文件，按 CI 指定 origin/develop 后通过。

## 流程收口

- 开放问题：无
- 目标分支复核仍为 2e9325081，原生路径和平台契约无上游增量。9e87d707e 至受审版只改失败诊断及撤下临时工作流，其余原件沿用。审查后仅归档和报告。
- CI 选路命中仓库契约、Ubuntu 后端六片及桌面检查。普通 PR 工作流保持原样。未运行 Windows 全量六片、真实外部模型、安装器、生产或 Mini 验收。
- 无产品界面变化，无需关键旅程录屏或迁移。用例临时目录及反例进程已回收，原始运行日志由 Actions 留存。worktree 保留到 PR 合入。
