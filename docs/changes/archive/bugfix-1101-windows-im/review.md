# bugfix-1101 Review

## 范围与版本

- Windows IM 两轮分片出现的失败并集、共用测试工具及两个清单扫描入口，见 incident.md、design.md 和 M1-windows-im/validation.md。
- executed_base: c8498c97bbd232bb15beb999bc81c227f8f8c54b
- validated_at: 057c8a2a7d6c88ec3efd036535ccb52be96e2a72
- effective_base: 720d2fcb80c7558c064a6827b598bde8630ad2df
- effective_through: 986762df37ed3392d01431f34d38b49fc0ad0e56
- 整体结论 Approved
- 首轮代码审查 340d41f35，统计故障复验 2efcd3936，安装夹具增量审查 f334b1889。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 两轮分片和覆盖范围 | change-code-review，独立 /root/review1101 full | pass | 从原始日志分别核得 32 和 24 个失败名，交集 20，合计 36。独立核对 51126446656 的 32 文件、146 项与原名匹配。 |
| 清单、权限、真实连接和容量 | change-code-review，独立 full | pass | 对照变异与合法对照、DACL 和 POSIX 权限、故障注入、真实 CLI 与 socket、数量及空间边界。独立 macOS 19 文件 70 项通过，Windows 权限与容器证据边界见 M1。 |
| C1 日志路径竞争 | change-code-review，独立 closure | pass | 2efcd3936 上三组旧顺序均复现 EEXIST，修正顺序 300 次完成真实 HTTP 失败、暂停、正常读取与恢复，另跑 usage-http、e2e/usage、e2e/relay-recovery 共 31 项通过。 |
| 安装清单异常样本 | change-code-review，独立 delta | pass | f334b1889 的两处预建库均由真实服务再次打开，独立复验 18/18，含 8 个错误样本及 503 和合法 HTTPS 对照。 |
| 最终契约与上下游 | change-code-review，独立 full 与 delta | no spec delta | 测试与清单改动，保留 IM 的权限、统计和存储保证。无模型、协议、宿主、随包技能、生产代码或 CI 规则变化。 |
| 生成和库存检查 | 实施者自检 | pass | 340d41f35 上 pnpm typecheck、check:client-contracts、check:ios-runtime、inventory:contracts、架构与契约 23 项通过。之后仅修改测试，未触及上述生成器、检查范围及架构。 |
| 真实渠道、千轮与恢复旅程 | change-code-review，独立 delta | pass | 057c8a2a7 四处仅改外层时限。保留 5 秒帧、10 秒启动与两段 15 秒排空，独立 macOS 4 文件 6 项通过。 |
| 最终同树复验 | 实施者实测 | pass | Windows 51132528086 和 macOS 均为 32 文件 146/146，原 36 项按全名比对通过。Windows 提交到 057c8a2a7 仅删除临时工作流。 |

## Findings 与关闭

C1（CONFIRMED）。首次代码审查判定需要修改。在统计 PATCH 开启后还有两条快照写入，测试立即创建日志冲突目录会先撞上真实 SQLite 文件。2efcd3936 在注入前等实际队列排空并检查可用和启用状态，保留真实 503 及恢复断言。独立对照复验已关闭。其余无存活问题。设计阶段的 R1-C1 和 R1-R1 见 design-review.md。


## 流程收口

- 重要目标和关键设计覆盖见 M1-windows-im/validation.md。独立审查各项已通过。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对为 no spec delta。未改生产、共享契约、随包技能和工作流，未覆盖 Windows 完整分片或真实共享目录。
- 基线增量 #888 仅 Inspector 测试与文档，#881 仅 Mini 调度、控制器、测试和说明，未修改 IM、两处扫描器或 Windows 样本，集成后核对受审路径无差异，保留原判断。
- 无用户交互变化，关键旅程录屏不适用。临时服务和样本由测试关闭回收，Windows 临时工作流已移除。保留专属 worktree 等待 PR 处理。
- 交付为 develop 草稿 PR。远端 CI 结果在 PR 核实，不合入、发布或部署。
