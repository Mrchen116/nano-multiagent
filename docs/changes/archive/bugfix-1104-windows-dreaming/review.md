# bugfix-1104 Windows DSH 记忆回归审查

## 范围与版本

- 审查范围为 incident.md 两项 Scenario 与 design.md 的 M1-windows，涉及 10 份 DSH 测试。
- executed_base: c8498c97bbd232bb15beb999bc81c227f8f8c54b
- validated_at: d86bba88090eb47c2ca40c1e2398ad58bcffadc9
- effective_base: c8498c97b，交付前核对 origin/develop 无上游增量。
- effective_through: d86bba880。Windows 验证的 f0c2e33ae 至此仅移除本分支临时工作流，后续仅整理文档归档。
- 整体结论为 Approved。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 两轮故障与回归分母 | change-code-review 独立 reviewer，full | pass | 逐名核对 [首轮](https://github.com/Mrchen116/nano-multiagent/actions/runs/51091637783) 16 条与 [第二轮](https://github.com/Mrchen116/nano-multiagent/actions/runs/51112347408) 15 条。[最终 Windows 作业](https://github.com/Mrchen116/nano-multiagent/actions/runs/51125162297/job/157880883353) 21 文件 110/110，共同 13、第二轮新增 2、首轮独有 3 全部通过。 |
| 直接编辑、提交、修复、回滚 | change-code-review 独立 reviewer，full | pass | dreaming-incomplete-runtime 由维护工具写指定字节并提交，转换案例先拒绝内容不符再修复，三次失败后对照 HEAD、暂存、未跟踪文件及来源进度。long-horizon-memory-rules 保留索引字节全等。容量和主动性修复前重读，核对提交历史及回滚 reflog，保留观察池隔离。 |
| 前台和维护命令生命周期 | change-code-review 独立 reviewer，full | pass | dreaming-bash-runtime 断言根工具 pwsh/bash 及维护 bash 的后台能力差异。真实进程在仓库写启动标记，超时回执与取消后的进度分别核对，超过迟写时间后确认文件不存在。dreaming-runtime 取实际提交调用回执，保留首次运行含关停 25 秒限制，重启读回含关停另限 15 秒。 |
| 强制结算、管理员身份与关停 | change-code-review 独立 reviewer，full + 窄测 | pass | d86bba880 单 worker 运行 dreaming-timeout-watchdog、dreaming-timeout-watchdog-settlement、pa-representation-bindings，3 文件 9/9。阶段信号驱动原超时及宽限回调，晚到创建失败后等 execute 退出。绑定真实回合完成，核实原管理员和本地审批输入，不吞 shutdown 失败。 |
| 角色与记忆保护 | change-code-review 独立 reviewer，full | pass | memory-runtime 核对 learn-0 原生路径和读取内容，换窗再核对 Markdown 原文，检查越权写入、别名编辑、角色符号链接拒绝及长度边界。 |
| 现行契约 | change-code-review 独立 reviewer，full | no spec delta | Gateway agent-capabilities 的同窗快照、维护单写者与提交校验不变，无工具协议、模型上下文、内置 Skill、共享审批或产品代码变更。 |
| 开发验收与架构边界 | 实施者自检 | pass | macOS Node 24.22.1、pnpm 11.7.0，单 worker 在 5f1c672e5 全部 110/110。后续变化的 shell 文件在 44ac69003 补测 2/2，重启文件在 f0c2e33ae 补测 6/6。生成契约、iOS runtime、inventory 241/241 映射与 54 个请求、runtime dependency contract 16/16、文档及五端检查通过。 |

## Findings 与关闭

独立审查无存活 findings。早期失败与复验分别记录，补测不计入最终分母。

- macOS 临时 Git 配置启用 core.autocrlf=true，基线复现索引恢复字节差异和回滚后 partial。固定这两个确定性测试仓的局部配置后，同一环境连同真实转换反例 3/3。局部控制不改变生产仓的配置，也不保证任意换行配置下的产品行为。
- [Windows 定向首测](https://github.com/Mrchen116/nano-multiagent/actions/runs/51120927367) 108/110，慢命令未取得预期启动标记或状态。改用 Windows 执行器中的 Node 延迟写入，[独立补测](https://github.com/Mrchen116/nano-multiagent/actions/runs/51122431592) 2/2，超时明确返回 timed out after 1500ms。macOS 对照两段命令不中断均在约 3 秒后写出文件。
- [第二次定向](https://github.com/Mrchen116/nano-multiagent/actions/runs/51123068279) 109/110。两次真实启动共用的外层 25 秒时限触发，另两例耗时 24.0 和 23.6 秒。分别核验两段耗时与退出，未改变生产、全局或原有轮询时限。最终同轮全通过。
- 初次仅构建 DSH 依赖时 inventory 缺其他工作区导出，补构建剩余依赖后复验通过。

## 流程收口

- 重要目标和关键设计覆盖，两项 Scenario 均由上表核验。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对为 no spec delta。
- 版本保留以测试树一致和无上游增量为据。交付仅保留测试与变更记录。
- 关键旅程录屏不适用，无界面变更。
- 临时运行目录由用例清理，无本单常驻进程。PR 开放期间保留独立 worktree，合入后由合入者回收。
- 本单只验证指定 DSH 范围。未执行完整 Windows 六片、在线模型、安装包、生产或 Mini 验收。PR CI 以远端结果为准。
