# bugfix-1105 Windows 恢复验证审查

## 范围与版本

- [原始事故及实施取证](incident.md)、[设计与验收目标](design.md)。仅十二个 Node 和 DSH 测试文件。
- executed_base: c65bf39fe45e6076bab12c3e5c589668012b622c
- validated_at: ff8bdf68b51ac307c0d7f59f7a9868b727517df4
- effective_base 为 c65bf39fe，effective_through 为 ff8bdf68b。独立审查者 recovery_check 使用 change-code-review、product-journey-review 联审，结论 **Approved**。
- [Windows 实跑](https://github.com/Mrchen116/nano-multiagent/actions/runs/51128872030/job/157893948544) 在 `7fde30fa3`，至受审版仅删除临时 workflow 和补充事故文档。旧基线 `c8498c97b` 至受审基线仅 #888 的 Inspector 测试和归档，无产品或共享夹具交集。归档只移动本单文档、补充此记录。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 连接故障、取消、正常重试 | change-code-review 与 product-journey-review，recovery_check 独立 full | pass | Windows 作业 157893948544 第 331–339 行。首段真实闭连，停滞时三层会话各两次 TIMEOUT。取消核对原输入与终态，同一客户端两种普通错误分别两次请求、一次普通重试，五秒结束期限不变。Dreaming 写入后恢复，模型和工具中断均无重复副作用。 |
| 强杀恢复、消息回执、短 ID 与线程 | 同上 | pass | 触发 PID、平台非正常退出与重启后的原 ID、原工作及新输入，Inbox 三种交付结果、上下文冷恢复与实际送达总数。只为受影响 Windows 多次冷启动用例单列总预算，未修改全局时限。 |
| 文件写入与进程回收 | 同上 | pass | Windows 同作业第 352–375 行。真实 open 命中记录、持久 ENOSPC、工具一次执行。主线程忙时保活，已分发探针停滞时回收。三种原工作状态验证 PID 更换、文件期限诊断和新消息。 |
| 停用、删除、控制通道、profile | 同上 | pass | Bash 子树、原生 PTY 停止时 B 继续运行，租约冲突、释放与清除，拒绝未认可 junction。控制通道报告 input_closed。Windows 关停后待消费输入可读，实际停用释放所有者再冷读取消；POSIX 保留退出清理后取消断言。 |
| 契约、集成和反例 | recovery_check 独立代码审查与复测 | pass | 无 spec delta，无产品和既有 CI diff。核对两项反例，另用 Node 24.22.1 窄跑闭连和两项 ENOSPC 3/3。 |
| 原始失败与复验分母 | 作者实测，审查者按用例名独立核对 | pass | [第一轮六片](https://github.com/Mrchen116/nano-multiagent/actions/runs/51091637783) 18 条、[第二轮](https://github.com/Mrchen116/nano-multiagent/actions/runs/51112347408) 24 条，交集 17、并集 25。指定 Windows 十二文件 49/49 覆盖 25/25。macOS 49/49，最后仅改变父子请求等待的一文件另验 3/3。 |

## Findings 与关闭

无存活 finding。四轮 Windows 原始结果 42/49、定向 9/9、48/49、49/49，前序失败及变化见事故记录。未将过滤运行与全范围相加。反例中关闭命中使持久 ENOSPC 断言失败，令流悬挂则在已消费后仍报 `No turn/end for incomplete (consumedSeq=49)`。旧偶发超时没有同期网络轨迹，未确认唯一诱因。

## 流程收口

- 全部三组验收场景通过，无待确认的单元内判断。测试专属变更，五端无新契约，无迁移、无 UI 录屏。生成客户端、inventory、iOS 运行时和架构与客户端契约 17 项通过。
- 本机原始证据位于 `~/.cache/nano-evidence/ci/bugfix-1105-windows-dsh-recovery/` 下的 versions.md、history.tsv、audit.tsv、作业日志、mac-all.log、fs-final.log、reviewer.log、reject-*.log 与 gates-frozen.log。临时进程和隔离 home 随用例回收，临时工作流已移除。
- 中文 draft PR 交由主线程验收，保留分支和 worktree。Windows 单 worker 证据不覆盖六片并发、安装包、付费模型或生产。
