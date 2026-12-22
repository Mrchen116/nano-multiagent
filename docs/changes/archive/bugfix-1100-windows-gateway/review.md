# bugfix-1100 Windows 后台 Gateway 测试审查

## 范围与版本

- [incident](incident.md) 两项 Requirement 和 [design](design.md) 的 M1。独立 change-code-review 全量审查，结论 Approved。
- M1 基线为 4dad9a8f8d92055f9297bfdbcfde934c2fe2e83c，受审 47922adf2。同步 #883、#888 后集成审查 45da0b32d，通过 5 项 Gateway 和 3 项 Inspector 联合实测。
- executed_base: c65bf39fe45e6076bab12c3e5c589668012b622c
- validated_at: e08a58c73fa253aceb4c9e96e1318274b3230af8
- effective_through: d03fcd15eb497b21f40cc8e564375ea968000847

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 版本与进程身份 | change-code-review，独立 reviewer，full | pass | 对照 [基线](https://github.com/Mrchen116/nano-multiagent/actions/runs/51091637783) 的 157762927021 和 157762927167，五次拒绝均发生在独立宿主选版阶段。[修复后 job](https://github.com/Mrchen116/nano-multiagent/actions/runs/51112630712/job/157836737784) 使用真实编译的标准宿主。非法激活 SHA 必须返回 Invalid active Windows release identity，合法 SHA 配错 .ready 必须返回 Windows release has not finished preparation，二者均无状态。合法启动核对实际包入口、node.exe、版本、配置和 birth。 |
| 唯一实例与恢复 | change-code-review，独立 reviewer，full | pass | 单实例整例 34053 ms。Windows 由实际 DSH PID 对应的标记验证配置环境。重复启动被拒，强杀 DSH 后 ready 变假，恢复后 Gateway PID 相同且运行时 PID 已变，环境仍生效。stop 后验证退出。错误 birth 不误停，保留证据。异配置清理、拒绝接管与状态保持 20838 ms。 |
| 启动错误与脱敏 | change-code-review，独立 reviewer，full | pass | 隔离副本在前台加载阶段注入故障，真实日志仍由管理命令提取。缺失模块整例 2461 ms，原 8 秒上限不变。代理认证与脱敏 4234 ms，保留脱敏结果和禁止明文断言。 |
| 本地配对及回收 | change-code-review，独立 reviewer，full | pass | 24688 ms，真实本地 IM 看到前台、后台不同节点上线。按唯一宿主路径清理计划任务，runner 再次核对没有新增 GatewayHost、Node 或本例任务。仅复核实跑原始日志及代码，审查者未另起 Windows runner。 |
| 契约与多端 | change-code-review，独立 reviewer，full | no spec delta | 保留生产宿主和源码模式边界，未改产品代码或既有 CI。编译产物加合成清单及真实依赖用于隔离测试，不覆盖发行字节或外部安装流程。 |
| 项目检查 | 实施者自验，独立 reviewer 核对原件 | pass | macOS Node 24.22.1 定向 5/5。生成契约、inventory、架构和测试规范 18 项通过。检查后仅在测试中修正依赖链接并移除分支临时工作流，契约来源未变。 |
| 脚本转发与隔离 | change-code-review，独立 reviewer，M2 增量 | pass | [Windows 原生对照与复跑](https://github.com/Mrchen116/nano-multiagent/actions/runs/51138291041/job/157926869611) 旧 /bin/bash 返回 ENOENT。Git Bash 执行真实脚本、摘要验证和 tar 解包，精确断言一次 pair argv，1218 ms。macOS 独立禁止网络复跑成功；错误清单 URL 返回 99，未解包或配对。 |
| 锁与停机 | change-code-review，独立 reviewer，M2 增量 | pass | 同一 Windows runner 上普通 SIGTERM 哨兵的 stop 在 5362 ms 后退出 1，同 PID 与 birth 仍在运行。新哨兵由真实 GatewayHost serve 启动，经控制管道和 stdin 收到 stop，验证 PID、宿主退出、STOPPED 与 NOT RUNNING。保留死锁恢复小于 4 秒、活锁等待至少 350 ms、并发回收及 40 秒整例时限，实测 7295 ms。 |
| 扩围后完整回归 | 实施者实测及独立 reviewer 核对 | pass | Windows Server 2025 与 macOS 均以原并发完整运行两个文件 14/14，无跳过，真实 Windows 检查无遗留宿主、Node 或任务。取证提交 c2af38cb0 相对 e08a58c73 仅添加临时工作流，取证引用已回收。生成契约、inventory 及 18 项架构与测试规范复验通过。 |
| 合入增量及 I1 | 独立 reviewer，集成及 patch | pass | 目标 a5a3a7d8e 与 d03fcd15e 组合树 bac5a73e。Windows Git Bash 和 macOS 两端各完整 26/26，另验安装器和 HTTP 契约，生成检查通过。 |

## Findings 与关闭

- I1：合入复核时发现配对归档命令将绝对盘符交给 tar。#892 的同一写法在 Git Bash 启动 Vitest 时失败，见 [原始日志](https://github.com/Mrchen116/nano-multiagent/actions/runs/51121059909/job/157866495204)。此处原本由 PowerShell 启动 Vitest，Git Bash 的 GNU tar 会将盘符解释成远程路径。d03fcd15e 在临时目录内用相对参数打包，保留摘要、解包和精确转发断言。独立审查确认 [Windows Git Bash 实跑](https://github.com/Mrchen116/nano-multiagent/actions/runs/51166158387/job/158023856150) 使用 GNU tar 1.35，26/26，无进程和任务残留。取证提交 2dc50cd66 仅比组合树多独占工作流，临时引用已回收。I1 已关闭。
- macOS 首次组合实验的临时根误置源码目录内，4 个临时 CommonJS 入口继承 type=module 而失败。仅将临时根移至仓外即通过 26/26，补丁后复验同样通过。

无存活 findings。[首次定向运行](https://github.com/Mrchen116/nano-multiagent/actions/runs/51111900049) 5 项均因临时副本无法定位工作区依赖失败。2692a977d 从原位置逐项解析直接依赖再创建目录连接，Windows Server 2025 复跑 5/5。M1 受审提交相对实跑 SHA 只移除临时 workflow。后续 [组合运行](https://github.com/Mrchen116/nano-multiagent/actions/runs/51132986561) 的两项追加失败（分片 2、4）已由 M2 的同机对照与完整复跑闭合。

## 流程收口

- 开放问题：无
- M1 定向选择五项，M2 补齐锁与 install.sh 并覆盖全部 14 例。未跑 Windows 全量六片、真实安装或生产验收。
- I1 补丁审查后仅更新报告并归档。effective_base 为 a5a3a7d8e。#892 仅改变其他安装夹具，#885 的桌面请求时限由生成的端点承接，未改安装脚本或独立宿主。#894 的工具与文件审核、#897 的微信状态、#891 的评测时钟及 #881 的 Mini 调度不改变本单测试的受管身份及停机语义。普通 PR 仍按仓库选路执行后端、桌面和契约检查。未引入用户界面变化、录屏或迁移要求。
- 测试临时根按例回收，开发 worktree 保留至合入。无生产或 Mini 操作。
