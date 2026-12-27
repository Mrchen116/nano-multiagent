# bugfix-1105 Windows 恢复验证审查

## 范围与版本

- [原始事故及实施取证](incident.md)、[设计与验收目标](design.md)。仅十二个 Node 和 DSH 测试文件。
- executed_base: a5a3a7d8e65e51cc1fca13397e588da4de965391
- validated_at: ec90de79c53ff65257e8f07ed4b69e4cd209ea90
- effective_base 为 a5a3a7d8e，effective_through 为 ec90de79c。首次 full 的 executed_base 为 c65bf39fe，validated_at 为 ff8bdf68b。独立审查者 recovery_check 使用 change-code-review、product-journey-review 联审，结论 **Approved**。
- [首次 Windows 实跑](https://github.com/Mrchen116/nano-multiagent/actions/runs/51128872030/job/157893948544) 在 `7fde30fa3`，至首次受审版仅删除临时 workflow 和补充事故文档。旧基线 `c8498c97b` 至首次受审基线仅 #888 的 Inspector 测试和归档，无产品或共享夹具交集。归档只移动本单文档、补充此记录。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 连接故障、取消、正常重试 | change-code-review 与 product-journey-review，recovery_check 独立 full | pass | Windows 作业 157893948544 第 331–339 行。首段真实闭连，停滞时三层会话各两次 TIMEOUT。取消核对原输入与终态，同一客户端两种普通错误分别两次请求、一次普通重试，五秒结束期限不变。Dreaming 写入后恢复，模型和工具中断均无重复副作用。 |
| 强杀恢复、消息回执、短 ID 与线程 | 同上 | pass | 触发 PID、平台非正常退出与重启后的原 ID、原工作及新输入，Inbox 三种交付结果、上下文冷恢复与实际送达总数。只为受影响 Windows 多次冷启动用例单列总预算，未修改全局时限。 |
| 文件写入与进程回收 | 同上 | pass | Windows 同作业第 352–375 行。真实 open 命中记录、持久 ENOSPC、工具一次执行。主线程忙时保活，已分发探针停滞时回收。三种原工作状态验证 PID 更换、文件期限诊断和新消息。 |
| 停用、删除、控制通道、profile | 同上 | pass | Bash 子树、原生 PTY 停止时 B 继续运行，租约冲突、释放与清除，拒绝未认可 junction。控制通道报告 input_closed。Windows 关停后待消费输入可读，实际停用释放所有者再冷读取消；POSIX 保留退出清理后取消断言。 |
| 契约、集成和反例 | recovery_check 独立代码审查与复测 | pass | 无 spec delta，无产品和既有 CI diff。核对两项反例，另用 Node 24.22.1 窄跑闭连和两项 ENOSPC 3/3。 |
| 原始失败与复验分母 | 作者实测，审查者按用例名独立核对 | pass | [第一轮六片](https://github.com/Mrchen116/nano-multiagent/actions/runs/51091637783) 18 条、[第二轮](https://github.com/Mrchen116/nano-multiagent/actions/runs/51112347408) 24 条，交集 17、并集 25。指定 Windows 十二文件 49/49 覆盖 25/25。macOS 49/49，最后仅改变父子请求等待的一文件另验 3/3。 |
| 追加关停场景 | change-code-review 与 product-journey-review，recovery_check 独立 delta 与 closure | pass | [9/9 正常及 2/2 慢准备](https://github.com/Mrchen116/nano-multiagent/actions/runs/51159470512/job/158000617703) 验证 9933b2879，[原样 2/2 及两个预期失败](https://github.com/Mrchen116/nano-multiagent/actions/runs/51161759197/job/158008596358) 验证 ec90de79c，均仅额外添加临时工作流。 |

## Findings 与关闭

- R2-F1，独立增量审查在 9933b2879 确认无响应 DSH 会使清理再次等待关停 RPC，暂停真实 DSH 后 PID、回环和目录均未释放，结论 Changes Requested。ec90de79c 对首代启动和关停分别限 20 秒和 5 秒，到期只回收所属进程树，等待退出，重新抛出错误并清理服务器与目录。业务仍从提交至第二次启动及恢复限 20 秒。Windows 158008596358 第 481–537 行和 macOS block-local.log 分别验证启动、关停卡死按时判红且三类资源均释放，独立 closure 通过。
- 无存活 finding。首次四轮 Windows 原始结果 42/49、定向 9/9、48/49、49/49，前序失败及变化见事故记录。未将过滤运行与全范围相加。反例中关闭命中使持久 ENOSPC 断言失败，令流悬挂则在已消费后仍报 `No turn/end for incomplete (consumedSeq=49)`。旧偶发超时没有同期网络轨迹，未确认唯一诱因。

## 流程收口

- 全部三组验收场景通过，无待确认的单元内判断。测试专属变更，五端无新契约，无迁移、无 UI 录屏。生成客户端、inventory、iOS 运行时和架构与客户端契约 17 项通过。
- 本机原始证据位于 `~/.cache/nano-evidence/ci/bugfix-1105-windows-dsh-recovery/` 下的 versions.md、history.tsv、audit.tsv、作业日志、mac-all.log、fs-final.log、reviewer.log、reject-*.log 与 gates-frozen.log。临时进程和隔离 home 随用例回收，临时工作流已移除。
- 中文 draft PR 交由主线程验收，保留分支和 worktree。Windows 单 worker 证据不覆盖六片并发、安装包、付费模型或生产。

## 追加证据边界

- 首次审查后的组合树 4b8961112 [默认并发](https://github.com/Mrchen116/nano-multiagent/actions/runs/51132986561) 本单 47/49，[单 worker](https://github.com/Mrchen116/nano-multiagent/actions/runs/51137476209) 本单 49/49。两例整例超时的[同机阶段对照](https://github.com/Mrchen116/nano-multiagent/actions/runs/51140361577/job/157934130032) 各 10/10，未调宽这两例时限。保留并发风险。
- [后续组合](https://github.com/Mrchen116/nano-multiagent/actions/runs/51150599867/job/157969774136) 的 model/tool 两例重开本单，首次 49/49 仅为原版本证据。原日志无法判定超时具体阶段。本机旧版 19.4 秒慢准备已触发整例失败，修订后准备与业务按独立期限完成，关停超过五秒、工具挂起超过二十秒均失败。新基线的路径审批和插件诊断等增量纳入 Windows 9 项运行和独立复审。最终只变更这两个场景，无契约或用户操作增量。未复跑完整 Windows 六片。
- 两次追加实跑的临时工作流均已移除。证据见上述目录的 lifecycle.log、slow-previous.log、slow-ready.log、reviewer-stop.log、block-local.log、gates-9933b2879.log 与对应 Windows job 日志。
