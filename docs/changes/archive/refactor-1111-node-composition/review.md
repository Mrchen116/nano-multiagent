# refactor-1111 Node 进程装配重构审查

## 范围与版本

- 整体结论为 Approved。覆盖 motivation.md 的行为不变性与 design.md 的四个阶段，由独立审查者 /root/node_acceptance 执行 change-code-review 和 product-journey-review。实施者归集。设计审查者为 /root/node_gate2。
- executed_base: `f37fc36b3be7afbd14012343e6e134e6771dd1c4`
- effective_base: `f37fc36b3be7afbd14012343e6e134e6771dd1c4`
- validated_at: `0a8fcd74374bf12054b67f83c57ba94391b91bbe`
- effective_through: `0a8fcd74374bf12054b67f83c57ba94391b91bbe`
- 此后本单仅补证据和归档，未再改受审代码或测试。原始记录位于本机 /private/tmp/refactor-1111-evidence，按各里程碑 evidence.md 定位。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 入口、进程与更新 | change-code-review 独立 full | pass | 从 cli 的早期租约、动态导入和 main 直启追到实际构造，挂载后才 start，更新和换址共用屏障。核实排空、停止证明、等待子进程退出才释放租约。见 M4-lifecycle。 |
| 目录与命令 | change-code-review 独立 full | pass | 核对 39 项映射、#883 预算、取消、回执相关性和 ACK 等待。目录与 IPC 共用更新，角色 handler 缺项编译反例见 M1-commands。 |
| 注册、队列、删除与观察 | change-code-review 独立 full | pass | 追到真实 Relay，分辨目标迁移、撤权、重连、操作冲突、Work 坏记录、LAN 和进度，核实轨迹归属与删除清单顺序。旧代际、断线、存量本机连接的反例见 M2-relay 和 M4-lifecycle。 |
| 分区、健康、时钟与评测 | change-code-review 独立 full | pass | 核对 PA 与 ordinary 依赖，CLI 和 DSH 健康分属，分区消费者、共享产品装配和 #889 结算与清理边界。M3-runtime 包含真实子进程与共享装配扫描反例。 |
| 职责与自动保障 | change-code-review 独立 full | pass | 复核入口及新增生产和测试的物理行数、原注释、依赖方向、各扫描反例和既有 323 项观察值。独立运行 9 文件 102 项通过，未改 CI 工作流。 |
| 助手设置和独立停启 | product-journey-review 独立实测 | pass | 通过隔离 IM 公开接口观察电脑在线，读取两名助手角色与能力。daily-family 停用获 202，节点确认 disabled，意图和已应用版本均为 2。daily-growth 保持 enabled 版本 1，实时角色及能力可读。重新启用 family 后双方版本为 3，能力恢复。 |
| 真实重连与孤儿回执 | product-journey-review 独立复核原件 | pass | critical-recovery.log 及对应 Gateway 日志。中心重启、节点先启动均恢复，孤儿回执经重启收敛，无重复消息。 |
| 配置与历史的跨版本连续性 | product-journey-review 独立复核原件 | pass | public-base 和 public-candidate 各四轮真实 provider 录制。两版角色、工具、分支和原聊天隔离相符。原始关键套件红项仍保留，详见下节。 |
| 跨包与五端消费 | change-code-review 独立校对 | no spec delta | Gateway、IM、评测、公开导出、模型交付与随包技能保证不变。未改客户端或交互，无录屏对象。 |
| 构建和静态契约 | 实施者自检 | pass | M4-lifecycle 最终受控验收，构建、类型、inventory、生成契约、iOS Runtime 和 24 项 Python 契约均完成。 |

## Findings 与关闭

独立首轮无代码 findings，因真实关键路径证据未完整而暂缓批准。保持原受审提交，补齐重连与回执、未改基线逐项复现、双版本四轮原始请求后，原审查者复核并批准。无存活代码问题。

**原套件未全绿。** 26 项中 11 通过、14 失败、1 既有 opt-in 跳过。14 项在未改基线同用例、同断言位置、同错误摘要复现。七项无请求体票据 415、两项创建 422、一项预览 ROLE、一项模型验证 409、三项等待超时。定时提醒两版均有实际模型唤醒但 IM 送达等待超时，心跳均未观察到预期唤醒，Global 在同一子任务检查点等待超时。本次裁决只覆盖保留现有行为，不能据此宣称这些旅程已通过。未改相关脚本、端点、断言和期限。见 M4-lifecycle/evidence.md。

## 流程收口

- 覆盖了四个阶段的关键设计与验收，跨平台保障继续由原 PR 和 nightly 各自运行。本机没有实测 Windows 或混合发行版，不将本机结果当作远端结论。
- 开放问题 / pending / inconclusive：无
- 最终 delta 为 no spec delta。自设计基线 2dba889a3 到 5db464017 纳入 Windows 回归作业，未改本单 Node 与库存。随后 #902 仅涉及生产隧道接口切换、对应文档与测试，未改 Node 注册、Work、IPC、执行生命周期与验收输入。真实隔离测试位于同步后的组合树。
- 内部职责重构无可见旅程变化，关键旅程录屏不适用。
- 独立验收后对 daily 执行 e2e-down，核实 IM 和 Node 及两个 DSH PID 退出，52293 无监听，临时测试栈无遗留 PID 文件。原件仅按需保存在本机受限目录，基线副本和临时格式化工具回收。按未合入 PR 规则保留工作树。
- 交付为 develop 草稿 PR，远端 CI 跟进到结束。本单不执行合入、部署或生产操作。
