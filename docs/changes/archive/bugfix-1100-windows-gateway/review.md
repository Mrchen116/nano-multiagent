# bugfix-1100 Windows 后台 Gateway 测试审查

## 范围与版本

- [incident](incident.md) 两项 Requirement 和 [design](design.md) 的 M1。独立 change-code-review 全量审查，结论 Approved。
- executed_base / effective_base 为 4dad9a8f8d92055f9297bfdbcfde934c2fe2e83c。
- validated_at: 47922adf270e56fbf8f33616f26f61919efea183
- effective_through: 47922adf270e56fbf8f33616f26f61919efea183

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 版本与进程身份 | change-code-review，独立 reviewer，full | pass | 对照 [基线](https://github.com/Mrchen116/nano-multiagent/actions/runs/51091637783) 的 157762927021 和 157762927167，五次拒绝均发生在独立宿主选版阶段。[修复后 job](https://github.com/Mrchen116/nano-multiagent/actions/runs/51112630712/job/157836737784) 使用真实编译的标准宿主。非法激活 SHA 必须返回 Invalid active Windows release identity，合法 SHA 配错 .ready 必须返回 Windows release has not finished preparation，二者均无状态。合法启动核对实际包入口、node.exe、版本、配置和 birth。 |
| 唯一实例与恢复 | change-code-review，独立 reviewer，full | pass | 单实例整例 34053 ms。Windows 由实际 DSH PID 对应的标记验证配置环境。重复启动被拒，强杀 DSH 后 ready 变假，恢复后 Gateway PID 相同且运行时 PID 已变，环境仍生效。stop 后验证退出。错误 birth 不误停，保留证据。异配置清理、拒绝接管与状态保持 20838 ms。 |
| 启动错误与脱敏 | change-code-review，独立 reviewer，full | pass | 隔离副本在前台加载阶段注入故障，真实日志仍由管理命令提取。缺失模块整例 2461 ms，原 8 秒上限不变。代理认证与脱敏 4234 ms，保留脱敏结果和禁止明文断言。 |
| 本地配对及回收 | change-code-review，独立 reviewer，full | pass | 24688 ms，真实本地 IM 看到前台、后台不同节点上线。按唯一宿主路径清理计划任务，runner 再次核对没有新增 GatewayHost、Node 或本例任务。仅复核实跑原始日志及代码，审查者未另起 Windows runner。 |
| 契约与多端 | change-code-review，独立 reviewer，full | no spec delta | 保留生产宿主和源码模式边界，未改产品代码或既有 CI。编译产物加合成清单及真实依赖用于隔离测试，不覆盖发行字节或外部安装流程。 |
| 项目检查 | 实施者自验，独立 reviewer 核对原件 | pass | macOS Node 24.22.1 定向 5/5。生成契约、inventory、架构和测试规范 18 项通过。检查后仅在测试中修正依赖链接并移除分支临时工作流，契约来源未变。 |

## Findings 与关闭

无存活 findings。[首次定向运行](https://github.com/Mrchen116/nano-multiagent/actions/runs/51111900049) 5 项均因临时副本无法定位工作区依赖失败。2692a977d 从原位置逐项解析直接依赖再创建目录连接，Windows Server 2025 复跑 5/5。受审提交相对实跑 SHA 只移除临时 workflow。

## 流程收口

- 开放问题：无
- 原始证据的测试命令以场景名选择上述五项，两个文件另 9 例未选择。锁持有者与 install.sh 失败不在本单内。未跑 Windows 全量六片、真实安装或生产验收。
- 审查后只归档及添加本报告。普通 PR 仍按仓库选路执行后端、桌面和契约检查。未引入用户界面变化、录屏或迁移要求。
- 测试临时根按例回收，开发 worktree 保留至合入。无生产或 Mini 操作。
