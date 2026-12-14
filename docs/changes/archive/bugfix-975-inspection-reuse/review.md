# bugfix-975 独立审查

## 范围与版本

- executed_base: `b1495be56d379a31785ce8255d702feb5ab9f3a3`
- validated_at: `f09c46982c6050f3e8f88744d389f3b5e3e04602`
- effective_base: `b1495be56`
- effective_through: `f09c46982`
- 整体结论为 Approved。review 独立审查实现、测试及契约。

## 审查结果

| 问题与要求 | 能力、执行者与模式 | 判断 | 决定性证据与限制 |
|---|---|---|---|
| 旧租约恢复与进程身份 | change-code-review，review 独立 full + closure | pass | 时间不明和标记冲突保留，确认复用后仅删除目录。12 项检查器测试通过，审查者独立重跑 Windows 模拟场景及聊天。 |
| 聊天与目录的因果边界 | change-code-review，review 独立 full | pass | 503 映射成立，目录失败时真实 DSH 配模拟模型返回 accepted 和 completed。无法归因现场聊天错误。 |
| 契约归并 | change-code-review，review 独立校对 | no spec delta | gateway/agent-capabilities.md 已约束临时资源清理、身份确认与聊天隔离。 |

## Findings 与关闭

f74655c6b 初审发现 P1，旧 worker 退出后其插件子进程仍可能使用目录。独立实验观察到存活子进程失去租约文件。f09c46982 增加直接子进程时间核对，新增回归修前失败，修后通过，复审关闭。未实测 Windows CIM 或 NTFS，存量身份不能重建已断开的深层进程关系。

## 流程收口

- 开放问题 / pending / inconclusive：无
- 目标 develop 仍为 b1495be56，审查后只回填文档并归档。无一次性迁移，后台恢复无可视旅程。隔离测试完成后清理临时进程与目录，草稿 PR 保留工作树。

## PR #758 CI 增量复审

- validated_at: 88f18c284
- change-code-review 由 review 独立复审 f4b3b8482..88f18c284，Approved。作业 151462905611 在 PowerShell 解析宿主测试条件时失败，与 #757 作业 151456750104 相同。同步 #757 的两个文件（a45bc7de4），仅在脚本内使用 -ne，保留 Actions 选路和失败退出码。新增契约修前失败，修后选路契约 102 项通过。产品实现与验证不变。
